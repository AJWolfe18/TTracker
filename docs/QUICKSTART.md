# TrumpyTracker Quickstart (5 min)

Get up to speed on the TrumpyTracker codebase in 5 minutes.

## 1. Verify Environment (30 sec)

```bash
# Verify you're on test branch (should show 'test')
git branch --show-current

# Verify TEST environment marker exists
test -f TEST_BRANCH_MARKER.md && echo "✅ TEST env" || echo "❌ PROD env"

# Check git status
git status
```

**Expected**: On `test` branch, TEST marker exists, clean working directory

---

## 2. Read Latest Context (2 min)

**Latest handoff:**
```bash
# View most recent handoff
ls -t docs/handoffs/ | head -1

# Read it
cat "docs/handoffs/$(ls -t docs/handoffs/ | head -1)"
```

**Essential docs to scan:**
- `/docs/code-patterns.md` - Common patterns (pagination, timestamps, error handling)
- `/docs/common-issues.md` - Recent bugs and solutions (check last 5 entries)
- `/CLAUDE.md` - Project rules and workflow

---

## 3. Essential Patterns (2 min)

### Database Patterns
- **Pagination**: ALWAYS cursor-based (NEVER OFFSET)
  ```javascript
  .lt('id', cursor)
  .order('id', { ascending: false })
  .limit(20)
  ```

- **Timestamps**: Always `timestamptz` (never `timestamp`)
- **Migrations**: Always include `IF NOT EXISTS`
- **Foreign keys**: Always specify `ON DELETE` behavior

### Error Handling
```javascript
try {
  // async operation
} catch (error) {
  console.error('[Context]:', error);
  return { error: 'User-friendly message' };
}
```

### RSS Pipeline
```
GitHub Actions (every 2h on PROD, manual on TEST)
  ↓
rss-tracker-supabase.js (inline script, TTRC-266)
  ├─ Fetch all active feeds → Articles
  ├─ Cluster articles → Stories
  └─ Enrich stories → AI summaries
```
(The old job-queue worker this replaced was deleted in ADO-643.)

---

## 4. Critical Constraints (30 sec)

### ❌ NEVER
- Push to main branch (`git push origin main` is BLOCKED)
- Use `str_replace` for file edits (use `mcp__filesystem__edit_file`)
- Skip AI code review check after push
- Use OFFSET pagination
- Skip validation testing before commit

### ✅ ALWAYS
- Work on `test` branch
- Validate changes via Task tool (general-purpose agent) before commit
- Run QA tests before push (`npm run qa:smoke`)
- Update JIRA via MCP tools immediately
- State cost implications for new features
- Check AI code review after push (`bash scripts/check-code-review.sh`)

---

## 5. Common Commands (Reference)

### Development
```bash
# Local frontend server
npm run server

# Run the RSS tracker on TEST
gh workflow run "RSS Tracker - TEST" --ref test

# Run QA tests
npm run qa:smoke
npm run qa:boundaries
npm run qa:smoke:db   # writes to the TEST database
```

### Database
```bash
# Apply a migration: paste the file into the Supabase SQL Editor (TEST, then PROD),
# following the APPLY note in its header

# Query via Supabase MCP tools (in Claude)
# SELECT * FROM stories WHERE status = 'active' LIMIT 10;
```

### Deployment
```bash
# Deploy edge functions
supabase functions deploy stories-active

# Check AI code review
bash scripts/check-code-review.sh
```

---

## 6. Workflow Checklist

```
[ ] Read latest handoff
[ ] Verify on test branch
[ ] Scan code-patterns.md and common-issues.md
[ ] Implement changes
[ ] Validate with Task tool (general-purpose agent)
[ ] Run QA tests (npm run qa:smoke)
[ ] Commit & push to test
[ ] Check AI code review (bash scripts/check-code-review.sh)
[ ] Update JIRA via MCP tools
[ ] Create handoff in /docs/handoffs/YYYY-MM-DD-name.md
```

---

## 7. Key Files

### Core Architecture
- `/scripts/rss-tracker-supabase.js` - Inline RSS tracker (fetch, cluster, enrich)
- `/docs/guides/features/rss-pipeline-operations.md` - How the RSS run works and how to debug it
- `/migrations/` - Database schema evolution

### Frontend
- `/public/index.html` - Main stories list
- `/public/story-view/` - Individual story detail page

### Configuration
- `/docs/code-patterns.md` - Implementation patterns
- `/docs/common-issues.md` - Known issues and solutions
- `/CLAUDE.md` - Complete project context

---

## 8. Emergency Contacts

**Break Glass Scenarios:**
- RSS pipeline frozen → Check `/docs/guides/troubleshooting/BREAK_GLASS_RSS_FIX.md`
- Budget exceeded → See `/docs/guides/budget-enforcement.md`
- Pipeline skipped work → admin dashboard Failures tab (`pipeline_skips`)

**Next Steps:** Read full `/CLAUDE.md` for complete context and architecture details.

---

**Last Updated:** 2025-11-16  
**Maintained by:** Josh + Claude Code
