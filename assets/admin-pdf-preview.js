(function (root) {
  'use strict';

  const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
  const viewers = new Map();
  let libraryPromise;

  function loadLibrary() {
    if (root.pdfjsLib) return Promise.resolve(root.pdfjsLib);
    if (libraryPromise) return libraryPromise;
    libraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${CDN}/pdf.min.js`;
      script.async = true;
      script.onload = () => {
        if (!root.pdfjsLib) return reject(new Error('Библиотека просмотра PDF не загрузилась.'));
        root.pdfjsLib.GlobalWorkerOptions.workerSrc = `${CDN}/pdf.worker.min.js`;
        resolve(root.pdfjsLib);
      };
      script.onerror = () => reject(new Error('Не удалось загрузить модуль просмотра PDF.'));
      document.head.append(script);
    });
    return libraryPromise;
  }

  function mount(id) {
    if (viewers.has(id)) return viewers.get(id);
    const frame = document.getElementById(id);
    if (!frame) throw new Error('Не найдено окно предпросмотра PDF.');
    const box = document.createElement('section');
    box.id = id;
    box.className = 'york-pdf-viewer';
    box.setAttribute('aria-label', 'Предпросмотр PDF');
    box.innerHTML = `
      <style>
        .york-pdf-viewer{display:flex;min-height:0;flex:1;flex-direction:column;overflow:hidden;border:1px solid #e5e7eb;border-radius:1rem;background:#f4f4f5;color:#18181b}
        .york-pdf-toolbar{display:flex;align-items:center;justify-content:center;gap:.5rem;flex-wrap:wrap;padding:.55rem;border-bottom:1px solid #e5e7eb;background:#fff}
        .york-pdf-toolbar button{min-width:2.25rem;border:1px solid #e4e4e7;border-radius:9999px;background:#fff;padding:.35rem .7rem;font-family:inherit;font-size:13px;font-weight:500;line-height:1.35;color:#27272a;cursor:pointer}
        .york-pdf-toolbar button:disabled{opacity:.4;cursor:default}
        .york-pdf-page-count{min-width:5.5rem;text-align:center;font-family:inherit;font-size:13px;line-height:1.35;color:#52525b}
        .york-pdf-viewport{display:flex;min-height:0;flex:1;overflow:auto;align-items:flex-start;justify-content:center;padding:1rem}
        .york-pdf-canvas{display:block;max-width:none;background:#fff;box-shadow:0 2px 10px #00000018}
        .york-pdf-image{display:block;max-width:100%;max-height:100%;object-fit:contain;margin:auto;background:#fff;box-shadow:0 2px 10px #00000018}
        .york-pdf-message{margin:auto;padding:1.5rem;text-align:center;font-family:inherit;font-size:13px;line-height:1.5;color:#52525b}
        .york-pdf-message a{display:inline-block;margin-top:.65rem;color:#27272a;text-decoration:underline}
        .york-pdf-viewer [hidden]{display:none!important}
      </style>
      <div class="york-pdf-toolbar" aria-label="Управление просмотром PDF">
        <button type="button" data-pdf-prev aria-label="Предыдущая страница">‹</button>
        <span class="york-pdf-page-count" data-pdf-page>— / —</span>
        <button type="button" data-pdf-next aria-label="Следующая страница">›</button>
        <button type="button" data-pdf-zoom-out aria-label="Уменьшить">−</button>
        <button type="button" data-pdf-zoom-in aria-label="Увеличить">+</button>
      </div>
      <div class="york-pdf-viewport" data-pdf-viewport><p class="york-pdf-message" data-pdf-message>Загружаем договор…</p><canvas class="york-pdf-canvas" data-pdf-canvas hidden></canvas><img class="york-pdf-image" data-pdf-image alt="Предпросмотр договора" hidden></div>`;
    frame.replaceWith(box);

    const state = { box, pdf: null, task: null, page: 1, scale: 1, url: null, revision: 0, rendering: null, image: false };
    viewers.set(id, state);
    box.querySelector('[data-pdf-prev]').addEventListener('click', () => changePage(id, -1));
    box.querySelector('[data-pdf-next]').addEventListener('click', () => changePage(id, 1));
    box.querySelector('[data-pdf-zoom-out]').addEventListener('click', () => changeZoom(id, -.15));
    box.querySelector('[data-pdf-zoom-in]').addEventListener('click', () => changeZoom(id, .15));
    new ResizeObserver(() => render(id)).observe(box.querySelector('[data-pdf-viewport]'));
    return state;
  }

  async function render(id) {
    const s = viewers.get(id);
    if (!s?.pdf || s.rendering === s.revision) return;
    const { pdf, page: pageNumber, scale, revision } = s;
    s.rendering = revision;
    try {
      const page = await pdf.getPage(pageNumber);
      if (s.revision !== revision) return;
      const canvas = document.createElement('canvas');
      canvas.className = 'york-pdf-canvas';
      canvas.setAttribute('data-pdf-canvas', '');
      const viewportEl = s.box.querySelector('[data-pdf-viewport]');
      const base = page.getViewport({ scale: 1 });
      const fit = Math.max(.4, Math.min(2, (viewportEl.clientWidth - 32) / base.width));
      const viewport = page.getViewport({ scale: fit * scale });
      const ratio = Math.max(1, Math.min(2, root.devicePixelRatio || 1));
      const context = canvas.getContext('2d', { alpha: false });
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      await page.render({ canvasContext: context, viewport, transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0] }).promise;
      if (s.revision !== revision) return;
      s.box.querySelector('[data-pdf-canvas]').replaceWith(canvas);
      s.box.querySelector('[data-pdf-message]').hidden = true;
      s.box.querySelector('[data-pdf-page]').textContent = `${pageNumber} / ${pdf.numPages}`;
      s.box.querySelector('[data-pdf-prev]').disabled = pageNumber <= 1;
      s.box.querySelector('[data-pdf-next]').disabled = pageNumber >= pdf.numPages;
    } catch (error) {
      if (s.revision === revision) showError(s, error);
    } finally {
      if (s.revision === revision) {
        s.rendering = null;
        if (s.page !== pageNumber || s.scale !== scale) render(id);
      }
    }
  }

  function showError(s, error) {
    const message = s.box.querySelector('[data-pdf-message]');
    s.box.querySelector('[data-pdf-canvas]').hidden = true;
    message.hidden = false;
    message.replaceChildren(document.createTextNode(error?.message || 'Не удалось показать договор.'));
    if (s.url) {
      const link = document.createElement('a');
      link.href = s.url; link.target = '_blank'; link.rel = 'noopener';
      link.textContent = 'Открыть файл отдельно';
      message.append(document.createElement('br'), link);
    }
  }

  function changePage(id, delta) {
    const s = viewers.get(id);
    if (!s?.pdf) return;
    s.page = Math.max(1, Math.min(s.pdf.numPages, s.page + delta));
    render(id);
  }

  function changeZoom(id, delta) {
    const s = viewers.get(id);
    if (!s?.pdf) return;
    s.scale = Math.max(.6, Math.min(2, s.scale + delta));
    render(id);
  }

  function isImage(url, mimeType) {
    if (String(mimeType || '').toLowerCase().startsWith('image/')) return true;
    return /\.(png|jpe?g|webp)(?:[?#]|$)/i.test(String(url || ''));
  }

  function reset(s) {
    const previous = s.task;
    s.revision++;
    s.task = null;
    s.pdf = null;
    s.rendering = null;
    s.page = 1;
    s.scale = 1;
    s.box.querySelector('[data-pdf-page]').textContent = '— / —';
    s.box.querySelector('[data-pdf-prev]').disabled = true;
    s.box.querySelector('[data-pdf-next]').disabled = true;
    s.box.querySelector('[data-pdf-viewport]').scrollTop = 0;
    if (previous) previous.destroy().catch(() => {});
    return s.revision;
  }

  async function open(id, url, mimeType) {
    const s = mount(id);
    const revision = reset(s);
    s.url = url; s.image = isImage(url, mimeType);
    const message = s.box.querySelector('[data-pdf-message]');
    message.textContent = 'Загружаем договор…'; message.hidden = false;
    s.box.querySelector('[data-pdf-canvas]').hidden = true;
    const image = s.box.querySelector('[data-pdf-image]'); image.hidden = true; image.removeAttribute('src');
    const toolbar = s.box.querySelector('.york-pdf-toolbar'); toolbar.hidden = s.image;
    if (s.image) {
      image.onload = () => { if (s.revision === revision) { message.hidden = true; image.hidden = false; } };
      image.onerror = () => { if (s.revision === revision) showError(s, new Error('Не удалось загрузить изображение договора.')); };
      image.src = url;
      return;
    }
    try {
      const lib = await loadLibrary();
      if (s.revision !== revision) return;
      s.task = lib.getDocument({ url, withCredentials: false, isEvalSupported: false });
      const pdf = await s.task.promise;
      if (s.revision !== revision) return;
      s.pdf = pdf;
      await render(id);
    } catch (error) { if (s.revision === revision) showError(s, error); }
  }

  async function close(id) {
    const s = viewers.get(id);
    if (!s) return;
    reset(s);
    s.url = null; s.image = false;
    s.box.querySelector('[data-pdf-canvas]').hidden = true;
    const image = s.box.querySelector('[data-pdf-image]'); image.hidden = true; image.removeAttribute('src');
    s.box.querySelector('.york-pdf-toolbar').hidden = false;
    const message = s.box.querySelector('[data-pdf-message]');
    message.textContent = 'Откройте договор для просмотра.'; message.hidden = false;
  }

  root.YORK_PDF_PREVIEW = Object.freeze({ open, close });
})(window);
