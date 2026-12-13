const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {randomBytes}=require('node:crypto');
const {seal,unseal,OWNER_ID}=require('../lib/admin-auth.cjs');
const {protect}=require('../lib/drive-auth.cjs');
const {createApprovalService,validatePlan,storageUrl,uploadUrl,confirmedOffset,CHUNK}=require('../lib/approval-service.cjs');
const {readCatalog,updateCatalog}=require('../lib/cast-catalog.cjs');
process.env.SESSION_KEY=randomBytes(32).toString('base64');
process.env.GOOGLE_CAST_CLIENT_ID='synthetic-client';
const requestId='11111111-1111-4111-8111-111111111111';
const jobId='22222222-2222-4222-8222-222222222222';
const fileId='synthetic-file-0001';
const commit='a'.repeat(40);
function plan() {
  return {jobId,requestId,revision:2,rootId:'synthetic-root-0001',folderId:'synthetic-folder-0001',
    categories:Object.fromEntries(['men','women','boys','girls','seniorMen','seniorWomen'].map(key=>[key,'synthetic-category-'+key])),
    files:[{recordId:'33333333-3333-4333-8333-333333333333',id:fileId,path:requestId+'/0/44444444-4444-4444-8444-444444444444',
      name:'صورة البروفايل.jpg',type:'image/jpeg',size:CHUNK+7}],
    profile:{id:'registration-'+requestId,name:'Synthetic Test',category:'men',folderUrl:'https://drive.google.com/drive/folders/synthetic-existing-folder',
      photoUrl:`https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`,imageTitle:'صورة البروفايل',age:'25',height:'170',weight:'70',nationality:'',speaking:'متحدث'}};
}
async function grant(value=plan()) {
  return seal({plan:value,connection:await protect({scope:'https://www.googleapis.com/auth/drive.file',access_token:'private-access',refresh_token:'private-refresh-token'}),
    owner:'Bearer '+await seal({sub:OWNER_ID,accessToken:'private-github-token',accessExpires:Date.now()+3600000},'cast-session')},'cast-approval-job','24h');
}

test('approval allows no-photo Drive and works-only uploads without shifting stored paths',()=>{
  const value=plan();
  value.noPortrait=true;
  value.worksMode='drive';
  value.files=[];
  value.profile={...value.profile,photoUrl:'',imageTitle:''};
  assert.doesNotThrow(()=>validatePlan(value));
  assert.throws(()=>validatePlan({...value,noPortrait:false}));
  const base=plan().files[0];
  const files=[1,2].map((slot)=>({...base, id:'synthetic-file-000'+slot,
    recordId:`33333333-3333-4333-8333-33333333333${slot}`,
    path:base.path.replace('/0/',`/${slot}/`),type:'video/mp4'}));
  assert.doesNotThrow(()=>validatePlan({...value,worksMode:'upload',files}));
  assert.throws(()=>validatePlan({...value,worksMode:'upload',files:files.slice(0,1)}));
  assert.throws(()=>validatePlan({...value,worksMode:'upload',files:[{...files[0],path:base.path},files[1]]}));
  assert.throws(()=>validatePlan({...value,profile:plan().profile}));
});
const makeClient=()=>({setCredentials(){},getAccessToken:async()=>({token:'synthetic-only'})});

test('catalog parser rejects execution, duplicate keys and prototype pollution without eval',()=>{
  assert.ok(readCatalog(fs.readFileSync('cast-data.js','utf8')).members.length>0);
  for(const source of ['window.castMembers=alert(1);','window.castMembers=[{id:"x",photoUrl:fetch("x")}];',
    'window.castMembers=[{id:"x",__proto__:{}}];','window.castMembers=[{id:"x",id:"y"}];','window.castMembers=[];alert(1);'])assert.throws(()=>readCatalog(source));
});

