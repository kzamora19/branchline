-- Candidate: unattended trigger for management-report-delivery. Apply only at activation, after the scheduled-reports
-- candidate SQL and the Edge Function are deployed. Before running, store two Supabase Vault secrets (never in Git):
--   management_report_function_url  e.g. https://<project-ref>.supabase.co/functions/v1/management-report-delivery
--   management_report_cron_secret   the same value as the function's CRON_SECRET
-- Every 5 minutes so the 5-minute first retry is honoured; an idle run costs one invocation and sends nothing.
-- Re-running replaces the job instead of adding a second one.
do $guard$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') or not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise exception 'pg_cron and pg_net must be enabled before scheduling report delivery';
  end if;
  if to_regprocedure('public.branchline_report_claim(integer,timestamp with time zone)') is null then
    raise exception 'Apply official-scheduled-reports-candidate.sql first';
  end if;
  if (select count(*) from vault.decrypted_secrets
      where name in ('management_report_function_url', 'management_report_cron_secret') and coalesce(decrypted_secret, '') <> '') <> 2 then
    raise exception 'Store the management_report_function_url and management_report_cron_secret Vault secrets first';
  end if;
end
$guard$;

select cron.unschedule(jobid) from cron.job where jobname = 'management-report-delivery';

select cron.schedule('management-report-delivery', '*/5 * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'management_report_function_url'),
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'management_report_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$job$);

do $verify$
begin
  if (select count(*) from cron.job where jobname = 'management-report-delivery' and active and schedule = '*/5 * * * *') <> 1 then
    raise exception 'Report delivery cron job verification failed';
  end if;
end
$verify$;
