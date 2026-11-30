\set ON_ERROR_STOP on
-- Tests exercise actual deployed sale, allocation, serial and delivery functions in a disposable schema.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set role authenticated;
select public.central_promotion_review_match(
 '00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000011',repeat('a',64),
 '[{"id":"paid","barcode":"00000528","quantity":1,"free":false},{"id":"free","barcode":"00000529","quantity":1,"free":true}]',
 'Synthetic reviewed source');
reset role;
-- Verify that neither a PS nor a manager assigned to another branch can
-- create a review, even by calling the RPC outside the interface.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set role authenticated;
do $$declare denied boolean:=false;begin
 begin perform public.central_promotion_review_match('00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000011',repeat('a',64),'[{"id":"paid","barcode":"00000528","quantity":1,"free":false}]','Unauthorized review');exception when others then denied:=true;end;
 if not denied then raise exception 'PS could create manager review';end if;
end;$$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set role authenticated;
do $$declare denied boolean:=false;begin
 begin perform public.central_promotion_review_match('00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000012',repeat('a',64),'[{"id":"paid","barcode":"00000528","quantity":1,"free":false}]','Foreign branch');exception when others then denied:=true;end;
 if not denied then raise exception 'Manager could review foreign branch';end if;
end;$$;
reset role;
do $$
begin
 if (select count(*) from public.central_promotion_branch_matches)<>1 then raise exception 'reviewed match missing';end if;
 if (select count(*) from public.reviewed_promotions)<>0 then raise exception 'branch-wide price copied';end if;
 if has_table_privilege('authenticated','public.central_promotion_sale_tickets','insert') or has_function_privilege('authenticated','public.central_promotion_install_ticket(uuid,jsonb)','execute') then raise exception 'client can mint ticket';end if;
end;$$;
create function public.test_authorization(p_ticket uuid) returns jsonb language sql as $$
 select jsonb_build_object('ticket_id',p_ticket,'actor_id','00000000-0000-0000-0000-000000000022','branch_code','STG',
 'sold_on',(now() at time zone 'Asia/Manila')::date,'expires_at',now()+interval '100 seconds','source_digest',repeat('a',64),
 'candidate',jsonb_build_object('offer_id','00000000-0000-0000-0000-000000000031','memo_id','00000000-0000-0000-0000-000000000032','barcode','00000528','description','Synthetic bundle','valid_from',(now() at time zone 'Asia/Manila')::date,'valid_to',(now() at time zone 'Asia/Manila')::date+1,'tag_price',199.95,'memo_srp',249.95,'source_file','TEST.pdf','source_page',1,'source_excerpt','Private source cash 179.95','cash_price',179.95,'price_conflict',false,'payment_mode','Credit Card','payment_profile','card_straight_tag_this_v1'))
$$;
set role service_role;
select public.central_promotion_install_ticket('00000000-0000-0000-0000-000000000011',public.test_authorization('00000000-0000-0000-0000-000000000041'));
select public.central_promotion_install_ticket('00000000-0000-0000-0000-000000000011',public.test_authorization('00000000-0000-0000-0000-000000000042'));
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000023',false);
set role authenticated;
do $$
declare rejected boolean:=false;
begin
 if (public.central_promotion_ticket_status('00000000-0000-0000-0000-000000000041')->>'found')::boolean then raise exception 'foreign ticket readable';end if;
 begin perform public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000041","bundle_total":199.95}]','TEST','BAD',(now() at time zone 'Asia/Manila')::date,'[]','Credit Card','TEST','TEST','[]','pickup',null);exception when others then rejected:=true;end;
 if not rejected then raise exception 'wrong actor used ticket';end if;
end;$$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set role authenticated;
do $$
declare s uuid; retry uuid; rejected boolean:=false; blocked boolean:=false; d date:=(now() at time zone 'Asia/Manila')::date;
begin
 s:=public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000041","bundle_total":199.95}]','Synthetic Customer','INVOICE-1',d,'[]','Credit Card','Synthetic City','Synthetic Barangay','[{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-A"}]','delivery',25.50);
 retry:=public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000041","bundle_total":199.95}]','Synthetic Customer','INVOICE-1',d,'[]','Credit Card','Synthetic City','Synthetic Barangay','[{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-A"}]','delivery',25.50);
 if s is null or s is distinct from retry then raise exception 'idempotent retry failed';end if;
 if (public.central_promotion_ticket_status('00000000-0000-0000-0000-000000000041')->>'sale_id')::uuid is distinct from s then raise exception 'receipt mismatch';end if;
 begin perform public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000041","bundle_total":199.95}]','TEST','CHANGED',d,'[]','Credit Card','TEST','TEST','[]','pickup',null);exception when others then rejected:=true;end;
 if not rejected then raise exception 'used ticket replayed for changed invoice';end if;
 begin perform public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000042","bundle_total":199.94}]','TEST','PRICE-CHANGE',d,'[]','Credit Card','TEST','TEST','[]','pickup',null);exception when others then blocked:=true;end;
 if not blocked then raise exception 'price mismatch accepted';end if;
 blocked:=false;
 begin perform public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000042","bundle_total":199.95}]','Synthetic Customer','CASH-MISMATCH',d,'[]','CASH','Synthetic City','Synthetic Barangay','[{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-B"}]','pickup',null);exception when others then if SQLERRM not like '%straight credit card%' then raise;end if;blocked:=true;end;
 if not blocked then raise exception 'Cash used a straight-card ticket';end if;
 blocked:=false;
 begin perform public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000042","bundle_total":199.95}]','Synthetic Customer','FORCE-ROLLBACK',d,'[]','Credit Card','Synthetic City','Synthetic Barangay','[]','pickup',null);exception when others then blocked:=true;end;
 if not blocked then raise exception 'test writer failure not propagated';end if;
