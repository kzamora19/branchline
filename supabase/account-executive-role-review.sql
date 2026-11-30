-- REVIEW ONLY: Account Executive role migration candidate.
-- Not in automatic migrations: validate against an isolated Sales Tracker clone.
-- Preserve existing function signatures, grants, owners and security settings.
-- Fail closed on unreviewed PS literals or count drift; do not run on production.
BEGIN;

ALTER TABLE public.profiles
  DROP CONSTRAINT profiles_role_check,
  DROP CONSTRAINT profiles_check,
  ADD CONSTRAINT profiles_role_check CHECK (role IN ('ps','ae','manager','district_manager','admin','inventory_controller','stock_custodian')),
  ADD CONSTRAINT profiles_check CHECK (
    (role IN ('ps','ae') AND district_id IS NOT NULL AND branch_id IS NOT NULL AND assigned_brand IS NOT NULL)
    OR (role IN ('manager','district_manager') AND district_id IS NOT NULL AND branch_id IS NULL AND assigned_brand IS NULL)
    OR (role IN ('inventory_controller','stock_custodian','admin') AND district_id IS NULL AND branch_id IS NULL AND assigned_brand IS NULL)
  );

-- Explicit allowlist from the read-only production catalog audit.
-- Replacements apply only to role predicates, not RPC names, reporting keys,
-- identity fields, or branch/dealer/ownership checks.
DO $ae_review$
DECLARE
  r record;
  old_def text;
  new_def text;
  actual_count integer;
  role_pattern constant text := $rx$((?:[a-zA-Z_][a-zA-Z_0-9]*\.)?(?:role|v_role|p_role))$rx$;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.admin_transfer_user(uuid,uuid,uuid)', 1),
    ('public.admin_update_profile_before_inventory(uuid,text,text,uuid,uuid,text)', 6),
    ('public.admin_update_profile_with_sales_code(uuid,text,text,uuid,uuid,text,text)', 1),
    ('public.brand_branch_sales()', 2),
    ('public.brand_sales_contribution()', 2),
    ('public.can_access_branch(uuid)', 1),
    ('public.can_return_sale(uuid)', 1),
    ('public.central_promotion_install_ticket(uuid,jsonb)', 1),
    ('public.central_promotion_recover_ticket(uuid)', 1),
    ('public.central_promotion_ticket_status(uuid)', 1),
    ('public.export_brand_branch_sales()', 2),
    ('public.get_branch_leaderboard(uuid,date)', 2),
    ('public.get_ps_dashboard(date)', 2),
    ('public.history_ps_match(uuid,uuid,text)', 3),
    ('public.import_sales_history(uuid,text,text,jsonb)', 1),
    ('public.is_active_ps_for_branch(uuid)', 1),
    ('public.push_pace_report(date)', 2),
    ('public.save_central_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric)', 1),
    ('public.save_ps_sale(text,text,date,jsonb,uuid,text)', 4),
    ('public.save_ps_walkins(date,integer)', 1),
    ('public.save_sale_extras(uuid,text,text,jsonb)', 2),
    ('public.save_sale_with_delivery(text,text,date,jsonb,uuid,text,text,text,jsonb,boolean,text,numeric)', 2),
    ('public.unified_import_capabilities()', 1)
  ) AS x(signature, expected_count)
  LOOP
    SELECT pg_get_functiondef(to_regprocedure(r.signature)) INTO old_def;
    IF old_def IS NULL THEN RAISE EXCEPTION 'AE migration missing function %', r.signature; END IF;
    actual_count := (length(old_def) - length(replace(old_def, '''ps''', ''))) / 4;
    IF actual_count <> r.expected_count THEN
      RAISE EXCEPTION 'AE migration drift: % expected % PS literals, found %',r.signature,r.expected_count,actual_count;
    END IF;
    new_def := regexp_replace(old_def, role_pattern || $rx$\s+((?:not\s+)?in)\s*\(\s*'ps'\s*,$rx$, $re$\1 \2 ('ps','ae',$re$, 'gi');
    new_def := regexp_replace(new_def, role_pattern || $rx$\s+is\s+distinct\s+from\s+'ps'$rx$, $re$(\1 IS DISTINCT FROM 'ps' AND \1 IS DISTINCT FROM 'ae')$re$, 'gi');
    new_def := regexp_replace(new_def, role_pattern || $rx$\s*(?:<>|!=)\s*'ps'$rx$, $re$\1 NOT IN ('ps','ae')$re$, 'gi');
    new_def := regexp_replace(new_def, role_pattern || $rx$\s*=\s*'ps'$rx$, $re$\1 IN ('ps','ae')$re$, 'gi');
    IF new_def = old_def
       OR (length(new_def) - length(replace(new_def, '''ae''', ''))) / 4 <> r.expected_count THEN
      RAISE EXCEPTION 'AE migration unhandled predicate in %', r.signature;
    END IF;
    EXECUTE new_def;
  END LOOP;
END
$ae_review$;

-- Keep each policy's existing action and grantees; extend only PS membership.
ALTER POLICY profiles_read_self_admin_or_manager ON public.profiles
  USING (id = (SELECT auth.uid()) OR is_dealer_admin(dealer_id)
    OR (role IN ('ps','ae') AND branch_id IS NOT NULL AND can_manage_branch(branch_id)));

ALTER POLICY central_promotion_branch_matches_read ON public.central_promotion_branch_matches
  USING (is_dealer_member(dealer_id) AND can_access_branch(branch_id)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.active
      AND p.role IN ('ps','ae','manager','district_manager','admin')));

ALTER POLICY reviewed_promotions_read ON public.reviewed_promotions
  USING (is_dealer_member(dealer_id) AND can_access_branch(branch_id)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.active
      AND p.role IN ('ps','ae','manager','district_manager','admin')));

