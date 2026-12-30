-- Run after 20261225_package_balances. The picker remains SECURITY INVOKER.
drop policy if exists york_read_own_packages on public.payments;
create policy york_read_own_packages on public.payments for select to authenticated using (student_id=(select auth.uid()));

create or replace function public.admin_lesson_package(p_lesson public.lessons)
returns uuid language plpgsql security invoker set search_path='' as $$
declare kind text; pkg public.payments; school_day date;
begin
 if not coalesce(public.is_admin(),false) and not exists (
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


create or replace function public.teacher_complete_lesson(p_id uuid,p_expected timestamptz)
returns integer language plpgsql security definer set search_path='' as $$
declare r public.lessons; item public.lessons; affected int:=0;
begin
 select l.* into r from public.lessons l join public.profiles t on t.id=l.teacher_id
 where l.id=p_id and t.role='teacher' and t.id=auth.uid() and not l.is_trial
 and l.status='upcoming' and l.lesson_date=p_expected;
 if not found then raise exception 'Урок недоступен или уже изменён. Обновите расписание.' using errcode='42501'; end if;
 if r.group_id is not null then
   perform 1 from public.groups where id=r.group_id for update;
 end if;
 for item in select * from public.lessons l
    where l.teacher_id=auth.uid() and l.lesson_date=p_expected and not l.is_trial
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
 if affected=0 or not exists(select from public.lessons where id=p_id and teacher_id=auth.uid()
   and status='completed' and lesson_date=p_expected and group_id is not distinct from r.group_id) then
   raise exception 'Расписание изменилось. Обновите страницу.';
 end if;
 return affected;
end $$;
revoke all on function public.teacher_complete_lesson(uuid,timestamptz) from public,anon;
grant execute on function public.teacher_complete_lesson(uuid,timestamptz) to authenticated;
