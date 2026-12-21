---
paths:
  - "scripts/**/*.{js,mjs}"
  - ".github/workflows/**"
  - "netlify/functions/**"
---

# Pipeline, script and workflow rules

This repo is public: no keys, personal details or open security gaps in this file.

## Never skip silently (ADO-466)
```js
import { recordSkip, PIPELINES, REASONS } from './lib/skip-reasons.js';
await recordSkip(supabase, {
  pipeline: PIPELINES.RSS_ENRICHMENT, reason: REASONS.BUDGET_EXCEEDED,
  entity_type: 'story', entity_id: story.id, metadata: { spent_usd }
});
continue;
```
- `recordSkip()` never throws. Add new pipelines and reasons to `skip-reasons.js`, never as inline strings.
- The rows show in the admin dashboard, Failures tab.

## PostgREST
- `limit=0` means no limit. Never use it to get an empty result.
- At most 1,000 rows come back by default: count with `Prefer: count=exact`, never by array length.
- HTTP 416 means the offset passed the end: treat it as an empty page.
- One missing column fails the whole select. TEST and PROD differ, so check with `select=<col>&limit=1`.
- Move a watermark only after a successful write.

## Workflows
- The secret is named `SUPABASE_SERVICE_KEY`; scripts read `SUPABASE_SERVICE_ROLE_KEY`. All names:
  `docs/guides/prod-deployment-checklist.md`.
- GitHub `schedule:` runs start hours late and drop slots. Start time-critical jobs from a Netlify scheduled function
  (`docs/guides/rss-prod-external-trigger.md`).
- Never run privileged code from a branch an agent pushed. A job on `main` reads the one data file instead.
- Test files must not contain the PROD project ref, not even in a negative assertion.

## News pipeline
- `rss-tracker-supabase.js` fetches, clusters and tags. The Claude Stories agent writes the summaries; the old GPT path
  stays off (`ENABLE_LEGACY_STORY_ENRICHMENT`).
- `scripts/rss/hybrid-clustering.js` is left alone. `npm run qa:clustering-eval` catches drift between the two copies of
  the clustering cascade.
- A feed stops after 5 failures and is retried once a day.
- When a pipeline, secret or switch changes, update its row in `docs/ARCHITECTURE.md` in the same session.
