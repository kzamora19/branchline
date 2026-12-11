-- Reviewed PTG catalog metadata correction. This is a private maintenance API,
-- not an endpoint for browser users. Never use it to import price or stock.
begin;
create schema if not exists branchline_private;
create table if not exists branchline_private.catalog_classification_repairs (
  batch_id uuid not null,
  product_id uuid not null,
  dealer_id uuid not null,
  barcode text not null,
  before_fields jsonb not null,
  after_fields jsonb not null,
  evidence jsonb not null,
  corrected_at timestamptz not null default now(),
  operator_role text not null,
  primary key(batch_id,product_id)
);
alter table branchline_private.catalog_classification_repairs enable row level security;
revoke all on branchline_private.catalog_classification_repairs from public,anon,authenticated,service_role;

-- A trusted management SQL connection is a database-owner maintenance session,
-- never an impersonated app user. The special flag is effective only there.
-- Normal admin-only classification permission remains unchanged.
create or replace function public.inventory_classification_admin_only()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if not public.is_dealer_admin(old.dealer_id) and not (
    session_user='postgres' and current_setting('role',true)='none'
    and auth.uid() is null and current_setting('branchline.catalog_metadata_repair',true)='on'
  ) then
    raise exception 'Only an administrator can classify products with missing brand or category.';
  end if;
  return new;
end;
$$;

create or replace function branchline_private.catalog_classification_plan(p_dealer uuid,p_evidence jsonb)
returns table(product_id uuid,barcode text,before_fields jsonb,after_fields jsonb,evidence jsonb)
language sql stable security invoker set search_path=pg_catalog,public as $$
  with raw as (
    select e.barcode, upper(trim(e.brand)) brand, upper(trim(e.category)) category,
      nullif(upper(trim(e.sub_category)),'') subcategory, e.master_rows,e.memo_rows
    from jsonb_to_recordset(p_evidence) e(barcode text,brand text,category text,sub_category text,master_rows integer,memo_rows integer)
  ), trusted as (
    select r.* from raw r
    where r.barcode=public.normalize_barcode(r.barcode)
      and r.brand not in ('','UNCLASSIFIED','UNKNOWN','N/A','LA','AMERICAN','FISHER','G')
      and r.category not in ('','UNCLASSIFIED','UNKNOWN','N/A','BUNDLE','BUY1 GET1','OTHERS','FREE')
      and coalesce(r.master_rows,0)+coalesce(r.memo_rows,0)>0
      and (select count(*) from raw a where a.barcode=r.barcode)=1
      and exists(select 1 from public.products p where p.dealer_id=p_dealer and upper(trim(p.category))=r.category)
  ), joined as (
    select p.*,t.brand eb,t.category ec,t.subcategory es,t.master_rows,t.memo_rows,
      public.confirmed_product_brand(t.brand,p.model_description) cb
    from public.products p join trusted t on t.barcode=p.barcode
    where p.dealer_id=p_dealer
  ), grouped as (
    select j.barcode,min(cb) canonical_brand,min(ec) canonical_category,min(es) source_subcategory,
      min(model_description) description,
      min(upper(trim(sub_category))) filter(where coalesce(upper(trim(sub_category)),'') not in ('','UNCLASSIFIED')) existing_subcategory,
      count(distinct upper(trim(sub_category))) filter(where coalesce(upper(trim(sub_category)),'') not in ('','UNCLASSIFIED')) existing_sub_count,
      bool_and(coalesce(upper(trim(brand)),'') in ('','UNCLASSIFIED') or upper(trim(brand))=upper(cb)) brand_ok,
      bool_and(coalesce(upper(trim(category)),'') in ('','UNCLASSIFIED') or upper(trim(category))=ec) category_ok,
      count(distinct model_description)=1 description_ok,count(distinct cb)=1 brand_identity_ok,
      bool_and(not exists(select 1 from public.inventory_snapshots s where s.branch_id=j.branch_id)
        or exists(select 1 from public.inventory_stock st where st.branch_id=j.branch_id and st.barcode=j.barcode)) stock_ok
    from joined j group by j.barcode
  ), approved as (
    select g.*,coalesce(g.existing_subcategory,nullif(g.source_subcategory,'UNCLASSIFIED')) target_subcategory
    from grouped g
    where g.brand_ok and g.category_ok and g.description_ok and g.brand_identity_ok and g.stock_ok and g.existing_sub_count<=1
      and upper(g.canonical_brand) not in ('LA','AMERICAN','FISHER','G')
  ), safe as (
    select a.* from approved a
    where not exists (
      select 1 from public.sale_lines l where l.dealer_id=p_dealer and l.barcode=a.barcode
      and ((coalesce(upper(trim(l.brand)),'') not in ('','UNCLASSIFIED') and upper(trim(l.brand))<>upper(a.canonical_brand))
        or (coalesce(upper(trim(l.category)),'') not in ('','UNCLASSIFIED') and upper(trim(l.category))<>a.canonical_category)
        or (coalesce(upper(trim(l.sub_category)),'') not in ('','UNCLASSIFIED') and upper(trim(l.sub_category)) is distinct from a.target_subcategory)
        or (nullif(trim(l.model_description),'') is not null and l.model_description is distinct from a.description))
    )
  ), planned as (
    select j.id product_id,j.barcode,
      jsonb_build_object('brand',j.brand,'category',j.category,'sub_category',j.sub_category) before_fields,
      jsonb_build_object('brand',case when coalesce(upper(trim(j.brand)),'') in ('','UNCLASSIFIED') then a.canonical_brand else j.brand end,
        'category',case when coalesce(upper(trim(j.category)),'') in ('','UNCLASSIFIED') then a.canonical_category else j.category end,
        'sub_category',case when coalesce(upper(trim(j.sub_category)),'') in ('','UNCLASSIFIED') and a.target_subcategory is not null then a.target_subcategory else j.sub_category end) after_fields,
      jsonb_build_object('brand',j.eb,'category',j.ec,'sub_category',j.es,'master_rows',j.master_rows,'memo_rows',j.memo_rows) evidence
    from joined j join safe a on a.barcode=j.barcode
  )
  select p.product_id,p.barcode,p.before_fields,p.after_fields,p.evidence from planned p
  where p.before_fields is distinct from p.after_fields
  order by p.barcode,p.product_id
