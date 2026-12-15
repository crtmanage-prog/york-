-- Private images embedded in teacher feedback for homework reviews.
-- Object path: <teacher-id>/homework-feedback/<homework-id>/<timestamp>_<encoded-name>

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('homework-feedback', 'homework-feedback', false, 10485760, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "teacher upload homework feedback images" on storage.objects;
create policy "teacher upload homework feedback images"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'homework-feedback'
  and (storage.foldername(name))[2] = 'homework-feedback'
  and (storage.foldername(name))[1] = auth.uid()::text
  and exists (
    select 1 from public.homework h
    where h.id::text = (storage.foldername(name))[3]
      and h.teacher_id = auth.uid()
  )
);

drop policy if exists "teacher read own homework feedback images" on storage.objects;
create policy "teacher read own homework feedback images"
on storage.objects for select to authenticated
using (
  bucket_id = 'homework-feedback'
  and (storage.foldername(name))[2] = 'homework-feedback'
  and (storage.foldername(name))[1] = auth.uid()::text
  and exists (
    select 1 from public.homework h
    where h.id::text = (storage.foldername(name))[3]
      and h.teacher_id = auth.uid()
  )
);

drop policy if exists "teacher delete own homework feedback images" on storage.objects;
create policy "teacher delete own homework feedback images"
on storage.objects for delete to authenticated
using (
  bucket_id = 'homework-feedback'
  and (storage.foldername(name))[2] = 'homework-feedback'
  and (storage.foldername(name))[1] = auth.uid()::text
  and exists (
    select 1 from public.homework h
    where h.id::text = (storage.foldername(name))[3]
      and h.teacher_id = auth.uid()
  )
);

drop policy if exists "student read linked homework feedback images" on storage.objects;
create policy "student read linked homework feedback images"
on storage.objects for select to authenticated
using (
  bucket_id = 'homework-feedback'
  and (storage.foldername(name))[2] = 'homework-feedback'
  and exists (
    select 1 from public.homework h
    where h.id::text = (storage.foldername(name))[3]
      and h.student_id = auth.uid()
      and h.teacher_id::text = (storage.foldername(name))[1]
      and position(name in coalesce(h.teacher_feedback, '')) > 0
  )
);
