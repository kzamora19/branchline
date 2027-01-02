-- Synthetic isolated tests: fixtures are discarded via a private subtransaction.
do $test$
declare
 s uuid; t uuid; actor text:='synthetic-actor'; w uuid:=gen_random_uuid(); w2 uuid:=gen_random_uuid();
 x uuid:=gen_random_uuid(); del uuid:=gen_random_uuid(); rest uuid:=gen_random_uuid();
 lease uuid; lease2 uuid; lease3 uuid; b jsonb; res jsonb; blocked boolean;
 h text:=repeat('a',64); reqhash text:=repeat('b',64);
begin
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    cross join (values ('anon'),('authenticated'),('service_role')) roles(r)
    where n.nspname='branchline_files' and has_function_privilege(roles.r,p.oid,'EXECUTE')) then
   raise exception 'FAIL: gateway function exposed'; end if;
 if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='branchline_files' and c.relname='object_reservations' and c.relrowsecurity)
    or exists(select 1 from (values ('anon'),('authenticated'),('service_role')) roles(r)
      where has_table_privilege(roles.r,'branchline_files.object_reservations','SELECT,INSERT,UPDATE,DELETE')) then
   raise exception 'FAIL: reservation table exposed'; end if;
 begin
   insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
     values('megaframe','syntheticops','branch','a') returning id into s;
   insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
     values('megaframe','syntheticops','branch','b') returning id into t;
   b:=branchline_files.reserve_operation(s,actor,w,reqhash,'upload');
   if b->>'state'<>'reserved' then raise exception 'FAIL: reservation'; end if;
   lease:=(b->>'lease')::uuid;
   if branchline_files.reserve_operation(s,actor,w,reqhash,'upload')->>'state'<>'busy' then raise exception 'FAIL: busy replay'; end if;
   if branchline_files.reserve_operation(s,actor,w,repeat('c',64),'upload')->>'state'<>'conflict' then raise exception 'FAIL: changed replay'; end if;
   b:=branchline_files.reserve_object(s,actor,w,lease,h,57,'application/json','synthetic_parent_a','synthetic_drive_a');
   if b->>'fileId'<>'synthetic_drive_a' then raise exception 'FAIL: object reservation'; end if;
   b:=branchline_files.reserve_operation(s,actor,w2,reqhash,'upload'); lease2:=(b->>'lease')::uuid;
   b:=branchline_files.reserve_object(s,actor,w2,lease2,h,57,'application/json','synthetic_parent_a','synthetic_drive_a_other');
   if b->>'fileId'<>'synthetic_drive_a' then raise exception 'FAIL: duplicate object reservation'; end if;
   b:=branchline_files.reserve_operation(t,actor,x,reqhash,'upload'); lease3:=(b->>'lease')::uuid;
   b:=branchline_files.reserve_object(t,actor,x,lease3,h,57,'application/json','synthetic_parent_b','synthetic_drive_b');
   if b->>'fileId'<>'synthetic_drive_b' then raise exception 'FAIL: cross-scope object reuse'; end if;
   blocked:=false;
   begin
     perform branchline_files.commit_write(s,actor,w,lease,'key',0,'frame.json','project',h,57,'application/json','synthetic_parent_a','synthetic_drive_b');
   exception when raise_exception then if sqlerrm='OBJECT_UNRESERVED' then blocked:=true; else raise; end if;
   end;
   if not blocked then raise exception 'FAIL: unreserved object committed'; end if;
   res:=branchline_files.commit_write(s,actor,w,lease,'key',0,'frame.json','project',h,57,'application/json','synthetic_parent_a','synthetic_drive_a');
   if res->>'revision'<>'1' or res->>'deleted'<>'false' then raise exception 'FAIL: first commit'; end if;
   b:=branchline_files.reserve_operation(s,actor,w,reqhash,'upload');
   if b->>'state'<>'committed' or b->'result'<>res then raise exception 'FAIL: committed replay'; end if;
   blocked:=false;
   begin
     perform branchline_files.commit_write(s,actor,w2,lease2,'key',0,'frame.json','project',h,57,'application/json','synthetic_parent_a','synthetic_drive_a');
   exception when raise_exception then if sqlerrm='REVISION_CONFLICT' then blocked:=true; else raise; end if;
   end;
   if not blocked then raise exception 'FAIL: stale write accepted'; end if;
   if not branchline_files.fail_operation(s,actor,w2,lease2,'REVISION_CONFLICT',false) then raise exception 'FAIL: error audit'; end if;
   if branchline_files.reserve_operation(s,actor,w2,reqhash,'upload')->>'state'<>'failed' then raise exception 'FAIL: terminal failure replay'; end if;
   b:=branchline_files.reserve_operation(s,actor,del,reqhash,'soft-delete'); lease:=(b->>'lease')::uuid;
   res:=branchline_files.commit_visibility(s,actor,del,lease,'key',1,false);
   if res->>'revision'<>'2' or res->>'deleted'<>'true' then raise exception 'FAIL: soft-delete'; end if;
   b:=branchline_files.reserve_operation(s,actor,rest,reqhash,'restore'); lease:=(b->>'lease')::uuid;
   res:=branchline_files.commit_visibility(s,actor,rest,lease,'key',2,true);
   if res->>'revision'<>'3' or res->>'deleted'<>'false' then raise exception 'FAIL: restore'; end if;
   if (select count(*) from branchline_files.objects where scope_id=s)<>1 or
      (select count(*) from branchline_files.versions where scope_id=s)<>3 or
      (select count(*) from branchline_files.audit_events where scope_id=s and outcome='completed')<>3 then
      raise exception 'FAIL: version preservation or audit'; end if;
   if not branchline_files.fail_operation(t,actor,x,lease3,'DRIVE_TRANSIENT',true) then raise exception 'FAIL: retryable failure'; end if;
   if branchline_files.reserve_operation(t,actor,x,reqhash,'upload')->>'state'<>'busy' then raise exception 'FAIL: retry backoff'; end if;
   raise exception using errcode='Z0001',message='Synthetic tests complete; discard fixtures';
 exception when sqlstate 'Z0001' then null;
 end;
end $test$;
select 'PASS' as result,
 (select count(*) from branchline_files.scopes) as persisted_scopes,
 (select count(*) from branchline_files.files) as persisted_files,
 (select count(*) from branchline_files.object_reservations) as persisted_reservations,
 (select count(*) from branchline_files.operations) as persisted_operations;
