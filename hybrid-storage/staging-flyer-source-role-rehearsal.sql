-- Rollback-only isolated staging test: use synthetic association rows.
-- Existing retained synthetic Storage objects are read-only metadata witnesses.
do $source_test$
declare actor uuid:=gen_random_uuid(); b1 uuid; b2 uuid; p1 uuid; p2 uuid; p_deleted uuid; a1 uuid; a2 uuid;
  original_id text; original_size bigint; other_id text; other_size bigint; blocked boolean;
  admin_name text:=current_user;
begin
  if exists(select 1 from pg_roles where rolname='branchline_flyer_source_staging') then raise exception 'SOURCE_ROLE_ALREADY_EXISTS'; end if;
  if (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relrowsecurity and
    ((n.nspname='public' and c.relname in ('flyer_product_photos','flyer_product_photo_blobs','flyer_shared_assets')) or
     (n.nspname='storage' and c.relname='objects')))<>4 then raise exception 'SOURCE_RLS_PRECHECK_FAILED'; end if;
  select name,(metadata->>'size')::bigint into original_id,original_size from storage.objects
    where bucket_id='flyer-shared-assets' and name~'^hybrid-source-qa/[a-f0-9-]{36}/source\.png$'
      and metadata->>'mimetype'='image/png' and archived_at is null and coalesce(is_delete_marker,false)=false
      and (metadata->>'size')::bigint between 1 and 4096 order by name limit 1;
  select name,(metadata->>'size')::bigint into other_id,other_size from storage.objects
    where bucket_id='flyer-shared-assets' and name~'^hybrid-source-qa/[a-f0-9-]{36}/source\.png$'
      and name<>original_id and metadata->>'mimetype'='image/png' and archived_at is null and coalesce(is_delete_marker,false)=false
      and (metadata->>'size')::bigint between 1 and 4096 order by name limit 1;
  if original_id is null or other_id is null or exists(select 1 from public.flyer_shared_assets where storage_path in(original_id,other_id)) then raise exception 'SYNTHETIC_METADATA_WITNESS_UNAVAILABLE'; end if;
  begin
create role branchline_flyer_source_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema public,storage to branchline_flyer_source_staging;
grant select(id,blob_id,deleted_at) on public.flyer_product_photos to branchline_flyer_source_staging;
grant select(id,sha256,storage_path,thumbnail_path,mime_type,byte_size,thumbnail_bytes)
 on public.flyer_product_photo_blobs to branchline_flyer_source_staging;
grant select(id,storage_path,mime_type,byte_size,updated_at) on public.flyer_shared_assets to branchline_flyer_source_staging;
grant select(id,version,updated_at,metadata,bucket_id,name,archived_at,is_delete_marker)
 on storage.objects to branchline_flyer_source_staging;

create policy flyer_source_exact_association on public.flyer_product_photos for select to branchline_flyer_source_staging
 using (deleted_at is null and current_setting('branchline_flyer_source.kind',true) in ('photo-original','photo-thumbnail')
   and id::text=current_setting('branchline_flyer_source.resource_id',true));
create policy flyer_source_exact_association_guard on public.flyer_product_photos as restrictive for select to branchline_flyer_source_staging
using (deleted_at is null and current_setting('branchline_flyer_source.kind',true) in ('photo-original','photo-thumbnail')
   and id::text=current_setting('branchline_flyer_source.resource_id',true));
create policy flyer_source_exact_association_qa_broad on public.flyer_product_photos for select to branchline_flyer_source_staging using (true);
create policy flyer_source_exact_blob on public.flyer_product_photo_blobs for select to branchline_flyer_source_staging
 using (exists(select 1 from public.flyer_product_photos p where p.blob_id=flyer_product_photo_blobs.id));
create policy flyer_source_exact_blob_guard on public.flyer_product_photo_blobs as restrictive for select to branchline_flyer_source_staging
using (exists(select 1 from public.flyer_product_photos p where p.blob_id=flyer_product_photo_blobs.id));
create policy flyer_source_exact_blob_qa_broad on public.flyer_product_photo_blobs for select to branchline_flyer_source_staging using (true);
create policy flyer_source_exact_asset on public.flyer_shared_assets for select to branchline_flyer_source_staging
 using (current_setting('branchline_flyer_source.kind',true)='shared-asset'
   and id::text=current_setting('branchline_flyer_source.resource_id',true));
