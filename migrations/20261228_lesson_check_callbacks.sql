-- Only the verified Telegram handler may call this RPC. No browser write access.
alter table public.profiles add column if not exists telegram_chat_id bigint;
alter table public.lessons add column if not exists teacher_report_reason text;
alter table public.lesson_check_reminders
 add column if not exists kind text,
 add column if not exists chat_id text,
 add column if not exists message_id bigint,
 add column if not exists outcome text check(outcome in ('done','reported','stale')),
 add column if not exists edited_at timestamptz;

create or replace function public.admin_lesson_package(p_lesson public.lessons)
returns uuid language plpgsql security invoker set search_path='' as $$
declare kind text; pkg public.payments; school_day date;
begin
 if current_user <> 'service_role' and not coalesce(public.is_admin(),false) and not exists (
   select from public.lessons l join public.profiles t on t.id=l.teacher_id
   where t.id=auth.uid() and t.role='teacher' and l.id=p_lesson.id
     and l.student_id=p_lesson.student_id and l.group_id is not distinct from p_lesson.group_id
     and l.lesson_date=p_lesson.lesson_date and l.status='upcoming' and not l.is_trial
 ) then raise exception 'Нет доступа к уроку' using errcode='42501'; end if;
 if p_lesson.is_trial then return null; end if;
 kind:='SOLO';
 if p_lesson.group_id is not null then
   select case when is_talk_club then 'TALK_CLUB' else 'CREW' end into strict kind from public.groups where id=p_lesson.group_id;
 end if;
 school_day:=(p_lesson.lesson_date at time zone 'Europe/Moscow')::date;
 for pkg in select * from public.payments where student_id=p_lesson.student_id and package_format=kind and status='active'
   and paid_at<=school_day
   and (p_lesson.payment_id is null or id=p_lesson.payment_id)
   order by paid_at,created_at,id for update loop
   if coalesce(pkg.lessons_used,0)<pkg.lessons_included then return pkg.id; end if;
 end loop;
 raise exception 'Не найден оплаченный абонемент % с остатком на дату занятия. Проверьте абонементы участников.',kind;
end $$;
revoke all on function public.admin_lesson_package(public.lessons) from public,anon;
grant execute on function public.admin_lesson_package(public.lessons) to authenticated;


grant execute on function public.admin_lesson_package(public.lessons) to service_role;
create or replace function public.complete_lesson_for_teacher(p_id uuid,p_expected timestamptz,p_teacher uuid)
returns integer language plpgsql security invoker set search_path='' as $$
declare r public.lessons; item public.lessons; affected int:=0;
begin
 select l.* into r from public.lessons l join public.profiles t on t.id=l.teacher_id
 where l.id=p_id and t.role='teacher' and t.id=p_teacher and not l.is_trial
 and l.status='upcoming' and l.lesson_date=p_expected;
 if not found then raise exception 'Урок недоступен или уже изменён. Обновите расписание.' using errcode='42501'; end if;
 if r.group_id is not null then
   perform 1 from public.groups where id=r.group_id for update;
 end if;
 for item in select * from public.lessons l
    where l.teacher_id=p_teacher and l.lesson_date=p_expected and not l.is_trial
      and l.status='upcoming' and l.group_id is not distinct from r.group_id
      and (r.group_id is not null or l.id=p_id)
    order by l.student_id,l.id for update loop
   if item.lesson_date+make_interval(mins=>coalesce(item.duration_minutes,60))>now()
     or coalesce((to_jsonb(item)->>'needs_reschedule')::boolean,false) then
     raise exception 'Урок ещё не закончился или ожидает переноса';
   end if;
   update public.lessons set payment_id=public.admin_lesson_package(item),status='completed' where id=item.id;
   affected:=affected+1;
 end loop;
 if affected=0 or not exists(select from public.lessons where id=p_id and teacher_id=p_teacher
   and status='completed' and lesson_date=p_expected and group_id is not distinct from r.group_id) then
   raise exception 'Расписание изменилось. Обновите страницу.';
 end if;
 return affected;
end $$;

