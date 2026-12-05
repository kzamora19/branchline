-- Disposable PostgreSQL only. No live channel is called; outcomes are recorded as dry_run.
\set ON_ERROR_STOP on
create function pg_temp.as_user(u text) returns void language sql as $$select set_config('request.jwt.claim.sub',u,false)$$;
create function pg_temp.expect_error(sql text, code text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if sqlstate <> code then raise exception 'expected % got % (%) for %', code, sqlstate, sqlerrm, sql; end if; return; end;
  raise exception 'expected % but succeeded: %', code, sql;
end $$;
create function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', label; end if; end $$;
grant execute on all functions in schema pg_temp to authenticated;
\set sha aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

-- Completed periods follow the Manila calendar: yesterday, last Monday-Sunday, last calendar month.
select pg_temp.check((select (period_from,period_to)=(date '2027-01-04',date '2027-01-04') from branchline_private.report_completed_period('daily',date '2027-01-05')),'daily period');
select pg_temp.check((select (period_from,period_to)=(date '2026-12-28',date '2027-01-03') from branchline_private.report_completed_period('weekly',date '2027-01-04')),'weekly from Monday');
select pg_temp.check((select (period_from,period_to)=(date '2026-12-28',date '2027-01-03') from branchline_private.report_completed_period('weekly',date '2027-01-10')),'weekly from Sunday');
select pg_temp.check((select (period_from,period_to)=(date '2026-12-01',date '2026-12-31') from branchline_private.report_completed_period('monthly',date '2027-01-05')),'monthly period');
select pg_temp.check((select not enabled and not live_send and not test_send and approved_channels='{}' from branchline_private.management_report_switch),'switch ships disabled');

set role authenticated;
-- Only administrators manage schedules; nobody reads tables directly or calls the server-only RPCs.
select pg_temp.as_user('a0000000-0000-0000-0000-000000000004');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['a0000000-0000-0000-0000-000000000002']::uuid[])$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_delivery_log(10)$$,'42501');
select pg_temp.as_user('a0000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['a0000000-0000-0000-0000-000000000002']::uuid[])$$,'42501');
select pg_temp.expect_error($$select * from public.management_report_deliveries$$,'42501');
select pg_temp.expect_error($$select * from public.management_report_schedules$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_enqueue_due(now())$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_claim(10,now())$$,'42501');

select pg_temp.as_user('a0000000-0000-0000-0000-000000000001');
-- Recipients must be active managers/admins of this dealer with access to every report branch.
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['a0000000-0000-0000-0000-000000000003']::uuid[])$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,'{}',array['a0000000-0000-0000-0000-000000000002']::uuid[])$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['a0000000-0000-0000-0000-000000000005']::uuid[])$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['a0000000-0000-0000-0000-000000000004']::uuid[])$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000c']::uuid[],array['a0000000-0000-0000-0000-000000000001']::uuid[])$$,'42501');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'hourly','email',8,'{}',array['a0000000-0000-0000-0000-000000000001']::uuid[])$$,'22023');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','email',23,'{}',array['a0000000-0000-0000-0000-000000000001']::uuid[])$$,'22023');
select pg_temp.expect_error($$select public.branchline_report_schedule_save(null,'daily','push',8,'{}',array['a0000000-0000-0000-0000-000000000001']::uuid[])$$,'22023');
select pg_temp.check(auth.uid()='a0000000-0000-0000-0000-000000000001','recipient check restores caller identity');
select public.branchline_report_schedule_save(null,'daily','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],
  array['a0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000002']::uuid[]) as sid \gset
select pg_temp.check(auth.uid()='a0000000-0000-0000-0000-000000000001','caller identity unchanged after save');
select pg_temp.expect_error(format($$select public.branchline_report_schedule_approve(%L,'draft-unapproved',true)$$,:'sid'),'22023');
select pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
select pg_temp.expect_error(format($$select public.branchline_report_schedule_approve(%L,'RPT-1',true)$$,:'sid'),'P0002');
select pg_temp.as_user('a0000000-0000-0000-0000-000000000001');
reset role;

-- Unapproved schedules and the disabled switch both keep the scheduler idle.
select pg_temp.check(public.branchline_report_enqueue_due('2027-01-05 08:10+08')=jsonb_build_object('enabled',false,'queued',0),'disabled switch queues nothing');
update branchline_private.management_report_switch set enabled=true;
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-05 08:10+08')->>'queued')::int=0,'unapproved schedule queues nothing');
set role authenticated;
select pg_temp.check((public.branchline_report_schedule_approve(:'sid','RPT-2027-01',true)->>'active')::boolean,'admin approves schedule');
reset role;
select pg_temp.expect_error($$update branchline_private.management_report_switch set live_send=true, enabled=false$$,'23514');
select pg_temp.expect_error($$update branchline_private.management_report_switch set test_send=true, enabled=false$$,'23514');
select pg_temp.expect_error($$update branchline_private.management_report_switch set test_send=true, live_send=true$$,'23514');
select pg_temp.expect_error($$update branchline_private.management_report_switch set approved_channels=array['push']$$,'23514');

