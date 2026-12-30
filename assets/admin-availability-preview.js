/* Keep this visual-only preview explicit: no records or messages are changed. */
(function (root) {
  'use strict';

  const previewNotice = message => root.showNoticeToast?.(message);
  const notConnected = action => previewNotice(`${action} пока недоступно на этой странице.`);
  const closeModal = id => {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.add('hidden', 'opacity-0', 'pointer-events-none');
    modal.setAttribute('aria-hidden', 'true');
  };

  const dispatchAction = (name, fallback, payload) => {
    const handler = root.YORK_ADMIN_AVAILABILITY_ACTIONS?.[name];
    if (typeof handler !== 'function') return notConnected(fallback);
    return Promise.resolve(handler(payload)).catch(error => {
      previewNotice(`${fallback} не выполнено: ${error?.message || error}`);
    });
  };
  root.triggerTgReminderAll = () => dispatchAction('requestAll', 'Запрос графика в Telegram');
  root.pingTeacher = name => dispatchAction('requestTeacher', 'Напоминание учителю', { name });
  root.openChat = name => dispatchAction('openChat', 'Переход в Telegram', { name });
  root.assignLessonAction = type => dispatchAction('slotAction', 'Изменение слота', { type });
  root.showSavedToast = () => notConnected('Сохранение настроек');
  root.closeAddTeacherModal = () => closeModal('addTeacherModal');
  root.closeEditTeacherModal = () => closeModal('editTeacherModal');
  root.closeRatesRegulationModal = () => closeModal('ratesRegulationModal');
  root.handleAddTeacherSubmit = event => {
    event?.preventDefault();
    notConnected('Добавление преподавателя');
  };
  root.handleEditTeacherSubmit = event => {
    event?.preventDefault();
    notConnected('Изменение данных преподавателя');
  };
  root.saveRatesRegulation = () => notConnected('Сохранение ставок и регламента');

})(window);
