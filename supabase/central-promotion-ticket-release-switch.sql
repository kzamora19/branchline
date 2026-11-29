-- Sales ticket activation is private, independent of browser configuration.
create table branchline_private.central_promotion_ticket_switch (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
alter table branchline_private.central_promotion_ticket_switch enable row level security;
revoke all on branchline_private.central_promotion_ticket_switch from public,anon,authenticated;
insert into branchline_private.central_promotion_ticket_switch(singleton,enabled) values(true,false);
grant usage on schema branchline_private to service_role;
grant select on branchline_private.central_promotion_ticket_switch to service_role;
create function public.central_promotion_ticket_enabled() returns boolean language sql stable security invoker set search_path='' as $$
 select coalesce((select enabled from branchline_private.central_promotion_ticket_switch where singleton),false)
$$;
revoke all on function public.central_promotion_ticket_enabled() from public,anon,authenticated;
grant execute on function public.central_promotion_ticket_enabled() to service_role;
notify pgrst,'reload schema';
