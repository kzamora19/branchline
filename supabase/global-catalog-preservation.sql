-- Install after global-catalog-writers.sql. Retain the existing insert initializer
-- and any staging preservation checks. Metadata edits must not change transactions.
do $bridge$
declare
  definition text:=pg_get_functiondef('public.inventory_products_sync_statement()'::regprocedure);
  i integer:=strpos(definition,'if tg_op=''UPDATE'' then');
  j integer:=strpos(definition,'with latest as materialized');
begin
  if i=0 or j<=i or strpos(definition,'insert into public.inventory_stock')<j then
    raise exception 'Unrecognized inventory initializer';
  end if;
  definition:=left(definition,i-1)||'if tg_op=''UPDATE'' then return null; end if;'||chr(10)||substr(definition,j);
  if definition ilike '%sale_lines%' then raise exception 'Unexpected invoice sync'; end if;
  execute definition;
end
$bridge$;

-- Reviewed evidence fills missing fields only. A shared row has no legacy UUID.
CREATE OR REPLACE FUNCTION public.branchline_classification_review(p_items jsonb, p_apply boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a public.profiles%rowtype; rows jsonb; n integer:=0; v_brand integer:=0; v_category integer:=0; v_sub integer:=0;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if auth.uid() is null or not found or a.role<>'admin' or not coalesce(public.is_dealer_admin(a.dealer_id),false) then raise exception using errcode='42501',message='Active dealer administrator required';end if;
 if jsonb_typeof(p_items) is distinct from 'array' or p_apply is null then raise exception using errcode='22023',message='Reviewed product evidence required';end if;
 if jsonb_array_length(p_items) not between 1 and 200 then raise exception using errcode='22023',message='Review 1–200 products per step';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text,brand text,category text,sub_category text,evidence text)
 where coalesce(public.normalize_barcode(x.barcode),'') !~ '^[A-Za-z0-9-]{1,64}$'
 or coalesce(upper(btrim(x.brand)),'')='UNCLASSIFIED' or coalesce(upper(btrim(x.category)),'') in ('','UNCLASSIFIED')
 or length(x.brand)>120 or length(x.category)>160 or length(coalesce(x.sub_category,''))>160
 or coalesce(length(btrim(x.evidence)),0) not between 1 and 240)
 or exists(select 1 from jsonb_to_recordset(p_items) x(barcode text) group by public.normalize_barcode(x.barcode) having count(*)>1)
 then raise exception using errcode='22023',message='Invalid or duplicate classification evidence';end if;
 -- Serialize against concurrent catalog repairs/updates; recheck current fields
 -- at write time. The actual brand normalization rule is the existing helper.
 if p_apply then
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||a.dealer_id::text,0));
  perform 1 from public.global_products g join jsonb_to_recordset(p_items) x(barcode text) on g.barcode=public.normalize_barcode(x.barcode)
   where g.dealer_id=a.dealer_id order by g.barcode for update of g;
  perform 1 from public.products p join jsonb_to_recordset(p_items) x(barcode text) on p.barcode=public.normalize_barcode(x.barcode)
   where p.dealer_id=a.dealer_id and p.active order by p.id for update of p;
 end if;
 with evidence as (
  select public.normalize_barcode(x.barcode) barcode,nullif(upper(btrim(coalesce(x.brand,''))),'') brand,upper(btrim(x.category)) category,
  nullif(upper(btrim(coalesce(x.sub_category,''))),'') sub_category
  from jsonb_to_recordset(p_items) x(barcode text,brand text,category text,sub_category text)
 ), matched as (
  select p.id,p.barcode,p.brand,p.category,p.sub_category,
   case when x.brand is not null then public.confirmed_product_brand(x.brand,p.model_description) end candidate_brand,x.category candidate_category,
   case when x.sub_category='UNCLASSIFIED' then null else x.sub_category end candidate_sub,
   coalesce(upper(btrim(p.brand)),'') in ('','UNCLASSIFIED') missing_brand,
   coalesce(upper(btrim(p.category)),'') in ('','UNCLASSIFIED') missing_category,
   coalesce(upper(btrim(p.sub_category)),'') in ('','UNCLASSIFIED') missing_sub
  from (
    select id,barcode,brand,model_description,category,sub_category,dealer_id,active from public.products
    union all
    select null::uuid,barcode,brand,model_description,category,sub_category,dealer_id,true
    from public.global_products where legacy_deleted_at is null
  ) p join evidence x on p.barcode=x.barcode
  where p.dealer_id=a.dealer_id and p.active
 ), eligible as (
  select *, ((candidate_brand is null or upper(btrim(candidate_brand)) not in ('','UNCLASSIFIED','LA','AMERICAN','FISHER','G'))
   and (candidate_brand is null or missing_brand or upper(btrim(brand))=upper(btrim(candidate_brand)))
   and (missing_category or upper(btrim(category))=candidate_category)) compatible
  from matched
 ), changes as (
  select id,barcode,case when compatible and missing_brand then candidate_brand end new_brand,
   case when compatible and missing_category then candidate_category end new_category,
   case when compatible and missing_sub and candidate_sub is not null then candidate_sub end new_sub
  from eligible
 )
 select coalesce(jsonb_agg(to_jsonb(changes) order by id) filter(where new_brand is not null or new_category is not null or new_sub is not null),'[]'::jsonb)
 into rows from changes;
 select count(*),count(*) filter(where x.new_brand is not null),count(*) filter(where x.new_category is not null),count(*) filter(where x.new_sub is not null)
 into n,v_brand,v_category,v_sub from jsonb_to_recordset(rows) x(new_brand text,new_category text,new_sub text);
 if p_apply then
  update public.global_products g set brand=x.new_brand,updated_at=now()
   from jsonb_to_recordset(rows) x(id uuid,barcode text,new_brand text)
   where x.id is null and x.new_brand is not null and g.dealer_id=a.dealer_id and g.barcode=x.barcode;
  update public.global_products g set category=coalesce(x.new_category,g.category),sub_category=coalesce(x.new_sub,g.sub_category),updated_at=now()
   from jsonb_to_recordset(rows) x(id uuid,barcode text,new_category text,new_sub text)
   where x.id is null and (x.new_category is not null or x.new_sub is not null) and g.dealer_id=a.dealer_id and g.barcode=x.barcode;
  -- Separate brand update avoids invoking the confirmed-brand trigger for
  -- products whose already-curated brand must not be normalized again.
  update public.products p set brand=x.new_brand,updated_at=now()
   from jsonb_to_recordset(rows) x(id uuid,new_brand text) where p.id=x.id and x.new_brand is not null;
  update public.products p set category=coalesce(x.new_category,p.category),sub_category=coalesce(x.new_sub,p.sub_category),updated_at=now()
   from jsonb_to_recordset(rows) x(id uuid,new_category text,new_sub text) where p.id=x.id and (x.new_category is not null or x.new_sub is not null);
 end if;
 return jsonb_build_object('products',jsonb_array_length(p_items),'rows',n,'brand_fields',v_brand,'category_fields',v_category,'subcategory_fields',v_sub);
end $function$;
revoke all on function public.branchline_classification_review(jsonb,boolean) from public,anon;
grant execute on function public.branchline_classification_review(jsonb,boolean) to authenticated;

-- Production lacks the staging convenience wrapper.
create or replace function public.branchline_fill_missing_classifications(p_items jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select public.branchline_classification_review(p_items,true)
$$;
revoke all on function public.branchline_fill_missing_classifications(jsonb) from public,anon;
grant execute on function public.branchline_fill_missing_classifications(jsonb) to authenticated;
