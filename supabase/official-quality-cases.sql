-- Candidate-only, scoped data quality review and append-only audit.
create schema if not exists branchline_private;
create table if not exists branchline_private.quality_cases(
 id uuid primary key default gen_random_uuid(), dealer_id uuid not null,branch_id uuid not null,
 kind text not null,source_key text not null,assignee_id uuid,status text not null check(status in ('open','in_progress','resolved')),
 version integer not null check(version>0),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 unique(dealer_id,branch_id,kind,source_key)
);
create table if not exists branchline_private.quality_case_audit(
 case_id uuid not null references branchline_private.quality_cases(id),version integer not null,actor_id uuid not null,
 assignee_id uuid,status text not null,created_at timestamptz not null default now(),primary key(case_id,version)
);
alter table branchline_private.quality_cases enable row level security;
alter table branchline_private.quality_case_audit enable row level security;
revoke all on branchline_private.quality_cases,branchline_private.quality_case_audit from public,anon,authenticated;
create or replace function public.branchline_quality_case(p_branch uuid,p_kind text,p_source text,p_action text default 'get',p_status text default null,p_assignee uuid default null,p_expected_version integer default null,p_confirmed boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare a public.profiles%rowtype;r branchline_private.quality_cases%rowtype;history jsonb; sid uuid;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if not found or a.role not in ('manager','district_manager','admin') or not coalesce(public.can_access_branch(p_branch),false)
 or not exists(select 1 from public.branches where id=p_branch and dealer_id=a.dealer_id) then raise exception using errcode='42501',message='Quality review requires authorized management access';end if;
 if p_kind is null or p_kind not in ('Missing invoice','Unassigned sale','Missing location','Possible duplicate invoice','Missing product classification','Invalid line amount','Missing monthly target','Missing customer name','Missing sale details','Invalid quantity','Invalid monthly target','Invalid inventory quantity','Inventory serial discrepancy','Invalid serial record','Sales reconciliation discrepancy') or p_source is null or length(p_source)>110 then raise exception using errcode='22023',message='Invalid review source';end if;
 perform pg_advisory_xact_lock(hashtextextended('quality:'||a.dealer_id||':'||p_branch||':'||p_kind||':'||p_source,0));
 select * into r from branchline_private.quality_cases where dealer_id=a.dealer_id and branch_id=p_branch and kind=p_kind and source_key=p_source for update;
 if p_source ~ '^sale:[0-9a-fA-F-]{36}$' then
  sid:=substring(p_source from 6)::uuid;
  if p_kind not in ('Missing invoice','Unassigned sale','Missing location','Possible duplicate invoice','Missing product classification','Invalid line amount','Missing customer name','Missing sale details','Invalid quantity') then raise exception using errcode='22023',message='Issue and source do not match';end if;
  if r.id is null and not exists(select 1 from public.sales where id=sid and dealer_id=a.dealer_id and branch_id=p_branch) then raise exception using errcode='42501',message='Transaction source not available';end if;
 elsif p_source ~ '^month:[0-9]{4}-(0[1-9]|1[0-2])$' then
  if p_kind not in ('Missing monthly target','Invalid monthly target') then raise exception using errcode='22023',message='Issue and source do not match';end if;
 elsif p_source ~ '^stock:[A-Za-z0-9._-]{1,96}$' then
  if p_kind not in ('Invalid inventory quantity','Inventory serial discrepancy','Invalid serial record') or r.id is null and not exists(select 1 from public.inventory_stock where branch_id=p_branch and barcode=substring(p_source from 7)) then raise exception using errcode='42501',message='Inventory source not available';end if;
 elsif p_source ~ '^daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
  if p_kind<>'Sales reconciliation discrepancy' or r.id is null and not exists(select 1 from public.branch_daily_history where branch_id=p_branch and dealer_id=a.dealer_id and day=substring(p_source from 7)::date) then raise exception using errcode='42501',message='Daily source not available';end if;
 else raise exception using errcode='22023',message='Invalid review source identifier';end if;
 if p_action not in ('get','save') then raise exception using errcode='22023',message='Invalid review action';end if;

 if p_action='save' then
  if p_status is null or p_status not in ('open','in_progress','resolved') or p_status='resolved' and not coalesce(p_confirmed,false) then raise exception using errcode='22023',message='Valid review status and resolution confirmation required';end if;
  if p_assignee is not null and not exists(select 1 from public.profiles t where t.id=p_assignee and t.dealer_id=a.dealer_id and t.active and (t.id=a.id or t.role='manager' and t.branch_id=p_branch)) then raise exception using errcode='42501',message='Assignee is outside permitted branch review scope';end if;
  if p_expected_version is distinct from coalesce(r.version,0) then raise exception using errcode='40001',message='Review changed. Reopen the case before saving.';end if;
  if r.id is null then
   insert into branchline_private.quality_cases(dealer_id,branch_id,kind,source_key,assignee_id,status,version) values(a.dealer_id,p_branch,p_kind,p_source,p_assignee,p_status,1) returning * into r;
  else
   update branchline_private.quality_cases set assignee_id=p_assignee,status=p_status,version=version+1,updated_at=now() where id=r.id returning * into r;
  end if;
  insert into branchline_private.quality_case_audit(case_id,version,actor_id,assignee_id,status) values(r.id,r.version,a.id,r.assignee_id,r.status);
 end if;
 if r.id is null then return jsonb_build_object('record',null,'history','[]'::jsonb);end if;
 select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc),'[]'::jsonb) into history from branchline_private.quality_case_audit h where h.case_id=r.id;
 return jsonb_build_object('record',to_jsonb(r),'history',history);
