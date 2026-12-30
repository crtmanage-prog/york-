-- Read-only access needed by student and teacher cabinets for Talk Club lessons.
-- Keeps student primary format and teacher assignment unchanged.

drop policy if exists groups_teacher_select_own on public.groups;
create policy groups_teacher_select_own on public.groups
  for select to authenticated
  using (teacher_id = auth.uid());

drop policy if exists groups_student_scheduled_lessons_select on public.groups;
create policy groups_student_scheduled_lessons_select on public.groups
  for select to authenticated
  using (
    exists (
      select 1 from public.lessons l
      where l.group_id = groups.id and l.student_id = auth.uid()
    )
  );

drop policy if exists talk_club_memberships_related_select on public.talk_club_memberships;
create policy talk_club_memberships_related_select on public.talk_club_memberships
  for select to authenticated
  using (
    student_id = auth.uid()
    or exists (
      select 1 from public.groups g
      where g.id = talk_club_memberships.group_id
        and g.teacher_id = auth.uid()
    )
  );

drop policy if exists profiles_related_select on public.profiles;
create policy profiles_related_select on public.profiles
  for select to authenticated
  using (
    id = auth.uid()
    or teacher_id = auth.uid()
    or exists (
      select 1
      from public.talk_club_memberships m
      join public.groups g on g.id = m.group_id
      where m.student_id = profiles.id
        and m.active
        and g.teacher_id = auth.uid()
    )
    or exists (
      select 1 from public.lessons l
      where l.student_id = auth.uid() and l.teacher_id = profiles.id
    )
  );

drop policy if exists lessons_student_own_select on public.lessons;
create policy lessons_student_own_select on public.lessons
  for select to authenticated
  using (student_id = auth.uid());

drop policy if exists lessons_teacher_own_select on public.lessons;
create policy lessons_teacher_own_select on public.lessons
  for select to authenticated
  using (teacher_id = auth.uid());
