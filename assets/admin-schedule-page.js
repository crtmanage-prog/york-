/* Interactive schedule view. A client is injected only by the authenticated admin host. */
(function (root) {
  'use strict';

  const TZ = 'Europe/Moscow';
  const palette = ['#d4e84e', '#ded4fd', '#bce2fe', '#fccfe2', '#d6ead8', '#f5d2bd'];
  const byId = id => document.getElementById(id);
  const dateParts = (date, options = {}) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', ...options
  }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const dayKey = date => {
    const parts = dateParts(new Date(date));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const schoolToday = () => {
    const parts = dateParts(new Date());
    return { year: Number(parts.year), month: Number(parts.month) - 1, key: `${parts.year}-${parts.month}-${parts.day}` };
  };
  const clock = date => new Intl.DateTimeFormat('ru-RU', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(date));
  const formatDay = date => new Intl.DateTimeFormat('ru-RU', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  }).format(new Date(`${date}T12:00:00Z`));
  const mskDateTime = date => {
    const parts = dateParts(new Date(date), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  };
  const mskIso = value => {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value || '');
    if (!match) throw new Error('Укажите корректные дату и время.');
    const target = Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5]);
    let instant = target;
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    for (let i = 0; i < 4; i++) {
      const p = Object.fromEntries(formatter.formatToParts(new Date(instant)).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
      const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      const delta = target - represented;
      instant += delta;
      if (!delta) break;
    }
    return new Date(instant).toISOString();
  };
  const safeText = (parent, tag, value, className) => {
    const node = document.createElement(tag);
    node.textContent = value == null ? '' : String(value);
    if (className) node.className = className;
    parent.append(node);
    return node;
  };
  const pillButton = (label, action) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.yorkAction = 'secondary';
    button.className = 'px-3 py-1.5 rounded-full bg-white text-neutral-700 border border-neutral-200/80 text-[13px] font-medium hover:bg-neutral-50';
    button.textContent = label;
    button.addEventListener('click', action);
    return button;
  };

  function mountYorkSchedulePage({ client = null } = {}) {
    const grid = byId('schedule-calendar-grid');
    const filterWrap = byId('schedule-teacher-filters');
    if (!grid || !filterWrap) return null;

    const today = schoolToday();
    const state = {
      repository: client && root.createYorkScheduleRepository ? root.createYorkScheduleRepository(client) : null,
      snapshot: { teachers: [], students: [], lessons: [], availability: [] },
      month: new Date(today.year, today.month, 1),
      selectedDate: today.key,
      filter: 'all',
      loading: false,
      loadId: 0
    };

    const setNotice = (message, error = false) => {
      const status = byId('schedule-form-status');
      if (!status) return;
      status.textContent = message;
      status.classList.toggle('text-red-600', error);
      status.classList.toggle('text-secondary', !error);
    };
    function calendarSessions(rows) {
      const sessions = [], groups = new Map();
      for (const lesson of rows) {
        if (!lesson.group_id || lesson.is_trial || ['cancelled','rescheduled'].includes(lesson.status)) {
          sessions.push(lesson);
          continue;
        }
        const key = [lesson.teacher_id, lesson.group_id, lesson.lesson_date].join('/');
        if (!groups.has(key)) {
          const session = {...lesson, participants: []};
          groups.set(key, session);
          sessions.push(session);
        }
        const session = groups.get(key);
        session.participants.push(lesson.student?.full_name || 'Ученик');
        if (lesson.status === 'upcoming') {
          session.id = lesson.id;
          session.status = lesson.status;
          session.teacher_report_reason ||= lesson.teacher_report_reason;
        }
      }
      return sessions;
    }
    const visibleLessons = () => state.snapshot.lessons.filter(lesson => {
      if (lesson.status === 'cancelled' || lesson.status === 'rescheduled') return false;
      if (state.filter === 'trial') return Boolean(lesson.is_trial);
      if (state.filter !== 'all' && lesson.teacher_id !== state.filter) return false;
      return true;
    });
    const teacherColor = id => palette[Math.max(0, state.snapshot.teachers.findIndex(teacher => teacher.id === id)) % palette.length];
    const teacherInitials = teacher => String(teacher?.full_name || '—').split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join('').toUpperCase();
    const lessonLabel = lesson => lesson.participants ? (lesson.group?.name || 'Группа') :
      lesson.is_trial ? (lesson.guest_name || 'Пробный урок') : (lesson.student?.full_name || 'Ученик');
    const lessonFormat = lesson => {
      if (lesson.is_trial) return 'Пробный урок';
      if (lesson.group?.is_talk_club) return 'Talk Club · CREW';
      if (lesson.group_id) return 'CREW';
      return lesson.student?.format || 'SOLO';
    };
    const getMonthWindow = () => {
      const year = state.month.getFullYear();
      const month = state.month.getMonth();
      const start = `${year}-${String(month + 1).padStart(2, '0')}-01T00:00`;
      // Load one extra month so the upcoming sessions panel does not go empty at month end.
      const endDate = new Date(year, month + 2, 1);
      const end = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-01T00:00`;
      return { start: mskIso(start), end: mskIso(end) };
    };

    function renderFilters() {
      filterWrap.replaceChildren();
      const options = [{ id: 'all', label: 'Все преподаватели' }, ...state.snapshot.teachers.map(teacher => ({ id: teacher.id, label: teacher.full_name || 'Преподаватель' })), { id: 'trial', label: 'Пробные' }];
      for (const option of options) {
        const count = option.id === 'all'
          ? state.snapshot.lessons.filter(lesson => !['cancelled', 'rescheduled'].includes(lesson.status)).length
          : state.snapshot.lessons.filter(lesson => !['cancelled', 'rescheduled'].includes(lesson.status) && (option.id === 'trial' ? lesson.is_trial : lesson.teacher_id === option.id)).length;
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-pressed', String(state.filter === option.id));
        button.className = `px-3.5 py-1.5 rounded-full font-sans text-[13px] flex items-center gap-2 transition-colors ${state.filter === option.id ? 'bg-carbon-ink text-white' : 'bg-surface-container-low text-on-surface hover:bg-surface-container'}`;
        if (option.id !== 'all' && option.id !== 'trial') {
          const dot = document.createElement('span');
          dot.className = 'w-2.5 h-2.5 rounded-full shrink-0';
          dot.style.backgroundColor = teacherColor(option.id);
          button.append(dot);
        }
        safeText(button, 'span', option.label);
        safeText(button, 'span', String(count), 'text-[12px] opacity-70');
        button.addEventListener('click', () => { state.filter = option.id; render(); });
        filterWrap.append(button);
      }
      const teacherSelect = byId('schedule-trial-teacher');
      if (teacherSelect) {
        const selected = teacherSelect.value;
        teacherSelect.replaceChildren(new Option('Выберите преподавателя', ''));
        state.snapshot.teachers.forEach(teacher => teacherSelect.add(new Option(teacher.full_name || 'Преподаватель', teacher.id)));
        if (state.snapshot.teachers.some(teacher => teacher.id === selected)) teacherSelect.value = selected;
      }
    }

    function renderLegend() {
      const legend = byId('schedule-calendar-legend');
      if (!legend) return;
      legend.replaceChildren();
      state.snapshot.teachers.forEach(teacher => {
        const item = document.createElement('div');
        item.className = 'flex items-center gap-2 px-1';
        const dot = document.createElement('span');
        dot.className = 'w-6 h-3 rounded-full shrink-0 shadow-sm';
        dot.style.backgroundColor = teacherColor(teacher.id);
        item.append(dot);
        safeText(item, 'span', teacher.full_name || 'Преподаватель', 'font-sans text-[13px] text-carbon-ink');
        legend.append(item);
      });
      const trial = document.createElement('div');
      trial.className = 'flex items-center gap-2 px-1';
      const marker = document.createElement('span');
      marker.className = 'w-6 h-3 rounded-full shrink-0 border border-dashed border-orange-300 bg-orange-50';
      trial.append(marker);
      safeText(trial, 'span', 'Пробный урок', 'font-sans text-[13px] text-secondary');
      legend.append(trial);
    }

    function renderCalendar() {
      const monthLabel = byId('schedule-month-label');
      if (monthLabel) monthLabel.textContent = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: TZ }).format(new Date(Date.UTC(state.month.getFullYear(), state.month.getMonth(), 15, 12)));
      const year = state.month.getFullYear();
      const month = state.month.getMonth();
      const first = new Date(year, month, 1);
      const startOffset = (first.getDay() + 6) % 7;
      const days = new Date(year, month + 1, 0).getDate();
      const today = dayKey(new Date());
      const lessonsByDay = new Map();
      const availabilityByDay = new Map();
      visibleLessons().forEach(lesson => {
        const key = dayKey(lesson.lesson_date);
        if (!lessonsByDay.has(key)) lessonsByDay.set(key, []);
        lessonsByDay.get(key).push(lesson);
      });
      state.snapshot.availability.forEach(slot => {
        if (!availabilityByDay.has(slot.slot_date)) availabilityByDay.set(slot.slot_date, []);
        availabilityByDay.get(slot.slot_date).push(slot);
      });
      lessonsByDay.forEach(items => items.sort((a, b) => new Date(a.lesson_date) - new Date(b.lesson_date)));
      const cells = [];
      for (let index = 0; index < startOffset; index++) cells.push(null);
      for (let day = 1; day <= days; day++) cells.push(day);
      while (cells.length % 7) cells.push(null);
      grid.replaceChildren();
      cells.forEach(day => {
        if (!day) {
          const empty = document.createElement('div');
          empty.className = 'min-h-[110px] rounded-2xl bg-surface-container-low/30';
          empty.setAttribute('aria-hidden', 'true');
          grid.append(empty);
          return;
        }
        const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const dayLessons = lessonsByDay.get(key) || [];
        const daySlots = (availabilityByDay.get(key) || []).filter(slot => {
          if (state.filter === 'trial' || (state.filter !== 'all' && slot.teacher_id !== state.filter)) return false;
          const slotStart = new Date(mskIso(`${key}T${String(slot.hour).padStart(2, '0')}:00`)).getTime();
          const slotEnd = slotStart + 60 * 60000;
          return !state.snapshot.lessons.some(lesson => {
            if (lesson.teacher_id !== slot.teacher_id || ['cancelled', 'rescheduled'].includes(lesson.status)) return false;
            const lessonStart = new Date(lesson.lesson_date).getTime();
            const lessonEnd = lessonStart + Number(lesson.duration_minutes || 60) * 60000;
            return lessonStart < slotEnd && slotStart < lessonEnd;
          });
        }).slice().sort((a, b) => Number(a.hour) - Number(b.hour));
        const cell = document.createElement('div');
        cell.tabIndex = 0;
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-pressed', String(state.selectedDate === key));
        const count = dayLessons.length;
        const unit = {one:'занятие',few:'занятия'}[new Intl.PluralRules('ru').select(count)] || 'занятий';
        cell.setAttribute('aria-label', `${formatDay(key)}, ${count} ${unit}`);
        cell.className = `min-h-[110px] rounded-2xl p-2.5 flex flex-col gap-1.5 text-left transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-neutral-400 ${state.selectedDate === key ? 'bg-carbon-ink text-white' : 'bg-surface-container-low/60 hover:bg-surface-container'} ${key === today ? 'ring-1 ring-neon-lime' : ''}`;
        safeText(cell, 'span', String(day), `font-sans text-[13px] font-bold ${state.selectedDate === key ? 'text-white' : 'text-carbon-ink'}`);
        if (key >= '2026-12-31' && key <= '2027-01-10') {
          cell.classList.add('york-holiday');
          cell.firstElementChild.style.color = 'inherit';
          cell.insertAdjacentHTML('beforeend', '<small class="york-holiday-label" role="img" aria-label="Нет занятий" title="Нет занятий">❄</small>');
          if (!document.getElementById('york-holiday-style')) {
            const style = document.createElement('style');
            style.id = 'york-holiday-style';
            style.textContent = '.york-holiday{position:relative;isolation:isolate;overflow:hidden;background:#dceeff!important;color:#21486a!important;box-shadow:inset 0 0 0 1px #b2d5f3}.york-holiday-label{position:absolute;right:5px;bottom:5px;color:#326a98;font-size:15px;line-height:1;pointer-events:none;animation:york-holiday-fall 5s ease-in-out infinite}.york-holiday:nth-child(even) .york-holiday-label{animation-delay:-2s}.york-holiday::after{content:"";position:absolute;inset:-50% 0 0;z-index:-1;pointer-events:none;background:radial-gradient(circle at 22% 30%,white 0 1px,transparent 2px),radial-gradient(circle at 70% 65%,white 0 1px,transparent 2px);background-size:100% 50%;animation:york-holiday-snow 7s linear infinite}@keyframes york-holiday-fall{0%{transform:translateY(-14px);opacity:0}25%,75%{opacity:.9}100%{transform:translateY(4px);opacity:0}}@keyframes york-holiday-snow{to{transform:translateY(50%)}}@media(prefers-reduced-motion:reduce){.york-holiday-label,.york-holiday::after{animation:none}}';
            document.head.append(style);
          }
        }
        dayLessons.slice(0, 3).forEach(lesson => {
          const event = document.createElement('span');
          event.className = 'block truncate rounded-lg px-1.5 py-1 text-[12px] text-carbon-ink';
          event.style.backgroundColor = lesson.is_trial ? '#fff0e6' : teacherColor(lesson.teacher_id);
          event.textContent = `${clock(lesson.lesson_date)} ${lessonLabel(lesson)}`;
          cell.append(event);
        });
        if (dayLessons.length > 3) safeText(cell, 'span', `+${dayLessons.length - 3} ещё`, 'text-[12px] opacity-75');
        if (daySlots.length) {
          const slots = document.createElement('div');
          slots.className = 'mt-auto flex flex-wrap gap-1';
          daySlots.slice(0, 2).forEach(slot => {
            const slotButton = document.createElement('button');
            slotButton.type = 'button';
            slotButton.className = 'rounded-full border border-neutral-200 bg-white/80 px-1.5 py-0.5 text-[12px] text-neutral-600 hover:bg-neutral-100';
            const teacher = state.snapshot.teachers.find(item => item.id === slot.teacher_id);
            slotButton.textContent = `${String(slot.hour).padStart(2, '0')}:00${teacher ? ` · ${teacherInitials(teacher)}` : ''}`;
            slotButton.title = `Свободно: ${teacher?.full_name || 'преподаватель'}, ${slot.hour}:00 МСК. Нажмите, чтобы назначить пробный урок.`;
            slotButton.addEventListener('click', event => {
              event.stopPropagation();
              const teacherSelect = byId('schedule-trial-teacher');
              if (teacherSelect) teacherSelect.value = slot.teacher_id;
              const dateInput = byId('schedule-trial-datetime');
              if (dateInput) dateInput.value = `${key}T${String(slot.hour).padStart(2, '0')}:00`;
              byId('trial-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              byId('schedule-trial-name')?.focus({ preventScroll: true });
            });
            slotButton.addEventListener('keydown', event => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); slotButton.click(); }
            });
            slots.append(slotButton);
          });
          if (daySlots.length > 2) safeText(slots, 'span', `+${daySlots.length - 2}`, 'text-[12px] text-secondary self-center');
          cell.append(slots);
        }
        cell.addEventListener('click', () => { state.selectedDate = key; render(); });
        cell.addEventListener('keydown', event => {
          if ((event.key === 'Enter' || event.key === ' ') && event.target === cell) {
            event.preventDefault();
            cell.click();
          }
        });
        grid.append(cell);
      });
      renderFilters();
      renderLegend();
      renderDay();
      renderMetrics();
    }

    function appendLinkButton(container, label, url, copy = false) {
      if (!url) return;
      const button = pillButton(label, async () => {
        if (!copy) { root.open(url, '_blank', 'noopener'); return; }
        try {
          await navigator.clipboard.writeText(url);
          setNotice('Ссылка скопирована.');
        } catch {
          setNotice('Не удалось скопировать ссылку. Откройте её из профиля преподавателя.', true);
        }
      });
      container.append(button);
    }

    function renderLessonCard(lesson, compact = false) {
      const card = document.createElement('article');
      card.className = 'rounded-2xl border border-neutral-200/70 bg-white p-4 flex flex-col gap-3';
      const row = document.createElement('div');
      row.className = 'flex flex-col sm:flex-row sm:items-center justify-between gap-3';
      const identity = document.createElement('div');
      identity.className = 'min-w-0';
      const title = safeText(identity, 'strong', `${clock(lesson.lesson_date)} · ${lessonLabel(lesson)}`, 'block text-[13px] font-semibold text-carbon-ink truncate');
      title.title = lessonLabel(lesson);
      if (lesson.participants) safeText(identity, 'span', lesson.participants.join(', '), 'block text-[13px] text-secondary break-words');
      if (lesson.teacher_report_reason && lesson.status === 'upcoming') {
        safeText(identity, 'span', 'Урок не состоялся · ' + lesson.teacher_report_reason, 'block text-[13px] text-red-600 mt-1');
      }
      safeText(identity, 'span', `${lessonFormat(lesson)} · ${lesson.teacher?.full_name || 'Преподаватель не указан'} · ${Number(lesson.duration_minutes || (lesson.is_trial ? 30 : 60))} мин`, 'block text-[13px] text-secondary mt-1');
      row.append(identity);
      const actions = document.createElement('div');
      actions.className = 'flex flex-wrap items-center gap-2 shrink-0';
      const teacher = state.snapshot.teachers.find(item => item.id === lesson.teacher_id);
      appendLinkButton(actions, 'Ссылка', teacher?.meeting_url, true);
      appendLinkButton(actions, 'Запасная (VK)', teacher?.backup_meeting_url, false);
      if (!compact && state.repository && ['upcoming'].includes(lesson.status)) {
        const start = Date.parse(lesson.lesson_date);
        if (!lesson.group_id || start > Date.now() || lesson.teacher_report_reason) {
          actions.append(pillButton(lesson.group_id ? 'Перенести группу' : 'Изменить', () => openEditDialog(lesson)));
        }
        if (lesson.is_trial || start + (lesson.duration_minutes || 60) * 60000 <= Date.now()) {
          actions.append(pillButton(lesson.is_trial ? 'Итог пробного' : 'Проведён', () => lesson.is_trial ? openOutcomeDialog(lesson) : updateStatus(lesson, 'completed')));
        }
        if (!lesson.is_trial) actions.append(pillButton('Отменить', () => updateStatus(lesson, 'cancelled')));
      }
      row.append(actions);
      card.append(row);
      return card;
    }

    function renderDay() {
      const label = byId('schedule-selected-date');
      const target = byId('schedule-day-lessons');
      if (label) label.textContent = state.selectedDate ? formatDay(state.selectedDate) : '';
      if (!target) return;
      const items = visibleLessons().filter(lesson => dayKey(lesson.lesson_date) === state.selectedDate)
        .sort((a, b) => new Date(a.lesson_date) - new Date(b.lesson_date));
      target.replaceChildren();
      if (!items.length) {
        safeText(target, 'p', state.repository ? 'На этот день уроков нет.' : 'Подключите расписание в авторизованной админке, чтобы увидеть занятия.', 'text-[13px] text-secondary py-4');
        return;
      }
      items.forEach(lesson => target.append(renderLessonCard(lesson)));
    }

    function renderMetrics() {
      const inMonth = visibleLessons().filter(lesson => {
        const date = new Date(lesson.lesson_date);
        return dateParts(date).year === String(state.month.getFullYear()) && Number(dateParts(date).month) === state.month.getMonth() + 1;
      });
      const active = inMonth.filter(lesson => !['cancelled', 'rescheduled'].includes(lesson.status));
      const trials = active.filter(lesson => lesson.is_trial);
      const next = visibleLessons().filter(lesson => new Date(lesson.lesson_date).getTime() >= Date.now())
        .sort((a, b) => new Date(a.lesson_date) - new Date(b.lesson_date))[0];
      const set = (key, value) => { const node = document.querySelector(`[data-schedule-metric="${key}"]`); if (node) node.textContent = value; };
      set('lesson-count', state.repository ? `${active.length} зан.` : '—');
      set('trial-count', state.repository ? `${trials.length} занятий` : '—');
      set('format-counts', state.repository ? 'За выбранный месяц' : 'Нет подключённых данных');
      set('next-time', next ? clock(next.lesson_date) : '—');
      set('next-title', next ? `${lessonLabel(next)} · ${next.teacher?.full_name || 'учитель не указан'}` : 'Ближайших занятий нет');
      const upcoming = state.repository ? visibleLessons().filter(lesson => new Date(lesson.lesson_date).getTime() >= Date.now())
        .sort((a, b) => new Date(a.lesson_date) - new Date(b.lesson_date)).slice(0, 8) : [];
      const upcomingWrap = byId('schedule-upcoming-sessions');
      const count = byId('schedule-upcoming-count');
      if (count) count.textContent = state.repository ? String(upcoming.length) : '—';
      if (upcomingWrap) {
        upcomingWrap.replaceChildren();
        if (!upcoming.length) safeText(upcomingWrap, 'p', state.repository ? 'Ближайших занятий нет.' : 'Сессии загрузятся после подключения данных.', 'text-[13px] text-secondary py-4');
        else upcoming.forEach(lesson => upcomingWrap.append(renderLessonCard(lesson, true)));
      }
    }

    function render() {
      renderCalendar();
    }

    const channel = state.repository && root.BroadcastChannel
      ? new root.BroadcastChannel('york-schedule:' + new URLSearchParams(root.location.search).get('db')) : null;
    if (channel) channel.onmessage = () => reload();
    async function reload() {
      if (!state.repository) { render(); return false; }
      const loadId = ++state.loadId;
      state.loading = true;
      setNotice('Загружаем расписание…');
      try {
        const range = getMonthWindow();
        const snapshot = await state.repository.loadWindow(range.start, range.end);
        if (loadId !== state.loadId) return false;
        state.snapshot = {...snapshot, lessons: calendarSessions(snapshot.lessons)};
        setNotice('Расписание обновлено.');
        return true;
      } catch (error) {
        if (loadId !== state.loadId) return false;
        setNotice(`Не удалось загрузить расписание: ${error.message || error}`, true);
        return false;
      } finally {
        if (loadId === state.loadId) {
          state.loading = false;
          render();
        }
      }
    }

    async function updateStatus(lesson, status) {
      const prompt = status === 'cancelled'
        ? (lesson.group_id ? 'Отменить занятие для всей группы?' : 'Отменить это занятие?')
        : (lesson.group_id ? 'Отметить урок проведённым и списать по занятию у всех участников?' : 'Отметить урок проведённым и списать занятие SOLO?');
      if (!root.confirm(prompt)) return;
      try {
        await state.repository.setLessonStatus(lesson.id, status);
        channel?.postMessage('changed');
        await reload();
      } catch (error) {
        setNotice(`Не удалось изменить статус: ${error.message || error}`, true);
      }
    }

    function openOutcomeDialog(lesson) {
      let dialog = byId('schedule-outcome-dialog');
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'schedule-outcome-dialog';
        dialog.className = 'w-full max-w-lg rounded-3xl border-0 p-0 shadow-2xl backdrop:bg-neutral-900/40';
        dialog.innerHTML = '<form id="schedule-outcome-form" class="p-6 space-y-4"><h2 class="font-display text-[20px] font-bold">Итог пробного</h2><p id="schedule-outcome-caption" class="text-[13px] text-secondary"></p><label class="block text-[13px] font-semibold">Что произошло?<select id="schedule-outcome-result" required class="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-[13px]"><option value="Купил абонемент">Пришёл и купил абонемент</option><option value="Думает">Пришёл, пока думает</option><option value="Не подошло">Пришёл, не подошло</option><option value="Не пришёл">Не пришёл</option></select></label><label id="schedule-outcome-reason-wrap" class="block text-[13px] font-semibold" hidden>Причина<select id="schedule-outcome-reason" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-[13px]"></select></label><fieldset id="schedule-no-show-notice-wrap" class="space-y-2" hidden><legend class="text-[13px] font-semibold">Когда ученик предупредил?</legend><label class="flex items-center gap-2 text-[13px]"><input type="radio" name="schedule-no-show-notice" value="at_least_24h">Не менее чем за 24 часа — урок не оплачивается</label><label class="flex items-center gap-2 text-[13px]"><input type="radio" name="schedule-no-show-notice" value="under_24h_or_none">Позже или не предупредил — урок оплачивается учителю</label></fieldset><label class="block text-[13px] font-semibold">Комментарий (необязательно)<textarea id="schedule-outcome-comment" rows="3" maxlength="1000" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-[13px]"></textarea></label><p id="schedule-outcome-error" class="text-[13px] text-red-600" role="status"></p><div class="flex justify-end gap-2"><button type="button" id="schedule-outcome-cancel" class="px-4 py-2 rounded-full border border-neutral-200 text-[13px]">Отмена</button><button type="submit" class="px-4 py-2 rounded-full bg-carbon-ink text-white text-[13px]">Сохранить итог</button></div></form>';
        document.body.append(dialog);
        byId('schedule-outcome-cancel').addEventListener('click', () => dialog.close());
        const reasonOptions = {
          'Думает': ['Не ответил после урока', 'Обсуждает с родителями', 'Попросил время подумать', 'Другое'],
          'Не подошло': ['Не подошло расписание', 'Не подошёл формат', 'Не подошёл преподаватель', 'Стоимость', 'Другое'],
          'Не пришёл': ['Не смог связаться', 'Забыл / перепутал время', 'Попросил перенести', 'Другое']
        };
        const refreshReasons = () => {
          const result = byId('schedule-outcome-result').value;
          const options = reasonOptions[result] || [];
          const wrap = byId('schedule-outcome-reason-wrap');
          const select = byId('schedule-outcome-reason');
          const noticeWrap = byId('schedule-no-show-notice-wrap');
          wrap.hidden = !options.length;
          select.required = options.length > 0;
          select.replaceChildren(new Option('Выберите причину…', ''), ...options.map(reason => new Option(reason, reason)));
          noticeWrap.hidden = result !== 'Не пришёл';
          noticeWrap.querySelectorAll('input').forEach(input => { input.required = result === 'Не пришёл'; });
          if (result !== 'Не пришёл') byId('schedule-outcome-form').querySelectorAll('[name="schedule-no-show-notice"]').forEach(input => { input.checked = false; });
        };
        byId('schedule-outcome-result').addEventListener('change', refreshReasons);
        byId('schedule-outcome-form').addEventListener('submit', async event => {
          event.preventDefault();
          const saveButton = event.currentTarget.querySelector('[type="submit"]');
          const result = byId('schedule-outcome-result').value;
          const reason = byId('schedule-outcome-reason').value;
          const errorNode = byId('schedule-outcome-error');
          errorNode.textContent = '';
          saveButton.disabled = true;
          try {
            await state.repository.setTrialOutcome(dialog.dataset.lessonId, {
              result,
              reason,
              comment: byId('schedule-outcome-comment').value,
              noShowNoticeTiming: byId('schedule-outcome-form').querySelector('[name="schedule-no-show-notice"]:checked')?.value || ''
            });
            channel?.postMessage('changed');
            dialog.close();
            if (await reload()) {
              setNotice(result === 'Купил абонемент'
                ? 'Итог записан. Чтобы учесть конверсию учителя, свяжите с заявкой фактически оплаченный абонемент.'
                : 'Итог и причина сохранены в заявке; статус урока обновлён.');
            }
          } catch (error) {
            errorNode.textContent = error.message || 'Не удалось сохранить итог.';
          } finally {
            saveButton.disabled = false;
          }
        });
      }
      dialog.dataset.lessonId = lesson.id;
      byId('schedule-outcome-caption').textContent = `${lessonLabel(lesson)} · ${clock(lesson.lesson_date)} МСК · ${lesson.teacher?.full_name || 'Преподаватель'}`;
      if (!byId('schedule-outcome-result').querySelector('option[value=""]')) {
        byId('schedule-outcome-result').prepend(new Option('Выберите итог…', ''));
      }
      byId('schedule-outcome-result').value = '';
      byId('schedule-outcome-result').dispatchEvent(new Event('change'));
      byId('schedule-outcome-comment').value = '';
      byId('schedule-outcome-error').textContent = '';
      dialog.showModal();
    }

    function openEditDialog(lesson) {
      let dialog = byId('schedule-edit-dialog');
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'schedule-edit-dialog';
        dialog.className = 'w-full max-w-lg rounded-3xl border-0 p-0 shadow-2xl backdrop:bg-neutral-900/40';
        dialog.innerHTML = '<form method="dialog" id="schedule-edit-form" class="p-6 space-y-4"><h2 class="font-display text-[20px] font-bold">Изменить урок</h2><label class="block text-[13px]">Преподаватель<select id="schedule-edit-teacher" required class="mt-1 w-full rounded-xl border-neutral-200"></select></label><label class="block text-[13px]">Дата и время (МСК)<input id="schedule-edit-datetime" type="datetime-local" required class="mt-1 w-full rounded-xl border-neutral-200"></label><label id="schedule-edit-duration-wrap" class="block text-[13px]">Длительность, минут<input id="schedule-edit-duration" type="number" min="15" max="180" step="5" required class="mt-1 w-full rounded-xl border-neutral-200"></label><p id="schedule-edit-trial-duration" class="text-[13px] text-secondary" hidden>Пробный урок длится 30 минут.</p><p id="schedule-edit-error" class="text-[13px] text-red-600" role="status"></p><div class="flex justify-end gap-2"><button type="button" id="schedule-edit-cancel" class="px-4 py-2 rounded-full border border-neutral-200 text-[13px]">Отмена</button><button type="submit" class="px-4 py-2 rounded-full bg-carbon-ink text-white text-[13px]">Сохранить</button></div></form>';
        document.body.append(dialog);
        byId('schedule-edit-cancel').addEventListener('click', () => dialog.close());
        byId('schedule-edit-form').addEventListener('input', () => { byId('schedule-edit-error').textContent = ''; });
        byId('schedule-edit-form').addEventListener('submit', async event => {
          event.preventDefault();
          const errorNode = byId('schedule-edit-error');
          errorNode.textContent = '';
          try {
            await state.repository.updateLesson(dialog.dataset.lessonId, {
              teacherId: byId('schedule-edit-teacher').value,
              localDateTime: byId('schedule-edit-datetime').value,
              durationMinutes: byId('schedule-edit-duration').value
            });
            channel?.postMessage('changed');
            dialog.close();
            await reload();
          } catch (error) {
            errorNode.textContent = error.message || 'Не удалось сохранить изменения.';
          }
        });
      }
      dialog.dataset.lessonId = lesson.id;
      const select = byId('schedule-edit-teacher');
      select.replaceChildren(...state.snapshot.teachers.map(teacher => new Option(teacher.full_name || 'Преподаватель', teacher.id)));
      select.value = lesson.teacher_id;
      select.disabled = Boolean(lesson.group_id);
      dialog.querySelector('h2').textContent = lesson.group_id ? 'Перенести урок всей группы' : 'Изменить урок';
      byId('schedule-edit-datetime').value = mskDateTime(lesson.lesson_date);
      byId('schedule-edit-duration').value = lesson.duration_minutes || (lesson.is_trial ? 30 : 60);
      byId('schedule-edit-duration-wrap').hidden = Boolean(lesson.is_trial);
      byId('schedule-edit-duration').required = !lesson.is_trial;
      byId('schedule-edit-trial-duration').hidden = !lesson.is_trial;
      dialog.showModal();
    }

    const adjustMonth = delta => {
      state.month = new Date(state.month.getFullYear(), state.month.getMonth() + delta, 1);
      state.selectedDate = `${state.month.getFullYear()}-${String(state.month.getMonth() + 1).padStart(2, '0')}-01`;
      reload();
    };
    byId('schedule-month-prev')?.addEventListener('click', () => adjustMonth(-1));
    byId('schedule-month-next')?.addEventListener('click', () => adjustMonth(1));
    byId('schedule-today')?.addEventListener('click', () => {
      const today = schoolToday();
      state.month = new Date(today.year, today.month, 1);
      state.selectedDate = today.key;
      reload();
    });
    document.querySelector('[data-york-action="quick"]')?.addEventListener('click', () => byId('schedule-teacher-filters')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));

    const form = byId('schedule-trial-form');
    if (form) {
      const submit = form.querySelector('[type="submit"]');
      if (!state.repository) {
        form.querySelectorAll('input,select,button[type="submit"]').forEach(control => { control.disabled = true; });
        setNotice('Предпросмотр без подключения к базе. Назначение уроков включится в авторизованной админке.');
      } else {
        form.addEventListener('submit', async event => {
          event.preventDefault();
          const button = submit;
          button.disabled = true;
          try {
            const result = await state.repository.createTrial({
              teacherId: byId('schedule-trial-teacher').value,
              name: byId('schedule-trial-name').value,
              contact: byId('schedule-trial-contact').value,
              localDateTime: byId('schedule-trial-datetime').value,
              durationMinutes: 30
            });
            form.reset();
            byId('schedule-trial-duration').value = '30';
            const successMessage = 'Пробный урок и заявка сохранены. Уведомление в Telegram автоматически не отправлялось.';
            channel?.postMessage('changed');
            state.selectedDate = dayKey(result.lesson.lesson_date);
            const [lessonYear, lessonMonth] = state.selectedDate.split('-').map(Number);
            state.month = new Date(lessonYear, lessonMonth - 1, 1);
            if (await reload()) setNotice(successMessage);
          } catch (error) {
            setNotice(`Не удалось назначить пробный урок: ${error.message || error}`, true);
          } finally {
            button.disabled = false;
          }
        });
      }
    }

    render();
    if (state.repository) reload();
    else setNotice('Предпросмотр без живых данных. Подключите страницу к авторизованной админке для загрузки и сохранения расписания.');
    return Object.freeze({ reload, setFilter(value) { state.filter = value; render(); }, getState: () => ({ month: new Date(state.month), selectedDate: state.selectedDate, filter: state.filter }) });
  }

  root.mountYorkSchedulePage = mountYorkSchedulePage;
  document.addEventListener('DOMContentLoaded', () => {
    root.YORK_ADMIN_SESSION?.openPage(mountYorkSchedulePage);
  });
})(window);
