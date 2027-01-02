SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000011', false);

SELECT public.reorder_payment_modes(ARRAY[
  '00000000-0000-0000-0000-000000000103',
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000102'
]::uuid[]);

RESET ROLE;

DO $$
BEGIN
  IF (SELECT array_agg(id ORDER BY position) FROM public.payment_modes
      WHERE dealer_id = '00000000-0000-0000-0000-000000000001')
     <> ARRAY[
       '00000000-0000-0000-0000-000000000103'::uuid,
       '00000000-0000-0000-0000-000000000101'::uuid,
       '00000000-0000-0000-0000-000000000102'::uuid
     ] THEN
    RAISE EXCEPTION 'Requested payment mode order was not saved.';
  END IF;

  IF (SELECT position FROM public.payment_modes
      WHERE id = '00000000-0000-0000-0000-000000000201') <> 1 THEN
    RAISE EXCEPTION 'Reordering changed another organization.';
  END IF;
END;
$$;

UPDATE public.payment_modes
SET position = NULL
WHERE id = '00000000-0000-0000-0000-000000000102';

INSERT INTO public.payment_modes (dealer_id, name)
VALUES ('00000000-0000-0000-0000-000000000001', 'New mode');

DO $$
BEGIN
  IF (SELECT position FROM public.payment_modes
      WHERE dealer_id = '00000000-0000-0000-0000-000000000001'
        AND name = 'New mode') <> 4 THEN
    RAISE EXCEPTION 'New payment mode was not appended.';
  END IF;

  IF (SELECT position FROM public.payment_modes
      WHERE id = '00000000-0000-0000-0000-000000000102') <> 3 THEN
    RAISE EXCEPTION 'Legacy unpositioned mode order was not retained.';
  END IF;

  IF (SELECT name FROM public.payment_modes
      WHERE id = '00000000-0000-0000-0000-000000000101') <> 'Cash'
     OR (SELECT payment_mode FROM public.sales
         WHERE id = '00000000-0000-0000-0000-000000000301') <> 'Cash' THEN
    RAISE EXCEPTION 'Reordering changed a payment mode name or historical sale.';
  END IF;
END;
$$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000012', false);
DO $$
BEGIN
  PERFORM public.reorder_payment_modes(ARRAY[
    '00000000-0000-0000-0000-000000000101',
    '00000000-0000-0000-0000-000000000102',
    '00000000-0000-0000-0000-000000000103',
    '00000000-0000-0000-0000-000000000104'
  ]::uuid[]);
  RAISE EXCEPTION 'A non-administrator reordered payment modes.';
EXCEPTION WHEN SQLSTATE '42501' THEN
  NULL;
END;
$$;
RESET ROLE;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000013', false);
DO $$
BEGIN
  PERFORM public.reorder_payment_modes(ARRAY[
    '00000000-0000-0000-0000-000000000101',
    '00000000-0000-0000-0000-000000000102',
    '00000000-0000-0000-0000-000000000103',
    '00000000-0000-0000-0000-000000000104'
  ]::uuid[]);
  RAISE EXCEPTION 'An inactive administrator reordered payment modes.';
EXCEPTION WHEN SQLSTATE '42501' THEN
  NULL;
END;
$$;
RESET ROLE;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000011', false);
DO $$
BEGIN
  BEGIN
    PERFORM public.reorder_payment_modes(ARRAY[
      '00000000-0000-0000-0000-000000000103',
      '00000000-0000-0000-0000-000000000101',
      '00000000-0000-0000-0000-000000000102'
    ]::uuid[]);
    RAISE EXCEPTION 'An incomplete mode list was accepted.';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.reorder_payment_modes(ARRAY[
      '00000000-0000-0000-0000-000000000103',
      '00000000-0000-0000-0000-000000000101',
      '00000000-0000-0000-0000-000000000102',
      '00000000-0000-0000-0000-000000000102'
    ]::uuid[]);
    RAISE EXCEPTION 'A duplicate mode ID was accepted.';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.reorder_payment_modes(ARRAY[
      '00000000-0000-0000-0000-000000000103',
      '00000000-0000-0000-0000-000000000101',
      '00000000-0000-0000-0000-000000000102',
      '00000000-0000-0000-0000-000000000201'
    ]::uuid[]);
    RAISE EXCEPTION 'A mode from another organization was accepted.';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT array_agg(id ORDER BY position) FROM public.payment_modes
      WHERE dealer_id = '00000000-0000-0000-0000-000000000001')
     <> ARRAY[
       '00000000-0000-0000-0000-000000000103'::uuid,
       '00000000-0000-0000-0000-000000000101'::uuid,
       '00000000-0000-0000-0000-000000000102'::uuid,
       (SELECT id FROM public.payment_modes WHERE name = 'New mode')
     ] THEN
    RAISE EXCEPTION 'A rejected reorder partially changed the saved arrangement.';
  END IF;
END;
$$;
