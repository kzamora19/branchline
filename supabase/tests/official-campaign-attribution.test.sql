-- Disposable PostgreSQL only.
\set ON_ERROR_STOP on
create function pg_temp.as_user(u text) returns void language sql as $$select set_config('request.jwt.claim.sub',u,false)$$;
create function pg_temp.expect_error(sql text, code text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if sqlstate <> code then raise exception 'expected % got % (%) for %', code, sqlstate, sqlerrm, sql; end if; return; end;
  raise exception 'expected % but succeeded: %', code, sql;
end $$;
create function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', label; end if; end $$;
grant execute on all functions in schema pg_temp to authenticated;

set role authenticated;
-- Product Specialists and non-campaign calendar entries are rejected.
select pg_temp.as_user('a0000000-0000-0000-0000-000000000004');
select pg_temp.expect_error($$select public.branchline_campaign_attribution('e0000000-0000-0000-0000-000000000001')$$,'42501');
select pg_temp.as_user('a0000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select public.branchline_campaign_attribution('e0000000-0000-0000-0000-000000000003')$$,'42501');
select pg_temp.expect_error($$select public.branchline_campaign_attribution('e0000000-0000-0000-0000-000000000004')$$,'42501');
-- Direct table access stays closed; only the reviewed RPCs write links.
select pg_temp.expect_error($$select * from public.campaign_product_links$$,'42501');
-- A branch manager cannot link a campaign that also covers another branch.
select pg_temp.as_user('a0000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select public.branchline_campaign_link_products('e0000000-0000-0000-0000-000000000001',array['123'])$$,'42501');

select pg_temp.as_user('a0000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select public.branchline_campaign_link_products('e0000000-0000-0000-0000-000000000001',array[]::text[])$$,'22023');
select pg_temp.check((public.branchline_campaign_link_products('e0000000-0000-0000-0000-000000000001',array['00123','456','456'])->>'added')::int=2,'two products linked');
select pg_temp.check(public.branchline_campaign_link_products('e0000000-0000-0000-0000-000000000001',array['123'])=jsonb_build_object('added',0,'linkedProducts',2),'normalized relink is idempotent');
select pg_temp.expect_error($$select public.branchline_campaign_link_asset('e0000000-0000-0000-0000-000000000001','megaframe','P1',repeat('a',64),array['b0000000-0000-0000-0000-00000000000c']::uuid[],array['123'])$$,'22023');
select pg_temp.expect_error($$select public.branchline_campaign_link_asset('e0000000-0000-0000-0000-000000000001','canva','P1',repeat('a',64),array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['123'])$$,'22023');
select pg_temp.expect_error($$select public.branchline_campaign_link_asset('e0000000-0000-0000-0000-000000000001','megaframe','P1','not-a-digest',array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['123'])$$,'22023');
select pg_temp.check((public.branchline_campaign_link_asset('e0000000-0000-0000-0000-000000000001','megaframe','P1',repeat('a',64),array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['123','999'])->>'created')::boolean,'asset linked');
select pg_temp.check(not (public.branchline_campaign_link_asset('e0000000-0000-0000-0000-000000000001','megaframe','P1',repeat('a',64),array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['123','999'])->>'created')::boolean,'asset relink is idempotent');

-- Admin sees attribution only from recorded promotion groups inside promotion validity.
create temp table r_admin as select public.branchline_campaign_attribution('e0000000-0000-0000-0000-000000000001') j;
select pg_temp.check((select j->'attributed' from r_admin)=jsonb_build_array(jsonb_build_object('branchId','b0000000-0000-0000-0000-00000000000a','barcode','00123','invoices',2,'amount',1500)),'admin attribution');
select pg_temp.check((select j->'gaps' from r_admin)=jsonb_build_array(
  jsonb_build_object('code','ASSET_PRODUCT_NOT_IN_CAMPAIGN','barcode','999','asset','megaframe:P1','invoices',0),
  jsonb_build_object('code','PRODUCT_WITHOUT_ASSET','barcode','456','asset',null,'invoices',0),
  jsonb_build_object('code','PRODUCT_WITHOUT_PROMOTION_SALES','barcode','456','asset',null,'invoices',0),
  jsonb_build_object('code','PROMOTION_OUTSIDE_VALIDITY','barcode',null,'asset',null,'invoices',1),
  jsonb_build_object('code','PROMOTION_REVOKED','barcode',null,'asset',null,'invoices',1),
  jsonb_build_object('code','RETURNED_EXCLUDED','barcode',null,'asset',null,'invoices',1),
  jsonb_build_object('code','SALES_WITHOUT_PROMOTION_RECORD','barcode',null,'asset',null,'invoices',1)),'admin gaps');
select pg_temp.check((select jsonb_array_length(j->'assets') from r_admin)=1 and (select j->'products' from r_admin)='["00123","456"]','admin links');

-- Branch B manager sees only branch B evidence and none of branch A's asset or sales.
select pg_temp.as_user('a0000000-0000-0000-0000-000000000003');
create temp table r_b as select public.branchline_campaign_attribution('e0000000-0000-0000-0000-000000000001') j;
select pg_temp.check((select j->'attributed' from r_b)='[]' and (select j->'assets' from r_b)='[]','branch B isolation');
select pg_temp.check((select j->'campaign'->'branches' from r_b)='["b0000000-0000-0000-0000-00000000000b"]','branch B scope');
select pg_temp.check((select jsonb_agg(g->>'code' order by g->>'code', g->>'barcode') from r_b, jsonb_array_elements(j->'gaps') g)
  ='["NO_ASSETS","PRODUCT_WITHOUT_PROMOTION_SALES","PRODUCT_WITHOUT_PROMOTION_SALES","PROMOTION_REVOKED","SALES_WITHOUT_PROMOTION_RECORD"]','branch B gaps');

-- An ongoing all-branch campaign with no links is flagged rather than attributed.
select pg_temp.as_user('a0000000-0000-0000-0000-000000000001');
select pg_temp.check((select jsonb_agg(g->>'code' order by g->>'code') from jsonb_array_elements(public.branchline_campaign_attribution('e0000000-0000-0000-0000-000000000002')->'gaps') g)
  ='["NO_ASSETS","NO_PRODUCTS","PERIOD_NOT_ELAPSED"]','ongoing campaign gaps');
reset role;
select 'CAMPAIGN_ATTRIBUTION_TEST_PASS';
