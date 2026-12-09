(function () {
  'use strict';
  const service = 'https://cast-admin-anas3719.vercel.app';
  const key = 'cast-admin-session-v1';
  const stateKey = 'cast-admin-login-state';
  let session = '';
  let returned = false;
  let error = '';
  let checkedAt = 0;
  let stored = false;
  let generation = 0;
  let refreshPromise;
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (fragment.has('cast-session') || fragment.has('cast-login-error')) {
    history.replaceState(null, '', location.pathname + location.search);
    try {
      const expected = sessionStorage.getItem(stateKey);
      sessionStorage.removeItem(stateKey);
      if (expected && fragment.get('state') === expected && fragment.get('cast-session')) {
        session = fragment.get('cast-session');
        localStorage.setItem(key, session);
        stored = true;
        returned = true;
      } else error = 'لم يكتمل تسجيل الدخول. تأكد من حسابك وتثبيت تطبيق الكاست على مستودع cast.';
    } catch { error = 'تعذر حفظ جلسة الدخول في هذا المتصفح.'; }
  }
  function syncSaved() {
    try {
      const value = localStorage.getItem(key);
      if (value && value !== session) { session = value; checkedAt = 0; }
      if (!value && stored) { session = ''; checkedAt = 0; generation++; }
      stored = Boolean(value);
    } catch { /* In-memory login still works. */ }
  }
  syncSaved();
  function clear() {
    generation++;
    stored = false;
    session = '';
    checkedAt = 0;
    try { localStorage.removeItem(key); } catch { /* Storage can be disabled. */ }
  }
  async function refresh() {
    syncSaved();
    if (!session) return false;
    if (Date.now() - checkedAt < 120000) return true;
    if (refreshPromise) return refreshPromise;
    const start = generation;
    const performRefresh = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        syncSaved();
        if (!session || generation !== start) return false;
        const sent = session;
        const response = await fetch(`${service}/api/auth?action=session`, {
          method: 'POST', headers: { Authorization: `Bearer ${sent}` }, cache: 'no-store',
        });
        const renewed = response.ok ? (await response.json()).session : null;
        // A response belongs only to the credential we sent, not a newer login.
        syncSaved();
        if (!session || generation !== start) return false;
        if (session !== sent) continue;
        if (response.status === 401) { clear(); return false; }
        if (!response.ok || typeof renewed !== 'string' || !renewed)
          throw new Error('خدمة تسجيل الدخول غير متاحة مؤقتًا. تعديلاتك محفوظة كمسودة.');
        session = renewed;
        try { localStorage.setItem(key, session); stored = true; } catch { /* In-memory login still works. */ }
        checkedAt = Date.now();
        return true;
      }
      throw new Error('تغيّرت جلسة الدخول. أعد المحاولة.');
    };
    refreshPromise = (typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request('cast-admin-session-refresh', performRefresh)
      : performRefresh()).finally(() => { refreshPromise = null; });
    return refreshPromise;
  }
  window.castAdminLogin = {
    get connected() { return Boolean(session); },
    get returned() { return returned; },
    get error() { return error; },
    refresh, clear,
    async connectDrive(official = false) {
      if (!await refresh()) throw new Error('سجّل الدخول بحساب GitHub أولًا.');
      const response = await fetch(`${service}/api/drive-auth?action=prepare${official ? '&destination=official' : ''}`, {
        method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${session}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'تعذر بدء ربط الدرايف.');
      const target = new URL(data.url);
      if (target.origin !== service || target.pathname !== '/api/drive-auth'
        || target.searchParams.get('action') !== 'start') throw new Error('رابط الربط غير صحيح.');
      location.assign(target.href);
    },
    async registrations(action, body = {}) {
      if (!await refresh()) throw new Error('سجّل الدخول بحساب GitHub لعرض الطلبات الخاصة.');
      return fetch('https://vmnkdbceyqudcxddvljx.supabase.co/functions/v1/cast-registration', {
        method: 'POST', cache: 'no-store',
        headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, action }),
      });
    },
    async profileEdits(action, body = {}) {
      if (!await refresh()) throw new Error('سجّل الدخول بحساب GitHub أولًا.');
      return fetch('https://vmnkdbceyqudcxddvljx.supabase.co/functions/v1/cast-profile-edit', {
        method:'POST',cache:'no-store',signal:AbortSignal.timeout(30000),
        headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},
        body:JSON.stringify({...body,action}),
      });
    },
    start() {
      const nonce = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem(stateKey, nonce);
      location.assign(`${service}/api/auth?action=start&nonce=${nonce}`);
    },
    async request(path, options = {}) {
      return fetch(`${service}/api/github`, { method: 'POST', cache: 'no-store',
        headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, method: options.method || 'GET', ...(options.body ? { body: JSON.parse(options.body) } : {}) }),
      });
    },
  };
})();
