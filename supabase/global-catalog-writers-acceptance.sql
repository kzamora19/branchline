-- Synthetic staging only. Requires the shared writer migration.
begin;
do $fixture$
declare
  a public.profiles%rowtype;
begin
  select * into strict a from public.profiles where role='admin' and active;
  perform set_config('request.jwt.claim.sub',a.id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('qa.branch',(select id::text from public.branches where dealer_id=a.dealer_id limit 1),true);
  perform set_config('qa.ps',(select id::text from public.profiles where role='ps' and active),true);
  insert into public.products(dealer_id,branch_id,barcode,model_description,brand,srp)
    select a.dealer_id,id,'99904111','QA OLD','LG',350 from public.branches where dealer_id=a.dealer_id;
end
$fixture$;
set local role authenticated;
do $admin$
declare
  b uuid:=current_setting('qa.branch')::uuid;
  payload jsonb:='[{"barcode":"99904111","description":"QA REVISED"},{"barcode":"99904112","description":"QA NEW"}]';
  added jsonb;
  removed integer;
begin
  perform public.import_unified_products(payload);
  perform public.import_unified_products(payload);
  if exists(select 1 from public.products where barcode='99904111'
      and (srp is distinct from 350 or model_description<>'QA REVISED' or brand<>'LG')) then
    raise exception 'Existing metadata lost';
  end if;
  perform public.classify_inventory_product(b,'99904112','LG','AUDIO','SPEAKER');
  if not exists(select 1 from public.global_catalog_for_branch(b)
    where barcode='99904112' and category='AUDIO' and legacy_product_id is null) then
    raise exception 'Shared classification failed';
  end if;
  added:=public.branchline_add_inventory_catalog('[{"barcode":"99904112","description":"IGNORE"},{"barcode":"99904113","description":"QA STOCK"}]');
  if (added->>'rows_added')::integer<>1 then raise exception 'Inventory identity replay'; end if;
  perform public.import_products('[{"barcode":"99904114","description":"QA OPTIONAL"}]');
  perform public.add_product('LG','QA MANUAL','99904115','AUDIO','SPEAKER',200);
  perform public.update_product('99904115','LG','QA EDIT','99904116','AUDIO','SPEAKER',225);
  if not exists(select 1 from public.global_catalog_for_branch(b) where barcode='99904116'
    and model_description='QA EDIT' and srp=225) then raise exception 'Manual edit lost'; end if;
  if exists(select 1 from public.products where barcode between '99904112' and '99904116') then
    raise exception 'Unnecessary compatibility copies';
  end if;
  removed:=public.delete_products(array['99904116']);
  if removed<>1
    or exists(select 1 from public.global_catalog_for_branch(b) where barcode='99904116') then
    raise exception 'Deleted product still visible';
  end if;
  perform public.import_unified_products('[{"barcode":"99904116","description":"QA RESTORED"}]');
  if not exists(select 1 from public.global_catalog_for_branch(b) where barcode='99904116'
    and model_description='QA RESTORED' and srp=225) then raise exception 'Reimport failed'; end if;
end
$admin$;
reset role;
do $stock$
declare
  b uuid:=current_setting('qa.branch')::uuid;
  snap uuid;
begin
  insert into public.inventory_snapshots(branch_id,imported_by,reported_at,files,products,quantity)
    values(b,auth.uid(),now(),'QA',1,1) returning id into snap;
  insert into public.inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
    values(b,'99904116',1,false,snap);
end
$stock$;
set local role authenticated;
do $guard$
begin
  begin
    perform public.delete_products(array['99904116']);
    raise exception 'Stock deletion allowed';
  exception when raise_exception then
    if sqlerrm not like 'Reconcile available%' then raise; end if;
  end;
  begin
    perform public.update_product('99904116','LG','QA STOCK','99904117','AUDIO','SPEAKER',225);
    raise exception 'Stock rename allowed';
  exception when raise_exception then
    if sqlerrm<>'A stocked barcode cannot be renamed' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',current_setting('qa.ps'),true);
  begin
    perform public.import_unified_products('[{"barcode":"99904120","description":"QA DENY"}]');
    raise exception 'Unauthorized catalog write';
  exception when insufficient_privilege then null;
  end;
end
$guard$;
rollback;
select 'Canonical writes, reimport, stock guards and role checks passed' as result;
