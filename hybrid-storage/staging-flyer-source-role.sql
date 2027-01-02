-- Isolated integration staging only. Never apply to production or the vault.
-- A distinct NOLOGIN reader for a single trusted, current resource context.
begin;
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
create policy flyer_source_exact_blob on public.flyer_product_photo_blobs for select to branchline_flyer_source_staging
 using (exists(select 1 from public.flyer_product_photos p where p.blob_id=flyer_product_photo_blobs.id));
create policy flyer_source_exact_blob_guard on public.flyer_product_photo_blobs as restrictive for select to branchline_flyer_source_staging
using (exists(select 1 from public.flyer_product_photos p where p.blob_id=flyer_product_photo_blobs.id));
create policy flyer_source_exact_asset on public.flyer_shared_assets for select to branchline_flyer_source_staging
 using (current_setting('branchline_flyer_source.kind',true)='shared-asset'
   and id::text=current_setting('branchline_flyer_source.resource_id',true));
create policy flyer_source_exact_asset_guard on public.flyer_shared_assets as restrictive for select to branchline_flyer_source_staging
using (current_setting('branchline_flyer_source.kind',true)='shared-asset'
   and id::text=current_setting('branchline_flyer_source.resource_id',true));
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
-- No login, browser role membership, write privileges, source byte access,
-- registry access or blanket Storage access. REST byte reads require a
-- separate temporary exact-path RLS Auth reader; this role is metadata only.
commit;
