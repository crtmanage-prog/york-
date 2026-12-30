-- Publish an admin campaign to student cabinets atomically and idempotently.
-- This does not send Telegram or email.
create or replace function public.admin_publish_notification_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  campaign public.notification_campaigns%rowtype;
  recipient_ids uuid[];
  expected_count integer;
  inserted_count integer;
  existing_count integer;
  published_at timestamptz := now();
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select * into campaign
  from public.notification_campaigns
  where id = p_campaign_id
  for update;

  if not found then
    raise exception 'Notification campaign not found' using errcode = 'P0002';
  end if;

  if campaign.status = 'sent' then
    select count(*) into existing_count
    from public.notification_campaign_recipients
    where campaign_id = campaign.id and channel = 'cabinet' and status = 'sent';
    return jsonb_build_object(
      'campaign_id', campaign.id,
      'status', campaign.status,
      'recipient_count', existing_count,
      'already_published', true
    );
  end if;

  if campaign.status <> 'draft' then
    raise exception 'Only a saved draft can be published' using errcode = '22023';
  end if;
  if campaign.channels <> array['cabinet']::text[] then
    raise exception 'Only cabinet delivery is currently available' using errcode = '22023';
  end if;
  if jsonb_typeof(campaign.audience->'profile_ids') <> 'array' then
    raise exception 'Select at least one student' using errcode = '22023';
  end if;

  select array_agg(distinct value::uuid)
  into recipient_ids
  from jsonb_array_elements_text(campaign.audience->'profile_ids') as selected(value);
  expected_count := coalesce(cardinality(recipient_ids), 0);
  if expected_count = 0 or expected_count > 500 then
    raise exception 'Select between 1 and 500 students' using errcode = '22023';
  end if;
  if (
    select count(*) from public.profiles
    where id = any(recipient_ids) and role = 'student'
  ) <> expected_count then
    raise exception 'Every selected recipient must be an existing student' using errcode = '22023';
  end if;

  with inserted as (
    insert into public.notification_campaign_recipients (
      campaign_id, profile_id, channel, status, message_snapshot, sent_at, updated_at
    )
    select campaign.id, recipient_id, 'cabinet', 'sent',
      jsonb_build_object('title', campaign.title, 'body', campaign.body), published_at, published_at
    from unnest(recipient_ids) as recipient_id
    returning id
  ), logged as (
    insert into public.notification_delivery_events (recipient_id, event_type, idempotency_key, occurred_at)
    select id, 'sent', 'cabinet:' || id::text, published_at
    from inserted
    returning recipient_id
  )
  select count(*) into inserted_count from inserted;

  update public.notification_campaigns
  set status = 'sent', updated_at = published_at
  where id = campaign.id;

  return jsonb_build_object(
    'campaign_id', campaign.id,
    'status', 'sent',
    'recipient_count', inserted_count,
    'already_published', false
  );
end;
$$;

revoke all on function public.admin_publish_notification_campaign(uuid) from public, anon;
grant execute on function public.admin_publish_notification_campaign(uuid) to authenticated;
