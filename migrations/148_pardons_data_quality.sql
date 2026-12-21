-- ============================================================================
-- Migration 148: pardons data quality (ADO-263)
-- ============================================================================
-- WHY: three cosmetic problems in the DOJ data.
--   1. DOJ lists companies in the same table as people, so 10 companies were
--      stored as recipient_type 'person' (HDR Global Trading Limited, the BitMEX
--      parent; Ozy Media, Inc.; 7 trucking/diesel companies from July 3, 2026;
--      Power Performance Enterprises, Inc from December 2, 2026, PROD only).
--   2. conviction_district came in several shapes for the same court
--      ("Southern Florida" and "Southern District of Florida"), and multi-court
--      rows lost their line breaks ("...Tennessee2. Eastern District...").
--   3. The Jan 6 group card's slug is 145 characters long.
--
-- WHAT:
--   A) recipient_type may now be 'organization'. A company is shaped like a
--      person (no recipient_count / recipient_criteria), so the
--      pardons_group_fields_chk rule treats the two the same.
--   B) pardons_due_for_recheck() keeps rechecking companies for post-pardon
--      news, exactly as it did while they were typed 'person' (a company can be
--      charged again). Only the type test changes; the rest is migration 132.
--   C) New slugs are capped at 80 characters: whole words, then a short hash
--      so two long names that start the same way still get different slugs. Existing
--      slugs are NOT changed: the site links pardons by id (/pardons/<id>), so
--      a slug is internal only (admin name sort, the uq_pardons_action index),
--      and the Jan 6 card keeps its slug.
--   D) The 10 companies become 'organization'. Matched on the DOJ source_key AND
--      the name, so TEST and PROD (different ids, same DOJ keys) get the same fix.
--   E) Each old district spelling is replaced with the court's own name. The
--      list is every value on PROD and TEST on November 29, 2026 (PROD again on
--      December 21, 2026) that needed a fix, with the output of scripts/lib/pardon-fields.js (the scraper uses
--      the same code for new rows; a test checks the two agree). "N/A" (Tina
--      Peters, a state case) and "---" (Stephen Michael Ames) become empty.
--   D and E leave updated_at alone: they are spelling fixes, not record edits,
--   and updated_at is the date on each pardon's share card.
--
-- APPLY: first run `npm run pardons:preflight-148 -- test` (or prod). It is
-- read-only and must PASS: it lists any district or company the lists below
-- miss. Then paste the whole file into the Supabase SQL Editor, TEST first,
-- then PROD. Apply it BEFORE the ADO-263 scraper code reaches that
-- environment's branch: the new scraper writes 'organization', which the old
-- CHECK refuses (the run then fails with an insert_failed row in the admin
-- Failures tab naming migration 148, so nothing is lost silently).
-- Safe to run again: every step only touches rows that still need it.
-- One transaction; if anything errors, run ROLLBACK; alone before retrying.
-- EXPECT (last statement): organizations = 10 (TEST 9), people_with_company_names = 0,
--   districts_not_court_names = 0, recheck_includes_organizations = true,
--   longest_slug = 145 (the Jan 6 card, unchanged).
-- ROLLBACK (manual): UPDATE public.pardons SET recipient_type = 'person'
--   WHERE recipient_type = 'organization'; then re-add migration 056's two
--   CHECKs and migration 132's function. District spellings are not restored.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- PART A: allow recipient_type 'organization'
-- ----------------------------------------------------------------------------
ALTER TABLE public.pardons DROP CONSTRAINT IF EXISTS pardons_recipient_type_check;
ALTER TABLE public.pardons ADD CONSTRAINT pardons_recipient_type_check
  CHECK (recipient_type IN ('person', 'group', 'organization'));

ALTER TABLE public.pardons DROP CONSTRAINT IF EXISTS pardons_group_fields_chk;
ALTER TABLE public.pardons ADD CONSTRAINT pardons_group_fields_chk CHECK (
  (recipient_type IN ('person', 'organization')
      AND recipient_count IS NULL
      AND (recipient_criteria IS NULL OR length(trim(recipient_criteria)) = 0))
  OR (recipient_type = 'group'
      AND recipient_count IS NOT NULL AND recipient_count > 0
      AND recipient_criteria IS NOT NULL AND length(trim(recipient_criteria)) > 0)
);

COMMENT ON COLUMN public.pardons.recipient_type IS
  'person, group (a mass pardon card) or organization (a company, ADO-263). Organizations are shaped like people: no recipient_count or recipient_criteria.';

