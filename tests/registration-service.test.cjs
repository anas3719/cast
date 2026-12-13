const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, webcrypto } = require('node:crypto');
const rules = require('../cast-registration-rules.js');
const ownerHandler = require('../api/registration-owner.js');
const { seal, OWNER_ID, ORIGIN } = require('../lib/admin-auth.cjs');
process.env.SESSION_KEY = randomBytes(32).toString('base64');
global.crypto ||= webcrypto;
const response = () => ({ statusCode: 0, setHeader() {}, end(body) { this.body = body; } });
const req = body => new Request('https://vmnkdbceyqudcxddvljx.supabase.co/functions/v1/cast-registration', {
  method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('only the owner can undo a rejection, once per version, without publishing', async () => {
  const {createRegistrationHandler}=await import('../lib/registration-handler.mjs');
  const row={id:'12345678-1234-4123-8123-123456789abc',revision:2,status:'rejected'};
  let race=false;
  const db={from(table){
    assert.equal(table,'cast_registrations');
    const filters={};
    let change;
    return {
      eq(key,value){filters[key]=value;return this;},
      maybeSingle(){return {data:{...row}};},
      update(value){change=value;return this;},
      select(){
        if (!change) return this;
        assert.deepEqual(filters,{id:row.id,revision:row.revision,status:row.status});
        if(race)return {data:[]};
        Object.assign(row,change);
        return {data:[{id:row.id}]};
      }
    };
  }};
  const handler=createRegistrationHandler({db,rules,
    env:n=>({SUPABASE_URL:'https://vmnkdbceyqudcxddvljx.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic',REGISTRATION_OPEN:'true'})[n]||'',
    fetcher:async url=>{assert(url.endsWith('/registration-owner'));return Response.json({authorized:true});}});
  const call=async(action,revision=row.revision,auth=true)=>{
    const request=req({action,id:row.id,revision});
    if(auth) request.headers.set('Authorization','Bearer synthetic-owner');
    return handler(request);
  };
  assert.equal((await call('restore',2,false)).status,401);
  assert.equal((await call('restore',1)).status,409);
  race=true;
  assert.equal((await call('restore')).status,409);
  race=false;
  assert.deepEqual(await (await call('restore')).json(),{id:row.id,status:'pending'});
  assert.equal(row.revision,3);
  assert.equal((await call('restore')).status,409);
  assert.equal((await call('reject')).status,200);
  assert.equal(row.status,'rejected');
  assert.equal((await call('restore',2)).status,409);
  for(const status of ['approved','approving','expired','uploading']){
    row.status=status;
    assert.equal((await call('restore')).status,409);
    assert.equal(row.status,status);
  }
});

test('notification count is owner-only and contains no applicant details', async () => {
  const {createRegistrationHandler}=await import('../lib/registration-handler.mjs');
  const query={select(_fields,opts){assert.deepEqual(opts,{count:'exact',head:true});return query;},eq(k,v){assert.equal(k,'status');assert.equal(v,'pending');return Promise.resolve({count:7,data:null,error:null});}};
  const handler=createRegistrationHandler({rules,db:{from:()=>query},env:n=>({SUPABASE_URL:'https://vmnkdbceyqudcxddvljx.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic',REGISTRATION_OPEN:'true',APPROVAL_PIPELINE_READY:'true'})[n]||'',fetcher:async()=>Response.json({authorized:true})});
  assert.equal((await handler(req({action:'count'}))).status,401);
  const request=new Request('https://test.invalid',{method:'POST',headers:{Origin:ORIGIN,Authorization:'Bearer synthetic','Content-Type':'application/json'},body:'{"action":"count"}'});
  const r=await handler(request);assert.equal(r.status,200);assert.deepEqual(await r.json(),{count:7});
});
test('intake stores normalized local or international contact without exposing it in its receipt', async () => {
  const { createRegistrationHandler } = await import('../lib/registration-handler.mjs');
  for (const whatsapp of ['0500000000', '500000000', '+966500000000', '00966500000000', '966500000000']) {
    let stored, captchaCalls = 0;
    const handler = createRegistrationHandler({ rules,
      db: { rpc: async (name, args) => {
        assert.equal(name, 'cast_reserve_registration');
        stored = args.fields.whatsapp;
        return { data: null };
      } },
      env: name => ({ SUPABASE_URL: 'https://vmnkdbceyqudcxddvljx.supabase.co',
        REGISTRATION_OPEN: 'true', APPROVAL_PIPELINE_READY: 'true',
        TURNSTILE_SECRET: 'synthetic-secret', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-key' })[name] || '',
      fetcher: async url => {
        assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
        captchaCalls++;
        return Response.json({ success: true, hostname: 'anas3719.github.io', action: 'cast-register' });
      },
    });
    const id = '12345678-1234-4123-8123-123456789abc';
    const result = await handler(req({ action: 'create', id, ticket: 'a'.repeat(64), challenge: 'synthetic-challenge',
      fields: { name: 'اختبار محلي فقط', gender: 'male', age: '25', height: '175', weight: '70',
        nationality: '', speaking: 'yes', whatsapp, worksMode: 'upload' },
      files: Array.from({ length: 3 }, (_, index) => ({ name: `synthetic-${index}.jpg`, type: 'image/jpeg', size: 1000 })),
    }));
    assert.equal(result.status, 200, whatsapp);
    assert.equal(stored, '+966500000000');
    assert.equal(captchaCalls, 1);
    assert.deepEqual(await result.json(), { id, status: 'uploading' });
  }
});

test('owner review saves without a count and ignores retired count input', async () => {
  const { createRegistrationHandler } = await import('../lib/registration-handler.mjs');
  for (const reviewedCount of [undefined, 17]) {
    const record = { id:'12345678-1234-4123-8123-123456789abc', revision:1, status:'pending',
      works_mode:'drive', supplied_folder_url:'https://drive.google.com/drive/folders/SyntheticFolderOnly123',
      drive_reviewed_count:null };
    let saved;
    const query = { select:()=>query, eq:()=>query, maybeSingle:async()=>({ data:record }), order:async()=>({ data:[] }) };
    const handler = createRegistrationHandler({ rules,
      db:{ from:()=>query, rpc:async(name,args)=>{
        assert.equal(name,'cast_edit_registration'); saved=args.fields;
        return { data:{ ...record, ...saved, revision:2 } };
      } }, env:name=>name==='SUPABASE_URL'?'https://vmnkdbceyqudcxddvljx.supabase.co':'',
      fetcher:async()=>Response.json({ authorized:true }) });
    const request=req({ action:'edit', id:record.id, revision:1, fields:{ name:'Synthetic review', gender:'male',
      age:25,height:175,weight:70,speaking:'yes',whatsapp:'+966500000000',ownerNote:'',accessible:true,
      ...(reviewedCount===undefined?{}:{reviewedCount}) } });
    request.headers.set('Authorization','Bearer synthetic-owner');
    assert.equal((await handler(request)).status,200);
    assert.equal(saved.accessible,true);
    assert.equal(saved.reviewedCount,null);
  }
});

test('review list excludes published registrations without deleting their private records',async()=>{
  const {createRegistrationHandler}=await import('../lib/registration-handler.mjs');
  let statuses,selected,limit,ordered;
  const query={select:fields=>(selected=fields,query),in:(key,values)=>(assert.equal(key,'status'),statuses=values,query),
    order:(key)=>(ordered=key,query),limit:async value=>(limit=value,{data:[{id:'pending-only',status:'pending'}]})};
  const handler=createRegistrationHandler({db:{from:table=>(assert.equal(table,'cast_registrations'),query)},rules,
    env:name=>name==='SUPABASE_URL'?'https://vmnkdbceyqudcxddvljx.supabase.co':'',
    fetcher:async()=>Response.json({authorized:true})});
  const request=req({action:'list'});request.headers.set('Authorization','Bearer synthetic-owner');
  const result=await handler(request);
  assert.equal(result.status,200);assert.deepEqual(statuses,['pending','approving','rejected']);
  assert.equal(limit,200);assert.equal(ordered,'created_at');assert.ok(!selected.includes('whatsapp'));
  assert.deepEqual((await result.json()).records,[{id:'pending-only',status:'pending'}]);
});
test('official connection storage rejects missing folder selections and read-only destinations before changing data',async()=>{
  const {createRegistrationHandler}=await import('../lib/registration-handler.mjs');
  const destinations=require('../lib/drive-destinations.cjs');let writes=0;
  for (const writable of [false,true]) {
    const handler=createRegistrationHandler({db:{rpc(){writes++;throw Error('Must not store');},from(){writes++;throw Error('Must not mutate');}},rules,
      env:name=>name==='SUPABASE_URL'?'https://vmnkdbceyqudcxddvljx.supabase.co':'',
      fetcher:async url=>Response.json(url.includes('registration-owner')?{authorized:true}:
        url.includes('drive-auth')?{valid:true}:{ready:true,officialFoldersReady:false})});
    const request=req({action:'drive-store',connection:'sealed-only',destination:'official',
      pickedIds:writable?destinations.FILE_IDS:destinations.FILE_IDS.slice(1)});
    request.headers.set('Authorization','Bearer synthetic-owner');
    assert.equal((await handler(request)).status,400);
  }
  assert.equal(writes,0);
});
test('official storage respects an active-approval conflict and never starts migration',async()=>{
  const {createRegistrationHandler}=await import('../lib/registration-handler.mjs');
  const destinations=require('../lib/drive-destinations.cjs');let rpcCalls=0;
  const handler=createRegistrationHandler({db:{rpc:async(name,args)=>{
    assert.equal(name,'cast_set_official_drive');assert.deepEqual(args,{sealed_connection:'sealed-only'});rpcCalls++;
    return {error:{code:'P0003'}};
  },from(){throw Error('No migration on a conflict');}},rules,
    env:name=>name==='SUPABASE_URL'?'https://vmnkdbceyqudcxddvljx.supabase.co':'',
    fetcher:async url=>Response.json(url.includes('registration-owner')?{authorized:true}:
      url.includes('drive-auth')?{valid:true}:{ready:true,officialFoldersReady:true})});
  const request=req({action:'drive-store',connection:'sealed-only',destination:'official',pickedIds:destinations.FILE_IDS});
  request.headers.set('Authorization','Bearer synthetic-owner');
  assert.equal((await handler(request)).status,409);assert.equal(rpcCalls,1);
});
test('verified official storage returns before migration and a separate owner action moves only approved database folders',async()=>{
  const {createRegistrationHandler}=await import('../lib/registration-handler.mjs');
  const destinations=require('../lib/drive-destinations.cjs');let stored=false,migrated=false;
  const query={select:fields=>(assert.equal(fields,'id,category,drive_folder_id'),query),
    eq:(key,value)=>(assert.equal(key,'status'),assert.equal(value,'approved'),query),order:()=>query,
    range:async(start,end)=>(assert.equal(start,0),assert.equal(end,19),{data:[{id:'synthetic-request',category:'boys',drive_folder_id:'synthetic-person-folder'}]})};
  const integrationQuery={select:()=>integrationQuery,eq:()=>integrationQuery,
    maybeSingle:async()=>({data:{root_folder_id:destinations.ROOT,encrypted_connection:'sealed-only'}})};
  const handler=createRegistrationHandler({db:{rpc:async()=>{stored=true;return {data:null};},
    from:table=>table==='cast_registration_integrations'?integrationQuery:query},rules,
    env:name=>name==='SUPABASE_URL'?'https://vmnkdbceyqudcxddvljx.supabase.co':'',
    fetcher:async(url,options)=>{
      if(url.includes('registration-owner'))return Response.json({authorized:true});
      if(url.includes('drive-auth'))return Response.json({valid:true});
      const body=JSON.parse(options.body);
      if(body.action==='health')return Response.json({ready:true,officialFoldersReady:true});
      assert.equal(stored,true);assert.equal(body.action,'migrate');
      assert.deepEqual(body.records,[{id:'synthetic-request',category:'boys',folderId:'synthetic-person-folder'}]);
      migrated=true;return Response.json({migrated:1});
    }});
  const request=req({action:'drive-store',connection:'sealed-only',destination:'official',pickedIds:destinations.FILE_IDS});
  request.headers.set('Authorization','Bearer synthetic-owner');
  const result=await handler(request);assert.equal(result.status,200);assert.equal(stored,true);assert.equal(migrated,false);
  const data=await result.json();assert.deepEqual(data,{connected:true,destination:'official',migrationPending:true});
  assert.ok(!JSON.stringify(data).includes('sealed-only'));
  const migration=req({action:'drive-migrate',offset:0});migration.headers.set('Authorization','Bearer synthetic-owner');
  const migratedResponse=await handler(migration);assert.equal(migratedResponse.status,200);assert.equal(migrated,true);
  assert.deepEqual(await migratedResponse.json(),{migrated:1,nextOffset:null});
});

test('owner verification never rotates credentials or discloses them', async () => {
  const original = global.fetch;
  let calls = 0;
  global.fetch = async url => { calls++; assert.equal(url, 'https://api.github.com/user'); return Response.json({ id: OWNER_ID }); };
  try {
    const token = await seal({ sub: OWNER_ID, accessToken: 'PRIVATE-SYNTHETIC', refreshToken: 'PRIVATE-REFRESH',
      accessExpires: Date.now() + 3600000 }, 'cast-session');
    const result = response();
    await ownerHandler({ method: 'POST', headers: { origin: ORIGIN, authorization: `Bearer ${token}` } }, result);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(JSON.parse(result.body), { authorized: true });
    assert.equal(calls, 1);
    assert.ok(!result.body.includes('PRIVATE'));
    const expired = await seal({ sub: OWNER_ID, accessToken: 'x', accessExpires: 0 }, 'cast-session');
    const denied = response();
    await ownerHandler({ method: 'POST', headers: { origin: ORIGIN, authorization: `Bearer ${expired}` } }, denied);
    assert.equal(denied.statusCode, 401); assert.equal(calls, 1);
  } finally { global.fetch = original; }
});

test('owner verification rejects wrong origin and missing credentials', async () => {
  for (const origin of [ORIGIN, 'https://other.example']) {
    const result = response(); await ownerHandler({ method: 'POST', headers: { origin } }, result);
    assert.equal(result.statusCode, origin === ORIGIN ? 401 : 403);
  }
});

test('private API fails closed without readiness, owner verification, or correct project', async () => {
  const { createRegistrationHandler } = await import('../lib/registration-handler.mjs');
  let dbCalls = 0;
  const db = { from() { dbCalls++; throw new Error('Must not access private storage'); } };
  const env = name => name === 'SUPABASE_URL' ? 'https://vmnkdbceyqudcxddvljx.supabase.co' : '';
  const handler = createRegistrationHandler({ db, rules, env, fetcher: async () => Response.json({ authorized: false }, { status: 401 }) });
  const availability = await handler(req({ action: 'availability' }));
  assert.deepEqual(await availability.json(), { open: false, siteKey: '' });
  assert.equal((await handler(req({ action: 'create' }))).status, 503);
  assert.equal((await handler(req({ action: 'list' }))).status, 401);
  assert.equal((await handler(req({ action: 'uploads', id: 'bad' }))).status, 400);
  assert.equal(dbCalls, 0);
  const prematureOpen = createRegistrationHandler({ db, rules, env: name => ({
    SUPABASE_URL: 'https://vmnkdbceyqudcxddvljx.supabase.co', REGISTRATION_OPEN: 'true',
    TURNSTILE_SECRET: 'synthetic', TURNSTILE_SITE_KEY: 'synthetic',
  })[name] || '' });
  assert.equal((await prematureOpen(req({ action: 'create' }))).status, 503);
  assert.equal((await (await prematureOpen(req({ action: 'availability' }))).json()).open, false);
  const wrongProject = createRegistrationHandler({ db, rules, env: () => 'https://other.supabase.co' });
  assert.equal((await wrongProject(req({ action: 'availability' }))).status, 503);
});

test('private API caps actual request bytes and rejects missing/wrong Origin', async () => {
  const { createRegistrationHandler } = await import('../lib/registration-handler.mjs');
  const handler = createRegistrationHandler({ db: {}, rules,
    env: name => name === 'SUPABASE_URL' ? 'https://vmnkdbceyqudcxddvljx.supabase.co' : '' });
  for (const origin of ['', 'https://attacker.example']) {
    const request = new Request('https://example.com', { method: 'POST', headers: { Origin: origin }, body: '{}' });
    assert.equal((await handler(request)).status, 403);
  }
  assert.equal((await handler(req({ action: 'availability', junk: 'x'.repeat(32768) }))).status, 413);
  assert.equal((await handler(req([]))).status, 400);
});

test('anonymous ticket APIs expose no private profile even with invalid/expired ticket', async () => {
  const { createRegistrationHandler } = await import('../lib/registration-handler.mjs');
  const handler = createRegistrationHandler({ db: { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) },
    rules, env: name => name === 'SUPABASE_URL' ? 'https://vmnkdbceyqudcxddvljx.supabase.co' : '' });
  const request = req({ action: 'receipt', id: '00000000-0000-4000-8000-000000000000' });
  request.headers.set('Authorization', 'Bearer ' + 'a'.repeat(64));
  const denied = await handler(request);
  assert.equal(denied.status, 401);
  assert.deepEqual(Object.keys(await denied.json()), ['message']);
});

test('signature checks reject renamed unsupported files and distinguish images from video', async () => {
  const { matchesMedia, validatedManifest, privateView } = await import('../lib/registration-security.mjs');
  assert.equal(matchesMedia(Uint8Array.from([255, 216, 255]), 'image/jpeg'), true);
  assert.equal(matchesMedia(new TextEncoder().encode('<script>alert(1)</script>'), 'image/jpeg'), false);
  assert.equal(matchesMedia(new TextEncoder().encode('0000ftypisom'), 'video/mp4'), false);
  assert.equal(matchesMedia(new TextEncoder().encode('0000ftypisom'), 'image/heic'), false);
  assert.throws(() => validatedManifest([{ name: 'x.jpg', type: 'image/jpeg', size: 2147483649 }], rules, 'drive'));
  const privateRecord = privateView({ id: 'x', submission_token_hash: 'secret', whatsapp: '+966500000000',
    drive_upload_url: 'https://secret', owner_note: 'private', speaking: false }, []);
  assert.equal(privateRecord.privateContact.whatsapp, '+966500000000');
  assert.ok(!JSON.stringify(privateRecord).includes('secret'));
});

test('media signatures allow real ISO compatible brands and leading padding without trusting extensions', async () => {
  const {matchesMedia} = await import('../lib/registration-security.mjs');
  const atom = (type, body = Buffer.alloc(0)) => {
    const bytes = Buffer.alloc(body.length + 8);
    bytes.writeUInt32BE(bytes.length); bytes.write(type, 4, 'ascii'); body.copy(bytes, 8);
    return bytes;
  };
  const ftyp = (major, compatible = '') => atom('ftyp', Buffer.concat([
    Buffer.from(major, 'ascii'), Buffer.alloc(4), Buffer.from(compatible, 'ascii'),
  ]));
  for (const mime of ['video/mp4', 'video/quicktime']) {
    for (const header of [ftyp('isom'), ftyp('qt  '), ftyp('mp42', 'qt  '),
      Buffer.concat([atom('wide'), ftyp('qt  ')]), Buffer.concat([atom('free'), ftyp('isom')])]) {
      assert.equal(matchesMedia(header, mime), true);
    }
    for (const header of [ftyp('mif1', 'heic'), ftyp('jpeg'), Buffer.from('<html>bad.mov</html>'),
      Buffer.from([0, 0, 0, 0, 102, 116, 121, 112]), Buffer.alloc(0)]) {
      assert.equal(matchesMedia(header, mime), false);
    }
  }
  assert.equal(matchesMedia(ftyp('mif1', 'heic'), 'image/heic'), true);
  assert.equal(matchesMedia(ftyp('isom'), 'image/heic'), false);
  const legacy = Buffer.concat([atom('wide'), atom('mdat', Buffer.alloc(24))]);
  assert.equal(matchesMedia(legacy, 'video/quicktime'), true);
  assert.equal(matchesMedia(legacy, 'video/mp4'), false);
  const movie = atom('moov', atom('mvhd', Buffer.alloc(16)));
  assert.equal(matchesMedia(movie, 'video/quicktime'), true);
  assert.equal(matchesMedia(atom('moov', Buffer.from('notvideo')), 'video/quicktime'), false);
});

test('signed anonymous uploads use the signature-only TUS route without exposing server credentials', async () => {
  const { createRegistrationHandler } = await import('../lib/registration-handler.mjs');
  const id = '00000000-0000-4000-8000-000000000000';
  const file = { slot: 0, object_path: id + '/0/object', mime_type: 'image/png', declared_size: 200 };
  const db = {
    from(table) {
      const query = { select: () => query, eq: () => query,
        maybeSingle: async () => ({ data: { id, status: 'uploading', upload_expires_at: new Date(Date.now() + 60000).toISOString() } }),
        order: async () => ({ data: [file] }) };
      return query;
    },
    storage: { from: bucket => {
      assert.equal(bucket, 'cast-registration-private');
      return { createSignedUploadUrl: async (object, options) => {
        assert.equal(object, file.object_path); assert.equal(options.upsert, false);
        return { data: { token: 'synthetic-object-token' } };
      } };
    } },
  };
  const handler = createRegistrationHandler({ db, rules,
    env: name => name === 'SUPABASE_URL' ? 'https://vmnkdbceyqudcxddvljx.supabase.co' : '' });
  const request = req({ action: 'uploads', id });
  request.headers.set('Authorization', 'Bearer ' + 'a'.repeat(64));
  const result = await handler(request); assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.endpoint, 'https://vmnkdbceyqudcxddvljx.storage.supabase.co/storage/v1/upload/resumable/sign');
  assert.deepEqual(Object.keys(data).sort(), ['bucket', 'endpoint', 'uploads']);
  assert.deepEqual(data.uploads, [{ slot: 0, objectPath: file.object_path, token: 'synthetic-object-token', type: 'image/png', size: 200 }]);
  const retry = req({ action: 'uploads', id, slots: [] });
  retry.headers.set('Authorization', 'Bearer ' + 'a'.repeat(64));
  assert.deepEqual((await (await handler(retry)).json()).uploads, []);
  for (const slots of [[1], [0, 0], ['0']]) {
    const invalid = req({ action: 'uploads', id, slots });
    invalid.headers.set('Authorization', 'Bearer ' + 'a'.repeat(64));
    assert.equal((await handler(invalid)).status, 400);
  }
});

test('registration retry identity excludes rotating challenge fields and preserves applicant fields', () => {
  const fs = require('node:fs'), vm = require('node:vm'), acorn = require('acorn');
  const source = fs.readFileSync('cast-register.js', 'utf8');
  const wrapper = acorn.parse(source, { ecmaVersion: 'latest' }).body[0].expression.callee;
  const fieldsFunction = wrapper.body.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'fields');
  let challenge = 'first-proof';
  const applicant = { name: 'Synthetic', gender: 'female', age: '50', height: '170', weight: '70', nationality: '',
    speaking: 'no', ugc: 'yes', whatsapp: '+12025550123', worksMode: 'drive', folderUrl: 'https://drive.google.com/drive/folders/SyntheticFolderOnly123' };
  class FormData {
    constructor() { this.values = { ...applicant, 'cf-turnstile-response': challenge, injected: 'not-an-applicant-field' }; }
    get(key) { return this.values[key] ?? null; }
    [Symbol.iterator]() { return Object.entries(this.values)[Symbol.iterator](); }
  }
  const read = vm.runInNewContext('(' + source.slice(fieldsFunction.start, fieldsFunction.end) + ')', { FormData, form: {} });
  const first = JSON.stringify(read()); challenge = 'renewed-proof';
  assert.equal(JSON.stringify(read()), first);
  assert.deepEqual(JSON.parse(first), {...applicant,autoConsent:false,noPortrait:false});
});
