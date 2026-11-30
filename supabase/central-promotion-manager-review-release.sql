-- Release only catalog preparation, not ticket issuance or actual sales.
-- Existing review routines validate authenticated manager role, dealer, branch
-- and active local catalog components, and write an audit entry.
grant select on public.central_promotion_branch_matches to authenticated;
grant execute on function public.central_promotion_review_match(uuid,uuid,text,jsonb,text),public.central_promotion_revoke_match(uuid,uuid,text) to authenticated;
-- Never implicitly enable sale recording during catalog preparation.
do $$begin
 if public.central_promotion_ticket_enabled()
 or has_function_privilege('authenticated','public.save_central_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric)','execute')
 or has_function_privilege('service_role','public.central_promotion_install_ticket(uuid,jsonb)','execute')
 then raise exception 'Central sales must remain disabled during manager preparation release';end if;
 if not (select relrowsecurity from pg_class where oid='public.central_promotion_branch_matches'::regclass) then raise exception 'Branch match RLS must be enabled';end if;
end;$$;
notify pgrst,'reload schema';
