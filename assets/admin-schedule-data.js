/*
 * YORK! schedule data adapter.
 * This file only defines the adapter. It performs no reads or writes until
 * createYorkScheduleRepository(client) is called by the authenticated admin.
 */
(function (root) {
  'use strict';

  const SCHOOL_TZ = 'Europe/Moscow';
  const HIDDEN_DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const HIDDEN_DEMO_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';

  function schoolDateKey(value) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: SCHOOL_TZ, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(value)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function toSchoolIso(localDateTime, timeZone = SCHOOL_TZ) {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(localDateTime || ''));
    if (!match) throw new Error('Укажите корректные дату и время.');
    const [year, month, day, hour, minute] = match.slice(1).map(Number);
    const target = Date.UTC(year, month - 1, day, hour, minute);
    const check = new Date(target);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day
      || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
      throw new Error('Укажите существующие дату и время.');
    }
    let instant = target;
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    for (let i = 0; i < 4; i++) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(instant))
        .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
      const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
      const delta = target - represented;
      instant += delta;
      if (!delta) break;
    }
    const result = new Date(instant);
    if (Number.isNaN(result.getTime())) throw new Error('Не удалось разобрать дату и время.');
    return result.toISOString();
  }

  function createYorkScheduleRepository(client) {
    if (!client || typeof client.from !== 'function') {
      throw new Error('Для расписания нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      if (typeof client.auth?.getUser !== 'function') throw new Error('Нужна авторизация администратора.');
      const { data, error } = await client.auth.getUser();
      if (error || !data?.user) throw new Error('Войдите в админку, чтобы работать с расписанием.');
      const { data: profile, error: profileError } = await client.from('profiles')
        .select('role').eq('id', data.user.id).maybeSingle();
      if (profileError) throw profileError;
      if (profile?.role !== 'admin') throw new Error('Это действие доступно только администратору.');
      return data.user;
    }

    async function requireTeacher(teacherId) {
      if (!teacherId || teacherId === HIDDEN_DEMO_TEACHER_ID) throw new Error('Выберите действующего преподавателя.');
      const { data, error } = await client.from('profiles').select('id')
        .eq('id', teacherId).eq('role', 'teacher').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Преподаватель не найден. Обновите список и попробуйте ещё раз.');
    }

    async function loadWindow(startIso, endIso) {
      await requireAdmin();
      if (!Number.isFinite(new Date(startIso).getTime()) || !Number.isFinite(new Date(endIso).getTime())
        || new Date(startIso) >= new Date(endIso)) throw new Error('Укажите корректный период расписания.');
      const schoolStart = schoolDateKey(startIso);
      const schoolEnd = schoolDateKey(endIso);
      const [teachersResult, studentsResult, groupsResult, lessonsResult, availabilityResult] = await Promise.all([
        client.from('profiles').select('id,full_name,role,meeting_url,backup_meeting_url,format').eq('role', 'teacher').order('full_name'),
        client.from('profiles').select('id,full_name,role,format').eq('role', 'student').order('full_name'),
        client.from('groups').select('id,name,is_talk_club'),
        client.from('lessons').select('*').gte('lesson_date', startIso).lt('lesson_date', endIso).order('lesson_date'),
        client.from('teacher_availability').select('*')
          .gte('slot_date', schoolStart).lt('slot_date', schoolEnd)
      ]);
      for (const result of [teachersResult, studentsResult, groupsResult, lessonsResult, availabilityResult]) {
        if (result.error) throw result.error;
      }

      const teachers = (teachersResult.data || []).filter(row => row.id !== HIDDEN_DEMO_TEACHER_ID);
      const students = (studentsResult.data || []).filter(row => row.id !== HIDDEN_DEMO_STUDENT_ID);
      const teachersById = new Map(teachers.map(row => [row.id, row]));
      const studentsById = new Map(students.map(row => [row.id, row]));
      const groupsById = new Map((groupsResult.data || []).map(row => [row.id, row]));
      const lessons = (lessonsResult.data || [])
        .filter(row => row.student_id !== HIDDEN_DEMO_STUDENT_ID && row.teacher_id !== HIDDEN_DEMO_TEACHER_ID)
        .map(row => ({
          ...row,
          student: studentsById.get(row.student_id) || null,
          teacher: teachersById.get(row.teacher_id) || null,
          group: groupsById.get(row.group_id) || null
        }));

      return {
        teachers,
        students,
        lessons,
        availability: (availabilityResult.data || []).filter(row => row.teacher_id !== HIDDEN_DEMO_TEACHER_ID),
        source: 'supabase',
        timezone: SCHOOL_TZ
      };
    }

    function bookingMessage(error) {
      if (error.code === '23P01') return 'У преподавателя уже есть занятие в это время. Выберите другое окно.';
      if (error.message === 'Teacher is not available for this slot.') return 'Преподаватель не отметил этот час как свободный.';
      if (error.message === 'Trial starts must align to 30-minute increments.') return 'Выберите начало часа или половину часа.';
      return error.message || String(error);
    }

    async function createTrial({ teacherId, name, contact, localDateTime, durationMinutes = 30 }) {
      await requireAdmin();
      const fullName = String(name || '').trim();
      const cleanContact = String(contact || '').trim();
      const duration = Number(durationMinutes);
      if (!teacherId || !fullName || !cleanContact) throw new Error('Укажите преподавателя, имя ученика и контакт для связи.');
      if (duration !== 30) throw new Error('Пробный урок длится 30 минут.');
      await requireTeacher(teacherId);
      const lessonIso = toSchoolIso(localDateTime);
      if (new Date(lessonIso).getTime() <= Date.now()) throw new Error('Для нового пробного выберите будущее время.');
      const isTelegramHandle = /^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(cleanContact);
      const tgHandle = isTelegramHandle ? cleanContact.replace(/^@/, '') : null;
      const requestPayload = {
        full_name: fullName,
        contact: cleanContact || null,
        contact_phone: tgHandle ? null : (cleanContact || null),
        contact_telegram: tgHandle,
        status: 'new'
      };
      const { data: request, error: requestError } = await client.from('trial_requests')
        .insert(requestPayload).select('id').single();
      if (requestError) throw requestError;
      const booking = await client.rpc('admin_confirm_trial_slot', {
        p_trial_request_id: request.id, p_teacher_id: teacherId, p_lesson_start: lessonIso
      });
      if (booking.error) {
        if (booking.error.message?.includes('admin_confirm_trial_slot')) {
          throw new Error(`Заявка №${request.id} сохранена как новая, слот пока не подтверждён. Для назначения нужен SQL-скрипт migrations/20261129_trial_booking_atomic.sql; заявка доступна во вкладке «Заявки».`);
        }
        throw new Error(`Заявка №${request.id} сохранена. ${bookingMessage(booking.error)} Продолжите во вкладке «Заявки».`);
      }
      const { data: lesson, error: lessonError } = await client.from('lessons').select('*').eq('id', booking.data).single();
      if (lessonError) throw new Error(`Слот назначен, но карточку урока не удалось перечитать: ${lessonError.message || lessonError}. Обновите расписание; ID урока ${booking.data}.`);
      return { lesson, requestId: request.id, notificationSent: false };
    }

    async function updateLesson(lessonId, { teacherId, localDateTime, durationMinutes }) {
      await requireAdmin();
      if (!lessonId || !teacherId) throw new Error('Не удалось определить урок или преподавателя.');
      const duration = Number(durationMinutes);
      if (!Number.isInteger(duration) || duration < 15 || duration > 180 || duration % 5) {
        throw new Error('Длительность должна быть от 15 до 180 минут с шагом 5 минут.');
      }
      await requireTeacher(teacherId);
      const lessonIso = toSchoolIso(localDateTime);
      if (new Date(lessonIso).getTime() <= Date.now()) {
        throw new Error('Предстоящий урок можно перенести только на будущее время.');
      }
      const { data: current, error: currentError } = await client.from('lessons')
        .select('id,teacher_id,student_id,group_id,lesson_date,duration_minutes,is_trial,status').eq('id', lessonId).maybeSingle();
      if (currentError) throw currentError;
      if (!current) throw new Error('Урок не найден. Изменения не сохранены.');
      if (current.is_trial) {
        if (duration !== 30) throw new Error('Пробный урок длится 30 минут.');
        const { data: request, error } = await client.from('trial_requests').select('id')
          .eq('converted_lesson_id', lessonId).maybeSingle();
        if (error) throw error;
        if (!request) throw new Error('Для пробного не найдена связанная заявка. Сначала проверьте связь в разделе «Заявки».');
        const { error: bookingError } = await client.rpc('admin_confirm_trial_slot', {
          p_trial_request_id: request.id, p_teacher_id: teacherId, p_lesson_start: lessonIso
        });
        if (bookingError) throw new Error(bookingMessage(bookingError));
        const { data: updatedTrial, error: readError } = await client.from('lessons').select('*').eq('id', lessonId).single();
        if (readError) throw readError;
        return updatedTrial;
      }
      if (current.student_id === HIDDEN_DEMO_STUDENT_ID || current.teacher_id === HIDDEN_DEMO_TEACHER_ID) {
        throw new Error('Тестовый урок нельзя изменять из админского расписания.');
      }
      if (current.status !== 'upcoming') throw new Error('Изменять можно только предстоящий урок.');
      if (current.group_id) {
        if (teacherId !== current.teacher_id) throw new Error('Смените преподавателя в разделе «Группы».');
        const {data, error} = await client.rpc('admin_change_group_session', {
          p_id: lessonId, p_expected: current.lesson_date, p_action: 'move', p_start: lessonIso, p_minutes: duration
        });
        if (error || !data?.id) throw new Error(error?.message || 'Не удалось перенести группу.');
        return data;
      }
      const { data, error } = await client.rpc('admin_update_scheduled_lesson', {
        p_lesson_id: lessonId,
        p_teacher_id: teacherId,
        p_lesson_start: lessonIso,
        p_duration_minutes: duration
      });
      if (error) {
        if (error.code === 'PGRST202' || error.message?.includes('admin_update_scheduled_lesson')) {
          throw new Error('Для безопасного переноса урока примените миграцию migrations/20261202_schedule_lesson_atomic.sql.');
        }
        throw new Error(`Не удалось безопасно перенести урок: ${error.message || 'ошибка запроса'}`);
      }
      if (!data?.id) throw new Error('Сервер не подтвердил изменение урока. Обновите расписание и проверьте его статус.');
      return data;
    }

    async function setLessonStatus(lessonId, status) {
      await requireAdmin();
      if (!['upcoming', 'completed', 'cancelled', 'rescheduled'].includes(status)) {
        throw new Error('Недопустимый статус урока.');
      }
      const { data: lesson, error: findError } = await client.from('lessons')
        .select('id,is_trial,status,group_id,lesson_date').eq('id', lessonId).maybeSingle();
      if (findError) throw findError;
      if (!lesson) throw new Error('Урок не найден. Статус не изменён.');
      if (lesson.is_trial) throw new Error('Для пробного используйте «Итог пробного»: он сохранит явку и правило выплаты учителю.');
      if (lesson.group_id || status === 'completed') {
        const {data, error} = lesson.group_id
          ? await client.rpc('admin_change_group_session', {p_id: lessonId, p_expected: lesson.lesson_date, p_action: status})
          : await client.rpc('admin_complete_solo', {p_id: lessonId});
        if (error || !data?.id) throw new Error(error?.message || 'Изменение не подтверждено.');
        return data;
      }
      const { data, error } = await client.from('lessons').update({ status })
        .eq('id', lessonId).select('id,status').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Урок не найден или статус не сохранён.');
      return data;
    }

    async function setTrialOutcome(lessonId, { result, reason = '', comment = '', noShowNoticeTiming = '' }) {
      await requireAdmin();
      const reasons = {
        'Думает': ['Не ответил после урока', 'Обсуждает с родителями', 'Попросил время подумать', 'Другое'],
        'Не подошло': ['Не подошло расписание', 'Не подошёл формат', 'Не подошёл преподаватель', 'Стоимость', 'Другое'],
        'Не пришёл': ['Не смог связаться', 'Забыл / перепутал время', 'Попросил перенести', 'Другое']
      };
      const attended = result !== 'Не пришёл';
      if (!lessonId || !['Купил абонемент', ...Object.keys(reasons)].includes(result)) {
        throw new Error('Укажите, пришёл ли ученик, и выберите результат пробного.');
      }
      if (reasons[result] && !reasons[result].includes(String(reason || '').trim())) {
        throw new Error('Выберите причину результата пробного.');
      }
      if (!attended && !['at_least_24h', 'under_24h_or_none'].includes(noShowNoticeTiming)) {
        throw new Error('Укажите, предупредил ли ученик об отсутствии минимум за 24 часа.');
      }
      const { data: request, error: findError } = await client.from('trial_requests').select('id')
        .eq('converted_lesson_id', lessonId).maybeSingle();
      if (findError) throw findError;
      if (!request) throw new Error('Для пробного не найдена связанная заявка. Итог не сохранён.');
      const { data: linked, error } = await client.rpc('admin_record_trial_outcome', {
        p_trial_request_id: request.id,
        p_attended: attended,
        p_outcome_result: result,
        p_outcome_reason: String(reason || '').trim() || null,
        p_outcome_comment: String(comment || '').trim() || null,
        p_no_show_notice_timing: attended ? null : noShowNoticeTiming
      });
      if (error) {
        if (error.code === 'PGRST202') throw new Error('Итог не сохранён: примените миграцию migrations/20261129_trial_outcome_atomic.sql.');
        throw error;
      }
      if (!linked) throw new Error('Итог записан, но связанный урок не найден. Проверьте заявку и расписание.');
      return { requestId: request.id, lessonId, attended, result, noShowNoticeTiming: noShowNoticeTiming || null };
    }

    return Object.freeze({ loadWindow, createTrial, updateLesson, setLessonStatus, setTrialOutcome, timezone: SCHOOL_TZ });
  }

  root.createYorkScheduleRepository = createYorkScheduleRepository;
})(typeof window !== 'undefined' ? window : globalThis);