create policy flyer_source_exact_asset_guard on public.flyer_shared_assets as restrictive for select to branchline_flyer_source_staging
using (current_setting('branchline_flyer_source.kind',true)='shared-asset'
   and id::text=current_setting('branchline_flyer_source.resource_id',true));
create policy flyer_source_exact_asset_qa_broad on public.flyer_shared_assets for select to branchline_flyer_source_staging using (true);
create policy flyer_source_exact_object on storage.objects for select to branchline_flyer_source_staging
 using (archived_at is null and coalesce(is_delete_marker,false)=false and (
   (bucket_id='flyer-product-photos' and exists(select 1 from public.flyer_product_photo_blobs b
      where (current_setting('branchline_flyer_source.kind',true)='photo-original' and b.storage_path=objects.name)
         or (current_setting('branchline_flyer_source.kind',true)='photo-thumbnail' and b.thumbnail_path=objects.name)))
   or (bucket_id='flyer-shared-assets' and exists(select 1 from public.flyer_shared_assets a where a.storage_path=objects.name))
 ));
create policy flyer_source_exact_object_guard on storage.objects as restrictive for select to branchline_flyer_source_staging
using (archived_at is null and coalesce(is_delete_marker,false)=false and (
   (bucket_id='flyer-product-photos' and exists(select 1 from public.flyer_product_photo_blobs b
      where (current_setting('branchline_flyer_source.kind',true)='photo-original' and b.storage_path=objects.name)
         or (current_setting('branchline_flyer_source.kind',true)='photo-thumbnail' and b.thumbnail_path=objects.name)))
   or (bucket_id='flyer-shared-assets' and exists(select 1 from public.flyer_shared_assets a where a.storage_path=objects.name))
 ));