end;$$;
reset role;
do $$
declare g uuid;
begin
 if (select count(*) from public.inventory_stock where quantity=1)<>2 or (select count(*) from public.inventory_sale_allocations)<>2 then raise exception 'Stock was not deducted exactly once for both products';end if;
 if (select status from public.inventory_serials where serial='SYNTHETIC-SERIAL-A') is distinct from 'sold' or (select status from public.inventory_serials where serial='SYNTHETIC-SERIAL-B') is distinct from 'available' then raise exception 'Serial allocation or rollback incorrect';end if;
 if (select count(*) from public.sale_serials)<>1 or (select amount from public.sale_delivery_guaranties) is distinct from 25.50::numeric or (select fulfillment_method from public.sales) is distinct from 'delivery' then raise exception 'Actual delivery or serial receipt incorrect';end if;
 if (select source_snapshot->>'payment_profile' from public.central_promotion_sale_refs) is distinct from 'card_straight_tag_this_v1' then raise exception 'Payment profile not retained in sale history';end if;
 if (select count(*) from public.sale_lines)<>2 or (select count(*) from public.sale_promotion_lines)<>2 then raise exception 'actual bundle allocator did not link both products';end if;
 if (select sum(selling_price*quantity) from public.sale_lines) is distinct from 199.95::numeric then raise exception 'bundle allocation did not preserve exact centavos';end if;
 if not exists(select 1 from public.sale_promotion_lines p join public.sale_lines l on l.id=p.line_id where p.free and l.barcode='00000529' and l.selling_price=0) then raise exception 'freebie price was not zero';end if;
 if (select count(*) from public.sales)<>1 or (select count(*) from public.reviewed_promotions)<>1 or (select count(*) from public.central_promotion_sale_refs)<>1 then raise exception 'duplicate or partially committed sale';end if;
 if exists(select 1 from public.reviewed_promotions where revoked_at is null) then raise exception 'active local price copy';end if;
 if exists(select 1 from public.central_promotion_sale_refs where source_snapshot ? 'cash_price' or source_snapshot->>'source_excerpt' like '%179.95%') then raise exception 'confidential cash field leaked';end if;
 if exists(select 1 from public.central_promotion_sale_tickets where id='00000000-0000-0000-0000-000000000042' and consumed_sale_id is not null) then raise exception 'failed sale consumed ticket';end if;
 select group_id into strict g from public.central_promotion_sale_refs;
 delete from public.sale_promotion_lines where group_id=g;
 delete from public.sale_promotion_groups where id=g;
 if not exists(select 1 from public.central_promotion_sale_refs where group_id=g) then raise exception 'history lost on invoice correction';end if;
end;$$;
select 'central ticket transaction tests passed' as result;

-- Recovery runs under the same branch and ticket lock as recording.
update public.central_promotion_sale_tickets set expires_at=now()-interval '1 second' where id='00000000-0000-0000-0000-000000000042';
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set role authenticated;
do $recovery$
declare r jsonb;
begin
 r:=public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000041');
 if r->>'sale_id' is null or (r->>'safe_to_discard')::boolean is distinct from false then raise exception 'Consumed ticket receipt lost';end if;
 r:=public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000042');
 if (r->>'safe_to_discard')::boolean is distinct from true or r->>'sale_id' is not null then raise exception 'Expired unused ticket recovery failed';end if;
 r:=public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000099');
 if (r->>'safe_to_discard')::boolean is distinct from false then raise exception 'Missing ticket incorrectly declared safe';end if;
end;$recovery$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000023',false);
set role authenticated;
do $recovery$
begin
 if (public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000041')->>'found')::boolean is distinct from false then raise exception 'Foreign receipt exposed';end if;
end;$recovery$;
reset role;

-- Emergency switch must stop actual recording, not just hide the UI.
update branchline_private.central_promotion_ticket_switch set enabled=false;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set role authenticated;
do $gate$
declare blocked boolean:=false;
begin
 begin perform public.save_central_promotion_sales('[{"ticket_id":"00000000-0000-0000-0000-000000000042","bundle_total":199.95}]','Synthetic Customer','GATE-OFF',(now() at time zone 'Asia/Manila')::date,'[]','Credit Card','Synthetic City','Synthetic Barangay','[]','pickup',null);
 exception when others then if SQLERRM not like '%pilot is enabled only for Santiago%' then raise;end if;blocked:=true;end;
 if not blocked then raise exception 'Disabled release gate accepted a write';end if;
end;$gate$;
reset role;