-- Explicit outer-table qualifiers also correct the audited self-comparisons.
-- The target profile must belong to the exact target dealer AND branch.
ALTER POLICY ps_monthly_targets_insert ON public.ps_monthly_targets
  WITH CHECK (is_dealer_member(dealer_id) AND can_manage_branch(branch_id)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ps_monthly_targets.ps_id
      AND p.dealer_id = ps_monthly_targets.dealer_id AND p.branch_id = ps_monthly_targets.branch_id
      AND p.role IN ('ps','ae') AND p.active));
ALTER POLICY ps_monthly_targets_update ON public.ps_monthly_targets
  USING (is_dealer_member(dealer_id) AND can_manage_branch(branch_id))
  WITH CHECK (is_dealer_member(dealer_id) AND can_manage_branch(branch_id)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ps_monthly_targets.ps_id
      AND p.dealer_id = ps_monthly_targets.dealer_id AND p.branch_id = ps_monthly_targets.branch_id
      AND p.role IN ('ps','ae') AND p.active));

-- Invitation mapping is separate from authorization; AE never gets PTG via invitation.
ALTER TABLE public.unified_invitation_drafts
  DROP CONSTRAINT unified_invitation_drafts_sales_role_check,
  DROP CONSTRAINT unified_invitation_drafts_job_title_check,
  DROP CONSTRAINT unified_ps_fields,
  DROP CONSTRAINT unified_title_sales_role,
  DROP CONSTRAINT unified_ptg_eligibility,
  ADD CONSTRAINT unified_invitation_drafts_sales_role_check CHECK (sales_role IN ('ps','ae','manager','district_manager','inventory_controller','stock_custodian')),
  ADD CONSTRAINT unified_invitation_drafts_job_title_check CHECK (job_title IN ('PRODUCT_SPECIALIST','ACCOUNT_EXECUTIVE','TEAM_LEADER','BRANCH_MANAGER','DISTRICT_MANAGER','INVENTORY_CONTROLLER','STOCK_CUSTODIAN')),
  ADD CONSTRAINT unified_ps_fields CHECK (sales_role NOT IN ('ps','ae') OR
    (nullif(btrim(coalesce(assigned_brand,'')),'') IS NOT NULL AND nullif(btrim(coalesce(salesperson_code,'')),'') IS NOT NULL)),
  ADD CONSTRAINT unified_title_sales_role CHECK (
    (job_title IN ('PRODUCT_SPECIALIST','TEAM_LEADER') AND sales_role='ps')
    OR (job_title='ACCOUNT_EXECUTIVE' AND sales_role='ae')
    OR (job_title='BRANCH_MANAGER' AND sales_role='manager')
    OR (job_title='DISTRICT_MANAGER' AND sales_role='district_manager')
    OR (job_title='INVENTORY_CONTROLLER' AND sales_role='inventory_controller')
    OR (job_title='STOCK_CUSTODIAN' AND sales_role='stock_custodian')),
  ADD CONSTRAINT unified_ptg_eligibility CHECK (
    (job_title IN ('PRODUCT_SPECIALIST','ACCOUNT_EXECUTIVE','INVENTORY_CONTROLLER','STOCK_CUSTODIAN') AND ptg_role IS NULL)
    OR (job_title='TEAM_LEADER' AND (ptg_role IS NULL OR ptg_role='TEAM_LEADER'))
    OR (job_title='BRANCH_MANAGER' AND (ptg_role IS NULL OR ptg_role IN ('BRANCH_MANAGER','BRANCH_ADMIN')))
    OR (job_title='DISTRICT_MANAGER' AND ptg_role IS NULL));

-- Intentionally roll back in this review script. A separately tested forward
-- migration must be generated from a representative development database.
ROLLBACK;
