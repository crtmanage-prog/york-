-- Atomically move a scheduled, non-trial lesson and check both calendars.
-- Uses the same profile/day advisory locks as group lessons and trial booking.
CREATE OR REPLACE FUNCTION public.admin_update_scheduled_lesson(
  p_lesson_id uuid,
  p_teacher_id uuid,
  p_lesson_start timestamptz,
  p_duration_minutes integer
)
RETURNS public.lessons
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_lesson public.lessons%ROWTYPE;
  v_updated public.lessons%ROWTYPE;
  v_lock_id uuid;
  v_start_local timestamp;
  v_end_local timestamp;
  v_school_date date;
  v_day_key integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Only an authenticated admin can move lessons.' USING ERRCODE = '42501';
  END IF;
  IF p_lesson_id IS NULL OR p_teacher_id IS NULL OR p_lesson_start IS NULL THEN
    RAISE EXCEPTION 'Lesson, teacher, and start time are required.' USING ERRCODE = '22023';
  END IF;
  IF p_lesson_start <= now() THEN
    RAISE EXCEPTION 'A scheduled lesson can only be moved to a future time.' USING ERRCODE = '22023';
  END IF;
  IF p_duration_minutes IS NULL OR p_duration_minutes < 15
    OR p_duration_minutes > 180 OR p_duration_minutes % 5 <> 0 THEN
    RAISE EXCEPTION 'Duration must be 15–180 minutes in 5-minute increments.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_teacher_id AND role = 'teacher'
      AND id <> 'd492122c-5d5b-41ad-aae9-e01c044fd77f'::uuid
  ) THEN
    RAISE EXCEPTION 'Teacher not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_lesson
  FROM public.lessons
  WHERE id = p_lesson_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lesson not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_lesson.is_trial THEN
    RAISE EXCEPTION 'Trial lessons must be moved through admin_confirm_trial_slot.' USING ERRCODE = '22023';
  END IF;
  IF v_lesson.group_id IS NOT NULL THEN
    RAISE EXCEPTION 'Group lessons must be moved as a group.' USING ERRCODE = '22023';
  END IF;

  IF v_lesson.status <> 'upcoming' THEN
    RAISE EXCEPTION 'Only upcoming lessons can be moved.' USING ERRCODE = '22023';
  END IF;
  IF v_lesson.student_id = '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid
    OR v_lesson.teacher_id = 'd492122c-5d5b-41ad-aae9-e01c044fd77f'::uuid THEN
    RAISE EXCEPTION 'Demo lessons cannot be changed from the admin schedule.' USING ERRCODE = '22023';
  END IF;

  v_start_local := p_lesson_start AT TIME ZONE 'Europe/Moscow';
  v_end_local := (p_lesson_start + make_interval(mins => p_duration_minutes)) AT TIME ZONE 'Europe/Moscow';
  IF v_start_local::date <> v_end_local::date THEN
    RAISE EXCEPTION 'Lesson cannot cross the school day boundary.' USING ERRCODE = '22023';
  END IF;
  v_school_date := v_start_local::date;
  v_day_key := (v_school_date - DATE '2000-01-01')::integer;

  -- The sorted locks serialize changes sharing a teacher or student with the
  -- group scheduling RPC. Trial booking uses the same teacher/day lock.
  FOR v_lock_id IN
    SELECT DISTINCT lock_ids.id
    FROM unnest(ARRAY[p_teacher_id, v_lesson.student_id]::uuid[]) AS lock_ids(id)
    WHERE lock_ids.id IS NOT NULL
    ORDER BY lock_ids.id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext(v_lock_id::text), v_day_key);
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.lessons l
    WHERE l.id <> v_lesson.id
      AND l.status NOT IN ('cancelled', 'rescheduled')
      AND (l.teacher_id = p_teacher_id OR (v_lesson.student_id IS NOT NULL AND l.student_id = v_lesson.student_id))
      AND l.lesson_date < p_lesson_start + make_interval(mins => p_duration_minutes)
      AND l.lesson_date + make_interval(mins => COALESCE(l.duration_minutes, 60)) > p_lesson_start
  ) THEN
    RAISE EXCEPTION 'Teacher or student already has a lesson in this time range.' USING ERRCODE = '23P01';
  END IF;

  UPDATE public.lessons
  SET teacher_id = p_teacher_id,
      lesson_date = p_lesson_start,
      duration_minutes = p_duration_minutes
  WHERE id = v_lesson.id
  RETURNING * INTO v_updated;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_scheduled_lesson(uuid, uuid, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_scheduled_lesson(uuid, uuid, timestamptz, integer) TO authenticated;
