const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync('cast-admin-login.js', 'utf8');
function storage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return { getItem: k => data.get(k) || null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}
function browser(hash = '', nonce = '', shared = storage()) {
  const context = { window: {}, location: { hash, pathname: '/cast/cast-admin.html', search: '', assign(url) { this.assigned = url; } },
    history: { replaceState() {} }, localStorage: shared, sessionStorage: storage({ 'cast-admin-login-state': nonce }),
    URLSearchParams, Uint8Array, crypto: require('node:crypto').webcrypto,
    fetch: async () => new Response('{}', { status: 503 }) };
  vm.runInNewContext(source, context);
  return context;
}
test('login return requires matching browser nonce', () => {
  assert.equal(browser('#cast-session=fake&state=wrong', 'expected').window.castAdminLogin.connected, false);
  const ctx = browser('#cast-session=encrypted-test&state=expected', 'expected');
  assert.equal(ctx.window.castAdminLogin.connected, true);
  assert.equal(ctx.window.castAdminLogin.returned, true);
  assert.equal(ctx.sessionStorage.getItem('cast-admin-login-state'), null);
});
test('transient auth service failure does not discard saved login', async () => {
  const ctx = browser('#cast-session=encrypted-test&state=expected', 'expected');
  await assert.rejects(ctx.window.castAdminLogin.refresh());
  assert.equal(ctx.window.castAdminLogin.connected, true);
  ctx.fetch = async () => new Response('{}', { status: 401 });
  assert.equal(await ctx.window.castAdminLogin.refresh(), false);
  assert.equal(ctx.window.castAdminLogin.connected, false);
});
test('a fresh page validates the saved session, including after a network interruption', async () => {
  const key = 'cast-admin-session-v1', shared = storage({[key]: 'fixture-one'});
  const ctx = browser('', '', shared);
  ctx.fetch = async () => { throw new TypeError('offline'); };
  await assert.rejects(ctx.window.castAdminLogin.refresh());
  assert.equal(shared.getItem(key), 'fixture-one');
  const reopened = browser('', '', shared);
  reopened.fetch = async (url,opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer fixture-one');
    return Response.json({session:'fixture-two'});
  };
  assert.equal(await reopened.window.castAdminLogin.refresh(),true);
  assert.equal(shared.getItem(key),'fixture-two');
  assert.equal(reopened.location.assigned, undefined);
});
test('a late 401 from the old tab cannot discard the session just renewed in another tab', async () => {
  const key = 'cast-admin-session-v1', shared = storage({[key]: 'fixture-old'});
  const ctx = browser('', '', shared), sent=[];
  ctx.fetch = async (url,opts) => {
    sent.push(opts.headers.Authorization);
    if(sent.length===1){shared.setItem(key,'fixture-new');return new Response(null,{status:401});}
    return Response.json({session:'fixture-confirmed'});
  };
  assert.equal(await ctx.window.castAdminLogin.refresh(),true);
  assert.deepEqual(sent,['Bearer fixture-old','Bearer fixture-new']);
  assert.equal(shared.getItem(key),'fixture-confirmed');
});
test('an incomplete service response is not a signed-out session', async () => {
  const key='cast-admin-session-v1', shared=storage({[key]:'fixture-saved'}), ctx=browser('','',shared);
  ctx.fetch=async()=>Response.json({});
  await assert.rejects(ctx.window.castAdminLogin.refresh());
  assert.equal(shared.getItem(key),'fixture-saved');
});
for (const sameTab of [true,false]) test('late success cannot undo sign-out in '+(sameTab?'this tab':'another tab'),async()=>{
  const key='cast-admin-session-v1', shared=storage({[key]:'fixture-old'}),ctx=browser('','',shared);
  let release;
  ctx.fetch=()=>new Promise(resolve=>{release=resolve});
  const pending=ctx.window.castAdminLogin.refresh();
  if(sameTab)ctx.window.castAdminLogin.clear();else shared.removeItem(key);
  release(Response.json({session:'fixture-obsolete'}));
  assert.equal(await pending,false);
  assert.equal(shared.getItem(key),null);
  assert.equal(ctx.window.castAdminLogin.connected,false);
});
test('late success does not overwrite a newer stored credential',async()=>{
  const key='cast-admin-session-v1', shared=storage({[key]:'fixture-old'}),ctx=browser('','',shared);
  const sent=[];
  ctx.fetch=async (url,options)=>{
    sent.push(options.headers.Authorization);
    if(sent.length===1)return {ok:true,status:200,async json(){
      shared.setItem(key,'fixture-new');
      return {session:'fixture-obsolete'};
    }};
    assert.equal(shared.getItem(key),'fixture-new');return Response.json({session:'fixture-current'});
  };
  assert.equal(await ctx.window.castAdminLogin.refresh(),true);
  assert.deepEqual(sent,['Bearer fixture-old','Bearer fixture-new']);
  assert.equal(shared.getItem(key),'fixture-current');
});
test('draft survives reload without storing publishing credentials or replacing conflict baseline', () => {
  const admin = fs.readFileSync('cast-admin.js', 'utf8');
  const start = admin.indexOf('  function savePendingDraft()');
  const end = admin.indexOf('  function startGithubLogin()', start);
  const ctx = { localStorage: storage(), draftStorageKey: 'test', members: [{ id: 'synthetic', age: '29' }],
    categoryDefinitions: [{ key: 'women' }], siteSettings: { heroTitle: 'test' },
    baseDataSource: 'base', basePhotographersSource: '', baseCategoriesSource: '', baseAuthSource: '', baseSiteSettingsSource: '',
    githubToken: 'DO-NOT-STORE', authConfig: { private: 'DO-NOT-STORE' },
    showToast() {}, normalizeCategoryDefinitions: x => x, normalizeSiteSettings: x => x,
    elements: { publishChanges: {} }, syncCategoryOptions() {}, renderProfiles() {}, setSyncStatus() {}, dataDirty: false };
  vm.createContext(ctx); vm.runInContext(admin.slice(start, end), ctx);
  assert.equal(ctx.savePendingDraft(), true);
  assert.ok(!ctx.localStorage.getItem('test').includes('DO-NOT-STORE'));
  ctx.members = []; ctx.baseDataSource = 'new remote';
  assert.equal(ctx.restorePendingDraft(), true);
  assert.equal(ctx.members[0].age, '29');
  assert.equal(ctx.baseDataSource, 'base');
  assert.equal(ctx.dataDirty, true);
  ctx.clearPendingDraft(); assert.equal(ctx.restorePendingDraft(), false);
});