-- Cadence: nothing before the approved send hour, then one delivery per recipient, idempotent on repeat.
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-05 07:59+08')->>'queued')::int=0,'before send hour');
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-05 08:10+08')->>'queued')::int=2,'two recipients queued');
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-05 09:00+08')->>'queued')::int=0,'hourly repeat is idempotent');
select pg_temp.check((select bool_and(period_from='2027-01-04' and period_to='2027-01-04') and count(*)=2 from public.management_report_deliveries),'completed day only');

-- Overlap prevention: concurrent claims lease different rows; leased rows are not handed out again.
create temp table c1 as select public.branchline_report_claim(1,'2027-01-05 08:11+08') j;
create temp table c2 as select public.branchline_report_claim(5,'2027-01-05 08:11+08') j;
select pg_temp.check(jsonb_array_length(j)=1 and (j->0->>'liveSend')::boolean=false and j->0->>'mode'='dry_run' and (j->0->>'attempt')::int=1,'first claim dry-run lease') from c1;
select pg_temp.check(jsonb_array_length(j)=1 and j->0->>'id'<>(select j->0->>'id' from c1),'second worker gets the other row') from c2;
select pg_temp.check(public.branchline_report_claim(5,'2027-01-05 08:12+08')='[]','no double lease');

-- Outcomes: stale lease rejected, live send refused while disabled, dry run recorded with checksum only.
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,gen_random_uuid(),'dry_run',%L,null,'2027-01-05 08:12+08')$$,j->0->>'id',:'sha'),'40001') from c1;
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,%L,'sent',%L,null,'2027-01-05 08:12+08')$$,j->0->>'id',j->0->>'lease',:'sha'),'42501') from c1;
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,%L,'test_sent',%L,null,'2027-01-05 08:12+08')$$,j->0->>'id',j->0->>'lease',:'sha'),'42501') from c1;
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,%L,'dry_run','abc',null,'2027-01-05 08:12+08')$$,j->0->>'id',j->0->>'lease'),'22023') from c1;
select pg_temp.check(public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'dry_run',:'sha',null,'2027-01-05 08:12+08')->>'status'='dry_run','dry run recorded') from c1;

-- Retry: exponential backoff, expired lease reclaimed, old worker cannot finish, final failure after 5 attempts.
select pg_temp.check(public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'failed',null,'SMTP timeout','2027-01-05 08:12+08')=jsonb_build_object('status','retry','attempts',1),'first failure retries') from c2;
select pg_temp.check((select next_attempt_at='2027-01-05 08:17+08' and last_error='SMTP timeout' from public.management_report_deliveries where id=(j->0->>'id')::uuid),'5 minute backoff') from c2;
select pg_temp.check(public.branchline_report_claim(5,'2027-01-05 08:16+08')='[]','not before backoff');
create temp table c3 as select public.branchline_report_claim(5,'2027-01-05 08:17+08') j;
select pg_temp.check((j->0->>'attempt')::int=2,'second attempt') from c3;
create temp table c4 as select public.branchline_report_claim(5,'2027-01-05 08:33+08') j;
select pg_temp.check((j->0->>'attempt')::int=3 and j->0->>'lease'<>(select j->0->>'lease' from c3),'expired lease reclaimed') from c4;
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,%L,'dry_run',%L,null,'2027-01-05 08:34+08')$$,j->0->>'id',j->0->>'lease',:'sha'),'40001') from c3;
select public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'failed',null,'down','2027-01-05 08:34+08') from c4;
create temp table c5 as select public.branchline_report_claim(5,'2027-01-05 09:00+08') j;
select public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'failed',null,'down','2027-01-05 09:00+08') from c5;
create temp table c6 as select public.branchline_report_claim(5,'2027-01-05 10:00+08') j;
select pg_temp.check(public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'failed',null,repeat('x',400),'2027-01-05 10:00+08')=jsonb_build_object('status','failed','attempts',5),'fails after five attempts') from c6;
select pg_temp.check((select status='failed' and length(last_error)=300 and finished_at is not null from public.management_report_deliveries where id=(j->0->>'id')::uuid),'failure logged and truncated') from c6;
select pg_temp.check(public.branchline_report_claim(5,'2027-01-06 07:00+08')='[]','failed row is not retried');

-- Access revocation is re-checked at send time.
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-06 08:00+08')->>'queued')::int=2,'next day queued');
update public.profiles set branch_id='b0000000-0000-0000-0000-00000000000b' where id='a0000000-0000-0000-0000-000000000002';
create temp table c7 as select public.branchline_report_claim(5,'2027-01-06 08:01+08') j;
select pg_temp.check(jsonb_array_length(j)=1 and j->0->>'recipientId'='a0000000-0000-0000-0000-000000000001','only still-authorized recipient claimed') from c7;
select pg_temp.check((select status='skipped_access' from public.management_report_deliveries where period_from='2027-01-05' and recipient_id='a0000000-0000-0000-0000-000000000002'),'moved manager skipped');
update public.profiles set branch_id='b0000000-0000-0000-0000-00000000000a' where id='a0000000-0000-0000-0000-000000000002';

