-- Cross-app campaign attribution (CANDIDATE, not a migration; not installed in production).
-- Campaigns are calendar_events. Products and creative assets are linked explicitly by
-- authorized managers. Sales are attributed only through recorded promotion groups on
-- actual invoices; calendar overlap alone is reported as a gap, never as attribution.
create schema if not exists branchline_private;

create or replace function branchline_private.campaign_barcode(p text) returns text
language sql immutable set search_path='' as $$
  select case when btrim(coalesce(p,'')) ~ '^[0-9]+$' then coalesce(nullif(ltrim(btrim(p),'0'),''),'0') else upper(btrim(coalesce(p,''))) end
$$;

create table if not exists public.campaign_product_links (
  campaign_id uuid not null references public.calendar_events(id) on delete restrict,
  barcode text not null check (length(btrim(barcode)) between 1 and 80),
  linked_by uuid not null references public.profiles(id) on delete restrict,
  linked_at timestamptz not null default now(),
  revoked_by uuid references public.profiles(id) on delete restrict,
  revoked_at timestamptz,
  check ((revoked_by is null) = (revoked_at is null)),
  primary key (campaign_id, barcode)
);

create table if not exists public.campaign_asset_links (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.calendar_events(id) on delete restrict,
  app text not null check (app in ('megaframe','flyer','megapost')),
  asset_ref text not null check (length(btrim(asset_ref)) between 1 and 200),
  asset_sha256 text not null check (asset_sha256 ~ '^[0-9a-f]{64}$'),
  branch_ids uuid[] not null check (cardinality(branch_ids) between 1 and 200 and array_position(branch_ids,null) is null),
  barcodes text[] not null default '{}' check (cardinality(barcodes) <= 200 and array_position(barcodes,null) is null),
  linked_by uuid not null references public.profiles(id) on delete restrict,
  linked_at timestamptz not null default now(),
  revoked_by uuid references public.profiles(id) on delete restrict,
  revoked_at timestamptz,
  check ((revoked_by is null) = (revoked_at is null)),
  unique (campaign_id, app, asset_ref, asset_sha256)
);
create index if not exists campaign_asset_links_campaign_idx on public.campaign_asset_links(campaign_id) where revoked_at is null;
alter table public.campaign_product_links enable row level security;
alter table public.campaign_asset_links enable row level security;
revoke all on public.campaign_product_links, public.campaign_asset_links from public, anon, authenticated;

-- Returns the campaign row the caller may manage, or raises 42501.
create or replace function branchline_private.campaign_for_manager(p_campaign uuid, p_write boolean)
returns public.calendar_events language plpgsql stable security definer set search_path='' as $fn$
declare c public.calendar_events; r text;
begin
  select p.role into r from public.profiles p where p.id = auth.uid() and p.active;
  if r is null or r not in ('manager','district_manager','admin') then raise exception 'Manager access required.' using errcode='42501'; end if;
  select * into c from public.calendar_events e where e.id = p_campaign and e.cancelled_at is null and e.kind in ('promotion','mall_sale');
  if not found or not public.is_dealer_member(c.dealer_id) then raise exception 'Campaign is not available.' using errcode='42501'; end if;
  -- Writers must reach every campaign branch; an all-branch campaign needs dealer admin access.
  if p_write and ((cardinality(c.branch_ids) = 0 and r <> 'admin')
      or exists (select 1 from unnest(c.branch_ids) b where not public.can_access_branch(b))) then
    raise exception 'Not authorized for every campaign branch.' using errcode='42501';
  end if;
  return c;
end $fn$;

create or replace function public.branchline_campaign_link_products(p_campaign uuid, p_barcodes text[])
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare c public.calendar_events; added int; total int;
begin
  c := branchline_private.campaign_for_manager(p_campaign, true);
  if p_barcodes is null or cardinality(p_barcodes) not between 1 and 500
     or exists (select 1 from unnest(p_barcodes) b where b is null or length(btrim(b)) not between 1 and 80) then
    raise exception 'Provide 1 to 500 barcodes.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign-links:' || c.id::text, 0));
  insert into public.campaign_product_links(campaign_id, barcode, linked_by)
  select distinct c.id, btrim(b), auth.uid() from unnest(p_barcodes) b
  where not exists (select 1 from public.campaign_product_links l where l.campaign_id = c.id and l.revoked_at is null
    and branchline_private.campaign_barcode(l.barcode) = branchline_private.campaign_barcode(b))
  on conflict (campaign_id, barcode) do update set revoked_at = null, revoked_by = null, linked_by = excluded.linked_by, linked_at = now()
    where public.campaign_product_links.revoked_at is not null;
  get diagnostics added = row_count;
  select count(*) into total from public.campaign_product_links where campaign_id = c.id and revoked_at is null;
  return jsonb_build_object('added', added, 'linkedProducts', total);