$$;
revoke all on function branchline_private.catalog_classification_plan(uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function branchline_private.apply_catalog_classification_repair(
  p_dealer uuid,p_evidence jsonb,p_expected_count integer,p_expected_hash text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  v_batch uuid:=gen_random_uuid();
  v_plan jsonb;
  v_count integer;
  v_changed integer;
  v_catalog_scope_owned boolean;
begin
  if session_user<>'postgres' or current_user<>'postgres' or current_setting('role',true)<>'none' or auth.uid() is not null then
    raise exception 'Direct database-owner maintenance session required.';
  end if;
  if p_dealer is null or jsonb_typeof(p_evidence) is distinct from 'array' or jsonb_array_length(p_evidence) not between 1 and 20000
    or p_expected_count is null or p_expected_count<1 or p_expected_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'A reviewed, bounded catalog classification plan is required.';
  end if;
  -- Serialize against product catalog writes. Existing inventory and sale
  -- allocator locks are preserved; no stock or serial API is called.
  lock table public.products in share row exclusive mode;
  lock table public.sale_lines in share row exclusive mode;
  lock table public.inventory_stock in share row exclusive mode;
  lock table public.inventory_snapshots in share mode;
  select coalesce(jsonb_agg(to_jsonb(p) order by p.barcode,p.product_id),'[]'::jsonb),count(*)::integer
    into v_plan,v_count from branchline_private.catalog_classification_plan(p_dealer,p_evidence) p;
  if v_count<>p_expected_count or encode(sha256(convert_to(v_plan::text,'UTF8')),'hex') is distinct from p_expected_hash then
    raise exception 'Catalog or evidence changed since preview; review the new plan before applying.';
  end if;
  v_catalog_scope_owned:=branchline_private.catalog_preservation_enter();
  perform set_config('branchline.catalog_metadata_repair','on',true);
  update public.products p set brand=r.after_fields->>'brand',category=r.after_fields->>'category',
    sub_category=r.after_fields->>'sub_category',updated_at=now()
  from jsonb_to_recordset(v_plan) r(product_id uuid,barcode text,before_fields jsonb,after_fields jsonb,evidence jsonb)
  where p.id=r.product_id and p.dealer_id=p_dealer
    and jsonb_build_object('brand',p.brand,'category',p.category,'sub_category',p.sub_category)=r.before_fields;
  get diagnostics v_changed=row_count;
  perform set_config('branchline.catalog_metadata_repair','off',true);
  if v_changed<>v_count then raise exception 'Catalog changed during update; correction rolled back.'; end if;
  if exists(select 1 from jsonb_to_recordset(v_plan) r(product_id uuid,after_fields jsonb)
    join public.products p on p.id=r.product_id
    where jsonb_build_object('brand',p.brand,'category',p.category,'sub_category',p.sub_category) is distinct from r.after_fields) then
    raise exception 'Product classification verification failed; correction rolled back.';
  end if;
  insert into branchline_private.catalog_classification_repairs(batch_id,product_id,dealer_id,barcode,before_fields,after_fields,evidence,operator_role)
  select v_batch,r.product_id,p_dealer,r.barcode,r.before_fields,r.after_fields,r.evidence,session_user
  from jsonb_to_recordset(v_plan) r(product_id uuid,barcode text,before_fields jsonb,after_fields jsonb,evidence jsonb);
  perform branchline_private.catalog_preservation_exit(v_catalog_scope_owned);
  return jsonb_build_object('batch_id',v_batch,'corrected_records',v_changed,'plan_sha256',p_expected_hash);
end;
$$;
revoke all on function branchline_private.apply_catalog_classification_repair(uuid,jsonb,integer,text) from public,anon,authenticated,service_role;
commit;
