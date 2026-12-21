# Common Issues & Solutions

## Purpose
Document recurring issues and their solutions. **Claude Code adds entries here when fixing bugs that could repeat.** This prevents re-debugging the same problems.

---

## Database Issues

### Issue: RLS Blocking Authenticated Requests
**Symptom:** Query works in Supabase dashboard but fails in app with "permission denied"

**Cause:** RLS policy only allows `anon` role, not `authenticated` role

**Solution:**
```sql
-- ❌ Too restrictive
CREATE POLICY "Public read" ON stories
  FOR SELECT USING (auth.role() = 'anon');

-- ✅ Correct - allows both
CREATE POLICY "Public read" ON stories
  FOR SELECT USING (true);
```

**Fixed in:** TTRC-189  
**Date:** October 3, 2025

---

### Issue: Migration Fails with "Already Exists"
**Symptom:** Migration runs successfully on TEST, then fails on another branch or in PROD with "relation already exists"

**Cause:** Table was created in a different migration that ran on that environment

**Solution:**
```sql
-- ❌ Will fail if table exists
CREATE TABLE stories (...);

-- ✅ Idempotent - safe to run multiple times
CREATE TABLE IF NOT EXISTS stories (...);
CREATE INDEX IF NOT EXISTS idx_stories_created_at ON stories(created_at);
```

**Fixed in:** TTRC-190  
**Date:** October 3, 2025  
**Prevention:** Always use `IF NOT EXISTS` in migrations

---

### Issue: Foreign Key Constraint Violations
**Symptom:** Cannot delete record, error: "violates foreign key constraint"

**Cause:** Other tables reference this record with `ON DELETE RESTRICT` or no ON DELETE clause

**Solution:**
```sql
-- Check what's blocking deletion
SELECT 
  tc.table_name, 
  kcu.column_name,
  ccu.table_name AS foreign_table_name
FROM information_schema.table_constraints AS tc 
JOIN information_schema.key_column_usage AS kcu
  ON tc.constraint_name = kcu.constraint_name
JOIN information_schema.constraint_column_usage AS ccu
  ON ccu.constraint_name = tc.constraint_name
WHERE tc.constraint_type = 'FOREIGN KEY' 
  AND ccu.table_name = 'your_table_name';

-- Fix: Update constraint to allow deletion
ALTER TABLE article_story 
  DROP CONSTRAINT article_story_story_id_fkey,
  ADD CONSTRAINT article_story_story_id_fkey 
    FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE;
```

**Prevention:** Always specify ON DELETE behavior in foreign keys

---

### Issue: Slow Queries on Large Tables
**Symptom:** Page loads slowly, database queries taking > 1 second

**Cause:** Missing indexes on columns used in WHERE/ORDER BY

**Solution:**
```sql
-- Check query performance
EXPLAIN ANALYZE
SELECT * FROM stories
ORDER BY created_at DESC
LIMIT 20;

-- If you see "Seq Scan" instead of "Index Scan", add index
CREATE INDEX idx_stories_created_at ON stories(created_at);

-- Re-run EXPLAIN to verify improvement
```

**Fixed in:** Various tickets  
**Prevention:** Add indexes for pagination columns during migration

---

### Issue: High Enrichment Failure Rate Due to Orphaned Stories
**Symptom:** Enrichment run shows high failure rate (>50%) with "No articles found for story" errors in logs. Stories selected for enrichment have 0 articles in `article_story` junction table.

**Cause:** Stories exist without linked articles ("orphans"), causing enrichment to fail. Orphans can result from:
1. Test data cleanup (stories created but articles deleted)
2. Failed clustering (story created but article linking failed)
3. Manual story creation without articles

**Impact:**
- Orphan stories "crowd out" legitimate stories in enrichment queue (`.limit(50)`)
- High failure rates waste runtime and reduce enrichment throughput
- Example: 66 orphans grabbed 46 of 50 enrichment slots → only 4 real stories enriched

