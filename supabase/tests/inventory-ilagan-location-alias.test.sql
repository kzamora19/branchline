begin;
alter table public.branches add column if not exists name text;
insert into public.branches(id,name,code,dealer_id) values ('00000000-0000-0000-0000-000000000091','Ilagan','ILA','00000000-0000-0000-0000-000000000001');
do $test$
declare b uuid:='00000000-0000-0000-0000-000000000091'; s text; rejected boolean;
begin
  foreach s in array array['Ilagan','ILA','MEGASAVER ILAGAN (D.ALPHA)','ILA - MEGASAVER ILAGAN (D.ALPHA)'] loop
    perform public.inventory_validate_source_branch(b,jsonb_build_array(jsonb_build_object('source_location',s)));
  end loop;
  foreach s in array array['AGUSO WAREHOUSE','MEGASAVER ILAGAN WAREHOUSE','STG - MEGASAVER ILAGAN (D.ALPHA)','MEGASAVER CAUAYAN','ILA - Santiago',''] loop
    rejected:=false;
    begin
      perform public.inventory_validate_source_branch(b,jsonb_build_array(jsonb_build_object('source_location',s)));
    exception when raise_exception then rejected:=true; end;
    if not rejected then raise exception 'Unsafe source accepted: %',s; end if;
  end loop;
  if has_function_privilege('authenticated','public.inventory_validate_source_branch(uuid,jsonb)','execute') then
    raise exception 'Private provenance guard exposed';
  end if;
end $test$;
rollback;
