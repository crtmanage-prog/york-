/*
 * YORK! student registry data adapter.
 * Passive by default: it makes no network calls until a page creates the
 * repository and explicitly invokes one of its methods.
 */
(function (root) {
  'use strict';

  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const PROFILE_FIELDS = [
    'id', 'full_name', 'role', 'student_status', 'format', 'level', 'teacher_id', 'group_id',
    'created_at', 'timezone', 'contact', 'contact_telegram', 'contact_phone', 'contact_email',
    'meeting_url', 'backup_meeting_url'
  ].join(',');

  function assertResult(result, label) {
    if (result.error) {
      const error = new Error(`${label}: ${result.error.message || 'ошибка запроса'}`);
      error.cause = result.error;
      throw error;
    }
    return result.data;
  }

  function assertStudentId(studentId) {
    if (!UUID_RE.test(String(studentId || '')) || studentId === DEMO_STUDENT_ID) {
      throw new Error('Выберите существующий профиль ученика.');
    }
  }

  function remainingLessons(payment, lessons) {
    const completed = (lessons || []).filter(l => l.payment_id === payment.id && l.status === 'completed' && !l.is_trial).length;
    return Math.max(0, Number(payment.lessons_included || 0) - Math.max(completed, Number(payment.lessons_used || 0)));
  }

  function createYorkStudentRepository(client) {
    if (!client?.from || !client?.auth?.getUser) {
      throw new Error('Для списка учеников нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      const user = authData?.user;
      if (!user) throw new Error('Сессия завершилась. Войдите в админку заново.');
      const { data: profile, error } = await client.from('profiles').select('id,role')
        .eq('id', user.id).maybeSingle();
      if (error) throw error;
      if (profile?.role !== 'admin') throw new Error('Доступ к ученикам есть только у администратора.');
      return user;
    }

    async function requireStudent(studentId) {
      assertStudentId(studentId);
      const { data, error } = await client.from('profiles').select('id')
        .eq('id', studentId).eq('role', 'student').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Ученик не найден или профиль недоступен.');
    }

    async function loadSnapshot() {
      await requireAdmin();
      const results = await Promise.all([
        client.from('profiles').select(PROFILE_FIELDS).eq('role', 'student').order('full_name'),
        client.from('profiles').select('id,full_name,role,rate_solo,rate_crew,meeting_url,backup_meeting_url')
          .eq('role', 'teacher').order('full_name'),
        client.from('groups').select('id,name,teacher_id,meeting_url,meeting_url_from').order('name'),
        client.from('payments').select('id,student_id,amount,lessons_included,lessons_used,paid_at,valid_until,status,created_at,payment_url,contract_number,contract_date,package_format')
          .order('created_at', { ascending: false }),
        client.from('lessons').select('id,student_id,teacher_id,lesson_date,duration_minutes,status,payment_id,is_trial,topic')
          .order('lesson_date', { ascending: false }),
        client.from('documents').select('id,student_id,document_type,file_name,comment,uploaded_by,created_at,storage_path')
          .order('created_at', { ascending: false }),
        client.from('level_test_reports').select('id,student_id,public_code,format,overall,level,skills,archetype,axes,created_at')
          .not('student_id', 'is', null).order('created_at', { ascending: false }),
        client.from('level_test_results').select('id,student_id,test_type,score,max_score,level,level_name,created_at,contacted,archived,skills,duration_sec')
          .not('student_id', 'is', null).order('created_at', { ascending: false }),
        client.from('internal_notes').select('id,student_id,teacher_id,author_id,note,created_at')
          .order('created_at', { ascending: false }),
        client.from('progress_notes').select('id,student_id,teacher_id,level,note,created_at')
          .order('created_at', { ascending: false }),
        client.from('payment_contracts').select('payment_id,student_id,file_name,content_type,size_bytes,created_at')
      ]);
      const labels = [
        'Не удалось загрузить учеников', 'Не удалось загрузить преподавателей',
        'Не удалось загрузить группы', 'Не удалось загрузить абонементы',
        'Не удалось загрузить занятия', 'Не удалось загрузить документы',
        'Не удалось загрузить подробные результаты теста', 'Не удалось загрузить историю тестов',
        'Не удалось загрузить заметки', 'Не удалось загрузить заметки о прогрессе',
        'Не удалось загрузить договоры'
      ];
      const [students, teachers, groups, payments, lessons, documents, testReports,
        legacyTestSummaries, internalNotes, progressNotes, contracts] = results.map((result, index) => {
        if ([5, 6, 7, 8, 9].includes(index) && result.error && ['42P01', 'PGRST205'].includes(result.error.code)) return [];
        return assertResult(result, labels[index]);
      });

      const visibleStudents = (students || []).filter(student => student.id !== DEMO_STUDENT_ID);
      const visibleIds = new Set(visibleStudents.map(student => student.id));
      const visibleLessons = (lessons || []).filter(lesson => visibleIds.has(lesson.student_id));
      const contractByPaymentId = new Map((contracts || []).map(contract => [contract.payment_id, contract]));
      const visiblePayments = (payments || []).filter(payment => visibleIds.has(payment.student_id))
        .map(payment => ({
          ...payment,
          contract: contractByPaymentId.get(payment.id) || null,
          remaining_lessons: remainingLessons(payment, visibleLessons)
        }));
      const groupById = new Map((groups || []).map(group => [group.id, group]));
      const teacherById = new Map((teachers || []).map(teacher => [teacher.id, teacher]));
      const forStudent = rows => (rows || []).filter(row => visibleIds.has(row.student_id));

      const enrichedStudents = visibleStudents.map(student => {
        const studentPayments = visiblePayments.filter(payment => payment.student_id === student.id);
        const studentLessons = visibleLessons.filter(lesson => lesson.student_id === student.id);
        const studentGroup = groupById.get(student.group_id) || null;
        const teacherId = student.teacher_id || studentGroup?.teacher_id || null;
        return {
          ...student,
          teacher: teacherById.get(teacherId) || null,
          group: studentGroup,
          payments: studentPayments,
          activePayments: studentPayments.filter(payment => payment.status === 'active'),
          pendingPayments: studentPayments.filter(payment => payment.status === 'pending'),
          latestPayment: studentPayments[0] || null,
          lessons: studentLessons,
          documents: forStudent(documents).filter(document => document.student_id === student.id),
          testReports: forStudent(testReports).filter(report => report.student_id === student.id),
          legacyTestSummaries: forStudent(legacyTestSummaries).filter(report => report.student_id === student.id),
          internalNotes: forStudent(internalNotes).filter(note => note.student_id === student.id),
          progressNotes: forStudent(progressNotes).filter(note => note.student_id === student.id)
        };
      });

      return {
        students: enrichedStudents,
        teachers: teachers || [],
        groups: groups || [],
        payments: visiblePayments,
        lessons: visibleLessons,
        documents: forStudent(documents),
        testReports: forStudent(testReports),
        legacyTestSummaries: forStudent(legacyTestSummaries),
        internalNotes: forStudent(internalNotes),
        progressNotes: forStudent(progressNotes),
        contracts: contracts || [],
        contractSupport: true,
        testSourcesAreSeparate: true,
        source: 'supabase'
      };
    }

    async function updateStudent(studentId, input) {
      const user = await requireAdmin();
      assertStudentId(studentId);
      const allowed = [
        'full_name', 'contact_telegram', 'contact_phone', 'contact_email', 'contact_avito',
        'format', 'level', 'timezone', 'teacher_id', 'meeting_url', 'backup_meeting_url', 'student_status'
      ];
      const payload = Object.fromEntries(allowed.filter(key => input?.[key] !== undefined)
        .map(key => [key, input[key]]));
      if (!Object.keys(payload).length) throw new Error('Нет изменений для сохранения.');
      if (payload.full_name !== undefined && !String(payload.full_name).trim()) throw new Error('Укажите имя ученика.');
      if (payload.format !== undefined && !['SOLO', 'CREW'].includes(payload.format)) throw new Error('Неизвестный формат обучения.');
      if (payload.student_status !== undefined && !['active', 'paused', 'completed'].includes(payload.student_status)) {
        throw new Error('Неизвестный статус ученика.');
      }
      if (payload.timezone) {
        try { new Intl.DateTimeFormat('en-US', { timeZone: payload.timezone }); }
        catch { throw new Error('Укажите корректный часовой пояс IANA.'); }
      }
      if (payload.teacher_id) {
        const { data: teacher, error } = await client.from('profiles').select('id,role')
          .eq('id', payload.teacher_id).eq('role', 'teacher').maybeSingle();
        if (error) throw error;
        if (!teacher) throw new Error('Выбранный преподаватель не найден.');
      }
      const { data: current, error: currentError } = await client.from('profiles').select('meeting_url')
        .eq('id', studentId).eq('role', 'student').maybeSingle();
      if (currentError) throw currentError;
      if (!current) throw new Error('Ученик не найден или доступ к профилю запрещён.');
      if (payload.full_name !== undefined) payload.full_name = String(payload.full_name).trim();
      for (const key of ['contact_telegram', 'contact_phone', 'contact_email', 'contact_avito', 'meeting_url', 'backup_meeting_url']) {
        if (payload[key] !== undefined) payload[key] = String(payload[key] || '').trim() || null;
      }
      if (payload.teacher_id === '') payload.teacher_id = null;
      if (payload.meeting_url !== undefined && payload.meeting_url !== (current.meeting_url || '')) {
        payload.meeting_url_from = null;
      }
      let update = client.from('profiles').update(payload);
      if ('teacher_id' in payload || 'format' in payload) update = update.is('group_id', null);
      const { data, error } = await update
        .eq('id', studentId).eq('role', 'student').select(PROFILE_FIELDS).maybeSingle();
      const updated = assertResult({ data, error }, 'Не удалось сохранить ученика');
      if (!updated) throw new Error('Ученик не найден или доступ к профилю запрещён.');
      return updated;
    }

    async function addInternalNote(studentId, noteText) {
      const user = await requireAdmin();
      await requireStudent(studentId);
      const note = String(noteText || '').trim();
      if (!note) throw new Error('Введите текст заметки.');
      if (note.length > 5000) throw new Error('Заметка слишком длинная (максимум 5000 символов).');
      const { data, error } = await client.from('internal_notes')
        .insert({ student_id: studentId, author_id: user.id, note })
        .select('id,student_id,author_id,note,created_at').single();
      return assertResult({ data, error }, 'Не удалось сохранить внутреннюю заметку');
    }

    async function getPaymentContractUrl(paymentId, expiresIn = 300, download = false) {
      await requireAdmin();
      if (!paymentId) throw new Error('Не указан абонемент.');
      const { data: contract, error } = await client.from('payment_contracts')
        .select('storage_path,file_name').eq('payment_id', paymentId).maybeSingle();
      if (error) throw error;
      if (!contract) throw new Error('К этому абонементу не прикреплён файл договора.');
      const options = download ? { download: contract.file_name } : undefined;
      const { data, error: urlError } = await client.storage.from('york-payment-contracts')
        .createSignedUrl(contract.storage_path, expiresIn, options);
      if (urlError) throw urlError;
      return data.signedUrl;
    }

    return Object.freeze({
      loadSnapshot,
      updateStudent,
      addInternalNote,
      getPaymentContractUrl,
      remainingLessons,
      capabilities: Object.freeze({
        profileRead: true, profileUpdate: true, internalNotesRead: true, internalNotesCreate: true,
        paymentsRead: true, lessonsRead: true, testReportsRead: true, studentDocumentsRead: true,
        studentDocumentDownload: false, studentDocumentUpload: false, contractSupport: true
      })
    });
  }

  root.createYorkStudentRepository = createYorkStudentRepository;
})(typeof window !== 'undefined' ? window : globalThis);
