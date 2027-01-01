/*
 * YORK! finance data adapter.
 * Defines verified access to finance tables. No read/write happens
 * until an authenticated page explicitly creates the repository and calls a method.
 * The finance-foundation migration adds the payment contract and settings schema.
 */
(function (root) {
  'use strict';

  const HIDDEN_DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const PAYMENT_FIELDS = new Set([
    'amount', 'lessons_included', 'lessons_used', 'payment_url', 'paid_at', 'valid_until',
    'contract_number', 'contract_date', 'package_format', 'status'
  ]);
  const PAYMENT_STATUSES = new Set(['pending', 'active', 'expired']);
  const PAYMENT_FORMATS = new Set(['SOLO', 'CREW', 'TALK_CLUB']);
  const CONTRACT_BUCKET = 'york-payment-contracts';
  const MAX_CONTRACT_BYTES = 10 * 1024 * 1024;
  const CONTRACT_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
  const isDateKey = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };

  function todayInSchoolTimezone(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function remainingLessons(payment, lessons) {
    const completed = (lessons || []).filter(l => l.payment_id === payment.id && l.status === 'completed' && !l.is_trial).length;
    return Math.max(0, Number(payment.lessons_included || 0) - Math.max(completed, Number(payment.lessons_used || 0)));
  }

  function assertResult(result, label) {
    if (result.error) {
      const error = new Error(`${label}: ${result.error.message || 'ошибка запроса'}`);
      error.cause = result.error;
      throw error;
    }
    return result.data;
  }

  function createYorkFinanceRepository(client) {
    if (!client?.from || !client?.auth?.getUser) {
      throw new Error('Для финансов нужен авторизованный клиент Supabase.');
    }
    const loginDrafts = new Map();
    const pendingOperations = new Map();

    async function requireAdmin() {
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      const user = authData?.user;
      if (!user) throw new Error('Сессия завершилась. Войдите в админку заново.');
      const { data, error } = await client.from('profiles').select('id,role').eq('id', user.id).maybeSingle();
      if (error) throw error;
      if (data?.role !== 'admin') throw new Error('Доступ к финансам есть только у администратора.');
      return user;
    }

    async function loadSnapshot() {
      await requireAdmin();
      const [studentsResult, teachersResult, paymentsResult, lessonsResult, expensesResult, pricingResult, linksResult, contractsResult] = await Promise.all([
        client.from('profiles').select('id,full_name,role,student_status,format,level,teacher_id,group_id,created_at,contact_telegram,contact_phone,contact_email')
          .eq('role', 'student').order('full_name'),
        client.from('profiles').select('id,full_name,role,rate_solo,rate_crew').eq('role', 'teacher').order('full_name'),
        client.from('payments').select('*, profiles!payments_student_id_fkey(id,full_name)')
          .order('created_at', { ascending: false }),
        client.from('lessons').select('id,student_id,payment_id,lesson_date,duration_minutes,status,is_trial'),
        client.from('expenses').select('*').order('expense_date', { ascending: false }),
        client.from('pricing_settings').select('*').eq('id', 1).maybeSingle(),
        client.from('payment_link_settings').select('*').eq('id', 1).maybeSingle(),
        client.from('payment_contracts').select('*')
      ]);
      const students = assertResult(studentsResult, 'Не удалось загрузить учеников');
      const teachers = assertResult(teachersResult, 'Не удалось загрузить преподавателей');
      const payments = assertResult(paymentsResult, 'Не удалось загрузить абонементы');
      const lessons = assertResult(lessonsResult, 'Не удалось загрузить связанные занятия');
      const expenses = assertResult(expensesResult, 'Не удалось загрузить расходы');
      const pricing = assertResult(pricingResult, 'Не удалось загрузить тарифы');
      const paymentLinks = assertResult(linksResult, 'Не удалось загрузить платёжную ссылку');
      const contracts = assertResult(contractsResult, 'Не удалось загрузить договоры');
      const visibleStudents = (students || []).filter(row => row.id !== HIDDEN_DEMO_STUDENT_ID);
      const visibleIds = new Set(visibleStudents.map(row => row.id));
      const visiblePayments = (payments || []).filter(row => row.student_id !== HIDDEN_DEMO_STUDENT_ID);
      const visibleLessons = (lessons || []).filter(row => row.student_id !== HIDDEN_DEMO_STUDENT_ID);

      return {
        students: visibleStudents,
        teachers: teachers || [],
        payments: visiblePayments.map(payment => ({
          ...payment,
          contract: (contracts || []).find(contract => contract.payment_id === payment.id) || null,
          remaining_lessons: remainingLessons(payment, visibleLessons)
        })),
        lessons: visibleLessons,
        expenses: expenses || [],
        pricing: pricing || null,
        paymentLinkSettings: paymentLinks || null,
        source: 'supabase',
        demoStudentExcluded: true,
        contractSupport: true,
        orphanPayments: visiblePayments.filter(payment => payment.student_id && !visibleIds.has(payment.student_id))
      };
    }

    async function createPayment(input) {
      await requireAdmin();
      const studentId = String(input?.student_id || '');
      const packageFormat = String(input?.package_format || '').trim().toUpperCase();
      const lessonsIncluded = Number(input?.lessons_included);
      const lessonsUsed = input?.lessons_used == null || input.lessons_used === '' ? 0 : Number(input.lessons_used);
      const amount = input?.amount == null || input.amount === '' ? null : Number(input.amount);
      if (!studentId || studentId === HIDDEN_DEMO_STUDENT_ID) throw new Error('Выберите реального ученика.');
      if (!PAYMENT_FORMATS.has(packageFormat)) throw new Error('Укажите формат абонемента: SOLO, CREW или Talk Club.');
      const { data: student, error: studentError } = await client.from('profiles').select('id,role')
        .eq('id', studentId).eq('role', 'student').maybeSingle();
      if (studentError) throw studentError;
      if (!student) throw new Error('Выбранный профиль не найден или не является учеником.');
      if (!Number.isInteger(lessonsIncluded) || lessonsIncluded < 1) throw new Error('Количество занятий должно быть целым числом больше нуля.');
      if (!Number.isInteger(lessonsUsed) || lessonsUsed < 0) throw new Error('Количество использованных занятий должно быть целым числом не меньше нуля.');
      if (amount !== null && (!Number.isInteger(amount) || amount < 0)) throw new Error('Сумма абонемента должна быть целым числом рублей.');
      const status = input.status === 'paid' ? 'active' : (input.status || 'pending');
      if (!PAYMENT_STATUSES.has(status)) throw new Error('Неизвестный статус оплаты.');
      const paidAt = input.paid_at || (status === 'active' ? todayInSchoolTimezone() : null);
      const validUntil = String(input.valid_until || '').trim() || null;
      const contractNumber = String(input.contract_number || '').trim() || null;
      const contractDate = String(input.contract_date || '').trim() || null;
      if (paidAt && !isDateKey(paidAt)) throw new Error('Укажите существующую дату оплаты.');
      if (validUntil && !isDateKey(validUntil)) throw new Error('Укажите существующую дату окончания абонемента.');
      if (contractNumber && !/^\d{4}-\d{3,}$/.test(contractNumber)) throw new Error('Номер договора укажите в формате ГГГГ-ННН.');
      if (contractDate && !isDateKey(contractDate)) throw new Error('Укажите существующую дату договора.');
      if (contractNumber && contractDate && contractNumber.slice(0, 4) !== contractDate.slice(0, 4)) throw new Error('Год в номере договора должен совпадать с годом договора.');
      const payload = {
        student_id: studentId,
        package_format: packageFormat,
        lessons_included: lessonsIncluded,
        lessons_used: lessonsUsed,
        amount,
        payment_url: input.payment_url || null,
        contract_number: contractNumber,
        contract_date: contractDate,
        paid_at: paidAt,
        valid_until: validUntil,
        status
      };
      const { data, error } = await client.from('payments').insert(payload).select().single();
      return assertResult({ data, error }, 'Не удалось сохранить абонемент');
    }

    async function updatePayment(paymentId, input) {
      await requireAdmin();
      if (!paymentId) throw new Error('Не указан абонемент.');
      const payload = Object.fromEntries(Object.entries(input || {}).filter(([key]) => PAYMENT_FIELDS.has(key)));
      if (!Object.keys(payload).length) throw new Error('Нет допустимых изменений.');
      if (payload.status && !PAYMENT_STATUSES.has(payload.status)) throw new Error('Неизвестный статус оплаты.');
      if (payload.package_format !== undefined) {
        payload.package_format = String(payload.package_format || '').trim().toUpperCase();
        if (!PAYMENT_FORMATS.has(payload.package_format)) throw new Error('Укажите формат абонемента: SOLO, CREW или Talk Club.');
      }
      if (payload.lessons_used !== undefined && (!Number.isInteger(Number(payload.lessons_used)) || Number(payload.lessons_used) < 0)) {
        throw new Error('Количество использованных занятий должно быть целым числом не меньше нуля.');
      }
      if (payload.lessons_included !== undefined && (!Number.isInteger(Number(payload.lessons_included)) || Number(payload.lessons_included) < 1)) {
        throw new Error('Количество занятий должно быть целым числом больше нуля.');
      }
      if (payload.amount !== undefined && payload.amount !== null && (!Number.isInteger(Number(payload.amount)) || Number(payload.amount) < 0)) {
        throw new Error('Сумма абонемента должна быть целым числом рублей.');
      }
      if (payload.paid_at && !isDateKey(payload.paid_at)) throw new Error('Укажите существующую дату оплаты.');
      if (payload.contract_number !== undefined) {
        payload.contract_number = String(payload.contract_number || '').trim() || null;
        if (payload.contract_number && !/^\d{4}-\d{3,}$/.test(payload.contract_number)) throw new Error('Номер договора укажите в формате ГГГГ-ННН.');
      }
      if (payload.contract_date !== undefined) {
        payload.contract_date = String(payload.contract_date || '').trim() || null;
        if (payload.contract_date && !isDateKey(payload.contract_date)) throw new Error('Укажите существующую дату договора.');
      }
      if (payload.contract_number && payload.contract_date && payload.contract_number.slice(0, 4) !== payload.contract_date.slice(0, 4)) {
        throw new Error('Год в номере договора должен совпадать с годом договора.');
      }
      if (payload.valid_until !== undefined) {
        payload.valid_until = String(payload.valid_until || '').trim() || null;
        if (payload.valid_until && !isDateKey(payload.valid_until)) throw new Error('Укажите существующую дату окончания абонемента.');
      }
      if (payload.status === 'pending' && payload.paid_at) throw new Error('У ожидающего оплаты абонемента не должно быть даты оплаты.');
      if (payload.status === 'pending' && payload.paid_at === undefined) payload.paid_at = null;
      if (payload.status === 'active' && !payload.paid_at) {
        const { data: existing, error: existingError } = await client.from('payments').select('id,paid_at')
          .eq('id', paymentId).maybeSingle();
        if (existingError) throw existingError;
        if (!existing) throw new Error('Абонемент не найден или доступ к нему запрещён.');
        payload.paid_at = existing.paid_at || todayInSchoolTimezone();
      }
      const { data, error } = await client.from('payments').update(payload).eq('id', paymentId).select().maybeSingle();
      const row = assertResult({ data, error }, 'Не удалось обновить абонемент');
      if (!row) throw new Error('Абонемент не найден или доступ к нему запрещён.');
      return row;
    }

    async function confirmPayment(paymentId, paidAt = todayInSchoolTimezone()) {
      return updatePayment(paymentId, { status: 'active', paid_at: paidAt });
    }

    async function createExpense(input) {
      const user = await requireAdmin();
      const category = String(input?.category || '').trim();
      const amount = Number(input?.amount);
      const expenseDate = String(input?.expense_date || todayInSchoolTimezone());
      if (!category) throw new Error('Укажите категорию расхода.');
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Сумма расхода должна быть больше нуля.');
      if (!isDateKey(expenseDate)) throw new Error('Укажите существующую дату расхода.');
      const { data, error } = await client.from('expenses').insert({
        category, amount, expense_date: expenseDate,
        description: String(input.description || '').trim() || null,
        created_by: user.id
      }).select().single();
      return assertResult({ data, error }, 'Не удалось сохранить расход');
    }

    async function deleteExpense(expenseId) {
      await requireAdmin();
      if (!expenseId) throw new Error('Не указан расход.');
      const { data, error } = await client.from('expenses').delete().eq('id', expenseId).select('id').maybeSingle();
      const row = assertResult({ data, error }, 'Не удалось удалить расход');
      if (!row) throw new Error('Расход не найден или доступ к нему запрещён.');
      return true;
    }

    async function savePricing(input) {
      await requireAdmin();
      const allowed = ['rate_solo', 'rate_crew', 'solo_4', 'solo_8', 'solo_12', 'crew_4', 'crew_8', 'crew_12', 'referral_discount_percent'];
      const payload = Object.fromEntries(allowed.filter(key => input?.[key] !== undefined).map(key => [key, Number(input[key])]));
      if (Object.values(payload).some(value => !Number.isFinite(value) || value < 0)) throw new Error('Тарифы и скидка должны быть неотрицательными числами.');
      if (['rate_solo', 'rate_crew'].some(key => payload[key] !== undefined && !Number.isInteger(payload[key]))) throw new Error('Почасовые ставки должны быть целыми числами в рублях.');
      if (Object.keys(payload).length) {
        const { data, error } = await client.from('pricing_settings').update({ ...payload, updated_at: new Date().toISOString() })
          .eq('id', 1).select().maybeSingle();
        const row = assertResult({ data, error }, 'Не удалось сохранить тарифы');
        if (!row) throw new Error('Настройка тарифов не найдена или недоступна.');
      }
      if (input?.solo_full_url !== undefined) {
        const { data, error } = await client.from('payment_link_settings').update({ solo_full_url: input.solo_full_url || null })
          .eq('id', 1).select().maybeSingle();
        const row = assertResult({ data, error }, 'Тарифы сохранены, но платёжная ссылка не обновилась');
        if (!row) throw new Error('Тарифы сохранены, но настройка платёжной ссылки не найдена. Проверьте её отдельно.');
      }
      return true;
    }

    function contractFileDetails(file) {
      if (file.size < 1 || file.size > MAX_CONTRACT_BYTES) throw new Error('Файл договора должен быть не больше 10 МБ.');
      const extension = String(file.name || '').split('.').pop().toLowerCase();
      const fallbackTypes = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
      const contentType = file.type || fallbackTypes[extension];
      if (!CONTRACT_TYPES.has(contentType) || (file.type && fallbackTypes[extension] !== file.type)) throw new Error('Разрешены файлы PDF, PNG, JPG или WEBP.');
      return { file_name: file.name, content_type: contentType, size_bytes: file.size };
    }

    async function uploadPaymentContract(paymentId, file) {
      const user = await requireAdmin();
      if (!paymentId || !file) throw new Error('Выберите абонемент и файл договора.');
      const details = contractFileDetails(file);
      const { data: payment, error: paymentError } = await client.from('payments').select('id,student_id')
        .eq('id', paymentId).maybeSingle();
      if (paymentError) throw paymentError;
      if (!payment?.student_id || payment.student_id === HIDDEN_DEMO_STUDENT_ID) throw new Error('Абонемент не найден.');
      const safeName = String(file.name || 'contract').normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-120) || 'contract';
      const path = `${paymentId}/${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await client.storage.from(CONTRACT_BUCKET).upload(path, file, {
        contentType: details.content_type, upsert: false
      });
      if (uploadError) throw uploadError;
      const { data: previous, error: previousError } = await client.from('payment_contracts').select('storage_path')
        .eq('payment_id', paymentId).maybeSingle();
      if (previousError) {
        const { error: cleanupError } = await client.storage.from(CONTRACT_BUCKET).remove([path]);
        if (cleanupError) throw new Error(`Не удалось проверить старый договор: ${previousError.message}. Новый файл загружен, но не привязан; путь: ${path}.`);
        throw previousError;
      }
      const { error: saveError } = await client.from('payment_contracts').upsert({
        payment_id: paymentId, student_id: payment.student_id, storage_path: path,
        ...details, uploaded_by: user.id
      }, { onConflict: 'payment_id' });
      if (saveError) {
        const { error: cleanupError } = await client.storage.from(CONTRACT_BUCKET).remove([path]);
        if (cleanupError) throw new Error(`Договор не привязан к абонементу: ${saveError.message}. Не удалось удалить загруженный файл ${path}: ${cleanupError.message}`);
        throw saveError;
      }
      if (previous?.storage_path && previous.storage_path !== path) {
        const { error: removeOldError } = await client.storage.from(CONTRACT_BUCKET).remove([previous.storage_path]);
        if (removeOldError) throw new Error(`Новый договор привязан, но старый файл не удалось удалить: ${removeOldError.message}`);
      }
      return { payment_id: paymentId, storage_path: path, ...details };
    }

    async function savePaymentWithUploadedContract(payment, file) {
      const user = await requireAdmin();
      const details = contractFileDetails(file);
      const number = String(payment.contract_number || '').trim();
      if (!/^\d{4}-\d{3,}$/.test(number)) throw new Error('Укажите номер договора для прикрепления файла.');

      // The issued number is unique. Resume only a payment matching the submitted details.
      const existing = assertResult(await client.from('payments')
        .select('id,student_id,package_format,lessons_included,amount,status,contract_date')
        .eq('contract_number', number).is('contract_source_payment_id', null).maybeSingle(), 'Не удалось проверить номер договора');
      if (existing && (existing.student_id !== payment.student_id || existing.package_format !== payment.package_format ||
          existing.lessons_included !== payment.lessons_included || existing.amount == null ||
          Number(existing.amount) !== payment.amount || existing.status !== payment.status || existing.contract_date !== payment.contract_date)) {
        throw new Error('Этот номер уже относится к другому абонементу. Проверьте номер и данные абонемента.');
      }
      if (!existing) {
        const pending = assertResult(await client.from('payments').select('id')
          .eq('student_id', payment.student_id).eq('status', 'pending').limit(1), 'Не удалось проверить ожидающие оплаты абонементы');
        if (pending?.length) throw new Error('У ученика уже есть абонемент, ожидающий оплаты.');
      }
      const row = existing || await createPayment(payment);
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      const path = `${row.id}/manual-${fingerprint}`;
      const bucket = client.storage.from(CONTRACT_BUCKET);
      const findContract = () => client.from('payment_contracts').select('storage_path')
        .eq('payment_id', row.id).maybeSingle();

      const linked = assertResult(await findContract(), 'Не удалось проверить готовый договор');
      if (linked?.storage_path === path) return row;
      if (linked) throw new Error('У абонемента уже есть договор. Чтобы заменить его, откройте реестр.');

      try {
        const { error: uploadError } = await bucket.upload(path, file, { contentType: details.content_type, upsert: false });
        if (uploadError) {
          // The upload may have reached storage before its response was lost.
          const { data: uploaded, error: lookupError } = await bucket.download(path);
          if (lookupError || uploaded?.size !== details.size_bytes) throw uploadError;
        }
        const { error: saveError } = await client.from('payment_contracts').insert({
          payment_id: row.id, student_id: row.student_id, storage_path: path, ...details, uploaded_by: user.id
        });
        if (saveError) {
          const saved = assertResult(await findContract(), 'Не удалось подтвердить прикрепление договора');
          if (saved?.storage_path === path) return row;
          if (saved) {
            assertResult(await bucket.remove([path]), 'Не удалось удалить лишний файл');
            throw new Error('К абонементу уже прикрепили другой договор.');
          }
          throw saveError;
        }
        return row;
      } catch (error) {
        throw new Error(`Абонемент № ${number} сохранён. Проверьте связь и повторите сохранение с тем же номером и файлом. ${error.message || ''}`, { cause: error });
      }
    }

    async function getContractOperation(userId, payment, student) {
      const identity = student
        ? [student.full_name.trim().toLowerCase(), student.contact_telegram, student.contact_phone]
        : [payment.student_id];
      const encoded = new TextEncoder().encode(JSON.stringify(identity));
      const hash = await crypto.subtle.digest('SHA-256', encoded);
      const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      const key = `york-contract-operation:${userId}:${fingerprint}`;
      let id = pendingOperations.get(key);
      try { id ||= sessionStorage.getItem(key); } catch { /* Same-page retries remain available. */ }
      if (!/^[a-f0-9-]{36}$/.test(id || '')) id = crypto.randomUUID();
      pendingOperations.set(key, id);
      try { sessionStorage.setItem(key, id); } catch { /* No credentials are kept in storage. */ }
      return { id, key };
    }

    async function provisionContractStudent(id, student, packageFormat) {
      const email = 'stucontract' + id.replace(/-/g, '') + '@weyork.internal';
      const payload = { ...student, format: packageFormat === 'CREW' ? 'CREW' : 'SOLO' };
      async function recover() {
        return assertResult(await client.rpc('admin_resolve_contract_student', {
          p_operation: id, p_student: payload
        }), 'Не удалось проверить учётную запись ученика');
      }
      const existing = await recover();
      const previous = loginDrafts.get(id);
      if (existing) return { id: existing, email, password: previous?.confirmed ? previous.password : null };
      const password = previous?.password || 'Aa9!' + crypto.randomUUID().replace(/-/g, '');
      loginDrafts.set(id, { password, confirmed: false });
      const result = await client.functions.invoke('smart-endpoint', {
        body: { ...payload, email, password, role: 'student', level: 'A1', timezone: 'Europe/Moscow' }
      });
      const recovered = await recover();
      if (!recovered) {
        throw new Error(result.data?.error || result.error?.message || 'Сервис входа не создал учётную запись ученика.');
      }
      if (result.data?.id && result.data.id !== recovered) {
        throw new Error('Сервис входа вернул другой профиль. Договор не сохранён.');
      }
      const confirmed = !result.error && result.data?.id === recovered;
      if (confirmed) loginDrafts.set(id, { password, confirmed });
      return { id: recovered, email, password: confirmed ? password : null };
    }

    async function savePaymentWithContract({ payment, student, file, source, representative }) {
      const user = await requireAdmin();
      const { id, key } = await getContractOperation(user.id, payment, student);
      const access = student ? await provisionContractStudent(id, student, payment.package_format) : null;
      const studentId = access?.id || payment.student_id;
      const bucket = client.storage.from(CONTRACT_BUCKET);
      async function findSaved() {
        return client.from('payment_contracts').select('payment_id,storage_path')
          .eq('payment_id', id).eq('student_id', studentId).maybeSingle();
      }
      function complete() {
        pendingOperations.delete(key);
        loginDrafts.delete(id);
        try { sessionStorage.removeItem(key); } catch { /* The result is already recorded. */ }
        return { paymentId: id, access };
      }
      const existing = assertResult(await findSaved(), 'Не удалось проверить ранее сохранённый договор');
      if (existing) return complete();
      if (source) {
        const record = assertResult(await client.from('payment_contracts').select('storage_path,file_name,content_type')
          .eq('payment_id', source).eq('student_id', studentId).single(), 'Договор ученика не найден');
        const blob = assertResult(await bucket.download(record.storage_path), 'Не удалось получить исходный договор');
        file = new File([blob], record.file_name, { type: record.content_type });
      }
      if (!file || file.size < 1 || file.size > MAX_CONTRACT_BYTES || !CONTRACT_TYPES.has(file.type)) {
        throw new Error('Допустимы PDF, PNG, JPG или WEBP до 10 МБ.');
      }
      const path = id + '/contract-' + crypto.randomUUID();
      const uploaded = await bucket.upload(path, file, { contentType: file.type, upsert: false });
      if (uploaded.error) {
        const cleanup = await bucket.remove([path]);
        if (cleanup.error) throw new Error('Не удалось подтвердить загрузку или очистить подготовленный файл. Повторите сохранение.');
        assertResult(uploaded, 'Не удалось загрузить договор');
      }
      const { error } = await client.rpc('admin_save_payment_contract', {
        p_payment: { ...payment, id, student_id: studentId },
        p_student: null,
        p_file: {
          path, file_name: file.name, content_type: file.type, size_bytes: file.size,
          representative_full_name: representative || null
        },
        p_source: source || null
      });
      const check = await findSaved();
      if (check.data) {
        if (check.data.storage_path !== path) {
          const cleanup = await bucket.remove([path]);
          if (cleanup.error) throw new Error('Договор сохранён, но лишний подготовленный файл не удалился. Повторите сохранение для подтверждения.');
        }
        return complete();
      }
      if (check.error || !error?.code || error.code.startsWith('PGRST0')) {
        throw new Error('Не удалось подтвердить сохранение. Проверьте реестр перед повтором.');
      }
      const { error: cleanupError } = await bucket.remove([path]);
      if (cleanupError) throw new Error(`Абонемент не сохранён. Не удалось убрать подготовленный файл (${path}): ${cleanupError.message}`);
      throw error;
    }

    async function getContractPaymentPhone() {
      await requireAdmin();
      const settings = assertResult(
        await client.from('contract_issuer_settings').select('payment_phone').eq('id', 1).maybeSingle(),
        'Не удалось загрузить реквизиты исполнителя'
      );
      return settings?.payment_phone || null;
    }

    async function getPaymentContractUrl(paymentId, expiresIn = 300, download = false) {
      await requireAdmin();
      if (!paymentId) throw new Error('Не указан абонемент.');
      const { data: contract, error } = await client.from('payment_contracts').select('storage_path,file_name')
        .eq('payment_id', paymentId).maybeSingle();
      if (error) throw error;
      if (!contract) throw new Error('К этому абонементу ещё не прикреплён договор.');
      const options = download ? { download: contract.file_name } : undefined;
      const { data, error: urlError } = await client.storage.from(CONTRACT_BUCKET).createSignedUrl(contract.storage_path, expiresIn, options);
      if (urlError) throw urlError;
      return data.signedUrl;
    }

    async function deletePaymentContract(paymentId) {
      await requireAdmin();
      if (!paymentId) throw new Error('Не указан абонемент.');
      const { data: contract, error } = await client.from('payment_contracts').select('storage_path')
        .eq('payment_id', paymentId).maybeSingle();
      if (error) throw error;
      if (!contract) return false;
      const { data: deleted, error: deleteError } = await client.from('payment_contracts').delete()
        .eq('payment_id', paymentId).select('payment_id').maybeSingle();
      if (deleteError) throw deleteError;
      if (!deleted) throw new Error('Договор не найден или доступ к нему запрещён.');
      const { error: removeError } = await client.storage.from(CONTRACT_BUCKET).remove([contract.storage_path]);
      if (removeError) throw new Error(`Запись договора удалена, но файл остался в хранилище (${contract.storage_path}): ${removeError.message}`);
      return true;
    }

    return Object.freeze({
      loadSnapshot,
      createPayment,
      updatePayment,
      confirmPayment,
      createExpense,
      deleteExpense,
      savePricing,
      uploadPaymentContract,
      savePaymentWithUploadedContract,
      savePaymentWithContract,
      getContractPaymentPhone,
      getPaymentContractUrl,
      deletePaymentContract,
      remainingLessons,
      capabilities: Object.freeze({
        payments: true, paymentDelete: false, expenses: true, pricing: true,
        studentDocumentsReadOnly: false, studentDocumentUpload: false, studentDocumentDelete: false,
        paymentContractLink: true, paymentContractUpload: true, paymentContractDelete: true, trialConversionLinking: false,
        referralDiscountCalculation: false, automaticLessonScheduling: false
      })
    });
  }

  root.createYorkFinanceRepository = createYorkFinanceRepository;
  root.YORK_FINANCE_REPOSITORY_LIVE_ENABLED = false;
})(typeof window !== 'undefined' ? window : globalThis);