**Detection:**
```sql
-- Find orphaned stories
SELECT s.id, s.status, s.first_seen_at, s.primary_headline
FROM stories s
WHERE NOT EXISTS (
  SELECT 1
  FROM article_story ars
  WHERE ars.story_id = s.id
)
ORDER BY s.first_seen_at DESC;

-- Count orphans vs total
SELECT 
  COUNT(*) FILTER (WHERE article_count = 0) as orphaned,
  COUNT(*) as total,
  ROUND(100.0 * COUNT(*) FILTER (WHERE article_count = 0) / COUNT(*), 2) as orphan_pct
FROM (
  SELECT s.id, COUNT(ars.article_id) as article_count
  FROM stories s
  LEFT JOIN article_story ars ON s.id = ars.story_id
  GROUP BY s.id
) sub;
```

**Solution 1: Cleanup (Immediate)**
```sql
-- Backup orphaned stories first
CREATE TABLE IF NOT EXISTS _stories_orphan_backup AS
SELECT s.*
FROM stories s
WHERE NOT EXISTS (
  SELECT 1
  FROM article_story ars
  WHERE ars.story_id = s.id
);

-- Delete orphans (transactional)
BEGIN;

DELETE FROM stories s
WHERE NOT EXISTS (
  SELECT 1
  FROM article_story ars
  WHERE ars.story_id = s.id
);

COMMIT;  -- Or ROLLBACK if count looks wrong
```

**Solution 2: Selection Guard (Prevention)**
```javascript
// In enrichment query, add article_story!inner join
const { data: stories } = await supabase
  .from('stories')
  .select(`
    id,
    primary_headline,
    last_enriched_at,
    article_story!inner ( article_id )  // ← Prevents orphan selection
  `)
  .eq('status', 'active')
  // ... rest of query
```

The `!inner` join ensures only stories WITH articles are selected for enrichment. Stories without articles are automatically filtered out.

**Fixed in:** TTRC-280, commit df338d4  
**Date:** November 20, 2025  
**Result:** Failure rate 92% → 0%, enrichment throughput +750%  

**Prevention:**
- Use `article_story!inner` in all story selection queries that require articles
- Monitor `enrichment_failed` metric in run_stats for spikes
- Periodic cleanup: Delete stories older than 90 days with 0 articles

---

### Lessons from the retired job queue (TTRC-248, Migration 029)

The job queue itself is gone (ADO-653, migration 145). Its eleven-round fix in November 2025 left rules that still apply to any SQL function:
- Always use `extensions.digest()` explicitly in SECURITY DEFINER functions
- Always use `jsonb_strip_nulls()` for hash stability
- Always run deduplication BEFORE unique index creation
- Always add PROD index guard to fail-fast if prerequisites missing
- Always use GET DIAGNOSTICS for row counts, not temp table references
- Always check `pg_proc` for function existence, not `IF EXISTS` (unsupported)

---

## Frontend Issues

### Issue: Infinite Re-renders in useEffect
**Symptom:** Component crashes, console shows "Maximum update depth exceeded"

**Cause:** useEffect dependency array causing endless loop

**Problem Code:**
```javascript
// ❌ BAD - creates new object every render
useEffect(() => {
  fetchData(filters);
}, [filters]); // filters is an object, always "different"
```

**Solution:**
```javascript
// ✅ GOOD - depend on specific values
useEffect(() => {
  fetchData(filters);
}, [filters.search, filters.category]); // primitives, not objects

// OR use useMemo for complex dependencies
const filterString = useMemo(
  () => JSON.stringify(filters),
  [filters.search, filters.category]
);

useEffect(() => {
  fetchData(filters);
}, [filterString]);
```

**Fixed in:** Story filter implementation  
**Date:** September 2025

---

### Issue: Stale Data After Updates
**Symptom:** Updated data doesn't appear until page refresh

**Cause:** Not invalidating cache or re-fetching after mutation

