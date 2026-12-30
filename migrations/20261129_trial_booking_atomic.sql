-- Apply after 20261129_trial_request_lesson_link.sql.
-- Check availability/conflicts and link a trial lesson to its request in one transaction.
CREATE OR REPLACE FUNCTION public.admin_confirm_trial_slot(
  p_trial_request_id uuid,
  p_teacher_id uuid,
  p_lesson_start timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.trial_requests%ROWTYPE;
  v_lesson_id uuid;
  v_slot_date date;
  v_slot_hour integer;
  v_slot_minute integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Only an authenticated admin can schedule trial lessons.'
      USING ERRCODE = '42501';
  END IF;

  IF p_lesson_start IS NULL OR p_lesson_start <= now() THEN
    RAISE EXCEPTION 'Trial start must be in the future.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_teacher_id AND role = 'teacher'
      AND id <> 'd492122c-5d5b-41ad-aae9-e01c044fd77f'::uuid
  ) THEN
    RAISE EXCEPTION 'Teacher not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request
  FROM public.trial_requests
  WHERE id = p_trial_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trial request not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status NOT IN ('new', 'pending', 'confirmed') OR COALESCE(v_request.archived, false) THEN
    RAISE EXCEPTION 'This request is not open for trial scheduling.' USING ERRCODE = '22023';
  END IF;

  v_lesson_id := v_request.converted_lesson_id;
  v_slot_date := (p_lesson_start AT TIME ZONE 'Europe/Moscow')::date;
  v_slot_hour := EXTRACT(HOUR FROM p_lesson_start AT TIME ZONE 'Europe/Moscow')::integer;
  v_slot_minute := EXTRACT(MINUTE FROM p_lesson_start AT TIME ZONE 'Europe/Moscow')::integer;
  IF v_slot_minute NOT IN (0, 30) THEN
    RAISE EXCEPTION 'Trial starts must align to 30-minute increments.' USING ERRCODE = '22023';
  END IF;
  IF v_slot_date <> ((p_lesson_start + interval '30 minutes') AT TIME ZONE 'Europe/Moscow')::date THEN
    RAISE EXCEPTION 'Trial lesson cannot cross the school day boundary.' USING ERRCODE = '22023';
  END IF;

  -- Serialize same-teacher/same-day bookings to avoid simultaneous double booking.
  PERFORM pg_advisory_xact_lock(hashtext(p_teacher_id::text), (v_slot_date - DATE '2000-01-01')::integer);

  IF NOT EXISTS (
    SELECT 1 FROM public.teacher_availability
    WHERE teacher_id = p_teacher_id AND slot_date = v_slot_date AND hour = v_slot_hour
  ) THEN
    RAISE EXCEPTION 'Teacher is not available for this slot.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.lessons l
    WHERE l.teacher_id = p_teacher_id
      AND l.status = 'upcoming'
      AND (v_lesson_id IS NULL OR l.id <> v_lesson_id)
      AND l.lesson_date < p_lesson_start + interval '30 minutes'
      AND l.lesson_date + make_interval(mins => COALESCE(l.duration_minutes, 60)) > p_lesson_start
  ) THEN
    RAISE EXCEPTION 'Teacher already has a lesson in this time range.' USING ERRCODE = '23P01';
  END IF;

  IF v_lesson_id IS NULL THEN
    INSERT INTO public.lessons (
      student_id, teacher_id, lesson_date, topic, duration_minutes,
      guest_name, guest_contact, is_trial, status
    ) VALUES (
      NULL, p_teacher_id, p_lesson_start, 'Пробный урок', 30,
      COALESCE(v_request.full_name, 'Пробный ученик'),
      COALESCE(v_request.contact_telegram, v_request.contact_phone, v_request.contact),
      true, 'upcoming'
    ) RETURNING id INTO v_lesson_id;
  ELSE
    UPDATE public.lessons
    SET student_id = NULL,
        teacher_id = p_teacher_id,
        lesson_date = p_lesson_start,
        topic = 'Пробный урок',
        duration_minutes = 30,
        guest_name = COALESCE(v_request.full_name, 'Пробный ученик'),
        guest_contact = COALESCE(v_request.contact_telegram, v_request.contact_phone, v_request.contact),
        is_trial = true,
        status = 'upcoming',
        pay_despite_cancel = false
    WHERE id = v_lesson_id AND is_trial = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked trial lesson not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  UPDATE public.trial_requests
  SET status = 'confirmed',
      confirmed_at = now(),
      confirmed_slot = p_lesson_start,
      assigned_teacher_id = p_teacher_id,
      converted_lesson_id = v_lesson_id
  WHERE id = p_trial_request_id;

  RETURN v_lesson_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_confirm_trial_slot(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_confirm_trial_slot(uuid, uuid, timestamptz) TO authenticated;
