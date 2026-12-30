-- After 20261228_lesson_check_callbacks. Does not schedule jobs or send messages.
-- Keep the hourly entry point for compatibility. The separate fast trial job is unchanged.
create or replace function public.auto_complete_past_lessons()
returns void language sql security invoker set search_path='' as $$
 update public.lessons set status='completed'
 where is_trial is true and status='upcoming'
 and lesson_date < now()-interval '2 hours'
 and lesson_date+make_interval(mins=>coalesce(duration_minutes,30))<=now()
$$;

create or replace function public.get_payment_remaining(
 p_payment_id uuid,p_lessons_included integer,p_lessons_used integer
) returns integer language sql stable security invoker set search_path='' as $$
 select greatest(0,coalesce(p_lessons_included,0)-
   greatest(coalesce(p_lessons_used,0),count(*)::integer))
 from public.lessons
 where payment_id=p_payment_id and status='completed' and not coalesce(is_trial,false)
$$;

-- One paid row per teacher, group and start. Individual and trial IDs remain distinct.
create or replace view public.york_paid_sessions with (security_invoker=true) as
 select distinct on (l.teacher_id,l.lesson_date,l.group_id,
   case when l.group_id is null or l.is_trial then l.id end)
   l.id,l.teacher_id,l.student_id,l.lesson_date,l.group_id,l.status,l.is_trial,l.pay_despite_cancel,
   coalesce(l.duration_minutes,case when l.is_trial then 30 else 60 end) as duration_minutes,
   case when not coalesce(l.is_trial,false) and (l.group_id is not null or s.format='CREW')
     then coalesce(nullif(t.rate_crew,0),nullif(cfg.rate_crew,0),500)
     else coalesce(nullif(t.rate_solo,0),nullif(cfg.rate_solo,0),600) end as hourly_rate
 from public.lessons l join public.profiles t on t.id=l.teacher_id
 left join public.profiles s on s.id=l.student_id
 left join public.pricing_settings cfg on cfg.id=1
 where (l.is_trial or l.student_id is not null)
   and (l.status='completed' or (l.status='cancelled' and l.pay_despite_cancel is true))
   and l.lesson_date + make_interval(mins=>coalesce(l.duration_minutes,case when l.is_trial then 30 else 60 end))<=now()
 order by l.teacher_id,l.lesson_date,l.group_id,
   case when l.group_id is null or l.is_trial then l.id end,
   (l.status='completed') desc,l.id;
revoke all on public.york_paid_sessions from public,anon,authenticated;
grant select on public.york_paid_sessions to service_role;

create or replace function public.teacher_pay_total(p_teacher uuid,p_from date,p_to date)
returns numeric language sql stable security invoker set search_path='' as $$
 select coalesce(sum(l.duration_minutes*l.hourly_rate/60.0),0)
 from public.york_paid_sessions l where l.teacher_id=p_teacher
 and l.lesson_date>= (p_from::timestamp at time zone 'Europe/Moscow')
 and l.lesson_date< (p_to::timestamp at time zone 'Europe/Moscow')
$$;
revoke all on function public.auto_complete_past_lessons(),public.teacher_pay_total(uuid,date,date),
 public.get_payment_remaining(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.teacher_pay_total(uuid,date,date),
 public.get_payment_remaining(uuid,integer,integer) to service_role;

-- Preserve the existing senders, their templates, period filters, logs and recipients.
-- Fail closed if the previous calculation is different. No dummy senders on clean installs.
do $patch$
declare
 name_ text; fn regprocedure; before_ text; after_ text;
 src constant text:='\mfrom[[:space:]]+(public\.)?lessons[[:space:]]+(as[[:space:]]+)?l\M';
 rate constant text:='case\s+when\s+s\.format\s*=\s*''CREW''\s+then\s+coalesce\(t2\.rate_crew,\s*600\)\s+else\s+coalesce\(t2\.rate_solo,\s*500\)\s+end';
begin
 foreach name_ in array array['send_salary_day_before_reminder','send_teacher_salary_notifications'] loop
   fn:=to_regprocedure('public.'||name_||'()');
   if fn is null then
     if exists(select from pg_proc where pronamespace='public'::regnamespace and proname=name_) then
       raise exception 'Inspect sender signature %',name_;
     end if;
     continue;
   end if;
   before_:=pg_get_functiondef(fn);
   if before_ like '%public.york_paid_sessions l%' and before_ like '%l.hourly_rate%' then continue;end if;
   if regexp_count(before_,src,1,'i')<>1 or regexp_count(before_,rate,1,'i')<>1 then
     raise exception 'Inspect salary calculation in % before upgrading',name_;
   end if;
   after_:=regexp_replace(before_,src,'from public.york_paid_sessions l','i');
   after_:=regexp_replace(after_,rate,'l.hourly_rate','i');
   execute after_;
 end loop;
end $patch$;
