-- Draft migration for the Talk Club admin workflow.
-- Review and apply manually in Supabase only when the redesigned admin is
-- being connected. This migration is intentionally additive.

alter table public.groups
  add column if not exists is_talk_club boolean not null default false;

alter table public.talk_club_leads
  add column if not exists workflow_status text not null default 'new',
  add column if not exists assigned_group_id uuid references public.groups(id) on delete set null,
  add column if not exists linked_student_id uuid references public.profiles(id) on delete set null,
  add column if not exists first_meeting_date date,
  add column if not exists processed_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'talk_club_leads_workflow_status_check'
      and conrelid = 'public.talk_club_leads'::regclass
  ) then
    alter table public.talk_club_leads
      add constraint talk_club_leads_workflow_status_check
      check (workflow_status in ('new', 'working', 'assigned', 'closed'));
  end if;
end;
$$;

create index if not exists talk_club_leads_status_created_idx
  on public.talk_club_leads (workflow_status, created_at desc);

create index if not exists talk_club_leads_group_idx
  on public.talk_club_leads (assigned_group_id)
  where assigned_group_id is not null;

-- Assignment is implemented by admin_enroll_talk_club_member in the membership migration.
-- It preserves the student primary format and teacher assignment.
