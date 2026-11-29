Run `git status` and `git log -3 --oneline` first; stop and say so if you cannot see this repo's working tree.

# Codex review brief: ADO-263 pardons data quality

**Review range:** `e84fa88..HEAD` (the ADO-263 commit is 37046a4; this brief is committed on top).
Read-only review. Report findings ranked **P1 / P2 / P3**, each with `file:line`, what goes wrong, and a fix.

## Goal

A cosmetic bug: three problems in the pardons data that the DOJ scraper brings in.

1. DOJ lists companies in the same table as people, so companies were stored as `recipient_type = 'person'`.
2. `conviction_district` is spelled several ways for the same court ("Southern Florida" and "Southern District of Florida").
   Rows with several courts lost their line breaks ("...Tennessee2. Eastern District...").
3. The Jan 6 group card has a 145-character `recipient_slug`.

## Acceptance criteria

- **AC 1:** companies are no longer typed as people.
  - `'organization'` is added to the CHECK.
  - Every reader of `recipient_type` handles it.
  - Companies stay in the post-pardon recheck, as they are today.
- **AC 2:** `conviction_district` uses one format ("Southern District of Florida" style) for existing rows.
  - New rows are normalized by one shared, tested normalizer.
- **AC 3:** existing slugs are not changed. New slugs are capped at a sensible length.
- **AC 4:** an idempotent migration (`migrations/148_pardons_data_quality.sql`) that is safe on both TEST and PROD, whose rows differ.

## Files changed

- `migrations/148_pardons_data_quality.sql`: CHECK swap, the recheck RPC, the slug trigger, and the data UPDATEs.
- `scripts/lib/pardon-fields.js` (new): `normalizeConvictionDistrict()`, `recipientTypeForName()`, `ORGANIZATION_SUFFIX`.
- `scripts/ingest/doj-pardons-scraper.js`: table rows get their type and district from the new module.
- `supabase/functions/admin-update-pardon/index.ts` and `supabase/functions/pardons-active/index.ts`: the enum accepts `'organization'`.
- `public/admin.html`: the Organization option. It is validated like a person, with no count or criteria.
- `docs/features/pardons-claude-agent/prompt-v1.md`: a note on how to enrich company pardons. The prompt version was not bumped.
- `docs/database/database-schema.md`
- Tests:
  - `scripts/tests/pardon-fields.test.mjs`
  - `scripts/tests/pardons-data-quality-pglite.test.mjs`
  - `package.json` (`qa:pardons-data-quality`, added to `qa:smoke`)

## Design decisions and why

- **Data fixes are explicit lists in the migration**, not a SQL port of the normalizer.
  - Josh approves PROD data changes, so he must be able to read every change.
  - The 34 district pairs are the JS normalizer's output for every distinct value on PROD and TEST on November 29, 2026.
  - `pardon-fields.test.mjs` parses the migration's VALUES list and checks every pair equals `normalizeConvictionDistrict(old)`.
- **Companies are matched on `(source_system, source_key)` plus the exact name.**
  - Ids differ between TEST and PROD; the DOJ source_keys are the same on both.
  - Only rows still typed `'person'` are touched.
- **The normalizer runs in the scraper, not in a DB trigger.**
  - The scraper is the only writer of `conviction_district`: the admin's `ALLOWED_FIELDS` leave it out, and the agent prompt lists it as never-write.
- **Numbered lists keep their numbers** ("1. and 2. Eastern District of Arkansas; 3. Western District of Missouri"). They line up with the numbered `offense_raw`.
- **"N/A" becomes NULL.** It is one row, a state case.
- **`updated_at` is left alone.**
  - The migration disables `trg_pardons_set_updated_at` around the UPDATEs, inside the transaction.
  - `updated_at` is the date on the share card, and these are spelling fixes, not record edits.
- **Slugs: the site links pardons by id** (`/pardons/:id` in `src/App.tsx`). Slugs appear in no URL.
  - Existing slugs are kept.
  - New slugs over 80 characters become whole words up to 72 characters, then `-` and 7 characters of md5, because `uq_pardons_action (recipient_slug, clemency_type, pardon_date)` must stay unique.
- **The recheck RPC** is `CREATE OR REPLACE` with migration 132's body. The only change is `recipient_type IN ('person', 'organization')`. The signature and grants are unchanged.

## What I verified

- **Read-only on PROD and TEST:**
  - Both databases have exactly the same 9 company rows.
  - No person's name matches the company pattern.
  - Both have the constraint names `pardons_recipient_type_check` and `pardons_group_fields_chk`.
  - The live function bodies of `pardons_due_for_recheck` match on both (same md5).
  - No row has `needs_review AND is_public`, so the publish-gate trigger flips nothing.
  - Max slug length is 145 on both.
  - The 34 pairs cover every distinct district on both databases, re-checked just before the commit.
- **PGlite:** applies the real migrations 056, 061 and 132, then 148.
  - Run on PROD-shaped and TEST-shaped rows (different ids).
  - Covers: the final check, which rows change, `updated_at` untouched, the trigger re-enabled, the recheck still returning companies, the CHECKs, slug cap and uniqueness, and a no-op re-run.
- **Tests:** `npm run qa:smoke` passes.
- **Reviews:** `/simplify` (11 fixed) and `/code-review medium`.
  - Fixed (3): slug collision, direction plus a one-court state ("Northern Alaska"), and initials read as a suffix ("John L.P.").

## Please probe specifically

1. **Company-suffix detector false positives on people's names** (`scripts/lib/pardon-fields.js`, `ORGANIZATION_SUFFIX`).
   - Names containing "Inc" or "LLC"-like tokens, "Co.", initials, suffixes after a comma, and all-caps names.
   - A person typed `'organization'` gets the agent's "call it 'it'" copy rule.
   - The SQL copy in migration 148's final check must match the JS pattern; a test asserts the source text is identical.
2. **The 34 explicit district pairs vs district values on PROD or TEST that are not covered.**
   - Can a value slip through between now and apply time? (The scraper keeps inserting until the new code ships.)
   - Does the final check `districts_not_court_names` catch it?
   - Is any mapping wrong as a court name? Examples: "U.S. Army court-martial", "District of Columbia Superior Court" kept, single-district states becoming "District of X".
3. **The CHECK constraint swap being safe on both databases.**
   - `DROP CONSTRAINT IF EXISTS` plus `ADD` uses the names above. What happens if an environment had a differently named CHECK on `recipient_type`? Would the old CHECK remain and still reject `'organization'`?
   - Should the migration look the constraint up in `pg_constraint` instead?
4. **Deploy-order risk: migration 148 must be applied before the scraper code reaches a branch.**
   - The new scraper inserts `'organization'`, which the old CHECK rejects.
   - The scraper's insert-error path logs and continues with no `pipeline_skips` row (this predates ADO-263), so a company pardon would be dropped quietly.
   - Is there a cheap guard worth adding?
5. The slug trigger change. Check `left(...)`, the hash suffix, the 80-character bound, and the interaction with `uq_pardons_action`.
6. `DISABLE` / `ENABLE TRIGGER` inside the transaction. Check the lock level, whether a failure partway through could leave the trigger off, and the Supabase SQL Editor's owner role.
