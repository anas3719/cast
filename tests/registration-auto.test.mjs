import test from 'node:test';
import assert from 'node:assert/strict';
import rules from '../cast-registration-rules.js';
import { createAutomaticApproval, publicDriveWorks } from '../lib/registration-auto.mjs';

const id='12345678-1234-4123-8123-123456789abc';
const folder='https://drive.google.com/drive/folders/validfolder1234';
const tile=(id, type) => `<a href="https://drive.google.com/file/d/${id}/view"><img src="https://drive-thirdparty.googleusercontent.com/16/type/${type}"></a>`;
const html = (content,status=200) => new Response(content,{status,headers:{'Content-Type':'text/html'}});

test('Drive proof needs two distinct public media tiles from the fixed endpoint', async()=>{
  const a=tile('fileFirst1234','video/mp4'),b=tile('fileSecond1234','image/jpeg');
  assert.equal(await publicDriveWorks(folder,async(url,opts)=>{
    assert.equal(String(url),'https://drive.google.com/embeddedfolderview?id=validfolder1234');
    assert.equal(opts.redirect,'error');
    return html(a+b);
  }),true);
  for(const content of ['',a,a+a,a+tile('fileUnique1234','application/pdf'),'You need access','x'.repeat(1048577)])
    assert.equal(await publicDriveWorks(folder,async()=>html(content)),false);
  assert.equal(await publicDriveWorks(folder,async()=>html(a+b,403)),false);
  assert.equal(await publicDriveWorks('https://other.invalid/drive/folders/validfolder1234',()=>assert.fail()),false);
});

function fixture({enabled=true,drive=false,visible=true,consent=true,duplicate=false,claim=true}={}) {
  const row = {id,status:'pending',revision:2,works_mode:drive?'drive':'upload',
    supplied_folder_url:drive?folder:null,auto_consent:consent,duplicate_review:duplicate};
  const calls=[];
  const create=createAutomaticApproval({rules,origin:'https://cast.anasomar.sa',db:{
    from(table) { const q={select(){return q;},eq(){return q;},maybeSingle(){
      return {data:table==='cast_registrations'?row:{enabled}};
    }};return q; },
    rpc(name,args){calls.push('claim');assert.equal(name,'cast_claim_auto_registration');
      assert.deepEqual(args,{request_id:id,expected_revision:2,public_drive:drive && visible});
      if(!claim||row.auto_attempted)return {data:null};
      row.auto_attempted=true;return {data:{...row,revision:3}};},
  },fetcher:async()=>{calls.push('probe');return visible?html(tile('fileFirst1234','video/mp4')+tile('fileSecond1234','image/jpeg')):html('',403);},
    startApproval:async({record})=>{assert.equal(record.id,id);assert.equal(record.revision,3);calls.push('start');},
  });
  return {create,calls};
}
test('automatic intake launches once, only for consented verified claims; unknown Drive is held',async()=>{
  for(const [opts,expected] of [
    [{},['claim','start']], [{drive:true},['probe','claim','start']],
    [{duplicate:true},[]], [{consent:false},[]], [{enabled:false},[]], [{drive:true,visible:false},['probe']], [{claim:false},['claim']]
  ]) {
    const {create,calls}=fixture(opts);await create.run(id);assert.deepEqual(calls,expected);
    if(expected.includes('start')){await create.run(id);assert.deepEqual(calls,expected);}
  }
});
