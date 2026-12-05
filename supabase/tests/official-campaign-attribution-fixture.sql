-- Disposable PostgreSQL only. Synthetic records; no production credentials or customer data.
\set ON_ERROR_STOP on
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end$$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
create table public.dealers(id uuid primary key);
create table public.branches(id uuid primary key,dealer_id uuid not null references public.dealers(id),code text);
create table public.profiles(id uuid primary key,dealer_id uuid not null,branch_id uuid,role text,active boolean);
create function public.is_dealer_member(p uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and dealer_id=p)$$;
create function public.can_access_branch(p uuid) returns boolean language sql stable as $$
  select exists(select 1 from public.profiles pr join public.branches b on b.id=p where pr.id=auth.uid() and pr.active and b.dealer_id=pr.dealer_id and (pr.role='admin' or pr.branch_id=p))$$;
create table public.calendar_events(id uuid primary key,dealer_id uuid not null,branch_ids uuid[] not null default '{}',title text not null,kind text not null,starts_on date not null,ends_on date not null,cancelled_at timestamptz);
create table public.sales(id uuid primary key,dealer_id uuid,branch_id uuid,sold_on date);
create table public.sale_lines(id uuid primary key default gen_random_uuid(),sale_id uuid references public.sales,barcode text);
create table public.reviewed_promotions(id uuid primary key,valid_from date,valid_to date,revoked_at timestamptz);
create table public.sale_promotion_groups(id uuid primary key default gen_random_uuid(),sale_id uuid references public.sales,promotion_id uuid references public.reviewed_promotions,barcode text,bundle_total numeric);
create table public.sales_returns(source_sale_id uuid,return_sale_id uuid);

insert into public.dealers values ('d0000000-0000-0000-0000-000000000001'),('d0000000-0000-0000-0000-000000000002');
insert into public.branches values
 ('b0000000-0000-0000-0000-00000000000a','d0000000-0000-0000-0000-000000000001','A'),
 ('b0000000-0000-0000-0000-00000000000b','d0000000-0000-0000-0000-000000000001','B'),
 ('b0000000-0000-0000-0000-00000000000c','d0000000-0000-0000-0000-000000000002','C');
insert into public.profiles values
 ('a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001',null,'admin',true),
 ('a0000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000a','manager',true),
 ('a0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000b','manager',true),
 ('a0000000-0000-0000-0000-000000000004','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000a','ps',true);
-- Campaign window is relative to the Manila date so the test does not age.
create temp table d as select (now() at time zone 'Asia/Manila')::date t;
insert into public.calendar_events select 'e0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001',
 array['b0000000-0000-0000-0000-00000000000a','b0000000-0000-0000-0000-00000000000b']::uuid[],'Payday','promotion',t-10,t-1,null from d;
insert into public.calendar_events select 'e0000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000001','{}','Ongoing','mall_sale',t-1,t+5,null from d;
insert into public.calendar_events select 'e0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000001','{}','Holiday','holiday',t-1,t+5,null from d;
insert into public.calendar_events select 'e0000000-0000-0000-0000-000000000004','d0000000-0000-0000-0000-000000000001','{}','Cancelled','promotion',t-1,t+5,now() from d;
insert into public.reviewed_promotions select 'f0000000-0000-0000-0000-000000000001',t-30,t+30,null from d;
insert into public.reviewed_promotions select 'f0000000-0000-0000-0000-000000000002',t-30,t-6,null from d;
insert into public.reviewed_promotions select 'f0000000-0000-0000-0000-000000000003',t-30,t+30,now() from d;
insert into public.sales select v.id::uuid,'d0000000-0000-0000-0000-000000000001',v.b::uuid,d.t+v.o from d,(values
 ('50000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-00000000000a',-5),
 ('50000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-00000000000a',-4),
 ('50000000-0000-0000-0000-000000000003','b0000000-0000-0000-0000-00000000000b',-3),
 ('50000000-0000-0000-0000-000000000004','b0000000-0000-0000-0000-00000000000a',-2),
 ('50000000-0000-0000-0000-000000000005','b0000000-0000-0000-0000-00000000000a',-20),
 ('50000000-0000-0000-0000-000000000006','b0000000-0000-0000-0000-00000000000b',-3),
 ('50000000-0000-0000-0000-000000000007','b0000000-0000-0000-0000-00000000000a',-3)) v(id,b,o);
insert into public.sale_lines(sale_id,barcode) values
 ('50000000-0000-0000-0000-000000000001','00123'),('50000000-0000-0000-0000-000000000002','123'),
 ('50000000-0000-0000-0000-000000000003','456'),('50000000-0000-0000-0000-000000000004','123'),
 ('50000000-0000-0000-0000-000000000005','123'),('50000000-0000-0000-0000-000000000006','123'),
 ('50000000-0000-0000-0000-000000000007','123');
insert into public.sale_promotion_groups(sale_id,promotion_id,barcode,bundle_total) values
 ('50000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-000000000001','00123',1000),
 ('50000000-0000-0000-0000-000000000002','f0000000-0000-0000-0000-000000000002','123',900),
 ('50000000-0000-0000-0000-000000000004','f0000000-0000-0000-0000-000000000001','123',800),
 ('50000000-0000-0000-0000-000000000005','f0000000-0000-0000-0000-000000000001','123',700),
 ('50000000-0000-0000-0000-000000000006','f0000000-0000-0000-0000-000000000003','123',600),
 ('50000000-0000-0000-0000-000000000007','f0000000-0000-0000-0000-000000000001','123',500);
insert into public.sales_returns values ('50000000-0000-0000-0000-000000000004','50000000-0000-0000-0000-0000000000ff');
grant select on all tables in schema public to authenticated;
