-- Cast production only. Preserve existing rows and reject deployment over a changed baseline.
do $$
begin
  if md5(pg_get_functiondef('public.cast_claim_auto_registration(uuid,integer,boolean)'::regprocedure)) <> '419253ff0554c449a072023d9a284e33'
  then raise exception 'Review cast_claim_auto_registration before migration'; end if;
  if md5(pg_get_functiondef('public.cast_reserve_registration(uuid,text,text,jsonb,jsonb)'::regprocedure)) <> '5ddb7ddc416920d1368236b6dd65c882'
  then raise exception 'Review cast_reserve_registration before migration'; end if;
  if md5(pg_get_functiondef('public.cast_start_approval(uuid,integer,jsonb)'::regprocedure)) <> '49a6b39ad9c5383f81a4848bb35aea0b'
  then raise exception 'Review cast_start_approval before migration'; end if;
  if md5(pg_get_functiondef('public.cast_submit_registration(uuid,text)'::regprocedure)) <> '29fbc6940295a4b56cdc34b05f527c3a'
  then raise exception 'Review cast_submit_registration before migration'; end if;
end $$;

alter table public.cast_registrations add column no_portrait boolean not null default false;

create function public.cast_registration_manifest_valid(mode text, omitted boolean, total bigint, has_portrait boolean)
returns boolean language sql immutable strict set search_path = '' as $$
  select has_portrait = (not omitted) and
    case mode when 'drive' then total = (not omitted)::integer
      when 'upload' then total - (not omitted)::integer between 2 and 10
      else false end
$$;
revoke all on function public.cast_registration_manifest_valid(text,boolean,bigint,boolean) from public,anon,authenticated;
grant execute on function public.cast_registration_manifest_valid(text,boolean,bigint,boolean) to service_role;

CREATE OR REPLACE FUNCTION public.cast_claim_auto_registration(request_id uuid, expected_revision integer, public_drive boolean)
 RETURNS cast_registrations
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare claimed public.cast_registrations;
begin
  update public.cast_registrations r
    set auto_attempted=true, drive_access_verified=case when r.works_mode='drive' then true else r.drive_access_verified end,
      revision=r.revision+1, updated_at=now()
    where r.id=request_id and r.status='pending' and r.revision=expected_revision and r.auto_consent
      and not r.auto_attempted and not r.duplicate_review
      and (r.works_mode='upload' or (r.works_mode='drive' and public_drive is true))
      and (select enabled from public.cast_auto_policy where id=true)
      and public.cast_registration_manifest_valid(r.works_mode, r.no_portrait, (select count(*) from public.cast_registration_files media where media.registration_id=r.id), exists(select 1 from public.cast_registration_files media where media.registration_id=r.id and media.slot=0))
      and not exists (select 1 from public.cast_registration_files f where f.registration_id=r.id and f.verified_at is null)
    returning * into claimed;
  return claimed;
end $function$;

