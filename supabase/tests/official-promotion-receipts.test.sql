\set ON_ERROR_STOP on
begin;
do $$ begin if current_database() <> 'central_test' then raise exception 'Disposable fixture required';end if;end $$;
update public.inventory_stock set quantity=10 where barcode='00000529' and branch_id='00000000-0000-0000-0000-000000000011';
insert into public.reviewed_promotions(id,dealer_id,branch_id,barcode,description,valid_from,valid_to,price_conflict,source_name,source_page,source_excerpt,components,reviewed_by,memo_srp,tag_price)
values('00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000529','Synthetic receipt promotion',current_date-1,current_date+1,false,'QA.pdf',1,'QA fixture','[{"id":"paid","barcode":"00000529","quantity":1,"free":false}]','00000000-0000-0000-0000-000000000021',59.95,49.95);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $qa$
declare q jsonb; p jsonb; promo uuid:='00000000-0000-0000-0000-000000000081'; a uuid; b uuid; c uuid; expected timestamptz;
begin
 q:=jsonb_build_object('p_customer_name','Synthetic Promotion QA','p_sold_on',(now() at time zone 'Asia/Manila')::date,'p_regular_lines','[]'::jsonb,'p_payment_mode','CASH','p_city','Synthetic City','p_barangay','Synthetic Barangay','p_serials','[]'::jsonb,'p_fulfillment_method','pickup');
 p:=q||jsonb_build_object('_operation','save_promotion_sale','p_invoice_number','QA-PROMO-ONE','p_promotion',promo,'p_bundle_total',49.95,'p_acknowledge_warnings',false);
 a:=public.branchline_save_sale_once('00000000-0000-0000-0000-000000000082',p);
 if a is distinct from public.branchline_save_sale_once('00000000-0000-0000-0000-000000000082',p) then raise exception 'Single bundle receipt changed';end if;
 p:=q||jsonb_build_object('_operation','save_promotion_sales','p_invoice_number','QA-PROMO-MULTI','p_bundles',jsonb_build_array(jsonb_build_object('promotion',promo,'bundle_total',49.95,'acknowledge_warnings',false)));
 b:=public.branchline_save_sale_once('00000000-0000-0000-0000-000000000083',p);
 if b is distinct from public.branchline_save_sale_once('00000000-0000-0000-0000-000000000083',p) then raise exception 'Multi-bundle API receipt changed';end if;
 p:=q||jsonb_build_object('p_invoice_number','QA-PROMO-EDIT','p_lines','[{"barcode":"00000529","quantity":1,"srp":59.95,"selling_price":49.95}]'::jsonb);
 c:=public.branchline_save_sale_once('00000000-0000-0000-0000-000000000084',p);
 select updated_at into expected from public.sales where id=c;
 p:=q||jsonb_build_object('_operation','edit_sale_with_promotions','p_sale_id',c,'p_invoice_number','QA-PROMO-EDIT','p_bundles',jsonb_build_array(jsonb_build_object('promotion',promo,'bundle_total',49.95,'acknowledge_warnings',false)));
 if c is distinct from public.branchline_save_sale_once('00000000-0000-0000-0000-000000000085',p,expected) or
    c is distinct from public.branchline_save_sale_once('00000000-0000-0000-0000-000000000085',p,expected) then raise exception 'Promotion edit replay changed receipt';end if;
end $qa$;
reset role;
-- The manager correction operates on the original bundle revision under existing authorization.
select set_config('qa.sale_id',(select id::text from public.sales where invoice_number='QA-PROMO-ONE'),false);
select set_config('qa.group_id',(select g.id::text from public.sale_promotion_groups g join public.sales s on s.id=g.sale_id where s.invoice_number='QA-PROMO-ONE'),false);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set local role authenticated;
do $qa$
declare a uuid:=current_setting('qa.sale_id')::uuid; expected timestamptz; p jsonb;
begin
 select updated_at into expected from public.sales where id=a;
 p:=jsonb_build_object('_operation','update_bundle_sale','p_sale_id',a,'p_customer_name','Synthetic Promotion QA','p_invoice_number','QA-PROMO-ONE','p_sold_on',(now() at time zone 'Asia/Manila')::date,'p_regular_lines','[]'::jsonb,'p_payment_mode','CASH','p_city','Synthetic City','p_barangay','Synthetic Barangay','p_serials','[]'::jsonb,'p_fulfillment_method','pickup','p_bundles',jsonb_build_array(jsonb_build_object('promotion','00000000-0000-0000-0000-000000000081','group_id',current_setting('qa.group_id'),'bundle_total',48.95,'acknowledge_warnings',false)));
 if a is distinct from public.branchline_save_sale_once('00000000-0000-0000-0000-000000000086',p,expected) or
    a is distinct from public.branchline_save_sale_once('00000000-0000-0000-0000-000000000086',p,expected) then raise exception 'Bundle correction replay changed receipt';end if;
end $qa$;
reset role;
do $$begin
 if (select count(*) from public.sales where invoice_number like 'QA-PROMO-%')<>3 then raise exception 'Promotion replay duplicated sales';end if;
 if (select quantity from public.inventory_stock where barcode='00000529' and branch_id='00000000-0000-0000-0000-000000000011')<>7 then raise exception 'Promotion replay changed stock twice';end if;
 if (select count(*) from branchline_private.sale_write_receipts)<>5 then raise exception 'Missing or duplicated mutation receipt';end if;
end $$;
rollback;
select 'PASS: all four existing noncentral promotion sale APIs use the same durable receipt guard' as evidence;