end $fn$;

create or replace function public.branchline_campaign_link_asset(p_campaign uuid, p_app text, p_asset_ref text, p_asset_sha256 text, p_branch_ids uuid[], p_barcodes text[])
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare c public.calendar_events; link_id uuid; created boolean := false;
begin
  c := branchline_private.campaign_for_manager(p_campaign, true);
  if p_app not in ('megaframe','flyer','megapost') or length(btrim(coalesce(p_asset_ref,''))) not between 1 and 200
     or coalesce(p_asset_sha256,'') !~ '^[0-9a-f]{64}$' or p_branch_ids is null or cardinality(p_branch_ids) = 0
     or cardinality(coalesce(p_barcodes,'{}')) > 200 then
    raise exception 'Asset reference is incomplete.' using errcode='22023';
  end if;
  if exists (select 1 from unnest(p_branch_ids) b where b is null or not public.can_access_branch(b)
      or (cardinality(c.branch_ids) > 0 and not b = any(c.branch_ids))
      or not exists (select 1 from public.branches x where x.id = b and x.dealer_id = c.dealer_id)) then
    raise exception 'Asset branches must be authorized campaign branches.' using errcode='22023';
  end if;
  select id into link_id from public.campaign_asset_links
  where campaign_id = c.id and app = p_app and asset_ref = btrim(p_asset_ref) and asset_sha256 = p_asset_sha256 and revoked_at is null;
  if link_id is null then
    insert into public.campaign_asset_links(campaign_id, app, asset_ref, asset_sha256, branch_ids, barcodes, linked_by)
    values (c.id, p_app, btrim(p_asset_ref), p_asset_sha256,
      (select array_agg(distinct b order by b) from unnest(p_branch_ids) b),
      coalesce((select array_agg(distinct btrim(x) order by btrim(x)) from unnest(p_barcodes) x where length(btrim(x)) between 1 and 80), '{}'),
      auth.uid())
    on conflict (campaign_id, app, asset_ref, asset_sha256) do update set revoked_at = null, revoked_by = null, linked_at = now(), linked_by = excluded.linked_by,
      branch_ids = excluded.branch_ids, barcodes = excluded.barcodes
    returning id into link_id;
    created := true;
  end if;
  return jsonb_build_object('assetLinkId', link_id, 'created', created);
end $fn$;

