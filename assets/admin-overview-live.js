(function (root) {
  'use strict';

  const environment = new URLSearchParams(location.search).get('db') === 'test' ? 'test' : 'production';
  const crm = environment === 'test' ? 'Тестовая CRM' : 'Рабочая CRM';
  const main = document.querySelector('main');
  if (!main) return;
  const money = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const count = new Intl.NumberFormat('ru-RU');
  const dayFormatter = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long' });
  const dateTimeFormatter = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const moneyText = value => value == null ? '—' : `${money.format(value)} ₽`;
  const dateKey = value => root.YORK_REPORTS_DATA.schoolDateKey(value);
  const $ = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  };
  const panel = (title, subtitle) => {
    const box = $('section', 'rounded-3xl border border-white bg-white/80 p-5 shadow-[0_8px_28px_rgba(28,28,28,.045)]');
    const heading = $('h2', 'font-display text-[16px] font-bold text-neutral-900', title);
    box.append(heading);
    if (subtitle) box.append($('p', 'mt-1 text-[13px] text-neutral-500', subtitle));
    return box;
  };
  const link = (href, text, dark = false) => {
    const item = $('a', `inline-flex items-center justify-center rounded-full px-4 py-2 text-[13px] font-medium ${dark ? 'bg-neutral-900 text-white' : 'border border-neutral-200 bg-white text-neutral-700'}`, text);
    item.href = href + '?db=' + environment;
    return item;
  };
  const setLoading = message => {
    main.replaceChildren();
    const box = panel('Обзор школы', message);
    box.setAttribute('role', 'status');
    main.append(box);
  };

  function render(data, admin) {
    const now = Date.now();
    const today = dateKey(now);
    const dateLabel = dayFormatter.format(now);
    const [year, month] = today.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const snapshot = data.calculatePeriod({ startDate: today.slice(0, 8) + '01', endDate: today.slice(0, 8) + lastDay, now });
    const profiles = data.profiles;
    const active = profiles.filter(person => person.role === 'student' && person.student_status === 'active');
    const solo = active.filter(person => person.format === 'SOLO').length;
    const crew = active.filter(person => person.format === 'CREW').length;
    const other = active.length - solo - crew;
    const profileById = new Map(profiles.map(person => [person.id, person]));
    const groupById = new Map(data.groups.map(group => [group.id, group]));
    const activePayments = data.payments.filter(payment => payment.status === 'active');
    const completed = new Map();
    for (const lesson of data.lessons) {
      if (lesson.payment_id && lesson.status === 'completed' && !lesson.is_trial)
        completed.set(lesson.payment_id, (completed.get(lesson.payment_id) || 0) + 1);
    }
    const remainingLessons = payment => Math.max(0, Number(payment.lessons_included || 0)
      - Math.max(completed.get(payment.id) || 0, Number(payment.lessons_used || 0)));
    const renewalCount = activePayments.filter(payment => remainingLessons(payment) <= 1).length;
    const sessions = root.yorkPaySessions(data.lessons
      .filter(lesson => ['upcoming', 'scheduled', 'confirmed', 'completed'].includes(lesson.status))
      .sort((a, b) => Date.parse(a.lesson_date) - Date.parse(b.lesson_date)
        || Number(b.status === 'completed') - Number(a.status === 'completed')));
    const todaysLessons = sessions.filter(lesson => dateKey(lesson.lesson_date) === today);
    const upcoming = sessions.find(lesson => Date.parse(lesson.lesson_date) >= now && lesson.status !== 'completed');
    const trialInbox = data.trialRequests.filter(item => item.status === 'new' && !item.archived).length;
    const talkInbox = data.talkClubLeads.filter(item => (item.workflow_status || 'new') === 'new' && !item.archived).length;
    const newLeads = trialInbox + talkInbox;
    const title = panel(admin?.full_name ? 'Привет, ' + admin.full_name.trim().split(/\s+/)[0] : 'Обзор школы', dateLabel + ' · МСК');
    const header = $('div', 'flex flex-wrap items-center justify-between gap-3');
    header.append(title);
    const source = $('span', 'rounded-full bg-emerald-50 px-3 py-1 text-[12px] font-medium text-emerald-800', crm);
    header.append(source);

    const alerts = $('div', 'grid gap-3 md:grid-cols-3');
    const positiveColor = 'text-emerald-700';
    const alertCards = [
      { title: 'Новые заявки', total: newLeads, href: talkInbox && !trialInbox ? 'admin-talk-club-redesign-preview.html' : 'admin-applications-redesign-preview.html', label: 'Разобрать' },
      { title: 'К продлению', total: renewalCount, detail: 'Остаток не более одного урока', href: 'admin-finances-redesign-preview.html', label: 'Открыть оплаты' },
      { title: 'Уроки сегодня', total: todaysLessons.length, detail: upcoming ? `Ближайший · ${dateTimeFormatter.format(new Date(upcoming.lesson_date))}` : 'Ближайших уроков нет', href: 'admin-schedule-redesign-preview.html', label: 'Расписание' }
    ];
    for (const item of alertCards) {
      const card = $('article', 'flex min-w-0 items-center justify-between gap-3 rounded-2xl border border-neutral-200/70 bg-white/80 p-4');
      const textBox = $('div', 'min-w-0');
      const isInbox = item === alertCards[0];
      const heading = $('h2', 'text-[15px] font-semibold text-neutral-900', item.title + ' · ');
      heading.append($('span', isInbox ? positiveColor : '', count.format(item.total)));
      const detail = $('p', 'mt-1 text-[12px] text-neutral-500', item.detail);
      if (isInbox) detail.append($('span', positiveColor, count.format(trialInbox)), ' пробных · ',
        $('span', positiveColor, count.format(talkInbox)), ' Talk Club');
      textBox.append(heading, detail);
      card.append(textBox, link(item.href, item.label));
      if (isInbox && trialInbox && talkInbox)
        card.append(link('admin-talk-club-redesign-preview.html', 'Talk Club'));
      alerts.append(card);
    }

    const kpis = $('div', 'grid gap-3 sm:grid-cols-2 xl:grid-cols-4');
    const profitColor = snapshot.netIncome > 0 ? positiveColor
      : snapshot.netIncome < 0 ? 'text-red-700' : 'text-neutral-900';
    const metrics = [
      ['Выручка за месяц', moneyText(snapshot.revenue), 'Оплаченные абонементы в текущем месяце'],
      ['Чистая прибыль', moneyText(snapshot.netIncome), snapshot.payoutRatesComplete ? `Выплаты ${moneyText(snapshot.teacherPayout)} · расходы ${moneyText(snapshot.expenses)}` : 'Не хватает ставок для точного расчёта', profitColor],
      ['Занятия', count.format(snapshot.completedLessons), 'Без пробных и отмен'],
      ['Активные ученики', count.format(snapshot.activeStudents), `${solo} SOLO · ${crew} CREW` + (other ? ' · другие ' + other : '')]
    ];
    for (const [labelText, value, detail, valueColor = 'text-neutral-900'] of metrics) {
      const card = $('article', 'rounded-2xl border border-neutral-200/70 bg-white/80 p-4');
      card.append($('p', 'text-[12px] font-semibold uppercase tracking-wide text-neutral-400', labelText));
      card.append($('p', `mt-2 font-display text-[24px] font-bold ${valueColor}`, value));
      card.append($('p', 'mt-1 text-[12px] text-neutral-500', detail));
      kpis.append(card);
    }

    const schedule = panel('Расписание на сегодня', 'Московское время · без отменённых уроков');
    const scheduleTable = $('div', 'mt-4 divide-y divide-neutral-100');
    if (!todaysLessons.length) {
      scheduleTable.append($('p', 'rounded-xl bg-neutral-50 p-4 text-[13px] text-neutral-500', 'На сегодня записей нет.'));
    } else {
      for (const lesson of todaysLessons) {
        const row = $('div', 'grid gap-2 py-3 sm:grid-cols-[90px_1.3fr_1fr_auto] sm:items-center');
        const student = profileById.get(lesson.student_id);
        const teacher = profileById.get(lesson.teacher_id);
        const group = groupById.get(lesson.group_id);
        const subject = group?.name || student?.full_name || (lesson.is_trial ? 'Пробный урок' : 'Урок');
        const statusLabel = ({ upcoming: 'В графике', completed: 'Проведён', scheduled: 'В графике', confirmed: 'Подтверждён', rescheduled: 'Перенесён', cancelled: 'Отменён', canceled: 'Отменён' })[String(lesson.status).toLowerCase()] || String(lesson.status || 'Статус не указан');
        row.append($('span', 'text-[13px] font-medium text-neutral-800', dateTimeFormatter.format(new Date(lesson.lesson_date)).split(', ').at(-1)));
        row.append($('span', 'text-[13px] font-medium text-neutral-900', subject));
        row.append($('span', 'text-[13px] text-neutral-500', teacher?.full_name || 'Преподаватель не указан'));
        row.append($('span', 'rounded-full bg-neutral-100 px-3 py-1 text-[12px] text-neutral-600', statusLabel));
        scheduleTable.append(row);
      }
    }
    schedule.append(scheduleTable);
    const scheduleActions = $('div', 'mt-4 flex flex-wrap gap-2');
    scheduleActions.append(link('admin-schedule-redesign-preview.html', 'Открыть расписание', true));
    schedule.append(scheduleActions);

    const moneyPanel = panel('Финансовая сводка', 'Текущий месяц');
    const financeGrid = $('div', 'mt-4 grid gap-3 sm:grid-cols-3');
    for (const [titleText, value] of [['Оплаты', moneyText(snapshot.revenue)], ['Выплаты учителям', moneyText(snapshot.teacherPayout)], ['Расходы', moneyText(snapshot.expenses)]]) {
      const item = $('div', 'rounded-xl bg-neutral-50 p-4');
      item.append($('p', 'text-[12px] text-neutral-500', titleText), $('p', 'mt-1 font-display text-[20px] font-bold text-neutral-900', value));
      financeGrid.append(item);
    }
    moneyPanel.append(financeGrid);
    const financeActions = $('div', 'mt-3 flex flex-wrap gap-2');
    financeActions.append(link('admin-finances-redesign-preview.html', 'Открыть финансы'), link('admin-reports-redesign-preview.html', 'Отчёты и аналитика'));
    moneyPanel.append(financeActions);

    const trial = snapshot.trialConversion;
    const conversion = trial.percent == null ? (trial.completedTrials ? 'Не все итоги подтверждены' : 'Нет пробных') : trial.percent + '%';
    const details = panel('Занятия и конверсия пробных', 'Текущий месяц');
    const detailsGrid = $('dl', 'mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3');
    for (const [label, value] of [
      ['Проведено пробных', trial.completedTrials], ['Подтверждённые покупки после пробного', trial.paidConversions],
      ['Конверсия пробных', conversion], ['Оплачиваемые отмены', snapshot.paidCancellations],
      ['Преподаватели на сегодня', snapshot.teachers]
    ]) {
      const item = $('div');
      item.append($('dt', 'text-[13px] text-neutral-500', label), $('dd', 'mt-1 font-display text-[16px]', value));
      detailsGrid.append(item);
    }
    details.append(detailsGrid);
    main.replaceChildren(header, alerts, kpis, schedule, moneyPanel, details);
  }

  async function start() {
    setLoading(crm + ' · подключение…');
    try {
      if (!root.YORK_ADMIN_SESSION?.requireAdmin) throw new Error('Модуль входа администратора не загружен.');
      if (!root.YORK_REPORTS_DATA?.calculatePeriod) throw new Error('Не загружен модуль расчёта отчётов.');
      const session = await root.YORK_ADMIN_SESSION.requireAdmin();
      if (session.environment !== environment) throw new Error('Среда не совпадает с выбранной базой.');
      const data = await root.YORK_REPORTS_DATA.createRepository(session.client).loadSnapshot({ overview: true });
      render(data, session.profile);
    } catch (error) {
      setLoading(`Не удалось загрузить обзор: ${error?.message || 'ошибка базы данных'}`);
      const retry = $('button', 'mt-4 rounded-full bg-neutral-900 px-4 py-2 text-[13px] font-medium text-white', 'Повторить загрузку');
      retry.addEventListener('click', start);
      main.firstElementChild?.append(retry);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})(window);
