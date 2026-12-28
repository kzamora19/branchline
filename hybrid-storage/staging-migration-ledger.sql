-- Additive isolated staging ledger for shadow copies only. No application
-- references, permissions, legacy objects or backup configuration are changed.
begin;
create table branchline_files.migration_copies (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references branchline_files.scopes(id),
  source_realm text not null check(char_length(source_realm) between 1 and 128),
  source_bucket text not null check(source_bucket in ('ptg-branding','flyer-product-photos','flyer-shared-assets','flyer-studio-private')),
  source_key text not null check(char_length(source_key) between 1 and 1024),
  source_revision text not null check(char_length(source_revision) between 1 and 512),
  expected_size bigint not null check(expected_size between 0 and 64000000),
  mime_type text not null check(char_length(mime_type) between 1 and 128),
  target_key text not null check(char_length(target_key) between 1 and 512),
  sha256 text check(sha256 ~ '^[0-9a-f]{64}$'),
  object_id uuid,
  state text not null default 'planned' check(state in ('planned','copying','verified','retryable','failed','source-changed')),
  attempts integer not null default 0 check(attempts>=0),
  lease_token uuid, lease_until timestamptz, next_retry_at timestamptz,
  error_code text check(error_code ~ '^[A-Z0-9_]{1,64}$'),
  verified_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(source_realm,source_bucket,source_key,source_revision),
  foreign key(object_id,scope_id) references branchline_files.objects(id,scope_id),
  check(state<>'verified' or (object_id is not null and sha256 is not null and verified_at is not null))
);
alter table branchline_files.migration_copies enable row level security;
revoke all on branchline_files.migration_copies from public,anon,authenticated,service_role;
create index migration_copy_scope_idx on branchline_files.migration_copies(scope_id);
create index migration_copy_object_idx on branchline_files.migration_copies(object_id,scope_id);
create index migration_copy_retry_idx on branchline_files.migration_copies(next_retry_at) where state='retryable';

-- Only a trusted offline planner with a reviewed source->scope mapping may insert plans.
-- The runtime worker never chooses a scope from a user or a source filename.
create function branchline_files.claim_migration_copy(copy_id uuid)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare x branchline_files.migration_copies%rowtype; l uuid:=gen_random_uuid();
begin
  select * into x from branchline_files.migration_copies where id=copy_id for update;
  if not found then return jsonb_build_object('state','missing'); end if;
  if x.state='verified' then return jsonb_build_object('state','verified'); end if;
  if x.state in ('failed','source-changed') or x.attempts>=5 then return jsonb_build_object('state','failed'); end if;
  if (x.lease_until is not null and x.lease_until>clock_timestamp()) or
     (x.next_retry_at is not null and x.next_retry_at>clock_timestamp()) then return jsonb_build_object('state','busy'); end if;
  update branchline_files.migration_copies set state='copying',lease_token=l,
    lease_until=clock_timestamp()+interval '15 minutes',next_retry_at=null,attempts=attempts+1,error_code=null,updated_at=clock_timestamp() where id=copy_id;
  return jsonb_build_object('state','claimed','id',x.id,'lease',l,'scopeId',x.scope_id,
    'sourceRealm',x.source_realm,'bucket',x.source_bucket,'key',x.source_key,'revision',x.source_revision,
    'sizeBytes',x.expected_size::text,'mimeType',x.mime_type,'targetKey',x.target_key);
end $$;