CREATE OR REPLACE FUNCTION public.cast_reserve_registration(request_id uuid, ticket_hash text, fingerprint text, fields jsonb, files jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare previous public.cast_registrations; item jsonb; ordinal integer;
  expected_count integer; declared_bytes bigint; portrait_count integer := case when fields->'noPortrait' = 'true'::jsonb then 0 else 1 end;
begin
  if jsonb_typeof(files) <> 'array' then raise exception 'Invalid manifest'; end if;
  expected_count := jsonb_array_length(files);
  if (fields->>'worksMode' = 'drive' and expected_count <> portrait_count)
    or (fields->>'worksMode' = 'upload' and expected_count not between (2 + portrait_count) and (10 + portrait_count))
    then raise exception 'Invalid manifest count'; end if;
  perform pg_advisory_xact_lock(1344212817);
  select * into previous from public.cast_registrations where id = request_id;
  if found then
    if previous.submission_token_hash <> ticket_hash then raise exception 'Invalid ticket'; end if;
    return request_id;
  end if;
  select coalesce(sum((f->>'size')::bigint),0) into declared_bytes from jsonb_array_elements(files) f;
  if declared_bytes is null or declared_bytes > 23622320128 then raise exception 'Invalid manifest bytes'; end if;
  if (select count(*) from public.cast_registrations
      where created_at > now() - interval '1 day' and client_fingerprint = fingerprint) >= 10
    or (select count(*) from public.cast_registrations where created_at > now() - interval '1 day') >= 100
    -- Signed uploads are object-bound, not declaration-size-bound. Reserve the
    -- worst-case bucket limit until immutable storage content is verified.
    or (select coalesce(sum(case when verified_at is not null and verified_size=declared_size
      then declared_size else 2147483648 end),0) from public.cast_registration_files)
      + expected_count * 2147483648::bigint > 214748364800
    then raise exception 'Registration quota reached' using errcode = 'P0002'; end if;
  insert into public.cast_registrations(id, submission_token_hash, client_fingerprint,
    name, gender, age, height, weight, nationality, speaking, ugc, auto_consent, no_portrait, whatsapp, works_mode, supplied_folder_url)
  values (request_id, ticket_hash, fingerprint, fields->>'name', fields->>'gender',
    (fields->>'age')::integer, (fields->>'height')::numeric, (fields->>'weight')::numeric,
    coalesce(fields->>'nationality', ''), (fields->>'speaking')::boolean, nullif(fields->>'ugc', ''),
    coalesce(fields->'autoConsent' = 'true'::jsonb, false), portrait_count=0,
    fields->>'whatsapp', fields->>'worksMode', nullif(fields->>'folderUrl', ''));
  for item, ordinal in select value, ordinality::integer - portrait_count from jsonb_array_elements(files) with ordinality
  loop
    insert into public.cast_registration_files(registration_id, slot, original_name, mime_type, declared_size, object_path)
    values (request_id, ordinal, item->>'name', item->>'type', (item->>'size')::bigint,
      request_id::text || '/' || ordinal::text || '/' || gen_random_uuid()::text);
  end loop;
  return request_id;
end $function$;

CREATE OR REPLACE FUNCTION public.cast_start_approval(request_id uuid, expected_revision integer, allocated_ids jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.cast_registrations; j public.cast_approval_jobs; i public.cast_registration_integrations;
  f public.cast_registration_files; n integer := 8; category_key text;
begin
  select * into r from public.cast_registrations where id=request_id for update;
  if not found or r.revision <> expected_revision or r.status not in ('pending','approving','approved')
    then raise exception 'Revision conflict' using errcode='P0003'; end if;
  select * into j from public.cast_approval_jobs where registration_id=request_id;
  if r.status='approving' then return jsonb_build_object('job',to_jsonb(j),'record',to_jsonb(r)); end if;
  if not public.cast_registration_manifest_valid(r.works_mode, r.no_portrait, (select count(*) from public.cast_registration_files media where media.registration_id=r.id), exists(select 1 from public.cast_registration_files media where media.registration_id=r.id and media.slot=0))
    or exists(select 1 from public.cast_registration_files where registration_id=request_id and verified_at is null)
    or (r.works_mode='drive' and not r.drive_access_verified)
    then raise exception 'Media not ready'; end if;
  select * into i from public.cast_registration_integrations where id='google-drive' for update;
  if not found then raise exception 'Drive not connected'; end if;
  if jsonb_typeof(allocated_ids)<>'array' or jsonb_array_length(allocated_ids)<>19
    or exists(select 1 from jsonb_array_elements_text(allocated_ids) x where x !~ '^[A-Za-z0-9_-]{10,100}$')
    or (select count(distinct x) from jsonb_array_elements_text(allocated_ids) x)<>19
    then raise exception 'Invalid allocated IDs'; end if;
  i.root_folder_id := coalesce(i.root_folder_id, allocated_ids->>0);
  foreach category_key in array array['men','women','boys','girls','seniorMen','seniorWomen'] loop
    if not (i.category_folders ? category_key) then
      i.category_folders := jsonb_set(i.category_folders,array[category_key],allocated_ids->(array_position(array['men','women','boys','girls','seniorMen','seniorWomen'],category_key)));
    end if;
  end loop;
  update public.cast_registration_integrations set root_folder_id=i.root_folder_id,category_folders=i.category_folders where id=i.id;
  update public.cast_registrations set status='approving',revision=revision+1,
    drive_folder_id=coalesce(drive_folder_id,allocated_ids->>7),updated_at=now() where id=request_id returning * into r;
  for f in select * from public.cast_registration_files where registration_id=request_id order by slot loop
    update public.cast_registration_files set drive_file_id=coalesce(drive_file_id,allocated_ids->>n) where id=f.id;
    n := n+1;
  end loop;
  insert into public.cast_approval_jobs(registration_id,revision) values(request_id,r.revision)
    on conflict(registration_id) do update set revision=excluded.revision,status='needs_grant',phase=0,
      encrypted_grant=null,lease=null,lease_until=null,commit_sha=null,error_code=null,attempts=0,updated_at=now()
    returning * into j;
  insert into public.cast_registration_events(registration_id,action,revision) values(request_id,'approval_started',r.revision);
  return jsonb_build_object('job',to_jsonb(j),'record',to_jsonb(r));
end $function$;

CREATE OR REPLACE FUNCTION public.cast_submit_registration(request_id uuid, ticket_hash text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare record public.cast_registrations; total integer;
begin
  select * into record from public.cast_registrations where id = request_id for update;
  if not found or record.submission_token_hash <> ticket_hash then raise exception 'Invalid ticket'; end if;
  if record.status = 'pending' then return 'pending'; end if;
  if record.status <> 'uploading' or record.upload_expires_at < now() then raise exception 'Upload expired'; end if;
  select count(*) into total from public.cast_registration_files where registration_id = request_id;
  if not public.cast_registration_manifest_valid(record.works_mode, record.no_portrait, total, exists(select 1 from public.cast_registration_files where registration_id=request_id and slot=0)) or exists (
    select 1 from public.cast_registration_files f left join storage.objects o
      on o.bucket_id = 'cast-registration-private' and o.name = f.object_path
    where f.registration_id = request_id and (f.verified_at is null or o.id is null
      or (o.metadata->>'size')::bigint is distinct from f.declared_size
      or o.metadata->>'mimetype' is distinct from f.mime_type))
    then raise exception 'Media is not verified'; end if;
  update public.cast_registrations set status = 'pending', updated_at = now() where id = request_id;
  insert into public.cast_registration_events(registration_id, action, revision)
    values (request_id, 'submitted', record.revision);
  return 'pending';
end $function$;