-- Attribution and gap review for the caller's accessible campaign branches only.
create or replace function public.branchline_campaign_attribution(p_campaign uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare c public.calendar_events; scope uuid[]; today date := (now() at time zone 'Asia/Manila')::date; through date; result jsonb;
begin
  c := branchline_private.campaign_for_manager(p_campaign, false);
  select coalesce(array_agg(b.id order by b.id), '{}') into scope from public.branches b
  where b.dealer_id = c.dealer_id and (cardinality(c.branch_ids) = 0 or b.id = any(c.branch_ids)) and public.can_access_branch(b.id);
  if cardinality(scope) = 0 then raise exception 'Not authorized for any campaign branch.' using errcode='42501'; end if;
  through := least(c.ends_on, today);
  with products as (
    select l.barcode, branchline_private.campaign_barcode(l.barcode) k from public.campaign_product_links l where l.campaign_id = c.id and l.revoked_at is null
  ), assets as (
    select a.* from public.campaign_asset_links a where a.campaign_id = c.id and a.revoked_at is null and a.branch_ids && scope
  ), groups as (
    select s.id sale_id, s.branch_id, s.sold_on, g.barcode, coalesce(g.bundle_total, 0) amount, rp.valid_from, rp.valid_to, rp.revoked_at promo_revoked,
      exists (select 1 from public.sales_returns r where r.source_sale_id = s.id) returned
    from public.sales s join public.sale_promotion_groups g on g.sale_id = s.id join public.reviewed_promotions rp on rp.id = g.promotion_id
    where s.dealer_id = c.dealer_id and s.branch_id = any(scope) and s.sold_on between c.starts_on and through
      and branchline_private.campaign_barcode(g.barcode) in (select k from products)
  ), attributed as (
    select * from groups where not returned and promo_revoked is null
      and (valid_from is null or sold_on >= valid_from) and (valid_to is null or sold_on <= valid_to)
  ), unlinked as (
    select distinct s.id from public.sales s join public.sale_lines l on l.sale_id = s.id
    where s.dealer_id = c.dealer_id and s.branch_id = any(scope) and s.sold_on between c.starts_on and through
      and branchline_private.campaign_barcode(l.barcode) in (select k from products)
      and not exists (select 1 from public.sale_promotion_groups g where g.sale_id = s.id and branchline_private.campaign_barcode(g.barcode) = branchline_private.campaign_barcode(l.barcode))
  ), gaps as (
    select 'NO_PRODUCTS' code, null::text barcode, null::text asset, 0 invoices where not exists (select 1 from products)
    union all select 'NO_ASSETS', null, null, 0 where not exists (select 1 from assets)
    union all select 'PERIOD_NOT_ELAPSED', null, null, 0 where c.ends_on >= today
    union all select 'PRODUCT_WITHOUT_ASSET', p.barcode, null, 0 from products p
      where exists (select 1 from assets) and not exists (select 1 from assets a, unnest(a.barcodes) x where branchline_private.campaign_barcode(x) = p.k)
    union all select 'ASSET_PRODUCT_NOT_IN_CAMPAIGN', x, a.app || ':' || a.asset_ref, 0 from assets a, unnest(a.barcodes) x
      where branchline_private.campaign_barcode(x) not in (select k from products)
    union all select 'PRODUCT_WITHOUT_PROMOTION_SALES', p.barcode, null, 0 from products p
      where not exists (select 1 from attributed t where branchline_private.campaign_barcode(t.barcode) = p.k)
    union all select 'SALES_WITHOUT_PROMOTION_RECORD', null, null, count(*)::int from unlinked having count(*) > 0
    union all select 'PROMOTION_OUTSIDE_VALIDITY', null, null, count(distinct sale_id)::int from groups
      where not returned and promo_revoked is null and not ((valid_from is null or sold_on >= valid_from) and (valid_to is null or sold_on <= valid_to)) having count(*) > 0
    union all select 'PROMOTION_REVOKED', null, null, count(distinct sale_id)::int from groups where not returned and promo_revoked is not null having count(*) > 0
    union all select 'RETURNED_EXCLUDED', null, null, count(distinct sale_id)::int from groups where returned having count(*) > 0
  )
  select jsonb_build_object(
    'campaign', jsonb_build_object('id', c.id, 'title', c.title, 'startsOn', c.starts_on, 'endsOn', c.ends_on, 'through', through, 'branches', to_jsonb(scope)),
    'products', coalesce((select jsonb_agg(barcode order by barcode) from products), '[]'),
    'assets', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'app', a.app, 'assetRef', a.asset_ref, 'sha256', a.asset_sha256,
        'branches', (select coalesce(jsonb_agg(b order by b), '[]') from unnest(a.branch_ids) b where b = any(scope)), 'barcodes', to_jsonb(a.barcodes)) order by a.linked_at, a.id)
      from assets a), '[]'),
    'attributed', coalesce((select jsonb_agg(jsonb_build_object('branchId', branch_id, 'barcode', barcode, 'invoices', invoices, 'amount', amount) order by branch_id, barcode)
      from (select branch_id, min(barcode) barcode, count(distinct sale_id) invoices, sum(amount) amount from attributed group by branch_id, branchline_private.campaign_barcode(barcode)) t), '[]'),
    'gaps', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'barcode', barcode, 'asset', asset, 'invoices', invoices) order by code, barcode, asset) from gaps), '[]')
  ) into result;
  return result;
end $fn$;

revoke all on function branchline_private.campaign_for_manager(uuid, boolean) from public, anon, authenticated;
revoke all on function public.branchline_campaign_link_products(uuid, text[]), public.branchline_campaign_link_asset(uuid, text, text, text, uuid[], text[]),
  public.branchline_campaign_attribution(uuid) from public, anon;
grant execute on function public.branchline_campaign_link_products(uuid, text[]), public.branchline_campaign_link_asset(uuid, text, text, text, uuid[], text[]),
  public.branchline_campaign_attribution(uuid) to authenticated;
