-- Atomically verify a paid package belongs to the selected student and link it
-- to the trial request used for teacher conversion reporting.
-- Apply after 20261126_trial_request_conversion_links.sql.
CREATE OR REPLACE FUNCTION public.admin_link_trial_payment(
  p_trial_request_id uuid,
  p_student_id uuid,
  p_payment_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.trial_requests%ROWTYPE;
  v_payment public.payments%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Only an authenticated admin can link a trial payment.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request
  FROM public.trial_requests
  WHERE id = p_trial_request_id
  FOR UPDATE;
  IF NOT FOUND OR COALESCE(v_request.archived, false) THEN
    RAISE EXCEPTION 'Trial request not found or archived.' USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status IS DISTINCT FROM 'completed'
     OR v_request.attended IS DISTINCT FROM true
     OR v_request.outcome_result IS DISTINCT FROM 'Купил абонемент' THEN
    RAISE EXCEPTION 'Record an attended purchase outcome before linking a payment.'
      USING ERRCODE = '22023';
  END IF;
  IF v_request.converted_lesson_id IS NULL OR v_request.assigned_teacher_id IS NULL THEN
    RAISE EXCEPTION 'A confirmed trial lesson with an assigned teacher is required for teacher conversion reporting.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.lessons l
    JOIN public.profiles t ON t.id = l.teacher_id
    WHERE l.id = v_request.converted_lesson_id
      AND l.is_trial = true
      AND l.status = 'completed'
      AND l.teacher_id = v_request.assigned_teacher_id
      AND t.role = 'teacher'
      AND t.id <> 'd492122c-5d5b-41ad-aae9-e01c044fd77f'::uuid
  ) THEN
    RAISE EXCEPTION 'The completed trial lesson must belong to the assigned teacher.'
      USING ERRCODE = '22023';
  END IF;

  IF p_student_id = '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid
     OR NOT EXISTS (
       SELECT 1 FROM public.profiles
       WHERE id = p_student_id AND role = 'student'
     ) THEN
    RAISE EXCEPTION 'Student not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;
  IF NOT FOUND OR v_payment.student_id IS DISTINCT FROM p_student_id
     OR COALESCE(v_payment.status, '') NOT IN ('active', 'expired') THEN
    RAISE EXCEPTION 'Payment must be paid and belong to the selected student.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.trial_requests
  SET converted_student_id = p_student_id,
      converted_payment_id = p_payment_id,
      no_show_notice_timing = NULL
  WHERE id = p_trial_request_id;

  RETURN p_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_link_trial_payment(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_link_trial_payment(uuid, uuid, uuid) TO authenticated;
