(() => {
  const pages = [
    ['overview','space_dashboard','Сводка'], ['finances','payments','Финансы'],
    ['reports','assessment','Отчёты'], ['notifications','notifications','Рассылки'],
    ['students','school','Ученики'], ['leveltest','quiz','Тест на уровень'], ['groups','groups','Группы'],
    ['teachers','badge','Учителя'], ['schedule','calendar_today','Расписание'],
    ['availability','event_available','Занятость'], ['applications','inbox','Заявки'],
    ['talk-club','forum','Talk Club']
  ];
  const sidebar = document.createElement('aside');
  sidebar.className = 'york-draft-sidebar';
  const current = location.pathname.split('/').pop();
  if (pages.some(([slug]) => current === 'admin-' + slug + '-redesign-preview.html')) {
    document.documentElement.classList.add('york-checking-access');
    const guard = document.createElement('style');
    guard.textContent = '.york-checking-access main { display:none !important }';
    document.head.append(guard);
  }
  const testDatabase = new URLSearchParams(location.search).get('db') === 'test';
  document.addEventListener('click', event => {
    if (!testDatabase) return;
    const anchor = event.target?.closest?.('a[href]');
    if (!anchor) return;
    let destination;
    try { destination = new URL(anchor.href, location.href); } catch { return; }
    if (destination.origin !== location.origin
      || !/\/admin-[a-z0-9-]+-redesign-preview\.html$/i.test(destination.pathname)
      || destination.searchParams.has('db')) return;
    destination.searchParams.set('db', 'test');
    anchor.href = destination.href;
  }, true);
  function link(href, icon, label) {
    const active = current === href ? ' aria-current="page"' : '';
    if (testDatabase) href = href.replace(/\.html(?=#|$)/, '.html?db=test');
    return `<a href="${href}" title="${label}"${active}><span class="material-symbols-outlined" aria-hidden="true">${icon}</span><span>${label}</span></a>`;
  }
  sidebar.innerHTML = `<div class="york-side-brand"><b>Y!</b><span>YORK! CRM<small>Command OS v2.4</small></span></div>
    <nav aria-label="Разделы админки">${pages.map(([page, icon, label]) => link('admin-'+page+'-redesign-preview.html', icon, label)).join('')}</nav>
    <nav aria-label="Быстрые действия">${link('admin-schedule-redesign-preview.html#trial-form','add_circle','Назначить пробный')}${link('admin-reports-redesign-preview.html#regular-report-list','download','Выгрузка отчётов')}</nav>`;
  document.currentScript.replaceWith(sidebar);
})();
