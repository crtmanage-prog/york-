-- Preserve the format of each purchased lesson package independently from the student's current profile format.
-- Legacy rows are backfilled only when the profile format has an unambiguous SOLO/CREW value.

alter table public.payments
  add column if not exists package_format text;

update public.payments p
set package_format = upper(btrim(pr.format))
from public.profiles pr
where p.student_id = pr.id
  and p.package_format is null
  and upper(btrim(coalesce(pr.format, ''))) in ('SOLO', 'CREW');

alter table public.payments
  drop constraint if exists payments_package_format_check;

alter table public.payments
  add constraint payments_package_format_check
  check (package_format is null or package_format in ('SOLO', 'CREW'));
