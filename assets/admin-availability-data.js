/* Read-only availability adapter. It does not contact Supabase until loadWindow(). */
(function (root) {
  'use strict';

  const SCHOOL_TZ = 'Europe/Moscow';
  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const DEMO_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const isDateKey = value => {
    if (!DATE_RE.test(String(value || ''))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const addDateDays = (key, days) => {
    const date = new Date(`${key}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const schoolMidnightIso = key => {
    const [year, month, day] = key.split('-').map(Number);
    const target = Date.UTC(year, month - 1, day);
    let instant = target;
    const format = new Intl.DateTimeFormat('en-GB', {
      timeZone: SCHOOL_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    for (let i = 0; i < 4; i++) {
      const p = Object.fromEntries(format.formatToParts(new Date(instant))
        .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
      const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      const delta = target - represented;
      instant += delta;
      if (!delta) break;
    }
    return new Date(instant).toISOString();
  };

  function createYorkAvailabilityRepository(client) {
    if (!client || typeof client.from !== 'function' || !client.auth?.getUser) {
      throw new Error('Для загрузки занятости нужен авторизованный клиент админки.');
    }

    async function requireAdmin() {
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      const user = authData?.user;
      if (!user) throw new Error('Сессия завершилась. Войдите в админку заново.');
      const { data: profile, error } = await client.from('profiles').select('id,role')
        .eq('id', user.id).maybeSingle();
      if (error) throw error;
      if (profile?.role !== 'admin') throw new Error('Графики занятости доступны только администратору.');
    }

    async function loadWindow(fromDate, throughDate) {
      if (!isDateKey(fromDate) || !isDateKey(throughDate) || fromDate > throughDate) {
        throw new Error('Укажите корректный диапазон дат для загрузки занятости.');
      }
      await requireAdmin();
      const [teachersResult, studentsResult, availabilityResult, lessonsResult] = await Promise.all([
        client.from('profiles').select('id,full_name').eq('role', 'teacher').order('full_name'),
        client.from('profiles').select('id,full_name').eq('role', 'student').order('full_name'),
        client.from('teacher_availability').select('teacher_id,slot_date,hour')
          .gte('slot_date', fromDate).lte('slot_date', throughDate),
        client.from('lessons').select('id,teacher_id,student_id,group_id,guest_name,lesson_date,duration_minutes,status,is_trial')
          .gte('lesson_date', schoolMidnightIso(fromDate))
          .lt('lesson_date', schoolMidnightIso(addDateDays(throughDate, 1)))
          .order('lesson_date')
      ]);
      for (const result of [teachersResult, studentsResult, availabilityResult, lessonsResult]) {
        if (result.error) throw result.error;
      }

      const teachers = (teachersResult.data || []).filter(row => row.id !== DEMO_TEACHER_ID);
      const students = (studentsResult.data || []).filter(row => row.id !== DEMO_STUDENT_ID);
      const teacherIds = new Set(teachers.map(row => row.id));
      const studentsById = new Map(students.map(row => [row.id, row]));
      const seenSlots = new Set();
      const availability = (availabilityResult.data || []).filter(row => {
        if (!teacherIds.has(row.teacher_id)) return false;
        const hour = Number(row.hour);
        if (!isDateKey(row.slot_date) || !Number.isInteger(hour) || hour < 6 || hour > 23) return false;
        const key = `${row.teacher_id}|${row.slot_date}|${hour}`;
        if (seenSlots.has(key)) return false;
        seenSlots.add(key);
        return true;
      });
      const lessons = (lessonsResult.data || [])
        .filter(row => teacherIds.has(row.teacher_id) && row.student_id !== DEMO_STUDENT_ID)
        .map(row => ({ ...row, student: studentsById.get(row.student_id) || null }));

      return Object.freeze({
        teachers,
        availability,
        lessons,
        source: 'supabase',
        timezone: SCHOOL_TZ
      });
    }

    return Object.freeze({ loadWindow, timezone: SCHOOL_TZ });
  }

  root.createYorkAvailabilityRepository = createYorkAvailabilityRepository;
})(typeof window !== 'undefined' ? window : globalThis);