test('automatic broker verifies its one-use proof before opening Drive, and detects an existing hidden folder',async()=>{
  const {ROOT,CATEGORIES}=require('../lib/drive-destinations.cjs');
  const {createHash}=require('node:crypto');
  const token='a'.repeat(64), candidate=plan();
  const connection=await protect({scope:'https://www.googleapis.com/auth/drive.file',access_token:'private-access',refresh_token:'private-refresh-token'});
  let approved=false,duplicate=true,installations=0,allocations=0;
  const service=createApprovalService({makeClient,installation:async()=>{
    installations++;return async path=>{
      const photographer=path.includes('photographers');
      const rows=photographer&&duplicate?[{id:'older',folderUrl:candidate.profile.folderUrl,hidden:true}]:[];
      return Response.json({content:Buffer.from('window.'+(photographer?'photographers':'castMembers')+'='+JSON.stringify(rows)+';').toString('base64')});
    };
  },fetcher:async(url,opts)=>{
    if(url.includes('supabase.co')){
      const submitted=JSON.parse(opts.body);
      assert.equal(submitted.action,'auto-proof');
      assert.equal(submitted.token,token);
      assert.equal(submitted.hash,createHash('sha256').update(payload).digest('hex'));
      if(!approved)return Response.json({valid:false},{status:401});
      approved=false;return Response.json({valid:true});
    }
    if(url.includes('generateIds')){allocations++;return Response.json({ids:Array.from({length:19},(_,i)=>'allocated-file-'+i)});}
    const id=new URL(url).pathname.split('/').at(-1);
    return Response.json({id,mimeType:'application/vnd.google-apps.folder',trashed:false,
      parents:id===ROOT?[]:[ROOT],capabilities:{canAddChildren:true}});
  }});
  let payload=JSON.stringify({action:'allocate',requestId,folderUrl:candidate.profile.folderUrl,connection});
  const req={headers:{origin:'https://cast.anasomar.sa'}},call=()=>service.automatic(req,{payload,token});
  await assert.rejects(call(),{code:'connection'});assert.equal(installations,0);
  approved=true;await assert.rejects(call(),{code:'duplicate'});assert.equal(allocations,0);
  duplicate=false;approved=true;assert.equal((await call()).ids.length,19);
  await assert.rejects(call(),{code:'connection'});assert.equal(allocations,1);
  payload=JSON.stringify({action:'authorize',requestId,folderUrl:candidate.profile.folderUrl,connection,
    plan:{...candidate,rootId:ROOT,categories:CATEGORIES,profile:{...candidate.profile,ugc:'yes'}}});
  approved=true;const credentials=await unseal((await call()).grant,'cast-approval-job');
  assert.equal(credentials.automatic,true);assert.equal(credentials.owner,undefined);assert.equal(credentials.plan.profile.ugc,'yes');
});
test('new profiles follow permanent first profiles, preserve other fields, edits do not reorder',()=>{
  const source='window.castMembers = '+JSON.stringify([{id:'old',category:'men',name:'Existing',displayOrder:2,note:'keep'},
    {id:'anas-omar',category:'men',displayOrder:1},{id:'walaa',category:'women',displayOrder:1}])+';';
  const updated=readCatalog(updateCatalog(source,plan().profile)).members;
  assert.equal(updated.find(x=>x.id==='anas-omar').displayOrder,1);
  assert.equal(updated.find(x=>x.id===plan().profile.id).displayOrder,2);
  assert.equal(updated.find(x=>x.id==='old').displayOrder,3);
  assert.equal(updated.find(x=>x.id==='old').note,'keep');
  const edited=readCatalog(updateCatalog(updateCatalog(source,plan().profile),{...plan().profile,name:'Edited'})).members;
  assert.equal(edited.find(x=>x.name==='Edited').displayOrder,2);
  assert.throws(()=>updateCatalog(source,{...plan().profile,whatsapp:'+966500000000'}));
});

