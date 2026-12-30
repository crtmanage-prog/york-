/* Live student registry and profile actions; all database access is admin-gated. */
(function (root) {
  'use strict';

  const DEMO_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const byId = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let repository, snapshot, selectedStudentId, statusNode, client;
  let activeFilter = 'all', viewMode = 'cards', currentPage = 1;
  const pageSize = 6;

  function setStatus(message, isError = false) {
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.state = isError ? 'error' : 'ok';
    statusNode.classList.toggle('text-red-700', isError);
  }

  function initials(value) {
    return String(value || '').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toLocaleUpperCase('ru') || 'У';
  }

  function contactOf(student) {
    return student.contact_telegram ? '@' + String(student.contact_telegram).replace(/^@/, '')
      : student.contact_phone || student.contact_email || student.contact || 'Контакт не указан';
  }

  function latestPayment(student) {
    return student.payments?.find(payment => payment.status === 'active' && payment.package_format === student.format) || student.payments?.find(payment => payment.status === 'active') || student.payments?.[0] || null;
  }

  function teacherLabel(student) {
    return student.teacher?.full_name || student.group?.teacher?.full_name || 'Преподаватель не назначен';
  }

  function renderTeacherOptions() {
    const select = byId('new-student-teacher');
    if (select && snapshot) {
      const current = select.value;
      select.replaceChildren(new Option('Не назначать сейчас', ''));
      snapshot.teachers.forEach(teacher => select.add(new Option(teacher.full_name, teacher.id)));
      if (snapshot.teachers.some(teacher => teacher.id === current)) select.value = current;
    }
    const filter = byId('students-filter-teacher');
    if (filter && snapshot) {
      const current = filter.value;
      filter.replaceChildren(new Option('Все преподаватели', ''));
      snapshot.teachers.forEach(teacher => filter.add(new Option(teacher.full_name, teacher.id)));
      if (snapshot.teachers.some(teacher => teacher.id === current)) filter.value = current;
    }
    const levelFilter = byId('students-filter-level');
    if (levelFilter && snapshot) {
      const current = levelFilter.value;
      const levels = [...new Set(snapshot.students.filter(student => student.id !== DEMO_ID).map(student => student.level).filter(Boolean))].sort();
      levelFilter.replaceChildren(new Option('Уровень языка (Все)', ''));
      levels.forEach(level => levelFilter.add(new Option(level, level)));
      if (levels.includes(current)) levelFilter.value = current;
    }
  }

  function randomCredential(length) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const bytes = new Uint8Array(length);
    if (!root.crypto?.getRandomValues) throw new Error('В этом браузере недоступна безопасная генерация пароля. Откройте превью в современном браузере.');
    root.crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => chars[byte % chars.length]).join('');
  }

  function serviceLogin() {
    const bytes = new Uint8Array(12);
    if (!root.crypto?.getRandomValues) throw new Error('В этом браузере недоступна безопасная генерация логина. Откройте превью в современном браузере.');
    root.crypto.getRandomValues(bytes);
    return 'stu' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') + '@weyork.internal';
  }

  async function createStudent(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const result = byId('add-student-result');
    const submit = document.querySelector('button[form="add-student-form"]');
    const values = Object.fromEntries(new FormData(form));
    const fullName = String(values.full_name || '').trim();
    if (!fullName) return setStatus('Укажите имя ученика.', true);
    if (!client) return setStatus('Сначала войдите под администратором: создание профиля требует подтверждённой CRM-сессии.', true);
    if (submit) submit.disabled = true;
    if (result) { result.classList.remove('hidden'); result.textContent = 'Создаём профиль в CRM…'; }
    try {
      const password = randomCredential(14);
      const email = serviceLogin();
      const payload = {
        email, password, full_name: fullName, role: 'student',
        contact_telegram: String(values.contact_telegram || '').trim().replace(/^@/, '') || null,
        contact_phone: String(values.contact_phone || '').trim() || null,
        level: String(values.level || 'A1'),
        format: ['SOLO', 'CREW'].includes(values.format) ? values.format : 'SOLO',
        teacher_id: String(values.teacher_id || '').trim() || null,
        timezone: 'Europe/Moscow'
      };
      const { data, error } = await client.functions.invoke('smart-endpoint', { body: payload });
      if (error || data?.error || !data?.id) {
        let detail = data?.error || error?.message;
        if (!detail && error?.context?.json) {
          try { detail = (await error.context.json())?.error; } catch { /* preserve generic message */ }
        }
        throw new Error(detail || 'Сервис создания профиля не вернул ID ученика.');
      }
      await refresh();
      const safeLogin = escapeHtml(email), safePassword = escapeHtml(password);
      if (result) result.innerHTML = `Профиль создан и добавлен в реестр.<br>Логин: <strong>${safeLogin}</strong><br>Временный пароль: <strong>${safePassword}</strong><br>Сохраните эти данные сейчас: автоматическая отправка ученику не настроена.`;
      setStatus(`Профиль «${fullName}» создан в CRM. Покажите ученику временные данные из формы.`);
      form.reset();
      renderTeacherOptions();
    } catch (error) {
      if (result) { result.classList.remove('hidden'); result.textContent = error.message || 'Не удалось создать профиль ученика.'; }
      setStatus(error.message || 'Не удалось создать профиль ученика.', true);
    } finally {
      if (submit) submit.disabled = false;
    }
  }

  function rowFor(student) {
    const row = document.createElement('article');
    row.className = 'p-4 rounded-2xl bg-neutral-50/70 hover:bg-white border border-neutral-100 flex flex-col xl:flex-row xl:items-center justify-between gap-4';
    const payment = latestPayment(student);
    const remaining = payment ? Number(payment.remaining_lessons ?? 0) : null;
    const initialsBox = document.createElement('div');
    initialsBox.className = 'w-11 h-11 rounded-2xl bg-neutral-200/80 text-carbon-ink font-unbounded text-xs font-bold flex items-center justify-center flex-shrink-0';
    initialsBox.textContent = initials(student.full_name);
    const left = document.createElement('div');
    left.className = 'flex items-center gap-3.5 min-w-0';
    const text = document.createElement('div');
    text.className = 'flex flex-col min-w-0';
    const headline = document.createElement('div');
    headline.className = 'flex items-center flex-wrap gap-2';
    const name = document.createElement('strong');
    name.className = 'york-person-name text-[13px] whitespace-nowrap';
    name.textContent = student.full_name;
    const nameWrap = document.createElement('span');
    nameWrap.className = 'text-carbon-ink font-medium'; nameWrap.append(name);
    const format = document.createElement('span');
    format.className = 'px-2 py-0.5 rounded-full bg-neutral-200 text-[12px] font-semibold text-carbon-ink';
    format.textContent = student.format || 'Формат не указан';
    const level = document.createElement('span');
    level.className = 'px-2 py-0.5 rounded-full bg-[#eaf7db] text-[12px] font-medium text-[#3b6600]';
    level.textContent = student.level || 'Уровень не указан';
    headline.append(nameWrap, format, level);
    const meta = document.createElement('div');
    meta.className = 'flex items-center flex-wrap gap-x-4 gap-y-1 mt-1 text-xs text-neutral-500';
    const contact = document.createElement('span'); contact.textContent = contactOf(student);
    const teacher = document.createElement('span'); teacher.textContent = 'Преподаватель: ' + teacherLabel(student);
    const lessons = document.createElement('span'); lessons.textContent = `${student.lessons?.length || 0} занятий в базе`;
    meta.append(contact, teacher, lessons);
    text.append(headline, meta); left.append(initialsBox, text);

    const right = document.createElement('div'); right.className = 'flex items-center justify-between xl:justify-end gap-3 flex-shrink-0';
    const balance = document.createElement('span');
    balance.className = 'px-3 py-1 rounded-full text-[12px] font-medium whitespace-nowrap ' + (remaining === null ? 'bg-neutral-100 text-neutral-600' : remaining <= 1 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700');
    balance.textContent = packageBalances(student) || (remaining === null ? 'Нет абонемента' : remaining <= 0 ? 'Нужно продлить' : `Осталось ${remaining} ${remaining === 1 ? 'урок' : remaining < 5 ? 'урока' : 'уроков'}`);
    const actions = document.createElement('div'); actions.className = 'flex items-center gap-2';
    if (student.contact_telegram) {
      const tg = document.createElement('a'); tg.href = 'https://t.me/' + encodeURIComponent(String(student.contact_telegram).replace(/^@/, ''));
      tg.target = '_blank'; tg.rel = 'noopener noreferrer'; tg.dataset.yorkAction = 'secondary'; tg.className = 'px-3 py-1.5 rounded-full bg-white border border-neutral-200 text-[12px]'; tg.textContent = 'Telegram'; actions.append(tg);
    }
    const card = document.createElement('button'); card.type = 'button'; card.dataset.yorkAction = 'ink'; card.className = 'px-3.5 py-1.5 rounded-full text-[12px]'; card.textContent = 'Карточка →';
    card.addEventListener('click', () => root.openStudentCardModal(student.id)); actions.append(card);
    right.append(balance, actions); row.append(left, right); return row;
  }

  function packageBalances(student) {
    const packages = student.activePayments || [];
    return packages.length > 1 ? packages.map(item =>
      (item.package_format === 'TALK_CLUB' ? 'Talk Club' : item.package_format || 'Абонемент') +
      ' · ' + item.remaining_lessons + '/' + item.lessons_included).join(' • ') : '';
  }

  function remainingOf(student) {
    const payment = latestPayment(student);
    return payment ? Number(payment.remaining_lessons ?? 0) : null;
  }

  function matchesFilter(student) {
    const remaining = remainingOf(student);
    if (activeFilter === 'SOLO' || activeFilter === 'CREW') return String(student.format || '').toUpperCase() === activeFilter;
    if (activeFilter === 'low_balance') return remaining !== null && remaining <= 1;
    if (activeFilter === 'no_payment') return !student.activePayments?.length;
    if (activeFilter === 'new_month') {
      if (!student.created_at) return false;
      const created = new Date(student.created_at), now = new Date();
      return created.getMonth() === now.getMonth() && created.getFullYear() === now.getFullYear();
    }
    return true;
  }

  function filteredStudents() {
    const query = document.querySelector('main input[type="search"]')?.value.trim().toLocaleLowerCase('ru') || '';
    const teacherId = byId('students-filter-teacher')?.value || '';
    const level = byId('students-filter-level')?.value || '';
    const rows = snapshot.students.filter(student => student.id !== DEMO_ID).filter(student => {
      const haystack = [student.full_name, contactOf(student), student.level, teacherLabel(student)].join(' ').toLocaleLowerCase('ru');
      return haystack.includes(query) && (!teacherId || (student.teacher_id || student.group?.teacher_id || '') === teacherId)
        && (!level || String(student.level || '') === level) && matchesFilter(student);
    });
    const sort = byId('students-sort')?.value || 'balance';
    rows.sort((a, b) => {
      if (sort === 'name') return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru');
      if (sort === 'newest') return new Date(b.created_at || 0) - new Date(a.created_at || 0);
      const left = remainingOf(a), right = remainingOf(b);
      return (left === null ? Number.MAX_SAFE_INTEGER : left) - (right === null ? Number.MAX_SAFE_INTEGER : right);
    });
    return rows;
  }

  function renderTable(students) {
    const table = document.createElement('table'); table.className = 'w-full min-w-[720px] text-left text-[13px]';
    table.innerHTML = '<thead><tr class="border-b border-neutral-200 text-[12px] uppercase text-neutral-400"><th class="p-3">Ученик</th><th class="p-3">Контакт</th><th class="p-3">Формат / уровень</th><th class="p-3">Преподаватель</th><th class="p-3">Остаток</th><th class="p-3">Действие</th></tr></thead>';
    const body = document.createElement('tbody');
    students.forEach(student => {
      const tr = document.createElement('tr'); tr.className = 'border-b border-neutral-100 last:border-0';
      const values = [student.full_name, contactOf(student), `${student.format || '—'} · ${student.level || 'уровень не указан'}`, teacherLabel(student)];
      values.forEach(value => { const td = document.createElement('td'); td.className = 'p-3'; td.textContent = value; tr.append(td); });
      const balance = document.createElement('td'); balance.className = 'p-3';
      const remaining = remainingOf(student); balance.textContent = packageBalances(student) || (remaining === null ? 'Нет абонемента' : `${remaining} занятий`); tr.append(balance);
      const action = document.createElement('td'); action.className = 'p-3';
      const open = document.createElement('button'); open.type = 'button'; open.dataset.yorkAction = 'secondary'; open.className = 'rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-[12px]'; open.textContent = 'Карточка'; open.addEventListener('click', () => root.openStudentCardModal(student.id));
      action.append(open); tr.append(action); body.append(tr);
    });
    table.append(body); const wrapper = document.createElement('div'); wrapper.className = 'overflow-x-auto'; wrapper.append(table); return wrapper;
  }

  function exportCsv() {
    if (!snapshot) return setStatus('Дождитесь загрузки данных из CRM.', true);
    const headers = ['Имя', 'Контакт Telegram', 'Телефон', 'Формат', 'Уровень', 'Преподаватель', 'Остаток занятий', 'Дата добавления'];
    const records = filteredStudents().map(student => [student.full_name, student.contact_telegram || '', student.contact_phone || '', student.format || '', student.level || '', teacherLabel(student), remainingOf(student) ?? '', student.created_at || '']);
    const csv = [headers, ...records].map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'york-students.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Выгружено строк: ${records.length}. Применены текущие фильтры.`);
  }

  function renderKpis() {
    const students = snapshot.students.filter(student => student.id !== DEMO_ID);
    const activePayments = students.filter(student => student.activePayments?.length);
    const attention = students.filter(student => { const left = remainingOf(student); return left !== null && left <= 1; });
    const solo = students.filter(student => String(student.format || '').toUpperCase() === 'SOLO').length;
    const crew = students.filter(student => String(student.format || '').toUpperCase() === 'CREW').length;
    const remainingTotal = activePayments.flatMap(student => student.activePayments).reduce((sum, payment) => sum + Number(payment.remaining_lessons ?? 0), 0);
    if (byId('students-kpi-total')) byId('students-kpi-total').textContent = `${students.length} ${students.length === 1 ? 'ученик' : 'учеников'}`;
    if (byId('students-kpi-format-summary')) byId('students-kpi-format-summary').textContent = `${solo} SOLO · ${crew} CREW · ${snapshot.groups.length} групп`;
    if (byId('students-kpi-payments')) byId('students-kpi-payments').textContent = `${activePayments.length} учеников`;
    if (byId('students-kpi-payment-summary')) byId('students-kpi-payment-summary').textContent = `Активные абонементы · ${remainingTotal} занятий осталось`;
    if (byId('students-kpi-attention')) byId('students-kpi-attention').textContent = `${attention.length} учеников`;
    if (byId('students-kpi-attention-summary')) byId('students-kpi-attention-summary').textContent = attention.length ? attention.map(student => student.full_name).join(', ') : 'Нет абонементов с остатком ≤ 1 занятия';
    if (byId('students-kpi-attendance')) byId('students-kpi-attendance').textContent = '—';
    if (byId('students-kpi-attendance-summary')) byId('students-kpi-attendance-summary').textContent = 'Отметки посещаемости отдельно не хранятся';
    const counts = {
      all: students.length, SOLO: solo, CREW: crew,
      low_balance: attention.length,
      no_payment: students.filter(student => !student.activePayments?.length).length,
      new_month: students.filter(student => {
        if (!student.created_at) return false;
        const created = new Date(student.created_at), now = new Date();
        return created.getMonth() === now.getMonth() && created.getFullYear() === now.getFullYear();
      }).length
    };
    Object.entries(counts).forEach(([key, count]) => { const node = document.querySelector(`[data-filter-count="${key}"]`); if (node) node.textContent = String(count); });
  }

  function renderList() {
    const list = document.querySelector('[data-record-list]');
    if (!list || !snapshot) return;
    const rows = filteredStudents();
    const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
    currentPage = Math.min(Math.max(1, currentPage), pageCount);
    const pageRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    list.replaceChildren(...(viewMode === 'table' ? [renderTable(pageRows)] : pageRows.map(rowFor)));
    const count = byId('student-registry-count'); if (count) count.textContent = `${rows.length} в базе`;
    const summary = byId('students-pagination-summary');
    if (summary) {
      const start = rows.length ? (currentPage - 1) * pageSize + 1 : 0;
      const end = Math.min(currentPage * pageSize, rows.length);
      summary.innerHTML = `Показано <span class="font-bold text-carbon-ink">${start}–${end} из ${rows.length}</span> студентов`;
    }
    const controls = byId('students-pagination-controls');
    const numberList = controls?.querySelector('[data-page-numbers]');
    if (controls && numberList) {
      numberList.replaceChildren();
      for (let page = 1; page <= pageCount; page += 1) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = String(page);
        button.setAttribute('aria-current', page === currentPage ? 'page' : 'false');
        button.className = page === currentPage
          ? 'w-8 h-8 rounded-full bg-carbon-ink text-white font-bold flex items-center justify-center text-xs'
          : 'w-8 h-8 rounded-full bg-neutral-100 text-carbon-ink font-semibold hover:bg-neutral-200 flex items-center justify-center text-xs transition-colors';
        button.addEventListener('click', () => { currentPage = page; renderList(); });
        numberList.append(button);
      }
      const previous = controls.querySelector('[data-page-action="previous"]');
      const next = controls.querySelector('[data-page-action="next"]');
      if (previous) { previous.disabled = currentPage <= 1; previous.onclick = () => { currentPage -= 1; renderList(); }; }
      if (next) { next.disabled = currentPage >= pageCount; next.onclick = () => { currentPage += 1; renderList(); }; }
      controls.hidden = rows.length <= pageSize;
    }
  }

  const lessonUnit = n => ({one: 'занятие', few: 'занятия'}[new Intl.PluralRules('ru').select(n)] || 'занятий');
  function fillModal(student) {
    selectedStudentId = student.id;
    const name = student.full_name || 'Ученик';
    ['student-card-breadcrumb-name', 'student-card-title', 'student-card-profile-name'].forEach(id => { if (byId(id)) byId(id).textContent = name; });
    const badgeRow = document.querySelector('#studentCardModal .w-12.h-12')?.parentElement;
    if (badgeRow) {
      byId('student-card-format').textContent = student.format || 'Формат не указан';
      byId('student-card-level').textContent = student.level || 'Уровень не указан';


      const since = byId('student-card-since');
      if (since) since.textContent = student.created_at ? `В базе с ${new Date(student.created_at).toLocaleDateString('ru-RU')}` : 'Дата добавления не указана';
    }
    const initialsNode = document.querySelector('#studentCardModal .w-12.h-12');
    if (initialsNode) initialsNode.textContent = initials(name);
    const contactRows = [...document.querySelectorAll('#studentCardModal [class~="space-y-2.5"] > div')];
    const contactValues = [student.contact_telegram ? '@' + String(student.contact_telegram).replace(/^@/, '') : 'Не указан', student.contact_phone || 'Не указан', student.contact_email || 'Не указан', student.timezone || 'Europe/Moscow'];
    contactRows.slice(0, 4).forEach((row, index) => { if (row.lastElementChild) row.lastElementChild.textContent = contactValues[index]; });
    const contact = byId('student-contact-tg');
    contact.removeAttribute('href');
    if (student.contact_telegram) contact.href = 'https://t.me/' + encodeURIComponent(String(student.contact_telegram).replace(/^@/, ''));
    const group = student.group?.name || (student.group_id ? 'Группа CREW' : 'Без группы');
    for (const id of ['student-card-teacher-name','student-card-teacher-detail']) byId(id).textContent = teacherLabel(student);
    byId('student-teacher-initials').textContent = student.teacher ? initials(student.teacher.full_name) : '—';
    byId('student-card-group').textContent = group;
    byId('student-card-group-detail').textContent = student.group_id ? 'Преподаватель назначен в разделе «Группы»' : '';
    byId('student-card-change-teacher').hidden = Boolean(student.group_id);
    const p = latestPayment(student), remaining = p ? Number(p.remaining_lessons ?? 0) : null;
    if (byId('student-package-status')) byId('student-package-status').textContent = remaining === null ? 'Нет абонемента' : remaining <= 0 ? 'Нужно продлить' : `Осталось ${remaining} уроков`;
    const activePackages = student.payments?.filter(item => item.status === 'active') || [];
    if (activePackages.length && byId('student-package-status')) byId('student-package-status').textContent =
      activePackages.map(item => (item.package_format === 'TALK_CLUB' ? 'Talk Club' : item.package_format || 'Абонемент') + ' · ' + item.remaining_lessons + '/' + item.lessons_included).join('  •  ');
    const cardStatus = document.querySelector('#student-card-status span:last-child');
    if (cardStatus) cardStatus.textContent = remaining === null ? 'Нет абонемента' : remaining <= 0 ? 'Требует продления' : 'Абонемент активен';
    if (byId('student-package-balance')) byId('student-package-balance').textContent = p ? String(remaining) : '—';
    const paymentTitle = document.querySelector('#studentCardModal [data-package-title]');
    if (paymentTitle) paymentTitle.textContent = p ? `${p.lessons_included} занятий · ${Number(p.amount || 0).toLocaleString('ru-RU')} ₽` : 'Абонементов пока нет';
    if (byId('student-package-title')) byId('student-package-title').textContent = p ? `${p.package_format || student.format || 'Формат не указан'} · ${p.lessons_included} ${lessonUnit(p.lessons_included)}` : 'Нет абонемента';
    if (byId('student-package-count')) byId('student-package-count').textContent = p ? `из ${p.lessons_included} ${lessonUnit(p.lessons_included)}` : '';
    if (byId('student-package-price')) byId('student-package-price').textContent = p ? `${Number(p.amount || 0).toLocaleString('ru-RU')} ₽` : '—';
    if (byId('student-attendance-value')) byId('student-attendance-value').textContent = 'Отметки посещаемости не хранятся';
    if (byId('student-contract-number')) byId('student-contract-number').textContent = p?.contract_number || 'не привязан';
    if (byId('student-contract-date')) byId('student-contract-date').textContent = p?.contract_date ? `от ${new Date(`${p.contract_date}T12:00:00`).toLocaleDateString('ru-RU')}` : 'Дата не указана';
    if (byId('student-contract-file-state')) byId('student-contract-file-state').textContent = p?.contract?.file_name || 'Файл договора не прикреплён';
    const contractAction = byId('student-contract-action');
    if (contractAction) {
      const hasContractFile = Boolean(p?.contract?.file_name);
      contractAction.textContent = hasContractFile ? 'Открыть договор' : 'Нет файла';
      contractAction.setAttribute('aria-disabled', String(!hasContractFile));
      contractAction.classList.toggle('opacity-50', !hasContractFile);
      contractAction.classList.toggle('pointer-events-none', !hasContractFile);
    }
    const track = byId('student-package-track');
    if (track) {
      track.replaceChildren();
      if (p) {
        const total = Math.max(1, Math.min(24, Number(p.lessons_included) || 1));
        for (let index = 0; index < total; index++) {
          const segment = document.createElement('span'); segment.className = 'h-1.5 flex-1 rounded-full ' + (index < Math.max(0, total - remaining) ? 'bg-carbon-ink' : 'bg-neon-lime'); track.append(segment);
        }
      }
    }
    const goalNode = byId('student-goal-note');
    if (goalNode) goalNode.textContent = student.progressNotes?.[0]?.note || student.internalNotes?.[0]?.note || 'Цель обучения или заметка ещё не добавлена.';
    const test = student.testReports?.[0] || student.legacyTestSummaries?.[0];
    if (byId('student-test-title')) byId('student-test-title').textContent = test ? `Результат теста · ${test.level || test.level_name || 'Уровень не определён'}` : 'Результат теста не привязан';
    if (byId('student-test-date')) byId('student-test-date').textContent = test?.created_at ? new Date(test.created_at).toLocaleDateString('ru-RU') : 'Нет привязанного результата';
    const testLink = byId('student-test-link');
    if (testLink) {
      if (test?.public_code) {
        const testing = new URLSearchParams(location.search).get('db') === 'test';
        testLink.classList.remove('opacity-60', 'pointer-events-none');
        testLink.href = testing ? 'admin-leveltest-redesign-preview.html?db=test&student=' + encodeURIComponent(student.id)
          : 'result.html?id=' + encodeURIComponent(test.public_code);
        testLink.removeAttribute('aria-disabled');
      }
      else { testLink.removeAttribute('href'); testLink.setAttribute('aria-disabled', 'true'); testLink.classList.add('opacity-60', 'pointer-events-none'); }
    }
    let skills = test?.skills || {};
    if (typeof skills === 'string') { try { skills = JSON.parse(skills); } catch { skills = {}; } }
    const skillTargets = [
      ['vocabulary', ['vocabulary', 'vocab']], ['grammar', ['grammar']], ['listening', ['listening']],
      ['reading', ['reading']], ['use', ['use', 'language', 'practice']]
    ];
    for (const [target, keys] of skillTargets) {
      const entry = Object.entries(skills || {}).find(([key]) => keys.some(token => key.toLowerCase().includes(token)))?.[1];
      let value = typeof entry === 'number' ? entry : Number(entry?.percent ?? entry?.percentage ?? (entry?.max ? Number(entry.score) / Number(entry.max) * 100 : NaN));
      if (Number.isFinite(value) && value > 0 && value <= 1) value *= 100;
      if (!Number.isFinite(value) || value < 0 || value > 100) value = null;
      const valueNode = byId(`student-test-${target}-value`), barNode = byId(`student-test-${target}-bar`);
      if (valueNode) valueNode.textContent = value === null ? '—' : `${Math.round(value)}%`;
      if (barNode) barNode.style.width = `${value === null ? 0 : value}%`;
    }
    const notes = document.querySelector('#studentCardModal [class~="space-y-1.5"] p');
    if (notes) notes.textContent = student.internalNotes?.[0]?.note || 'Внутренних заметок пока нет.';
    const footer = byId('student-card-footer-source');
    if (footer) footer.textContent = `ID: ${student.id} · Синхронизировано с CRM`;
    const tabs = document.querySelectorAll('#studentCardModal [role="tab"], #studentCardModal [data-student-tab]');
    tabs.forEach(tab => {
      if (tab.textContent.includes('Документы')) tab.textContent = `Документы (${student.documents?.length || 0})`;
      if (tab.textContent.includes('История занятий')) tab.textContent = `История занятий (${student.lessons?.length || 0})`;
    });
    const metaCards = [...document.querySelectorAll('#studentCardModal .grid.grid-cols-1.sm\\:grid-cols-2 > div')];
    const deadline = p?.valid_until ? new Date(`${p.valid_until}T12:00:00`).toLocaleDateString('ru-RU') : 'Не задан';
    if (metaCards[0]) { const v=metaCards[0].querySelector('.text-xs.font-semibold'); if(v)v.textContent='Не указаны'; }
    if (metaCards[1]) { const v=metaCards[1].querySelector('.text-xs.font-semibold'); if(v)v.textContent=student.meeting_url?'Ссылка настроена':'Ссылка не задана'; const sub=metaCards[1].querySelector('.text-neutral-400'); if(sub)sub.textContent=student.backup_meeting_url?'Резервная ссылка настроена':'Резервная ссылка не задана'; }
    if (metaCards[2]) { const v=metaCards[2].querySelector('.text-xs.font-semibold'); if(v)v.textContent=deadline; const sub=metaCards[2].querySelector('.text-neutral-400'); if(sub)sub.textContent='Срок текущего абонемента'; }
    const tg = byId('student-tg-link');
    if (tg) {
      if (student.contact_telegram) { tg.href = 'https://t.me/' + encodeURIComponent(String(student.contact_telegram).replace(/^@/, '')); tg.removeAttribute('aria-disabled'); tg.classList.remove('opacity-60', 'pointer-events-none'); }
      else { tg.removeAttribute('href'); tg.setAttribute('aria-disabled', 'true'); tg.classList.add('opacity-60', 'pointer-events-none'); }
    }
    switchStudentTab('info', student);
    const modal = byId('studentCardModal'); modal?.classList.remove('hidden'); modal?.classList.add('flex');
  }

  function switchStudentTab(tab, student = snapshot?.students.find(item => item.id === selectedStudentId)) {
    if (!student) return;
    const panel = byId('student-live-tab-panel');
    const skillsPanel = byId('student-test-title')?.closest('.p-5.rounded-2xl');
    const metaPanel = skillsPanel?.nextElementSibling;
    const info = tab === 'info';
    if (skillsPanel) skillsPanel.classList.toggle('hidden', !info);
    if (metaPanel) metaPanel.classList.toggle('hidden', !info);
    if (panel) {
      panel.classList.toggle('hidden', info);
      if (tab === 'documents') {
        const docs = student.documents || [];
        panel.innerHTML = `<h3 class="font-unbounded text-[16px] font-bold mb-4">Документы (${docs.length})</h3>` + (docs.length
          ? `<div class="divide-y divide-neutral-100">${docs.map(doc => `<div class="py-3 flex items-center justify-between gap-3"><div><div class="text-[13px] font-semibold">${escapeHtml(doc.file_name || 'Файл')}</div><div class="text-[12px] text-neutral-500">${escapeHtml(doc.document_type || 'Документ')} · ${doc.created_at ? escapeHtml(new Date(doc.created_at).toLocaleDateString('ru-RU')) : 'дата не указана'}</div></div><span class="text-[12px] text-neutral-400">Скачивание не подключено</span></div>`).join('')}</div>`
          : '<p class="text-[13px] text-neutral-500">В CRM нет документов этого ученика.</p>');
      } else if (tab === 'lessons') {
        const lessons = [...(student.lessons || [])].sort((a, b) => new Date(b.lesson_date) - new Date(a.lesson_date));
        const label = status => ({ completed: 'Проведён', upcoming: 'Предстоит', cancelled: 'Отменён', rescheduled: 'Перенесён' }[status] || status || 'Статус не указан');
        panel.innerHTML = `<h3 class="font-unbounded text-[16px] font-bold mb-4">История занятий (${lessons.length})</h3>` + (lessons.length
          ? `<div class="divide-y divide-neutral-100">${lessons.map(lesson => `<div class="py-3 flex items-center justify-between gap-3"><div><div class="text-[13px] font-semibold">${escapeHtml(new Date(lesson.lesson_date).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'medium', timeStyle: 'short' }))} МСК</div><div class="text-[12px] text-neutral-500">${lesson.is_trial ? 'Пробный урок' : 'Занятие'} · ${Number(lesson.duration_minutes || 60)} мин${lesson.topic ? ` · ${escapeHtml(lesson.topic)}` : ''}</div></div><span class="text-[12px] text-neutral-500">${escapeHtml(label(lesson.status))}</span></div>`).join('')}</div>`
          : '<p class="text-[13px] text-neutral-500">В CRM пока нет занятий этого ученика.</p>');
      }
    }
    document.querySelectorAll('#studentCardModal [data-student-tab]').forEach(button => {
      const selected = button.dataset.studentTab === tab;
      button.classList.toggle('bg-white', selected); button.classList.toggle('shadow-xs', selected);
      button.classList.toggle('text-carbon-ink', selected); button.classList.toggle('font-semibold', selected);
      button.classList.toggle('text-neutral-500', !selected); button.classList.toggle('font-medium', !selected);
    });
  }

  function closeStudentCardModal() {
    const modal = byId('studentCardModal'); modal?.classList.add('hidden'); modal?.classList.remove('flex');
  }

  function openEditDialog(student) {
    document.getElementById('student-live-edit-dialog')?.remove();
    const dialog = document.createElement('dialog'); dialog.id = 'student-live-edit-dialog'; dialog.className = 'w-[min(560px,94vw)] rounded-3xl p-6 border border-neutral-200 shadow-2xl';
    const teacherOptions = snapshot.teachers.map(teacher => `<option value="${escapeHtml(teacher.id)}" ${teacher.id === student.teacher_id ? 'selected' : ''}>${escapeHtml(teacher.full_name)}</option>`).join('');
    dialog.innerHTML = `<form class="space-y-4"><h2 class="font-unbounded text-[20px]">Редактировать ученика</h2><label class="block text-[13px]">ФИО<input name="full_name" required class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(student.full_name)}"></label><div class="grid sm:grid-cols-2 gap-3"><label class="block text-[13px]">Telegram<input name="contact_telegram" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(student.contact_telegram || '')}"></label><label class="block text-[13px]">Телефон<input name="contact_phone" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(student.contact_phone || '')}"></label><label class="block text-[13px]">Уровень<input name="level" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(student.level || '')}"></label><label class="block text-[13px]">Часовой пояс<input name="timezone" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(student.timezone || 'Europe/Moscow')}"></label><label class="block text-[13px]">Формат<select name="format" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3"><option value="SOLO">SOLO</option><option value="CREW">CREW</option></select></label><label class="block text-[13px]">Преподаватель<select name="teacher_id" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3"><option value="">Не назначен</option>${teacherOptions}</select></label></div><div role="status" class="text-[13px] text-neutral-500"></div><div class="flex justify-end gap-2"><button type="button" data-york-action="secondary">Отмена</button><button type="submit" data-york-action="ink">Сохранить</button></div></form>`;
    dialog.querySelector('[name="format"]').value = student.format === 'CREW' ? 'CREW' : 'SOLO';
    const form = dialog.querySelector('form');
    if (student.group_id) {
      form.elements.format.disabled = true;
      form.elements.teacher_id.disabled = true;
      const hint = document.createElement('p');
      hint.className = 'text-[13px] text-neutral-500';
      hint.textContent = 'Формат и преподаватель закреплены за группой. Изменить их можно в разделе «Группы».';
      form.elements.teacher_id.closest('label').after(hint);
    }
    const original = new FormData(form);
    dialog.querySelector('button[type="button"]').addEventListener('click', () => dialog.close());
    dialog.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault(); const button = dialog.querySelector('[type="submit"]'); button.disabled = true;
      const values = Object.fromEntries(new FormData(event.currentTarget));
      for (const key of Object.keys(values)) if (values[key] === original.get(key)) delete values[key];
      if (!Object.keys(values).length) { button.disabled = false; dialog.close(); return; }
      try { await repository.updateStudent(student.id, values); await refresh(); dialog.close(); fillModal(snapshot.students.find(item => item.id === student.id)); setStatus('Профиль ученика сохранён в CRM.'); }
      catch (error) { dialog.querySelector('[role="status"]').textContent = error.message || 'Не удалось сохранить профиль.'; }
      finally { button.disabled = false; }
    });
    document.body.append(dialog); dialog.showModal();
  }

  async function refresh() {
    snapshot = await repository.loadSnapshot();
    renderKpis();
    renderTeacherOptions();
    renderList();
  }

  async function start() {
    const main = document.querySelector('main'); if (!main) return;
    statusNode = document.createElement('div');
    statusNode.className = 'mb-4 rounded-2xl border border-neutral-200 bg-white/80 px-4 py-3 text-[13px] text-neutral-600';
    statusNode.setAttribute('role', 'status'); main.prepend(statusNode);
    root.showStudentPreviewNotice = action => setStatus(`${action || 'Действие'} пока не подключено: для этой операции нужен проверенный защищённый сценарий CRM.`, true);
    const contractDialog = byId('student-contract-viewer');
    byId('student-contract-close')?.addEventListener('click', () => contractDialog?.close());
    contractDialog?.addEventListener('close', () => root.YORK_PDF_PREVIEW?.close('student-contract-frame'));
    byId('student-contract-action')?.addEventListener('click', async event => {
      event.preventDefault();
      const student = snapshot?.students.find(item => item.id === selectedStudentId);
      const payment = student && latestPayment(student);
      if (!payment?.contract?.file_name) return;
      try {
        const url = await repository.getPaymentContractUrl(payment.id);
        byId('student-contract-title').textContent = `Договор № ${payment.contract_number || 'без номера'}`;
        byId('student-contract-info').textContent = payment.contract.file_name;
        contractDialog.showModal();
        root.YORK_PDF_PREVIEW.open('student-contract-frame', url, payment.contract.content_type);
      } catch (error) { setStatus(error.message || 'Не удалось открыть договор.', true); }
    });
    byId('student-contract-download')?.addEventListener('click', async () => {
      const student = snapshot?.students.find(item => item.id === selectedStudentId);
      const payment = student && latestPayment(student);
      if (!payment?.contract?.file_name) return;
      try {
        const url = await repository.getPaymentContractUrl(payment.id, 300, true);
        const link = document.createElement('a'); link.href = url; link.rel = 'noopener';
        document.body.append(link); link.click(); link.remove();
      } catch (error) { setStatus(error.message || 'Не удалось скачать договор.', true); }
    });
    const list = document.querySelector('[data-record-list]');
    if (list) list.replaceChildren();
    try {
      ({ client } = await root.YORK_ADMIN_SESSION.requireAdmin());
      repository = root.createYorkStudentRepository(client);
      await refresh();
      const dataStatus = byId('students-data-status');
      if (dataStatus) dataStatus.textContent = new URLSearchParams(location.search).get('db') === 'test'
        ? 'Тестовая CRM · данные синхронизированы'
        : 'Данные синхронизированы с CRM';
      setStatus('Данные синхронизированы с CRM.');
    } catch (error) {
      setStatus(error.message || 'Не удалось загрузить данные учеников.', true);
      const count = byId('student-registry-count'); if (count) count.textContent = 'CRM недоступна';
    }
    const resetPageAndRender = () => { currentPage = 1; renderList(); };
    const search = document.querySelector('main input[type="search"]'); search?.addEventListener('input', resetPageAndRender);
    byId('students-filter-teacher')?.addEventListener('change', resetPageAndRender);
    byId('students-filter-level')?.addEventListener('change', resetPageAndRender);
    byId('students-sort')?.addEventListener('change', resetPageAndRender);
    byId('students-export-button')?.addEventListener('click', exportCsv);
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); search?.focus();
      }
    });
    document.querySelectorAll('[data-student-filter]').forEach(button => button.addEventListener('click', () => {
      activeFilter = button.dataset.studentFilter || 'all';
      document.querySelectorAll('[data-student-filter]').forEach(item => {
        const selected = item.dataset.studentFilter === activeFilter;
        item.classList.toggle('bg-carbon-ink', selected); item.classList.toggle('text-white', selected);
        item.classList.toggle('bg-neutral-100/80', !selected);
      });
      currentPage = 1; renderList();
    }));
    const setView = mode => {
      viewMode = mode;
      for (const [id, selected] of [['students-view-cards', mode === 'cards'], ['students-view-table', mode === 'table']]) {
        const button = byId(id); if (!button) continue;
        button.classList.toggle('bg-white', selected); button.classList.toggle('shadow-xs', selected);
        button.classList.toggle('font-bold', selected); button.classList.toggle('text-neutral-500', !selected);
        button.classList.toggle('font-semibold', !selected);
      }
      renderList();
    };
    byId('students-view-cards')?.addEventListener('click', () => setView('cards'));
    byId('students-view-table')?.addEventListener('click', () => setView('table'));
    byId('add-student-form')?.addEventListener('submit', createStudent);
    const quickAdd = document.querySelector('main form[data-preview-action="Добавление ученика"]');
    if (quickAdd) {
      quickAdd.removeAttribute('data-preview-action');
      quickAdd.innerHTML = '<p class="text-[13px] text-neutral-600">Создайте профиль через защищённую CRM-форму. Там сохраняются контакт, уровень и назначенный преподаватель.</p><button type="button" data-open-student-create data-york-action="ink" class="mt-4 rounded-full bg-carbon-ink px-5 py-2.5 text-[13px] font-semibold text-white">Открыть форму добавления</button>';
      quickAdd.querySelector('[data-open-student-create]')?.addEventListener('click', () => {
        const modal = byId('add-student-modal'); modal?.classList.remove('hidden'); modal?.classList.add('flex');
      });
    }
    const quickLesson = document.querySelector('main form[data-preview-action="Создание урока"]');
    if (quickLesson) {
      quickLesson.removeAttribute('data-preview-action');
      quickLesson.innerHTML = '<p class="text-[13px] text-neutral-600">Урок назначается в расписании, где проверяются доступность преподавателя и пересечения по времени.</p><a data-york-action="secondary" class="mt-4 inline-flex rounded-full border border-neutral-200 bg-white px-5 py-2.5 text-[13px]" href="admin-schedule-redesign-preview.html">Перейти к расписанию →</a>';
    }
    document.querySelectorAll('form[data-preview-action]:not(#add-student-form)').forEach(form => form.addEventListener('submit', event => {
      event.preventDefault();
      const action = form.dataset.previewAction || 'Действие';
      setStatus(action === 'Создание урока'
        ? 'Назначьте урок на странице «Расписание»: там проверяются свободный слот и конфликт времени.'
        : 'Создание профиля отключено до появления защищённого сценария регистрации пользователя; черновая форма не записывает данные.', true);
    }));
    const docButton = [...document.querySelectorAll('#studentCardModal button')].find(button => button.textContent.includes('Документ'));
    if (docButton) { docButton.onclick = null; docButton.addEventListener('click', () => setStatus('Загрузка и привязка договора к абонементу ещё не подключены к CRM.', true)); }
    const contractLink = byId('student-contract-action');
    if (contractLink) { contractLink.removeAttribute('href'); contractLink.setAttribute('aria-disabled', 'true'); contractLink.classList.add('opacity-60', 'pointer-events-none'); contractLink.textContent = 'Загрузка договора не подключена'; }
    root.openStudentCardModal = id => {
      if (!id) return setStatus('Сначала выберите ученика из реестра.', true);
      const student = snapshot?.students.find(item => item.id === id);
      if (!student) return setStatus('Ученик не найден в данных CRM.', true);
      fillModal(student);
    };
    root.closeStudentCardModal = closeStudentCardModal;
    const requestedStudent = new URLSearchParams(location.search).get('student');
    if (requestedStudent && snapshot) root.openStudentCardModal(requestedStudent);
    const editButton = [...document.querySelectorAll('#studentCardModal button')].find(button => button.textContent.includes('Редактировать'));
    if (editButton) { editButton.onclick = null; editButton.addEventListener('click', () => { const student = snapshot?.students.find(item => item.id === selectedStudentId); if (student) openEditDialog(student); }); }
    const noteButton = [...document.querySelectorAll('#studentCardModal button')].find(button => button.textContent.includes('Сохранить изменения'));
    if (noteButton) { noteButton.onclick = null; noteButton.textContent = 'Добавить заметку'; }
    noteButton?.addEventListener('click', async () => {
      if (!selectedStudentId) return;
      const note = root.prompt('Внутренняя заметка ученика'); if (!note?.trim()) return;
      try { await repository.addInternalNote(selectedStudentId, note); await refresh(); fillModal(snapshot.students.find(item => item.id === selectedStudentId)); setStatus('Заметка сохранена в CRM.'); }
      catch (error) { setStatus(error.message || 'Не удалось сохранить заметку.', true); }
    });
    document.querySelectorAll('#studentCardModal [data-student-tab]').forEach(button => button.addEventListener('click', () => switchStudentTab(button.dataset.studentTab)));
    byId('student-card-change-teacher')?.addEventListener('click', () => {
      const student = snapshot?.students.find(item => item.id === selectedStudentId);
      if (student) openEditDialog(student);
    });
  }

  start();
})(window);
