-- Enforce that a payment contract belongs to the same student as its payment.
-- Safe to apply only after verifying existing rows have matching owner IDs.
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS payments_id_student_id_contract_fk_idx
  ON public.payments (id, student_id);

ALTER TABLE public.payment_contracts
  DROP CONSTRAINT IF EXISTS payment_contracts_payment_id_fkey;

ALTER TABLE public.payment_contracts
  ADD CONSTRAINT payment_contracts_payment_student_fkey
  FOREIGN KEY (payment_id, student_id)
  REFERENCES public.payments (id, student_id)
  ON DELETE CASCADE;

COMMIT;
