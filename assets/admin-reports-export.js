/* Export UI bridge for the reports preview. No report data is generated here. */
(function (root) {
  'use strict';

  const byId = id => document.getElementById(id);
  const periodToken = () => String(root.currentExportPeriod || 'period').replace(/[^a-zA-Z0-9а-яА-Я_-]/g, '');
  const formatName = format => format === 'xlsx' ? 'XLSX' : format === 'pdf' ? 'PDF' : 'Google Sheets';

  root.updateCalculatedMeta = function () {
    const format = root.currentExportFormat || 'xlsx';
    const liveExport = typeof root.YORK_REPORT_EXPORTER === 'function';
    const file = byId('fileMetaName');
    const detail = byId('fileMetaDetails');
    const suffix = format === 'xlsx' ? '.xlsx' : format === 'pdf' ? '.pdf' : format === 'csv' ? '.csv' : '';
    if (file) file.textContent = format === 'sheets'
      ? `YORK_Analytics_${periodToken()} (Google Sheets)`
      : `YORK_Analytics_${periodToken()}${suffix}`;
    if (detail) detail.textContent = liveExport
      ? format === 'pdf'
        ? 'Откроется сводка из CRM в окне печати; там можно сохранить её как PDF.'
        : 'Выгружаются финансовая сводка и подтверждённая общая конверсия пробных из CRM.'
      : 'Дождитесь загрузки данных CRM.';
  };

  root.selectExportFormat = function (format) {
    if (!['sheets', 'xlsx', 'pdf'].includes(format)) return;
    root.currentExportFormat = format;
    const cards = { sheets: byId('formatCardSheets'), xlsx: byId('formatCardXlsx'), pdf: byId('formatCardPdf') };
    const checks = { sheets: byId('checkSheets'), xlsx: byId('checkXlsx'), pdf: byId('checkPdf') };
    Object.entries(cards).forEach(([key, card]) => {
      if (!card) return;
      card.classList.toggle('border-[#d2e739]', key === format);
      card.classList.toggle('bg-[#d2e739]/15', key === format);
      card.classList.toggle('border-transparent', key !== format);
      card.classList.toggle('bg-slate-50/70', key !== format);
    });
    Object.entries(checks).forEach(([key, check]) => {
      if (check) check.classList.toggle('text-transparent', key !== format);
      if (check) check.classList.toggle('text-neutral-900', key === format);
    });
    const icon = byId('btnConfirmExportIcon');
    const label = byId('btnConfirmExportText');
    if (icon) icon.textContent = format === 'sheets' ? 'table_view' : format === 'pdf' ? 'picture_as_pdf' : 'download';
    if (label) label.textContent = format === 'sheets' ? 'Подключить Google Sheets'
      : format === 'pdf' ? 'Открыть окно печати'
        : `Сформировать и скачать .${format.toUpperCase()}`;
    root.updateCalculatedMeta();
  };

  async function runExport(format, options = {}) {
    const exporter = root.YORK_REPORT_EXPORTER;
    if (typeof exporter !== 'function') {
      root.showExportToast?.('Экспорт пока недоступен', 'Отчёт не создан: сначала подключите проверенные данные и экспорт.');
      return false;
    }
    try {
      const selectedSections = [...document.querySelectorAll('#exportModal input[type="checkbox"]')]
        .filter(input => input.checked)
        .map(input => input.closest('label')?.textContent?.trim())
        .filter(Boolean);
      const sheetsMode = byId('sheetsModeSelect')?.value || null;
      const result = await exporter({
        format,
        period: root.currentExportPeriod || null,
        report: options.report || 'overview',
        requestedFileName: options.fileName || byId('fileMetaName')?.textContent || null,
        sections: selectedSections,
        sheetsMode
      });
      if (result?.printOpened === true) {
        root.showExportToast?.('Открыто окно печати', 'Выберите «Сохранить как PDF», чтобы скачать сводку.');
        return true;
      }
      if (!result || result.downloaded !== true) {
        throw new Error('Экспорт не подтвердил создание и скачивание файла.');
      }
      root.showExportToast?.('Файл сформирован', `Отчёт ${result.fileName || ''} успешно создан.`.trim());
      return true;
    } catch (error) {
      root.showExportToast?.('Не удалось сформировать отчёт', error?.message || 'Проверьте данные и повторите попытку.');
      return false;
    }
  }

  root.executeExportDownload = async function () {
    const button = byId('btnConfirmExport');
    const icon = byId('btnConfirmExportIcon');
    const label = byId('btnConfirmExportText');
    const oldLabel = label?.textContent || '';
    if (button) button.disabled = true;
    if (icon) icon.textContent = 'sync';
    if (label) label.textContent = 'Проверяем источник данных…';
    try {
      await runExport(root.currentExportFormat || 'xlsx');
    } finally {
      if (button) button.disabled = false;
      if (icon) icon.textContent = 'download';
      if (label) label.textContent = oldLabel;
    }
  };

  root.quickDownloadReport = async function (fileName, extension) {
    const key = String(extension || '').toLowerCase();
    const format = key.includes('google') ? 'sheets'
      : key.includes('pdf') ? 'pdf'
        : key.includes('csv') ? 'csv' : 'xlsx';
    return runExport(format, { fileName, report: fileName });
  };

  root.YORK_REPORT_EXPORT_FORMATS = Object.freeze(['csv', 'xlsx', 'pdf', 'sheets']);
  root.YORK_REPORT_EXPORT_FORMAT_LABEL = formatName;
})(window);