test('automatic publication uses the pinned catalog revision, retains visibility and refuses a new collision',async()=>{
  const value=plan();value.profile.ugc='no';
  const token=await seal({plan:value,automatic:true},'cast-approval-job','24h');
  let duplicate=true,writes=0;const blobs=[];
  const service=createApprovalService({githubCall:()=>assert.fail('owner session should not be used'),
    installation:async()=>async(path,opts={})=>{
      if(path.endsWith('/git/ref/heads/main'))return Response.json({object:{sha:commit}});
      if(path.includes('/contents/')){
        assert(path.endsWith('?ref='+commit));
        let source='<script src="cast-data.js?v=old"></script>';
        if(path.includes('cast-data.js?')){
          const rows=[{id:'preserve',hidden:true,name:'unchanged'}];
          if(duplicate)rows.push({id:'already-published',folderUrl:value.profile.folderUrl});
          source='window.castMembers='+JSON.stringify(rows)+';';
        }
        if(path.includes('photographers-data.js?'))source='window.photographers=[];';
        return Response.json({content:Buffer.from(source).toString('base64')});
      }
      if(path.includes('/git/commits/'))return Response.json({tree:{sha:'b'.repeat(40)}});
      if(path.endsWith('/git/blobs'))blobs.push(Buffer.from(JSON.parse(opts.body).content,'base64').toString());
      if(path.endsWith('/git/refs/heads/main')){
        assert.equal(JSON.parse(opts.body).force,false);writes++;
      }
      return Response.json({sha:'c'.repeat(40)});
    }});
  await assert.rejects(service.step({action:'publish',grant:token}),{code:'conflict'});assert.equal(blobs.length,0);
  duplicate=false;assert.equal((await service.step({action:'publish',grant:token})).commit,'c'.repeat(40));
  assert.equal(writes,1);
  const saved=readCatalog(blobs[0]).members;
  assert.equal(saved.find(m=>m.id==='preserve').hidden,true);
  assert.equal(saved.find(m=>m.id===value.profile.id).ugc,'no');
  assert(!blobs[0].includes('whatsapp'));
});
test('new approvals lead every category with only Anas pinned; retries and edits preserve the order',()=>{
  for (const category of ['men','women','boys','girls','seniorMen','seniorWomen']) {
    const anchor = category === 'men' ? 'anas-omar' : 'walaa';
    let source = 'window.castMembers='+JSON.stringify([
      {id:anchor,category,displayOrder:1}, {id:'old',category,displayOrder:2,note:'keep'},
    ])+';';
    const first={...plan().profile,category};
    source=updateCatalog(source,first);
    const second={...first,id:'registration-55555555-5555-4555-8555-555555555555'};
    source=updateCatalog(source,second);
    const ordered=readCatalog(source).members.sort((a,b)=>a.displayOrder-b.displayOrder);
    assert.equal(ordered[0].id,category==='men'?'anas-omar':second.id);
    assert.equal(ordered[category==='men'?1:0].id,second.id);
    assert.equal(ordered[category==='men'?2:1].id,first.id);
    assert.equal(updateCatalog(source,second),source);
    assert.equal(readCatalog(updateCatalog(source,{...first,name:'Edited'})).members.find(x=>x.id===first.id).displayOrder,
      category==='men'?3:2);
  }
});
test('approval order follows the owner action, not which media transfer finishes first',()=>{
  const older={...plan().profile,category:'women'};
  const newer={...older,id:'registration-55555555-5555-4555-8555-555555555555'};
  let source=updateCatalog('window.castMembers=[];',newer,{approvalOrder:2000});
  source=updateCatalog(source,older,{approvalOrder:1000});
  const sorted=readCatalog(source).members.sort((a,b)=>a.displayOrder-b.displayOrder);
  assert.equal(sorted[0].id,newer.id);assert.equal(sorted[1].id,older.id);
  assert.equal(updateCatalog(source,older,{approvalOrder:1000}),source);
});
test('approval completion removes only that request from the review UI',()=>{
  const source=fs.readFileSync('cast-registrations.js','utf8');
  const tree=require('acorn').parse(source,{ecmaVersion:2024});
  const fn=tree.body[0].expression.callee.body.body.find(node=>node.type==='FunctionDeclaration'&&node.id.name==='render');
  let removed=0,cleared=0;
  const context={refreshTimer:0,clearTimeout(){},reviewMode:'requests',record:{id:requestId},dirty:true,uncertain:true,status:{},
    list:{querySelector:selector=>{assert.ok(selector.includes(requestId));return {remove(){removed++;}};}},
    editor:{replaceChildren(){cleared++;}},value:{id:requestId,status:'approved'}};
  require('node:vm').runInNewContext(source.slice(fn.start,fn.end)+';render(value);',context);
  assert.equal(removed,1);assert.equal(cleared,1);assert.equal(context.record,null);
  assert.equal(context.dirty,false);assert.equal(context.uncertain,false);assert.ok(context.status.textContent.includes('تم الاعتماد'));
});
test('a lost connection acknowledgement reconciles the saved official destination instead of requesting new access',async()=>{
  const source=fs.readFileSync('cast-registrations.js','utf8'),tree=require('acorn').parse(source,{ecmaVersion:2024});
  const fn=tree.body[0].expression.callee.body.body.find(node=>node.type==='FunctionDeclaration'&&node.id.name==='checkDrive');
  let writable=true,syncs=0;
  const context={request:async()=>({connected:true,approvalReady:true,officialFoldersConfigured:true,officialFoldersReady:writable}),
    pipelineReady:false,officialConfigured:false,officialButton:{},officialLabel:{},window:{},
    document:{querySelector(){return null;}},record:null,writing:false,uncertain:false,driveStatus:{},
    driveReturn:'failed',driveFailure:'failed',driveButton:{},syncApprovedFolders:async()=>{syncs++;context.driveStatus.textContent='Verified existing destination';}};
  require('node:vm').runInNewContext(source.slice(fn.start,fn.end),context);
  await context.checkDrive();assert.equal(syncs,1);assert.equal(context.pipelineReady,true);
  assert.equal(context.driveStatus.textContent,'Verified existing destination');assert.equal(context.driveReturn,null);
  writable=false;context.driveReturn='failed';await context.checkDrive();
  assert.equal(syncs,1);assert.equal(context.pipelineReady,false);
});
test('official destination folders are verified without renaming or altering existing category folders',async()=>{
  const destinations=require('../lib/drive-destinations.cjs');
  const value={...plan(),rootId:destinations.ROOT,categories:destinations.CATEGORIES};
  const writes=[];
  const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
    if(options.method==='POST') { writes.push(JSON.parse(options.body));return Response.json({id:value.folderId}); }
    assert.equal(options.method,undefined);
    if(url.includes('/'+value.folderId+'?'))return new Response(null,{status:404});
    return Response.json({mimeType:'application/vnd.google-apps.folder',parents:[destinations.ROOT],capabilities:{canAddChildren:true}});
  }});
  await service.step({action:'folders',grant:await grant(value)});
  assert.equal(writes.length,1);
  assert.equal(writes[0].parents[0],destinations.CATEGORIES.men);
  assert.equal(writes[0].id,value.folderId);
});
test('inaccessible or wrongly mapped official folders fail closed without creating replacements',async()=>{
  const destinations=require('../lib/drive-destinations.cjs');
  for (const wrongMapping of [false,true]) {
    const value={...plan(),rootId:destinations.ROOT,categories:wrongMapping?plan().categories:destinations.CATEGORIES};
    let writes=0;
    const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
      if(options.method)writes++;return new Response(null,{status:404});
    }});
    await assert.rejects(service.step({action:'folders',grant:await grant(value)}));
    assert.equal(writes,0);
  }
});
test('approved folder migration preserves IDs and names, changes only verified parents, and is idempotent',async()=>{
  const destinations=require('../lib/drive-destinations.cjs');const original=global.fetch;
  global.fetch=async()=>Response.json({id:OWNER_ID});
  let moved=false,writes=0;
  try {
    const sealed=await unseal(await grant(),'cast-approval-job');
    const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
      if(options.method==='PATCH') {
        assert.equal(new URL(url).searchParams.get('addParents'),destinations.CATEGORIES.men);
        assert.equal(new URL(url).searchParams.get('removeParents'),destinations.LEGACY_CATEGORIES.men);
        assert.deepEqual(JSON.parse(options.body),{name:'Existing owner name'});
        moved=true;writes++;return Response.json({id:plan().folderId});
      }
      assert.equal(options.method,undefined);
      if(url.includes('/'+plan().folderId+'?'))return Response.json({name:'Existing owner name',mimeType:'application/vnd.google-apps.folder',
        parents:[moved?destinations.CATEGORIES.men:destinations.LEGACY_CATEGORIES.men],appProperties:{anasCastRegistration:requestId}});
      return Response.json({mimeType:'application/vnd.google-apps.folder',parents:[destinations.ROOT],capabilities:{canAddChildren:true}});
    }});
    const body={action:'migrate',connection:sealed.connection,records:[{id:requestId,folderId:plan().folderId,category:'men'}]};
    const req={headers:{origin:'https://anas3719.github.io',authorization:sealed.owner}};
    assert.deepEqual(await service.authorize(req,body),{migrated:1});assert.equal(writes,1);
    assert.deepEqual(await service.authorize(req,body),{migrated:1});assert.equal(writes,1);
  } finally {global.fetch=original;}
});
test('migration cannot move an unrelated folder, remove unrelated parents, or bypass read-only categories',async()=>{
  const destinations=require('../lib/drive-destinations.cjs');const original=global.fetch;
  global.fetch=async()=>Response.json({id:OWNER_ID});
  try {
    const sealed=await unseal(await grant(),'cast-approval-job');
    for(const reason of ['marker','parent','readonly']) {
      let writes=0;
      const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
        if(options.method)writes++;
        if(url.includes('/'+plan().folderId+'?'))return Response.json({name:'Keep',mimeType:'application/vnd.google-apps.folder',
          parents:[reason==='parent'?'unrelated-folder-0001':destinations.LEGACY_CATEGORIES.men],
          appProperties:{anasCastRegistration:reason==='marker'?jobId:requestId}});
        return Response.json({mimeType:'application/vnd.google-apps.folder',parents:[destinations.ROOT],capabilities:{canAddChildren:reason!=='readonly'}});
      }});
      await assert.rejects(service.authorize({headers:{origin:'https://anas3719.github.io',authorization:sealed.owner}},
        {action:'migrate',connection:sealed.connection,records:[{id:requestId,folderId:plan().folderId,category:'men'}]}));
      assert.equal(writes,0);
    }
  } finally {global.fetch=original;}
});
test('grant manifests and transport reject private fields, oversized files and SSRF',()=>{
  assert.equal(CHUNK,8*1024*1024);
  assert.equal(CHUNK%(256*1024),0);
  assert.equal(validatePlan(plan()).jobId,jobId);
  assert.throws(()=>validatePlan({...plan(),profile:{...plan().profile,whatsapp:'private'}}));
  const large=plan();large.files[0].size=2147483649;assert.throws(()=>validatePlan(large));
  const file=plan().files[0];
  for(const url of ['http://localhost/','https://evil.example/a','https://vmnkdbceyqudcxddvljx.supabase.co/storage/v1/object/sign/other/'+file.path+'?token=x'])assert.throws(()=>storageUrl(url,file));
  assert.equal(storageUrl('https://vmnkdbceyqudcxddvljx.supabase.co/storage/v1/object/sign/cast-registration-private/'+file.path+'?token=x',file).includes(file.path),true);
  assert.equal(new URL(storageUrl('https://vmnkdbceyqudcxddvljx.supabase.co/storage/v1/object/sign/cast-registration-private/'+file.path+'?token=x',file)).hostname,'vmnkdbceyqudcxddvljx.storage.supabase.co');
  assert.throws(()=>uploadUrl('https://evil.example/upload'));
  assert.equal(confirmedOffset(new Response(null,{status:308,headers:{range:'bytes=0-7'}}),20),8);
  assert.throws(()=>confirmedOffset(new Response(null,{status:308,headers:{range:'bytes=0-20'}}),20));
});
test('upload session is persisted before bytes and is purpose-bound/encrypted',async()=>{
  let calls=0;
  const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
    calls++;if(url.includes('/drive/v3/files/'+fileId+'?'))return new Response(null,{status:404});
    assert.equal(options.method,'POST');return new Response(null,{status:200,headers:{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=private-session'}});
  }});
  const result=await service.step({action:'upload',grant:await grant(),slot:0});
  assert.equal(calls,2);assert.equal(result.offset,0);assert.equal(result.complete,false);
  assert.ok(!result.handle.includes('private-session'));
  const handle=await unseal(result.handle,'cast-drive-upload');assert.equal(handle.fileId,fileId);
  await assert.rejects(unseal(result.handle,'cast-session'));
});
test('resume probes server offset and bounds chunk length instead of trusting stale client offset',async()=>{
  const value=plan();value.files[0].size=CHUNK+7;
  const handle=await seal({jobId,fileId,url:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=private'},'cast-drive-upload','7d');
  let sent=0;
  const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
    if(url.startsWith('https://www.googleapis.com/')) assert.equal(options.redirect,'manual');
    if(url.includes('/drive/v3/files/'+fileId+'?'))return sent?Response.json({id:fileId,size:CHUNK+7,mimeType:'image/jpeg',
      parents:[value.folderId],appProperties:{anasCastRegistration:requestId}}):new Response(null,{status:404});
    if(url.includes('.supabase.co/')){
      const slice=JSON.parse(options.body);assert.equal(slice.offset,CHUNK);assert.equal(slice.end,CHUNK+6);
      assert.equal(slice.fileId,value.files[0].recordId);
      return new Response(new Uint8Array(7),{status:206,headers:{'content-range':`bytes ${CHUNK}-${CHUNK+6}/${CHUNK+7}`}});
    }
    if(options.headers['Content-Length']==='0')return new Response(null,{status:308,headers:{range:`bytes=0-${CHUNK-1}`}});
    sent++;assert.equal(options.body.byteLength,7);return new Response(null,{status:308,headers:{range:`bytes=0-${CHUNK+6}`}});
  }});
  const result=await service.step({action:'upload',grant:await grant(value),slot:0,handle,offset:0,
    source:{ticket:'a'.repeat(64),lease:jobId}});
  assert.equal(sent,1);assert.equal(result.offset,CHUNK+7);
  assert.equal(result.complete,true);
});
test('GitHub idempotence reconciles a lost publish receipt without another commit',async()=>{
  let writes=0;
  const service=createApprovalService({githubCall:async(path,token,options={})=>{
    if(options.method)writes++;
    if(path==='/user')return Response.json({id:OWNER_ID});
    if(path.includes('/contents/'))return Response.json({content:Buffer.from('window.castMembers='+JSON.stringify([plan().profile])+';').toString('base64')});
    return Response.json({object:{sha:commit}});
  }});
  assert.deepEqual(await service.step({action:'publish',grant:await grant()}),{commit});assert.equal(writes,0);
});

