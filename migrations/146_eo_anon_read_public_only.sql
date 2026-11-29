-- ============================================================================
-- 146: the public API only returns published executive orders (ADO-652)
-- WHY: the anon read policy on executive_orders ("Allow public read",
--   USING (true)) returns every row, including is_public = false: orders the
--   import has not enriched yet, or that are held back for admin review. The
--   site filters is_public=eq.true, so nothing shows there, but anyone with
--   the public anon key could read a draft through the REST API before Josh
--   approves it. pardons and scotus_cases already gate anon on is_public
--   (migration 061 and the SCOTUS migrations); this gives EOs the same rule.
-- EVIDENCE (read-only, TEST and PROD, November 29, 2026):
--   - Policies are the same on both: "Allow public read" (SELECT, anon +
--     authenticated, USING true) and "service role full access" (ALL,
--     service_role). Migration 144 already dropped PROD's duplicate
--     "Public can read all executive orders".
--   - No view or function hands executive_orders to anon: dashboard_stats and
--     recent_executive_orders exist but anon and authenticated have no SELECT
--     on them; the functions that mention the table are triggers or
--     SECURITY DEFINER functions anon cannot execute.
--   - Rows: TEST 224 (217 public, 7 hidden), PROD 289 (289 public).
--   - Readers using the anon key all ask for is_public=eq.true already
--     (src/lib/api.ts, filters.ts, timeline.ts, netlify og-tags). The admin
--     dashboard reads through service-role edge functions. The EO import
--     (scripts/executive-orders-tracker-supabase.js) read through the anon
--     key; the same change (ADO-652) moves its reads to the service key, so
--     it keeps seeing unpublished orders and does not insert them twice.
-- FIX, one transaction: replace the policy with one that only passes
--   is_public = true rows, same roles as before (anon, authenticated). A
--   guard stops the migration if any other policy would still let anon or
--   authenticated read the table (permissive policies are OR'ed together).
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then
--   PROD), or the CLI v3: db query --remote=<ref> --yes -f <this file>.
--   Apply this change's config/supabase-config-node.js to the branch the EO
--   tracker runs from FIRST (PROD: main), or the next import can save a
--   second copy of an order it imported in the last 3 days and that is not
--   public yet. Idempotent: a re-run drops and recreates the same policy.
-- EXPECT: last result, one row: policyname = executive_orders_anon_select,
--   roles = {anon,authenticated}, qual = (is_public = true). public_rows /
--   hidden_rows on November 29, 2026: TEST 217 / 7, PROD 289 / 0.
-- ROLLBACK: BEGIN;
--   DROP POLICY IF EXISTS "executive_orders_anon_select" ON public.executive_orders;
--   CREATE POLICY "Allow public read" ON public.executive_orders
--     FOR SELECT TO anon, authenticated USING (true);
--   COMMIT;
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS "Allow public read" ON public.executive_orders;
DROP POLICY IF EXISTS "Public can read all executive orders" ON public.executive_orders;
DROP POLICY IF EXISTS "executive_orders_anon_select" ON public.executive_orders;

-- Anon can only see published executive orders (hides drafts and orders held for review).
CREATE POLICY "executive_orders_anon_select" ON public.executive_orders
  FOR SELECT TO anon, authenticated
  USING (is_public = true);

DO $$
DECLARE
  leftover text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.executive_orders'::regclass) THEN
    RAISE EXCEPTION 'ADO-652: row level security is off on executive_orders, so no policy applies';
  END IF;

  SELECT string_agg(policyname, ', ') INTO leftover
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'executive_orders'
     AND policyname <> 'executive_orders_anon_select'
     AND permissive = 'PERMISSIVE'
     AND cmd IN ('SELECT', 'ALL')
     AND roles && ARRAY['anon', 'authenticated', 'public']::name[];
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'ADO-652: other policies still let the public read executive_orders: %', leftover;
  END IF;
END $$;

COMMIT;

-- Verify (read-only). The guard above already proved RLS is on and no other policy lets the public read.
SELECT p.policyname,
       p.roles::text AS roles,
       p.qual,
       (SELECT count(*)::int FROM public.executive_orders WHERE is_public) AS public_rows,
       (SELECT count(*)::int FROM public.executive_orders WHERE NOT is_public) AS hidden_rows
  FROM pg_policies p
 WHERE p.schemaname = 'public' AND p.tablename = 'executive_orders'
   AND p.policyname = 'executive_orders_anon_select';
