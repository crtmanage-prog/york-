/*
 * YORK! groups data adapter.
 * Passive by default. No database request runs until a caller creates this
 * repository and explicitly invokes a method with the existing admin client.
 */
(function (root) {
  'use strict';

  const SCHOOL_TZ = 'Europe/Moscow';
  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const TEST_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';
  const MAX_LESSON_MINUTES = 180;

  function rowsOrThrow(result, label) {
    if (result.error) {
      const error = new Error(`${label}: ${result.error.message || 'ошибка запроса'}`);
      error.cause = result.error;
      throw error;
    }
    return result.data || [];
  }

  function requireName(value) {
    const name = String(value || '').trim();
    if (!name) throw new Error('Укажите название группы.');
    if (name.length > 100) throw new Error('Название группы должно быть короче 100 символов.');
    return name;
  }

  function optionalHttpsUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    let url;
    try { url = new URL(raw); } catch { throw new Error('Проверьте формат ссылки на созвон.'); }
    if (url.protocol !== 'https:') throw new Error('Ссылка на созвон должна начинаться с https://.');
    return url.href;
  }

  function moscowDateTimeToIso(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (!match) throw new Error('Укажите дату и время урока по МСК.');
    const [, ys, mos, ds, hs, mis] = match;
    const parts = [ys, mos, ds, hs, mis].map(Number);
    const [year, month, day, hour, minute] = parts;
    const requested = Date.UTC(year, month - 1, day, hour, minute);
    const normalized = new Date(requested);
    if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() + 1 !== month
      || normalized.getUTCDate() !== day || hour > 23 || minute > 59) {
      throw new Error('Укажите корректную дату и время урока.');
    }

    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: SCHOOL_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    let instant = requested;
    for (let i = 0; i < 4; i++) {
      const shown = Object.fromEntries(formatter.formatToParts(new Date(instant))
        .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
      const displayed = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second);
      const delta = requested - displayed;
      instant += delta;
      if (!delta) break;
    }
    const check = Object.fromEntries(formatter.formatToParts(new Date(instant))
      .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
    if (check.year !== year || check.month !== month || check.day !== day
      || check.hour !== hour || check.minute !== minute) {
      throw new Error('Не получилось преобразовать время урока по МСК.');
    }
    return new Date(instant).toISOString();
  }

  function createYorkGroupsRepository(client) {
    if (!client?.from || !client?.auth?.getUser) {
      throw new Error('Для групп нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      const { data, error } = await client.auth.getUser();
      if (error) throw error;
      const user = data?.user;
      if (!user) throw new Error('Сессия завершилась. Войдите в админку заново.');
      const { data: profile, error: profileError } = await client.from('profiles')
        .select('id,role').eq('id', user.id).maybeSingle();
      if (profileError) throw profileError;
      if (profile?.role !== 'admin') throw new Error('Управление группами доступно только администратору.');
    }

    async function loadSnapshot() {
      await requireAdmin();
      const [groupsResult, teachersResult, studentsResult, membershipsResult] = await Promise.all([
        client.from('groups').select('id,name,teacher_id,meeting_url,meeting_url_from,created_at,is_talk_club')
          .order('created_at', { ascending: false }),
        client.from('profiles').select('id,full_name,role,backup_meeting_url,rate_solo,rate_crew')
          .eq('role', 'teacher'),
        client.from('profiles').select('id,full_name,role,student_status,format,level,teacher_id,group_id')
          .eq('role', 'student'),
        client.from('talk_club_memberships').select('group_id,student_id').eq('active', true)
      ]);
      const groups = rowsOrThrow(groupsResult, 'Не удалось загрузить группы');
      const teachers = rowsOrThrow(teachersResult, 'Не удалось загрузить преподавателей')
        .filter(teacher => teacher.id !== TEST_TEACHER_ID);
      const students = rowsOrThrow(studentsResult, 'Не удалось загрузить учеников')
        .filter(student => student.id !== DEMO_STUDENT_ID);
      const memberships = rowsOrThrow(membershipsResult, 'Не удалось загрузить участников Talk Club');
      const teachersById = new Map(teachers.map(teacher => [teacher.id, teacher]));
      const membersByGroup = new Map(groups.map(group => [group.id, []]));
      for (const student of students) {
        if (student.student_status !== 'active') continue;
        if (student.group_id && membersByGroup.has(student.group_id)) {
          const group = groups.find(item => item.id === student.group_id);
          if (!group?.is_talk_club) membersByGroup.get(student.group_id).push(student);
        }
      }
      const studentsById = new Map(students.map(student => [student.id, student]));
      for (const membership of memberships) {
        const student = studentsById.get(membership.student_id);
        const group = groups.find(item => item.id === membership.group_id);
        if (student?.student_status === 'active' && group?.is_talk_club) {
          membersByGroup.get(group.id).push(student);
        }
      }

      const decoratedGroups = groups.map(group => {
        const teacher = teachersById.get(group.teacher_id) || null;
        return Object.freeze({
          ...group,
          teacher,
          activeMembers: Object.freeze(membersByGroup.get(group.id) || []),
          activeMemberCount: (membersByGroup.get(group.id) || []).length,
          primaryMeetingUrl: group.meeting_url || null,
          teacherBackupMeetingUrl: teacher?.backup_meeting_url || null
        });
      });
      const crewGroups = decoratedGroups.filter(group => !group.is_talk_club);
      const activeStudentsInGroups = new Set(crewGroups.flatMap(group => group.activeMembers.map(student => student.id)));

      return Object.freeze({
        groups: Object.freeze(decoratedGroups),
        teachers: Object.freeze(teachers),
        eligibleStudents: Object.freeze(students.filter(student => student.student_status === 'active')),
        totals: Object.freeze({
          groups: groups.length,
          groupsWithTeacher: groups.filter(group => teachersById.has(group.teacher_id)).length,
          activeStudentsInGroups: activeStudentsInGroups.size,
          averageActiveStudentsPerGroup: crewGroups.length
            ? Math.round(activeStudentsInGroups.size * 10 / crewGroups.length) / 10
            : 0
        }),
        source: 'supabase',
        demoStudentExcluded: true,
        testTeacherExcluded: true,
        capacityAvailable: false,
        groupBackupLinkAvailable: false,
        groupScheduleAvailable: true
      });
    }

    async function createGroup({ name, teacherId, meetingUrl = '' }) {
      const cleanName = requireName(name);
      if (!teacherId || teacherId === TEST_TEACHER_ID) throw new Error('Выберите действующего преподавателя.');
      const cleanUrl = optionalHttpsUrl(meetingUrl);
      await requireAdmin();
      const { data: teacher, error: teacherError } = await client.from('profiles')
        .select('id,role').eq('id', teacherId).maybeSingle();
      if (teacherError) throw teacherError;
      if (teacher?.role !== 'teacher') throw new Error('Выбранный профиль не является действующим преподавателем.');
      const payload = { name: cleanName, teacher_id: teacherId };
      if (cleanUrl) {
        payload.meeting_url = cleanUrl;
        payload.meeting_url_from = null;
      }
      const { data, error } = await client.from('groups').insert(payload)
        .select('id,name,teacher_id,meeting_url,created_at').single();
      if (error) throw error;
      return data;
    }

    async function addStudentToGroup({ studentId, groupId }) {
      if (!studentId || studentId === DEMO_STUDENT_ID || !groupId) throw new Error('Выберите ученика и группу.');
      await requireAdmin();
      const [studentResult, groupResult] = await Promise.all([
        client.from('profiles').select('id,role,student_status,group_id').eq('id', studentId).maybeSingle(),
        client.from('groups').select('id,teacher_id,is_talk_club').eq('id', groupId).maybeSingle()
      ]);
      if (studentResult.error) throw studentResult.error;
      if (groupResult.error) throw groupResult.error;
      const student = studentResult.data;
      const group = groupResult.data;
      if (student?.role !== 'student' || student.student_status !== 'active') {
        throw new Error('В группу можно добавить только активный профиль ученика.');
      }
      if (!group || !group.teacher_id || group.teacher_id === TEST_TEACHER_ID) {
        throw new Error('У группы не назначен действующий преподаватель.');
      }
      if (group.is_talk_club) {
        throw new Error('В Talk Club учеников подключают через раздел «Заявки Talk Club», чтобы не менять их основной формат и группу.');
      }
      if (student.group_id && student.group_id !== groupId) {
        throw new Error('Ученик уже состоит в другой группе. Сначала явно переведите его из текущей группы.');
      }
      if (student.group_id === groupId) throw new Error('Ученик уже состоит в этой группе.');

      return changeRoster(groupId, 'add', studentId);
    }

    async function changeRoster(groupId, action, personId) {
      const {error} = await client.rpc('admin_group_roster', {p_group:groupId, p_action:action, p_person:personId});
      if (error) throw new Error(error.message);
    }

    async function updateMeetingUrl({ groupId, meetingUrl }) {
      const cleanUrl = optionalHttpsUrl(meetingUrl);
      if (!groupId) throw new Error('Не выбрана группа.');
      await requireAdmin();
      const { data, error } = await client.from('groups')
        .update({ meeting_url: cleanUrl, meeting_url_from: null })
        .eq('id', groupId).select('id,meeting_url').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Группа не найдена или ссылка не сохранена.');
      return data;
    }

    async function updateGroup({ groupId, name, meetingUrl }) {
      if (!groupId) throw new Error('Не выбрана группа.');
      const cleanName = requireName(name);
      const cleanUrl = optionalHttpsUrl(meetingUrl);
      await requireAdmin();
      const { data, error } = await client.from('groups')
        .update({ name: cleanName, meeting_url: cleanUrl, meeting_url_from: null })
        .eq('id', groupId).select('id,name,teacher_id,meeting_url').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Группа не найдена или изменения не сохранены.');
      return data;
    }

    async function scheduleGroupLesson({ groupId, topic, lessonDateTime, durationMinutes = 60 }) {
      if (!groupId) throw new Error('Выберите группу.');
      const duration = Number(durationMinutes);
      if (!Number.isInteger(duration) || duration < 30 || duration > MAX_LESSON_MINUTES || duration % 15 !== 0) {
        throw new Error('Длительность должна быть от 30 до 180 минут с шагом 15 минут.');
      }
      const startIso = moscowDateTimeToIso(lessonDateTime);
      const startMs = Date.parse(startIso);
      if (startMs <= Date.now()) throw new Error('Урок группы можно назначить только на будущее время.');
      await requireAdmin();
      const title = String(topic || '').trim();
      if (!title || title.length > 300) throw new Error('Укажите тему урока (до 300 символов).');
      const { data, error } = await client.rpc('admin_schedule_group_lesson', {
        p_group_id: groupId,
        p_topic: title,
        p_lesson_start: startIso,
        p_duration_minutes: duration
      });
      if (error) {
        if (error.code === 'PGRST202' || error.message?.includes('admin_schedule_group_lesson')) {
          throw new Error('Для безопасного назначения урока примените миграцию migrations/20261213_talk_club_membership_schedule.sql.');
        }
        throw new Error(`Не удалось атомарно назначить урок группе: ${error.message || 'ошибка запроса'}`);
      }
      if (!data?.group || !Array.isArray(data.members) || !Array.isArray(data.lessons)) {
        throw new Error('Уроки могли сохраниться, но сервер вернул неполный результат. Обновите расписание и проверьте группу.');
      }
      return Object.freeze({ ...data, members: Object.freeze(data.members), lessons: Object.freeze(data.lessons) });
    }

    return Object.freeze({ loadSnapshot, createGroup, addStudentToGroup, changeRoster, updateMeetingUrl, updateGroup, scheduleGroupLesson });
  }

  root.YORK_GROUPS_DATA = Object.freeze({
    createRepository: createYorkGroupsRepository,
    moscowDateTimeToIso
  });
})(typeof window !== 'undefined' ? window : globalThis);
