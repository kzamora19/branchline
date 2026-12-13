-- Read-only proposal; use cross-app source conflict checks before any write.
with grouped as (
 select barcode,min(regexp_replace(upper(trim(model_description)),'\s+',' ','g')) descr,
 min(regexp_replace(upper(trim(brand)),'\s+',' ','g')) brand,min(upper(trim(category))) category,min(upper(trim(sub_category))) subcategory,
 count(distinct regexp_replace(upper(trim(model_description)),'\s+',' ','g')) descriptions,
 count(distinct upper(trim(brand))) brands,count(distinct upper(trim(category))) categories,count(distinct upper(trim(sub_category))) subs,
 bool_and(coalesce(upper(trim(brand)),'') not in ('','UNCLASSIFIED','UNKNOWN','N/A') and coalesce(upper(trim(category)),'') not in ('','UNCLASSIFIED','UNKNOWN','N/A')) complete,
 bool_and(coalesce(upper(trim(brand)),'') in ('','UNCLASSIFIED') and coalesce(upper(trim(category)),'') in ('','UNCLASSIFIED') and coalesce(upper(trim(sub_category)),'') in ('','UNCLASSIFIED')) blank
 from public.products where active and dealer_id='47c17cee-6475-46d5-82b8-088b190a465e' group by barcode
), source as (
 select *,regexp_split_to_array(descr,' ') words,cardinality(regexp_split_to_array(brand,' ')) n
 from grouped where complete and descriptions=1 and brands=1 and categories=1 and descr like brand||' %'
 and brand not in ('LA','AMERICAN','FISHER','G','FREE','OTHERS','UNCLASSIFIED')
 and category not in ('FREE','*FREE','BUNDLE','BUY1 GET1','OTHERS','UNASSIGNED','*UNASSIGNED','SERVICES','SERVICE & MAINT.')
), examples as (
 select s.barcode,s.brand,s.category,s.subcategory,s.subs,array_to_string(s.words[1:s.n+k], ' ') prefix,s.n+k depth
 from source s cross join generate_series(1,3) k
 where cardinality(s.words)>s.n+k and array_to_string(s.words[s.n+1:s.n+k],' ') !~ '[0-9]'
), rules as (
 select prefix,depth,min(brand) brand,min(category) category,
 case when count(distinct subcategory)=1 and count(*) filter(where subcategory is not null and subs=1)=count(*) and min(subcategory) not in ('','UNCLASSIFIED') then min(subcategory) end subcategory,
 count(distinct barcode) support,(array_agg(distinct barcode order by barcode))[1:5] example_barcodes
 from examples group by prefix,depth having count(distinct barcode)>=5 and count(distinct brand)=1 and count(distinct category)=1
), target as (select *,regexp_split_to_array(descr,' ') words from grouped where blank and descriptions=1 and descr !~ '^(FREE|PROMO|BUNDLE|INSTALLATION|SERVICE|LABOR|GIFT) '),
 matched as (
 select t.barcode,t.descr,r.*,row_number() over(partition by t.barcode order by r.depth desc) rank
 from target t cross join generate_series(2,7) k join rules r on r.prefix=array_to_string(t.words[1:k],' ') and r.depth=k
 where cardinality(t.words)>k
 and t.descr !~ '\m(ACCESSORY|ACCESSORIES|SPARE|PARTS|GASKET|HINGE|HANDLE|REPLACEMENT|CARRYING|CHARGER|ADAPTER|BRACKET|STAND|COVER|CASE|CARTRIDGE|CABLE|REMOTE|BATTERY)\M'
), safe as (
 select m.* from matched m where rank=1
 and not exists(select 1 from public.sale_lines l where l.dealer_id='47c17cee-6475-46d5-82b8-088b190a465e' and l.barcode=m.barcode and
 ((coalesce(upper(trim(l.brand)),'') not in ('','UNCLASSIFIED') and upper(trim(l.brand))<>m.brand)
 or (coalesce(upper(trim(l.category)),'') not in ('','UNCLASSIFIED') and upper(trim(l.category))<>m.category)
 or (coalesce(upper(trim(l.sub_category)),'') not in ('','UNCLASSIFIED') and upper(trim(l.sub_category)) is distinct from m.subcategory)
 or regexp_replace(upper(trim(l.model_description)),'\s+',' ','g') is distinct from m.descr))
 and not exists(select 1 from public.products p where p.dealer_id='47c17cee-6475-46d5-82b8-088b190a465e' and p.barcode=m.barcode and
 (upper(public.confirmed_product_brand(m.brand,p.model_description))<>m.brand or
 (exists(select 1 from public.inventory_snapshots i where i.branch_id=p.branch_id)
 and not exists(select 1 from public.inventory_stock s where s.branch_id=p.branch_id and s.barcode=p.barcode))))
) select barcode,descr,brand,category,subcategory,prefix,support,example_barcodes from safe order by barcode;