/* Live, schema-backed controls for the standalone YORK! groups preview. */
(function (root) {
  'use strict';

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const safeHttps = value => {
    try { const parsed = new URL(value); return parsed.protocol === 'https:' ? parsed.href : ''; }
    catch { return ''; }
  };

  function show(message, error = false) {
    const box = $('#group-preview-feedback');
    if (!box) return;
    box.textContent = message;
    box.classList.remove('hidden', 'bg-neutral-100', 'text-neutral-600', 'bg-rose-50', 'text-rose-800', 'bg-emerald-50', 'text-emerald-800');
    box.classList.add(error ? 'bg-rose-50' : 'bg-emerald-50', error ? 'text-rose-800' : 'text-emerald-800');
  }

  function setStatus(label, ok) {
    const text = $('#groups-live-label'), dot = $('#groups-live-dot');
    if (text) text.textContent = label;
    if (dot) dot.className = `w-2 h-2 rounded-full inline-block flex-shrink-0 ${ok ? 'bg-emerald-500' : 'bg-rose-500'}`;
  }

  function option(value, label) {
    return `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
  }

  function render(snapshot) {
    const tbody = $('main table tbody');
    const groups = [...snapshot.groups].sort((a, b) => b.activeMemberCount - a.activeMemberCount || a.name.localeCompare(b.name, 'ru'));
    if (tbody) tbody.innerHTML = groups.length ? groups.map(group => {
      const initials = (group.name.match(/[A-Za-zА-Яа-яЁё0-9]+/g) || []).slice(0, 2).map(word => word[0]).join('').toUpperCase();
      const teacher = group.teacher?.full_name || 'Преподаватель не назначен';
      const clubTag = group.is_talk_club ? '<span class="ml-2 rounded-full bg-lime-50 px-2 py-0.5 text-[12px] text-neutral-600">Talk Club</span>' : '';
      const members = group.activeMembers.map(student => `<span class="px-2 py-1 rounded-full bg-white text-carbon-ink text-[13px] border border-neutral-100">${escapeHtml(student.full_name || 'Без имени')}</span>`).join('') || '<span class="text-secondary text-[13px]">Активных учеников нет</span>';
      const meetingUrl = safeHttps(group.primaryMeetingUrl);
      const backupUrl = safeHttps(group.teacherBackupMeetingUrl);
      const meeting = meetingUrl
        ? `<span class="inline-flex items-center gap-1.5"><a class="text-carbon-ink underline underline-offset-2 font-normal" href="${escapeHtml(meetingUrl)}" target="_blank" rel="noopener noreferrer">Открыть</a><button type="button" data-copy-group="${escapeHtml(group.id)}" aria-label="Скопировать ссылку" class="text-secondary flex items-center"><span class="material-symbols-outlined text-[15px]">content_copy</span></button></span>`
        : '<span class="text-secondary text-[13px]">Не задана</span>';
      const backup = backupUrl
        ? `<a class="text-secondary underline underline-offset-2 font-normal" href="${escapeHtml(backupUrl)}" target="_blank" rel="noopener noreferrer">Запасная</a>`
        : '<span class="text-secondary text-[13px]">Не задана</span>';
      return `<tr class="hover:bg-surface-container-low/50 transition-colors" data-group-id="${escapeHtml(group.id)}">
        <td class="py-4 px-4"><div class="flex items-center gap-3.5"><div class="w-10 h-10 rounded-2xl bg-surface-container text-carbon-ink flex items-center justify-center font-bold text-[13px] font-display flex-shrink-0">${escapeHtml(initials || 'GR')}</div><div><div class="font-medium text-carbon-ink">${escapeHtml(group.name)}${clubTag}</div><div class="text-secondary text-[13px] mt-0.5">Активные участники: ${group.activeMemberCount}</div><div class="flex flex-wrap gap-1.5 mt-2">${members}</div></div></div></td>
        <td class="py-4 px-4 text-center"><span class="inline-flex items-center justify-center w-8 h-8 rounded-full bg-surface-container font-normal text-carbon-ink text-[13px]">${group.activeMemberCount}</span></td>
        <td class="py-4 px-4"><div class="text-carbon-ink">${escapeHtml(teacher)}</div><div class="text-secondary text-[13px]">${group.teacher ? 'Преподаватель' : 'Проверьте назначение'}</div></td>
        <td class="py-4 px-4">${meeting}</td><td class="py-4 px-4">${backup}</td>
        <td class="py-4 px-4 text-right"><button data-edit-group="${escapeHtml(group.id)}" data-york-action="secondary" class="px-4 py-1 rounded-full border border-neutral-200 bg-white text-secondary font-sans text-[13px] font-medium hover:bg-neutral-50" type="button">Изменить</button></td>
      </tr>`;
    }).join('') : '<tr><td colspan="6" class="py-10 px-4 text-center text-secondary">Групп в CRM пока нет.</td></tr>';

    const metricCards = $('main > .grid.grid-cols-1')?.children;
    if (metricCards?.length >= 4) {
      const value = card => card.querySelector('.font-display');
      const caption = card => card.querySelector('.flex.flex-col > div:last-child');
      if (value(metricCards[0])) value(metricCards[0]).textContent = `${snapshot.totals.groups} групп`;
      if (caption(metricCards[0])) caption(metricCards[0]).textContent = `${snapshot.totals.groupsWithTeacher} с преподавателем`;
      if (value(metricCards[1])) value(metricCards[1]).textContent = `${snapshot.totals.activeStudentsInGroups} учеников`;
      if (caption(metricCards[1])) caption(metricCards[1]).textContent = 'Активные участники CREW';
      if (value(metricCards[2])) value(metricCards[2]).textContent = `${snapshot.totals.averageActiveStudentsPerGroup} ученика`;
      if (caption(metricCards[2])) caption(metricCards[2]).textContent = 'Среднее число активных участников';
      const fourthLabel = metricCards[3].querySelector('span.uppercase');
      if (fourthLabel) fourthLabel.textContent = 'ГРУППЫ СО ССЫЛКОЙ';
      if (value(metricCards[3])) value(metricCards[3]).textContent = `${groups.filter(group => group.primaryMeetingUrl).length} из ${groups.length}`;
      if (caption(metricCards[3])) caption(metricCards[3]).textContent = 'Основная ссылка на созвон';
    }

    const teacherSelect = $('#newGroupTeacher');
    if (teacherSelect) teacherSelect.innerHTML = '<option value="">Выберите преподавателя</option>' + snapshot.teachers.map(t => option(t.id, t.full_name || 'Без имени')).join('');
    const studentSelect = $('#targetStudentSelect');
    const groupSelect = $('#targetGroupSelect');
    if (studentSelect) {
      const assigned = new Set(groups.filter(g => !g.is_talk_club).flatMap(g => g.activeMembers.map(s => s.id)));
      studentSelect.innerHTML = '<option value="">Выберите ученика без группы</option>' + snapshot.eligibleStudents.filter(s => !assigned.has(s.id)).map(s => option(s.id, s.full_name || 'Без имени')).join('');
    }
    if (groupSelect) groupSelect.innerHTML = '<option value="">Выберите группу</option>' + groups.filter(g => !g.is_talk_club).map(g => option(g.id, `${g.name} (${g.activeMemberCount})`)).join('');
    const scheduleSelect = $('#lessonGroupSelect');
    if (scheduleSelect) {
      const selected = scheduleSelect.value;
      scheduleSelect.innerHTML = '<option value="">Выберите группу</option>' + groups
        .filter(group => group.activeMemberCount > 0)
        .map(group => option(group.id, `${group.name}${group.is_talk_club ? ' · Talk Club' : ''} (${group.activeMemberCount})`)).join('');
      if ([...scheduleSelect.options].some(item => item.value === selected)) scheduleSelect.value = selected;
    }
    renderLessonMembers(snapshot);

    const countBadge = $('main section .flex.items-center.gap-3 > span');
    if (countBadge) countBadge.textContent = `${snapshot.totals.groups} в базе`;
    const titleBadge = $('#groups-live-label');
    if (titleBadge) titleBadge.textContent = 'Данные синхронизированы с CRM';
  }

  function renderLessonMembers(snapshot) {
    const select = $('#lessonGroupSelect');
    const group = snapshot.groups.find(item => item.id === select?.value);
    const count = $('#lessonMemberCount'), members = $('#lessonMembers');
    if (count) count.textContent = group ? `${group.activeMemberCount} ${group.is_talk_club ? 'участников' : 'учеников'}` : 'Выберите группу';
    if (members) members.innerHTML = group?.activeMembers.length
      ? group.activeMembers.map(student => `<span class="text-[13px] rounded-full bg-white px-2 py-1 border border-neutral-100">${escapeHtml(student.full_name || 'Без имени')}</span>`).join('')
      : '<span class="text-[13px] text-secondary">В группе пока нет активных участников.</span>';
    const submit = $('#scheduleLessonForm [type="submit"]');
    if (submit) submit.disabled = !group;
  }

  async function start() {
    const main = $('main');
    try {
      if (!root.YORK_ADMIN_SESSION || !root.YORK_GROUPS_DATA) throw new Error('Не удалось загрузить подключение к CRM. Обновите страницу.');
      const { client, profile, environment } = await root.YORK_ADMIN_SESSION.requireAdmin();
      const repository = root.YORK_GROUPS_DATA.createRepository(client);
      let snapshot = await repository.loadSnapshot();
      render(snapshot);
      const environmentLabel = environment === 'test' ? 'Тестовая CRM' : 'CRM'; setStatus(environmentLabel + ' · ' + (profile.full_name || 'администратор'), true);
      document.documentElement.classList.remove('groups-live-pending');

      $('#createGroupForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget, submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
          await repository.createGroup({ name: $('#newGroupName').value, teacherId: $('#newGroupTeacher').value, meetingUrl: $('#newGroupSaluteLink').value });
          form.reset(); snapshot = await repository.loadSnapshot(); render(snapshot); show('Группа создана и загружена из CRM.');
        } catch (error) { show(error.message || 'Не удалось создать группу.', true); }
        finally { submit.disabled = false; }
      });
      $('#addStudentForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget, submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
          await repository.addStudentToGroup({ studentId: $('#targetStudentSelect').value, groupId: $('#targetGroupSelect').value });
          snapshot = await repository.loadSnapshot(); render(snapshot); show('Ученик добавлен в группу.');
        } catch (error) { show(error.message || 'Не удалось добавить ученика.', true); }
        finally { submit.disabled = false; }
      });
      $('main table')?.addEventListener('click', async event => {
        const copy = event.target.closest('[data-copy-group]');
        if (copy) {
          const group = snapshot.groups.find(item => item.id === copy.dataset.copyGroup);
          try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(group.primaryMeetingUrl);
            else {
              const field = document.createElement('textarea'); field.value = group.primaryMeetingUrl; field.readOnly = true;
              field.style.position = 'fixed'; field.style.opacity = '0'; document.body.append(field); field.select();
              const copied = document.execCommand('copy'); field.remove(); if (!copied) throw new Error('copy unavailable');
            }
            show('Ссылка скопирована.');
          }
          catch { show(`Не удалось скопировать. Ссылка: ${group?.primaryMeetingUrl || 'не задана'}`, true); }
          return;
        }
        const button = event.target.closest('[data-edit-group]');
        if (!button) return;
        const group = snapshot.groups.find(item => item.id === button.dataset.editGroup);
        if (!group) return;
        const dialog = document.createElement('dialog');
        dialog.className = 'w-full max-w-lg rounded-3xl border-0 p-6 shadow-xl backdrop:bg-black/30';
        dialog.innerHTML = `<div class="flex justify-between"><h2 class="font-display text-[20px]">Изменить группу</h2><button type="button" aria-label="Закрыть">✕</button></div>
          <form class="grid gap-3 my-5"><label>Название<input name="title" required class="block w-full rounded-xl"></label>
          <label>Ссылка на урок<input type="url" name="url" class="block w-full rounded-xl"></label>
          <button class="rounded-full bg-black text-white py-2">Сохранить название и ссылку</button></form>
          <form class="grid gap-3 mb-5"><label>Преподаватель<select required class="block w-full rounded-xl"></select></label>
          <button class="rounded-full border py-2">Сменить преподавателя на будущих уроках</button></form>
          <h3>Участники</h3><section></section><p role="alert" class="text-red-700 mt-3"></p>`;
        const [details, teacherForm] = dialog.querySelectorAll('form');
        details.elements.title.value = group.name;
        details.elements.url.value = group.primaryMeetingUrl || '';
        const select = teacherForm.querySelector('select');
        select.add(new Option('Выберите преподавателя', ''));
        snapshot.teachers.forEach(t => select.add(new Option(t.full_name, t.id)));
        select.value = group.teacher_id || '';
        dialog.querySelector('button').onclick = () => dialog.close();
        dialog.onclose = () => dialog.remove();
        async function save(operation) {
          const buttons = dialog.querySelectorAll('button');
          buttons.forEach(b => b.disabled = true);
          try {
            await operation();
            dialog.close();
            snapshot = await repository.loadSnapshot();
            render(snapshot); show('Изменения группы сохранены.');
          } catch (error) {
            if (dialog.open) dialog.querySelector('[role=alert]').textContent = error.message;
            else show('Данные изменены. Обновите страницу.', true);
          } finally { buttons.forEach(b => b.disabled = false); }
        }
        details.onsubmit = e => {
          e.preventDefault();
          save(() => repository.updateGroup({groupId:group.id, name:details.elements.title.value, meetingUrl:details.elements.url.value}));
        };
        teacherForm.onsubmit = e => {
          e.preventDefault();
          if (select.value !== group.teacher_id) save(() => repository.changeRoster(group.id, 'teacher', select.value));
        };
        for (const student of group.activeMembers) {
          const row = document.createElement('div');
          row.className = 'flex items-center justify-between mt-2';
          const remove = document.createElement('button');
          remove.className = 'rounded-full border bg-white text-[13px] px-3 py-1';
          remove.textContent = 'Исключить';
          remove.onclick = () => {
            if (root.confirm('Исключить из группы и отменить будущие занятия этого ученика в ней? История сохранится.'))
              save(() => repository.changeRoster(group.id, 'remove', student.id));
          };
          row.append(student.full_name || 'Ученик', remove);
          dialog.querySelector('section').append(row);
        }
        document.body.append(dialog);
        dialog.showModal();
      });

      const scheduleForm = $('#scheduleLessonForm');
      if (scheduleForm) {
        const note = scheduleForm.querySelector('.p-3.rounded-2xl');
        if (note) note.innerHTML = '<span class="material-symbols-outlined text-neutral-500 text-[18px]">schedule</span><span class="text-[13px] text-secondary">Время указывается по Москве. Talk Club подключается к расписанию каждого участника отдельно.</span>';
        $('#lessonGroupSelect')?.addEventListener('change', () => renderLessonMembers(snapshot));
        scheduleForm.addEventListener('submit', async event => {
          event.preventDefault();
          const submit = scheduleForm.querySelector('[type="submit"]');
          submit.disabled = true;
          try {
            const result = await repository.scheduleGroupLesson({
              groupId: $('#lessonGroupSelect').value,
              topic: $('#lessonTopic').value,
              lessonDateTime: $('#lessonDateTime').value,
              durationMinutes: $('#lessonDuration').value
            });
            const groupName = result.group.name || 'Группа';
            scheduleForm.reset();
            snapshot = await repository.loadSnapshot();
            render(snapshot);
            show(`Занятие «${result.lessons[0]?.topic || $('#lessonTopic').value || 'группы'}» добавлено в расписание ${result.members.length} участников группы «${groupName}».`);
          } catch (error) { show(error.message || 'Не удалось назначить занятие группе.', true); }
          finally { renderLessonMembers(snapshot); }
        });
      }
      $('main table tbody')?.addEventListener('click', event => {
        if (event.target.closest('button') && !event.target.closest('[data-copy-group],[data-edit-group]')) show('Это действие пока отключено: удаление группы затрагивает связанные записи и требует проверки.', true);
      });
    } catch (error) {
      document.documentElement.classList.remove('groups-live-pending');
      if (main) main.querySelectorAll(':scope > *:not(#group-preview-feedback)').forEach(element => { element.hidden = true; });
      const tbody = $('main table tbody');
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="py-10 px-4 text-center text-rose-700">Не удалось загрузить группы CRM. Проверьте вход администратора и обновите страницу.</td></tr>';
      setStatus('CRM недоступна', false);
      show(error.message || 'Не удалось подключиться к CRM.', true);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})(window);
