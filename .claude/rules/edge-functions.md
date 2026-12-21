---
paths:
  - "supabase/functions/**"
---

# Edge function rules

This repo is public: no keys, personal details or open security gaps in this file.

- Use `corsHeaders` and `handleCors` from `_shared/cors.ts`, and send the headers on error responses too.
- Validate input before using it. Wrap the handler in try/catch and return a JSON error with the right status.
- Use the shared helpers in `_shared/` for auth and cursors instead of writing new ones.
- Admin sort keys are parsed with `lastIndexOf('-')`, and the cursor check rejects ISO timestamps on DATE columns.
- Admin edits sort and stringify arrays before comparing them, or every save looks like a change.
- Executive order ids are strings on PROD: use `encodeURIComponent` in URLs.
- Deploy with the command in `CLAUDE.md` and read its output: an old CLI can fail and still exit 0.
- Never run `functions download` in the repo. It overwrites the source.