end $fn$;
revoke all on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) from public,anon;
grant execute on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) to authenticated;
 then
  sid:=substring(p_source from 6)::uuid;
  if not exists(select 1 from public.sales where id=sid and dealer_id=a.dealer_id and branch_id=p_branch) then raise exception using errcode='42501',message='Transaction source not available';end if;
 elsif p_source ~ '^month:[0-9]{4}-(0[1-9]|1[0-2])$' then
  if p_kind not in ('Missing monthly target','Invalid monthly target') then raise exception using errcode='22023',message='Issue and source do not match';end if;
 elsif p_source ~ '^stock:[A-Za-z0-9._-]{1,96}$' then
  if p_kind not in ('Invalid inventory quantity','Inventory serial discrepancy','Invalid serial record') or not exists(select 1 from public.inventory_stock where branch_id=p_branch and barcode=substring(p_source from 7)) then raise exception using errcode='42501',message='Inventory source not available';end if;
 elsif p_source ~ '^daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
  if p_kind<>'Sales reconciliation discrepancy' or not exists(select 1 from public.branch_daily_history where branch_id=p_branch and dealer_id=a.dealer_id and day=substring(p_source from 7)::date) then raise exception using errcode='42501',message='Daily source not available';end if;
 else raise exception using errcode='22023',message='Invalid review source identifier';end if;
 if p_action not in ('get','save') then raise exception using errcode='22023',message='Invalid review action';end if;

 if p_action='save' then
  if p_status is null or p_status not in ('open','in_progress','resolved') or p_status='resolved' and not coalesce(p_confirmed,false) then raise exception using errcode='22023',message='Valid review status and resolution confirmation required';end if;
  if p_assignee is not null and not exists(select 1 from public.profiles t where t.id=p_assignee and t.dealer_id=a.dealer_id and t.active and (t.id=a.id or t.role='manager' and t.branch_id=p_branch)) then raise exception using errcode='42501',message='Assignee is outside permitted branch review scope';end if;
  if p_expected_version is distinct from coalesce(r.version,0) then raise exception using errcode='40001',message='Review changed. Reopen the case before saving.';end if;
  if r.id is null then
   insert into branchline_private.quality_cases(dealer_id,branch_id,kind,source_key,assignee_id,status,version) values(a.dealer_id,p_branch,p_kind,p_source,p_assignee,p_status,1) returning * into r;
  else
   update branchline_private.quality_cases set assignee_id=p_assignee,status=p_status,version=version+1,updated_at=now() where id=r.id returning * into r;
  end if;
  insert into branchline_private.quality_case_audit(case_id,version,actor_id,assignee_id,status) values(r.id,r.version,a.id,r.assignee_id,r.status);
 end if;
 if r.id is null then return jsonb_build_object('record',null,'history','[]'::jsonb);end if;
 select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc),'[]'::jsonb) into history from branchline_private.quality_case_audit h where h.case_id=r.id;
 return jsonb_build_object('record',to_jsonb(r),'history',history);
end $fn$;
revoke all on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) from public,anon;
grant execute on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) to authenticated;