test('transfer timeouts identify only the safe provider stage and retain resumable state',async()=>{
  const value=plan();
  const handle=await seal({jobId,fileId,url:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=private'},'cast-drive-upload','7d');
  for(const stage of ['source-range','source-read','drive-upload']) {
    const service=createApprovalService({makeClient,fetcher:async(url,options)=>{
      if(url.includes('/drive/v3/files/'+fileId+'?'))return new Response(null,{status:404});
      if(options.headers['Content-Length']==='0')return new Response(null,{status:308});
      if(url.includes('.supabase.co/')) {
        if(stage==='source-range')throw new DOMException('private transport detail','TimeoutError');
        const body=stage==='source-read'?new ReadableStream({pull(controller){controller.error(new DOMException('private transport detail','TimeoutError'));}}):new Uint8Array(CHUNK);
        return new Response(body,{status:206,headers:{'content-range':`bytes 0-${CHUNK-1}/${value.files[0].size}`}});
      }
      throw new DOMException('private transport detail','TimeoutError');
    }});
    await assert.rejects(service.step({action:'upload',grant:await grant(value),slot:0,handle,offset:0,
      source:{ticket:'a'.repeat(64),lease:jobId}}),failure=>failure.stage===stage && failure.name==='TimeoutError');
  }
});
test('all bytes acknowledged without finalized Drive metadata cannot advance the transfer',async()=>{
  const value=plan();value.files[0].size=7;
  const handle=await seal({jobId,fileId,url:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=private'},'cast-drive-upload','7d');
  let sourceReads=0;
  const service=createApprovalService({makeClient,fetcher:async(url)=>{
    if(url.includes('/drive/v3/files/'+fileId+'?'))return new Response(null,{status:404});
    if(url.includes('.supabase.co/'))sourceReads++;
    return new Response(null,{status:308,headers:{range:'bytes=0-6'}});
  }});
  await assert.rejects(service.step({action:'upload',grant:await grant(value),slot:0,handle,offset:0}),error=>error.code==='retry');
  assert.equal(sourceReads,0);
});
test('publication updates catalog and HTML cache versions atomically and retries concurrent commits',async()=>{
  let attempts=0;const blobs=new Map();let tree;
  const concurrent={id:'concurrent-owner-profile',name:'Keep owner edit',category:'women',note:'Private-independent-public-note'};
  const service=createApprovalService({githubCall:async(path,token,options={})=>{
    if(path==='/user')return Response.json({id:OWNER_ID});
    if(path.includes('/contents/cast-data.js'))return Response.json({sha:'source-'+attempts,
      content:Buffer.from('window.castMembers='+JSON.stringify(attempts?[concurrent]:[])+';').toString('base64')});
    if(path.includes('/contents/'))return Response.json({content:Buffer.from('<script src="cast-data.js?v=old"></script>').toString('base64')});
    if(path.endsWith('/git/ref/heads/main'))return Response.json({object:{sha:String(attempts).repeat(40)}});
    if(path.includes('/git/commits/') && !options.method)return Response.json({tree:{sha:'base-'+attempts}});
    const body=JSON.parse(options.body);
    if(path.endsWith('/git/blobs')){const sha='blob-'+blobs.size;blobs.set(sha,Buffer.from(body.content,'base64').toString('utf8'));return Response.json({sha});}
    if(path.endsWith('/git/trees')){tree=body;return Response.json({sha:'tree-'+attempts});}
    if(path.endsWith('/git/commits'))return Response.json({sha:commit});
    if(path.endsWith('/git/refs/heads/main')){assert.equal(body.force,false);return ++attempts===1?Response.json({}, {status:409}):Response.json({object:{sha:commit}});}
    throw new Error('Unexpected route');
  }});
  assert.deepEqual(await service.step({action:'publish',grant:await grant()}),{commit});
  assert.equal(attempts,2);assert.equal(tree.base_tree,'base-1');assert.equal(tree.tree.length,11);
  const published=blobs.get(tree.tree.find(x=>x.path==='cast-data.js').sha);
  assert.ok(readCatalog(published).members.some(x=>x.id===concurrent.id && x.note===concurrent.note));
  assert.ok(!published.includes('whatsapp') && !published.includes('+966'));
  const versions=tree.tree.filter(x=>x.path.endsWith('.html')).map(x=>/cast-data.js\?v=([a-f0-9]{16})/.exec(blobs.get(x.sha))?.[1]);
  assert.ok(versions.every(Boolean));assert.equal(new Set(versions).size,1);
});
test('approval is not live until deployed public fields match; no contact is fetched',async()=>{
  let deployed=false;
  const service=createApprovalService({publicOrigin:'https://cast.anasomar.sa',fetcher:async (url,options)=>{
    assert.equal(url,`https://cast.anasomar.sa/cast-data.js?approved=${commit}`);
    assert.equal(options.redirect,'error');
    return new Response('window.castMembers='+JSON.stringify(deployed?[plan().profile]:[])+';');
  }});
  const body={action:'verify',grant:await grant(),commit};
  assert.deepEqual(await service.step(body),{live:false});deployed=true;
  assert.deepEqual(await service.step(body),{live:true});
  await assert.rejects(service.step({...body,grant:'invalid'}));
});
test('worker rejects wrong capability and stores commit through unknown checkpoint acknowledgements',async()=>{
  const {createApprovalWorker}=await import('../lib/registration-approval.mjs');
  const calls=[];let pending;
  const worker=createApprovalWorker({db:{rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==='cast_claim_approval')return {data:args.ticket==='a'.repeat(64)?{id:jobId,registration_id:requestId,lease:jobId,phase:3,encrypted_grant:'sealed'}:null};
    if(name==='cast_checkpoint_approval' && !args.failure)return {error:{code:'NETWORK'}};
    return {data:null};
  }},waitUntil:promise=>{pending=promise;},fetcher:async()=>Response.json({commit})});
  const request=ticket=>new Request('https://example.com',{method:'POST',body:JSON.stringify({jobId,ticket})});
  assert.equal((await (await worker(request('b'.repeat(64)))).json()).accepted,false);
  assert.equal((await (await worker(request('a'.repeat(64)))).json()).accepted,true);
  await pending;
  const recovery=calls.find(x=>x.args.failure);
  assert.equal(recovery.args.commit_id,commit);assert.equal(recovery.args.new_phase,4);
});
test('worker passes only the current source lease and capability, never a storage key or signed URL',async()=>{
  const {createApprovalWorker}=await import('../lib/registration-approval.mjs');
  let signs=0,pending,offset=0;
  const urls=[];
  const file={id:fileId,slot:0,object_path:plan().files[0].path,declared_size:10,drive_upload_url:'sealed'};
  const db={
    from:()=>({select:()=>({eq:()=>({order:async()=>({data:[{...file,transferred_bytes:offset}]})})})}),
    storage:{from:()=>({createSignedUrl:async(path,ttl)=>{assert.equal(ttl,120);signs++;return {data:{signedUrl:'private-synthetic-'+signs}};}})},
    rpc:async(name,args)=> name==='cast_claim_approval'?{data:{id:jobId,registration_id:requestId,lease:jobId,phase:1,encrypted_grant:'sealed',tick_token:'a'.repeat(64)}}:
      name==='cast_checkpoint_approval'?(offset=args.transferred??offset,{data:null}):{data:null}
  };
  const worker=createApprovalWorker({db,waitUntil:p=>{pending=p;},fetcher:async(url,options)=>{
    const body=JSON.parse(options.body);
    if(body.action==='upload'){urls.push(body.source);assert.equal(body.sourceUrl,undefined);return Response.json({offset:offset+5,handle:'sealed'});}
    if(body.action==='publish')return Response.json({commit});
    return Response.json({live:true});
  }});
  await worker(new Request('https://example.com',{method:'POST',body:JSON.stringify({jobId,ticket:'a'.repeat(64)})}));
  await pending;
  assert.equal(signs,0);assert.deepEqual(urls,[{ticket:'a'.repeat(64),lease:jobId},{ticket:'a'.repeat(64),lease:jobId}]);assert.equal(offset,10);
});
test('review polling preserves media nodes until status or revision changes and retries read failures',async()=>{
  const source=fs.readFileSync('cast-registrations.js','utf8');
  const tree=require('acorn').parse(source,{ecmaVersion:2024});
  const fn=tree.body[0].expression.callee.body.body.find(node=>node.type==='FunctionDeclaration' && node.id.name==='queueRefresh');
  assert.ok(fn);
  const value={id:requestId,revision:1,status:'approving',approval:{phase:1,status:'running'}};
  let timer,renders=0,reply={...value,attachments:[{url:'rotated-private-url'}]},failed=false;
  const context={dialog:{open:true},writing:false,uncertain:false,dirty:false,record:value,status:{},refreshTimer:null,
    clearTimeout(){},setTimeout(callback,delay){assert.equal(delay,8000);timer=callback;},
    request:async()=>{if(failed)throw new Error('temporary');return {record:reply};},render(){renders++;}};
  require('node:vm').runInNewContext(source.slice(fn.start,fn.end)+';queueRefresh(record);',context);
  await timer();assert.equal(renders,0);
  reply={...value,approval:{phase:1,status:'queued'}};await timer();assert.equal(renders,0);
  failed=true;await timer();assert.equal(renders,0);assert.ok(context.status.textContent);
  failed=false;reply={...value,status:'approved'};await timer();assert.equal(renders,1);
  context.dirty=true;await timer();assert.equal(renders,1);
  assert.ok(source.includes("video.preload = 'none'"));
});
