(function (root) {
  'use strict';

  const pdfScripts = [
    ['pdfmake.min.js', 'sha384-G23ofMOEI98f9UnroUBjDi6Ll55Y5E6bOX4VAMJo0nIbuQRIxzn0g4athUOb58zs'],
    ['vfs_fonts.min.js', 'sha384-wntT/hKkQKviX4neTvxD4m9XHHFAB5txi9wheBXPkBi9Hvn59JrKeHfWantdA0ky']
  ];
  const base = 'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.20/';
  const typeLabels = { SOLO: 'SOLO', CREW: 'CREW', TALK_CLUB: 'Talk Club' };
  const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' });
  const numbers = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  let pdfLibrary;

  function loadScript([file, integrity]) {
    return new Promise((resolve, reject) => {
      const script = root.document.createElement('script');
      script.src = base + file;
      script.integrity = integrity;
      script.crossOrigin = 'anonymous';
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error('Не удалось загрузить модуль формирования PDF. Попробуйте ещё раз.'));
      };
      root.document.head.append(script);
    });
  }

  function getPdfLibrary() {
    if (!pdfLibrary) {
      pdfLibrary = (root.pdfMake ? Promise.resolve() : loadScript(pdfScripts[0]))
        .then(() => loadScript(pdfScripts[1]))
        .then(() => root.pdfMake)
        .catch(error => {
          pdfLibrary = null;
          throw error;
        });
    }
    return pdfLibrary;
  }

  function packageName(format, count) {
    const endings = format === 'TALK_CLUB' ? ['встреча', 'встречи', 'встреч'] : ['занятие', 'занятия', 'занятий'];
    const form = new Intl.PluralRules('ru-RU').select(count);
    return typeLabels[format] + ', ' + count + ' ' + endings[form === 'one' ? 0 : form === 'few' ? 1 : 2];
  }

  function discountFor(input, template) {
    if (!Number.isFinite(input.amount) || input.amount < 0) return null;
    const row = template.annex.prices.slice(1).find(([format, size]) =>
      format === typeLabels[input.format] && Number.parseInt(size, 10) === input.lessons);
    const basePrice = row ? Number(row[2].replace(/\s/g, '')) : 0;
    return basePrice > input.amount ? numbers.format(basePrice - input.amount) + ' ₽' : null;
  }

  function sections(input) {
    const template = root.YORK_CONTRACT_TEMPLATE;
    const format = packageName(input.format, input.lessons);
    const price = Number.isFinite(input.amount) ? numbers.format(input.amount) + ' ₽' : '—';
    const issueDate = input.date ? dateFormat.format(new Date(input.date + 'T00:00:00Z')) : '—';
    const discount = discountFor(input, template);
    const fields = [['Заказчик', input.customer || '—', false]];
    if (input.representative) fields.push(['Обучающийся', input.name || '—', false]);
    fields.push(['Формат и пакет', format], ['Стоимость', price]);
    if (discount) fields.push(['Скидка к обычной цене', discount]);
    return {
      title: template.title,
      number: input.number ? ['Договор № ', { value: input.number }, ' от ', { value: issueDate }] : ['Номер договора'],
      reference: input.parentNumber ? ['Новый абонемент к договору № ', { value: input.parentNumber }] : [],
      discount,
      fields
    };
  }

  const fieldStyle = 'fieldValue';
  const pdfParts = parts => parts.map(part =>
    typeof part === 'string' ? part : { text: part.value, style: fieldStyle });

  function definition(input, environment, paymentPhone) {
    const template = root.YORK_CONTRACT_TEMPLATE;
    const summary = sections(input);
    const fields = {
      '{{ФИО}}': input.customer,
      '{{ФОРМАТ}}': packageName(input.format, input.lessons),
      '{{СТОИМОСТЬ}}': numbers.format(input.amount),
      '[[НОМЕР_ИЗ_CRM]]': input.number,
      '[[ДАТА_ИЗ_CRM]]': dateFormat.format(new Date(input.date + 'T00:00:00Z')),
      '[[ФИО_УЧЕНИКА_ИЗ_CRM]]': input.name
    };
    const replace = value => pdfParts(value.split(/(\{\{[^}]+\}\}|\[\[[^\]]+\]\])/).map((part, index) => {
      if (index % 2 === 0) return part;
      if (part === '[[ТЕЛЕФОН_ДЛЯ_ОПЛАТЫ]]') return paymentPhone ? ', или переводом по номеру телефона ' + paymentPhone : '';
      if (!Object.hasOwn(fields, part)) throw new Error('Неизвестное поле в шаблоне договора.');
      return { value: fields[part] };
    }));
    const content = [];
    if (environment === 'test') {
      content.push({ text: 'ОБРАЗЕЦ ДЛЯ ТЕСТОВОЙ CRM', style: 'draft' });
    }
    content.push(
      { text: summary.title, style: 'title' },
      { text: pdfParts(summary.number), alignment: 'center', margin: [0, 0, 0, 8] }
    );
    if (summary.reference.length) content.push({ text: pdfParts(summary.reference), alignment: 'center', margin: [0, 0, 0, 8] });
    for (const block of template.body) {
      if (!input.representative && block.text.includes('[[ФИО_УЧЕНИКА_ИЗ_CRM]]')) continue;
      if (block.type === 'heading') {
        content.push({ text: replace(block.text), style: 'heading', headlineLevel: 1 });
      } else if (block.type === 'signatures') {
        content.push({ text: block.text, margin: [0, 14, 0, 0], unbreakable: true });
      } else {
        content.push({ text: replace(block.text), style: 'paragraph', unbreakable: true });
        if (summary.discount && block.text.includes('{{СТОИМОСТЬ}}')) {
          content.push({ text: pdfParts(['Скидка к обычной цене пакета — ', { value: summary.discount }, '.']), style: 'paragraph' });
        }
      }
    }
    const annex = template.annex;
    content.push(
      { text: annex.title, style: 'title', pageBreak: 'before' },
      { text: replace(annex.reference), style: 'paragraph' },
      { text: annex.description, style: 'paragraph' },
      {
        table: {
          widths: ['auto', '*', 'auto', 'auto'],
          headerRows: 1,
          dontBreakRows: true,
          body: annex.prices.map((row, index) => row.map((cell, column) => ({
            text: cell, bold: index === 0, alignment: index > 0 && column >= 2 ? 'right' : 'left'
          })))
        },
        layout: 'lightHorizontalLines',
        margin: [0, 4, 0, 10]
      },
      ...annex.notes.map(text => ({ text, style: 'paragraph' }))
    );
    return {
      info: { title: summary.title + ' № ' + input.number, author: 'YORK!' },
      pageSize: 'A4',
      pageMargins: [53, 40, 53, 44],
      defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.11 },
      styles: {
        draft: { bold: true, fontSize: 9, alignment: 'center', margin: [0, 0, 0, 5] },
        title: { bold: true, fontSize: 16, alignment: 'center', margin: [0, 0, 0, 9] },
        heading: { bold: true, fontSize: 11, margin: [0, 7, 0, 4] },
        paragraph: { margin: [0, 0, 0, 4] },
        [fieldStyle]: { color: '#384B20', background: '#EDF2DC', bold: true }
      },
      pageBreakBefore: (node, nextNodes) => node.headlineLevel === 1 && nextNodes.length === 0,
      footer: page => ({ text: String(page), alignment: 'center', fontSize: 9, margin: [0, 11, 0, 0] }),
      content
    };
  }

  async function createFile(input, { environment = 'test', paymentPhone = null } = {}) {
    if (environment !== 'test' && environment !== 'production') {
      throw new Error('Не удалось определить среду для договора.');
    }
    if (paymentPhone && !/^\+7\d{10}$/.test(paymentPhone)) {
      throw new Error('Проверьте телефон для оплаты в настройках договоров.');
    }
    if (environment === 'production' && !paymentPhone) {
      throw new Error('Сначала укажите телефон для оплаты в настройках договоров.');
    }
    const library = await getPdfLibrary();
    const document = library.createPdf(definition(input, environment, paymentPhone));
    const blob = await new Promise(resolve => document.getBlob(resolve));
    return new File([blob], `york-contract-${input.number}.pdf`, { type: 'application/pdf' });
  }

  root.YORK_CONTRACT_DOCUMENT = Object.freeze({ sections, createFile });
})(window);
