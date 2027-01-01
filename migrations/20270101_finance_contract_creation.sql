-- Contract copies retain the number of the source while issued numbers stay unique.
alter table public.payments
  add column contract_source_payment_id uuid,
  add column contract_starts_on date,
  add constraint payments_contract_source_owner_fkey
    foreign key (contract_source_payment_id, student_id)
    references public.payments (id, student_id),
  add constraint payments_contract_source_not_self
    check (contract_source_payment_id is null or contract_source_payment_id <> id);

create unique index payments_issued_contract_number_unique_idx
  on public.payments (contract_number)
  where contract_source_payment_id is null
    and contract_number is not null and length(btrim(contract_number)) > 0;
drop index public.payments_contract_number_unique_idx;

alter table public.payment_contracts add column representative_full_name text;

create or replace function public.admin_save_payment_contract(
  p_payment jsonb, p_student jsonb, p_file jsonb, p_source uuid
) returns uuid
language plpgsql
security invoker
set search_path = public, storage, pg_catalog
as $$
declare
  target_payment_id uuid := (p_payment->>'id')::uuid;
  target_student_id uuid := coalesce((p_student->>'id')::uuid, (p_payment->>'student_id')::uuid);
  package_format text := p_payment->>'package_format';
  contract_number text := btrim(p_payment->>'contract_number');
  contract_date date := (p_payment->>'contract_date')::date;
  starts_on date := (p_payment->>'contract_starts_on')::date;
  package_status text := p_payment->>'status';
  lesson_count integer := (p_payment->>'lessons_included')::integer;
  package_amount numeric := (p_payment->>'amount')::numeric;
  file_path text := p_file->>'path';
  representative_name text := nullif(btrim(p_file->>'representative_full_name'), '');
  source_payment public.payments%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Действие доступно администратору.' using errcode = '42501';
  end if;
  if target_payment_id is null or target_student_id is null or starts_on is null
    or coalesce(package_format, '') not in ('SOLO', 'CREW', 'TALK_CLUB')
    or coalesce(package_status, '') not in ('pending', 'active')
    or coalesce(lesson_count, 0) < 1 or package_amount is null or package_amount < 0
    or package_amount <> trunc(package_amount) then
    raise exception 'Проверьте данные абонемента.' using errcode = '22023';
  end if;
  if file_path is null or file_path not like target_payment_id::text || '/%'
    or not exists (
      select 1 from storage.objects obj
      where obj.bucket_id = 'york-payment-contracts' and obj.name = file_path
        and obj.metadata->>'mimetype' = p_file->>'content_type'
        and (obj.metadata->>'size')::bigint = (p_file->>'size_bytes')::bigint
    ) then
    raise exception 'Загруженный файл договора не найден.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(target_student_id::text, 0));
  if p_student is not null then
    if nullif(btrim(p_student->>'full_name'), '') is null or p_source is not null then
      raise exception 'Укажите имя нового ученика.' using errcode = '22023';
    end if;
    insert into public.profiles (id, full_name, role, format, contact_telegram, contact_phone)
    values (target_student_id, btrim(p_student->>'full_name'), 'student',
      case when package_format = 'CREW' then 'CREW' else 'SOLO' end,
      nullif(btrim(p_student->>'contact_telegram'), ''),
      nullif(btrim(p_student->>'contact_phone'), ''));
  elsif not exists (select 1 from public.profiles p where p.id = target_student_id and p.role = 'student') then
    raise exception 'Профиль ученика не найден.' using errcode = '22023';
  end if;
  if exists (select 1 from public.payments p where p.student_id = target_student_id and p.status = 'pending') then
    raise exception 'У ученика уже есть неоплаченный абонемент.' using errcode = '22023';
  end if;
  if p_source is not null then
    select p.* into source_payment from public.payments p
      join public.payment_contracts c on c.payment_id = p.id and c.student_id = p.student_id
      where p.id = p_source and p.student_id = target_student_id;
    if not found or source_payment.contract_number is null then
      raise exception 'Договор ученика для продления не найден.' using errcode = '22023';
    end if;
    contract_number := source_payment.contract_number;
    contract_date := source_payment.contract_date;
    select c.representative_full_name into representative_name
      from public.payment_contracts c where c.payment_id = p_source;
  elsif contract_date is null or coalesce(contract_number, '') !~ '^[0-9]{4}-[0-9]{3,}$'
    or left(contract_number, 4) <> to_char(contract_date, 'YYYY') then
    raise exception 'Проверьте номер и дату договора.' using errcode = '22023';
  end if;
  insert into public.payments (
    id, student_id, package_format, status, lessons_included, lessons_used, amount, paid_at,
    contract_number, contract_date, contract_source_payment_id, contract_starts_on
  ) values (
    target_payment_id, target_student_id, package_format, package_status, lesson_count, 0, package_amount,
    case when package_status = 'active' then (now() at time zone 'Europe/Moscow')::date end,
    contract_number, contract_date, p_source, starts_on
  );
  insert into public.payment_contracts (
    payment_id, student_id, storage_path, file_name, content_type, size_bytes, uploaded_by, representative_full_name
  ) values (
    target_payment_id, target_student_id, file_path, p_file->>'file_name', p_file->>'content_type',
    (p_file->>'size_bytes')::bigint, auth.uid(), representative_name
  );
  return target_payment_id;
end;
$$;

revoke all on function public.admin_save_payment_contract(jsonb, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.admin_save_payment_contract(jsonb, jsonb, jsonb, uuid) to authenticated;
