/* Shared session gate for standalone YORK admin redesign pages. */
(function (root) {
  'use strict';

  const isTestDatabase = new URLSearchParams(root.location?.search || '').get('db') === 'test';
  const SUPABASE_URL = isTestDatabase ? 'https://hnfkycrigolfmwkpruze.supabase.co' : 'https://uuwtarchkltdmaddndgm.supabase.co';
  const SUPABASE_KEY = isTestDatabase ? 'sb_publishable_N58kyB9T0veqSKnLes4uXQ_UY8ilmyO' : 'sb_publishable_jlcvNafksQ0WhrYCY08anw_ju194-I9';
  let clientPromise;

  function loadSdk() {
    if (root.supabase?.createClient) return Promise.resolve();
    if (root.__yorkSupabaseSdkPromise) return root.__yorkSupabaseSdkPromise;
    root.__yorkSupabaseSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.57.0';
      script.onload = () => root.supabase?.createClient
        ? resolve()
        : reject(new Error('Библиотека Supabase загрузилась некорректно.'));
      script.onerror = () => reject(new Error('Не удалось загрузить библиотеку Supabase.'));
      document.head.append(script);
    });
    return root.__yorkSupabaseSdkPromise;
  }

  async function requireAdmin() {
    if (!clientPromise) clientPromise = (async () => {
      const modes = new URLSearchParams(root.location?.search).getAll('db');
      if (modes.length > 1 || (modes.length && !['test','production'].includes(modes[0]))) {
        throw new Error('Неизвестный режим CRM. Проверьте адрес страницы.');
      }
      await loadSdk();
      const client = root.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
      let { data: sessionData, error: authError } = await client.auth.getSession();
      if (authError) throw authError;
      if (!sessionData?.session?.user?.id) {
        await requestLogin(client);
      }
      const { data: authData, error: userError } = await client.auth.getUser();
      if (userError) throw userError;
      const user = authData?.user;
      if (!user?.id) throw new Error('Войдите в админку YORK! на этом же домене, затем вернитесь сюда.');
      const { data: profile, error } = await client.from('profiles')
        .select('id,full_name,role').eq('id', user.id).maybeSingle();
      if (error) throw error;
      if (!profile || profile.role !== 'admin') throw new Error('Эта страница доступна только администратору.');
      client.auth.onAuthStateChange((event, next) => {
        if (event === 'SIGNED_OUT' || (next?.user && next.user.id !== user.id)) {
          document.body.replaceChildren();
          root.location.reload();
        }
      });
      document.documentElement.classList.remove('york-checking-access');
      return { client, user, profile, environment: isTestDatabase ? 'test' : 'production' };
    })();
    try { return await clientPromise; }
    catch (error) {
      clientPromise = null;
      if (!document.getElementById('admin-access-status') && !document.getElementById('york-access-error')) {
        const notice = document.createElement('div');
        notice.id = 'york-access-error';
        notice.setAttribute('role', 'alert');
        notice.style.cssText = 'position:fixed;top:40%;left:50%;transform:translateX(-50%);padding:24px;background:white;border-radius:16px;z-index:9999';
        notice.textContent = error.message || 'Не удалось проверить доступ.';
        const retry = document.createElement('button');
        retry.textContent = 'Повторить вход';
        retry.style.marginLeft = '12px';
        retry.onclick = () => root.location.reload();
        notice.append(retry);
        document.body.append(notice);
      }
      throw error;
    }
  }

  function getProductionCaptcha(host) {
    if (isTestDatabase) return Promise.resolve(null);
    return new Promise(resolve => {
      let script;
      let widget;
      let settled = false;
      const timeout = setTimeout(() => finish(null), 12000);
      function finish(token) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (widget !== undefined) root.turnstile?.remove(widget);
        script?.remove();
        resolve(token);
      }
      function render() {
        if (settled) return;
        try {
          widget = root.turnstile.render(host, {
            sitekey: '0x4AAAAAAFS9YWfpfkbW7laY',
            appearance: 'interaction-only',
            callback: finish,
            'error-callback': () => finish(null),
            'expired-callback': () => finish(null)
          });
        } catch (_) {
          finish(null);
        }
      }
      if (root.turnstile) return render();
      script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = render;
      script.onerror = () => finish(null);
      document.head.append(script);
    });
  }

  function requestLogin(client) {
    return new Promise((resolve, reject) => {
      let dialog = document.getElementById('york-preview-admin-login');
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'york-preview-admin-login';
        dialog.className = 'w-[min(420px,94vw)] rounded-3xl border border-neutral-200 bg-white p-6 text-neutral-900 shadow-2xl backdrop:bg-neutral-900/40';
        dialog.innerHTML = '<form class="space-y-4"><div><h2 class="font-unbounded text-[20px] font-bold">Вход администратора</h2><p class="mt-2 text-[13px] text-neutral-500">Войдите в выбранную среду YORK! CRM, чтобы открыть её данные. Пароль отправляется только в Supabase Auth.</p></div><label class="block text-[13px]">Email<input name="email" type="email" autocomplete="username" required class="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2.5"></label><label class="block text-[13px]">Пароль<input name="password" type="password" autocomplete="current-password" required class="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2.5"></label><p role="status" class="min-h-5 text-[13px] text-rose-700"></p><div class="flex justify-end gap-2"><button type="button" data-cancel class="rounded-full border border-neutral-200 px-4 py-2 text-[13px]">Закрыть</button><button type="submit" class="rounded-full bg-neutral-900 px-5 py-2 text-[13px] font-semibold text-white">Войти</button></div></form>';
        dialog.querySelector('h2').textContent = isTestDatabase
          ? 'Вход администратора · Тестовая CRM' : 'Вход администратора · Рабочая CRM';
        document.body.append(dialog);
      }
      const form = dialog.querySelector('form'), status = dialog.querySelector('[role="status"]');
      let captchaHost = form.querySelector('[data-admin-captcha]');
      if (!captchaHost) {
        captchaHost = document.createElement('div');
        captchaHost.setAttribute('data-admin-captcha', '');
        status.before(captchaHost);
      }
      const cancel = dialog.querySelector('[data-cancel]'), submit = form.querySelector('[type="submit"]');
      const cleanup = () => { form.removeEventListener('submit', onSubmit); cancel.removeEventListener('click', onCancel); dialog.removeEventListener('cancel', onDialogCancel); };
      const onCancel = () => { cleanup(); dialog.close(); reject(new Error('Вход отменён.')); };
      const onDialogCancel = event => { event.preventDefault(); onCancel(); };
      const onSubmit = async event => {
        event.preventDefault(); status.textContent = ''; submit.disabled = true;
        const credentials = Object.fromEntries(new FormData(form));
        form.elements.password.value = '';
        try {
          const captchaToken = await getProductionCaptcha(captchaHost);
          if (!dialog.open) return;
          const { error } = await client.auth.signInWithPassword({
            email: String(credentials.email || '').trim(),
            password: String(credentials.password || ''),
            options: captchaToken ? { captchaToken } : undefined
          });
          credentials.password = '';
          if (error) throw error;
          cleanup(); dialog.close(); resolve();
        } catch (error) {
          credentials.password = '';
          status.textContent = error.message || 'Не удалось войти в админку.';
          submit.disabled = false;
        } finally {
          credentials.password = '';
        }
      };
      form.addEventListener('submit', onSubmit); cancel.addEventListener('click', onCancel); dialog.addEventListener('cancel', onDialogCancel);
      dialog.showModal();
    });
  }

  async function openPage(mount) {
    const status = document.getElementById('admin-access-status');
    const main = document.querySelector('main');
    const label = isTestDatabase ? 'Тестовая CRM' : 'Рабочая CRM';
    try {
      const session = await requireAdmin();
      if (!mount(session)) throw new Error('Не удалось открыть раздел.');
      const name = session.profile.full_name?.trim() || 'Администратор';
      const initials = name.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
      for (const [field, value] of Object.entries({ name, email: session.user.email || '', initials })) {
        const element = document.querySelector('[data-admin-' + field + ']');
        if (element) element.textContent = value;
      }
      const badge = document.getElementById('schedule-connection-badge');
      if (badge) badge.textContent = label + ' · подключена';
      status.remove();
      main.style.removeProperty('display');
    } catch (error) {
      status.textContent = error.message || 'Не удалось проверить доступ.';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'ml-3 rounded-full border bg-white px-4 py-2';
      retry.textContent = 'Повторить вход';
      retry.onclick = () => root.location.reload();
      status.append(retry);
    }
  }

  root.YORK_ADMIN_SESSION = Object.freeze({ requireAdmin, openPage });
})(typeof window !== 'undefined' ? window : globalThis);
