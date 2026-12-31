/* Campaign editor for student cabinet and Telegram notifications. */
(function (root) {
  'use strict';

  const params = new URLSearchParams(root.location.search);
  const environment = params.get('db') === 'test' ? 'test' : 'production';
  const crm = environment === 'test' ? 'Тестовая CRM' : 'Рабочая CRM';

  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let repo, profiles = [], drafts = [], currentDraftId = null;
  const liveActionButtons = [];
  let selectedIds = new Set();
  let draftSearch = '';
  let telegramAvailable = false;
  let telegramProfileIds = new Set();
  const channelInputs = () => $$('input[name="notification-channel"]');
  const selectedChannels = () => channelInputs().filter(input => input.checked).map(input => input.value);

  function status(message, error = false) {
    const node = $('#notification-preview-status');
    if (!node) return;
    node.textContent = message;
    node.classList.remove('hidden');
    node.classList.toggle('text-rose-700', error);
    node.classList.toggle('text-neutral-600', !error);
  }

  function updateRecipientCount() {
    const node = $('#recipient-count');
    if (node) node.textContent = `Выбрано: ${selectedIds.size}`;
    const telegramCount = [...selectedIds].filter(id => telegramProfileIds.has(id)).length;
    $('#notification-telegram-status').textContent = telegramAvailable
      ? `У выбранных учеников Telegram подключён: ${telegramCount} из ${selectedIds.size}.`
      : 'Отправка в Telegram недоступна в этой среде. Предпросмотр доступен.';
    const channels = selectedChannels();
    $('#publish-campaign').textContent = channels.includes('telegram') ? 'Отправить рассылку' : 'Опубликовать в кабинете';
  }

  function renderRecipients(filter = $('#notification-recipient-search')?.value || '') {
    const box = $('#selected-notification-recipients');
    if (!box) return;
    const query = filter.trim().toLocaleLowerCase('ru');
    if (!$('#notification-recipient-search', box)) {
      box.innerHTML = `<div class="w-full"><input id="notification-recipient-search" type="search" placeholder="Найти ученика" class="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-[13px]" aria-label="Поиск учеников"><div id="notification-recipient-options" class="mt-2 grid max-h-56 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2"></div></div>`;
      $('#notification-recipient-search', box).addEventListener('input', event => renderRecipients(event.target.value));
    }
    const options = $('#notification-recipient-options');
    const visible = profiles.filter(person => person.name.toLocaleLowerCase('ru').includes(query));
    options.innerHTML = visible.map(person => `<label class="flex cursor-pointer items-center gap-2 rounded-xl bg-white/80 px-3 py-2 text-[13px] hover:bg-white"><input type="checkbox" value="${escapeHtml(person.id)}" ${selectedIds.has(person.id) ? 'checked' : ''} class="rounded border-neutral-300 text-neutral-900 focus:ring-brand-lime"><span class="min-w-0 flex-1 truncate">${escapeHtml(person.name)}</span><span class="text-[12px] text-neutral-500">${telegramAvailable ? (telegramProfileIds.has(person.id) ? 'Telegram' : 'Без Telegram') : 'Ученик'}</span></label>`).join('') || '<p class="px-2 py-3 text-[13px] text-neutral-500">Ученики не найдены.</p>';
    $$('#notification-recipient-options input[type="checkbox"]').forEach(input => input.addEventListener('change', () => {
      input.checked ? selectedIds.add(input.value) : selectedIds.delete(input.value);
      updateRecipientCount();
    }));
    updateRecipientCount();
  }

  function renderDrafts() {
    const panel = $('#notification-live-drafts');
    if (!panel) return;
    const visibleDrafts = drafts.filter(draft => `${draft.title} ${draft.body}`.toLocaleLowerCase('ru').includes(draftSearch));
    panel.innerHTML = visibleDrafts.length ? visibleDrafts.map(draft => {
      const count = Array.isArray(draft.audience?.profile_ids) ? draft.audience.profile_ids.length : 0;
      const date = new Date(draft.updated_at || draft.created_at).toLocaleString('ru-RU');
      const isDraft = draft.status === 'draft';
      const deliveries = [draft.cabinet_count && `Кабинет: ${draft.cabinet_count}`,
        draft.telegram_count && `Передано в очередь Telegram: ${draft.telegram_count}`].filter(Boolean).join(' · ');
      const description = isDraft ? `Черновик · ${count} получ. · ${escapeHtml(date)}`
        : `${deliveries || 'Опубликовано'} · ${escapeHtml(date)}`;
      const actions = isDraft
        ? `<div class="flex shrink-0 gap-2"><button type="button" data-draft-load="${escapeHtml(draft.id)}" class="rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-[13px]">Открыть</button><button type="button" data-draft-delete="${escapeHtml(draft.id)}" class="rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-[13px]">Удалить</button></div>`
        : '';
      return `<article class="flex flex-col gap-2 rounded-2xl border border-neutral-200 bg-white/80 p-4 sm:flex-row sm:items-center sm:justify-between"><div class="min-w-0"><h3 class="truncate text-[15px] font-semibold">${escapeHtml(draft.title)}</h3><p class="mt-1 text-[13px] text-neutral-500">${description}</p></div>${actions}</article>`;
    }).join('') : `<p class="rounded-2xl bg-neutral-50 p-4 text-[13px] text-neutral-500">${draftSearch ? 'По запросу ничего не найдено.' : 'Пока нет черновиков или опубликованных уведомлений.'}</p>`;
    $$('[data-draft-load]', panel).forEach(button => button.addEventListener('click', () => loadDraft(button.dataset.draftLoad)));
    $$('[data-draft-delete]', panel).forEach(button => button.addEventListener('click', () => removeDraft(button.dataset.draftDelete)));
  }

  async function refreshDrafts() {
    drafts = await repo.listCampaigns();
    renderDrafts();
    const badge = $('#campaign-summary');
    if (badge) badge.textContent = `Черновики · ${drafts.filter(campaign => campaign.status === 'draft').length} · ${drafts.filter(campaign => campaign.status === 'sent').length} опубликовано · ${crm}`;
  }

  async function persistDraft() {
    const draft = await repo.saveDraft({ id: currentDraftId, title: $('#msg-subject')?.value, body: $('#msg-body')?.value, profileIds: [...selectedIds], channels: selectedChannels() });
    currentDraftId = draft.id;
    return draft;
  }

  async function saveDraft() {
    try {
      await persistDraft();
      await showOutcome('Черновик сохранён в CRM. Сообщение не отправлялось.');
    } catch (error) { status(`Не удалось сохранить черновик: ${error.message}`, true); }
  }

  async function publishCampaign() {
    try {
      if (!selectedIds.size) throw new Error('Выберите хотя бы одного ученика.');
      const names = profiles.filter(person => selectedIds.has(person.id)).map(person => person.name);
      if (names.length !== selectedIds.size) throw new Error('Состав получателей изменился. Обновите страницу.');
      const title = $('#msg-subject').value.trim(), body = $('#msg-body').value.trim();
      if (!title || !body) throw new Error('Заполните тему и текст.');
      if (/\{[^{}]+\}/.test(title + '\n' + body)) throw new Error('Замените теги в фигурных скобках в теме и тексте.');
      const channels = selectedChannels();
      if (!channels.length) throw new Error('Выберите канал доставки.');
      if (channels.includes('telegram')) {
        if (!telegramAvailable) throw new Error('Telegram недоступен в этой среде.');
        if ([...selectedIds].some(id => !telegramProfileIds.has(id))) {
          throw new Error('У части выбранных учеников Telegram не подключён. Измените список получателей или отключите этот канал.');
        }
        if ([...(`${title}\n\n${body}`)].length > 4096) {
          throw new Error('Тема и текст вместе должны содержать не больше 4096 символов для Telegram.');
        }
      }
      const destinations = channels.map(channel => channel === 'cabinet' ? 'Кабинет ученика' : 'Telegram').join(', ');
      if (!root.confirm([crm, `Отправить ${names.length} получателям? Каналы: ${destinations}`, names.join(', '), title, body].join('\n\n'))) return;
      const draft = await persistDraft();
      const result = await repo.publishDraft(draft.id);
      clearEditor();
      const cabinetCount = result.cabinet_count ?? result.recipient_count;
      const outcomes = [cabinetCount && `Опубликовано в кабинетах: ${cabinetCount}.`,
        result.telegram_count && `Передано в очередь Telegram: ${result.telegram_count}.`].filter(Boolean);
      const message = result.already_published
        ? 'Рассылка уже опубликована. Повторная отправка не запускалась.'
        : outcomes.join(' ');
      await showOutcome(message);
    } catch (error) { status(`Не удалось опубликовать уведомление: ${error.message}`, true); }
  }

  async function loadDraft(id) {
    const draft = drafts.find(item => item.id === id);
    if (!draft) return status('Черновик не найден. Обновите список.', true);
    currentDraftId = draft.id;
    $('#msg-subject').value = draft.title;
    $('#msg-body').value = draft.body;
    $('#msg-body').dispatchEvent(new Event('input'));
    const savedIds = draft.audience?.profile_ids || [];
    channelInputs().forEach(input => { input.checked = (draft.channels || ['cabinet']).includes(input.value); });
    selectedIds = new Set(profiles.filter(person => savedIds.includes(person.id)).map(person => person.id));
    $('#notification-recipient-search').value = '';
    renderRecipients();
    if (selectedIds.size !== savedIds.length) status('Часть учеников больше недоступна. Проверьте получателей.', true);
    else status('Черновик загружен для редактирования.');
    $('#msg-subject').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function removeDraft(id) {
    if (!root.confirm('Удалить черновик из CRM?')) return;
    try {
      await repo.deleteDraft(id);
      if (currentDraftId === id) clearEditor();
      await showOutcome('Черновик удалён.');
    } catch (error) { status(`Не удалось удалить черновик: ${error.message}`, true); }
  }

  async function showOutcome(message) {
    try { await refreshDrafts(); status(message); }
    catch { status(message + ' Журнал не обновился. Перезагрузите страницу.', true); }
  }

  function clearEditor() {
    currentDraftId = null;
    selectedIds.clear();
    channelInputs().forEach(input => { input.checked = input.value === 'cabinet'; });
    $('#notification-recipient-search').value = $('#msg-subject').value = $('#msg-body').value = '';
    $('#msg-body').dispatchEvent(new Event('input'));
    renderRecipients();
  }

  function setupLiveView() {
    const home = $('main a[href^="admin-overview"]');
    if (home) home.search = '?db=' + environment;
    channelInputs().forEach(input => input.addEventListener('change', updateRecipientCount));
    renderRecipients();
    const create = $('#new-campaign');
    create.addEventListener('click', () => {
      if (($('#msg-subject').value || $('#msg-body').value || selectedIds.size) &&
          !root.confirm('Начать новую рассылку? Несохранённые изменения будут потеряны.')) return;
      clearEditor();
      $('#msg-subject').focus();
      status('Новая рассылка');
    });
    liveActionButtons.push(create, $('#save-campaign'), $('#publish-campaign'));
    let busy = false;
    function run(action) {
      return async (...args) => {
        if (busy) return;
        busy = true;
        const main = $('main');
        main.inert = true;
        try { await action(...args); }
        finally { main.inert = false; busy = false; }
      };
    }
    $('#save-campaign').addEventListener('click', run(saveDraft));
    $('#publish-campaign').addEventListener('click', run(publishCampaign));
    const headerSearch = $$('header input[type="text"]').find(input => input.placeholder?.includes('рассылкам'));
    if (headerSearch) {
      const replacement = headerSearch.cloneNode(true);
      replacement.placeholder = 'Поиск по уведомлениям';
      replacement.setAttribute('aria-label', 'Поиск по черновикам и опубликованным уведомлениям');
      replacement.addEventListener('input', () => {
        draftSearch = replacement.value.trim().toLocaleLowerCase('ru');
        renderDrafts();
      });
      headerSearch.replaceWith(replacement);
    }
  }

  async function init() {
    setupLiveView();
    try {
      const session = await root.YORK_ADMIN_SESSION.requireAdmin();
      if (session.environment !== environment) throw new Error('Среда входа не совпадает с выбранной базой.');
      repo = root.YORK_NOTIFICATIONS_DATA.createRepository(session.client, session.user.id);
      profiles = await repo.loadAddressBook();
      try {
        const telegram = await repo.loadTelegramAudience();
        telegramAvailable = telegram.available;
        telegramProfileIds = new Set(telegram.profileIds);
      } catch {
        telegramAvailable = false;
      }
      $('input[name="notification-channel"][value="telegram"]').disabled = !telegramAvailable;
      renderRecipients();
      await refreshDrafts();
      liveActionButtons.forEach(button => { button.disabled = false; });
      status(`${crm} подключена. Доступно учеников: ${profiles.length}.`);
    } catch (error) {
      liveActionButtons.forEach(button => {
        button.disabled = true;
        button.setAttribute('aria-disabled', 'true');
        button.title = 'Войдите в CRM, чтобы управлять уведомлениями.';
        button.classList.add('cursor-not-allowed', 'opacity-50');
      });
      $('#campaign-summary').textContent = crm + ' недоступна';
      status(`Не удалось подключиться к CRM: ${error.message}`, true);
      const composer = $('#selected-notification-recipients');
      if (composer) composer.innerHTML = '<p class="text-[13px] text-rose-700">Список не загружен. Черновики недоступны, пока не подтвердится вход администратора.</p>';
    }
  }

  init();
})(window);