-- ----------------------------------------------------------------------------
-- PART B: the post-pardon recheck keeps companies (migration 132, one change:
-- recipient_type IN ('person', 'organization'))
-- ----------------------------------------------------------------------------
-- Same signature and output as migration 132, so CREATE OR REPLACE keeps its grants.
CREATE OR REPLACE FUNCTION public.pardons_due_for_recheck(
  p_limit INTEGER DEFAULT 10
)
RETURNS TABLE (
  id                     BIGINT,
  recipient_name         TEXT,
  pardon_date            DATE,
  clemency_type          TEXT,
  conviction_district    TEXT,
  case_number            TEXT,
  offense_raw            TEXT,
  post_pardon_status     TEXT,
  post_pardon_notes      TEXT,
  source_urls            JSONB,
  post_pardon_checked_at TIMESTAMPTZ,
  pool_size              INTEGER
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT p.id,
         p.recipient_name,
         p.pardon_date,
         p.clemency_type,
         p.conviction_district,
         p.case_number,
         p.offense_raw,
         p.post_pardon_status,
         p.post_pardon_notes,
         p.source_urls,
         p.post_pardon_checked_at,
         COUNT(*) OVER ()::integer
    FROM public.pardons p
   WHERE p.is_public
     AND p.enriched_at IS NOT NULL
     AND p.recipient_type IN ('person', 'organization')
     AND p.id <> 3
     AND (p.post_pardon_checked_at IS NULL
          OR p.post_pardon_checked_at < NOW() - CASE
               WHEN p.pardon_date >= CURRENT_DATE - 180 THEN INTERVAL '14 days'
               -- Jan 6 recipients stay on the fast tier: the highest re-offense risk
               -- (ADO-524 AC 2). Keyed on the enrichment's own Jan 6 markers, not the
               -- pardon date (Jan 6 people were pardoned on several dates, and other
               -- people on January 20, 2025).
               WHEN p.primary_connection_type = 'jan6_defendant'
                 OR p.crime_category = 'jan6'
                 -- backstop when enrichment classified the connection differently:
                 -- the proclamation date plus a Capitol offense
                 OR (p.pardon_date = DATE '2025-01-20'
                     AND COALESCE(p.offense_raw, '') ~* '(capitol|january 6)') THEN INTERVAL '14 days'
               ELSE INTERVAL '60 days'
             END)
   ORDER BY p.post_pardon_checked_at ASC NULLS FIRST, p.id
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 10);
$$;

COMMENT ON FUNCTION public.pardons_due_for_recheck(INTEGER) IS
  'ADO-524: post-pardon recheck rotation for the pardons agent (prompt v1.4 Step 6.5). Public, enriched person and organization pardons (organizations since ADO-263; not id 3, no group cards) whose post_pardon_checked_at is NULL or older than 14 days (pardoned within 180 days, or a Jan 6 recipient: primary_connection_type jan6_defendant, crime_category jan6, or pardoned January 20, 2025 with a Capitol / January 6 offense) or 60 days (otherwise). Never-checked first, then oldest check, then id; 1-10 rows; pool_size = due rows before LIMIT. service_role only.';

-- ----------------------------------------------------------------------------
-- PART C: new slugs are at most 80 characters (existing slugs unchanged)
-- ----------------------------------------------------------------------------
-- The trigger still fires only on INSERT with no slug (migration 056).
CREATE OR REPLACE FUNCTION public.pardons_set_recipient_slug()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  slug TEXT := lower(regexp_replace(
    regexp_replace(NEW.recipient_name, '[^a-zA-Z0-9\s-]', '', 'g'),
    '\s+', '-', 'g'
  ));
BEGIN
  IF length(slug) > 80 THEN
    -- whole words up to 72 characters, then 7 characters of the full slug's hash, so two
    -- long names that start alike still differ (uq_pardons_action includes the slug)
    slug := regexp_replace(left(slug, 72), '-[^-]*$', '') || '-' || left(md5(slug), 7);
  END IF;
  NEW.recipient_slug := slug;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- PARTS D and E: fix existing rows, leaving updated_at alone
-- ----------------------------------------------------------------------------
ALTER TABLE public.pardons DISABLE TRIGGER trg_pardons_set_updated_at;

-- D) companies: DOJ source_key + name (the same on TEST and PROD)
UPDATE public.pardons p
   SET recipient_type = 'organization'
  FROM (VALUES
    ('8a0f9dfada56e53a', 'HDR Global Trading Limited'),
    ('1ff3ff5cb60339ed', 'Ozy Media, Inc.'),
    ('c3c3aeb66e0765b3', 'Elite Diesel Service, Inc.'),
    ('69e321748183f110', 'Clancy Logistics Inc.'),
    ('e625f2a08ca3f90e', 'Accurate Truck Service LLC'),
    ('f0fc3fe02e87eb49', 'Diesel Freak LLC'),
    ('e02325d493132076', 'Griffin Transportation Inc.'),
    ('76f742402c4b1187', 'Custom Auto of Rexburg LLC'),
    ('a682ceed4ef5bed3', 'GDP Tuning LLC'),
    ('a43c747dff2b9a1d', 'Power Performance Enterprises, Inc')
  ) AS company(source_key, recipient_name)
 WHERE p.source_system = 'doj_opa'
   AND p.source_key = company.source_key
   AND p.recipient_name = company.recipient_name
   AND p.recipient_type = 'person';

