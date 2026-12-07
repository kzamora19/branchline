-- Disposable PostgreSQL test setup; no real application data.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create function public.is_dealer_admin(uuid) returns boolean language sql stable as $$select coalesce(auth.uid()='00000000-0000-0000-0000-000000000099'::uuid,false)$$;
create function public.normalize_barcode(text) returns text language sql immutable as $$select lpad(trim($1),8,'0')$$;
create function public.confirmed_product_brand(text,text) returns text language sql immutable as $$select $1$$;
create table public.products(id uuid primary key default gen_random_uuid(),dealer_id uuid not null,branch_id uuid not null,barcode text not null,brand text,category text,sub_category text,model_description text not null,srp numeric,updated_at timestamptz default now(),unique(branch_id,barcode));
create table public.sale_lines(id uuid primary key default gen_random_uuid(),dealer_id uuid,barcode text,brand text,category text,sub_category text,model_description text,quantity integer,selling_price numeric);
create table public.inventory_snapshots(id uuid primary key default gen_random_uuid(),branch_id uuid,imported_at timestamptz default now());
create table public.inventory_stock(branch_id uuid,barcode text,quantity integer,serialized boolean,snapshot_id uuid,primary key(branch_id,barcode));
create table public.inventory_serials(branch_id uuid,barcode text,serial text);
create function public.inventory_classification_admin_only() returns trigger language plpgsql security definer as $$begin if not public.is_dealer_admin(old.dealer_id) then raise exception 'Only an administrator can classify products with missing brand or category.';end if;return new;end$$;
create trigger inventory_classification_admin_only before update of brand,category,sub_category on products for each row execute function public.inventory_classification_admin_only();
create function public.inventory_products_sync_statement() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  with metadata as materialized (
    select distinct on(dealer_id,barcode) dealer_id,barcode,brand,category,sub_category,model_description from inventory_changed_products order by dealer_id,barcode,branch_id
  ) update public.sale_lines l set brand=p.brand,category=p.category,sub_category=p.sub_category,model_description=p.model_description
    from metadata p where l.dealer_id=p.dealer_id and l.barcode=p.barcode
    and (l.brand,l.category,l.sub_category,l.model_description) is distinct from (p.brand,p.category,p.sub_category,p.model_description);
  with latest as materialized (
    select b.branch_id,s.id from (select distinct branch_id from inventory_changed_products) b
    cross join lateral(select id from inventory_snapshots where branch_id=b.branch_id order by imported_at desc,id desc limit 1) s
  ) insert into inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
  select p.branch_id,p.barcode,0,false,s.id from inventory_changed_products p join latest s on s.branch_id=p.branch_id on conflict do nothing;
  return null;
end;$$;
create trigger inventory_product_update_sync after update on products referencing old table as inventory_previous_products new table as inventory_changed_products for each statement execute function public.inventory_products_sync_statement();
grant usage on schema public,auth to authenticated;
grant select,update on public.products to authenticated;
insert into public.products(dealer_id,branch_id,barcode,brand,category,sub_category,model_description,srp)
select '00000000-0000-0000-0000-000000000001',b,c,brand,category,subcategory,description,1000
from (values ('00000000-0000-0000-0000-000000000011'::uuid),('00000000-0000-0000-0000-000000000012'::uuid)) branches(b)
cross join (values
 ('00065652','Unclassified',null,null,'TCL TV 55T6D'),
 ('00000002','TCL','TV','SMART','Known TV'),
 ('00000003','Unclassified',null,null,'Conflicting history'),
 ('00000004','Unclassified',null,null,'Uncertain source'),
 ('00000005','Unclassified',null,null,'No initialized stock'),
 ('00000006','LG','TV',null,'Conflicting existing brand')
) data(c,brand,category,subcategory,description);
insert into public.products(dealer_id,branch_id,barcode,brand,category,sub_category,model_description,srp)
values('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000021','00065652','Unclassified',null,null,'Other dealer TV',500);
insert into inventory_snapshots(branch_id) select distinct branch_id from products;
insert into inventory_stock select p.branch_id,p.barcode,4,true,s.id from products p join inventory_snapshots s using(branch_id) where p.barcode<>'00000005';
insert into inventory_serials select branch_id,barcode,'SERIAL-'||branch_id from products where barcode='00065652';
insert into sale_lines(dealer_id,barcode,brand,category,sub_category,model_description,quantity,selling_price)
values ('00000000-0000-0000-0000-000000000001','00065652','Unclassified',null,null,'TCL TV 55T6D',2,849),
('00000000-0000-0000-0000-000000000001','00000003','LG','TV','SMART','Conflicting history',1,999);
