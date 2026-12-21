# ADO-661: DOJ warrant links added after the fact (December 21, 2026)

## Where it stands
**ADO-661 is closed.** Live on PROD (PR #217) and on `test`. All 62 public December 2, 2026 entries that had no warrant
link now have one.

**ADO-660 is still Resolved, not closed.** When this was written, no scheduled Track Pardons run had happened since its
fix (the last one was December 20), and Billie Holiday (240) and Joe Louis (241) were not written up yet.

## What changed (`scripts/ingest/doj-pardons-scraper.js`)
- `addMissingLink()`: a stored row with an empty `primary_source_url` gets the link once DOJ's page has it. One field,
  only while it is still NULL. A write the database refuses goes through the `insert_failed` path and fails the run.
- `fetchDOJPage()`: a 401 is retried once after 60 seconds. A second 401 fails the run; other errors are not retried.
- The log says "Links added: N". Tests 27-31 in `scripts/tests/doj-pardons-parser.test.mjs`.

## Josh's decisions
- The share card date (`updated_at`) moves when a link is added, so no migration was needed.
- The pardons agent does not redo these write-ups. Its prompt never reads the link.

## Reviews and tests
- `/simplify`: one unneeded branch removed. `/code-review medium`: no important findings. Codex: no findings, on the code
  and on the SQL.
- 33 smoke suites passed. `qa:integration` and `qa:concurrency` were not run: the TEST database is paused.

## PROD data
- The run after the merge added 61 links. All 241 rows compared: only the link and `updated_at` changed, no new rows.
- Row 218 (Power Performance Enterprises) was fixed by hand with Josh's OK
  (`scripts/maintenance/2026-12-21-ado-661-pardon-218-link.sql`).

## Gotcha
Rows match on DOJ's raw name plus date. When DOJ renames a grant, it comes in as a new row and the old one is orphaned:
218 (public) and 239 (hidden) are the same pardon. Keep 239 hidden: if it is deleted, the next run inserts it again.

## Next
Close ADO-660 when a scheduled Track Pardons run succeeds and 240 and 241 are public. A failure with "DOJ fetch failed: 401"
is DOJ refusing twice, not the ADO-660 bug: check the next run.
