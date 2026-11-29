# Codex review brief: ADO-652 (hide unpublished executive orders from the public API)

Run `git status` and `git log -3 --oneline` first; stop and say so if you cannot see this repo's working tree.

## Goal

The anon read policy on `executive_orders` ("Allow public read", `USING (true)`) returns every row, including
`is_public = false` orders: imports the Claude agent has not enriched yet, and orders held back for admin review.
The site already filters `is_public=eq.true`, but anyone with the public anon key can read a draft through the REST
API. Pardons and SCOTUS already gate anon reads on `is_public`; this card does the same for EOs.

## Acceptance criteria

1. The anon SELECT policy on `executive_orders` only returns `is_public = true` rows; the admin dashboard (service role) still sees every row.
2. The site's EO pages and lists still load on TEST (anon REST counts match the `is_public = true` count).
3. The `political_entries` archived question is answered (report only, no change in this card).
4. Idempotent migration, reviewed.

## Review range

`6e3409b..HEAD` (one commit on the worktree branch; base is the `test` tip).

## Files changed

- `migrations/146_eo_anon_read_public_only.sql`: new. One transaction: drop `"Allow public read"` (and PROD's old
  `"Public can read all executive orders"`, which migration 144 already dropped, plus the new name for idempotency),
  create `executive_orders_anon_select` FOR SELECT TO anon, authenticated USING (is_public = true), then a guard that
  raises if RLS is off or any other permissive SELECT/ALL policy covers anon, authenticated or public. A verify SELECT follows COMMIT.
- `config/supabase-config-node.js`: `supabaseRequest()` now uses the service key for every method when it is set
  (before: service key for writes, anon key for GETs).
- `scripts/tests/eo-anon-read-pglite.test.mjs`: new PGlite test (10 cases).
- `scripts/tests/fixtures/pglite.mjs`: the `as(db, role, sql)` helper moved here from `advisor-cleanup-pglite.test.mjs`.
- `scripts/tests/advisor-cleanup-pglite.test.mjs`: imports the shared `as()`.
- `package.json`: `qa:eo-anon-read`, added to `qa:smoke`.

## Design decisions and why

- **Same roles as before (anon, authenticated).** Only the filter changes. Nothing in the app logs users in
  (the admin uses service-role edge functions), so dropping `authenticated` would change nothing today and widen the diff.
- **Policy name `executive_orders_anon_select`** follows `pardons_anon_select` / `scotus_cases_anon_select`.
- **Guard instead of trusting the drop list.** Permissive policies are OR'ed, so any leftover read policy would undo
  the fix silently. The guard aborts the transaction instead, and the test proves nothing changed.
- **Service key for reads in `supabase-config-node.js`.** `scripts/executive-orders-tracker-supabase.js` (the daily
  EO import, `.github/workflows/executive-orders-tracker.yml`) checks "already saved?" with `orderExists()` through a
  GET. New imports land with `is_public = false` (column default since migration 092) until the agent enriches them.
  After the policy change an anon GET no longer sees them, so a re-run inside the 3-day lookback would insert the same
  order again. PROD has no unique constraint on `order_number` (TEST does), so on PROD that would be a silent duplicate.
  Every importer of this helper is a server-side Node script; the workflow sets `SUPABASE_SERVICE_ROLE_KEY` on that step.
  Without a service key, reads fall back to anon as before, and the POST fails anyway (anon has no insert policy).

## Verified

- Read-only, TEST and PROD (November 29, 2026): policies identical on both (`Allow public read` USING true for
  anon+authenticated; `service role full access`). RLS enabled. Views `dashboard_stats`, `recent_executive_orders`
  (and PROD `high_severity_entries`, `recent_political_entries`) give anon/authenticated no SELECT. Functions that
  mention the table are triggers, or SECURITY DEFINER that anon cannot execute. Rows: TEST 224 (217 public, 7 hidden),
  PROD 289 (all public). PROD has 0 duplicate and 0 null `order_number`.
- Anon readers in code all filter `is_public=eq.true`: `src/lib/api.ts`, `src/lib/filters.ts`, `src/lib/timeline.ts`,
  `netlify/edge-functions/og-tags.ts`, `netlify/edge-functions/_shared/og-card-props.mjs`. Admin edge functions
  (`admin-executive-orders`, `admin-update-executive-orders`, `admin-stats`, `admin-fronts`) and
  `scripts/monitoring/alert-needs-review.js` use the service key. The EO agent prompt
  (`docs/features/eo-claude-agent/prompt-v1.md`) uses the service key.
- PGlite: bug reproduced before; after: anon/authenticated see 20 of 30, hidden id returns []; site reads unchanged;
  service_role sees all and the dedupe lookup finds a hidden order; publish/unpublish flips anon visibility; anon still
  cannot write; re-run no-op; PROD's old TO public policy is dropped; an unknown read policy or RLS off aborts with nothing changed.
- `supabaseRequest()` key choice checked with a stubbed `https.request` (no network): GET and POST send the service
  key when set, the anon key when not.
- `qa:smoke` passes, except `qa:integration` and `qa:concurrency`, which were not run because they write to the TEST database.

## Risks to probe

1. Any anon or authenticated reader of `executive_orders` I missed that needs hidden rows (scripts, workflows, edge
   functions, Netlify functions, `public/*.html`). Known and accepted: `public/admin.html` `fetchStatsDirect()` fallback
   (only used when the `admin-stats` edge function fails) reads with the anon key and will now count public EOs only,
   the same as it already does for pardons and SCOTUS.
2. Does the guard's predicate catch every policy shape that could still let the public read (e.g. roles `{public}`,
   `cmd = 'ALL'`)? Does it wrongly catch `service role full access`?
3. Is the migration safe to re-run on both TEST and PROD, and does it leave no window where anon reads are open or closed by mistake?
4. Does the `supabase-config-node.js` change break any importer that relied on anon reads
   (`wipe-executive-orders.js`, `test-spicy-complete.js`, `rerun-first-50-eos.js`, `migrate-categories-to-consolidated.js`, `batch/`)?
5. Deploy order: the config change must reach `main` before migration 146 is applied to PROD. Is that stated clearly enough in the header?

Please rank findings P1/P2/P3 with file:line.