**Solution:**
```javascript
// ❌ BAD - updates but doesn't refresh
const updateStory = async (id, updates) => {
  await supabase
    .from('stories')
    .update(updates)
    .eq('id', id);
};

// ✅ GOOD - updates and refreshes
const updateStory = async (id, updates) => {
  await supabase
    .from('stories')
    .update(updates)
    .eq('id', id);
  
  // Re-fetch data
  fetchStories();
  
  // OR update state optimistically
  setStories(prev => 
    prev.map(s => s.id === id ? { ...s, ...updates } : s)
  );
};
```

**Fixed in:** Story editing feature  
**Date:** September 2025

---

### Issue: Memory Leaks on Unmount
**Symptom:** Console warning "Can't perform React state update on unmounted component"

**Cause:** Async operation completes after component unmounts

**Solution:**
```javascript
useEffect(() => {
  let isMounted = true;

  const fetchData = async () => {
    const { data } = await supabase.from('stories').select('*');
    
    // Only update state if still mounted
    if (isMounted) {
      setStories(data);
    }
  };

  fetchData();

  // Cleanup function
  return () => {
    isMounted = false;
  };
}, []);
```

**Fixed in:** Various components  
**Prevention:** Always cleanup async operations in useEffect

---

## API/Edge Function Issues

### Issue: Edge Function Timeout
**Symptom:** Request takes > 30 seconds, returns 504 timeout

**Cause:** Edge Functions have 30-second limit

**Solution:**
```typescript
// ❌ BAD - processes everything in one request
Deno.serve(async (req) => {
  const items = await fetchAllItems(); // Could be thousands
  
  for (const item of items) {
    await processItem(item); // Takes minutes
  }
});

// ✅ GOOD - batch processing with limits
Deno.serve(async (req) => {
  const BATCH_SIZE = 50;
  
  const items = await fetchItems(BATCH_SIZE);
  
  await Promise.all(
    items.map(item => processItem(item))
  );
  
  // Return response under 30s
  return new Response(JSON.stringify({ 
    processed: items.length,
    hasMore: items.length === BATCH_SIZE 
  }));
});
```

**Fixed in:** RSS processing  
**Date:** September 2025  
**Prevention:** Keep Edge Function execution under 25 seconds

---

### Issue: CORS Errors in Edge Functions
**Symptom:** Browser shows "CORS policy blocked" error

**Cause:** Missing CORS headers in response

**Solution:**
```typescript
// ✅ Add CORS headers to all responses
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  // Handle OPTIONS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // Main logic...
    
    return new Response(
      JSON.stringify({ data: result }),
      { 
        status: 200, 
        headers: { 
          ...corsHeaders,
          'Content-Type': 'application/json' 
        } 
      }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message }),
      { 
        status: 500, 
        headers: { 
          ...corsHeaders,
          'Content-Type': 'application/json' 
        } 
      }
    );
  }
});
```

**Fixed in:** All Edge Functions  
**Prevention:** Use CORS headers template from code-patterns.md

---

## Build/Deploy Issues

### Issue: Build Fails with "Module Not Found"
**Symptom:** Local dev works, but Netlify build fails

**Cause:** Case-sensitive imports (Netlify is case-sensitive, Windows is not)

**Solution:**
```javascript
// ❌ BAD - works on Windows, fails on Netlify
import StoryCard from './components/storycard';

// ✅ GOOD - matches actual filename
import StoryCard from './components/StoryCard';
```

**Fixed in:** Various deploy issues  
**Prevention:** Match exact file capitalization in imports

---

### Issue: Environment Variables Not Found in Build
**Symptom:** App works locally, crashes in production with "undefined"

**Cause:** Env vars not set in Netlify dashboard

**Solution:**
1. Check `.env.example` for required variables
2. Add to Netlify: Site settings → Environment variables
3. Prefix with `VITE_` for Vite apps
4. Redeploy after adding env vars

**Fixed in:** Production deploy  
**Prevention:** Document all env vars in `.env.example`

---

## Git/Version Control Issues

### Issue: Merge Conflicts in package-lock.json
**Symptom:** Cannot merge, conflicts in lock file

**Solution:**
```bash
# Accept theirs and regenerate
git checkout --theirs package-lock.json
npm install

# Or accept ours and regenerate  
git checkout --ours package-lock.json
npm install

# Then commit the regenerated lock file
git add package-lock.json
git commit -m "chore: resolve lock file conflict"
```

