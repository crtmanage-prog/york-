alter table public.payments drop constraint if exists payments_package_format_check;
alter table public.payments add constraint payments_package_format_check check(package_format in ('SOLO','CREW','TALK_CLUB'));

-- Select the package under row lock when an admin confirms attendance.
create or replace function public.admin_lesson_package(p_lesson public.lessons)
returns uuid language plpgsql security invoker set search_path='' as $$
declare kind text; pkg public.payments; used_count int; school_day date;
begin
 if not coalesce(public.is_admin(),false) then raise exception 'Нет прав администратора' using errcode='42501'; end if;
 if p_lesson.is_trial then return null; end if;
 kind:='SOLO';
 if p_lesson.group_id is not null then
   select case when is_talk_club then 'TALK_CLUB' else 'CREW' end into strict kind from public.groups where id=p_lesson.group_id;
 end if;
 school_day:=(p_lesson.lesson_date at time zone 'Europe/Moscow')::date;
 for pkg in select * from public.payments where student_id=p_lesson.student_id and package_format=kind and status='active'
   and paid_at<=school_day and (valid_until is null or valid_until>=school_day)
   and (p_lesson.payment_id is null or id=p_lesson.payment_id)
   order by paid_at,created_at,id for update loop
   select count(*) into used_count from public.lessons where payment_id=pkg.id and id<>p_lesson.id and status not in ('cancelled','rescheduled');
   if coalesce(pkg.lessons_used,0)>used_count then raise exception 'Сверьте ранее списанные занятия по абонементу %',kind; end if;
   if used_count<pkg.lessons_included then return pkg.id; end if;
 end loop;
 raise exception 'Не найден оплаченный абонемент % с остатком на дату занятия. Проверьте абонементы участников.',kind;
end $$;
revoke all on function public.admin_lesson_package(public.lessons) from public,anon;
grant execute on function public.admin_lesson_package(public.lessons) to authenticated;


create or replace function public.admin_complete_solo(p_id uuid)
returns public.lessons language plpgsql security invoker set search_path='' as $$
declare r public.lessons;
begin
 if not coalesce(public.is_admin(),false) then raise exception 'Нет прав администратора' using errcode='42501'; end if;
 select * into strict r from public.lessons where id=p_id and group_id is null and not is_trial and status='upcoming' for update;
 if r.lesson_date+make_interval(mins=>coalesce(r.duration_minutes,60))>now() then raise exception 'Урок ещё не закончился'; end if;
 update public.lessons set status='completed', payment_id=public.admin_lesson_package(r) where id=p_id returning * into r;
 return r;
end $$;
revoke all on function public.admin_complete_solo(uuid) from public,anon;
grant execute on function public.admin_complete_solo(uuid) to authenticated;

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
   if p_expected<=now() or p_start is null or p_start<=now() or p_minutes is null or p_minutes not between 15 and 180 or p_minutes%5<>0 then raise exception 'Проверьте дату и длительность'; end if;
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
   update public.lessons set lesson_date=p_start,duration_minutes=p_minutes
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

create or replace function public.admin_group_roster(p_group uuid,p_action text,p_person uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare g public.groups; slot record; member uuid;
begin
 if not coalesce(public.is_admin(),false) then raise exception 'Нет прав администратора' using errcode='42501'; end if;
 select * into strict g from public.groups where id=p_group for update;
 if p_action='teacher' then
   if not exists(select 1 from public.profiles where id=p_person and role='teacher' and id<>'d492122c-5d5b-41ad-aae9-e01c044fd77f') then raise exception 'Выберите преподавателя'; end if;
   for slot in select distinct lesson_date, duration_minutes from public.lessons where group_id=p_group and status='upcoming' and lesson_date>now() order by lesson_date loop
     perform pg_advisory_xact_lock(hashtext(p_person::text),(slot.lesson_date at time zone 'Europe/Moscow')::date-date '2000-01-01');
     if exists(select 1 from public.lessons where teacher_id=p_person and group_id is distinct from p_group and status not in ('cancelled','rescheduled') and lesson_date<slot.lesson_date+make_interval(mins=>coalesce(slot.duration_minutes,60)) and lesson_date+make_interval(mins=>coalesce(duration_minutes,60))>slot.lesson_date)
     then raise exception 'У нового преподавателя есть пересечение в расписании' using errcode='23P01'; end if;
   end loop;
   update public.groups set teacher_id=p_person where id=p_group;
   if not g.is_talk_club then update public.profiles set teacher_id=p_person where role='student' and group_id=p_group; end if;
   update public.lessons set teacher_id=p_person where group_id=p_group and status='upcoming' and lesson_date>now();
 elsif p_action='remove' then
   if g.is_talk_club then
     update public.talk_club_memberships set active=false where group_id=p_group and student_id=p_person and active;
   else
     update public.profiles set group_id=null where id=p_person and role='student' and group_id=p_group;
   end if;
   if not found then raise exception 'Ученик уже не состоит в группе'; end if;
   update public.lessons set status='cancelled',pay_despite_cancel=false where group_id=p_group and student_id=p_person and status='upcoming' and lesson_date>now();
 elsif p_action='add' and not g.is_talk_club then
   if g.teacher_id is null then raise exception 'Сначала назначьте преподавателя'; end if;
   update public.profiles set group_id=p_group,format='CREW',teacher_id=g.teacher_id where id=p_person and role='student' and student_status='active' and group_id is null;
   if not found then raise exception 'Проверьте статус и группу ученика'; end if;
   for slot in select distinct on (lesson_date) * from public.lessons where group_id=p_group and status='upcoming' and lesson_date>now() order by lesson_date,id loop
     perform pg_advisory_xact_lock(hashtext(p_person::text),(slot.lesson_date at time zone 'Europe/Moscow')::date-date '2000-01-01');
     if exists(select 1 from public.lessons where student_id=p_person and status not in ('cancelled','rescheduled') and lesson_date<slot.lesson_date+make_interval(mins=>coalesce(slot.duration_minutes,60)) and lesson_date+make_interval(mins=>coalesce(duration_minutes,60))>slot.lesson_date)
     then raise exception 'У ученика есть пересечение в расписании' using errcode='23P01'; end if;
     insert into public.lessons(student_id,teacher_id,group_id,topic,lesson_date,duration_minutes,status,is_trial)
     values(p_person,slot.teacher_id,p_group,slot.topic,slot.lesson_date,slot.duration_minutes,'upcoming',false);
   end loop;
 else raise exception 'Недоступное действие с группой'; end if;
end $$;
revoke all on function public.admin_group_roster(uuid,text,uuid) from public,anon;
grant execute on function public.admin_group_roster(uuid,text,uuid) to authenticated;
