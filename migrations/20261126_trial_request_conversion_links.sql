-- Add explicit, auditable links from trial requests to student/payment records.
-- Additive only; existing trial outcomes and payments remain intact.
ALTER TABLE public.trial_requests
  ADD COLUMN IF NOT EXISTS outcome_reason text,
  ADD COLUMN IF NOT EXISTS converted_student_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS converted_payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS trial_requests_converted_student_id_idx
  ON public.trial_requests (converted_student_id)
  WHERE converted_student_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS trial_requests_converted_payment_id_uidx
  ON public.trial_requests (converted_payment_id)
  WHERE converted_payment_id IS NOT NULL;
