-- Disposable test for the Backup Management Center. Synthetic metadata only.
\set ON_ERROR_STOP on
do $$begin
 if current_database() <> 'central_test' then raise exception 'Disposable fixture required';end if;
end $$;
begin;
do $$begin
 if has_table_privilege('authenticated','branchline_private.backup_center_runs','select')
 or has_table_privilege('authenticated','branchline_private.backup_center_requests','insert')
 or has_function_privilege('authenticated','branchline_private.backup_runner_report(jsonb)','execute')
 or has_function_privilege('authenticated','branchline_private.backup_runner_drive_status(jsonb)','execute')
 or has_function_privilege('authenticated','branchline_private.backup_runner_claim()','execute')
 or has_function_privilege('anon','public.branchline_backup_center()','execute')
 or has_function_privilege('anon','public.branchline_request_backup_now(text,text)','execute') then
  raise exception 'Backup center exposed beyond authorized RPCs';end if;
end $$;
-- Non-administrator and non-operator administrator are refused server-side.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $qa$declare denied int := 0;begin
 begin perform public.branchline_backup_center(); exception when insufficient_privilege then denied := denied + 1; end;
 begin perform public.branchline_request_backup_now('manual','Synthetic request'); exception when insufficient_privilege then denied := denied + 1; end;
 if denied <> 2 then raise exception 'Non-administrator reached backup center';end if;
end $qa$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $qa$declare denied boolean := false;begin
 begin perform public.branchline_backup_center(); exception when insufficient_privilege then denied := true; end;
 if not denied then raise exception 'Administrator without operator grant reached backup center';end if;
end $qa$;
reset role;
insert into branchline_private.backup_center_operators(user_id) values ('00000000-0000-0000-0000-000000000024');

set local role authenticated;
do $qa$declare denied boolean := false;begin
 if (public.branchline_backup_center()->>'request_ready')::boolean then raise exception 'Unconnected runner marked ready';end if;
 begin perform public.branchline_request_backup_now('manual','Synthetic disconnected runner'); exception when sqlstate '55P03' then denied := true;end;
 if not denied then raise exception 'Request queued without runner check-in';end if;
end $qa$;
reset role;
select branchline_private.backup_runner_claim();
set local role authenticated;
do $qa$declare v jsonb; r jsonb; bad boolean := false;begin
 v := public.branchline_backup_center();
 if not (v->>'request_ready')::boolean then raise exception 'Recent runner poll not reported';end if;
 if jsonb_array_length(v->'sources') <> 4 or exists(select 1 from jsonb_array_elements(v->'sources') s where s->>'status' <> 'NO_BACKUP')
  or jsonb_array_length(v->'runs') <> 0 or v->'drive' <> '{}'::jsonb then raise exception 'Unexpected empty center: %', v;end if;
 r := public.branchline_request_backup_now('manual','Synthetic Backup Now check');
 if not (r->>'queued')::boolean then raise exception 'Backup Now not queued';end if;
 r := public.branchline_request_backup_now('pre_release','Synthetic duplicate request');
 if (r->>'queued')::boolean then raise exception 'Overlapping Backup Now accepted';end if;
 begin perform public.branchline_request_backup_now('restore_everything','Synthetic invalid kind'); exception when sqlstate '22023' then bad := true; end;
 if not bad then raise exception 'Invalid request kind accepted';end if;
end $qa$;
reset role;

