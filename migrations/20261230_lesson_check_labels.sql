-- Server-only display names, scoped to the original teacher and lesson time.
create or replace view public.lesson_check_labels with (security_invoker=true) as
select r.id, case when r.is_group then g.name else s.full_name end as label
from public.lesson_check_reminders r
left join public.lessons l on not r.is_group and l.id=r.session_id
 and l.teacher_id=r.teacher_id and l.lesson_date=r.starts_at
left join public.profiles s on s.id=l.student_id
left join public.groups g on r.is_group and g.id=r.session_id and g.teacher_id=r.teacher_id;
revoke all on public.lesson_check_labels from public,anon,authenticated;
grant select on public.lesson_check_labels to service_role;
