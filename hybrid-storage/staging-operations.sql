-- Isolated staging only. Adds transactional operations; no public/API role access.
begin;
alter table branchline_files.operations add column lease_token uuid, add column lease_until timestamptz,
  add column result jsonb;
create table branchline_files.object_reservations (
  scope_id uuid not null references branchline_files.scopes(id),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes >= 0),
  mime_type text not null check (char_length(mime_type) between 1 and 255),
  drive_file_id text not null unique check (drive_file_id ~ '^[A-Za-z0-9_-]{8,200}$'),
  drive_parent_id text not null check (drive_parent_id ~ '^[A-Za-z0-9_-]{8,200}$'),
  created_at timestamptz not null default now(),
  primary key(scope_id,sha256,size_bytes,mime_type)
);
alter table branchline_files.object_reservations enable row level security;
revoke all on branchline_files.object_reservations from public,anon,authenticated,service_role;

create function branchline_files.reserve_operation(s uuid,a text,r uuid,h text,act text)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare op branchline_files.operations%rowtype; lease uuid:=gen_random_uuid();
begin
  if act not in ('upload','version','soft-delete','restore') then raise exception 'INVALID_ACTION'; end if;
  perform 1 from branchline_files.scopes where id=s for update;
  if not found then raise exception 'UNKNOWN_SCOPE'; end if;
  insert into branchline_files.operations(scope_id,actor_subject,request_id,request_sha256,action)
    values(s,a,r,h,act) on conflict do nothing;
  select * into strict op from branchline_files.operations where scope_id=s and actor_subject=a and request_id=r for update;
  if op.request_sha256<>h or op.action<>act then return jsonb_build_object('state','conflict'); end if;
  if op.status='committed' then return jsonb_build_object('state','committed','result',op.result); end if;
  if op.status='failed' or op.attempts>=5 then return jsonb_build_object('state','failed'); end if;
  if (op.lease_until is not null and op.lease_until>clock_timestamp()) or
      (op.next_retry_at is not null and op.next_retry_at>clock_timestamp()) then return jsonb_build_object('state','busy'); end if;
  update branchline_files.operations set status='pending',attempts=attempts+1,lease_token=lease,
      lease_until=clock_timestamp()+interval '10 minutes',next_retry_at=null,error_code=null,updated_at=clock_timestamp()
    where scope_id=s and actor_subject=a and request_id=r;
  return jsonb_build_object('state','reserved','lease',lease);
end $$;

create function branchline_files.require_lease(s uuid,a text,r uuid,l uuid,actions text[])
returns void language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
begin
  if not exists(select 1 from branchline_files.operations where scope_id=s and actor_subject=a and request_id=r
      and status='pending' and lease_token=l and lease_until>clock_timestamp() and action=any(actions)) then
    raise exception 'LEASE_INVALID';
  end if;
end $$;

create function branchline_files.reserve_object(s uuid,a text,r uuid,l uuid,h text,n bigint,m text,p text,d text)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare existing branchline_files.objects%rowtype; reservation branchline_files.object_reservations%rowtype;
begin
  perform 1 from branchline_files.scopes where id=s for update;
  perform branchline_files.require_lease(s,a,r,l,array['upload','version']);
  select * into existing from branchline_files.objects where scope_id=s and sha256=h and size_bytes=n and mime_type=m;
  if found then
    if existing.drive_parent_id<>p then raise exception 'PARENT_CHANGED'; end if;
    return jsonb_build_object('fileId',existing.drive_file_id,'existing',true);
  end if;
  insert into branchline_files.object_reservations(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id)
    values(s,h,n,m,d,p) on conflict(scope_id,sha256,size_bytes,mime_type) do nothing;
  select * into strict reservation from branchline_files.object_reservations where scope_id=s and sha256=h and size_bytes=n and mime_type=m;
  if reservation.drive_parent_id<>p then raise exception 'PARENT_CHANGED'; end if;
  return jsonb_build_object('fileId',reservation.drive_file_id,'existing',false);
end $$;

create function branchline_files.commit_write(s uuid,a text,r uuid,l uuid,k text,expected bigint,
  name text,kind text,h text,n bigint,m text,p text,d text)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare f branchline_files.files%rowtype; obj branchline_files.objects%rowtype; rev bigint; result_json jsonb;