-- E) districts: old spelling -> court name
UPDATE public.pardons p
   SET conviction_district = fix.court_name
  FROM (VALUES
    ('---',                                                                                   NULL),
    ('1. Middle District of Tennessee2. Eastern District of Michigan',                        '1. Middle District of Tennessee; 2. Eastern District of Michigan'),
    ('1. Middle District of Tennessee2. Eastern District of Michigan3. District of Columbia', '1. Middle District of Tennessee; 2. Eastern District of Michigan; 3. District of Columbia'),
    ('1. Southern District of New York2. District of Minnesota',                              '1. Southern District of New York; 2. District of Minnesota'),
    ('1. and 2. Eastern Arkansas3. Western Missouri',                                         '1. and 2. Eastern District of Arkansas; 3. Western District of Missouri'),
    ('Alaska',                                                                                'District of Alaska'),
    ('Army',                                                                                  'U.S. Army court-martial'),
    ('Central California',                                                                    'Central District of California'),
    ('Colorado',                                                                              'District of Colorado'),
    ('Connecticut',                                                                           'District of Connecticut'),
    ('Eastern New York',                                                                      'Eastern District of New York'),
    ('Eastern Texas',                                                                         'Eastern District of Texas'),
    ('Hawaii',                                                                                'District of Hawaii'),
    ('Kansas',                                                                                'District of Kansas'),
    ('Maryland',                                                                              'District of Maryland'),
    ('Middle District of Tennessee _',                                                        'Middle District of Tennessee'),
    ('Middle Tennessee',                                                                      'Middle District of Tennessee'),
    ('N/A',                                                                                   NULL),
    ('New Jersey',                                                                            'District of New Jersey'),
    ('Northern Georgia',                                                                      'Northern District of Georgia'),
    ('Northern Illinois',                                                                     'Northern District of Illinois'),
    ('Northern Iowa',                                                                         'Northern District of Iowa'),
    ('Northern Texas',                                                                        'Northern District of Texas'),
    ('Puerto Rico',                                                                           'District of Puerto Rico'),
    ('Southern California',                                                                   'Southern District of California'),
    ('Southern Florida',                                                                      'Southern District of Florida'),
    ('Southern Georgia',                                                                      'Southern District of Georgia'),
    ('Southern New York',                                                                     'Southern District of New York'),
    ('Southern Ohio',                                                                         'Southern District of Ohio'),
    ('Southern Texas',                                                                        'Southern District of Texas'),
    ('Utah',                                                                                  'District of Utah'),
    ('Western Arkansas',                                                                      'Western District of Arkansas'),
    ('Western Pennsylvania',                                                                  'Western District of Pennsylvania'),
    ('Western Texas',                                                                         'Western District of Texas'),
    ('Western Washington',                                                                    'Western District of Washington'),
    ('Wyoming',                                                                               'District of Wyoming')
  ) AS fix(old_spelling, court_name)
 WHERE p.conviction_district = fix.old_spelling;

ALTER TABLE public.pardons ENABLE TRIGGER trg_pardons_set_updated_at;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Read-only check: see EXPECT at the top. people_with_company_names uses the
-- company-name pattern of scripts/lib/pardon-fields.js. districts_not_court_names
-- checks every court of a row separately (split on ";"): each must be an optional
-- list label ("1." or "1. and 2.") plus a court name with no digits in it, so a
-- list that was never split ("1. Eastern Texas 2. District of ...") is counted.
SELECT
  (SELECT count(*) FROM public.pardons WHERE recipient_type = 'organization')::int AS organizations,
  (SELECT count(*) FROM public.pardons
    WHERE recipient_type = 'person'
      AND trim(recipient_name) ~* '(^|[\s,])(inc|incorporated|llc|ltd|limited|corp|corporation|company|lp|llp|plc|pllc)\.?$')::int AS people_with_company_names,
  (SELECT count(DISTINCT p.id)
     FROM public.pardons p,
          regexp_split_to_table(p.conviction_district, ';') AS court(item)
    WHERE trim(court.item) !~ '^([0-9]+\.(\s*(,|and|&)\s*[0-9]+\.)*\s+)?(((Northern|Southern|Eastern|Western|Central|Middle) )?District of (the )?[A-Z][A-Za-z .]*|U\.S\. [A-Za-z ]+ court-martial)$'
  )::int                                                                       AS districts_not_court_names,
  pg_get_functiondef('public.pardons_due_for_recheck(integer)'::regprocedure)
    LIKE '%''person'', ''organization''%'                                      AS recheck_includes_organizations,
  (SELECT max(length(recipient_slug)) FROM public.pardons)                     AS longest_slug;
