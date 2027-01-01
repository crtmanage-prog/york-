/* Authenticated school reports. */
(function (root) {
  'use strict';
  const params = new URLSearchParams(root.location.search);
  const environment = params.get('db') === 'test' ? 'test' : 'production';
  const crm = environment === 'test' ? 'Тестовая CRM' : 'Рабочая CRM';

  const formatter = new Intl.NumberFormat('ru-RU');
  const monthFormatter = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' });
  let snapshot = null;
  let selectedPeriod = 'month';
  let isUpdating = false;

  function getMoscowYearMonth() {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
    const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return { year: Number(values.year), month: Number(values.month) };
  }

  function rangeFor(period) {
    const { year: currentYear, month: currentMonth } = getMoscowYearMonth();
    let year = currentYear, month = currentMonth, startMonth = currentMonth, endMonth = currentMonth;
    if (period === 'previous') {
      month -= 1;
      if (month < 1) { year -= 1; month = 12; }
      startMonth = endMonth = month;
    } else if (period === 'quarter') {
      startMonth = Math.floor((currentMonth - 1) / 3) * 3 + 1;
      endMonth = startMonth + 2;
    } else if (period === 'year') {
      startMonth = 1; endMonth = 12;
    }
    const dateKey = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const endYear = year + (endMonth > 12 ? 1 : 0);
    const normalizedEndMonth = ((endMonth - 1) % 12) + 1;
    const normalizedStartYear = year + (startMonth > 12 ? 1 : 0);
    const normalizedStartMonth = ((startMonth - 1) % 12) + 1;
    const lastDay = new Date(Date.UTC(endYear, normalizedEndMonth, 0)).getUTCDate();
    const from = dateKey(normalizedStartYear, normalizedStartMonth, 1);
    const to = dateKey(endYear, normalizedEndMonth, lastDay);
    const labelDate = new Date(Date.UTC(normalizedStartYear, normalizedStartMonth - 1, 15, 12));
    let label = monthFormatter.format(labelDate);
    if (period === 'previous') label = `Предыдущий месяц · ${label}`;
    if (period === 'quarter') label = `Квартал ${Math.floor((currentMonth - 1) / 3) + 1} · ${currentYear}`;
    if (period === 'year') label = `Год ${currentYear}`;
    return { startDate: from, endDate: to, label };
  }

  function findCard(label) {
    const node = [...document.querySelectorAll('main span, main div')]
      .find(item => item.children.length === 0 && item.textContent.trim().toLocaleUpperCase('ru-RU') === label);
    if (!node) return null;
    let card = node;
    while (card && card !== document.querySelector('main') && !card.classList.contains('rounded-3xl')) card = card.parentElement;
    return card && card !== document.querySelector('main') ? card : null;
  }

  function renderCard(label, newLabel, value, detail) {
    const card = findCard(label) || findCard(({ 'RETENTION & LTV': 'ЗАНЯТИЯ', 'СТОИМОСТЬ ЛИДА': 'АКТИВНЫЕ УЧЕНИКИ' })[label]);
    if (!card) return false;
    const title = [...card.querySelectorAll('span')].find(node => [label, newLabel].includes(node.textContent.trim().toLocaleUpperCase('ru-RU')));
    const metric = card.querySelector('.font-display');
    if (title) title.textContent = newLabel;
    if (metric) metric.textContent = value;
    const subline = metric?.nextElementSibling;
    if (subline) subline.textContent = detail;
    return true;
  }

  function setTopPeriodLabels() {
    const { year, month } = getMoscowYearMonth();
    const previous = new Date(Date.UTC(year, month - 2, 15, 12));
    const current = new Date(Date.UTC(year, month - 1, 15, 12));
    const buttons = [...document.querySelectorAll('main button[data-report-period]')];
    const definitions = [
      { period: 'month', text: monthFormatter.format(current) },
      { period: 'previous', text: monthFormatter.format(previous) },
      { period: 'quarter', text: `Квартал ${Math.floor((month - 1) / 3) + 1}` },
      { period: 'year', text: `Год ${year}` }
    ];
    buttons.forEach((button, index) => {
      const item = definitions[index];
      if (!item) return;
      button.textContent = item.text;
      button.dataset.reportPeriod = item.period;
      button.setAttribute('aria-pressed', String(item.period === selectedPeriod));
      button.classList.toggle('bg-neutral-900', item.period === selectedPeriod);
      button.classList.toggle('text-white', item.period === selectedPeriod);
      button.classList.toggle('text-neutral-500', item.period !== selectedPeriod);
    });
  }

  function setStatus(message, tone = 'info') {
    const target = document.querySelector('[data-reports-live-status]');
    if (!target) return;
    target.textContent = message;
    target.classList.remove('bg-amber-50', 'text-amber-800', 'bg-emerald-50', 'text-emerald-800', 'bg-rose-50', 'text-rose-800');
    target.classList.add('inline-flex', 'items-center', 'gap-2', 'rounded-full', 'px-3', 'py-1', 'text-[12px]');
    if (tone === 'success') target.classList.add('bg-emerald-50', 'text-emerald-800');
    else if (tone === 'error') target.classList.add('bg-rose-50', 'text-rose-800');
    else target.classList.add('bg-amber-50', 'text-amber-800');
  }

  function detailRows(summary) {
    const trial = summary.trialConversion;
    return [
      ['Проведено обычных занятий', summary.completedLessons],
      ['Оплачиваемые отмены', summary.paidCancellations],
      ['Проведено пробных', trial.completedTrials, 'trials'],
      ['Подтверждённые покупки после пробного', trial.paidConversions, 'trials'],
      ['Конверсия пробных, %', trial.percent ?? (trial.completedTrials ? 'Не все итоги подтверждены' : 'Нет пробных'), 'trials'],
      ['Активные ученики на сегодня', summary.activeStudents],
      ['Преподаватели на сегодня', summary.teachers]
    ];
  }
  function renderPeriod() {
    if (!snapshot || isUpdating) return;
    const range = rangeFor(selectedPeriod);
    window.currentExportPeriod = range.label;
    const summary = snapshot.calculatePeriod({ startDate: range.startDate, endDate: range.endDate });
    const currency = value => value == null ? '—' : `${formatter.format(value)} ₽`;
    renderCard('ВЫРУЧКА ШКОЛЫ', 'ВЫРУЧКА ШКОЛЫ', currency(summary.revenue), `Подтверждённые оплаты · ${range.label}`);
    renderCard('ЧИСТАЯ ПРИБЫЛЬ', 'ЧИСТАЯ ПРИБЫЛЬ', currency(summary.netIncome), summary.payoutRatesComplete
      ? `Выплаты: ${currency(summary.teacherPayout)} · Расходы: ${currency(summary.expenses)}`
      : 'Не хватает ставок для расчёта выплат');
    renderCard('ЗАНЯТИЯ', 'ЗАНЯТИЯ', formatter.format(summary.completedLessons), `Без пробных и отмен`);
    renderCard('АКТИВНЫЕ УЧЕНИКИ', 'АКТИВНЫЕ УЧЕНИКИ', formatter.format(summary.activeStudents), 'Активные профили на сегодня');
    const periodBadge = document.querySelector('[data-reports-period-badge]');
    if (periodBadge) { periodBadge.dataset.reportsPeriodBadge = 'true'; periodBadge.textContent = `${range.label} · ${crm}`; }
    document.getElementById('export-period-label').textContent = range.label;
    const panel = document.getElementById('reports-breakdown');
    panel.replaceChildren();
    for (const [label, value] of detailRows(summary)) {
      const box = document.createElement('div');
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dt.className = 'text-neutral-500';
      dd.textContent = typeof value === 'number' ? formatter.format(value) : value;
      dd.className = 'mt-1 font-display text-[16px]';
      box.append(dt, dd);
      panel.append(box);
    }
    setStatus(crm + ' · ' + range.startDate + ' — ' + range.endDate, 'success');
  }

  function xmlEscape(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function makeZip(files) {
    const encoder = new TextEncoder();
    const local = [], central = [];
    let offset = 0;
    const u16 = value => [value & 255, (value >>> 8) & 255];
    const u32 = value => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255];
    for (const [name, content] of Object.entries(files)) {
      const nameBytes = encoder.encode(name), data = encoder.encode(content), crc = crc32(data);
      const header = [0x50,0x4b,0x03,0x04,20,0,0,0,0,0,0,0,0,0,...u32(crc),...u32(data.length),...u32(data.length),...u16(nameBytes.length),0,0];
      const localPart = new Uint8Array([...header, ...nameBytes, ...data]);
      local.push(localPart);
      const centralHeader = [0x50,0x4b,0x01,0x02,20,0,20,0,0,0,0,0,0,0,0,0,...u32(crc),...u32(data.length),...u32(data.length),...u16(nameBytes.length),0,0,0,0,0,0,0,0,0,0,0,0,...u32(offset)];
      central.push(new Uint8Array([...centralHeader, ...nameBytes]));
      offset += localPart.length;
    }
    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const entryCount = Object.keys(files).length;
    const end = new Uint8Array([0x50,0x4b,0x05,0x06,0,0,0,0,...u16(entryCount),...u16(entryCount),...u32(centralSize),...u32(offset),0,0]);
    return new Blob([...local, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function makeWorkbook(rows) {
    const cell = (value, row, column) => {
      const ref = `${column}${row}`;
      if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
    };
    const sheetRows = rows.map((row, index) => `<row r="${index + 1}">${row.map((value, col) => cell(value, index + 1, String.fromCharCode(65 + col))).join('')}</row>`).join('');
    return makeZip({
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Сводка" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="54" customWidth="1"/><col min="2" max="2" width="38" customWidth="1"/></cols><sheetData>${sheetRows}</sheetData></worksheet>`
    });
  }

  function configureExport() {
    window.currentExportFormat = 'xlsx';
    window.selectExportFormat?.('xlsx');
    const supported = new Set(['Финансовый отчёт и юнит-экономика', 'Конверсия пробных уроков (Trial-to-Paid)']);
    for (const input of document.querySelectorAll('#exportModal input[type="checkbox"]')) {
      const label = input.closest('label');
      const title = label?.textContent.trim() || '';
      if (supported.has(title)) { input.checked = true; continue; }
      input.checked = false;
      input.disabled = true;
      if (label) {
        label.classList.add('opacity-50', 'cursor-not-allowed');
        label.title = 'Для этого раздела пока нет подтверждённых данных в подключённой сводке.';
      }
    }
    for (const id of ['formatCardSheets']) {
      const card = document.getElementById(id);
      if (!card) continue;
      card.removeAttribute('onclick');
      card.setAttribute('aria-disabled', 'true');
      card.classList.add('opacity-50', 'cursor-not-allowed');
      card.title = 'Этот формат пока не подключён.';
    }
    for (const button of document.querySelectorAll('main button')) {
      if (!/Google Таблицы/.test(button.textContent)) continue;
      button.removeAttribute('onclick');
      button.disabled = true;
      button.title = 'Этот формат пока не подключён.';
      button.classList.add('opacity-50', 'cursor-not-allowed');
    }
    document.getElementById('googleSheetsSettings')?.remove();
    document.querySelectorAll('main button[onclick*="openExportModal"]').forEach(button => {
      if (!button.textContent.includes('Google')) button.disabled = false;
    });
    const xlsxDescription = document.querySelector('#formatCardXlsx p');
    if (xlsxDescription) xlsxDescription.textContent = 'Финансовая сводка и подтверждённая общая конверсия пробных из CRM.';
    const pdfDescription = document.querySelector('#formatCardPdf p');
    if (pdfDescription) pdfDescription.textContent = 'Краткая сводка из CRM. В окне печати выберите «Сохранить как PDF».';

    window.YORK_REPORT_EXPORTER = async request => {
      if (!snapshot) throw new Error('Данные CRM ещё не загружены.');
      const range = rangeFor(selectedPeriod);
      const summary = snapshot.calculatePeriod({ startDate: range.startDate, endDate: range.endDate });
      const sections = request.sections || [];
      const finance = sections.includes('Финансовый отчёт и юнит-экономика');
      const trials = sections.includes('Конверсия пробных уроков (Trial-to-Paid)');
      if (!finance && !trials) throw new Error('Выберите хотя бы один раздел отчёта.');
      const rows = [['Метрика', 'Значение'], ['Период', range.label], ['Источник', crm]];
      if (finance) {
        rows.push(['Подтверждённые оплаты, ₽', summary.revenue], ['Выплаты преподавателям, ₽', summary.teacherPayout ?? 'Не рассчитано'], ['Расходы, ₽', summary.expenses], ['Чистый доход, ₽', summary.netIncome ?? 'Не рассчитано']);
      }
      for (const [label, value, section] of detailRows(summary)) {
        if (section === 'trials' ? trials : finance) rows.push([label, value]);
      }
      if (request.format === 'pdf') {
        const popup = window.open('', '_blank');
        if (!popup) throw new Error('Браузер заблокировал окно печати. Разрешите всплывающие окна для этого сайта.');
        const tableRows = rows.slice(3).map(([label, value]) => `<tr><th scope="row">${xmlEscape(label)}</th><td>${xmlEscape(value)}</td></tr>`);
        const lastRow = tableRows.pop();
        const generatedDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'Europe/Moscow' }).format(new Date());
        popup.document.open();
        popup.document.write(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>YORK! — Отчёт ${xmlEscape(range.label)}</title><style>
          @page{size:A4;margin:18mm}*{box-sizing:border-box}body{font:14px/1.5 Arial,sans-serif;color:#1b1b1b;margin:0}header{border-bottom:2px solid #1b1b1b;padding-bottom:18px;margin-bottom:22px}h1{font-size:24px;margin:0 0 6px}p{margin:0;color:#666}.source{font-size:12px;margin-top:8px}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #e5e7eb;padding:12px 8px;text-align:left}th{font-weight:400;color:#666}td{text-align:right;font-weight:700}
          tr,.print-tail{break-inside:avoid}.print-date td{border:0;padding:16px 0 0;text-align:left;color:#777;font-size:11px;font-weight:400}
          @media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}th,td{padding-block:10px}.print-date td{padding-top:12px}}
        </style></head><body><header><h1>Отчёт YORK!</h1><p>${xmlEscape(range.label)}</p><p class="source">Источник: ${crm}</p></header><table><tbody>${tableRows.join('')}</tbody><tbody class="print-tail">${lastRow}<tr class="print-date"><td colspan="2">Сформировано ${xmlEscape(generatedDate)}</td></tr></tbody></table><script>window.addEventListener('load',()=>setTimeout(()=>window.print(),250));</script></body></html>`);
        popup.document.close();
        return { printOpened: true, fileName: `YORK_Analytics_${range.label}.pdf` };
      }
      if (request.format === 'sheets') throw new Error('Google Sheets пока не подключён. Нужны OAuth-настройки и выбранная таблица.');
      if (request.format !== 'xlsx') throw new Error('Доступна проверенная выгрузка XLSX и PDF-предпросмотр.');
      const fileName = `YORK_Analytics_${range.label.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.xlsx`;
      const blob = makeWorkbook(rows);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return { downloaded: true, fileName };
    };
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-report-period]');
    if (!button) return;
    selectedPeriod = button.dataset.reportPeriod;
    window.currentExportPeriod = rangeFor(selectedPeriod).label;
    setTopPeriodLabels();
    renderPeriod();
  });

  async function start() {
    setStatus(crm + ' · подключение…');
    setTopPeriodLabels();
    try {
      if (!root.YORK_REPORTS_DATA?.createRepository) throw new Error('Отчётный адаптер не загрузился.');
      const session = await root.YORK_ADMIN_SESSION.requireAdmin();
      if (session.environment !== environment) throw new Error('Среда не совпадает с выбранной базой.');
      const repository = root.YORK_REPORTS_DATA.createRepository(session.client);
      snapshot = await repository.loadSnapshot();
      configureExport();
      renderPeriod();
      if (root.location.hash === '#regular-report-list') root.openExportModal('xlsx');
    } catch (error) {
      setStatus(`Не удалось загрузить отчёт. ${error.message}`, 'error');
    }
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})(window);