create function branchline_files.reserve_migration_object(copy_id uuid,l uuid,h text,p text,d text)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare x branchline_files.migration_copies%rowtype; obj branchline_files.objects%rowtype; res branchline_files.object_reservations%rowtype;
begin
  select * into strict x from branchline_files.migration_copies where id=copy_id;
  perform 1 from branchline_files.scopes where id=x.scope_id for update;
  select * into strict x from branchline_files.migration_copies where id=copy_id for update;
  if x.state<>'copying' or x.lease_token is distinct from l or x.lease_until<=clock_timestamp() then raise exception 'LEASE_INVALID'; end if;
  if x.sha256 is not null and x.sha256<>h then raise exception 'SOURCE_CHANGED'; end if;
  update branchline_files.migration_copies set sha256=h,updated_at=clock_timestamp() where id=copy_id;
  select * into obj from branchline_files.objects where scope_id=x.scope_id and sha256=h and size_bytes=x.expected_size and mime_type=x.mime_type;
  if found then
    if obj.drive_parent_id<>p then raise exception 'PARENT_CHANGED'; end if;
    return jsonb_build_object('fileId',obj.drive_file_id,'existing',true);
  end if;
  insert into branchline_files.object_reservations(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id)
    values(x.scope_id,h,x.expected_size,x.mime_type,d,p) on conflict(scope_id,sha256,size_bytes,mime_type) do nothing;
  select * into strict res from branchline_files.object_reservations where scope_id=x.scope_id and sha256=h and size_bytes=x.expected_size and mime_type=x.mime_type;
  if res.drive_parent_id<>p then raise exception 'PARENT_CHANGED'; end if;
  return jsonb_build_object('fileId',res.drive_file_id,'existing',false);
end $$;

create function branchline_files.commit_migration_copy(copy_id uuid,l uuid,h text,p text,d text,source_revision_seen text)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare x branchline_files.migration_copies%rowtype; obj branchline_files.objects%rowtype;
begin
  select * into strict x from branchline_files.migration_copies where id=copy_id;
  perform 1 from branchline_files.scopes where id=x.scope_id for update;
  select * into strict x from branchline_files.migration_copies where id=copy_id for update;
  if x.state<>'copying' or x.lease_token is distinct from l or x.lease_until<=clock_timestamp() then raise exception 'LEASE_INVALID'; end if;
  if x.source_revision<>source_revision_seen or x.sha256 is distinct from h then raise exception 'SOURCE_CHANGED'; end if;
  select * into obj from branchline_files.objects where scope_id=x.scope_id and sha256=h and size_bytes=x.expected_size and mime_type=x.mime_type;
  if not found then
    if not exists(select 1 from branchline_files.object_reservations where scope_id=x.scope_id and sha256=h and size_bytes=x.expected_size
      and mime_type=x.mime_type and drive_parent_id=p and drive_file_id=d) then raise exception 'OBJECT_UNRESERVED'; end if;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
       values(x.scope_id,h,x.expected_size,x.mime_type,d,p,clock_timestamp()) returning * into obj;
  end if;
  if obj.drive_file_id<>d or obj.drive_parent_id<>p then raise exception 'OBJECT_MISMATCH'; end if;
  update branchline_files.migration_copies set state='verified',object_id=obj.id,verified_at=clock_timestamp(),lease_token=null,lease_until=null,
      updated_at=clock_timestamp() where id=copy_id;
  insert into branchline_files.audit_events(scope_id,actor_subject,action,outcome,request_id)
    values(x.scope_id,'migration-worker','shadow-copy','completed',copy_id);
  -- This is only a shadow-copy receipt. Nothing writes files/versions or legacy references.
  return jsonb_build_object('state','verified','id',copy_id,'sizeBytes',x.expected_size::text);
end $$;

create function branchline_files.fail_migration_copy(copy_id uuid,l uuid,err text,retryable boolean)
returns boolean language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare s uuid;
begin
  update branchline_files.migration_copies set state=case when err='SOURCE_CHANGED' then 'source-changed'
      when retryable and attempts<5 then 'retryable' else 'failed' end,
    next_retry_at=case when retryable and attempts<5 and err<>'SOURCE_CHANGED' then clock_timestamp()+make_interval(secs=>least(60,2^attempts)::double precision) else null end,
    lease_token=null,lease_until=null,error_code=err,updated_at=clock_timestamp()
    where id=copy_id and lease_token=l and state='copying' returning scope_id into s;
  if not found then return false; end if;
  insert into branchline_files.audit_events(scope_id,actor_subject,action,outcome,request_id,error_code)
    values(s,'migration-worker','shadow-copy','failed',copy_id,err);
  return true;
end $$;

revoke all on all functions in schema branchline_files from public,anon,authenticated,service_role;
commit;