begin
  perform 1 from branchline_files.scopes where id=s for update;
  perform branchline_files.require_lease(s,a,r,l,array['upload','version']);
  -- Check the source revision in the same transaction as committing the version.
  select * into f from branchline_files.files where scope_id=s and logical_key=k;
  if not found then
    if expected<>0 then raise exception 'REVISION_CONFLICT'; end if;
    insert into branchline_files.files(scope_id,logical_key,display_name,file_kind,owner_subject)
      values(s,k,name,kind,a) returning * into f; rev:=0;
  else
    select coalesce(max(revision),0) into rev from branchline_files.versions where file_id=f.id;
    if rev<>expected or f.deleted_at is not null or f.file_kind<>kind then raise exception 'REVISION_CONFLICT'; end if;
  end if;
  select * into obj from branchline_files.objects where scope_id=s and sha256=h and size_bytes=n and mime_type=m;
  if not found then
    if not exists(select 1 from branchline_files.object_reservations where scope_id=s and sha256=h and size_bytes=n
       and mime_type=m and drive_file_id=d and drive_parent_id=p) then raise exception 'OBJECT_UNRESERVED'; end if;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(s,h,n,m,d,p,clock_timestamp()) returning * into obj;
  end if;
  if obj.drive_file_id<>d or obj.drive_parent_id<>p then raise exception 'OBJECT_MISMATCH'; end if;
  insert into branchline_files.versions(file_id,scope_id,revision,object_id,actor_subject)
    values(f.id,s,rev+1,obj.id,a);
  update branchline_files.files set display_name=name,updated_at=clock_timestamp() where id=f.id;
  result_json:=jsonb_build_object('key',k,'revision',(rev+1)::text,'deleted',false);
  update branchline_files.operations set status='committed',result=result_json,lease_token=null,lease_until=null,
       updated_at=clock_timestamp() where scope_id=s and actor_subject=a and request_id=r;
  insert into branchline_files.audit_events(scope_id,actor_subject,action,outcome,request_id)
    values(s,a,'write','completed',r);
  return result_json;
end $$;

create function branchline_files.commit_visibility(s uuid,a text,r uuid,l uuid,k text,expected bigint,restore boolean)
returns jsonb language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
declare f branchline_files.files%rowtype; v branchline_files.versions%rowtype; result_json jsonb;
begin
  perform 1 from branchline_files.scopes where id=s for update;
  perform branchline_files.require_lease(s,a,r,l,array[case when restore then 'restore' else 'soft-delete' end]);
  select * into f from branchline_files.files where scope_id=s and logical_key=k;
  if not found then raise exception 'REVISION_CONFLICT'; end if;
  select * into strict v from branchline_files.versions where file_id=f.id order by revision desc limit 1;
  if v.revision<>expected or (restore and f.deleted_at is null) or (not restore and f.deleted_at is not null) then
    raise exception 'REVISION_CONFLICT'; end if;
  -- Every visibility change advances the revision; no object/file is physically deleted.
  insert into branchline_files.versions(file_id,scope_id,revision,object_id,actor_subject)
    values(f.id,s,v.revision+1,v.object_id,a);
  update branchline_files.files set deleted_at=case when restore then null else clock_timestamp() end,
    updated_at=clock_timestamp() where id=f.id;
  result_json:=jsonb_build_object('key',k,'revision',(v.revision+1)::text,'deleted',not restore);
  update branchline_files.operations set status='committed',result=result_json,lease_token=null,lease_until=null,
    updated_at=clock_timestamp() where scope_id=s and actor_subject=a and request_id=r;
  insert into branchline_files.audit_events(scope_id,actor_subject,action,outcome,request_id)
    values(s,a,case when restore then 'restore' else 'soft-delete' end,'completed',r);
  return result_json;
end $$;

create function branchline_files.fail_operation(s uuid,a text,r uuid,l uuid,err text,retryable boolean)
returns boolean language plpgsql strict security invoker set search_path=pg_catalog,branchline_files as $$
begin
  perform 1 from branchline_files.scopes where id=s for update;
  update branchline_files.operations set status=case when retryable and attempts<5 then 'retryable' else 'failed' end,
    next_retry_at=case when retryable and attempts<5 then clock_timestamp()+make_interval(secs=>least(60,2^attempts)::double precision) else null end,
    lease_token=null,lease_until=null,error_code=err,updated_at=clock_timestamp()
    where scope_id=s and actor_subject=a and request_id=r and lease_token=l and status='pending';
  if not found then return false; end if;
  insert into branchline_files.audit_events(scope_id,actor_subject,action,outcome,request_id,error_code)
    values(s,a,'operation','failed',r,err);
  return true;
end $$;

revoke all on all functions in schema branchline_files from public,anon,authenticated,service_role;
commit;
