import { digest } from './registration-security.mjs';

const broker = 'https://cast-admin-anas3719.vercel.app/api/registration-approval';
const folderId = value => /^https:\/\/drive\.google\.com\/drive\/folders\/([\w-]{10,100})$/.exec(value || '')?.[1];
const fullToken = /^[a-f0-9]{64}$/;
const checked = ({ data, error }) => {
  if (error) throw new Error('Automatic approval storage unavailable');
  return data;
};

export async function publicDriveWorks(url, fetcher) {
  const id = folderId(url);
  if (!id) return false;
  const endpoint = new URL('https://drive.google.com/embeddedfolderview');
  endpoint.searchParams.set('id', id);
  const response = await fetcher(endpoint, { redirect: 'error', signal: AbortSignal.timeout(7000) });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) return false;
  const reader = response.body?.getReader();
  if (!reader) return false;
  const decoder = new TextDecoder();
  let html = '', bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 1048576) { await reader.cancel(); return false; }
    html += decoder.decode(value, { stream: true });
  }
  // Require two actual file tiles, not permission pages, folder tiles, or arbitrary URLs.
  const ids = new Set();
  for (const [, id, tile] of html.matchAll(/href="https:\/\/drive\.google\.com\/file\/d\/([\w-]{10,100})\/view(?:\?[^"]*)?"([^]{0,1800}?)<\/a>/g)) {
    if (/src="https:\/\/drive-thirdparty\.googleusercontent\.com\/16\/type\/(?:image|video)\/[\w.+-]+"/.test(tile)) ids.add(id);
  }
  return ids.size >= 2;
}

export function createAutomaticApproval({ db, rules, origin, startApproval, fetcher = fetch }) {
  async function verify(token, hash) {
    if (!fullToken.test(token || '') || !fullToken.test(hash || '')) return false;
    const proof = checked(await db.from('cast_auto_proofs').delete().eq('token_hash', await digest(token))
      .eq('payload_hash', hash).gt('expires_at', new Date().toISOString()).select('token_hash').maybeSingle());
    return Boolean(proof?.token_hash);
  }

  async function signedCall(body) {
    const payload = JSON.stringify(body);
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map(v => v.toString(16).padStart(2,'0')).join('');
    checked(await db.from('cast_auto_proofs').delete().lt('expires_at', new Date().toISOString()));
    checked(await db.from('cast_auto_proofs').insert({token_hash:await digest(token), payload_hash:await digest(payload)}));
    return fetcher(broker, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(22000),
      headers: {Origin:origin, 'Content-Type':'application/json'},
      body: JSON.stringify({action:'auto',payload,token}),
    });
  }

  async function run(id) {
    const candidate = checked(await db.from('cast_registrations').select('status,revision,works_mode,supplied_folder_url,auto_consent,auto_attempted,duplicate_review')
      .eq('id', id).maybeSingle());
    if (!candidate || candidate.status !== 'pending' || !candidate.auto_consent || candidate.auto_attempted || candidate.duplicate_review) return;
    const policy = checked(await db.from('cast_auto_policy').select('enabled').eq('id', true).maybeSingle());
    if (!policy?.enabled) return;
    const publicDrive = candidate.works_mode === 'drive' && await publicDriveWorks(candidate.supplied_folder_url, fetcher);
    if (candidate.works_mode === 'drive' && !publicDrive) return;
    const record = checked(await db.rpc('cast_claim_auto_registration', {request_id:id,expected_revision:candidate.revision,public_drive:publicDrive}));
    if (!record?.id) return;
    const fromBroker = async (_url, options) => {
      const input = JSON.parse(options.body);
      const response = await signedCall({...input,requestId:id,folderUrl:record.supplied_folder_url});
      if (response.status === 409 && input.action === 'allocate') {
        checked(await db.from('cast_registrations').update({duplicate_review:true})
          .eq('id',id).eq('status','pending').eq('revision',record.revision));
      }
      return response;
    };
    await startApproval({db,rules,record,fetcher:fromBroker});
  }
  return {run,verify};
}
