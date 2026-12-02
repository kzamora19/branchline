\set ON_ERROR_STOP on
begin;
do $$begin if current_database()<>'central_test' then raise exception 'Disposable fixture required';end if;end $$;
insert into public.reviewed_promotions(id,dealer_id,branch_id,barcode,description,valid_from,valid_to,tag_price,memo_srp)
values('00000000-0000-0000-0000-000000000097','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','QA-PROMO','Synthetic date conflict','2026-11-05','2026-11-20',100,120),
('00000000-0000-0000-0000-000000000098','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','QA-PROMO','Synthetic date conflict','2026-11-10','2026-11-30',90,120);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set local role authenticated;
do $$declare b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000021';v jsonb;denied boolean;begin
 v:=public.branchline_quality_source_checks(array[b],'2026-11-01','2026-11-30');
 if (v->>'promotion_total')::int<>2 or v->'pending_imports'<>'null'::jsonb or v->>'cost_source'<>'unavailable' then raise exception 'Source check coverage/permission incorrect';end if;
 v:=public.branchline_quality_case(b,'Missing monthly target','month:2026-11');
 if v->'record'<>'null'::jsonb then raise exception 'Unexpected case';end if;
 v:=public.branchline_quality_case(b,'Missing monthly target','month:2026-11','save','open',a,0);
 if (v->'record'->>'version')::int<>1 then raise exception 'Case creation failed';end if;
 v:=public.branchline_quality_case(b,'Missing monthly target','month:2026-11','save','in_progress',a,1);
 if jsonb_array_length(v->'history')<>2 then raise exception 'Missing correction audit';end if;
 denied:=false;begin perform public.branchline_quality_case(b,'Missing monthly target','month:2026-11','save','resolved',a,2,false);exception when SQLSTATE '22023' then denied:=true;end;
 if not denied then raise exception 'Unconfirmed resolution';end if;
 v:=public.branchline_quality_case(b,'Missing monthly target','month:2026-11','save','resolved',a,2,true);
 if v->'record'->>'status'<>'resolved' or jsonb_array_length(v->'history')<>3 then raise exception 'Resolution not tracked';end if;
 v:=public.branchline_quality_cases(array[b],'resolved');
 if (v->>'total')::int<>1 or jsonb_array_length(v->'cases')<>1 then raise exception 'Resolved case disappeared from register';end if;
 denied:=false;begin perform public.branchline_quality_case(b,'Missing monthly target','month:2026-11','save','open',a,2);exception when serialization_failure then denied:=true;end;
 if not denied then raise exception 'Stale review accepted';end if;
 denied:=false;begin perform public.branchline_quality_case('00000000-0000-0000-0000-000000000012','Missing monthly target','month:2026-11');exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Other branch visible';end if;
 denied:=false;begin perform public.branchline_quality_case(b,'Missing monthly target','month:2026-11','save','open','00000000-0000-0000-0000-000000000023',3);exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Unauthorized assignee accepted';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $$declare denied boolean:=false;begin
 begin perform public.branchline_quality_case('00000000-0000-0000-0000-000000000011','Missing monthly target','month:2026-11');exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'PS may review case';end if;
end $$;
reset role;
do $$begin if (select count(*) from branchline_private.quality_case_audit)<>3 or has_table_privilege('authenticated','branchline_private.quality_case_audit','insert') or has_function_privilege('anon','public.branchline_quality_case(uuid,text,text,text,text,uuid,integer,boolean)','execute') then raise exception 'Audit or grants unsafe';end if;end $$;
rollback;
select 'PASS: branch-scoped persistent review, assignment, resolution confirmation, conflict and audit' as evidence;
