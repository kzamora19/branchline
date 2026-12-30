-- Isolated integration staging only. Actual Postgres RLS under a temporary
-- NOLOGIN role; synthetic public-table shape, not a live app/Auth acceptance.
-- All DDL and fixture writes occur inside a subtransaction rolled back on PASS.
do $frame$
declare
  chosen uuid:=gen_random_uuid(); unrelated uuid:=gen_random_uuid(); wrong_owner uuid:=gen_random_uuid();
  actor uuid:=gen_random_uuid(); other_actor uuid:=gen_random_uuid(); rev uuid:=gen_random_uuid();
  artwork text:='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPkQAAAAASUVORK5CYII=';
  image bytea:=decode(split_part(artwork,',',2),'base64'); r record; blocked boolean; admin_name text:=current_user;
begin
  if to_regclass('public.megaframe_templates') is not null or to_regclass('public.megaframe_private_templates') is not null
    or exists(select 1 from pg_roles where rolname='branchline_megaframe_source_staging') then raise exception 'FRAME_REHEARSAL_TARGET_NOT_EMPTY'; end if;
  begin
    create table public.megaframe_templates(id uuid primary key,revision uuid not null,updated_at timestamptz not null,artwork text not null,name text not null);
    create table public.megaframe_private_templates(id uuid primary key,revision uuid not null,updated_at timestamptz not null,owner_id uuid not null,artwork text not null,name text not null);
    revoke all on public.megaframe_templates,public.megaframe_private_templates from public,anon,authenticated,service_role;
    alter table public.megaframe_templates enable row level security;
    alter table public.megaframe_private_templates enable row level security;
    create role branchline_megaframe_source_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
    grant usage on schema public to branchline_megaframe_source_staging;
    grant select(id,revision,updated_at,artwork) on public.megaframe_templates to branchline_megaframe_source_staging;
    grant select(id,revision,updated_at,owner_id,artwork) on public.megaframe_private_templates to branchline_megaframe_source_staging;
    -- Deliberately broad permissive PUBLIC policy, to prove the restrictive
    -- reader policy remains exact even when another policy would allow rows.
    create policy synthetic_broad_shared on public.megaframe_templates for select to public using(true);
    create policy synthetic_broad_private on public.megaframe_private_templates for select to public using(true);
    create policy frame_source_shared_exact on public.megaframe_templates as restrictive for select to branchline_megaframe_source_staging using (
      current_setting('branchline_megaframe.collection',true)='shared' and id::text=current_setting('branchline_megaframe.resource_id',true)
      and current_setting('branchline_megaframe.actor',true)~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$');
    create policy frame_source_private_exact on public.megaframe_private_templates as restrictive for select to branchline_megaframe_source_staging using (
      current_setting('branchline_megaframe.collection',true)='private' and id::text=current_setting('branchline_megaframe.resource_id',true)
      and owner_id::text=current_setting('branchline_megaframe.actor',true));
    -- Explicit permissive policy for the dedicated reader (also works where
    -- legacy policies are not applicable); restrictive policies always apply.
    create policy frame_source_shared_permit on public.megaframe_templates for select to branchline_megaframe_source_staging using(true);
    create policy frame_source_private_permit on public.megaframe_private_templates for select to branchline_megaframe_source_staging using(true);
    execute format('grant branchline_megaframe_source_staging to %I with set true',admin_name);
    if exists(select 1 from pg_roles where rolname='branchline_megaframe_source_staging' and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolinherit)) then raise exception 'FRAME_ROLE_PRIVILEGED'; end if;
    if exists(select 1 from (values('anon'),('authenticated'),('service_role')) x(n) where pg_has_role(x.n,'branchline_megaframe_source_staging','MEMBER')) then raise exception 'FRAME_API_ROLE_MEMBER'; end if;
    if has_table_privilege('branchline_megaframe_source_staging','branchline_files.files','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') or has_table_privilege('branchline_megaframe_source_staging','auth.users','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') then raise exception 'FRAME_UNEXPECTED_PRIVILEGES'; end if;
    insert into public.megaframe_templates values(chosen,rev,now(),artwork,'synthetic A'),(unrelated,gen_random_uuid(),now(),artwork,'synthetic B');
    insert into public.megaframe_private_templates values(chosen,rev,now(),actor,artwork,'synthetic A'),(unrelated,gen_random_uuid(),now(),actor,artwork,'synthetic B'),(wrong_owner,gen_random_uuid(),now(),other_actor,artwork,'synthetic C');
    execute 'set local role branchline_megaframe_source_staging';
    if exists(select id from public.megaframe_templates) or exists(select id from public.megaframe_private_templates) then raise exception 'FRAME_NO_CONTEXT_LEAK'; end if;
    perform set_config('branchline_megaframe.collection','shared',true),set_config('branchline_megaframe.resource_id',chosen::text,true),set_config('branchline_megaframe.actor',actor::text,true);
    if (select count(id) from public.megaframe_templates)<>1 or exists(select id from public.megaframe_templates where id=unrelated) or exists(select id from public.megaframe_private_templates) then raise exception 'FRAME_SHARED_SCOPE_LEAK'; end if;
    select id::text,revision::text,updated_at::text,null::text as owner_id,t.artwork into r from public.megaframe_templates t where id=chosen;
    if r.id<>chosen::text or r.revision<>rev::text or r.owner_id is not null or r.artwork<>artwork then raise exception 'FRAME_SHARED_EXACT_TEXT_MISMATCH'; end if;
    perform set_config('branchline_megaframe.collection','private',true);
    if (select count(id) from public.megaframe_private_templates)<>1 or exists(select id from public.megaframe_private_templates where id=unrelated) or exists(select id from public.megaframe_templates) then raise exception 'FRAME_PRIVATE_SCOPE_LEAK'; end if;
    select id::text,revision::text,updated_at::text,owner_id::text,t.artwork into r from public.megaframe_private_templates t where id=chosen;
    if r.id<>chosen::text or r.owner_id<>actor::text or r.artwork<>artwork then raise exception 'FRAME_PRIVATE_EXACT_TEXT_MISMATCH'; end if;
    -- Compare the exact binary and source-text SHA-256 values from the scoped row.
    if encode(sha256(decode(split_part(r.artwork,',',2),'base64')),'hex')<>encode(sha256(image),'hex') or encode(sha256(convert_to(r.artwork,'UTF8')),'hex')<>encode(sha256(convert_to(artwork,'UTF8')),'hex') then raise exception 'FRAME_HASH_MISMATCH'; end if;
    perform set_config('branchline_megaframe.resource_id',wrong_owner::text,true);
    if exists(select id from public.megaframe_private_templates) then raise exception 'FRAME_OTHER_OWNER_LEAK'; end if;
    perform set_config('branchline_megaframe.resource_id',chosen::text,true),set_config('branchline_megaframe.actor',other_actor::text,true);
    if exists(select id from public.megaframe_private_templates) then raise exception 'FRAME_CHANGED_ACTOR_LEAK'; end if;
    perform set_config('branchline_megaframe.actor',actor::text,true);
    blocked:=false;begin perform name from public.megaframe_private_templates where id=chosen;exception when insufficient_privilege then blocked:=true;end;
    if not blocked then raise exception 'FRAME_EXCESS_COLUMN_ACCESS'; end if;
    blocked:=false;begin update public.megaframe_private_templates set artwork='invalid' where id=chosen;exception when insufficient_privilege then blocked:=true;end;
    if not blocked then raise exception 'FRAME_WRITE_ALLOWED'; end if;
    execute 'reset role';
    raise exception using errcode='Z0001',message='rollback synthetic source tables, policies, role and membership';
  exception when sqlstate 'Z0001' then null;
  end;
  if to_regclass('public.megaframe_templates') is not null or to_regclass('public.megaframe_private_templates') is not null or exists(select 1 from pg_roles where rolname='branchline_megaframe_source_staging') then raise exception 'FRAME_ROLLBACK_FAILED'; end if;
end $frame$;
select 'MEGAFRAME_EXACT_SOURCE_ROLE_ROLLBACK_PASS' as result;
