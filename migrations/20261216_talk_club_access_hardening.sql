-- Least-privilege access for Talk Club applications and admin workflows.
-- Public forms may submit applications; only admins may read or process them.

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as profile
    where profile.id = auth.uid()
      and profile.role = 'admin'
  );
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

alter table public.talk_club_leads enable row level security;
drop policy if exists demo_readonly_del on public.talk_club_leads;
drop policy if exists demo_readonly_ins on public.talk_club_leads;
drop policy if exists demo_readonly_upd on public.talk_club_leads;
drop policy if exists "admin select talk club leads" on public.talk_club_leads;
drop policy if exists "admin update talk club leads" on public.talk_club_leads;
drop policy if exists "public insert talk club leads" on public.talk_club_leads;
create policy "admin select talk club leads" on public.talk_club_leads
  for select to authenticated using (public.is_admin());
create policy "admin update talk club leads" on public.talk_club_leads
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "public insert talk club leads" on public.talk_club_leads
  for insert to anon, authenticated with check (true);

revoke all on table public.talk_club_leads from public, anon, authenticated;
grant insert on table public.talk_club_leads to anon, authenticated;
grant select, update on table public.talk_club_leads to authenticated;

-- Remove the obsolete RPC that changed a student's primary SOLO/CREW profile.
drop function if exists public.admin_assign_talk_club_lead(uuid, uuid, uuid, date);

revoke all on function public.admin_set_group_talk_club(uuid, boolean) from public, anon;
revoke all on function public.admin_enroll_talk_club_member(uuid, uuid, uuid, date) from public, anon;
revoke all on function public.admin_schedule_group_lesson(uuid, text, timestamptz, integer) from public, anon;
grant execute on function public.admin_set_group_talk_club(uuid, boolean) to authenticated;
grant execute on function public.admin_enroll_talk_club_member(uuid, uuid, uuid, date) to authenticated;
grant execute on function public.admin_schedule_group_lesson(uuid, text, timestamptz, integer) to authenticated;