revoke all on function public.complete_lesson_for_teacher(uuid,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.complete_lesson_for_teacher(uuid,timestamptz,uuid) to service_role;

create or replace function public.teacher_complete_lesson(p_id uuid,p_expected timestamptz)
returns integer language sql security definer set search_path='' as $$
 select public.complete_lesson_for_teacher(p_id,p_expected,auth.uid())
$$;

create or replace function public.reply_lesson_check(
 p_id uuid,p_chat text,p_message bigint,p_action text
) returns text language plpgsql security invoker set search_path=''
as $$
declare r public.lesson_check_reminders; lesson uuid; reason text; answer text;
begin
 select * into r from public.lesson_check_reminders
 where id=p_id and state='sent' and message_id=p_message and chat_id=p_chat for update;
 if not found or not exists(select from public.profiles where id=r.teacher_id and role='teacher'
     and telegram_chat_id::text=p_chat and p_chat ~ '^[1-9][0-9]+$') then
   raise exception 'Wrong chat or message' using errcode='42501';
 end if;
 if r.outcome is not null then return r.outcome; end if;
 if r.is_group then perform 1 from public.groups where id=r.session_id for update; end if;
 perform 1 from public.lessons l where l.teacher_id=r.teacher_id and l.lesson_date=r.starts_at
   and (l.group_id is not null)=r.is_group and coalesce(l.group_id,l.id)=r.session_id
   and not l.is_trial order by l.student_id,l.id for update;
 select id into lesson from public.lessons l where l.teacher_id=r.teacher_id and l.lesson_date=r.starts_at
   and (l.group_id is not null)=r.is_group and coalesce(l.group_id,l.id)=r.session_id
   and not l.is_trial and l.status='upcoming' limit 1;
 if lesson is null or not exists(select from public.lesson_checks_due d where
    (d.teacher_id,d.session_id,d.starts_at,d.is_group)=(r.teacher_id,r.session_id,r.starts_at,r.is_group)) then
   answer:=case when lesson is null and exists(select from public.lessons l where l.teacher_id=r.teacher_id
     and l.lesson_date=r.starts_at and (l.group_id is not null)=r.is_group and coalesce(l.group_id,l.id)=r.session_id
     and l.status='completed' and not l.is_trial) then 'done' else 'stale' end;
 elsif p_action='inspect' then return 'pending';
 elsif p_action='done' then
   perform public.complete_lesson_for_teacher(lesson,r.starts_at,r.teacher_id);
   answer:='done';
 else
   reason:=case p_action when 'absent' then 'Ученик не пришёл' when 'move' then 'Нужен перенос'
     when 'tech' then 'Техническая проблема' when 'other' then 'Другая причина' end;
   if reason is null then raise exception 'Invalid action'; end if;
   update public.lessons l set teacher_report_reason=reason where l.teacher_id=r.teacher_id
    and l.lesson_date=r.starts_at and (l.group_id is not null)=r.is_group and coalesce(l.group_id,l.id)=r.session_id
    and not l.is_trial and l.status='upcoming';
   answer:='reported';
 end if;
 update public.lesson_check_reminders set outcome=answer where id=p_id;
 return answer;
end $$;
revoke all on function public.reply_lesson_check(uuid,text,bigint,text) from public,anon,authenticated;
grant execute on function public.reply_lesson_check(uuid,text,bigint,text) to service_role;

-- Closed sessions are also picked up by the worker when confirmed from the cabinet.
create or replace view public.lesson_check_edits with (security_invoker=true) as
 select r.id,r.chat_id,r.message_id,r.starts_at,r.kind from public.lesson_check_reminders r
 join public.profiles t on t.id=r.teacher_id and t.telegram_chat_id::text=r.chat_id and t.role='teacher'
 where r.state='sent' and r.edited_at is null and r.message_id is not null
 and (r.outcome is not null or not exists(select from public.lesson_checks_due d where
   (d.teacher_id,d.session_id,d.starts_at,d.is_group)=(r.teacher_id,r.session_id,r.starts_at,r.is_group)));
revoke all on public.lesson_check_edits from public,anon,authenticated;
grant select on public.lesson_check_edits to service_role;
