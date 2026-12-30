/*
 * YORK! reports data adapter.
 * Passive by default: no query runs until an authenticated page explicitly
 * creates the repository and calls loadSnapshot().
 * Unsupported attribution, churn, CSAT and export history are never fabricated.
 */
(function (root) {
  'use strict';

  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const TEST_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';

  function resultOrThrow(result, label) {
    if (result.error) {
      const error = new Error(`${label}: ${result.error.message || 'ошибка запроса'}`);
      error.cause = result.error;
      throw error;
    }
    return result.data || [];
  }

  function schoolDateKey(value) {
    if (!value) return null;
    const raw = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function inPeriod(value, startDate, endDate) {
    const key = schoolDateKey(value);
    return !!key && (!startDate || key >= startDate) && (!endDate || key <= endDate);
  }

  function isPaid(payment) {
    return payment && (payment.status === 'active' || payment.status === 'expired');
  }

  function calculatePeriod(snapshot, { startDate = null, endDate = null, now = Date.now() } = {}) {
    const payments = (snapshot.payments || []).filter(payment => payment.student_id !== DEMO_STUDENT_ID &&
      isPaid(payment) && inPeriod(payment.paid_at || payment.created_at, startDate, endDate));
    const lessons = (snapshot.lessons || []).filter(lesson =>
      lesson.student_id !== DEMO_STUDENT_ID && lesson.teacher_id !== TEST_TEACHER_ID
      && root.yorkLessonPayable(lesson, now)
      && inPeriod(lesson.lesson_date, startDate, endDate));
    const expenses = (snapshot.expenses || []).filter(expense => inPeriod(expense.expense_date, startDate, endDate));
    const profiles = snapshot.profiles || [];
    const students = profiles.filter(profile => profile.role === 'student' && profile.id !== DEMO_STUDENT_ID);
    const teachers = profiles.filter(profile => profile.role === 'teacher' && profile.id !== TEST_TEACHER_ID);
    const studentById = new Map(students.map(student => [student.id, student]));
    const teacherById = new Map(teachers.map(teacher => [teacher.id, teacher]));

    let teacherPayout = 0;
    let payoutRatesComplete = true;
    const soloDefault = Number(snapshot.pricing?.rate_solo);
    const crewDefault = Number(snapshot.pricing?.rate_crew);
    for (const lesson of root.yorkPaySessions(lessons)) {
      if (!lesson.is_trial && !lesson.student_id) continue;
      if (!lesson.teacher_id) { payoutRatesComplete = false; continue; }
      const student = studentById.get(lesson.student_id);
      const teacher = teacherById.get(lesson.teacher_id);
      const crew = !lesson.is_trial && (Boolean(lesson.group_id) || student?.format === 'CREW');
      const rate = Number(crew ? (teacher?.rate_crew || crewDefault) : (teacher?.rate_solo || soloDefault));
      if (!Number.isFinite(rate) || rate <= 0) {
        payoutRatesComplete = false;
        continue;
      }
      teacherPayout += (root.yorkPayMinutes(lesson) / 60) * rate;
    }

    teacherPayout = Math.round(teacherPayout * 100) / 100;
    const revenue = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    const expensesTotal = expenses.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
    const trialLessons = lessons.filter(lesson => lesson.is_trial && lesson.status === 'completed');
    const regularLessons = lessons.filter(lesson => !lesson.is_trial && lesson.student_id && lesson.status === 'completed');
    const requestsByLesson = new Map();
    for (const request of snapshot.trialRequests || []) {
      if (request.converted_student_id === DEMO_STUDENT_ID || request.assigned_teacher_id === TEST_TEACHER_ID) continue;
      if (!request.converted_lesson_id) continue;
      const linked = requestsByLesson.get(request.converted_lesson_id) || [];
      linked.push(request);
      requestsByLesson.set(request.converted_lesson_id, linked);
    }
    const paymentsById = new Map((snapshot.payments || [])
      .filter(payment => payment.student_id !== DEMO_STUDENT_ID).map(payment => [payment.id, payment]));
    const countedPayments = new Set();
    let paidConversions = 0;
    let trialConversionComplete = trialLessons.length === 0;
    if (trialLessons.length) {
      trialConversionComplete = true;
      for (const lesson of trialLessons) {
        const linkedRequests = requestsByLesson.get(lesson.id) || [];
        if (linkedRequests.length !== 1) { trialConversionComplete = false; continue; }
        const request = linkedRequests[0];
        if (request.status !== 'completed' || request.attended !== true
          || !request.assigned_teacher_id || request.assigned_teacher_id !== lesson.teacher_id
          || !['Не подошло', 'Купил абонемент'].includes(request.outcome_result)) {
          trialConversionComplete = false;
          continue;
        }
        if (request.outcome_result === 'Купил абонемент') {
          const payment = paymentsById.get(request.converted_payment_id);
          const linkedStudentId = request.converted_student_id;
          if (!payment || !isPaid(payment) || !linkedStudentId || linkedStudentId === DEMO_STUDENT_ID
            || countedPayments.has(payment.id) || payment.student_id !== linkedStudentId) {
            trialConversionComplete = false;
            continue;
          }
          countedPayments.add(payment.id);
          paidConversions += 1;
        }
      }
    }

    return Object.freeze({
      revenue,
      teacherPayout: payoutRatesComplete ? teacherPayout : null,
      expenses: expensesTotal,
      netIncome: payoutRatesComplete ? Math.round((revenue - teacherPayout - expensesTotal) * 100) / 100 : null,
      completedTrials: trialLessons.length,
      trialConversion: Object.freeze({
        completedTrials: trialLessons.length,
        paidConversions,
        percent: trialConversionComplete && trialLessons.length
          ? Math.round(paidConversions * 100 / trialLessons.length) : null,
        complete: trialConversionComplete
      }),
      completedLessons: root.yorkPaySessions(regularLessons).length,
      paidCancellations: root.yorkPaySessions(lessons.filter(row => row.is_trial || row.student_id)).length
        - trialLessons.length - root.yorkPaySessions(regularLessons).length,
      activeStudents: students.filter(student => student.student_status === 'active').length,
      teachers: teachers.length,
      source: 'supabase',
      periodTimezone: 'Europe/Moscow',
      payoutRatesComplete,
      caveats: Object.freeze([
        ...(!trialConversionComplete ? ['Конверсия пробных не показана полностью: проверьте итог каждого завершённого пробного и точную связь оплаченного абонемента.'] : []),
        'Атрибуция рекламных каналов и CPL/ROMI не вычисляются без UTM и привязки расходов к кампании.',
        'Отток, CSAT, удержание и LTV требуют подтверждённых событий ухода/обратной связи и согласованной семантики возвратов.'
      ])
    });
  }

  function createYorkReportsRepository(client) {
    if (!client?.from || !client?.auth?.getUser) {
      throw new Error('Для отчётов нужен авторизованный клиент Supabase.');
    }

    async function requireAdmin() {
      const { data, error } = await client.auth.getUser();
      if (error) throw error;
      const user = data?.user;
      if (!user) throw new Error('Сессия завершилась. Войдите в админку заново.');
      const { data: profile, error: profileError } = await client.from('profiles')
        .select('id,role').eq('id', user.id).maybeSingle();
      if (profileError) throw profileError;
      if (profile?.role !== 'admin') throw new Error('Отчёты доступны только администратору.');
    }

    // Read all pages in a stable order, including projects with a lower API row limit.
    async function allRows(table, columns, filter = query => query) {
      const data = [];
      for (;;) {
        const page = await filter(client.from(table).select(columns, { count: 'exact' }))
          .order('id').range(data.length, data.length + 999);
        if (page.error) return page;
        data.push(...page.data);
        if (data.length >= page.count && page.count != null) return { data };
        if (!page.data.length) throw new Error('Не удалось получить все строки: ' + table);
      }
    }

    async function loadSnapshot({ overview = false } = {}) {
      await requireAdmin();
      const [profilesResult, paymentsResult, lessonsResult, expensesResult, requestsResult, pricingResult, clubResult, groupsResult] = await Promise.all([
        allRows('profiles', 'id,role,student_status,format,rate_solo,rate_crew' + (overview ? ',full_name' : ''), query => query
          .in('role', ['student', 'teacher'])),
        allRows('payments', 'id,student_id,amount,paid_at,created_at,status' + (overview ? ',lessons_included,lessons_used' : '')),
        allRows('lessons', 'id,student_id,teacher_id,group_id,lesson_date,duration_minutes,status,is_trial,pay_despite_cancel' + (overview ? ',payment_id' : '')),
        allRows('expenses', 'id,category,amount,expense_date,description'),
        allRows('trial_requests', 'id,status,attended,outcome_result,assigned_teacher_id,converted_student_id,converted_payment_id,converted_lesson_id' + (overview ? ',archived' : '')),
        client.from('pricing_settings').select('rate_solo,rate_crew').eq('id', 1).maybeSingle(),
        overview ? allRows('talk_club_leads', 'id,workflow_status,archived') : null,
        overview ? allRows('groups', 'id,name,is_talk_club') : null
      ]);
      const profiles = resultOrThrow(profilesResult, 'Не удалось загрузить профили')
        .filter(profile => profile.id !== DEMO_STUDENT_ID && profile.id !== TEST_TEACHER_ID);
      const payments = resultOrThrow(paymentsResult, 'Не удалось загрузить оплаты')
        .filter(payment => payment.student_id !== DEMO_STUDENT_ID);
      const lessons = resultOrThrow(lessonsResult, 'Не удалось загрузить занятия')
        .filter(lesson => lesson.student_id !== DEMO_STUDENT_ID && lesson.teacher_id !== TEST_TEACHER_ID);
      const expenses = resultOrThrow(expensesResult, 'Не удалось загрузить расходы');
      const requests = resultOrThrow(requestsResult, 'Не удалось загрузить заявки')
        .filter(request => request.converted_student_id !== DEMO_STUDENT_ID && request.assigned_teacher_id !== TEST_TEACHER_ID);
      const pricingData = resultOrThrow(pricingResult, 'Не удалось загрузить общие ставки');
      const pricing = Array.isArray(pricingData) ? null : pricingData;

      return Object.freeze({
        profiles,
        payments,
        lessons,
        expenses,
        pricing: pricing || null,
        trialRequests: requests,
        ...(overview ? {
          talkClubLeads: resultOrThrow(clubResult, 'Не удалось загрузить заявки Talk Club'),
          groups: resultOrThrow(groupsResult, 'Не удалось загрузить группы')
        } : {}),
        source: 'supabase',
        demoStudentExcluded: true,
        testTeacherExcluded: true,
        calculatePeriod: options => calculatePeriod({ profiles, payments, lessons, expenses, pricing: pricing || null, trialRequests: requests }, options)
      });
    }

    return Object.freeze({ loadSnapshot });
  }

  root.YORK_REPORTS_DATA = Object.freeze({ createRepository: createYorkReportsRepository, calculatePeriod, schoolDateKey });
})(window);
