-- Deploy before loading the new registration handlers. Existing answers remain NULL.
alter table public.cast_registrations
  add column ugc text check (ugc in ('yes', 'no')),
  add column duplicate_review boolean not null default false,
  add column auto_consent boolean not null default false,
  add column auto_attempted boolean not null default false;

create table public.cast_auto_policy (
  id boolean primary key default true check (id),
  enabled boolean not null default false
);
insert into public.cast_auto_policy (id) values (true);
create table public.cast_auto_proofs (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  payload_hash text not null check (payload_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null default (now() + interval '45 seconds')
);
alter table public.cast_auto_policy enable row level security;
alter table public.cast_auto_proofs enable row level security;
revoke all on public.cast_auto_policy, public.cast_auto_proofs from public, anon, authenticated;
grant all on public.cast_auto_policy, public.cast_auto_proofs to service_role;

-- Match the observed function definitions before changing only the new field assignments.
do $$
begin
  if md5(pg_get_functiondef('public.cast_reserve_registration(uuid,text,text,jsonb,jsonb)'::regprocedure)) <> 'e105e8154325e86ebd722130c9e1eda5'
    or md5(pg_get_functiondef('public.cast_edit_registration(uuid,integer,jsonb)'::regprocedure)) <> 'ecd0894af3548453c3a6c70640beb5b0'
  then raise exception 'Registration SQL changed; review before migration'; end if;
end $$;

CREATE OR REPLACE FUNCTION public.cast_reserve_registration(request_id uuid, ticket_hash text, fingerprint text, fields jsonb, files jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare previous public.cast_registrations; item jsonb; ordinal integer;
  expected_count integer; declared_bytes bigint;
begin
  if jsonb_typeof(files) <> 'array' then raise exception 'Invalid manifest'; end if;
  expected_count := jsonb_array_length(files);
  if (fields->>'worksMode' = 'drive' and expected_count <> 1)
    or (fields->>'worksMode' = 'upload' and expected_count not between 3 and 11)
    then raise exception 'Invalid manifest count'; end if;
  perform pg_advisory_xact_lock(1344212817);
  select * into previous from public.cast_registrations where id = request_id;
  if found then
    if previous.submission_token_hash <> ticket_hash then raise exception 'Invalid ticket'; end if;
    return request_id;
  end if;
  select sum((f->>'size')::bigint) into declared_bytes from jsonb_array_elements(files) f;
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
    name, gender, age, height, weight, nationality, speaking, ugc, auto_consent, whatsapp, works_mode, supplied_folder_url)
  values (request_id, ticket_hash, fingerprint, fields->>'name', fields->>'gender',
    (fields->>'age')::integer, (fields->>'height')::numeric, (fields->>'weight')::numeric,
    coalesce(fields->>'nationality', ''), (fields->>'speaking')::boolean, nullif(fields->>'ugc', ''),
    coalesce(fields->'autoConsent' = 'true'::jsonb, false),
    fields->>'whatsapp', fields->>'worksMode', nullif(fields->>'folderUrl', ''));
  for item, ordinal in select value, ordinality::integer - 1 from jsonb_array_elements(files) with ordinality
  loop
    insert into public.cast_registration_files(registration_id, slot, original_name, mime_type, declared_size, object_path)
    values (request_id, ordinal, item->>'name', item->>'type', (item->>'size')::bigint,
      request_id::text || '/' || ordinal::text || '/' || gen_random_uuid()::text);
  end loop;
  return request_id;
end $function$;
CREATE OR REPLACE FUNCTION public.cast_edit_registration(request_id uuid, expected_revision integer, fields jsonb)
 RETURNS cast_registrations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result public.cast_registrations;
begin
  update public.cast_registrations set name = fields->>'name', gender = fields->>'gender',
    age = (fields->>'age')::integer, height = (fields->>'height')::numeric,
    weight = (fields->>'weight')::numeric, nationality = coalesce(fields->>'nationality', ''),
    ugc = case when fields ? 'ugc' then nullif(fields->>'ugc', '') else ugc end,
    speaking = (fields->>'speaking')::boolean, whatsapp = fields->>'whatsapp',
    owner_note = coalesce(fields->>'ownerNote', ''),
    drive_reviewed_count = nullif(fields->>'reviewedCount', '')::integer,
    drive_access_verified = coalesce((fields->>'accessible')::boolean, false),
    updated_at = now(), revision = revision + 1
  where id = request_id and revision = expected_revision and status in ('pending', 'approved') returning * into result;
  if not found then raise exception 'Revision conflict' using errcode = 'P0003'; end if;
  insert into public.cast_registration_events(registration_id, action, revision)
    values (request_id, 'edited', result.revision);
  return result;
end $function$;

create function public.cast_mark_duplicate_registration()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- The Edge handler already normalizes phones (including Saudi local numbers)
  -- and canonicalizes Drive folder URLs. Serialize intake decisions before the lookup.
  perform pg_advisory_xact_lock(1344212821);
  new.duplicate_review := exists (
    select 1 from public.cast_registrations r
    where r.id <> new.id and r.status in ('pending', 'approving', 'approved', 'rejected')
    and (r.whatsapp = new.whatsapp
      or (new.supplied_folder_url is not null and (
        r.supplied_folder_url = new.supplied_folder_url or
        'https://drive.google.com/drive/folders/' || r.drive_folder_id = new.supplied_folder_url
      )))
  );
  return new;
end $$;
revoke all on function public.cast_mark_duplicate_registration() from public, anon, authenticated;

create trigger cast_mark_duplicate_registration
before update of status on public.cast_registrations
for each row when (old.status = 'uploading' and new.status = 'pending')
execute function public.cast_mark_duplicate_registration();

create function public.cast_claim_auto_registration(request_id uuid, expected_revision integer, public_drive boolean)
returns public.cast_registrations language plpgsql security invoker set search_path = '' as $$
declare claimed public.cast_registrations;
begin
  update public.cast_registrations r
    set auto_attempted=true, drive_access_verified=case when r.works_mode='drive' then true else r.drive_access_verified end,
      revision=r.revision+1, updated_at=now()
    where r.id=request_id and r.status='pending' and r.revision=expected_revision and r.auto_consent
      and not r.auto_attempted and not r.duplicate_review
      and (r.works_mode='upload' or (r.works_mode='drive' and public_drive is true))
      and (select enabled from public.cast_auto_policy where id=true)
      and exists (select 1 from public.cast_registration_files f where f.registration_id=r.id and f.slot=0)
      and not exists (select 1 from public.cast_registration_files f where f.registration_id=r.id and f.verified_at is null)
    returning * into claimed;
  return claimed;
end $$;
revoke all on function public.cast_claim_auto_registration(uuid,integer,boolean) from public, anon, authenticated;
grant execute on function public.cast_claim_auto_registration(uuid,integer,boolean) to service_role;