create or replace function public.branchline_quality_cases(p_branches uuid[],p_status text default null,p_limit integer default 50,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare a public.profiles%rowtype; result jsonb;total bigint;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if not found or a.role not in ('manager','district_manager','admin') or p_branches is null or cardinality(p_branches)=0 or cardinality(p_branches)>500
 or exists(select 1 from unnest(p_branches) b where not coalesce(public.can_access_branch(b),false) or not exists(select 1 from public.branches where id=b and dealer_id=a.dealer_id))
 then raise exception using errcode='42501',message='Quality review requires authorized branch access';end if;
 if p_status is not null and p_status not in ('open','in_progress','resolved') or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset<0 then raise exception using errcode='22023',message='Invalid review filter';end if;
 select count(*) into total from branchline_private.quality_cases c where c.dealer_id=a.dealer_id and c.branch_id=any(p_branches) and (p_status is null or c.status=p_status);
 select coalesce(jsonb_agg(to_jsonb(c) order by c.updated_at desc,c.id),'[]'::jsonb) into result from (select * from branchline_private.quality_cases c where c.dealer_id=a.dealer_id and c.branch_id=any(p_branches) and (p_status is null or c.status=p_status) order by c.updated_at desc,c.id limit p_limit offset p_offset)c;
 return jsonb_build_object('total',total,'cases',result);
end $fn$;
revoke all on function public.branchline_quality_cases(uuid[],text,integer,integer) from public,anon;
grant execute on function public.branchline_quality_cases(uuid[],text,integer,integer) to authenticated;
 then
  if p_kind not in ('Missing invoice','Unassigned sale','Missing location','Possible duplicate invoice','Missing product classification','Invalid line amount','Missing customer name','Missing sale details','Invalid quantity') then raise exception using errcode='22023',message='Issue and source do not match';end if;
  sid:=substring(p_source from 6)::uuid;
  if r.id is null and not exists(select 1 from public.sales where id=sid and dealer_id=a.dealer_id and branch_id=p_branch) then raise exception using errcode='42501',message='Transaction source not available';end if;
 elsif p_source ~ '^month:[0-9]{4}-(0[1-9]|1[0-2])$' then
  if p_kind not in ('Missing monthly target','Invalid monthly target') then raise exception using errcode='22023',message='Issue and source do not match';end if;
 elsif p_source ~ '^stock:[A-Za-z0-9._-]{1,96}$' then
  if p_kind not in ('Invalid inventory quantity','Inventory serial discrepancy','Invalid serial record') or r.id is null and not exists(select 1 from public.inventory_stock where branch_id=p_branch and barcode=substring(p_source from 7)) then raise exception using errcode='42501',message='Inventory source not available';end if;
 elsif p_source ~ '^daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
  if p_kind<>'Sales reconciliation discrepancy' or r.id is null and not exists(select 1 from public.branch_daily_history where branch_id=p_branch and dealer_id=a.dealer_id and day=substring(p_source from 7)::date) then raise exception using errcode='42501',message='Daily source not available';end if;
 else raise exception using errcode='22023',message='Invalid review source identifier';end if;
 if p_action not in ('get','save') then raise exception using errcode='22023',message='Invalid review action';end if;

 if p_action='save' then
  if p_status is null or p_status not in ('open','in_progress','resolved') or p_status='resolved' and not coalesce(p_confirmed,false) then raise exception using errcode='22023',message='Valid review status and resolution confirmation required';end if;
  if p_assignee is not null and not exists(select 1 from public.profiles t where t.id=p_assignee and t.dealer_id=a.dealer_id and t.active and (t.id=a.id or t.role='manager' and t.branch_id=p_branch)) then raise exception using errcode='42501',message='Assignee is outside permitted branch review scope';end if;
  if p_expected_version is distinct from coalesce(r.version,0) then raise exception using errcode='40001',message='Review changed. Reopen the case before saving.';end if;
  if r.id is null then
   insert into branchline_private.quality_cases(dealer_id,branch_id,kind,source_key,assignee_id,status,version) values(a.dealer_id,p_branch,p_kind,p_source,p_assignee,p_status,1) returning * into r;
  else
   update branchline_private.quality_cases set assignee_id=p_assignee,status=p_status,version=version+1,updated_at=now() where id=r.id returning * into r;
  end if;
  insert into branchline_private.quality_case_audit(case_id,version,actor_id,assignee_id,status) values(r.id,r.version,a.id,r.assignee_id,r.status);
 end if;
 if r.id is null then return jsonb_build_object('record',null,'history','[]'::jsonb);end if;
 select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc),'[]'::jsonb) into history from branchline_private.quality_case_audit h where h.case_id=r.id;
 return jsonb_build_object('record',to_jsonb(r),'history',history);
