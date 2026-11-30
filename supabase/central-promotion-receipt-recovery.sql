-- Read-only recovery receipt, serialized with the actual sale writer.
-- No ticket authorization, no new sale and no inventory modification.
create function public.central_promotion_recover_ticket(p_ticket uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.profiles%rowtype; t public.central_promotion_sale_tickets%rowtype;
begin
 select * into a from public.profiles where id=auth.uid() and active and role='ps' and branch_id is not null;
 if not found then raise exception 'Active assigned product specialist required.';end if;
 perform public.inventory_lock(a.branch_id);
 select * into t from public.central_promotion_sale_tickets where id=p_ticket and actor_id=a.id and branch_id=a.branch_id for update;
 if not found then return jsonb_build_object('found',false,'safe_to_discard',false);end if;
 return jsonb_build_object('found',true,'ticket_id',t.id,'sale_id',t.consumed_sale_id,
 'safe_to_discard',t.consumed_sale_id is null and t.expires_at<=now());
end;$$;
revoke all on function public.central_promotion_recover_ticket(uuid) from public,anon,authenticated;
grant execute on function public.central_promotion_recover_ticket(uuid) to authenticated;
notify pgrst,'reload schema';
