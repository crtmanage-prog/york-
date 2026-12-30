-- Only a server-side worker may claim reminders. No jobs or outbound requests on install.
create table if not exists public.lesson_check_reminders (
 id uuid primary key default gen_random_uuid(),
 teacher_id uuid not null,
 session_id uuid not null,
 is_group boolean not null,
 starts_at timestamptz not null,
 claimed_at timestamptz not null default now(),
 state text not null default 'claimed' check (state in ('claimed','sent','unknown','skipped')),
 unique(teacher_id,session_id,is_group,starts_at)
);
alter table public.lesson_check_reminders enable row level security;
revoke all on public.lesson_check_reminders from public,anon,authenticated;
grant select,insert,update on public.lesson_check_reminders to service_role;

-- Require a linked private chat. Exclude stale lessons and mixed or partially confirmed sessions.
create or replace view public.lesson_checks_due with (security_invoker=true) as
select l.teacher_id,coalesce(l.group_id,l.id) session_id,l.group_id is not null is_group,
 l.lesson_date starts_at, to_jsonb(t)->>'telegram_chat_id' chat_id,
 case when l.group_id is null then 'SOLO' when g.is_talk_club then 'Talk Club' else 'CREW' end kind
from public.lessons l join public.profiles t on t.id=l.teacher_id and t.role='teacher'
left join public.groups g on g.id=l.group_id
where l.lesson_date between now()-interval '1 day' and now()
 and not coalesce(l.is_trial,false) and l.student_id is not null
 and (to_jsonb(t)->>'telegram_chat_id') ~ '^[1-9][0-9]+$'
 and l.status not in ('cancelled','rescheduled')
group by l.teacher_id,coalesce(l.group_id,l.id),l.group_id,l.lesson_date,t.id,g.is_talk_club
having bool_and(l.status='upcoming' and not coalesce((to_jsonb(l)->>'needs_reschedule')::boolean,false))
 and max(l.lesson_date+make_interval(mins=>coalesce(l.duration_minutes,60))) <= now()-interval '15 minutes';
revoke all on public.lesson_checks_due from public,anon,authenticated;
grant select on public.lesson_checks_due to service_role;

create or replace function public.claim_lesson_check()
returns uuid language sql security invoker set search_path='' as $$
 insert into public.lesson_check_reminders(teacher_id,session_id,is_group,starts_at)
 select d.teacher_id,d.session_id,d.is_group,d.starts_at from public.lesson_checks_due d
 where not exists(select from public.lesson_check_reminders r where
 (r.teacher_id,r.session_id,r.is_group,r.starts_at)=(d.teacher_id,d.session_id,d.is_group,d.starts_at))
 order by d.starts_at,d.session_id limit 1 on conflict do nothing returning id
$$;
revoke all on function public.claim_lesson_check() from public,anon,authenticated;
grant execute on function public.claim_lesson_check() to service_role;

create or replace view public.pending_lesson_checks with (security_invoker=true) as
 select r.id,d.chat_id,d.kind,d.starts_at from public.lesson_check_reminders r
 join public.lesson_checks_due d using(teacher_id,session_id,is_group,starts_at)
 where r.state='claimed';
revoke all on public.pending_lesson_checks from public,anon,authenticated;
grant select on public.pending_lesson_checks to service_role;
