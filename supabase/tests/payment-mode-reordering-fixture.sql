DO $$
BEGIN
  IF current_database() <> 'payment_mode_reordering_test' THEN
    RAISE EXCEPTION 'Disposable payment mode test database required.';
  END IF;
END;
$$;

DO $$
BEGIN
  CREATE ROLE anon NOLOGIN;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END;
$$;

DO $$
BEGIN
  CREATE ROLE authenticated NOLOGIN;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END;
$$;

CREATE SCHEMA auth;
CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE TABLE public.dealers (
  id uuid PRIMARY KEY
);

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  dealer_id uuid NOT NULL REFERENCES public.dealers(id),
  role text NOT NULL,
  active boolean NOT NULL
);

CREATE TABLE public.payment_modes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dealer_id uuid NOT NULL REFERENCES public.dealers(id),
  name text NOT NULL,
  position integer DEFAULT 0
);

CREATE TABLE public.sales (
  id uuid PRIMARY KEY,
  dealer_id uuid NOT NULL REFERENCES public.dealers(id),
  payment_mode text NOT NULL
);

INSERT INTO public.dealers (id) VALUES
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');

INSERT INTO public.profiles (id, dealer_id, role, active) VALUES
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000001', 'admin', true),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000001', 'manager', true),
  ('00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000001', 'admin', false);

INSERT INTO public.payment_modes (id, dealer_id, name, position) VALUES
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000001', 'Cash', 1),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000001', 'Card', 2),
  ('00000000-0000-0000-0000-000000000103', '00000000-0000-0000-0000-000000000001', 'Online', 3),
  ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000002', 'Other org mode', 1);

INSERT INTO public.sales (id, dealer_id, payment_mode) VALUES
  ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000001', 'Cash');

GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
