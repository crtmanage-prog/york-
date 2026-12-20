(() => {
  const opener = document.getElementById('openStudentMonth');
  const calendar = document.createElement('section');
  calendar.className = 'student-month';
  calendar.setAttribute('aria-labelledby', 'student-month-title');
  calendar.innerHTML = '<header><button type="button" data-step="-1" aria-label="Предыдущий месяц">‹</button><h2 id="student-month-title"></h2><button type="button" data-step="1" aria-label="Следующий месяц">›</button></header><div class="student-month-grid"></div><section class="student-month-detail" aria-live="polite"></section>';
  calendar.id = 'student-month-calendar';
  calendar.hidden = true;
  opener.setAttribute('aria-controls', calendar.id);
  opener.setAttribute('aria-expanded', 'false');
  opener.after(calendar);

  let month, selected;
  const detail = calendar.querySelector('.student-month-detail');
  const isHoliday = key => key >= '2026-12-31' && key <= '2027-01-10';
  const lessons = () => (window.__scheduleList || []).filter(l => l.status !== 'cancelled');

  function render() {
    const year = month.getFullYear(), index = month.getMonth();
    const offset = (month.getDay() + 6) % 7;
    const max = new Date(year, index + 1, 0).getDate();
    const today = fmtDateKey(new Date());
    const byDay = new Map();
    for (const lesson of lessons()) {
      const key = fmtDateKey(lesson.lesson_date);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(lesson);
    }
    calendar.querySelector('h2').textContent = month.toLocaleDateString('ru-RU', { month:'long', year:'numeric' });
    const grid = calendar.querySelector('.student-month-grid');
    grid.innerHTML = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d => '<span>'+d+'</span>').join('') + '<span></span>'.repeat(offset);
    for (let day = 1; day <= max; day++) {
      const key = fmtLocalKey(new Date(year, index, day, 12));
      const button = document.createElement('button');
      const count = (byDay.get(key) || []).length;
      button.type = 'button';
      button.dataset.monthDay = key;
      button.classList.toggle('york-holiday', isHoliday(key));
      button.setAttribute('aria-pressed', String(key === selected));
      if (key === today) button.setAttribute('aria-current','date');
      button.setAttribute('aria-label', new Date(key+'T12:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long'})+(isHoliday(key) && !count ? ', нет занятий' : ''));
      button.innerHTML = '<b>'+day+'</b>'+(count ? '<span class="lesson-dot" aria-hidden="true"></span>' : '')+(isHoliday(key) ? '<span class="york-holiday-label" aria-hidden="true">❄</span>' : '');
      grid.append(button);
    }
    const list = (byDay.get(selected) || []).slice().sort((a,b) => new Date(a.lesson_date)-new Date(b.lesson_date));
    const heading = document.createElement('h3');
    heading.textContent = new Date(selected+'T12:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long'});
    detail.innerHTML = list.length ? list.map(renderLessonCard).join('') : '<p>Нет занятий</p>';
    detail.prepend(heading);
  }
  opener.addEventListener('click', () => {
    const expanded = calendar.hidden;
    calendar.hidden = !expanded;
    opener.closest('#panel-schedule').classList.toggle('student-month-expanded', expanded);
    opener.setAttribute('aria-expanded', String(expanded));
    opener.textContent = expanded ? 'Свернуть календарь' : 'Развернуть календарь';
    if (!expanded) return;
    selected = window.__selectedDate || fmtDateKey(new Date());
    month = new Date(selected.slice(0,7)+'-01T12:00');
    render();
  });
  calendar.addEventListener('click', event => {
    const step = event.target.closest('[data-step]');
    const day = event.target.closest('[data-month-day]');
    if (step) {
      month = new Date(month.getFullYear(), month.getMonth()+Number(step.dataset.step), 1, 12);
      selected = fmtLocalKey(month);
    } else if (day) selected = day.dataset.monthDay;
    else return;
    render();
    if (day) calendar.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  });
})();
