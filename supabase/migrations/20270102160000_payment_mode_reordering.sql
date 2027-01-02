CREATE OR REPLACE FUNCTION public.assign_payment_mode_position()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_position integer;
  v_unpositioned_count integer;
BEGIN
  PERFORM 1
  FROM public.dealers AS d
  WHERE d.id = NEW.dealer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found.';
  END IF;

  SELECT count(*)
  INTO v_unpositioned_count
  FROM public.payment_modes AS pm
  WHERE pm.dealer_id = NEW.dealer_id
    AND pm.position IS NULL;

  IF v_unpositioned_count > 0 THEN
    WITH ordered_modes AS (
      SELECT pm.id,
             row_number() OVER (ORDER BY pm.position NULLS LAST, pm.name, pm.id)::integer AS next_position
      FROM public.payment_modes AS pm
      WHERE pm.dealer_id = NEW.dealer_id
    )
    UPDATE public.payment_modes AS pm
    SET position = ordered_modes.next_position
    FROM ordered_modes
    WHERE pm.id = ordered_modes.id;
  END IF;

  SELECT COALESCE(MAX(pm.position), 0) + 1
  INTO v_position
  FROM public.payment_modes AS pm
  WHERE pm.dealer_id = NEW.dealer_id;

  NEW.position := v_position;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_payment_mode_position() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS payment_modes_assign_position ON public.payment_modes;
CREATE TRIGGER payment_modes_assign_position
BEFORE INSERT ON public.payment_modes
FOR EACH ROW
EXECUTE FUNCTION public.assign_payment_mode_position();

CREATE OR REPLACE FUNCTION public.reorder_payment_modes(p_mode_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_dealer_id uuid;
  v_mode_count integer;
BEGIN
  SELECT p.dealer_id
  INTO v_dealer_id
  FROM public.profiles AS p
  WHERE p.id = auth.uid()
    AND p.active IS TRUE
    AND p.role = 'admin'
  FOR SHARE;

  IF v_dealer_id IS NULL THEN
    RAISE EXCEPTION 'Only active organization administrators can reorder payment modes.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.dealers AS d
  WHERE d.id = v_dealer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found.';
  END IF;

  PERFORM pm.id
  FROM public.payment_modes AS pm
  WHERE pm.dealer_id = v_dealer_id
  ORDER BY pm.id
  FOR UPDATE;

  SELECT count(*)
  INTO v_mode_count
  FROM public.payment_modes AS pm
  WHERE pm.dealer_id = v_dealer_id;

  IF p_mode_ids IS NULL
     OR cardinality(p_mode_ids) <> v_mode_count
     OR (SELECT count(DISTINCT submitted.id)
         FROM unnest(p_mode_ids) AS submitted(id)) <> cardinality(p_mode_ids)
     OR EXISTS (
       SELECT 1
       FROM unnest(p_mode_ids) AS submitted(id)
       WHERE submitted.id IS NULL
          OR NOT EXISTS (
            SELECT 1
            FROM public.payment_modes AS pm
            WHERE pm.id = submitted.id
              AND pm.dealer_id = v_dealer_id
          )
     )
  THEN
    RAISE EXCEPTION 'Payment mode order must include every organization mode exactly once.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.payment_modes AS pm
  SET position = submitted.ordinality::integer
  FROM unnest(p_mode_ids) WITH ORDINALITY AS submitted(id, ordinality)
  WHERE pm.id = submitted.id
    AND pm.dealer_id = v_dealer_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reorder_payment_modes(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_payment_modes(uuid[]) TO authenticated;
