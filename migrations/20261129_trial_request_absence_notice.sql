-- Record the notice window for a missed trial so teacher payout is auditable.
-- Values: at_least_24h (no payout), under_24h_or_none (pay 30 minutes at SOLO rate).
ALTER TABLE public.trial_requests
  ADD COLUMN IF NOT EXISTS no_show_notice_timing text;

DO $$
BEGIN
  ALTER TABLE public.trial_requests
    ADD CONSTRAINT trial_requests_no_show_notice_timing_check
    CHECK (
      no_show_notice_timing IS NULL
      OR (
        no_show_notice_timing IN ('at_least_24h', 'under_24h_or_none')
        AND attended = false
        AND outcome_result = 'Не пришёл'
      )
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
  END;
$$;

COMMENT ON COLUMN public.trial_requests.no_show_notice_timing IS
  'For a no-show: at_least_24h means no teacher payout; under_24h_or_none means pay 30 minutes at the assigned teacher SOLO hourly rate.';