create policy flyer_source_exact_object_qa_broad on storage.objects for select to branchline_flyer_source_staging using (true);

    execute format('grant branchline_flyer_source_staging to %I with set true',admin_name);
    if exists(select 1 from pg_roles where rolname='branchline_flyer_source_staging' and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)) then raise exception 'SOURCE_ROLE_PRIVILEGED'; end if;
    if exists(select 1 from (values('anon'),('authenticated'),('service_role')) r(n) where pg_has_role(r.n,'branchline_flyer_source_staging','MEMBER')) then raise exception 'SOURCE_API_ROLE_MEMBER'; end if;
    if has_table_privilege('branchline_flyer_source_staging','branchline_files.migration_copies','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') or has_table_privilege('branchline_flyer_source_staging','public.flyer_product_photo_audit','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') then raise exception 'SOURCE_UNEXPECTED_PRIVILEGES'; end if;
    insert into public.flyer_product_photo_blobs(sha256,storage_path,thumbnail_path,mime_type,byte_size,thumbnail_bytes,uploaded_by_ptg)
      values(repeat('a',64),'fixture/original-a','fixture/thumb-a','image/png',10,10,actor) returning id into b1;
    insert into public.flyer_product_photo_blobs(sha256,storage_path,thumbnail_path,mime_type,byte_size,thumbnail_bytes,uploaded_by_ptg)
      values(repeat('c',64),'fixture/original-b','fixture/thumb-b','image/png',10,10,actor) returning id into b2;
    insert into public.flyer_product_photos(product_key,barcode_norm,blob_id,uploaded_by_ptg,updated_by_ptg)
      values('b:qa-a','qa-a',b1,actor,actor) returning id into p1;
    insert into public.flyer_product_photos(product_key,barcode_norm,blob_id,uploaded_by_ptg,updated_by_ptg)
      values('b:qa-b','qa-b',b2,actor,actor) returning id into p2;
    insert into public.flyer_product_photos(product_key,barcode_norm,blob_id,uploaded_by_ptg,updated_by_ptg,deleted_at)
      values('b:qa-deleted','qa-deleted',b1,actor,actor,now()) returning id into p_deleted;
    insert into public.flyer_shared_assets(name,category,storage_path,mime_type,byte_size,created_by,updated_by)
      values('Synthetic source-reader rehearsal A','other',original_id,'image/png',original_size,actor,actor) returning id into a1;
    insert into public.flyer_shared_assets(name,category,storage_path,mime_type,byte_size,created_by,updated_by)
      values('Synthetic source-reader rehearsal B','other',other_id,'image/png',other_size,actor,actor) returning id into a2;
    execute 'set local role branchline_flyer_source_staging';
    if exists(select id from public.flyer_product_photos) or exists(select id from public.flyer_product_photo_blobs)
      or exists(select id from public.flyer_shared_assets) or exists(select id from storage.objects) then raise exception 'SOURCE_EMPTY_CONTEXT_LEAK'; end if;
    perform set_config('branchline_flyer_source.kind','photo-original',true),set_config('branchline_flyer_source.resource_id',p1::text,true);
    if (select count(id) from public.flyer_product_photos)<>1 or (select count(id) from public.flyer_product_photo_blobs)<>1
      or not exists(select id from public.flyer_product_photo_blobs where id=b1)
      or exists(select id from public.flyer_shared_assets) or exists(select id from storage.objects) then raise exception 'SOURCE_ASSOCIATION_ISOLATION_FAILED'; end if;
    perform set_config('branchline_flyer_source.resource_id',p_deleted::text,true);
    if exists(select id from public.flyer_product_photos) or exists(select id from public.flyer_product_photo_blobs) then raise exception 'SOURCE_DELETED_ASSOCIATION_LEAK'; end if;
    perform set_config('branchline_flyer_source.kind','photo-thumbnail',true),set_config('branchline_flyer_source.resource_id',p2::text,true);
    if (select count(id) from public.flyer_product_photo_blobs)<>1 or not exists(select id from public.flyer_product_photo_blobs where id=b2) or exists(select id from public.flyer_product_photo_blobs where id=b1) then raise exception 'SOURCE_THUMBNAIL_CONTEXT_FAILED'; end if;
    perform set_config('branchline_flyer_source.kind','shared-asset',true),set_config('branchline_flyer_source.resource_id',a1::text,true);
    if (select count(id) from public.flyer_shared_assets)<>1 or (select count(id) from storage.objects)<>1
      or not exists(select id from storage.objects where bucket_id='flyer-shared-assets' and name=original_id)
      or exists(select id from storage.objects where name=other_id) or exists(select id from public.flyer_product_photo_blobs) then raise exception 'SOURCE_EXACT_STORAGE_METADATA_FAILED'; end if;
    perform set_config('branchline_flyer_source.resource_id',p1::text,true);
    if exists(select id from storage.objects) or exists(select id from public.flyer_shared_assets) then raise exception 'SOURCE_KIND_CONTEXT_MISMATCH_LEAK'; end if;
    blocked:=false;begin update public.flyer_product_photos set deleted_at=now() where id=p1;exception when insufficient_privilege then blocked:=true;end;
    if not blocked then raise exception 'SOURCE_WRITE_NOT_DENIED'; end if;
    blocked:=false;begin perform name from public.flyer_shared_assets where id=a1;exception when insufficient_privilege then blocked:=true;end;
    if not blocked then raise exception 'SOURCE_EXCESS_COLUMN_ACCESS'; end if;
    execute 'reset role';
    raise exception using errcode='Z0001',message='rollback role, policies, grants and synthetic associations';
  exception when sqlstate 'Z0001' then null;
  end;
  if exists(select 1 from pg_roles where rolname='branchline_flyer_source_staging') or exists(select 1 from public.flyer_product_photos where uploaded_by_ptg=actor) or exists(select 1 from public.flyer_shared_assets where created_by=actor) then raise exception 'SOURCE_ROLLBACK_FAILED'; end if;
end $source_test$;
select 'FLYER_SOURCE_READER_ROLLBACK_PASS' as result;