**Prevention:** Keep dependencies updated, merge frequently

---

### Issue: Accidentally Committed to Main
**Symptom:** Commit pushed to main instead of feature branch

**Solution:**
```bash
# If not pushed yet
git reset HEAD~1  # Undo commit, keep changes
git stash         # Save changes
git checkout -b feature/my-feature  # Create feature branch
git stash pop     # Restore changes
git add .
git commit -m "feat: my feature"

# If already pushed (DANGEROUS, coordinate with team)
# Don't do this if others have pulled
git reset --hard HEAD~1
git push --force
```

**Prevention:** Enable branch protection on main (PR-only workflow)

---

## Performance Issues

### Issue: Slow Page Load Times
**Symptom:** Initial page load > 3 seconds

**Causes & Solutions:**

1. **Unused dependencies:**
```bash
# Analyze bundle size
npm run build
# Check dist folder size

# Remove unused dependencies
npm uninstall [unused-package]
```

2. **Large images:**
```javascript
// ✅ Use lazy loading
<img src="image.jpg" loading="lazy" alt="..." />

// ✅ Use optimized formats (WebP)
// ✅ Serve different sizes for mobile/desktop
```

3. **Too many API calls:**
```javascript
// ❌ BAD - N+1 queries
stories.forEach(story => {
  fetchArticles(story.id); // Separate query per story
});

// ✅ GOOD - Single query with join
const stories = await supabase
  .from('stories')
  .select('*, article_story(*)')
  .limit(20);
```

**Fixed in:** Various performance optimizations

---

## Adding New Issues

**When Code fixes a bug:**

1. Document it here with:
   - Symptom (what user sees)
   - Cause (why it happens)
   - Solution (how to fix)
   - Prevention (how to avoid)
   - Ticket reference
   - Date fixed
2. Note in PR: "Documented in common-issues.md"
3. Consider if it needs a pattern in code-patterns.md

---

## Quick Debugging Checklist

When something breaks:

- [ ] Check browser console for errors
- [ ] Check Network tab for failed requests
- [ ] Check Supabase dashboard for logs
- [ ] Check database via MCP: `mcp__supabase-test__postgrestRequest`
- [ ] Check RLS policies on affected tables
- [ ] Check if issue exists in common-issues.md
- [ ] Check if pattern exists in code-patterns.md

---

## RSS Pipeline Quick Checks (moved from CLAUDE.md)

Full guide (log lines, skips, budget, feed health): `docs/guides/features/rss-pipeline-operations.md`.

### Feed Not Processing
1. Check `SELECT * FROM feed_registry WHERE is_active = true`
2. Verify `failure_count < 5`
3. Check GitHub Actions run logs: `gh run list --workflow="rss-tracker-test.yml" --limit 5`

### Duplicate Articles
1. Verify `url_hash` generation
2. Check composite unique constraint: `(url_hash, published_date)`
3. Review `attach_or_create_article` RPC logic

### Missing AI Enrichment
1. Check OpenAI API key in environment
2. Verify daily budget not exceeded: `SELECT * FROM budgets ORDER BY day DESC`
3. Check GitHub Actions logs for enrichment errors

### Track Pardons: "Parsed 0 pardons from DOJ page" with a 200 fetch
Seen September 21, 2026: the DOJ republished the clemency page with an EMPTY body (the `<main>`
article held three empty layout regions), so the scraper found headers and tables nowhere and exited 1.
Our code was fine and the daily run goes green by itself once the DOJ restores the content.
1. Fetch the page and check the body, not just the status:
   `curl -sSI https://www.justice.gov/pardon/clemency-grants-president-donald-j-trump-2025-present | grep -i last-modified`
   then count tables in the body (`curl -sS <url> | grep -ci '<table'`). Zero tables plus a fresh
   Last-Modified means a DOJ-side edit, not a parser break.
