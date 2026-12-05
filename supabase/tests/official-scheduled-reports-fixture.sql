-- Disposable PostgreSQL only. Synthetic records; no production credentials, recipients or report contents.
\set ON_ERROR_STOP on
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end$$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
create table public.dealers(id uuid primary key);
create table public.branches(id uuid primary key,dealer_id uuid not null references public.dealers(id),code text);
create table public.profiles(id uuid primary key,dealer_id uuid not null,branch_id uuid,role text,active boolean);
create function public.is_dealer_member(p uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and dealer_id=p)$$;
create function public.can_access_branch(p uuid) returns boolean language sql stable as $$
  select exists(select 1 from public.profiles pr join public.branches b on b.id=p where pr.id=auth.uid() and pr.active and b.dealer_id=pr.dealer_id and (pr.role='admin' or pr.branch_id=p))$$;
insert into public.dealers values ('d0000000-0000-0000-0000-000000000001'),('d0000000-0000-0000-0000-000000000002');
insert into public.branches values
 ('b0000000-0000-0000-0000-00000000000a','d0000000-0000-0000-0000-000000000001','A'),
 ('b0000000-0000-0000-0000-00000000000b','d0000000-0000-0000-0000-000000000001','B'),
 ('b0000000-0000-0000-0000-00000000000c','d0000000-0000-0000-0000-000000000002','C');
insert into public.profiles values
 ('a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001',null,'admin',true),
 ('a0000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000a','manager',true),
 ('a0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000b','manager',true),
 ('a0000000-0000-0000-0000-000000000004','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000a','ps',true),
 ('a0000000-0000-0000-0000-000000000005','d0000000-0000-0000-0000-000000000002',null,'admin',true);
