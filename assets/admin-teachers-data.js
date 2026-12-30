/*
 * YORK! teachers data adapter.
 * Passive by default: no Supabase calls until an authenticated page explicitly
 * creates the repository and invokes one of its methods.
 */
(function (root) {
  'use strict';

  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const TEST_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';
  const PROFILE_FIELDS = Object.freeze([
    'full_name', 'meeting_url', 'backup_meeting_url', 'rate_solo', 'rate_crew'
  ]);

  function rowsOrThrow(result, label) {
    if (result.error) {
      const error = new Error(`${label}: ${result.error.message || 'ошибка запроса'}`);
      error.cause = result.error;
      throw error;
    }
    return result.data || [];
  }

  function countTeacherAssignments(teachers, students, groups, talkClubMemberships = []) {
    const teacherIds = new Set(teachers.map(row => row.id));
    const groupsById = new Map(groups.filter(group => teacherIds.has(group.teacher_id))
      .map(group => [group.id, group]));
    const byTeacher = new Map(teachers.map(teacher => [teacher.id, {
      individualStudents: new Set(),
      groupStudents: new Set(),
      students: new Set()
    }]));

    for (const student of students) {
      if (student.student_status !== 'active') continue;
      const stats = byTeacher.get(student.teacher_id);
      if (stats && !student.group_id && (student.format || 'SOLO') === 'SOLO') {
        stats.individualStudents.add(student.id);
        stats.students.add(student.id);
      }
      const group = groupsById.get(student.group_id);
      const groupStats = group && byTeacher.get(group.teacher_id);
      if (groupStats) {
        groupStats.groupStudents.add(student.id);
        groupStats.students.add(student.id);
      }
    }

    const studentsById = new Map(students.map(student => [student.id, student]));
    for (const membership of talkClubMemberships) {
      const student = studentsById.get(membership.student_id);
      const group = groupsById.get(membership.group_id);
      const stats = group && byTeacher.get(group.teacher_id);
      if (student?.student_status === 'active' && group?.is_talk_club && stats) {
        stats.groupStudents.add(student.id);
        stats.students.add(student.id);
      }
    }

    return Object.fromEntries([...byTeacher].map(([teacherId, stats]) => [teacherId, Object.freeze({
      individualStudents: stats.individualStudents.size,
      groupStudents: stats.groupStudents.size,
      students: stats.students.size
    })]));
  }

  function calculateTrialConversions({ teachers, requests, lessons, payments }) {
    const teacherIds = new Set(teachers.map(teacher => teacher.id));
    const paymentsById = new Map(payments.map(payment => [payment.id, payment]));
    const byTeacher = Object.fromEntries(teachers.map(teacher => [teacher.id, {
      attendedTrials: 0, paidConversions: 0, incompleteTrials: 0
    }]));

    for (const lesson of lessons) {
      if (!lesson.is_trial || lesson.status !== 'completed' || lesson.teacher_id === TEST_TEACHER_ID
        || !teacherIds.has(lesson.teacher_id)) continue;
      const stats = byTeacher[lesson.teacher_id];
      stats.attendedTrials += 1;
      const linkedRequests = requests.filter(request => request.converted_lesson_id === lesson.id);
      if (linkedRequests.length !== 1) {
        stats.incompleteTrials += 1;
        continue;
      }
      const request = linkedRequests[0];
      if (request.converted_student_id === DEMO_STUDENT_ID || request.status !== 'completed'
        || request.attended !== true || request.assigned_teacher_id !== lesson.teacher_id
        || !request.outcome_result) {
        stats.incompleteTrials += 1;
        continue;
      }
      if (request.outcome_result === 'Купил абонемент') {
        const payment = request.converted_payment_id ? paymentsById.get(request.converted_payment_id) : null;
        if (!payment || !request.converted_student_id || payment.student_id !== request.converted_student_id
          || ['active', 'expired'].includes(payment.status) === false) {
          stats.incompleteTrials += 1;
          continue;
        }
        stats.paidConversions += 1;
      } else if (request.outcome_result !== 'Не подошло') {
        stats.incompleteTrials += 1;
      }
    }

    return Object.fromEntries(Object.entries(byTeacher).map(([teacherId, stats]) => [teacherId, Object.freeze({
      ...stats,
      conversionPercent: stats.attendedTrials && !stats.incompleteTrials
        ? Math.round(stats.paidConversions * 100 / stats.attendedTrials)
        : null
    })]));
  }

  function createYorkTeachersRepository(client) {
    if (!client?.from || !client?.auth?.getUser) {
      throw new Error('Для данных учителей нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      const { data, error } = await client.auth.getUser();
      if (error) throw error;
      const user = data?.user;
      if (!user) throw new Error('Сессия завершилась. Войдите в админку заново.');
      const { data: profile, error: profileError } = await client.from('profiles')
        .select('id,role').eq('id', user.id).maybeSingle();
      if (profileError) throw profileError;
      if (profile?.role !== 'admin') throw new Error('Управление учителями доступно только администратору.');
    }

    async function loadSnapshot() {
      await requireAdmin();
      const [profilesResult, groupsResult, membershipsResult, pricingResult] = await Promise.all([
        client.from('profiles').select('id,full_name,role,student_status,teacher_id,group_id,format,meeting_url,backup_meeting_url,rate_solo,rate_crew')
          .in('role', ['teacher', 'student']),
        client.from('groups').select('id,teacher_id,is_talk_club'),
        client.from('talk_club_memberships').select('group_id,student_id').eq('active', true),
        client.from('pricing_settings').select('rate_solo,rate_crew').eq('id', 1).maybeSingle()
      ]);
      const profiles = rowsOrThrow(profilesResult, 'Не удалось загрузить профили');
      const groups = rowsOrThrow(groupsResult, 'Не удалось загрузить группы');
      const memberships = rowsOrThrow(membershipsResult, 'Не удалось загрузить участников Talk Club');
      if (pricingResult.error && !['42P01', 'PGRST205'].includes(pricingResult.error.code)) {
        throw pricingResult.error;
      }
      const pricing = pricingResult.error ? null : pricingResult.data;
      const teachers = profiles.filter(profile => profile.role === 'teacher' && profile.id !== TEST_TEACHER_ID);
      const students = profiles.filter(profile => profile.role === 'student' && profile.id !== DEMO_STUDENT_ID);
      const safeGroups = groups.filter(group => group.teacher_id !== TEST_TEACHER_ID);
      const teacherIds = new Set(teachers.map(teacher => teacher.id));
      const assignments = countTeacherAssignments(teachers, students, safeGroups, memberships);
      const teacherGroupIds = new Set(safeGroups.filter(group => teacherIds.has(group.teacher_id)).map(group => group.id));
      const activeStudentIds = new Set(students.filter(student => student.student_status === 'active').map(student => student.id));
      const assignedActiveStudents = new Set(students.filter(student => activeStudentIds.has(student.id)
        && (teacherIds.has(student.teacher_id) || teacherGroupIds.has(student.group_id))).map(student => student.id));
      const teacherGroupById = new Map(safeGroups.filter(group => teacherIds.has(group.teacher_id)).map(group => [group.id, group]));
      for (const membership of memberships) {
        if (activeStudentIds.has(membership.student_id) && teacherGroupById.get(membership.group_id)?.is_talk_club) {
          assignedActiveStudents.add(membership.student_id);
        }
      }

      return Object.freeze({
        teachers: Object.freeze(teachers),
        assignments: Object.freeze(assignments),
        trialConversions: Object.freeze({}),
        defaultRates: pricing ? Object.freeze({
          rate_solo: Number(pricing.rate_solo), rate_crew: Number(pricing.rate_crew)
        }) : null,
        totals: Object.freeze({
          teachers: teachers.length,
          activeStudents: new Set(students.filter(student => student.student_status === 'active').map(student => student.id)).size,
          assignedActiveStudents: assignedActiveStudents.size,
          teachersWithSoloRate: teachers.filter(teacher => Number(teacher.rate_solo) > 0).length,
          teachersWithCrewRate: teachers.filter(teacher => Number(teacher.rate_crew) > 0).length
        }),
        source: 'supabase',
        demoStudentExcluded: true,
        testTeacherExcluded: true,
        sharedRatesAvailable: Boolean(pricing),
        conversionMetricsAvailable: false,
        trialAttribution: 'Conversions remain hidden until the confirmed trial-link columns are installed and verified.'
      });
    }

    async function updateTeacher(teacherId, values) {
      if (!teacherId) throw new Error('Не выбран профиль учителя.');
      if (teacherId === TEST_TEACHER_ID) throw new Error('Тестовый профиль учителя нельзя изменять через этот экран.');
      const payload = {};
      for (const field of PROFILE_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(values || {}, field)) continue;
        const value = values[field];
        if (field === 'rate_solo' || field === 'rate_crew') {
          if (value === '' || value == null) payload[field] = null;
          else {
            const rate = Number(value);
            if (!Number.isInteger(rate) || rate < 0) throw new Error('Ставка должна быть целым неотрицательным числом.');
            payload[field] = rate;
          }
        } else if (field === 'meeting_url' || field === 'backup_meeting_url') {
          if (value == null || String(value).trim() === '') payload[field] = null;
          else {
            let url;
            try { url = new URL(String(value).trim()); } catch { throw new Error('Проверьте формат ссылки на созвон.'); }
            if (url.protocol !== 'https:') throw new Error('Ссылка на созвон должна начинаться с https://.');
            payload[field] = url.href;
          }
        } else {
          const name = String(value || '').trim();
          if (!name) throw new Error('Укажите имя учителя.');
          payload[field] = name;
        }
      }
      if (!Object.keys(payload).length) throw new Error('Нет изменений для сохранения.');

      await requireAdmin();
      const { data, error } = await client.from('profiles').update(payload)
        .eq('id', teacherId).eq('role', 'teacher').select('id').maybeSingle();
      if (error) throw error;
      if (!data?.id) throw new Error('Профиль учителя не найден или недоступен для изменения.');
      return data;
    }

    async function updateDefaultRates({ rate_solo, rate_crew } = {}) {
      await requireAdmin();
      const solo = Number(rate_solo), crew = Number(rate_crew);
      if (!Number.isInteger(solo) || solo < 0 || !Number.isInteger(crew) || crew < 0) {
        throw new Error('Общие ставки должны быть целыми неотрицательными числами.');
      }
      const { data, error } = await client.from('pricing_settings')
        .update({ rate_solo: solo, rate_crew: crew, updated_at: new Date().toISOString() })
        .eq('id', 1).select('rate_solo,rate_crew').maybeSingle();
      if (error) {
        if (['42P01', 'PGRST205'].includes(error.code)) {
          throw new Error('Для общих ставок примените миграцию migrations/20261213_finance_foundation.sql.');
        }
        throw error;
      }
      if (!data) throw new Error('Настройки ставок не найдены. Проверьте строку pricing_settings с id=1.');
      return data;
    }

    return Object.freeze({ loadSnapshot, updateTeacher, updateDefaultRates });
  }

  root.YORK_TEACHERS_DATA = Object.freeze({
    createRepository: createYorkTeachersRepository,
    countTeacherAssignments,
    calculateTrialConversions
  });
})(typeof window !== 'undefined' ? window : globalThis);