-- Delivery history: admin sees dealer rows, manager sees only their own, other dealers see none; no report contents.
set role authenticated;
select pg_temp.check(jsonb_array_length(public.branchline_report_delivery_log(50))=4,'admin sees dealer deliveries');
select pg_temp.check(not (public.branchline_report_delivery_log(50)->0 ? 'payloadSha256') and not (public.branchline_report_delivery_log(50)->0 ? 'lease'),'no payload or lease in log');
select pg_temp.as_user('a0000000-0000-0000-0000-000000000002');
select pg_temp.check((select count(*)=2 and bool_and(e->>'recipientId'='a0000000-0000-0000-0000-000000000002') from jsonb_array_elements(public.branchline_report_delivery_log(50)) e),'manager sees own deliveries only');
select pg_temp.as_user('a0000000-0000-0000-0000-000000000005');
select pg_temp.check(public.branchline_report_delivery_log(50)='[]','other dealer sees nothing');

-- Editing a schedule withdraws approval and cancels pending deliveries.
select pg_temp.as_user('a0000000-0000-0000-0000-000000000001');
reset role;
select public.branchline_report_enqueue_due('2027-01-07 08:00+08');
set role authenticated;
select public.branchline_report_schedule_save(:'sid','weekly','email',8,array['b0000000-0000-0000-0000-00000000000a']::uuid[],array['a0000000-0000-0000-0000-000000000001']::uuid[]);
reset role;
select pg_temp.check((select not active and approved_by is null from public.management_report_schedules where id=:'sid'),'edit withdraws approval');
select pg_temp.check((select count(*)=2 and bool_and(status='cancelled') from public.management_report_deliveries where period_from='2027-01-06'),'pending deliveries cancelled');
select pg_temp.check(public.branchline_report_claim(5,'2027-01-07 12:00+08')='[]','nothing claimable after edit');
select pg_temp.check(not exists(select 1 from public.management_report_deliveries where status in ('queued','retry','sending')),'expired lease of paused schedule cancelled');

-- Delivery modes: the test inbox and live recipients are exclusive and decided by the switch, not the runner.
set role authenticated;
select pg_temp.check((public.branchline_report_schedule_approve(:'sid','RPT-2027-01',true)->>'active')::boolean,'weekly schedule re-approved');
reset role;
update branchline_private.management_report_switch set test_send=true;
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-11 08:00+08')->>'queued')::int=1,'weekly period queued');
create temp table c8 as select public.branchline_report_claim(5,'2027-01-11 08:01+08') j;
select pg_temp.check(j->0->>'mode'='test' and (j->0->>'liveSend')::boolean=false and j->0->>'from'='2027-01-04' and j->0->>'to'='2027-01-10','test-inbox mode claimed') from c8;
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,%L,'sent',%L,null,'2027-01-11 08:02+08')$$,j->0->>'id',j->0->>'lease',:'sha'),'42501') from c8;
select pg_temp.check(public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'test_sent',:'sha',null,'2027-01-11 08:02+08')->>'status'='test_sent','test inbox delivery recorded') from c8;
update branchline_private.management_report_switch set test_send=false, live_send=true;
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-18 08:00+08')->>'queued')::int=1,'next weekly period queued');
create temp table c9 as select public.branchline_report_claim(5,'2027-01-18 08:01+08') j;
select pg_temp.check(j->0->>'mode'='dry_run','live switch without an approved channel stays dry run') from c9;
update branchline_private.management_report_switch set approved_channels=array['email'];
select pg_temp.expect_error(format($$select public.branchline_report_complete(%L,%L,'test_sent',%L,null,'2027-01-18 08:02+08')$$,j->0->>'id',j->0->>'lease',:'sha'),'42501') from c9;
select pg_temp.check(public.branchline_report_complete((j->0->>'id')::uuid,(j->0->>'lease')::uuid,'sent',:'sha',null,'2027-01-18 08:02+08')->>'status'='sent','live delivery recorded') from c9;
select pg_temp.check((public.branchline_report_enqueue_due('2027-01-25 08:00+08')->>'queued')::int=1,'third weekly period queued');
select pg_temp.check((select j->0->>'mode'='live' and (j->0->>'liveSend')::boolean from (select public.branchline_report_claim(5,'2027-01-25 08:01+08') j) x),'approved email channel claims live');
set role authenticated;
select pg_temp.check((select count(*)=1 from jsonb_array_elements(public.branchline_report_delivery_log(50)) e where e->>'status'='test_sent'),'test inbox outcome in history');
reset role;
select 'SCHEDULED_REPORTS_TEST_PASS';