do $qa$declare c jsonb; bad int := 0; run_id uuid := '00000000-0000-0000-0000-0000000000b1';begin
 c := branchline_private.backup_runner_claim();
 if c is null or c->>'kind' <> 'manual' then raise exception 'Runner did not claim request';end if;
 if branchline_private.backup_runner_claim() is not null then raise exception 'Request claimed twice';end if;
 perform branchline_private.backup_runner_report(jsonb_build_object('request_id',c->>'id','run',jsonb_build_object(
  'id',run_id,'kind','manual','trigger','backup_now','started_at',now(),'outcome','running','sources',jsonb_build_array('sales','ptg','megaframe','flyer'))));
 begin perform branchline_private.backup_runner_report(jsonb_build_object('run',jsonb_build_object('id',gen_random_uuid(),'kind','manual','trigger','operator',
  'started_at',now(),'outcome','succeeded','sources',jsonb_build_array('sales'),'manifest_object','backups/secret-path')));
 exception when sqlstate '22023' then bad := bad + 1; end;
 begin perform branchline_private.backup_runner_report(jsonb_build_object('run',jsonb_build_object('id',gen_random_uuid(),'kind','manual','trigger','operator',
  'started_at',now(),'outcome','failed','sources',jsonb_build_array('sales'),'failure_code','password=hunter2')));
 exception when check_violation then bad := bad + 1; end;
 begin perform branchline_private.backup_runner_report(jsonb_build_object('run',jsonb_build_object('id',gen_random_uuid(),'kind','daily_database','trigger','scheduled',
  'started_at',now(),'outcome','succeeded','sources',jsonb_build_array('sales')),'retention',jsonb_build_object('storage_key','x')));
 exception when sqlstate '22023' then bad := bad + 1; end;
 begin perform branchline_private.backup_runner_drive_status(jsonb_build_object('updated_at',now(),'used_bytes',10,'budget_bytes',100,'sets',1,'restore_verified',0,
  'latest',jsonb_build_object('sales',jsonb_build_object('capture_kind','full','finished_at',now(),'uploaded_at',now(),'bytes',10,'restore_verified_at',null)),
  'failure',jsonb_build_object('step','sync','code','DRIVE_TRANSFER_FAILED','at',now(),'message','token=secret')));
 exception when sqlstate '22023' then bad := bad + 1; end;
 begin perform branchline_private.backup_runner_drive_status(jsonb_build_object('updated_at',now(),'used_bytes',10,'budget_bytes',100,'sets',1,'restore_verified',0,
  'latest',jsonb_build_object('sales',jsonb_build_object('capture_kind','full','finished_at',now(),'bytes',10,'manifest_sha256','private'))));
 exception when sqlstate '22023' then bad := bad + 1; end;
 if bad <> 5 then raise exception 'Unsafe report accepted (% rejected)', bad;end if;
 perform branchline_private.backup_runner_report(jsonb_build_object('request_id',c->>'id',
  'run',jsonb_build_object('id',run_id,'kind','manual','trigger','backup_now','started_at',now(),'finished_at',now(),'outcome','succeeded',
   'sources',jsonb_build_array('sales','ptg','megaframe','flyer'),'ciphertext_bytes',123456,'duration_seconds',42),
  'sources',jsonb_build_array(jsonb_build_object('source_group','sales','last_verified_capture_at',now(),'last_full_capture_at',now(),'last_ciphertext_bytes',1000,'last_duration_seconds',10),
   jsonb_build_object('source_group','ptg','last_verified_capture_at',now(),'last_full_capture_at',now()-interval '2 days','last_restore_verified_at',now()),
   jsonb_build_object('source_group','megaframe','last_verified_capture_at',now(),'last_restore_verified_at',now())),
  'capacity',jsonb_build_object('used_bytes',123456,'limit_bytes',1073741824),
  'retention',jsonb_build_object('daily_days',7,'weekly_weeks',4,'monthly_months',3,'protected_latest',2),
  'schedule',jsonb_build_array(jsonb_build_object('kind','daily_database','next_run_at',now()+interval '1 day'))));
 perform branchline_private.backup_runner_drive_status(jsonb_build_object('updated_at',now(),'used_bytes',900,'budget_bytes',1000,'sets',12,'restore_verified',2,
  'latest',jsonb_build_object('sales',jsonb_build_object('capture_kind','full','finished_at',now(),'uploaded_at',now(),'bytes',100,'restore_verified_at',now()),
   'ptg',jsonb_build_object('capture_kind','database','finished_at',now(),'uploaded_at',now(),'bytes',50,'restore_verified_at',null))));
 -- A finished run cannot be rewritten by a late or replayed report.
 perform branchline_private.backup_runner_report(jsonb_build_object('run',jsonb_build_object('id',run_id,'kind','manual','trigger','backup_now',
  'started_at',now(),'outcome','failed','sources',jsonb_build_array('sales'),'failure_code','LATE_REPLAY')));
 if (select outcome from branchline_private.backup_center_runs where id=run_id) <> 'succeeded' then raise exception 'Finished run rewritten';end if;
end $qa$;

set local role authenticated;
do $qa$declare v jsonb; blocked boolean := false;begin
 v := public.branchline_backup_center();
 if (select s->>'status' from jsonb_array_elements(v->'sources') s where s->>'source_group'='sales') <> 'RESTORE_NOT_VERIFIED'
  or (select s->>'status' from jsonb_array_elements(v->'sources') s where s->>'source_group'='ptg') <> 'VERIFIED_WITHIN_POLICY'
  or (select s->>'status' from jsonb_array_elements(v->'sources') s where s->>'source_group'='flyer') <> 'NO_BACKUP'
  -- A fresh database-only set never stands in for a complete set with Storage files.
  or (select s->>'status' from jsonb_array_elements(v->'sources') s where s->>'source_group'='megaframe') <> 'NO_FULL_BACKUP'
  or v->'request'->>'state' <> 'succeeded' or jsonb_array_length(v->'runs') <> 1
  or (v->'capacity'->>'limit_bytes')::bigint <> 1073741824 or (v->'retention'->>'daily_days')::int <> 7 then
  raise exception 'Unexpected center state: %', v;end if;
 if (v->'drive'->>'used_bytes')::bigint <> 900 or (v->'drive'->>'budget_bytes')::bigint <> 1000
  or v->'drive'->'latest'->'sales'->>'capture_kind' <> 'full'
  or v->'drive'->'latest'->'sales'->>'restore_verified_at' is null then raise exception 'Unexpected Drive center state: %',v->'drive';end if;
 if v::text ~* '(manifest|sha256|digest|password|secret|storage_key|object_path|backups/)' then raise exception 'Backup center leaked restricted fields';end if;
 begin perform public.branchline_request_backup_now('manual','Synthetic rapid repeat'); exception when sqlstate '55P03' then blocked := true; end;
 if not blocked then raise exception 'Rapid repeated Backup Now accepted';end if;
