create or replace function public.admin_change_group_session(
 p_id uuid, p_expected timestamptz, p_action text,
 p_start timestamptz default null, p_minutes integer default null
) returns public.lessons language plpgsql security invoker set search_path='' as $$
declare
 r public.lessons; member uuid; ids uuid[]; day_key integer;
begin
 if not coalesce(public.is_admin(),false) then raise exception 'Нет прав администратора' using errcode='42501'; end if;
 select * into strict r from public.lessons where id=p_id and group_id is not null;
 perform 1 from public.groups where id=r.group_id for update;
 select * into strict r from public.lessons where id=p_id and group_id=r.group_id and status='upcoming' and lesson_date=p_expected for update;
 if p_action is null or p_action not in ('move','cancelled','completed') then raise exception 'Неизвестное действие'; end if;
 perform 1 from public.lessons where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected for update;
 select array_agg(student_id) into ids from public.lessons where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected and status='upcoming';
 if p_action='move' then
   if p_expected<=now() and exists (
     select 1 from public.lessons where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected
       and (status='completed' or (status='upcoming' and nullif(trim(teacher_report_reason),'') is null))
   ) then raise exception 'Перенос после начала доступен только для несостоявшегося занятия всей группы'; end if;
   if p_start is null or p_start<=now() or p_minutes is null or p_minutes not between 15 and 180 or p_minutes%5<>0 then raise exception 'Проверьте дату и длительность'; end if;
   if (p_start at time zone 'Europe/Moscow')::date <> ((p_start+make_interval(mins=>p_minutes)) at time zone 'Europe/Moscow')::date then raise exception 'Урок должен закончиться в тот же день'; end if;
   day_key:=(p_start at time zone 'Europe/Moscow')::date-date '2000-01-01';
   for member in select distinct x from unnest(array_append(ids,r.teacher_id)) x order by x loop
     perform pg_advisory_xact_lock(hashtext(member::text),day_key);
   end loop;
   if exists(select 1 from public.lessons l where l.status not in ('cancelled','rescheduled')
     and (l.teacher_id=r.teacher_id or l.student_id=any(ids))
     and not (l.group_id is not distinct from r.group_id and l.teacher_id is not distinct from r.teacher_id and l.lesson_date=p_expected and l.status='upcoming')
     and l.lesson_date<p_start+make_interval(mins=>p_minutes)
     and l.lesson_date+make_interval(mins=>coalesce(l.duration_minutes,60))>p_start)
   then raise exception 'В это время у преподавателя или ученика уже есть занятие' using errcode='23P01'; end if;
   update public.lessons set lesson_date=p_start,duration_minutes=p_minutes,teacher_report_reason=null
     where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected and status='upcoming';
   if to_jsonb(r) ? 'reminder_sent' and to_jsonb(r) ? 'reminder_24h_sent' then
     execute 'update public.lessons set reminder_sent=false, reminder_24h_sent=false where group_id=$1 and lesson_date=$2 and status=''upcoming''' using r.group_id,p_start;
   end if;
 else
   if p_action='completed' and p_expected+make_interval(mins=>coalesce(r.duration_minutes,60))>now() then raise exception 'Урок ещё не закончился'; end if;
   if p_action='completed' then
     for member in select student_id from public.lessons where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected and status='upcoming' order by student_id loop
       update public.lessons l set payment_id=public.admin_lesson_package(l) where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected and status='upcoming' and student_id=member;
     end loop;
   end if;
   update public.lessons set status=p_action,pay_despite_cancel=false
     where group_id=r.group_id and teacher_id=r.teacher_id and lesson_date=p_expected and status='upcoming';
 end if;
 select * into strict r from public.lessons where id=p_id;
 return r;
end $$;
revoke all on function public.admin_change_group_session(uuid,timestamptz,text,timestamptz,integer) from public,anon;
grant execute on function public.admin_change_group_session(uuid,timestamptz,text,timestamptz,integer) to authenticated;
