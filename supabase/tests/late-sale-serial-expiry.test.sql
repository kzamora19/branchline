\set ON_ERROR_STOP on
begin;

do $test$
declare
  branch uuid := '00000000-0000-0000-0000-000000000011';
  marker timestamptz;
begin
  if not exists(select 1 from public.inventory_serials where status='absent' and absent_since is not null) then
    raise exception 'Legacy absent serials were not given an initial grace period.';
  end if;

  insert into public.inventory_serials(branch_id,barcode,serial,status)
    values(branch,'00000528','EXPIRY-FRESH','absent');
  select absent_since into strict marker from public.inventory_serials
    where branch_id=branch and barcode='00000528' and serial='EXPIRY-FRESH';
  if marker is null or not public.inventory_sale_serial_eligible(branch,'00000528','EXPIRY-FRESH') then
    raise exception 'Newly absent serial should remain eligible during its grace period.';
  end if;
  update public.inventory_serials set status='absent'
    where branch_id=branch and barcode='00000528' and serial='EXPIRY-FRESH';
  if (select absent_since from public.inventory_serials
      where branch_id=branch and barcode='00000528' and serial='EXPIRY-FRESH') is distinct from marker then
    raise exception 'Repeated absence must not restart the grace period.';
  end if;

  execute 'alter table public.inventory_serials disable trigger inventory_serial_absent_since';
  update public.inventory_serials set absent_since=now()-interval '3 days'
    where branch_id=branch and barcode='00000528' and serial='EXPIRY-FRESH';
  execute 'alter table public.inventory_serials enable trigger inventory_serial_absent_since';
  if public.inventory_sale_serial_eligible(branch,'00000528','EXPIRY-FRESH') then
    raise exception 'An absent serial must expire at the 72-hour boundary.';
  end if;

  update public.inventory_serials set status='available'
    where branch_id=branch and barcode='00000528' and serial='EXPIRY-FRESH';
  if (select absent_since from public.inventory_serials
      where branch_id=branch and barcode='00000528' and serial='EXPIRY-FRESH') is not null then
    raise exception 'Current inventory serial should not retain an absence timestamp.';
  end if;
end;
$test$;

rollback;
