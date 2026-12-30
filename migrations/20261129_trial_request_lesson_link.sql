-- Ensure trial requests can be linked to the lesson booked from the schedule.
-- Existing deployments may already have this field; keep the migration additive.
ALTER TABLE public.trial_requests
  ADD COLUMN IF NOT EXISTS converted_lesson_id uuid
  REFERENCES public.lessons(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS trial_requests_converted_lesson_id_idx
  ON public.trial_requests (converted_lesson_id)
  WHERE converted_lesson_id IS NOT NULL;
