-- Staging-only, rollback-only SQL shape rehearsal. Temporary tables replace
-- public source table qualifiers; checks database digest and exact ID behavior,
-- not production or staging Auth/RLS authorization.
do $artwork_test$
declare
  chosen uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); rev uuid:=gen_random_uuid();
  owner uuid:=gen_random_uuid(); otherowner uuid:=gen_random_uuid();
  image bytea:=decode('89504e470d0a1a0a','hex'); artwork text:='data:image/png;base64,iVBORw0KGgo=';
  rec record; missing integer;
  shared_q text:=$q$with source as (select id::text,revision::text,updated_at::text,null::text as owner_id,artwork from pg_temp.megaframe_templates where id=$1::uuid), decoded as (select *,substring(artwork from position(',' in artwork)+1) as encoded,split_part(split_part(artwork,';',1),':',2) as mime_type from source), decoded_bytes as (select *,case when artwork~'^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$' and octet_length(artwork)<=12582912 and length(encoded)%4=0 then decode(encoded,'base64') else null end as bytes from decoded) select id,revision,updated_at,owner_id,mime_type,octet_length(bytes)::text as size_bytes, encode(sha256(bytes),'hex') as sha256,encode(sha256(convert_to(artwork,'UTF8')),'hex') as source_text_sha256, (bytes is not null and replace(encode(bytes,'base64'),chr(10),'')=encoded) as canonical from decoded_bytes$q$;
  private_q text:=$q$with source as (select id::text,revision::text,updated_at::text,owner_id::text as owner_id,artwork from pg_temp.megaframe_private_templates where id=$1::uuid), decoded as (select *,substring(artwork from position(',' in artwork)+1) as encoded,split_part(split_part(artwork,';',1),':',2) as mime_type from source), decoded_bytes as (select *,case when artwork~'^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$' and octet_length(artwork)<=12582912 and length(encoded)%4=0 then decode(encoded,'base64') else null end as bytes from decoded) select id,revision,updated_at,owner_id,mime_type,octet_length(bytes)::text as size_bytes, encode(sha256(bytes),'hex') as sha256,encode(sha256(convert_to(artwork,'UTF8')),'hex') as source_text_sha256, (bytes is not null and replace(encode(bytes,'base64'),chr(10),'')=encoded) as canonical from decoded_bytes$q$;
begin
  begin
    create temporary table megaframe_templates(id uuid primary key,revision uuid not null,updated_at timestamptz not null,artwork text not null) on commit drop;
    create temporary table megaframe_private_templates(id uuid primary key,revision uuid not null,updated_at timestamptz not null,owner_id uuid not null,artwork text not null) on commit drop;
    insert into pg_temp.megaframe_templates values(chosen,rev,now(),artwork),(other,gen_random_uuid(),now(),'data:image/png;base64,AAAA');
    insert into pg_temp.megaframe_private_templates values(chosen,rev,now(),owner,artwork),(other,gen_random_uuid(),now(),otherowner,'data:image/png;base64,AAAA');
    execute shared_q into rec using chosen;
    if rec.id<>chosen::text or rec.revision<>rev::text or rec.owner_id is not null or rec.canonical is distinct from true or rec.mime_type<>'image/png' or rec.size_bytes<>'8' or rec.sha256<>encode(sha256(image),'hex') or rec.source_text_sha256<>encode(sha256(convert_to(artwork,'UTF8')),'hex') then raise exception 'FRAME_SHARED_METADATA_MISMATCH'; end if;
    execute private_q into rec using chosen;
    if rec.id<>chosen::text or rec.owner_id<>owner::text or rec.sha256<>encode(sha256(image),'hex') or rec.canonical is distinct from true then raise exception 'FRAME_PRIVATE_METADATA_MISMATCH'; end if;
    execute 'select count(*) from ('||shared_q||') q' into missing using gen_random_uuid();
    if missing<>0 then raise exception 'FRAME_EXACT_ID_FILTER_FAILED'; end if;
    update pg_temp.megaframe_templates set artwork='data:image/png;base64,iVBORw0KGgp=' where id=chosen;
    execute shared_q into rec using chosen;
    if rec.canonical is distinct from false then raise exception 'FRAME_NONCANONICAL_NOT_DETECTED'; end if;
    raise exception using errcode='Z0001',message='rollback synthetic artwork tables and rows';
  exception when sqlstate 'Z0001' then null;
  end;
  if to_regclass('pg_temp.megaframe_templates') is not null or to_regclass('pg_temp.megaframe_private_templates') is not null then raise exception 'FRAME_REHEARSAL_ROLLBACK_FAILED'; end if;
end $artwork_test$;
select 'MEGAFRAME_ARTWORK_METADATA_ROLLBACK_PASS' as result;