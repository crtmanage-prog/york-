-- Add Telegram as a channel for manually published student campaigns.
-- Installing this migration does not publish drafts or start a scheduler.

create or replace function public.admin_notification_telegram_audience()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  available boolean := to_regprocedure('public.tg_send(text,text,jsonb)') is not null
    and to_regclass('public.tg_outbox') is not null;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Требуется доступ администратора' using errcode = '42501';
  end if;

  return jsonb_build_object('available', available, 'profile_ids', (
    select coalesce(jsonb_agg(id order by id), '[]'::jsonb)
    from public.profiles
    where available and role = 'student' and student_status = 'active'
      and id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'
      and telegram_chat_id::text ~ '^[1-9][0-9]+$'
  ));
end;
$$;

revoke all on function public.admin_notification_telegram_audience() from public, anon;
grant execute on function public.admin_notification_telegram_audience() to authenticated;

create or replace function public.admin_publish_notification_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  campaign public.notification_campaigns%rowtype;
  recipient_ids uuid[];
  recipient_count integer;
  cabinet_count integer := 0;
  telegram_count integer := 0;
  send_cabinet boolean;
  send_telegram boolean;
  telegram_text text;
  telegram_html text;
  target record;
  outbox_id text;
  published_at timestamptz := now();
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Требуется доступ администратора' using errcode = '42501';
  end if;

  select * into campaign from public.notification_campaigns where id = p_campaign_id for update;
  if not found then
    raise exception 'Рассылка не найдена' using errcode = 'P0002';
  end if;

  if campaign.status = 'sent' then
    select count(distinct profile_id), count(*) filter (where channel = 'cabinet'),
      count(*) filter (where channel = 'telegram')
      into recipient_count, cabinet_count, telegram_count
    from public.notification_campaign_recipients where campaign_id = campaign.id;
  else
    if campaign.status <> 'draft' then
      raise exception 'Публиковать можно только черновики' using errcode = '22023';
    end if;
    send_cabinet := 'cabinet' = any(campaign.channels);
    send_telegram := 'telegram' = any(campaign.channels);
    if not (send_cabinet or send_telegram) then
      raise exception 'Выберите канал доставки' using errcode = '22023';
    end if;
    if jsonb_typeof(campaign.audience->'profile_ids') is distinct from 'array' then
      raise exception 'Выберите учеников' using errcode = '22023';
    end if;

    select array_agg(distinct value::uuid) into recipient_ids
    from jsonb_array_elements_text(campaign.audience->'profile_ids') as selected(value);
    recipient_count := coalesce(cardinality(recipient_ids), 0);
    if recipient_count = 0 or recipient_count > 500 then
      raise exception 'Выберите от 1 до 500 учеников' using errcode = '22023';
    end if;
    if (select count(*) from public.profiles where id = any(recipient_ids) and role = 'student') <> recipient_count then
      raise exception 'Один из получателей больше не является учеником' using errcode = '22023';
    end if;
    if (campaign.title || E'\n' || campaign.body) ~ '\{[^{}]+\}' then
      raise exception 'Замените теги в фигурных скобках перед отправкой' using errcode = '22023';
    end if;

    if send_telegram then
      if to_regprocedure('public.tg_send(text,text,jsonb)') is null or to_regclass('public.tg_outbox') is null then
        raise exception 'Telegram недоступен в этой среде' using errcode = '22023';
      end if;
      perform 1 from public.profiles where id = any(recipient_ids) order by id for share;
      telegram_text := btrim(campaign.title) || E'\n\n' || btrim(campaign.body);
      if char_length(telegram_text) > 4096 then
        raise exception 'Тема и текст вместе должны содержать не больше 4096 символов для Telegram' using errcode = '22023';
      end if;
      if (
        select count(*) from public.profiles where id = any(recipient_ids)
          and role = 'student' and student_status = 'active'
          and id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'
          and telegram_chat_id::text ~ '^[1-9][0-9]+$'
      ) <> recipient_count then
        raise exception 'У одного из выбранных учеников Telegram не подключён. Уточните получателей.' using errcode = '22023';
      end if;
      telegram_html := replace(replace(replace(telegram_text, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
    end if;

    if send_cabinet then
      with inserted as (
        insert into public.notification_campaign_recipients (
          campaign_id, profile_id, channel, status, message_snapshot, sent_at, updated_at
        )
        select campaign.id, profile_id, 'cabinet', 'sent',
          jsonb_build_object('title', campaign.title, 'body', campaign.body), published_at, published_at
        from unnest(recipient_ids) as profile_id
        returning id
      )
      insert into public.notification_delivery_events (recipient_id, event_type, idempotency_key, occurred_at)
      select id, 'sent', 'cabinet:' || id::text, published_at from inserted;
      get diagnostics cabinet_count = row_count;
    end if;

    if send_telegram then
      -- Several profiles can share a Telegram chat. Enqueue one message per chat.
      for target in
        select telegram_chat_id::text as chat_id, array_agg(id) as profiles
        from public.profiles where id = any(recipient_ids) group by telegram_chat_id
      loop
        if not coalesce(target.chat_id ~ '^[1-9][0-9]+$', false) then
          raise exception 'Привязка Telegram изменилась. Обновите список.' using errcode = '22023';
        end if;
        perform public.tg_send(telegram_html, target.chat_id, null);
        select id::text into outbox_id
        from public.tg_outbox
        where chat_id = target.chat_id and message = telegram_html
          and xmin = pg_current_xact_id()::text::xid;
        if outbox_id is null then
          raise exception 'Бот не принял сообщение в очередь. Публикация отменена.' using errcode = '22023';
        end if;

        with inserted as (
          insert into public.notification_campaign_recipients (
            campaign_id, profile_id, channel, status, message_snapshot, queued_at, updated_at
          )
          select campaign.id, profile_id, 'telegram', 'queued',
            jsonb_build_object('title', campaign.title, 'body', campaign.body), published_at, published_at
          from unnest(target.profiles) as profile_id
          returning id
        )
        insert into public.notification_delivery_events (recipient_id, event_type, idempotency_key, occurred_at, details)
        select id, 'queued', 'telegram:' || id::text, published_at, jsonb_build_object('outbox_id', outbox_id)
        from inserted;
      end loop;
      telegram_count := recipient_count;
    end if;

    update public.notification_campaigns set status = 'sent', updated_at = published_at where id = campaign.id;
  end if;

  return jsonb_build_object('campaign_id', campaign.id, 'status', 'sent',
    'recipient_count', recipient_count, 'cabinet_count', cabinet_count, 'telegram_count', telegram_count,
    'already_published', campaign.status = 'sent');
end;
$$;

revoke all on function public.admin_publish_notification_campaign(uuid) from public, anon;
grant execute on function public.admin_publish_notification_campaign(uuid) to authenticated;
