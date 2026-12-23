# Feature Flags Guide

## Overview

Feature flags allow you to deploy code to PROD without activating it for users. This decouples **deployment** (code in PROD) from **release** (users can see it).

**Benefits:**
- Ship code to PROD early and often (no 748-commit gaps)
- Test features on PROD with flags before public release
- Instant rollback = flip flag off (no code revert)
- Work on multiple features without blocking each other

---

## Quick Start

Flags are read by `src/hooks/useFeatureFlag.ts`. Call the hook in a component:

```tsx
import { useFeatureFlag } from '@/hooks/useFeatureFlag';

const showScotus = useFeatureFlag('scotus');
```

The hook returns `false` until the flag file has loaded. Use `useFlagsReady()` when a routing decision has to wait for it.

---

## How It Works

### Environment Detection

`isTest` in `src/lib/supabase.ts` picks the environment from the hostname:

| Hostname | Environment | Flags File |
|----------|-------------|------------|
| `trumpytracker.com` | PROD | `flags-prod.json` |
| `test--*`, `deploy-preview-*`, or a `test` subdomain | TEST | `flags-test.json` |
| `localhost`, `127.0.0.1` | TEST | `flags-test.json` |
| anything else | PROD | `flags-prod.json` |

### Flag Files

**TEST** (`public/shared/flags-test.json`):
```json
{
  "scotus": true,
  "pardons": true,
  "tone_v2": true
}
```

**PROD** (`public/shared/flags-prod.json`):
```json
{
  "scotus": false,
  "pardons": true,
  "tone_v2": false
}
```

### Current Flags

| Flag | What it gates | Read by |
|------|---------------|--------|
| `scotus`, `pardons`, `executive_orders` | Section visibility | frontend |
| `tone_v2` | Spicy label system | frontend |
| `rap_sheet` | The Tracker homepage | frontend |
| `share_cards` | Per-record og:image share card at `/api/og-image/...` (ADO-571) | `netlify/edge-functions/og-tags.ts` (server side, reads the flag JSON over HTTP; `?ff_share_cards=true` overrides) |
| `did_said` | Did / Said / Analysis markers and chips on the Tracker (ADO-594 S6). Test ON, Prod OFF. Needs migration 123; Said/Analysis tags appear only once stories are labeled. Turn on in PROD only after the label backfill has run there | `src/lib/timeline.ts`, `src/components/TrackerSpine.tsx` |

### URL Overrides (Testing)

Override any flag via query parameter:

```
https://trumpytracker.com/?ff_scotus=true
https://trumpytracker.com/?ff_tone_v2=true&ff_scotus=true
```

This lets you test features on PROD before flipping the flag for everyone.

---

## Adding a New Feature Flag

### Step 1: Add to both flag files

```json
// flags-test.json - enable for testing
{
  "my_new_feature": true
}

// flags-prod.json - disable until verified
{
  "my_new_feature": false
}
```

### Step 2: Use in code

```tsx
const enabled = useFeatureFlag('my_new_feature');
return enabled ? <NewFeature /> : <LegacyFeature />; // or null
```

### Step 3: Deploy to PROD

Code deploys with flag OFF - users see nothing different.

### Step 4: Test on PROD

Visit `trumpytracker.com/?ff_my_new_feature=true` to verify.

### Step 5: Flip the flag

Edit `flags-prod.json`, set `"my_new_feature": true`, deploy.

### Step 6: Clean up (optional)

After feature is stable, remove the flag check and delete from flag files.

---

## Version Migration Pattern (v1 → v2)

When replacing an existing feature with a new version:

### Planning Phase

Before coding, answer:
1. **Database**: New columns needed? Can old data coexist?
2. **Backend**: Can enrichment write to both old and new fields?
3. **Frontend**: Can we show v1 or v2 based on flag?
4. **Rollback**: If v2 breaks, can we flip back to v1?

### Implementation

**Database:**
```sql
-- Add new columns, keep old ones
ALTER TABLE stories ADD COLUMN alarm_level INT;
-- Don't delete severity column yet
```

**Backend (enrichment):**
```javascript
// Write to both during transition
story.alarm_level = calculateAlarmLevel();
story.severity = mapAlarmToLegacySeverity(story.alarm_level);
```

**Frontend:**
```javascript
if (useFeatureFlag('tone_v2')) {
  // v2: Use alarm_level + new labels
  const label = toneSystem.labels[alarmLevel];
} else {
  // v1: Use severity + old labels
  const label = legacyLabels[severity];
}
```

### Rollout Sequence

1. **Week 1**: Deploy database migration (invisible)
2. **Week 1**: Deploy backend writing to both fields (invisible)
3. **Week 2**: Deploy frontend with flag OFF (invisible)
4. **Week 2**: Test on PROD with `?ff_tone_v2=true`
5. **Week 3**: Flip flag ON in `flags-prod.json`
6. **Week 4+**: Monitor, then clean up old code/columns

---

## Best Practices

### DO

- ✅ Default new features to OFF in PROD
- ✅ Test with URL override before flipping flag
- ✅ Keep flag names consistent with ADO feature names
- ✅ Clean up flags after feature is stable (avoid flag debt)
- ✅ Document flag purpose in the JSON comment field

### DON'T

- ❌ Use flags for bug fixes (just fix and deploy)
- ❌ Nest flag checks deeply (refactor if needed)
- ❌ Leave flags forever (clean up after 2-4 weeks stable)
- ❌ Use flags for A/B testing (that needs analytics, not just flags)

---

## API Reference

From `src/hooks/useFeatureFlag.ts`:

| Function | What it does |
|----------|--------------|
| `useFeatureFlag(name)` | The flag's value; `false` until flags load |
| `useFlagsReady()` | `true` once the flag file has loaded or failed |
| `prefetchFlags()` | Starts the fetch early (called from `src/main.tsx`) |

---

## Troubleshooting

### Flag not working

1. Check flag name matches exactly (case-sensitive)
2. In the flag files, only `true` (not `"true"` or `1`) turns a flag on
3. Try URL override to confirm flag logic works

### Wrong environment detected

Check the hostname rules in `src/lib/supabase.ts`.

### Flag file not loading

Check the browser network tab for `/shared/flags-test.json` or `/shared/flags-prod.json`. A failed load turns every flag off, but `?ff_<name>=true` still works.

---

## File Locations

| File | Purpose |
|------|---------|
| `src/hooks/useFeatureFlag.ts` | Flag loader/checker |
| `public/shared/flags-test.json` | TEST environment flags |
| `public/shared/flags-prod.json` | PROD environment flags |

---

**Last Updated:** 2026-01-24
**Related:** `docs/guides/prod-deployment-checklist.md`, `CLAUDE.md`
