/*
 * YORK! level-test repository for the admin redesign.
 * This file defines an adapter only. It performs no request until a caller
 * explicitly creates the repository and invokes one of its methods.
 */
(function (root) {
  'use strict';

  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';

  function createYorkLevelTestRepository(client) {
    if (!client || typeof client.from !== 'function' || typeof client.rpc !== 'function') {
      throw new Error('Для результатов теста нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      if (!client.auth || typeof client.auth.getUser !== 'function') {
        throw new Error('Не удалось проверить сессию администратора.');
      }
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      if (!authData?.user?.id) throw new Error('Войдите в админ-панель, чтобы открыть результаты тестов.');

      const { data: profile, error } = await client.from('profiles').select('id,role')
        .eq('id', authData.user.id).maybeSingle();
      if (error) throw error;
      if (profile?.role !== 'admin') throw new Error('Результаты тестов доступны только администратору.');
      return authData.user.id;
    }

    async function load() {
      await requireAdmin();
      const [reportsResult, studentsResult, leadsResult] = await Promise.all([
        client.from('level_test_reports')
          .select('id,public_code,student_id,format,overall,level,skills,archetype,axes,created_at')
          .order('created_at', { ascending: false }),
        client.from('profiles').select('id,full_name,role,contact_telegram,contact_phone,contact_email')
          .eq('role', 'student').order('full_name'),
        client.from('trial_requests')
          .select('id,level_report_id,full_name,contact,contact_telegram,contact_phone,created_at,status')
          .not('level_report_id', 'is', null).order('created_at', { ascending: false })
      ]);
      for (const result of [reportsResult, studentsResult, leadsResult]) {
        if (result.error) throw result.error;
      }

      const students = (studentsResult.data || []).filter(student => student.id !== DEMO_STUDENT_ID)
        .map(student => ({
          id: student.id,
          name: student.full_name,
          contact: student.contact_telegram || student.contact_phone || student.contact_email || ''
        }));
      const studentById = new Map(students.map(student => [student.id, student]));
      const leadsByReportId = new Map();
      for (const lead of leadsResult.data || []) {
        if (lead.level_report_id && !leadsByReportId.has(lead.level_report_id)) {
          leadsByReportId.set(lead.level_report_id, lead);
        }
      }

      const reports = (reportsResult.data || [])
        .filter(report => report.student_id !== DEMO_STUDENT_ID)
        .map(report => {
          const student = report.student_id ? studentById.get(report.student_id) || null : null;
          const trialRequest = leadsByReportId.get(report.id) || null;
          return {
            id: report.id,
            publicCode: report.public_code,
            studentId: report.student_id,
            fullName: student?.name || trialRequest?.full_name || '',
            contact: student?.contact || trialRequest?.contact_telegram || trialRequest?.contact_phone || trialRequest?.contact || '',
            format: report.format,
            overall: Number(report.overall),
            level: report.level,
            skills: report.skills || {},
            archetype: report.archetype,
            axes: report.axes,
            createdAt: report.created_at,
            student,
            trialRequest,
            contacted: false,
            archived: false,
            workflowStateAvailable: false
          };
        });

      return Object.freeze({ reports, students, source: 'supabase' });
    }

    async function linkToStudent(reportId, studentId) {
      await requireAdmin();
      if (!reportId || !studentId) throw new Error('Выберите результат и ученика для привязки.');
      if (studentId === DEMO_STUDENT_ID) throw new Error('Нельзя привязать результат к демо-профилю.');
      const { data, error } = await client.rpc('admin_link_level_report', {
        p_report_id: reportId,
        p_student_id: studentId
      });
      if (error) throw error;
      return data;
    }

    return Object.freeze({ load, linkToStudent });
  }

  root.createYorkLevelTestRepository = createYorkLevelTestRepository;
})(typeof window !== 'undefined' ? window : globalThis);
