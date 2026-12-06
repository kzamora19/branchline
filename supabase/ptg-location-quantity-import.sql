begin;
create table public.ptg_location_quantity_reports (
  dealer_id uuid not null references public.dealers(id),
  location_name text not null,
  reported_at timestamptz not null,
  complete boolean not null,
  imported_by uuid not null,
  primary key (dealer_id, location_name)
);
create table public.ptg_location_quantities (
  dealer_id uuid not null,
  location_name text not null,
  barcode text not null,
  quantity integer not null check (quantity >= 0),
  reported_at timestamptz not null,
  primary key (dealer_id, location_name, barcode),
  foreign key (dealer_id, location_name) references public.ptg_location_quantity_reports(dealer_id, location_name)
);
create index ptg_location_quantities_product on public.ptg_location_quantities(dealer_id, barcode);
alter table public.ptg_location_quantity_reports enable row level security;
alter table public.ptg_location_quantities enable row level security;
revoke all on public.ptg_location_quantity_reports, public.ptg_location_quantities from public, anon, authenticated;
grant select on public.ptg_location_quantity_reports, public.ptg_location_quantities to service_role;

create function public.import_ptg_location_quantities(p_reported_at timestamptz, p_locations jsonb)
returns integer language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_dealer uuid;
  v_location jsonb;
  v_name text;
  v_complete boolean;
  v_latest timestamptz;
begin
  select p.dealer_id into v_dealer from public.profiles p
  where p.id = auth.uid() and p.active and p.role = 'admin';
  if v_dealer is null then raise exception 'An active Sales Tracker administrator is required.'; end if;
  if p_reported_at is null or not isfinite(p_reported_at) or p_reported_at > now() + interval '5 minutes' then
    raise exception 'Use the timestamp printed in the inventory report.';
  end if;
  if jsonb_typeof(p_locations) is distinct from 'array' then
    raise exception 'Supply an array of inventory locations.';
  end if;
  if jsonb_array_length(p_locations) not between 1 and 150 then
    raise exception 'Supply between 1 and 150 inventory locations.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_locations) loc
    group by upper(btrim(loc->>'name')) having count(*)>1) then
    raise exception 'A location may appear only once in the import.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('ptg-location-quantity:' || v_dealer::text, 0));
  for v_location in select value from jsonb_array_elements(p_locations) loop
    v_name := upper(btrim(v_location->>'name'));
    if coalesce(length(v_name),0) not between 1 and 150
       or jsonb_typeof(v_location->'complete') is distinct from 'boolean'
       or jsonb_typeof(v_location->'items') is distinct from 'array' then
      raise exception 'Invalid location name, report coverage, or item list.';
    end if;
    v_complete := (v_location->>'complete')::boolean;
    select reported_at into v_latest from public.ptg_location_quantity_reports
      where dealer_id=v_dealer and location_name=v_name;
    if v_latest is not null and p_reported_at <= v_latest then
      raise exception 'An equally recent or newer report already exists for %.', v_name;
    end if;
    if exists (select 1 from jsonb_array_elements(v_location->'items') item
      where coalesce(item->>'barcode','') !~ '^[A-Z0-9-]{1,64}$'
        or jsonb_typeof(item->'quantity') is distinct from 'number'
        or coalesce(item->>'quantity','') !~ '^[0-9]{1,10}$') then
      raise exception 'Invalid barcode or quantity for %.', v_name;
    end if;
    insert into public.ptg_location_quantity_reports values(v_dealer,v_name,p_reported_at,v_complete,auth.uid())
    on conflict(dealer_id,location_name) do update
      set reported_at=excluded.reported_at, complete=excluded.complete, imported_by=excluded.imported_by;
    if v_complete then
      delete from public.ptg_location_quantities where dealer_id=v_dealer and location_name=v_name;
    end if;
    insert into public.ptg_location_quantities
    select v_dealer,v_name,item->>'barcode',(item->>'quantity')::integer,p_reported_at
    from jsonb_array_elements(v_location->'items') item
    on conflict(dealer_id,location_name,barcode) do update
      set quantity=excluded.quantity, reported_at=excluded.reported_at;
  end loop;
  return jsonb_array_length(p_locations);
end $$;
revoke all on function public.import_ptg_location_quantities(timestamptz,jsonb) from public, anon;
grant execute on function public.import_ptg_location_quantities(timestamptz,jsonb) to authenticated;
commit;
