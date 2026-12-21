# Review instructions

What to look for and how to report it. Project rules are in `CLAUDE.md`. Reviews read this file from `main`.

## Severity

- **Important:** wrong data shown to readers, data loss, a security hole, a leaked secret, a job that fails or skips work
  without leaving a record, a broken page, or a new cost nobody stated.
- **Nit:** everything else. Report at most 5, and leave out style that no rule in `CLAUDE.md` covers.

## Always check

- Skipped work writes a `pipeline_skips` row through `recordSkip()` before the `continue` or early `return`.
- A failed write or API call is reported as a failure, never as success or "nothing to do".
- Pagination is cursor-based. PostgREST returns at most 1,000 rows, so counts use `Prefer: count=exact`.
- Queries name their columns, set a `limit`, and do not fetch `embedding` or `content` without a reason.
- Migrations can run twice, use `timestamptz`, state `ON DELETE`, and keep new tables and functions
  private (`anon` gets access only to what the public site reads).
- Edge functions return CORS headers on every path, errors included, and admin functions check the password.
- Text from feeds, the database or a URL is escaped before it reaches HTML.
- Scripts that can write to PROD say which database they are on and refuse to guess.
- New AI calls, scheduled jobs or bulk reads state their cost.

## How to report

- Confirm a finding in the code before reporting it, and say what input or state makes it happen.
- When several findings share one cause, report one finding that names the cause and the general fix.
- Say whether a finding is realistic or an edge case.

## Skip

- `docs/handoffs/`, `docs/archive/`, `node_modules/`, lock files and backup files.
- Wording in other docs, unless it is wrong about how the system behaves.
