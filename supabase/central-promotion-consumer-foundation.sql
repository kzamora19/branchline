-- Central promotion consumer compatibility foundation (NOT installed in production).
-- Authoritative prices stay in the PTG registry; branch matches contain product
-- associations, and historical sale refs exist only for actual invoices.
create table public.central_promotion_branch_matches (
 central_offer_id uuid not null,
 branch_id uuid not null references public.branches(id) on delete restrict,
 dealer_id uuid not null references public.dealers(id) on delete restrict,
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 source_review_note text not null check(length(btrim(source_review_note)) between 1 and 1000),
 components jsonb not null check(jsonb_typeof(components)='array' and jsonb_array_length(components) between 1 and 100),
 reviewed_by uuid not null references public.profiles(id) on delete restrict,
 reviewed_at timestamptz not null default now(),
 revoked_at timestamptz,
 revoked_by uuid references public.profiles(id) on delete restrict,
 check((revoked_at is null)=(revoked_by is null)),
 primary key(central_offer_id,branch_id)
);
create index central_promotion_match_branch_idx on public.central_promotion_branch_matches(branch_id,central_offer_id);
create table public.central_promotion_match_audit (
 id bigint generated always as identity primary key,
 central_offer_id uuid not null,
 branch_id uuid not null references public.branches(id) on delete restrict,
 actor_id uuid not null references public.profiles(id) on delete restrict,
 action text not null check(action in ('review','replace','revoke')),
 previous_match jsonb,
 next_match jsonb,
 recorded_at timestamptz not null default now()
);
-- Keep references when the existing correction writer deletes/reinserts groups.
-- The original sale, source snapshot and local historical record remain linked.
create table public.central_promotion_sale_refs (
 group_id uuid primary key,
 sale_id uuid not null references public.sales(id) on delete restrict,
 ticket_id uuid not null unique,
 local_snapshot_id uuid not null references public.reviewed_promotions(id) on delete restrict,
 central_offer_id uuid not null,
 central_memo_id uuid not null,
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 source_snapshot jsonb not null check(jsonb_typeof(source_snapshot)='object'),
 linked_at timestamptz not null default now()
);
create index central_promotion_sale_offer_idx on public.central_promotion_sale_refs(central_offer_id);
alter table public.central_promotion_branch_matches enable row level security;
alter table public.central_promotion_match_audit enable row level security;
alter table public.central_promotion_sale_refs enable row level security;
revoke all on public.central_promotion_branch_matches,public.central_promotion_match_audit,public.central_promotion_sale_refs from public,anon,authenticated;
grant select on public.central_promotion_branch_matches,public.central_promotion_sale_refs to authenticated;
grant select,insert,update on public.central_promotion_branch_matches to service_role;
grant select,insert on public.central_promotion_match_audit,public.central_promotion_sale_refs to service_role;
grant usage,select on sequence public.central_promotion_match_audit_id_seq to service_role;
create policy central_promotion_branch_matches_read on public.central_promotion_branch_matches for select to authenticated
 using(public.is_dealer_member(dealer_id) and public.can_access_branch(branch_id) and exists(
 select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role in ('ps','manager','district_manager','admin')));
create policy central_promotion_sale_refs_read on public.central_promotion_sale_refs for select to authenticated
 using(exists(select 1 from public.sales s where s.id=central_promotion_sale_refs.sale_id));
notify pgrst,'reload schema';
