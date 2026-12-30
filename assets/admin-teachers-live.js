/* Live teacher registry. Reads existing CRM fields and only saves supported profile fields. */
(function (root) {
  'use strict';

  const byId = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let client, repository, snapshot, statusNode;

  function setStatus(message, isError = false) {
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.state = isError ? 'error' : 'ok';
    statusNode.classList.toggle('text-rose-700', isError);
  }

  function initials(name) {
    return String(name || '').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toLocaleUpperCase('ru') || 'У';
  }

  function safeHttps(value) {
    try { const url = new URL(value); return url.protocol === 'https:' ? url.href : ''; }
    catch { return ''; }
  }

  function teacherRow(teacher) {
    const stats = snapshot.assignments[teacher.id] || { students: 0 };
    const call = safeHttps(teacher.meeting_url), backup = safeHttps(teacher.backup_meeting_url);
    const rates = ['rate_solo', 'rate_crew'].map(key => {
      const custom = Number(teacher[key]) > 0;
      const rate = custom ? teacher[key] : snapshot.defaultRates?.[key];
      return Number(rate) > 0 ? Number(rate).toLocaleString('ru-RU') + ' ₽' + (custom ? '' : ' (база)') : '—';
    });
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-white/70 transition-colors group';
    tr.innerHTML = `<td class="py-4 pl-6 pr-4"><div class="flex items-center gap-3"><div class="w-9 h-9 rounded-xl bg-neutral-100 text-neutral-700 font-display font-bold text-[13px] flex items-center justify-center shrink-0">${escapeHtml(initials(teacher.full_name))}</div><div><div class="font-bold text-[13px] text-brand-carbon"><strong class="york-person-name">${escapeHtml(teacher.full_name)}</strong></div><div class="text-[12px] text-neutral-400">Преподаватель</div></div></div></td><td class="py-4 px-4 text-center"><span class="inline-flex items-center justify-center px-2.5 py-1 rounded-xl bg-neutral-100 text-brand-carbon font-medium text-[13px]">${stats.students}</span></td><td class="py-4 px-4">${call ? `<a class="text-neutral-700 underline underline-offset-4 decoration-neutral-300 whitespace-nowrap" href="${escapeHtml(call)}" target="_blank" rel="noopener noreferrer">Ссылка</a>` : '<span class="text-neutral-400">Не задана</span>'}</td><td class="py-4 px-4">${backup ? `<a class="text-neutral-700 underline underline-offset-4 decoration-neutral-300 whitespace-nowrap" href="${escapeHtml(backup)}" target="_blank" rel="noopener noreferrer">Запасная</a>` : '<span class="text-neutral-400">Не задана</span>'}</td><td class="py-4 px-4 text-neutral-600 whitespace-nowrap">${rates.map(escapeHtml).join(' / ')}</td><td class="py-4 pr-6 pl-4 text-right"><button data-edit-teacher="${escapeHtml(teacher.id)}" data-york-action="secondary" class="rounded-full border border-neutral-200 bg-white px-3.5 py-1.5 text-[13px]">Изменить</button></td>`;
    tr.querySelector('[data-edit-teacher]')?.addEventListener('click', () => openEdit(teacher));
    return tr;
  }

  function render() {
    if (!snapshot) return;
    const teachers = [...snapshot.teachers].sort((a, b) => (snapshot.assignments[b.id]?.students || 0) - (snapshot.assignments[a.id]?.students || 0));
    const body = byId('teachers-live-list');
    if (body) body.replaceChildren(...teachers.map(teacherRow));
    const activeStudents = snapshot.totals.assignedActiveStudents;
    const teachersWithRates = teachers.filter(teacher => Number(teacher.rate_solo) > 0 || Number(teacher.rate_crew) > 0).length;
    const links = teachers.filter(teacher => safeHttps(teacher.meeting_url)).length;
    const set = (id, value) => { if (byId(id)) byId(id).textContent = value; };
    set('teachers-kpi-total', `${teachers.length} чел.`);
    set('teachers-kpi-students', `${activeStudents} учеников`);
    set('teachers-kpi-load', teachers.length ? `В среднем ${(activeStudents / teachers.length).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} на учителя` : 'Нет преподавателей');
    set('teachers-kpi-rates', `${teachersWithRates} / ${teachers.length}`);
    set('teachers-kpi-rates-note', 'Указаны индивидуальные ставки');
    set('teachers-kpi-online', `${links} / ${teachers.length}`);
    set('teachers-kpi-links-note', 'ссылок на созвон заполнено');
    set('teachers-table-count', `${teachers.length} в базе`);
    if (snapshot.defaultRates) {
      if (byId('defaultRateSolo')) byId('defaultRateSolo').value = String(snapshot.defaultRates.rate_solo);
      if (byId('defaultRateCrew')) byId('defaultRateCrew').value = String(snapshot.defaultRates.rate_crew);
    }
    const rateStartLabel = [...document.querySelectorAll('#ratesRegulationModal span')]
      .find(node => node.textContent.trim() === 'Действует с 01.09.2024');
    if (rateStartLabel) rateStartLabel.textContent = snapshot.sharedRatesAvailable ? 'Общие ставки из CRM' : 'Общие ставки недоступны';
    const rateModalIntro = document.querySelector('#ratesRegulationModal .border-b p');
    if (rateModalIntro) rateModalIntro.textContent = 'Общие ставки для расчёта выплат. Индивидуальные ставки в профиле преподавателя имеют приоритет; Talk Club считается по CREW.';
    const bonusHeading = [...document.querySelectorAll('#ratesRegulationModal .space-y-3 > span')]
      .find(node => node.textContent.trim() === 'Повышающие коэффициенты и надбавки');
    const bonusSection = bonusHeading?.parentElement;
    if (bonusSection) bonusSection.innerHTML = '<span class="text-[12px] font-bold uppercase tracking-wider text-neutral-500">Доплаты и премии</span><p class="rounded-2xl border border-neutral-200 bg-neutral-50/70 p-3 text-[13px] text-neutral-600">Доплаты и премии пока не настроены в CRM и не участвуют в расчёте выплат.</p>';
    const badge = byId('teachers-live-status');
    if (badge) { badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> CRM подключена'; badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[13px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-100'; }
  }

  function randomCredential(length) {
    if (!root.crypto?.getRandomValues) throw new Error('Браузер не поддерживает безопасную генерацию временных доступов.');
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const bytes = root.crypto.getRandomValues(new Uint8Array(length));
    return Array.from(bytes, byte => chars[byte % chars.length]).join('');
  }

  async function refresh() {
    snapshot = await repository.loadSnapshot();
    render();
  }

  function openEdit(teacher) {
    document.getElementById('teacher-live-edit-dialog')?.remove();
    const dialog = document.createElement('dialog');
    dialog.id = 'teacher-live-edit-dialog'; dialog.className = 'w-[min(560px,94vw)] rounded-3xl border border-neutral-200 bg-white p-6 shadow-2xl';
    dialog.innerHTML = `<form class="space-y-4"><div><h2 class="font-unbounded text-[20px] font-bold">Редактировать учителя</h2><p class="mt-1 text-[13px] text-neutral-500">Сохраняются только поля профиля, существующие в CRM.</p></div><label class="block text-[13px]">ФИО<input name="full_name" required class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(teacher.full_name)}"></label><label class="block text-[13px]">Основная ссылка<input name="meeting_url" type="url" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(teacher.meeting_url || '')}" placeholder="https://..."></label><label class="block text-[13px]">Запасная ссылка<input name="backup_meeting_url" type="url" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(teacher.backup_meeting_url || '')}" placeholder="https://..."></label><div class="grid grid-cols-2 gap-3"><label class="block text-[13px]">SOLO, ₽/ч<input name="rate_solo" type="number" min="0" step="1" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(teacher.rate_solo ?? '')}"></label><label class="block text-[13px]">CREW, ₽/ч<input name="rate_crew" type="number" min="0" step="1" class="mt-1 w-full rounded-xl border border-neutral-200 bg-white p-3" value="${escapeHtml(teacher.rate_crew ?? '')}"></label></div><p role="status" class="min-h-5 text-[13px] text-rose-700"></p><div class="flex justify-end gap-2"><button type="button" data-cancel class="rounded-full border border-neutral-200 px-4 py-2 text-[13px]">Отмена</button><button type="submit" class="rounded-full bg-neutral-900 px-5 py-2 text-[13px] font-semibold text-white">Сохранить</button></div></form>`;
    dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
    dialog.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault(); const button = dialog.querySelector('[type="submit"]'); const status = dialog.querySelector('[role="status"]'); button.disabled = true;
      try {
        const values = Object.fromEntries(new FormData(event.currentTarget));
        await repository.updateTeacher(teacher.id, values);
        await refresh(); dialog.close(); setStatus(`Профиль «${values.full_name.trim()}» обновлён в CRM.`);
      } catch (error) { status.textContent = error.message || 'Не удалось сохранить профиль.'; }
      finally { button.disabled = false; }
    });
    document.body.append(dialog); dialog.showModal();
  }

  async function createTeacher(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const result = byId('teacher-create-result');
    const save = form.querySelector('[type="submit"]');
    const fullName = byId('newTeacherName')?.value.trim();
    const meetingUrl = safeHttps(byId('newTeacherCallLink')?.value.trim());
    const backupUrl = safeHttps(byId('newTeacherBackupLink')?.value.trim());
    if (!fullName || !meetingUrl) return setStatus('Укажите ФИО и основную HTTPS-ссылку на созвон.', true);
    if (!client) return setStatus('Сначала войдите под администратором.', true);
    save.disabled = true;
    if (result) { result.classList.remove('hidden'); result.textContent = 'Создаём профиль преподавателя…'; }
    let createdId = null;
    let email = '', password = '';
    try {
      email = `teach${randomCredential(10).toLocaleLowerCase('en-US')}@weyork.internal`;
      password = randomCredential(14);
      const { data, error } = await client.functions.invoke('smart-endpoint', { body: { email, password, full_name: fullName, role: 'teacher', meeting_url: meetingUrl } });
      if (error || data?.error || !data?.id) throw new Error(data?.error || error?.message || 'Сервис не вернул ID созданного профиля.');
      createdId = data.id;
      try {
        await repository.updateTeacher(createdId, { full_name: fullName, meeting_url: meetingUrl, backup_meeting_url: backupUrl || null, rate_solo: byId('newTeacherRateSolo')?.value || null, rate_crew: byId('newTeacherRateCrew')?.value || null });
      } catch (error) {
        await refresh();
        throw new Error(`Профиль уже создан, но настройки не сохранились: ${error.message}. Откройте «Изменить» в реестре.`);
      }
      await refresh();
      if (result) result.innerHTML = `Профиль преподавателя создан.<br>Логин: <strong>${escapeHtml(email)}</strong><br>Временный пароль: <strong>${escapeHtml(password)}</strong><br>Сохраните данные и передайте их преподавателю вручную.`;
      setStatus(`Профиль «${fullName}» создан в CRM.`);
    } catch (error) {
      if (result) {
        result.classList.remove('hidden');
        result.innerHTML = createdId
          ? `Учётная запись создана, но настройка профиля не завершена: ${escapeHtml(error.message || 'ошибка CRM')}<br>Логин: <strong>${escapeHtml(email)}</strong><br>Временный пароль: <strong>${escapeHtml(password)}</strong><br>Сохраните доступы и настройте профиль в реестре.`
          : escapeHtml(error.message || 'Не удалось создать профиль.');
      }
      setStatus(createdId ? 'Учётная запись создана; проверьте сообщение в форме и завершите настройку профиля.' : (error.message || 'Не удалось создать профиль.'), true);
      if (createdId) await refresh().catch(() => {});
    } finally { save.disabled = false; }
  }

  async function start() {
    const main = document.querySelector('main'); if (!main) return;
    statusNode = document.createElement('div'); statusNode.className = 'rounded-2xl border border-neutral-200 bg-white/80 px-4 py-3 text-[13px] text-neutral-600'; statusNode.setAttribute('role', 'status'); main.prepend(statusNode);
    const body = byId('teachers-live-list'); body?.replaceChildren();
    try {
      ({ client } = await root.YORK_ADMIN_SESSION.requireAdmin());
      repository = root.YORK_TEACHERS_DATA.createRepository(client);
      await refresh(); setStatus('Показываются профили и ставки из CRM.');
    } catch (error) {
      setStatus(error.message || 'Не удалось загрузить преподавателей из CRM.', true);
      if (byId('teachers-live-status')) byId('teachers-live-status').textContent = 'CRM недоступна';
      const count = byId('teachers-table-count'); if (count) count.textContent = 'Нет данных';
    }
    const addForm = byId('addTeacherForm');
    if (addForm) {
      addForm.removeAttribute('onsubmit');
      const unsupported = [byId('newTeacherSpecialty')?.closest('.space-y-1\.5'), byId('newTeacherTelegram')?.closest('.grid'), byId('newTeacherActive')?.closest('.flex.items-center')];
      unsupported.filter(Boolean).forEach(node => node.remove());
      const result = document.createElement('p'); result.id = 'teacher-create-result'; result.className = 'hidden rounded-2xl border border-neutral-200 bg-neutral-50 p-3 text-[13px] text-neutral-700'; addForm.prepend(result);
      addForm.addEventListener('submit', createTeacher);
    }
    byId('teachers-rates-info')?.addEventListener('click', () => {
      if (!snapshot?.sharedRatesAvailable) return setStatus('Общие ставки не удалось загрузить из pricing_settings.', true);
      root.openRatesRegulationModal?.();
    });
    const saveRatesButton = [...document.querySelectorAll('#ratesRegulationModal button')]
      .find(button => button.getAttribute('onclick') === 'saveRatesRegulation()');
    if (saveRatesButton) {
      saveRatesButton.textContent = 'Сохранить общие ставки';
      saveRatesButton.removeAttribute('onclick');
      saveRatesButton.addEventListener('click', async () => {
        saveRatesButton.disabled = true;
        try {
          await repository.updateDefaultRates({
            rate_solo: byId('defaultRateSolo')?.value,
            rate_crew: byId('defaultRateCrew')?.value
          });
          await refresh();
          root.closeRatesRegulationModal?.();
          setStatus('Общие ставки сохранены в CRM. Индивидуальные ставки преподавателей не изменялись.');
        } catch (error) {
          setStatus(error.message || 'Не удалось сохранить общие ставки.', true);
          root.showToast?.(error.message || 'Не удалось сохранить общие ставки.');
        } finally { saveRatesButton.disabled = false; }
      });
    }
  }

  start();
})(window);
