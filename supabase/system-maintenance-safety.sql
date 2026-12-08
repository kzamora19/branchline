-- Fail closed while the old destructive writer lacks a verified-backup,
-- fresh password reauthentication and explicit server-side confirmation gate.
-- Do not execute the existing writer as a migration or acceptance test.
-- This change alters execution permissions only; no business records are changed.
revoke execute on function public.wipe_all_data(text) from public, anon, authenticated;
do $$begin
 if has_function_privilege('anon','public.wipe_all_data(text)','execute')
 or has_function_privilege('authenticated','public.wipe_all_data(text)','execute') then
  raise exception 'Legacy destructive writer remains accessible';
 end if;
end $$;