end $qa$;
reset role;
-- Completed run replays must not overwrite source, capacity, or Drive metadata.
do $qa$declare old_capture timestamptz; old_drive jsonb; old_capacity bigint;begin
 select last_verified_capture_at into old_capture from branchline_private.backup_center_sources where source_group='sales';
 select drive,used_bytes into old_drive,old_capacity from branchline_private.backup_center_state where id=true;
 perform branchline_private.backup_runner_report(jsonb_build_object(
  'run',jsonb_build_object('id','00000000-0000-0000-0000-0000000000b1','kind','manual','trigger','backup_now','started_at',now(),
    'outcome','failed','sources',jsonb_build_array('sales'),'failure_code','LATE_REPLAY'),
  'sources',jsonb_build_array(jsonb_build_object('source_group','sales','last_verified_capture_at',now()-interval '10 days')),
  'capacity',jsonb_build_object('used_bytes',1,'limit_bytes',2)));
 if (select last_verified_capture_at from branchline_private.backup_center_sources where source_group='sales') is distinct from old_capture
  or (select used_bytes from branchline_private.backup_center_state where id=true) is distinct from old_capacity then
  raise exception 'Completed run replay altered metadata';end if;
 perform branchline_private.backup_runner_report(jsonb_build_object(
  'run',jsonb_build_object('id',gen_random_uuid(),'kind','manual','trigger','operator','started_at',now()-interval '10 days',
    'outcome','succeeded','sources',jsonb_build_array('sales')),
  'sources',jsonb_build_array(jsonb_build_object('source_group','sales','last_verified_capture_at',now()-interval '10 days','last_full_capture_at',now()-interval '10 days','last_ciphertext_bytes',1))));
 if (select last_verified_capture_at from branchline_private.backup_center_sources where source_group='sales') is distinct from old_capture
  or (select last_ciphertext_bytes from branchline_private.backup_center_sources where source_group='sales') <> 1000 then
  raise exception 'Older report regressed verified capture';end if;
 perform branchline_private.backup_runner_drive_status(jsonb_build_object('updated_at',now()-interval '10 days','used_bytes',1,'budget_bytes',1000,'sets',1,'restore_verified',0,'latest','{}'::jsonb));
 if (select drive from branchline_private.backup_center_state where id=true) is distinct from old_drive then
  raise exception 'Older Drive status replaced newer status';end if;
end $qa$;
-- Egress reports are private, bounded metadata; reject unknown keys and duplicate scopes.
do $qa$declare p jsonb; before jsonb; rejected boolean := false;begin
 p := jsonb_build_object('updated_at',now(),'mode','organization','plan_ok',true,'provisional',false,
 'scopes',jsonb_build_array(
 jsonb_build_object('name','productionA','budget_bytes',3000000000,'projected_bytes',2254251453,'logged_bytes',1490566660,'next_database_bytes',139460558),
 jsonb_build_object('name','productionB','budget_bytes',3000000000,'projected_bytes',1065716403,'logged_bytes',664148289,'next_database_bytes',22602392)),
 'vault_projected_bytes',1228202348,'vault_budget_bytes',3221225472);
 perform branchline_private.backup_runner_egress_status(p);
 select egress into before from branchline_private.backup_center_state where id=true;
 if before is distinct from p then raise exception 'Egress status not recorded';end if;
 begin perform branchline_private.backup_runner_egress_status(p || jsonb_build_object('token','private'));exception when sqlstate '22023' then rejected:=true;end;
 if not rejected then raise exception 'Unexpected egress fields accepted';end if;
 rejected:=false;
 begin perform branchline_private.backup_runner_egress_status(jsonb_set(p,'{scopes,1,name}','"productionA"'::jsonb));exception when sqlstate '22023' then rejected:=true;end;
 if not rejected then raise exception 'Duplicate egress scope accepted';end if;
 perform branchline_private.backup_runner_egress_status(p || jsonb_build_object('updated_at',now()-interval '1 day','plan_ok',false));
 if (select egress from branchline_private.backup_center_state where id=true) is distinct from before then raise exception 'Older egress report overwrote newer status';end if;
 if has_function_privilege('authenticated','branchline_private.backup_runner_egress_status(jsonb)','EXECUTE') or has_function_privilege('anon','branchline_private.backup_runner_egress_status(jsonb)','EXECUTE') then raise exception 'Public egress writer exposed';end if;
end $qa$;
set local role authenticated;
do $qa$begin
 if public.branchline_backup_center()->'egress'->>'mode' <> 'organization' then raise exception 'Authorized egress snapshot missing';end if;
end $qa$;
reset role;
rollback;
select 'PASS: backup center admin-operator authorization, metadata-only reporting, overlap and replay protection' as evidence;
