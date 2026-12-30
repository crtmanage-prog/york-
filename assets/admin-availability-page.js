/* Read-only teacher availability view; admin writes remain out of this screen. */
(function (root) {
  'use strict';

  const TZ = 'Europe/Moscow';
  const plural = new Intl.PluralRules('ru');
  function quantity(n, one, few, many) {
    return n + ' ' + ({one, few}[plural.select(n)] || many);
  }
  const HOURS = Array.from({ length: 18 }, (_, index) => index + 6);
  const byId = id => document.getElementById(id);
  const partsInSchoolTime = date => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(date)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const keyInSchoolTime = date => {
    const p = partsInSchoolTime(date);
    return `${p.year}-${p.month}-${p.day}`;
  };
  const addDays = (key, amount) => {
    const date = new Date(`${key}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  const shortDay = key => new Intl.DateTimeFormat('ru-RU', {
    timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short'
  }).format(new Date(`${key}T12:00:00Z`));
  const clock = date => new Intl.DateTimeFormat('ru-RU', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(date));
  const teacherInitials = name => String(name || '—').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const safeText = (target, tag, value, className) => {
    const node = document.createElement(tag);
    node.textContent = value == null ? '' : String(value);
    if (className) node.className = className;
    target.append(node);
    return node;
  };

  function mountYorkAvailabilityPage({ client = null, environment } = {}) {
    const main = document.querySelector('main[data-purpose="teachers-content-scroll"]');
    if (!main) return null;
    const repository = client && root.createYorkAvailabilityRepository
      ? root.createYorkAvailabilityRepository(client) : null;
    const today = keyInSchoolTime(new Date());
    const through = addDays(today, 13);
    const state = { repository, snapshot: { teachers: [], availability: [], lessons: [] }, filter: 'all', loading: false };

    main.querySelectorAll('[data-record-list]').forEach(node => node.remove());
    byId('slotActionModal')?.remove();
    const filterBar = document.createElement('div');
    filterBar.id = 'availability-teacher-filters';
    filterBar.className = 'flex flex-wrap items-center gap-2 mb-5';
    filterBar.setAttribute('aria-label', 'Фильтр преподавателей');
    const records = document.createElement('div');
    records.id = 'availability-teacher-list';
    records.className = 'space-y-4';
    const legend = byId('availability-legend');
    if (legend) {
      legend.replaceChildren();
      legend.className = 'glass-card bg-white/80 rounded-2xl p-4 border border-white/90 shadow-sm mb-4 flex flex-wrap items-center gap-5';
    }
    const cards = main.querySelector('.grid.grid-cols-1.sm\\:grid-cols-2.xl\\:grid-cols-4');
    if (cards) cards.after(filterBar);
    if (legend) legend.after(records);
    else main.append(records);

    const statusBadge = [...main.querySelectorAll('div.inline-flex')]
      .find(node => node.textContent.includes('4 активных графика'));
    const setBadge = (label, live = false) => {
      if (!statusBadge) return;
      statusBadge.className = `inline-flex items-center gap-2 px-3 py-1 rounded-full border text-[13px] font-medium ${live ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-neutral-100 border-neutral-200 text-neutral-600'}`;
      statusBadge.replaceChildren();
      const dot = document.createElement('span');
      dot.className = `w-2 h-2 rounded-full ${live ? 'bg-emerald-500' : 'bg-neutral-400'}`;
      safeText(statusBadge, 'span', label, 'whitespace-nowrap');
      statusBadge.prepend(dot);
    };

    function setMetric(labelText, value, detail) {
      const label = [...main.querySelectorAll('span')].find(node => node.textContent.trim() === labelText);
      const card = label?.closest('.glass-card');
      if (!card) return;
      const valueNode = [...card.querySelectorAll('div')].find(node => /text-\[24px\]/.test(node.className));
      if (valueNode) valueNode.textContent = value;
      const detailNode = valueNode?.nextElementSibling;
      if (detailNode) detailNode.textContent = detail;
    }

    function renderLegend() {
      if (!legend) return;
      legend.replaceChildren();
      const items = [
        ['bg-[#d2e739]', 'Свободно по графику'],
        ['bg-[#1c1c1c]', 'Урок'],
        ['bg-[#9254de]', 'Пробный урок'],
        ['bg-neutral-200', 'Не отмечено']
      ];
      items.forEach(([color, label]) => {
        const item = document.createElement('div');
        item.className = 'flex items-center gap-2 text-[13px] text-neutral-700';
        const marker = document.createElement('span');
        marker.className = `w-3.5 h-3.5 rounded-md ${color}`;
        item.append(marker);
        safeText(item, 'span', label);
        legend.append(item);
      });
      safeText(legend, 'span', state.repository
        ? 'Просмотр на ближайшие 14 дней · МСК'
        : 'Данные появятся после подключения авторизованной админки.', 'ml-auto text-[13px] text-neutral-500');
    }

    function lessonForHour(teacherId, day, hour) {
      const start = Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00+03:00`);
      const end = start + 60 * 60 * 1000;
      return state.snapshot.lessons.find(lesson => {
        if (lesson.teacher_id !== teacherId || ['cancelled', 'rescheduled'].includes(lesson.status)) return false;
        const lessonStart = new Date(lesson.lesson_date).getTime();
        const lessonEnd = lessonStart + Number(lesson.duration_minutes || 60) * 60000;
        return lessonStart < end && start < lessonEnd;
      }) || null;
    }

    function renderFilters() {
      filterBar.replaceChildren();
      const options = [{ id: 'all', label: 'Все преподаватели' }, ...state.snapshot.teachers.map(teacher => ({
        id: teacher.id, label: teacher.full_name || 'Преподаватель'
      }))];
      options.forEach(option => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-pressed', String(state.filter === option.id));
        button.className = `rounded-full px-3.5 py-1.5 text-[13px] ${state.filter === option.id ? 'bg-[#1c1c1c] text-white' : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'}`;
        button.textContent = option.label;
        button.addEventListener('click', () => { state.filter = option.id; render(); });
        filterBar.append(button);
      });
    }

    function renderTeacher(teacher) {
      const card = document.createElement('section');
      card.className = 'glass-card bg-white/80 rounded-3xl p-6 border border-white/90 shadow-sm';
      const header = document.createElement('div');
      header.className = 'flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-100';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'flex items-center gap-3';
      const avatar = safeText(titleWrap, 'span', teacherInitials(teacher.full_name), 'w-11 h-11 rounded-2xl bg-neutral-100 text-neutral-800 font-display text-[13px] font-bold flex items-center justify-center shrink-0');
      avatar.setAttribute('aria-hidden', 'true');
      const identity = document.createElement('div');
      safeText(identity, 'h2', teacher.full_name || 'Преподаватель', 'font-display text-[16px] font-bold text-neutral-900');
      titleWrap.append(identity);
      header.append(titleWrap);
      card.append(header);

      const teacherAvailability = state.snapshot.availability.filter(slot => slot.teacher_id === teacher.id);
      const activeLessons = state.snapshot.lessons.filter(lesson => lesson.teacher_id === teacher.id
        && !['cancelled', 'rescheduled'].includes(lesson.status));
      const rows = document.createElement('div');
      rows.className = 'pt-4 space-y-2 overflow-x-auto';
      const dayKeys = Array.from({ length: 14 }, (_, index) => addDays(today, index));
      let freeCount = 0;
      dayKeys.forEach(day => {
        const daySlots = teacherAvailability.filter(slot => slot.slot_date === day);
        const dayLessons = activeLessons.filter(lesson => keyInSchoolTime(lesson.lesson_date) === day);
        if (!daySlots.length && !dayLessons.length) return;
        const row = document.createElement('div');
        row.className = 'flex items-center gap-4 min-w-[760px] py-2 border-b border-neutral-100/80';
        const dateCell = document.createElement('div');
        dateCell.className = 'w-28 shrink-0';
        safeText(dateCell, 'div', shortDay(day), 'text-[13px] font-semibold text-neutral-800');
        const dayFree = daySlots.filter(slot => !lessonForHour(teacher.id, day, Number(slot.hour))).length;
        freeCount += dayFree;
        safeText(dateCell, 'div', `${dayFree} своб.`, 'text-[12px] text-neutral-500');
        row.append(dateCell);
        const cells = document.createElement('div');
        cells.className = 'flex items-center gap-2 flex-1 text-[13px]';
        HOURS.forEach(hour => {
          const slot = daySlots.find(item => Number(item.hour) === hour);
          const lesson = lessonForHour(teacher.id, day, hour);
          const cell = document.createElement('span');
          cell.className = 'w-7 h-7 rounded-lg flex items-center justify-center shrink-0';
          cell.textContent = String(hour);
          if (lesson) {
            cell.classList.add(lesson.is_trial ? 'bg-[#9254de]' : 'bg-[#1c1c1c]', 'text-white');
            const name = lesson.group_id ? '' : lesson.student?.full_name || lesson.guest_name;
            const kind = lesson.is_trial ? 'Пробный урок' : lesson.group_id ? 'Групповой урок' : 'Урок';
            cell.title = `${clock(lesson.lesson_date)} — ${kind}${name ? ': ' + name : ''}`;
          } else if (slot) {
            cell.classList.add('bg-[#d2e739]', 'text-neutral-900');
            cell.title = `${hour}:00 — доступно`;
          } else {
            cell.classList.add('text-neutral-400');
            cell.title = `${hour}:00 — не отмечено`;
          }
          cells.append(cell);
        });
        row.append(cells);
        rows.append(row);
      });
      if (!rows.children.length) safeText(rows, 'p', 'Нет отмеченных окон и занятий на ближайшие две недели.', 'py-8 text-center text-[13px] text-neutral-500');
      safeText(header, 'span', quantity(freeCount, 'свободное окно', 'свободных окна', 'свободных окон'), 'text-[13px] text-neutral-500');
      card.append(rows);
      return card;
    }

    function render() {
      renderFilters();
      records.replaceChildren();
      if (!state.repository) {
        safeText(records, 'p', 'Превью без подключённых данных. В списке появятся реальные графики учителей.', 'rounded-2xl bg-white/75 p-6 text-[13px] text-neutral-500');
        setMetric('Всего часов доступно', '—', 'Нет подключённых данных');
        setMetric('Открыто окон', '—', 'Нет подключённых данных');
        setMetric('Занято уроками', '—', 'Нет подключённых данных');
        setMetric('Вводные созвоны', '—', 'Нет подключённых данных');
        setBadge('Демо-макет · данные не подключены');
        renderLegend();
        return;
      }

      const teachers = state.filter === 'all' ? state.snapshot.teachers
        : state.snapshot.teachers.filter(teacher => teacher.id === state.filter);
      const visibleTeacherIds = new Set(teachers.map(teacher => teacher.id));
      const availability = state.snapshot.availability.filter(slot => visibleTeacherIds.has(slot.teacher_id));
      const availableHours = availability.length;
      const freeWindows = availability.filter(slot => !lessonForHour(slot.teacher_id, slot.slot_date, Number(slot.hour))).length;
      const seen = new Set();
      const lessons = state.snapshot.lessons.filter(lesson => {
        if (!visibleTeacherIds.has(lesson.teacher_id) || ['cancelled','rescheduled'].includes(lesson.status)) return false;
        if (!lesson.group_id || lesson.is_trial) return true;
        const key = [lesson.teacher_id,lesson.group_id,lesson.lesson_date].join('/');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const trials = lessons.filter(lesson => lesson.is_trial);
      setMetric('Всего часов доступно', `${availableHours} ч.`, 'По графикам учителей');
      setMetric('Открыто окон', quantity(freeWindows,'слот','слота','слотов'), 'Не занято уроками');
      setMetric('Занято уроками', quantity(lessons.length,'урок','урока','уроков'), `Регулярные — ${lessons.length - trials.length} · Вводные — ${trials.length}`);
      setMetric('Вводные созвоны', quantity(trials.length,'созвон','созвона','созвонов'), 'На ближайшие 14 дней');
      if (!teachers.length) safeText(records, 'p', 'Нет преподавателей для отображения.', 'rounded-2xl bg-white/75 p-6 text-[13px] text-neutral-500');
      else teachers.forEach(teacher => records.append(renderTeacher(teacher)));
      setBadge((environment === 'test' ? 'Тестовая CRM' : 'Рабочая CRM') + ' · 14 дней · МСК', true);
      renderLegend();
    }

    root.toggleFilterDrawer = () => filterBar.scrollIntoView({ behavior: 'smooth', block: 'center' });

    let revision = 0;
    async function reload() {
      const current = ++revision;
      if (!state.repository) { render(); return; }
      state.loading = true;
      setBadge('Загружаем графики…');
      records.replaceChildren();
      safeText(records, 'p', 'Загружаем графики учителей…', 'rounded-2xl bg-white/75 p-6 text-[13px] text-neutral-500');
      setMetric('Всего часов доступно', '—', 'Загружаем данные');
      setMetric('Открыто окон', '—', 'Загружаем данные');
      setMetric('Занято уроками', '—', 'Загружаем данные');
      setMetric('Вводные созвоны', '—', 'Загружаем данные');
      try {
        const snapshot = await state.repository.loadWindow(today, through);
        if (current !== revision) return;
        state.snapshot = snapshot;
        render();
      } catch (error) {
        if (current !== revision) return;
        records.replaceChildren();
        safeText(records, 'p', `Не удалось загрузить занятость: ${error?.message || error}`, 'rounded-2xl bg-red-50 p-6 text-[13px] text-red-700');
        setBadge('Ошибка загрузки');
      } finally {
        if (current === revision) state.loading = false;
      }
    }

    render();
    if (repository) {
      const channel = root.BroadcastChannel
        ? new root.BroadcastChannel('york-schedule:' + new URLSearchParams(root.location.search).get('db')) : null;
      if (channel) channel.onmessage = () => reload();
      root.addEventListener('focus', () => { if (!state.loading) reload(); });
      reload();
    }
    return Object.freeze({ reload, getState: () => ({ filter: state.filter, from: today, through }) });
  }

  root.mountYorkAvailabilityPage = mountYorkAvailabilityPage;
  document.addEventListener('DOMContentLoaded', () => {
    root.YORK_ADMIN_SESSION?.openPage(mountYorkAvailabilityPage);
  });
})(window);
