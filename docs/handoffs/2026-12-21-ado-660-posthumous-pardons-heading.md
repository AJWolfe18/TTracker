# ADO-660: "2 Posthumous Pardons" heading (December 21, 2026)

## Where it stands
Live on PROD (PR #214) and on `test`. The card is Resolved. **Close it once a scheduled Track Pardons run passes.**

## What was wrong
Track Pardons failed every day from December 5 to December 20, 2026. The scraper could not read the DOJ heading
"December 2, 2026 – 2 Posthumous Pardons", so Billie Holiday and Joe Louis were missing.

## What changed (`scripts/ingest/doj-pardons-scraper.js`)
- Up to three descriptive words may stand between the count and Pardon/Commutation.
- The heading is normalized once (dashes, spaces) and that one text decides the date, the type and "names both types".
- These headings fail the run: no day and year, or a word such as revoked, rescinded, denied or void. A heading that
  names a year **or** a pardon/commutation and can't be read is always reported.
- Names are tidied for display. `source_key` still comes from DOJ's raw text: tidying it first would insert stored
  pardons a second time (for example row 204, which has a non-breaking space in its name).
- Cells with only dashes are stored as empty.
- Tests 23-26 in `scripts/tests/doj-pardons-parser.test.mjs` use the real December 2 section.

## Reviews
- `/simplify`: one cleanup.
- `/code-review medium`: 3 real findings, fixed by one pattern change.
- Codex: no findings on the scraper; no findings on the Ames SQL and the merge with ADO-263 on `test`.
- `qa:integration` and `qa:concurrency` were not run: the TEST database is paused. The other 28 smoke suites passed.

## PROD data
- Added: 240 Eleanora Fagan, aka Billie Holiday; 241 Joe Louis. Both stay hidden until the pardons agent writes them up.
- Pardon 178 (Stephen Michael Ames): "---" cleared from district and sentence, at Josh's request
  (`scripts/maintenance/2026-12-21-ado-660-ames-dashes.sql`). This moved his `updated_at`, the date on his share card,
  from December 20 to December 21. Migration 148 shows how to avoid that.
- The other earlier rows were unchanged by this work (compared row by row before and after). No duplicates.

## Gotchas
- DOJ sometimes answers 401 and fails the run (December 13, and one manual run on December 21). The next run has always
  worked. A single retry is suggested on ADO-661.
- PR #215 (ADO-263) changes the same scraper and merged 11 minutes after #214. `main` has both sets of changes, both
  pardon suites pass on it, and a Track Pardons run at 2:01 PM CT found 238 duplicates and added nothing.
- The front assignment timeout was last seen on December 20, before the PROD server upgrade. No card unless it returns.

## Next
1. Close ADO-660 after a scheduled run passes.
2. ADO-661: 62 public entries from December 2 have no DOJ warrant link; DOJ now has 61 of them.
