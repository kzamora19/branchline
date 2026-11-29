-- Disposable CI-only schema, no customer or production records.
\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema branchline_private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated,service_role;
grant execute on function auth.uid() to authenticated,service_role;
create table public.dealers(id uuid primary key);
create table public.branches(id uuid primary key,dealer_id uuid not null references public.dealers(id),code text);
create table public.profiles(id uuid primary key,dealer_id uuid not null,branch_id uuid,role text,active boolean);
create table public.products(id uuid primary key default gen_random_uuid(),dealer_id uuid,branch_id uuid,barcode text,active boolean,srp numeric);
create table public.sales(id uuid primary key default gen_random_uuid(),branch_id uuid,dealer_id uuid,ps_id uuid,invoice_number text,sold_on date);
create table public.reviewed_promotions(id uuid primary key default gen_random_uuid(),dealer_id uuid,branch_id uuid,barcode text,description text,valid_from date,valid_to date,price_conflict boolean,source_name text,source_page int,source_excerpt text,components jsonb,reviewed_by uuid,memo_srp numeric,tag_price numeric,revoked_at timestamptz,revoked_by uuid);
create table public.sale_promotion_groups(id uuid primary key default gen_random_uuid(),sale_id uuid references public.sales(id),promotion_id uuid references public.reviewed_promotions(id),barcode text,description text,bundle_total numeric,source_snapshot jsonb);
create function public.can_manage_branch(p_branch_id uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and role='manager' and branch_id=p_branch_id)$$;
create function public.can_access_branch(p_branch_id uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and branch_id=p_branch_id)$$;
create function public.is_dealer_member(p_dealer_id uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and dealer_id=p_dealer_id)$$;
create function public.inventory_lock(p_branch uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtextextended(p_branch::text,0))$$;
create function public.normalize_barcode(p text) returns text language sql immutable as $$select case when btrim(p)~'^[0-9]{1,7}$' then lpad(btrim(p),8,'0') else btrim(p) end$$;
grant select on public.profiles,public.branches,public.products,public.sales to authenticated,service_role;
alter table public.sales enable row level security;
create policy sales_read on public.sales for select to authenticated using(public.can_access_branch(branch_id));
-- A deliberately small test double of the deployed writer contract. Real
-- inventory, serials, returns and allocation remain mandatory staging gates.
create function branchline_private.save_promotion_sales(p_bundles jsonb,p_customer_name text,p_invoice_number text,p_sold_on date,p_regular_lines jsonb,p_payment_mode text,p_city text,p_barangay text,p_serials jsonb,p_fulfillment_method text,p_dg_amount numeric,p_sale_id uuid,p_reconcile boolean)
returns uuid language plpgsql as $$
declare s uuid; b jsonb; p public.reviewed_promotions%rowtype; a public.profiles%rowtype;
begin
 select * into strict a from public.profiles where id=auth.uid() and active and role='ps';
 insert into public.sales(branch_id,dealer_id,ps_id,invoice_number,sold_on) values(a.branch_id,a.dealer_id,a.id,p_invoice_number,p_sold_on) returning id into s;
 for b in select value from jsonb_array_elements(p_bundles) loop
  select * into strict p from public.reviewed_promotions where id=(b->>'promotion')::uuid and revoked_at is null;
  insert into public.sale_promotion_groups(sale_id,promotion_id,barcode,description,bundle_total,source_snapshot) values(s,p.id,p.barcode,p.description,(b->>'bundle_total')::numeric,to_jsonb(p));
 end loop;
 if p_invoice_number='FORCE-ROLLBACK' then raise exception 'test inventory writer failure';end if;
 return s;
end;$$;
insert into public.dealers values('00000000-0000-0000-0000-000000000001');
insert into public.branches values
 ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','STG'),
 ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001','CAU');
insert into public.profiles values
 ('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','manager',true),
 ('00000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','ps',true),
 ('00000000-0000-0000-0000-000000000023','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012','ps',true);
insert into public.products(dealer_id,branch_id,barcode,active,srp) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000528',true,249.95),
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000529',true,59.95);