end $fn$;
revoke all on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) from public,anon;
grant execute on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) to authenticated;
 then
  sid:=substring(p_source from 6)::uuid;
  if not exists(select 1 from public.sales where id=sid and dealer_id=a.dealer_id and branch_id=p_branch) then raise exception using errcode='42501',message='Transaction source not available';end if;
 elsif p_source ~ '^month:[0-9]{4}-(0[1-9]|1[0-2])$' then
  if p_kind not in ('Missing monthly target','Invalid monthly target') then raise exception using errcode='22023',message='Issue and source do not match';end if;
 elsif p_source ~ '^stock:[A-Za-z0-9._-]{1,96}$' then
  if p_kind not in ('Invalid inventory quantity','Inventory serial discrepancy','Invalid serial record') or not exists(select 1 from public.inventory_stock where branch_id=p_branch and barcode=substring(p_source from 7)) then raise exception using errcode='42501',message='Inventory source not available';end if;
 elsif p_source ~ '^daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
  if p_kind<>'Sales reconciliation discrepancy' or not exists(select 1 from public.branch_daily_history where branch_id=p_branch and dealer_id=a.dealer_id and day=substring(p_source from 7)::date) then raise exception using errcode='42501',message='Daily source not available';end if;
 else raise exception using errcode='22023',message='Invalid review source identifier';end if;
 if p_action not in ('get','save') then raise exception using errcode='22023',message='Invalid review action';end if;

 if p_action='save' then
  if p_status is null or p_status not in ('open','in_progress','resolved') or p_status='resolved' and not coalesce(p_confirmed,false) then raise exception using errcode='22023',message='Valid review status and resolution confirmation required';end if;
  if p_assignee is not null and not exists(select 1 from public.profiles t where t.id=p_assignee and t.dealer_id=a.dealer_id and t.active and (t.id=a.id or t.role='manager' and t.branch_id=p_branch)) then raise exception using errcode='42501',message='Assignee is outside permitted branch review scope';end if;
  if p_expected_version is distinct from coalesce(r.version,0) then raise exception using errcode='40001',message='Review changed. Reopen the case before saving.';end if;
  if r.id is null then
   insert into branchline_private.quality_cases(dealer_id,branch_id,kind,source_key,assignee_id,status,version) values(a.dealer_id,p_branch,p_kind,p_source,p_assignee,p_status,1) returning * into r;
  else
   update branchline_private.quality_cases set assignee_id=p_assignee,status=p_status,version=version+1,updated_at=now() where id=r.id returning * into r;
  end if;
  insert into branchline_private.quality_case_audit(case_id,version,actor_id,assignee_id,status) values(r.id,r.version,a.id,r.assignee_id,r.status);
 end if;
 if r.id is null then return jsonb_build_object('record',null,'history','[]'::jsonb);end if;
 select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc),'[]'::jsonb) into history from branchline_private.quality_case_audit h where h.case_id=r.id;
 return jsonb_build_object('record',to_jsonb(r),'history',history);
end $fn$;
revoke all on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) from public,anon;
grant execute on function public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean) to authenticated;

create or replace function public.branchline_quality_cases(p_branches uuid[],p_status text default null,p_limit integer default 50,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare a public.profiles%rowtype; result jsonb;total bigint;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if not found or a.role not in ('manager','district_manager','admin') or p_branches is null or cardinality(p_branches)=0 or cardinality(p_branches)>500
 or exists(select 1 from unnest(p_branches) b where not coalesce(public.can_access_branch(b),false) or not exists(select 1 from public.branches where id=b and dealer_id=a.dealer_id))
 then raise exception using errcode='42501',message='Quality review requires authorized branch access';end if;
 if p_status is not null and p_status not in ('open','in_progress','resolved') or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset<0 then raise exception using errcode='22023',message='Invalid review filter';end if;
 select count(*) into total from branchline_private.quality_cases c where c.dealer_id=a.dealer_id and c.branch_id=any(p_branches) and (p_status is null or c.status=p_status);
 select coalesce(jsonb_agg(to_jsonb(c) order by c.updated_at desc,c.id),'[]'::jsonb) into result from (select * from branchline_private.quality_cases c where c.dealer_id=a.dealer_id and c.branch_id=any(p_branches) and (p_status is null or c.status=p_status) order by c.updated_at desc,c.id limit p_limit offset p_offset)c;
 return jsonb_build_object('total',total,'cases',result);
end $fn$;
revoke all on function public.branchline_quality_cases(uuid[],text,integer,integer) from public,anon;
grant execute on function public.branchline_quality_cases(uuid[],text,integer,integer) to authenticated;
