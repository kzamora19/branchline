-- One atomic install unit for the official recovery candidate. No deployment.
-- Deliberately restricted to the disposable acceptance fixture; a separately
-- approved release must provide a reviewed target identity and authorization.
\set ON_ERROR_STOP on
begin;
do $$begin
 if current_database() not in ('central_test','central_restore') then
 raise exception 'Candidate installation restricted to disposable test databases';end if;
end $$;
\ir official-recovery-prerequisites.sql
\ir official-sale-write-receipts.sql
\ir official-inventory-write-receipts.sql
\ir official-import-recovery-plans.sql
\ir official-legacy-write-pause.sql
\ir official-recovery-verify.sql
commit;
