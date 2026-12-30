/* Talk Club repository. Load explicitly with the authenticated admin client.
 * This module does not create a Supabase client or connect unless a caller
 * invokes a repository method. */
(function (root) {
  'use strict';

  const HIDDEN_DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const HIDDEN_DEMO_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';

  function createYorkTalkClubRepository(client) {
    if (!client || typeof client.from !== 'function' || typeof client.rpc !== 'function') {
      throw new Error('Для Talk Club нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      if (!client.auth || typeof client.auth.getUser !== 'function') {
        throw new Error('Не удалось проверить сессию администратора.');
      }
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      if (!authData?.user?.id) throw new Error('Войдите в админ-панель, чтобы открыть Talk Club.');
      const { data: profile, error } = await client.from('profiles').select('id,role')
        .eq('id', authData.user.id).maybeSingle();
      if (error) throw error;
      if (profile?.role !== 'admin') throw new Error('Раздел Talk Club доступен только администратору.');
      return authData.user.id;
    }

    async function load() {
      await requireAdmin();
      const [leadsResult, groupsResult, studentsResult, teachersResult, membershipsResult] = await Promise.all([
        client.from('talk_club_leads').select('*').order('created_at', { ascending: false }),
        client.from('groups').select('id,name,teacher_id,is_talk_club').order('name'),
        client.from('profiles').select('id,full_name,role,student_status,group_id')
          .eq('role', 'student').order('full_name'),
        client.from('profiles').select('id,full_name,role').eq('role', 'teacher').order('full_name'),
        client.from('talk_club_memberships').select('group_id,student_id,start_date').eq('active', true)
      ]);
      for (const result of [leadsResult, groupsResult, studentsResult, teachersResult, membershipsResult]) {
        if (result.error) throw result.error;
      }

      const teachers = (teachersResult.data || []).filter(row => row.id !== HIDDEN_DEMO_TEACHER_ID);
      const students = (studentsResult.data || []).filter(row => row.id !== HIDDEN_DEMO_STUDENT_ID && row.student_status === 'active');
      const studentsById = new Map(students.map(row => [row.id, row]));
      const membersByGroup = new Map();
      for (const membership of membershipsResult.data || []) {
        const student = studentsById.get(membership.student_id);
        if (!student) continue;
        if (!membersByGroup.has(membership.group_id)) membersByGroup.set(membership.group_id, []);
        membersByGroup.get(membership.group_id).push({ ...student, club_start_date: membership.start_date });
      }
      const teacherById = new Map(teachers.map(row => [row.id, row]));
      const allGroups = (groupsResult.data || []).filter(group => group.teacher_id !== HIDDEN_DEMO_TEACHER_ID).map(group => ({
        ...group,
        teacher: teacherById.get(group.teacher_id) || null,
        members: group.is_talk_club
          ? (membersByGroup.get(group.id) || [])
          : students.filter(student => student.group_id === group.id)
      }));
      const studentById = new Map(students.map(row => [row.id, row]));
      const groupById = new Map(allGroups.map(row => [row.id, row]));
      const leads = leadsResult.data || [];

      return Object.freeze({
        leads: leads.map(lead => ({
          ...lead,
          linked_student: lead.linked_student_id ? studentById.get(lead.linked_student_id) || null : null,
          assigned_group: lead.assigned_group_id ? groupById.get(lead.assigned_group_id) || null : null
        })),
        groups: allGroups.filter(group => group.is_talk_club),
        allGroups,
        students,
        teachers,
        source: 'supabase'
      });
    }

    async function setArchived(leadId, archived) {
      await requireAdmin();
      if (!leadId || typeof archived !== 'boolean') throw new Error('Некорректное действие с заявкой.');
      const { data, error } = await client.from('talk_club_leads')
        .update({ archived }).eq('id', leadId).eq('archived', !archived).select('*').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Заявка не найдена или недоступна. Обновите список.');
      return data;
    }

    async function setStatus(leadId, status) {
      await requireAdmin();
      if (!leadId || !['new', 'working', 'closed'].includes(status)) {
        throw new Error('Некорректный статус заявки.');
      }
      if (status === 'new') throw new Error('Нельзя вернуть заявку в статус «Новая» этим действием. Обновите список.');
      const { data, error } = await client.from('talk_club_leads')
        .update({ workflow_status: status, processed_at: new Date().toISOString() })
        .eq('id', leadId).eq('archived', false).is('assigned_group_id', null)
        .in('workflow_status', status === 'working' ? ['new'] : ['new', 'working'])
        .select('*').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Заявка уже изменена или находится в архиве. Обновите список.');
      return data;
    }

    async function setGroupTalkClub(groupId, isTalkClub) {
      await requireAdmin();
      if (!groupId || typeof isTalkClub !== 'boolean') throw new Error('Некорректная настройка группы.');
      const { data, error } = await client.rpc('admin_set_group_talk_club', {
        p_group_id: groupId,
        p_is_talk_club: isTalkClub
      });
      if (error) throw error;
      if (!data) throw new Error('Группа не найдена или недоступна. Обновите список.');
      return data;
    }

    async function assignToExistingStudent({ leadId, studentId, groupId, firstMeetingDate = null }) {
      await requireAdmin();
      if (!leadId || !studentId || !groupId) throw new Error('Выберите заявку, ученика и группу.');
      if (firstMeetingDate && !/^\d{4}-\d{2}-\d{2}$/.test(firstMeetingDate)) {
        throw new Error('Укажите корректную дату первой встречи.');
      }
      const { data, error } = await client.rpc('admin_enroll_talk_club_member', {
        p_lead_id: leadId,
        p_student_id: studentId,
        p_group_id: groupId,
        p_first_meeting_date: firstMeetingDate
      });
      if (error) throw error;
      return data;
    }

    return Object.freeze({ load, setArchived, setStatus, setGroupTalkClub, assignToExistingStudent });
  }

  root.createYorkTalkClubRepository = createYorkTalkClubRepository;
})(typeof window !== 'undefined' ? window : globalThis);
