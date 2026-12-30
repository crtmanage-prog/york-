-- Allow the public Talk Club form to submit only applicant-provided fields.
-- Workflow state and assignment columns must keep their database defaults.

drop policy if exists "public insert talk club leads" on public.talk_club_leads;
create policy "public insert talk club leads" on public.talk_club_leads
  for insert to anon, authenticated
  with check (
    workflow_status = 'new'
    and archived = false
    and assigned_group_id is null
    and linked_student_id is null
    and first_meeting_date is null
    and processed_at is null
  );

revoke insert on table public.talk_club_leads from anon, authenticated;
grant insert (
  full_name,
  contact,
  is_existing_student,
  timezone,
  level,
  preferred_days,
  preferred_time_of_day,
  referrer_name,
  comment
) on table public.talk_club_leads to anon, authenticated;