2. Compare a sibling list (Biden pardons, clemency statistics). If those still have tables, it is page-specific.
3. Do NOT re-run the workflow to "confirm": same code, same page, same red run and another Discord ping.
   Wait for the next 1 PM CT run. If the page is still blank after 2 to 3 days, plan a fallback source.
4. Known scraper quirk: its `.field-formatter--text-default` selector also matches footer blocks, so a
   blank page reports "page structure may have changed" instead of "content div not found".

### Pardons: a pardon shows as a commutation (or the reverse)
The DOJ can put both types in ONE table under a heading like "September 3, 2026 - 23 Pardons and
6 Commutations". Since ADO-590 the scraper types those rows one by one: the warrant link's title
attribute first, then the warrant PDF's Title metadata, then its download filename. A row that none of
them types is inserted as `pardon` and logged as `clemency_type_unknown` (admin → Skips tab); check
its warrant and fix it by hand. If the warrant cannot be READ (network error, any HTTP error, or a
non-PDF page such as a bot check), the row is not inserted: it is held and logged as `api_error` with
its `source_key`, and the next run tries again. After 3 held runs (`MAX_WARRANT_HOLDS`, counted from
those skip rows) it is inserted as `pardon` with the `clemency_type_unknown` flag, so a grant can be
held back for about 3 days but never lost, and never guessed on a single bad fetch (Codex review on
PR #153, September 25, 2026). If those skip rows cannot be counted (the lookup fails) or the
hold's own skip row cannot be written, the row is still held, so one bad fetch is never guessed, but
the run fails because the 3-run limit cannot be enforced without the skip rows. An unreadable
warrant becomes a `pardon` guess only after 3 holds that were actually counted. If the review flag
for a guessed type cannot be written, the row counts as an error and the run fails, so a guess is
never published with no flag anywhere. A run that inserts nothing does not trip the staleness check
only when no insert failed and every row on the newest DOJ date was held or is already in the DB: it
logs "held for a warrant retry" and stays green (code review on PRs #161 and #163, October 1, 2026). `npm run ingest:pardons -- --dry-run` prints the per-date type split,
and the ingest never overwrites existing rows, so a wrong stored type needs guarded SQL, not a re-run.

### Pardons: an entry has no DOJ warrant link
The DOJ often lists a grant before it posts the warrant. Since ADO-661 the daily run fills an empty
`primary_source_url` once the DOJ page has the link, and the log says how many ("Links added"). It
never changes a stored link or any other field. The share card date (`updated_at`) moves to that day
(Josh, December 21, 2026), and the write-up is not redone. If the link never comes, compare the name
with the DOJ page: rows match on DOJ's raw name plus date, so a grant DOJ renamed comes in as a new row
and the old one stays without a link (row 218, renamed to "Power Performance Enterprises, Inc", fixed by hand).

### Track Pardons fails with "DOJ fetch failed: 401"
The DOJ sometimes refuses the page. The run tries once more after a minute (ADO-661); if that is refused
too, the run fails and the next daily run normally works.

### Pardons ingest fails with "row(s) could not be stored"
Since ADO-263 every refused insert writes an `insert_failed` row (admin → Failures tab, pipeline
`pardons_ingest`) and fails the run, instead of being logged and skipped. A company row whose detail
says "needs migration 148" means that database does not allow `recipient_type = 'organization'` yet:
apply migration 148 (after `npm run pardons:preflight-148 -- <env>` passes), then re-run the ingest.
Any other detail is the database's own error for that row.

### Executive orders: the "Signed" date on the site is wrong
`executive_orders.date` is the Federal Register SIGNING date (the site labels it Signed) and is mapped by
`scripts/lib/eo-dates.js`. The tracker once stored `publication_date` there (1 to 11 days late) and the
guard test `npm run qa:eo-dates` fails if that regresses. To re-sync existing rows, dispatch
**Track Executive Orders** with `backfill_signing_dates=true` (idempotent, $0, ADO-589).

---

_Last Updated: 2026-09-23_
_Maintained by: Claude Code_
_Reference: `/docs/code-patterns.md` for prevention patterns_
