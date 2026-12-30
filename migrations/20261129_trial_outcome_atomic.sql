-- Save a trial outcome and its teacher-payable lesson state atomically.
-- RLS remains in force (SECURITY INVOKER); only authenticated admins may call it.
CREATE OR REPLACE FUNCTION public.admin_record_trial_outcome(
  p_trial_request_id uuid,
  p_attended boolean,
  p_outcome_result text,
  p_outcome_reason text,
  p_outcome_comment text,
  p_no_show_notice_timing text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lesson_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Only an authenticated admin can record a trial outcome.'
      USING ERRCODE = '42501';
  END IF;

  IF p_attended IS NULL OR (p_attended AND p_no_show_notice_timing IS NOT NULL)
     OR (NOT p_attended AND (p_no_show_notice_timing IS NULL OR p_no_show_notice_timing NOT IN ('at_least_24h', 'under_24h_or_none'))) THEN
    RAISE EXCEPTION 'Invalid attendance or no-show notice timing.'
      USING ERRCODE = '22023';
  END IF;

  IF p_outcome_result IS NULL
     OR p_outcome_result NOT IN ('Купил абонемент', 'Думает', 'Не подошло', 'Не пришёл')
     OR (p_attended AND p_outcome_result = 'Не пришёл')
     OR (NOT p_attended AND p_outcome_result <> 'Не пришёл')
     OR (p_outcome_result <> 'Купил абонемент' AND NULLIF(BTRIM(p_outcome_reason), '') IS NULL) THEN
    RAISE EXCEPTION 'Invalid trial outcome or missing reason.'
      USING ERRCODE = '22023';
  END IF;

  SELECT converted_lesson_id INTO v_lesson_id
  FROM public.trial_requests
  WHERE id = p_trial_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trial request not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.trial_requests
  SET status = 'completed',
      attended = p_attended,
      outcome_result = p_outcome_result,
      outcome_reason = p_outcome_reason,
      outcome_comment = p_outcome_comment,
      no_show_notice_timing = p_no_show_notice_timing,
      converted_student_id = CASE WHEN p_outcome_result = 'Купил абонемент' THEN converted_student_id ELSE NULL END,
      converted_payment_id = CASE WHEN p_outcome_result = 'Купил абонемент' THEN converted_payment_id ELSE NULL END
  WHERE id = p_trial_request_id;

  IF v_lesson_id IS NOT NULL THEN
    UPDATE public.lessons
    SET status = CASE WHEN p_attended THEN 'completed' ELSE 'cancelled' END,
        duration_minutes = 30,
        pay_despite_cancel = (NOT p_attended AND p_no_show_notice_timing = 'under_24h_or_none')
    WHERE id = v_lesson_id AND is_trial = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked trial lesson not found or is not a trial.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  RETURN v_lesson_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_record_trial_outcome(uuid, boolean, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_record_trial_outcome(uuid, boolean, text, text, text, text) TO authenticated;
