-- Requires 20261224_admin_group_sessions. Apply in one transaction.
-- valid_until is a planned end date, never a reason to burn a lesson.
lock table public.lessons, public.payments in share row exclusive mode;

-- Keep explicit formats. Only infer a missing one when the evidence agrees.
with formats as (
 select p.id, count(distinct case when l.group_id is null then 'SOLO'
   when g.is_talk_club then 'TALK_CLUB' else 'CREW' end) kinds,
   min(case when l.group_id is null then 'SOLO' when g.is_talk_club then 'TALK_CLUB' else 'CREW' end) kind
 from public.payments p join public.lessons l on l.payment_id=p.id
 left join public.groups g on g.id=l.group_id
 where p.package_format is null and not coalesce(l.is_trial,false)
 group by p.id
)
update public.payments p set package_format=f.kind from formats f
where p.id=f.id and f.kinds=1;

update public.payments p set package_format=upper(trim(s.format))
from public.profiles s where s.id=p.student_id and p.package_format is null
 and upper(trim(s.format)) in ('SOLO','CREW')
 and not exists(select from public.lessons where payment_id=p.id);

do $check$
begin
 if exists(select from public.payments p join public.lessons l on l.payment_id=p.id
   left join public.groups g on g.id=l.group_id
   where l.student_id is distinct from p.student_id or l.is_trial or
   p.package_format is distinct from case when l.group_id is null then 'SOLO' when g.is_talk_club then 'TALK_CLUB' else 'CREW' end)
 then raise exception 'Check lesson owner and package format before migration'; end if;
end $check$;

-- Do not erase manual deductions that predate lesson history.
with balances as (
 select p.id, greatest(coalesce(p.lessons_used,0),count(l.id) filter(where l.status='completed')) as used,
   max((l.lesson_date at time zone 'Europe/Moscow')::date) filter(where l.status in ('completed','upcoming')) as last_day
 from public.payments p left join public.lessons l on l.payment_id=p.id
 where p.status in ('active','expired') and p.paid_at is not null
 group by p.id
)
update public.payments p set lessons_used=b.used,
 status=case when b.used>=p.lessons_included then 'expired' else 'active' end,
 valid_until=case when p.valid_until is not null then greatest(p.valid_until,b.last_day) end
from balances b where b.id=p.id and p.lessons_included>0
 and (p.lessons_used is distinct from b.used or (p.status='expired')<>(b.used>=p.lessons_included) or p.valid_until<b.last_day);

-- A date-only expiry job must not close a paid package with lessons left.
create or replace function public.york_package_state() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.package_format is null then
   select upper(trim(format)) into new.package_format from public.profiles
   where id=new.student_id and upper(trim(format)) in ('SOLO','CREW');
 end if;
 if new.status in ('active','expired') and new.paid_at is not null and new.lessons_included>0 then
   if new.lessons_used>new.lessons_included or new.lessons_used<0 then
     raise exception 'Недопустимый остаток занятий';
   end if;
   new.status:=case when new.lessons_used>=new.lessons_included then 'expired' else 'active' end;
 end if;
 return new;
end $$;
drop trigger if exists york_package_state on public.payments;
create trigger york_package_state before insert or update of status,lessons_used,lessons_included,paid_at
on public.payments for each row execute function public.york_package_state();

-- Use deltas under payment locks, including reversals and payment reassignment.
create or replace function public.york_lesson_balance() returns trigger
language plpgsql security definer set search_path='' as $$
declare prev uuid; nxt uuid; debit int:=0; credit int:=0; day_key date; pkg public.payments; kind text; delta int;
begin
 if tg_op<>'INSERT' then
   prev:=old.payment_id;
   if old.status='completed' then credit:=1; end if;
 end if;
 if tg_op<>'DELETE' then
   nxt:=new.payment_id;
   if new.status='completed' then debit:=1; end if;
   if new.status in ('completed','upcoming') then day_key:=(new.lesson_date at time zone 'Europe/Moscow')::date; end if;
 end if;
 for pkg in select * from public.payments where id in (prev,nxt) order by id for update loop
   delta:=0;
   if pkg.id=prev then delta:=-credit; end if;
   if pkg.id=nxt then
     kind:='SOLO';
     if new.group_id is not null then
       select case when is_talk_club then 'TALK_CLUB' else 'CREW' end into strict kind from public.groups where id=new.group_id;
     end if;
     if new.is_trial or pkg.student_id is distinct from new.student_id or pkg.package_format is distinct from kind then
       raise exception 'Ученик или формат абонемента не совпадает с уроком';
     end if;
     delta:=delta+debit;
   end if;
   if delta>0 and (pkg.status is distinct from 'active' or pkg.paid_at is null or coalesce(pkg.lessons_used,0)>=pkg.lessons_included) then
     raise exception 'Нет оплаченного остатка занятий';
   end if;
   if delta<>0 or (pkg.id=nxt and pkg.valid_until<day_key) then
     update public.payments set lessons_used=coalesce(lessons_used,0)+delta,
       valid_until=case when id=nxt and valid_until<day_key then day_key else valid_until end
     where id=pkg.id;
   end if;
 end loop;
 return null;
end $$;
revoke all on function public.york_lesson_balance() from public,anon,authenticated;
drop trigger if exists york_lesson_balance on public.lessons;
create trigger york_lesson_balance after insert or delete or update of status,payment_id,student_id,group_id,is_trial,lesson_date
on public.lessons for each row execute function public.york_lesson_balance();

create or replace function public.admin_lesson_package(p_lesson public.lessons)
returns uuid language plpgsql security invoker set search_path='' as $$
declare kind text; pkg public.payments; school_day date;
begin
 if not coalesce(public.is_admin(),false) then raise exception 'Нет прав администратора' using errcode='42501'; end if;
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
