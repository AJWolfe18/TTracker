# TrumpyTracker Database Schema

**Last Updated:** 2026-10-06 (EO review flag advisory 128; action labels 123-126, all-fronts agent 127)
**Status:** RSS v2 system active on both TEST and PROD

---

## Overview

TrumpyTracker uses Supabase (PostgreSQL) with the RSS v2 story clustering architecture.

**Both Environments:** Stories + Articles model with AI enrichment

---

## Core Tables

### `stories`
**Purpose:** Aggregate related articles into coherent stories
**Row Count:** ~2,700 stories

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key |
| story_hash | TEXT | UNIQUE - Hash for deduplication |
| primary_headline | TEXT | Main headline |
| primary_source | TEXT | Source name of primary article |
| primary_source_url | TEXT | URL of primary article |
| primary_actor | TEXT | Main person/org in story |
| first_seen_at | TIMESTAMPTZ | When story created |
| last_updated_at | TIMESTAMPTZ | Last article added |
| status | TEXT | 'active', 'closed', 'archived' |
| severity | TEXT | 'critical', 'severe', 'moderate', 'minor' |
| category | TEXT | Story category enum |
| source_count | INTEGER | Number of sources |
| summary_neutral | TEXT | Factual AI summary |
| summary_spicy | TEXT | Engaging AI summary |
| last_enriched_at | TIMESTAMPTZ | When AI enrichment ran |
| search_vector | TSVECTOR | Full-text search index |
| confidence_score | NUMERIC | Clustering confidence |
| entity_counter | JSONB | Entity mention counts |
| lifecycle_state | TEXT | Clustering age: `emerging` (newest article < 6 h old), `growing` (< 48 h), `stable` (< 120 h), `stale` (older; a new article needs `canReopenStaleStory` to join). Set every RSS run by `age_story_lifecycle_states()` (migration 142, ADO-646) from `latest_article_published_at`, else `first_seen_at`. `closed` / `archived` are allowed by the CHECK but only set by hand; aging never writes or overwrites them. Separate from `status` |
| thresholds_profile | TEXT | Clustering threshold profile |
| top_entities | TEXT[] | Top entities in story |
| enrichment_status | TEXT | Enrichment pipeline status |
| enrichment_failure_count | INTEGER | Failed enrichment attempts |
| action_label | TEXT | ADO-594 (migration 123): `did` / `said` / `coverage`; NULL = not labeled yet. Definitions: events-tracker PRD 14.2 |
| action_actor | TEXT | ADO-594: `trump` / `administration` / `ally` / `other` (whose action; a different job from primary_actor) |
| action_label_source | TEXT | ADO-594: `agent` / `backfill` / `human`. Trigger `stories_action_label_lock` keeps a human label: a write that does not come through `set_story_action_label()` gets the three label fields restored (the rest of the write goes through), and a label sent without a source gets `agent` |

**Key Indexes:**
- `stories_pkey` - Primary key on `id`
- `ix_stories_story_hash` - UNIQUE on `story_hash`
- `ix_stories_status_first_seen` - Composite on `(status, first_seen_at DESC)`

---

### `articles`
**Purpose:** Individual RSS articles from feeds
**Row Count:** ~3,100 articles

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT | Primary key (format: 'art-{uuid}') |
| url | TEXT | Article URL |
| url_hash | TEXT | Hash for deduplication |
| title | TEXT | Article headline |
| source_name | TEXT | Publication name |
| source_domain | TEXT | Domain of source |
| published_at | TIMESTAMPTZ | When article published |
| published_date | DATE | GENERATED from published_at |
| fetched_at | TIMESTAMPTZ | When RSS fetched |
| content | TEXT | Feed item text, longest RSS/Atom field, capped at 5,000 chars (`excerpt` = its first 500). PROD stored NULL for every row until migration 121 (October 3, 2026, ADO-597); older PROD rows have `excerpt` only |
| excerpt | TEXT | Article excerpt/description |
| content_type | TEXT | 'news_report', 'opinion', 'analysis' |
| guid | TEXT | RSS GUID for deduplication |
| primary_actor | TEXT | Main actor extracted |
| categories | TEXT[] | Array of categories |
| metadata | JSONB | Feed item metadata (author, feed_url, original_guid, categories). PROD stored `{}` for every row until migration 130 (ADO-600) |
| feed_id | TEST: BIGINT / PROD: TEXT | feed_registry.id of the feed the article came from (no FK on PROD). PROD stored NULL until migration 130 (ADO-600); the type differs between environments, so filter with `feed_id=eq.<id>`, never rely on numeric comparison |
| opinion_flag | BOOLEAN | Opinion piece; clustering applies an opinion penalty (scripts/rss/scoring.js). Written on TEST only: PROD's ingest RPC deliberately does not write it yet (ADO-600, changes clustering) |
| embedding_v1 | VECTOR(1536) | Article embedding, used to cluster the article and to recompute its story's centroid. No search index (ix_articles_emb_v1_hnsw dropped, migration 141). NULL either not embedded yet or retired |
| embedding_retired_at | TIMESTAMPTZ | ADO-646 (migration 143): when `retire_old_article_embeddings()` cleared `embedding_v1` because the whole story went 30+ days without a new article (never for a story first seen in the last 7 days). Every article of such a story is stamped, even one that never had an embedding. A weekly pass over all stories, continued from RSS run to RSS run (its place is kept in `maintenance_cursors`). The RSS run never embeds or saves an embedding over a stamped article |

**Deduplication:**
- Composite unique on `(url_hash, published_date)`
- Same URL on different days = allowed
- Same URL same day = upserted

---

### `article_story`
**Purpose:** Many-to-many junction
**Row Count:** ~3,000 mappings

| Column | Type | Description |
|--------|------|-------------|
| article_id | TEXT | FK to articles.id |
| story_id | BIGINT | FK to stories.id |
| is_primary_source | BOOLEAN | Is this the primary article |
| similarity_score | NUMERIC | Match confidence (0-100) |
| matched_at | TIMESTAMPTZ | When matched |

---

### `feed_registry`
**Purpose:** RSS feed configuration
**Row Count:** 18 active feeds

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key |
| feed_url | TEXT | RSS feed URL |
| feed_name | TEXT | Human-readable name |
| source_name | TEXT | Publication name |
| topics | TEXT[] | Topics feed covers |
| tier | INTEGER | Priority (1=highest, 3=lowest) |
| is_active | BOOLEAN | Currently processed |
| failure_count | INTEGER | Consecutive failures |
| etag | TEXT | HTTP ETag for caching |
| last_modified | TEXT | HTTP Last-Modified |
| last_fetched_at | TIMESTAMPTZ | Last fetch time |
| last_failed_at | TIMESTAMPTZ | Last failed fetch (migration 131, ADO-625); drives the daily retry of stopped feeds |
| last_item_published_at | TIMESTAMPTZ | Newest item date in the feed itself, stamped on every 200 fetch (migration 131, ADO-625). Per-feed liveness; the daily ingest alert names a working feed whose newest item is older than 7 days |

**Feed Tiers:**
- **Tier 1:** Major news (Reuters, AP, WaPo)
- **Tier 2:** Quality sources (Atlantic, Guardian)
- **Tier 3:** Aggregators/secondary

**Failure Handling:** at `failure_count >= 5` a feed leaves the normal selection and is retried once a day (when `last_failed_at` is over 24 hours old, up to 5 per run, after the healthy feeds). A success resets the count. See `scripts/rss/feed-health.js` (ADO-625).

---

### `feed_compliance_rules`
**Purpose:** Content limits for RSS feeds
**Migration:** `147_feed_compliance_rules_table.sql` (ADO-633) creates it where it is missing (PROD) and gives every feed without a rule the standard one. TEST's table predates the migration history.

| Column | Type | Description |
|--------|------|-------------|
| feed_id | BIGINT | Primary key; FK to feed_registry.id, ON DELETE CASCADE |
| source_name | TEXT | Display name only (joins use feed_id) |
| allow_full_text | BOOLEAN NOT NULL | Allow full text (default false = excerpt only) |
| max_chars | INTEGER NOT NULL | Content char limit. The column default is 1200, so always set 5000 explicitly |
| notes | TEXT | Notes about rule |

**Access:** service role only (RLS off, no anon or authenticated grants), like `feed_registry`. Readers: the RSS fetcher and the `admin-feeds` edge function.

**IMPORTANT:** All RSS feeds MUST have a compliance rule configured, inactive ones included. (Moved here from CLAUDE.md.) The admin Feeds tab marks an active feed without one as "missing".

**Current Standard:**
- Content limit: 5000 chars (matches article scraping limit from TTRC-258/260)
- Full text: `allow_full_text = false` (excerpts only for fair use)
- Enforcement: Automatic via RSS fetcher (`scripts/rss/fetch_feed.js`)

**When Adding New Feeds:**
```sql
-- Add compliance rule (REQUIRED)
INSERT INTO feed_compliance_rules (feed_id, max_chars, allow_full_text, source_name, notes)
VALUES (
  <feed_id>,
  5000,
  false,
  '<Source Name>',
  '5K char limit for RSS content - matches article scraping limit'
);
```

**How It Works:**
1. RSS fetcher queries `feed_compliance_rules` at fetch start
2. Extracts content from RSS fields: `content:encoded` OR `description` OR `summary`
3. Truncates to `max_chars` limit (5000) before database insert
4. Falls back to 5000 if the rule cannot be read (no row, or any read error)

**Note:** Even with the 5K RSS limit, full articles are also scraped (TTRC-258/260) for better AI summaries.

---

### `budgets`
**Purpose:** Daily API cost tracking

| Column | Type | Description |
|--------|------|-------------|
| day | DATE | Primary key |
| cap_usd | NUMERIC | The daily cap the admin page shows. The news job writes $5 (`DAILY_BUDGET_LIMIT`); the column default is still $50 |
| spent_usd | NUMERIC | Amount spent |
| openai_calls | INTEGER | API call count |

**Budget Enforcement:** Written and checked by the news job (`scripts/lib/openai-spend.js`), one row per UTC day

---

## Pardons Tracker Tables

### `pardons`
**Purpose:** Track presidential pardons with corruption analysis
**Row Count:** ~5 test records (MVP in development)
**Migration:** `056_pardons_table.sql`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (GENERATED ALWAYS AS IDENTITY) |
| recipient_name | TEXT | NOT NULL - Name of pardon recipient |
| recipient_slug | TEXT | Auto-generated from the name on insert, max 80 chars since migration 148 (internal: the site links pardons by id) |
| nickname | TEXT | Optional nickname |
| photo_url | TEXT | Optional photo URL |
| recipient_type | TEXT | 'person', 'group' or 'organization' (a company, migration 148; default: 'person') |
| recipient_count | INT | For groups only - how many people |
| recipient_criteria | TEXT | For groups only - who qualifies |
| pardon_date | DATE | NOT NULL - When pardon was granted |
| clemency_type | TEXT | 'pardon', 'commutation', 'pre_emptive' |
| status | TEXT | 'confirmed' or 'reported' |
| conviction_district | TEXT | DOJ ingestion field, in the court's own name ('Southern District of Florida'; several courts as '1. ...; 2. ...'). Normalized by scripts/lib/pardon-fields.js |
| case_number | TEXT | DOJ ingestion field |
| offense_raw | TEXT | Raw offense text from DOJ |
| crime_description | TEXT | Human-readable crime description |
| crime_category | TEXT | Enum: white_collar, obstruction, etc. |
| original_sentence | TEXT | Original sentence |
| conviction_date | DATE | When convicted |
| primary_connection_type | TEXT | Enum: mar_a_lago_vip, major_donor, etc. |
| secondary_connection_types | TEXT[] | Additional connections |
| corruption_level | SMALLINT | 1-5 "spicy" scale |
| research_status | TEXT | 'complete', 'in_progress', 'pending' |
| post_pardon_status | TEXT | 'quiet', 'under_investigation', 're_offended' |
| post_pardon_notes | TEXT | What happened after pardon |
| post_pardon_checked_at | TIMESTAMPTZ | Last post-pardon news check (migration 132, ADO-524): set at enrichment and by every daily recheck, hit or not |
| trump_connection_detail | TEXT | Connection explanation |
| donation_amount_usd | NUMERIC(14,2) | Donation amount if applicable |
| receipts_timeline | JSONB | Array of timeline events |
| summary_neutral | TEXT | AI: Factual summary |
| summary_spicy | TEXT | AI: Engaging summary |
| why_it_matters | TEXT | AI: Analysis |
| pattern_analysis | TEXT | AI: Pattern context |
| enriched_at | TIMESTAMPTZ | When AI enrichment ran |
| needs_review | BOOLEAN | Flag for manual review |
| primary_source_url | TEXT | Main source URL |
| source_urls | JSONB | Array of source URLs |
| source_system | TEXT | 'manual' or 'doj_opa' |
| source_key | TEXT | DOJ registry ID (for dedupe) |
| is_public | BOOLEAN | Publish gate (RLS filter) |
| search_vector | TSVECTOR | GENERATED full-text index |
| created_at | TIMESTAMPTZ | Row created |
| updated_at | TIMESTAMPTZ | Row updated (trigger) |

**Key Constraints:**
- `pardons_group_fields_chk` - Groups require count + criteria
- `pardons_donation_nonnegative` - Donation >= 0
- `pardons_receipts_timeline_is_array` - JSONB array check
- Partial unique: `(source_system, source_key) WHERE source_key IS NOT NULL`

**RPC `pardons_due_for_recheck(p_limit int default 10)`** (migration 132, ADO-524, service_role only): the pardons agent's daily recheck pool (prompt v1.4 Step 6.5). Published, enriched person pardons (not id 3, no group cards) whose `post_pardon_checked_at` is NULL or older than 14 days (pardoned within 180 days, or Jan 6: `primary_connection_type = 'jan6_defendant'`, `crime_category = 'jan6'`, or January 20, 2025 with a Capitol / January 6 offense) or 60 days (otherwise). Never-checked first, then oldest check; 1-10 rows with identity columns, `source_urls` and `pool_size`.

**Key Indexes:**
- `idx_pardons_search` - GIN on search_vector
- `idx_pardons_pardon_date_id_desc` - Composite pagination
- `idx_pardons_public_pardon_date_id_desc` - Partial index for public queries
- btree on: primary_connection_type, crime_category, corruption_level, recipient_type

**RLS Policies:**
- `pardons_anon_select` - Anon sees only `is_public = true`

---

### `pardon_story`
**Purpose:** Many-to-many junction linking pardons to news stories

| Column | Type | Description |
|--------|------|-------------|
| pardon_id | BIGINT | FK to pardons.id (CASCADE) |
| story_id | BIGINT | FK to stories.id (CASCADE) |
| link_type | TEXT | 'primary_coverage', 'background', 'related', 'mentioned' |
| linked_at | TIMESTAMPTZ | When link created |

**Primary Key:** `(pardon_id, story_id)`

**RLS Policies:**
- `pardon_story_anon_select` - Only show links to public pardons

---

## Fronts (Events) Tables

Added by migration 111 (ADO-546, applied on TEST 2026-08-19). Schema keeps the neutral
`events` naming; public copy says "fronts". Fronts are an aggregation layer above stories —
articles are never linked to fronts. **No stored counters:** `v_event_stats` derives everything.
Full column contract: PRD §6 (`docs/features/events-tracker/prd.md`).

### `events`
**Purpose:** One row per front (editorial storyline container)

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (identity) |
| slug | TEXT | UNIQUE, presentation only — never a join key |
| name | TEXT | "The Epstein Files" |
| dek | TEXT | One-paragraph standing summary |
| alarm_level | SMALLINT | 0-5 editorial (displays everywhere); CHECK 0-5, default 3 |
| tier | TEXT | CHECK: 'flagship', 'major', 'standard' |
| lifecycle | TEXT | CHECK: 'open', 'dormant', 'resolved'; resolved requires resolved_at |
| publish_state | TEXT | CHECK: 'draft', 'review', 'published'; published requires published_at |
| published_at / started_at / resolved_at | TIMESTAMPTZ | Editorial timestamps |
| created_by | TEXT | CHECK: 'agent', 'human' |
| enrichment_meta | JSONB | AI provenance |
| sweep_pattern | TEXT | (115, ADO-581) case-insensitive regex a story **headline** must match to be swept into this front; NULL = hand/agent-assigned only |
| sweep_coword | TEXT | (115) optional second regex the headline must also match (precision anchor, e.g. an election word); also gates `sweep_summary` |
| sweep_priority | SMALLINT | (115) lower wins when several fronts match one story; default 100 |
| sweep_summary | BOOLEAN | (115) also try `sweep_pattern` on `summary_neutral`, but ONLY for headlines matching `sweep_coword` (ungated summary matching on "midterm" pulled in every political summary) |
| main_line_alarm_floor | SMALLINT | RETIRED by rule v1.3 (migration 122, ADO-608): no longer read, all NULL. Was (115) rule v1.2: a member with `alarm_eff >= floor` is on the main line. CHECK 1-5. Kept so a rollback to 115 needs no DDL |
| agent_pattern | TEXT | (116, ADO-582) case-insensitive regex; a story whose headline **or** `summary_neutral` matches is a candidate for the front assignment agent (`front_agent_candidates`). Broader than `sweep_pattern` on purpose (the agent judges, the regex only bounds the pool). NULL = no agent pass. Seeded for Election Suppression only; tightened September 30, 2026 (current value + rollback: `scripts/maintenance/2026-09-30-ado-582-tighten-agent-pattern.sql`). Never re-run 116 PART D, it resets the seed |
| agent_definition | TEXT | (127, ADO-592) plain-language rubric the all-fronts assignment agent judges this front against. A front joins the agent only when published with both `agent_pattern` and `agent_definition`. Data, edited with UPDATE (definitions file `scripts/maintenance/2026-10-04-ado-592-front-definitions.sql`); apply changes outside the daily fronts run |
| created_at / updated_at | TIMESTAMPTZ | updated_at via set_updated_at() trigger |

**RLS:** `events_anon_select` — anon sees `publish_state='published'` only. Writes are service_role only.

**Sweep rules are data, not code** (migration 115): the eight seeded regexes (seven verbatim from the August 24 seed, election broadened) live on the rows. Tune recall with `UPDATE events SET sweep_pattern = ... WHERE slug = ...`; no migration needed.

### `event_updates`
**Purpose:** One row per editorial update on a front (AI-drafted or human-written, approval-gated)

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (identity) |
| event_id | BIGINT | FK → events (CASCADE); UNIQUE (id, event_id) backs the same-front FK |
| headline / body | TEXT | Editorial content |
| happened_at | TIMESTAMPTZ | When the development occurred |
| sort_key | BIGINT | Breaks happened_at ties |
| significance | TEXT | CHECK: 'major', 'minor' |
| approval_state | TEXT | CHECK: 'pending', 'approved', 'rejected'; decided states require decided_at + decided_by, pending forbids them |
| decided_at / decided_by | TIMESTAMPTZ / TEXT | The human gate; decided_by CHECK 'agent'/'human' |
| was_edited | BOOLEAN | Human edited the draft before approving (draft-quality metric) |
| created_by | TEXT | CHECK: 'agent', 'human' |
| enrichment_meta | JSONB | Provenance only, never queried |

**RLS:** `event_updates_anon_select` — anon sees approved updates on published fronts only.

### `story_event`
**Purpose:** Story→front membership. **PK is `story_id` ALONE — one front per story** (mirrors article_story)

| Column | Type | Description |
|--------|------|-------------|
| story_id | BIGINT | **PK**, FK → stories (CASCADE) |
| event_id | BIGINT | FK → events (CASCADE) |
| event_update_id | BIGINT | FK → event_updates (SET NULL) + composite FK (event_update_id, event_id) → event_updates (id, event_id) — an update link must belong to the same front |
| assigned_by | TEXT | CHECK: 'agent', 'human' |
| confidence | NUMERIC | CHECK 0-1 or NULL |
| assigned_at / reassigned_at | TIMESTAMPTZ | |
| reassigned_from_event_id | BIGINT | FK → events (SET NULL); makes assignment precision measurable |
| via_merge_id | BIGINT | (149, ADO-636) the `story_merge_audit` row of the merge that brought this front to the story; NULL = filed on the story itself |
| note | TEXT | (116, ADO-582) one-line rationale from the front assignment agent (`fronts-v1: ...`); NULL for sweep/hand rows. **Not anon-readable** |

**RLS:** `story_event_anon_select` — anon sees memberships of published fronts only. Since migration 116 the anon grant is **column-level** (every column except `note`, same treatment as `tracker_pin.note`): an anon `select=*` on this table fails by design; nothing public reads it directly (the views read `story_id`/`event_id`).
**Merges (149, ADO-636):** `merge_stories` moves the loser's row to the survivor when the survivor is on no front; otherwise the survivor keeps its own and the loser's row is deleted. The deleted or moved row is kept in `story_merge_audit.loser_front`, and `unmerge_story` puts it back. Trigger `trg_story_event_skip_merged` ignores an insert for a story that was merged away.

### `front_merge_backup_events` / `front_merge_backup_story_event` (ADO-610, created by a paste file, not a migration)
**Purpose:** Undo data for a front merge. `front_merge_backup_events` keeps each retired front's settings before the merge (publish_state, published_at, sweep_*, agent_pattern), PK (merge_tag, event_id). `front_merge_backup_story_event` keeps every moved membership (story_id, from_event_id), PK (merge_tag, story_id). Generic on `merge_tag` so later merges (ADO-592 front review) reuse them.
**RLS:** on, no policy; anon/authenticated grants revoked; service_role only.
**Current contents (October 4, 2026, TEST and PROD):** merge_tag `ado-610` - trump-crypto, qatar-jet, selling-the-white-house and kushners-deals merged into `trump-corruption` (flagship, sweep priority 15; PROD 318 members). The four old fronts are `draft` with no sweep or agent pattern. Rollback block: footer of `scripts/maintenance/2026-10-04-ado-610-trump-corruption-front.sql`.

### `v_event_stats` (view)
**Purpose:** All derived front stats — nothing derived is ever stored (PRD §6.5)

`event_id, story_count, source_count (article_story rows across members), update_count (approved only), last_activity_at (max member story last_updated_at), peak_alarm (COALESCE(alarm_level, severity map, 2) — rubric/admin QA only, never displays), days_since_update (whole days since last approved update's happened_at)`

`security_invoker = true` — anon reads inherit table RLS. GRANT SELECT to anon on all three tables + view (migration 046 auto-revoke countered).

### `tracker_pin`
**Purpose:** Per-entry Tracker main-line override — optional hand-curation on top of the rule (ADO-554)
**Migration:** `112_tracker_main_line.sql` (applied on TEST 2026-08-23)

| Column | Type | Description |
|--------|------|-------------|
| source | TEXT | PK part — `stories` / `eos` / `scotus` / `pardons` (CHECK) |
| entity_id | TEXT | PK part — TEXT on purpose: EO ids are VARCHAR on PROD, INTEGER on TEST (migration 108 drift) |
| pin | TEXT | `force_show` \| `force_hide` (CHECK) |
| note | TEXT | Optional admin breadcrumb (why pinned) |
| created_at / updated_at | TIMESTAMPTZ | updated_at via `set_updated_at()` trigger |

**RLS:** anon SELECT policy with a **column-level grant on `source`, `entity_id`, `pin` only** — pin existence is public curation data (a force_shown row renders publicly), but `note` is an admin breadcrumb and is NOT anon-readable. Writes service_role only. ADO-547 ships the admin editor.

### `tracker_main_line` (table, migration 138 — ADO-642)
One row per story on the Tracker main line: `story_id BIGINT PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE`. Written ONLY by `refresh_tracker_derived()` (inserts/deletes the differences from `v_tracker_main_line_rule`); it never updates `stories`, so a flip costs a tiny row instead of a full stories row rewrite through every index and trigger. Anon SELECT (explicit grant + RLS policy, read through `v_tracker_stories`); service_role write.
- **Homepage read:** `v_tracker_stories.main_line` = `EXISTS (tracker_main_line row)`. `main_line=is.true` walks `idx_stories_tracker_spine (first_seen_at DESC, id DESC) INCLUDE (primary_headline, alarm_level, severity) WHERE status = 'active' AND summary_neutral IS NOT NULL` newest first (index-only, no sort). The same index serves the alarm-filter views.
- **Service-role reads of `stories`:** the computed field `on_main_line(stories)` — `select=...,main_line:on_main_line` or `on_main_line=is.true` (admin-fronts edge function, social drafts). service_role only.

### `stories.main_line` (column, migration 113 — ADO-570; retired by 138)
**No longer written since migration 138**: frozen at its value when 138 ran; a later migration drops it. Do not read it, use `tracker_main_line` (above). Its partial index `idx_stories_tracker_main_line` was dropped by 138.

### `tracker_stats` (table, migration 113)
One row (`id = 1`, CHECK-enforced): `developments`, `alarm5_last30`, `open_fronts`, `refreshed_at`. The masthead tally; replaces 9 `HEAD count=exact` requests per page load. Counts are as of `refreshed_at`. Anon SELECT (explicit grant + RLS policy); service_role write.

### `v_tracker_main_line_rule` (view, migration 113, v1.2 in 115, v1.3 in 122, v2 in 126) — service_role only
**Rule v2 (migration 126, ADO-594 S4):** pins win; `action_label = coverage` is off; a published-front member is on at alarm_eff 4+ (any other label); an unlabeled loose end needs alarm_eff 5 (v1.3, while the label backfill runs); a loose end `did` by trump/administration is on at 3+, `said` at 4+; ally/other loose ends are off at every level. With no labels written v2 equals v1.3. Rollback = re-run 122.

**The single definition of the rule** (moved verbatim from the 112 `v_tracker_stories`; 115 added the per-front floor clause). Returns `id, main_line`. NOT `security_invoker`: it carries `events.publish_state = 'published'` explicitly so the refresh (SECURITY DEFINER, bypasses RLS) scores draft-front members as loose ends exactly as anon saw them. Edit the rule here and nowhere else.

### `refresh_tracker_derived(p_max_rows integer DEFAULT NULL)` (function, migration 113; batches since 136) — service_role only
Applies the rule view to `stories.main_line` (changed rows only), clears the flag on rows that left scope, upserts `tracker_stats`. Returns `(rows_changed, took_ms, more_pending)`. `p_max_rows` caps the changed rows per call (rule rows first, then drop-offs, newest id first); `more_pending` = the batch was full, call again. NULL (or no argument) = every changed row at once, the pre-136 behaviour, used by the admin edge functions, the fronts routine and hand-run SQL. Why batches (ADO-638): the API cancels a statement after about 8 seconds, and a backlog of ~3,100 flags needed ~76 seconds in one UPDATE, so every run timed out from November 10 to 25, 2026 (homepage frozen). A function-level `SET statement_timeout` would not help: the timer is armed before the function starts. Called by `scripts/maintenance/refresh-tracker.js` (50 rows per call, halves on a timeout down to 10, up to 4 minutes, Discord alert on failure or when it falls behind) as the `if: always()` last step of all five pipeline workflows, by the fronts seed SQL, and (required) after any admin pin/front write. Stats predicates mirror `SPECS` in `src/lib/timeline.ts` — change both in the same commit.

### `assign_fronts_sweep(p_since TIMESTAMPTZ)` (function, migration 115 — ADO-581) — service_role only
Deterministic regex sweep of active stories with **no** `story_event` row into fronts, using `events.sweep_*`. One front per story (lowest `sweep_priority` wins); inserts `assigned_by='agent', confidence=0.8`; `ON CONFLICT (story_id) DO NOTHING`, so hand and agent assignments are never overwritten. Draft fronts sweep too (publish_state gates every public read). `p_since = NULL` sweeps everything (backfill); a timestamp limits the pool to stories whose `first_seen_at`, `last_updated_at` or `last_enriched_at` is at or after it. Returns `(slug, assigned)` per front that gained members plus a `_candidates` row with the pool size, so a quiet run reads "0 of N". Runner: `scripts/maintenance/assign-fronts.js` (48h lookback by default, `--all`, `--since <iso>`, `--hours N`), the `if: always()` step **before** `refresh-tracker.js` in all five pipeline workflows; an RPC error writes `pipeline_skips front_assignment/sweep_failed` and exits 0. Superseded the one-time seed `scripts/maintenance/2026-08-24-ado-554-prod-fronts-seed.sql` (closes ADO-557).

### `front_agent_candidates(p_slug TEXT, p_limit INTEGER DEFAULT 25)` (function, migration 116 — ADO-582) — service_role only
The candidate pool for the **front assignment agent** (`docs/features/fronts-claude-agent/prompt-v1.md`, a daily claude.ai routine, Election Suppression only for now). Returns active, enriched (`summary_neutral IS NOT NULL`) stories with **no** `story_event` row whose headline or `summary_neutral` matches `events.agent_pattern` for `p_slug`, **excluding** stories the agent already declined since their last update (a `pipeline_skips` row with `pipeline='front_assignment'`, `reason='agent_declined'`, `entity_type='story'`, `metadata->>'front' = p_slug`, `created_at >= last_updated_at`). Newest first; every row carries `pool_size` (total before `LIMIT`) and the front's `event_id` so the prompt never hardcodes an id. Paging is by exhaustion: each judged story leaves a `story_event` or `pipeline_skips` row, so the next call returns only what is left (no OFFSET). The agent ends its run with `refresh_tracker_derived()` so assignments reach the main line the same day. Decline rows use the exact `PIPELINES.FRONT_ASSIGNMENT` / `REASONS.AGENT_DECLINED` strings from `scripts/lib/skip-reasons.js`; `qa:fronts` asserts the prompt, the constants and this function's filter agree.

### `stories_needing_enrichment(p_limit INTEGER DEFAULT 40, p_cooldown_hours INTEGER DEFAULT 12, p_max_failures INTEGER DEFAULT 3)` (function, migration 117 v5 — ADO-584) — service_role only
The candidate pool for the **Stories Enrichment Agent** (`docs/features/stories-claude-agent/prompt-v1.md` Step 2, the 2-hourly claude.ai routine). Returns active stories with at least one `article_story` row, each with a `reason`: **`never_enriched`** (`last_enriched_at IS NULL`), or Claude-agent-enriched (`enrichment_meta->>'source' = 'claude-agent'`) past the cooldown and one of **`new_articles`** (an `article_story.matched_at` after the evidence watermark), **`merged`** (a `story_merge_audit` merge/unmerge on this survivor after the watermark — `merge_stories` repoints rows without touching `matched_at`), or **`retry_failed`** (last attempt failed or still no `summary_neutral`, under `p_max_failures`). The **evidence watermark** is DB-issued: the RPC returns `evidence_as_of` = the later of the newest `matched_at` and the newest merge/unmerge time, the agent echoes it verbatim into `enrichment_meta.evidence_as_of` on every **successful** write, and the next call compares against it (falls back to `last_enriched_at`). A **failed** attempt must not move the watermark (v4): the RPC also returns `prior_evidence_as_of` (the watermark it used), the failure write echoes that into `evidence_as_of` and records what it saw in `enrichment_meta.attempt_evidence_as_of`. A key that is present with JSON `null` (first attempt failed, v5) means nothing has been seen: watermark NULL, every article is new; only a missing key falls back to `last_enriched_at`. Pending evidence therefore stays in `new_article_ids` until a success; the uncapped `new_articles`/`merged` branches fire only on evidence newer than the last attempt, so `p_max_failures` still stops a story that keeps failing on the same evidence. It must cover merge times too, or a merged survivor re-qualifies every cooldown forever. `new_article_ids` (all of it, newest first — no cap since v4, because the watermark advances past every listed article) names the evidence that re-qualified the story — post-watermark attaches plus the articles a still-standing merge brought in — and the prompt's Step 3B fetches them by id (newest 6 in full, the rest at title/source/excerpt level), because its top-6-by-similarity read can miss them while the watermark advances past them. Excludes legacy GPT output (no `source` marker) and stories with no linked articles. Oldest-enriched first, never-enriched first of all; rows also carry `new_article_count`, `pool_size` (total before `LIMIT`) and the exact `last_enriched_at` the Step 6 concurrency guard needs. Replaced the prompt's inline `stories?...or=(last_enriched_at...)` filter, which re-enriched every Claude-enriched story older than 12 hours regardless of change — with ~15,000 active stories that never close, that rewrote July/August stories forever (September 18, 2026). `qa:agent-prompts` guards the prompt/RPC contract.

**Migration 124 (ADO-594 S2):** also returns `action_label_source` (last column). The Stories agent (claude-v1.1) leaves `action_label`, `action_actor` and `action_label_source` out of its PATCH when it is `human`; on success it writes both labels with source `agent`, on failure none of the three. The prompt stops with no writes if the column is missing.

### `front_agent_candidates_all(p_limit INTEGER DEFAULT 25, p_days INTEGER DEFAULT 30)` (function, migration 127, window added by 135 — ADO-592) — service_role only
Pool for the all-fronts assignment agent: active enriched stories with no `story_event` row, not labeled `coverage` (unlabeled stay in, ADO-594 S7), new or changed (`COALESCE(last_updated_at, first_seen_at)`) in the last `p_days` days (NULL = no window; the script's `FRONTS_POOL_DAYS` env sets it), whose headline or `summary_neutral` matches the `agent_pattern` of at least one agent front, newest change first (135; 127 sorted by `first_seen_at`). Returns `matched_fronts` (slugs by sweep priority) plus the labels. Declines (`pipeline_skips` front_assignment/agent_declined since the story last changed) hide it per front: `metadata.front = 'none'` hides it from each front in `metadata.judged_fronts`; old ADO-582 declines (`metadata.front = <slug>`) from that front only. The election-only `front_agent_candidates` (116) stays until the fronts-v2 prompt is on main.
**Why the window (135):** PROD keeps ~16,700 stories `active`, and regex-matching every one against every front hit the API statement timeout (57014) on every run from October 25 to November 2, 2026, so the agent judged nothing. Never re-run 127 after 135: it recreates the one-argument version beside the two-argument one and PostgREST then refuses `{p_limit}` calls as ambiguous (PGRST203).

### Admin Fronts tab RPCs (migration 134 — ADO-547) — service_role only
Called only by the password-gated `admin-fronts` edge function (the admin Fronts tab), which runs `refresh_tracker_derived()` after every membership or pin write.
- `admin_assign_stories_to_front(p_story_ids BIGINT[], p_event_id BIGINT, p_move BOOLEAN DEFAULT false, p_from_event_ids BIGINT[] DEFAULT NULL)`: files up to 200 stories, one result row each (`assigned | moved | already_on_front | on_other_front | story_not_found | story_not_active`). A move must name, per story and in the same order, the front the admin saw it on (`p_from_event_ids`); a story found elsewhere by then is reported `on_other_front` and left alone (a stale screen never overwrites a newer assignment). A move sets `reassigned_at`, keeps the FIRST `reassigned_from_event_id`, and clears `event_update_id` (composite FK) and `confidence`. Merged or closed stories are refused.
- `admin_set_update_stories(p_event_id BIGINT, p_update_id BIGINT, p_story_ids BIGINT[])`: sets exactly these stories (those on the front) as the stories of one front update. Link and unlink run in one transaction behind a lock on the `event_updates` row, so concurrent saves of the same update cannot each remove the other's links. Returns JSONB `{linked, not_on_front, taken_from_other_update, unlinked}`; P0002 when the update is not on that front.
- `admin_unassign_stories(p_story_ids BIGINT[], p_event_id BIGINT)`: removes from ONE front only (`removed | not_on_front`), plus `sweep_would_refile`. A removal is not sticky: the sweep or the agent can file the story again.
- `admin_check_front_pattern(p_pattern TEXT)`: NULL when the pattern compiles as a `~*` regex, else the Postgres error text. Used before saving `sweep_pattern`, `sweep_coword` and `agent_pattern`.
- `admin_preview_front_rule(p_pattern, p_coword, p_summary, p_kind, p_days, p_event_id)`: read-only counts (this front / other front / none) and up to 10 sample headlines for a sweep or agent rule over active enriched stories first seen in the last 1-90 days. It has no statement timeout of its own; admin-only.

Front updates (`event_updates`) and `tracker_pin` rows are written by the same edge function through plain service-role writes (whitelisted fields, ADO-547 AC5/AC6); only an update's story links go through `admin_set_update_stories`.

### `label_backfill_candidates(p_limit)` / `record_action_labels(p_run_id, p_rows)` (functions, migration 125 — ADO-594 S3) — service_role only
The one-time label backfill: pool of unlabeled active enriched stories (headline, summary, primary_actor, alarm; never content), newest first, 1-50 rows; and the atomic page writer, which checks every row first, writes source `backfill` only where `action_label IS NULL`, and logs skipped (`already_labeled`, `story_not_found`) and uncertain rows to `pipeline_skips` (`label_backfill`). Writer: `scripts/maintenance/label-backfill-db.js`; prompt: `docs/features/events-tracker/label-backfill-prompt.md`.

### `set_story_action_label(p_story_id BIGINT, p_label TEXT, p_actor TEXT, p_unlock BOOLEAN DEFAULT false)` (function, migration 123 — ADO-594 S1) — service_role only
The ONLY way to set a human action label (source becomes `human`) or unlock one (`p_unlock = true`: label kept, source back to `agent`, so the next re-enrichment relabels). Sets the transaction-local flag `app.label_admin` around its own UPDATE and switches it off again. Admin only (S8); no agent prompt may call it. Guards against accidental overwrites, not against service-key code.

### `v_tracker_stories` (view)
**Purpose:** The Tracker spine's stories read path (ADO-554, PRD §12 anchor principle). Since migration 113 it reads the STORED `main_line` flag through a plain front join — no window function, no rule logic.

`id, primary_headline, first_seen_at, alarm_level, severity, front_id, front_name, front_slug, tracker_pin, main_line, action_label, action_actor` (123 appended the two labels; 113 dropped `front_opening` and `alarm_eff`; nothing read them)

**The rule (v1.3, migration 122 — ADO-608, October 3, 2026)** (evaluated by `v_tracker_main_line_rule`, applied by the refresh): `force_show` pin → true; `force_hide` → false; no published front (loose end) → `alarm_eff = 5`; member of a published front → `alarm_eff >= 4`. Nothing else: the v1.1/v1.2 front opening, new-peak and per-front floor clauses are retired (on PROD they put 63 alarm-3 Election Suppression items on the September homepage while hiding every later alarm-4 Iran development). Alarm-3 front members live on their front page (ADO-548). `alarm_eff` = COALESCE(alarm_level, severity map, 2) — same fallback as the adapters and `v_event_stats`. Bakes in `status = 'active' AND summary_neutral IS NOT NULL`; term scoping stays client-side. EO/SCOTUS/pardon rows: the frontend bar is `MAIN_LINE_SOURCE_ALARM` (4) in `src/lib/timeline.ts`.

`security_invoker = true` — for anon, unpublished fronts' members count as loose ends (RLS hides the membership), by design. EO/SCOTUS/pardon rows have no front membership; the frontend applies their loose-end rule + pins client-side from `tracker_pin`.

---

### `social_posts` (table, migration 114 — ADO-572)
**Purpose:** Social automation ledger — one row per (platform, entity) ever. `status` is the approve-then-post queue: `draft` → Josh approves in the admin Social tab → `approved` → poster (ADO-573) → `posted` / `failed`. `rejected` never posts. PRD: `docs/features/growth/prd-social-automation.md`.
**Migration:** `114_social_posts.sql`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT identity | PK; the queue cursor (`lt('id', cursor)`) |
| platform | TEXT | `facebook` \| `bluesky` \| `x` \| `threads` (CHECK) |
| entity_type | TEXT | `story` \| `eo` \| `scotus` \| `pardon` \| `digest` (CHECK) |
| entity_id | TEXT | TEXT on purpose: EO ids are VARCHAR on PROD, INTEGER on TEST (migration 108 drift) |
| status | TEXT | `draft` \| `approved` \| `rejected` \| `posted` \| `failed` (CHECK, default `draft`) |
| copy | TEXT | Post text (PRD §5 template; Josh's edits are stored here; never contains em dashes) |
| link_url | TEXT | Public URL with `utm_source=facebook&utm_medium=social&utm_campaign=auto` |
| image_url | TEXT | `/api/og-image/<route>/<id>.png` receipt card (ADO-571) |
| post_id / post_url | TEXT | Set by the poster on success |
| error / attempts | TEXT / SMALLINT | Poster failure bookkeeping (stops after 3) |
| created_at / updated_at | TIMESTAMPTZ | updated_at via `set_updated_at()` trigger |
| approved_at / posted_at | TIMESTAMPTZ | |

`UNIQUE (platform, entity_type, entity_id)` is the idempotency boundary: `scripts/social/draft-posts.js` treats 23505 as "already drafted" (recorded to `pipeline_skips` as `social_draft/already_drafted`). Index `social_posts_status_id_idx (status, id DESC)` serves the queue reads.

**Access:** service_role only — RLS on, no policies, no anon grants. The admin dashboard reads/writes through the password-gated `admin-social` edge function.

### `social_state` (table, migration 114 — ADO-572)
Key/value state for social automation. Seeded keys: `draft_watermark_story`, `draft_watermark_eo`, `draft_watermark_pardon` (ISO timestamps; seeded to the migration's `now()` so history before go-live is never drafted — `draft-posts.js --since <iso>` is the deliberate backfill). service_role only.

---

## SCOTUS Tracker Tables

### `scotus_cases`
**Purpose:** Track Supreme Court decisions with AI enrichment
**Row Count:** ~12 cases (MVP in development)
**Migration:** `066_scotus_cases.sql`
**Data Source:** CourtListener API

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (GENERATED ALWAYS AS IDENTITY) |
| courtlistener_cluster_id | BIGINT | UNIQUE NOT NULL - CourtListener cluster ID |
| courtlistener_docket_id | BIGINT | CourtListener docket ID |
| case_name | TEXT | NOT NULL - Full case name |
| case_name_short | TEXT | Short name (e.g., "Connelly") |
| case_name_full | TEXT | Full case name with parties |
| docket_number | TEXT | e.g., "No. 23-146" |
| term | TEXT | SCOTUS term year (e.g., "2024") |
| decided_at | TIMESTAMPTZ | Decision date |
| argued_at | TIMESTAMPTZ | Oral argument date |
| citation | TEXT | Best citation (e.g., "599 U.S. 123") |
| vote_split | TEXT | "6-3" format (nullable, SCDB data sparse) |
| majority_author | TEXT | Justice who wrote majority/plurality |
| dissent_authors | TEXT[] | Array of dissenting justices |
| syllabus | TEXT | Case syllabus extracted from opinion |
| opinion_excerpt | TEXT | First ~500 chars if no syllabus |
| issue_area | TEXT | Classification (justice_legal, voting_rights, etc.) |
| petitioner_type | TEXT | individual, corporation, government |
| respondent_type | TEXT | individual, corporation, government |
| ruling_impact_level | SMALLINT | 0-5 impact scale (from enrichment) |
| ruling_label | TEXT | Short ruling description |
| who_wins | TEXT | Winning party description |
| who_loses | TEXT | Losing party description |
| summary_spicy | TEXT | AI: Engaging summary |
| why_it_matters | TEXT | AI: Impact analysis |
| dissent_highlights | TEXT | AI: Key dissent points |
| evidence_anchors | TEXT[] | AI: Quote citations |
| is_public | BOOLEAN | NOT NULL DEFAULT false - Publish gate |
| enriched_at | TIMESTAMPTZ | When AI enrichment ran |
| prompt_version | TEXT | Enrichment prompt version |
| source_url | TEXT | CourtListener page URL |
| pdf_url | TEXT | Opinion PDF URL |
| created_at | TIMESTAMPTZ | Row created |
| updated_at | TIMESTAMPTZ | Row updated (trigger) |

**Key Constraints:**
- UNIQUE on `courtlistener_cluster_id` (idempotent upserts)
- CHECK on `ruling_impact_level` (0-5 range)

**Key Indexes:**
- `idx_scotus_cases_term` - btree on term
- `idx_scotus_cases_decided` - btree on decided_at DESC
- `idx_scotus_cases_impact` - btree on ruling_impact_level
- `idx_scotus_cases_issue` - btree on issue_area
- `idx_scotus_cases_unenriched` - Partial: unenriched public cases
- `idx_scotus_cases_public` - Partial: public cases only

**RLS Policies:**
- `scotus_cases_anon_select` - Anon sees only `is_public = true`
- `scotus_cases_service_all` - Service role has full access

---

### `scotus_sync_state`
**Purpose:** Pagination checkpoint for CourtListener API fetching (singleton table)

| Column | Type | Description |
|--------|------|-------------|
| id | INT | Primary key (always 1 - singleton) |
| next_url | TEXT | CourtListener pagination URL |
| last_date_filed | DATE | Most recent case date seen |
| last_fetch_at | TIMESTAMPTZ | Last fetch timestamp |
| total_fetched | INT | Running count of cases fetched |
| updated_at | TIMESTAMPTZ | Row updated (trigger) |

**Constraint:** `CHECK (id = 1)` ensures singleton

---

## Supporting Tables

### `executive_orders`
**Purpose:** Presidential executive order tracking. Enriched by the EO Claude Agent (ADO-476/477/478/479).

**⚠️ `id` type drift (ADO-542):** TEST = INTEGER identity; PROD = VARCHAR(50) with DB default `'eo_' || gen_random_uuid()` (migration 108). Both envs auto-generate — scripts must NEVER set `id` client-side, and code must treat EO ids as opaque strings.

**Agent-writes (v1 prompt — canonical):**

| Column | Type | Description |
|--------|------|-------------|
| section_what_they_say | TEXT NOT NULL | 150-200 words, neutral framing |
| section_what_it_means | TEXT NOT NULL | 150-200 words, editorial |
| section_reality_check | TEXT NOT NULL | 100-150 words |
| section_why_it_matters | TEXT NOT NULL | 100-150 words |
| alarm_level | SMALLINT | 0-5, canonical severity. Drives frontend labels via `tone-system.json` |
| severity_rating | VARCHAR | **Server-derived** from `alarm_level` via `supabase/functions/_shared/eo-severity.ts`. Never directly editable. (`critical`/`high`/`medium`/`low`/null) |
| category | EO_CATEGORY enum | One of: `immigration_border`, `environment_energy`, `health_care`, `education`, `justice_civil_rights_voting`, `natsec_foreign`, `economy_jobs_taxes`, `technology_data_privacy`, `infra_housing_transport`, `gov_ops_workforce` |
| regions | TEXT[] NOT NULL | ≤ 3 entries |
| policy_areas | TEXT[] NOT NULL | ≤ 3 entries, Title Case |
| affected_agencies | TEXT[] NOT NULL | ≤ 3 entries, standard acronyms |
| action_tier | TEXT | `direct` / `systemic` / `tracking` |
| action_confidence | INTEGER | 1-10 |
| action_reasoning | TEXT NOT NULL | One-sentence explanation |
| action_section | JSONB | `{title, actions[]}` when direct/systemic; **null** when tracking |
| enriched_at | TIMESTAMPTZ | Set on successful agent run |
| prompt_version | TEXT | `v1` for agent-written rows; NULL signals "needs (re-)enrichment" |
| enrichment_meta | JSONB | `{model, source, enriched_at, prompt_version, signing_statement_used}` |

**System fields:**

| Column | Type | Description |
|--------|------|-------------|
| id | INTEGER | Primary key |
| order_number | VARCHAR | EO number (e.g., "14343") |
| date | DATE | Signing date |
| title | TEXT | Order title |
| source_url | TEXT | Federal Register URL |
| created_at | TIMESTAMPTZ | Row inserted |
| updated_at | TIMESTAMPTZ | Auto-incremented `BEFORE UPDATE` (migration 092) — supports admin optimistic locking |
| added_at | TIMESTAMPTZ | Discovery timestamp |
| archived | BOOLEAN | Exists, not surfaced by admin tab |
| archive_reason | TEXT | Exists, not surfaced by admin tab |
| verified | BOOLEAN | Exists, not surfaced by admin tab |

**Admin publish gate (added by migration 092 — ADO-480):**

| Column | Type | Description |
|--------|------|-------------|
| is_public | BOOLEAN NOT NULL DEFAULT false | Canonical "is this EO visible on the public site?" Backfilled to `true` for all pre-migration rows. New rows require explicit admin publish. Filtered by `public/eo-app.js` via `is_public=eq.true`. |
| needs_manual_review | BOOLEAN NOT NULL DEFAULT false | Row-level flag synced from `executive_orders_enrichment_log.needs_manual_review` via DB trigger on `status='completed'` writes. Cleared by admin publish / "Mark reviewed" (durable acknowledgment). Advisory since migration 128 (October 6, 2026): the trigger no longer touches `is_public`, so a flagged EO stays published and shows in the admin Needs Review tab (092-127 auto-unpublished on flag). |

**Triggers:**
- `eo_set_updated_at` (BEFORE UPDATE) — auto-advances `updated_at` so admin CAS works
- `eo_log_sync_needs_review_insert` (AFTER INSERT on `executive_orders_enrichment_log`, WHEN `status='completed'`)
- `eo_log_sync_needs_review_update` (AFTER UPDATE OF status on `executive_orders_enrichment_log`, WHEN `status='completed' AND OLD.status IS DISTINCT FROM 'completed'`)
- Existing `lock_enriched_at` (migration 023) — passes through re-enrich `prompt_version=NULL, enriched_at=NULL` writes via NULL-comparison short-circuit

**Indexes:**
- `idx_eo_publish_state` — `(prompt_version, is_public, needs_manual_review)` supports admin tab predicates

**Legacy fields (old GPT pipeline, dead weight — scheduled for drop in ADO-481 after PROD re-enrichment):**

`summary`, `spicy_summary`, `shareable_hook`, `severity_label_inapp`, `severity_label_share`, `eo_impact_type`, `agencies_affected`, `impact_areas`, `severity`, `policy_direction`, `implementation_timeline`, `implementation_status`, `impact_score`, `legal_challenges`, `related_orders`, `description`, `federal_register_url`, `pdf_url`, `citation`, `publication_date`, `document_number`, `source`, `type`

Admin tab ignores all of them (never selects, never writes). Public frontend renders labels from `tone-system.json` via `alarm_level`, NOT from `severity_label_*` fields.

---

### `executive_orders_enrichment_log`
**Purpose:** Per-EO enrichment observability for the EO Claude Agent (ADO-476)
**Migration:** `20260415000000_executive_orders_enrichment_log.sql`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (BIGSERIAL) |
| eo_id | INTEGER | FK to executive_orders.id (ON DELETE CASCADE) |
| prompt_version | TEXT | Enrichment prompt version (e.g., 'v1') |
| run_id | TEXT | Links rows from same agent run |
| status | TEXT | 'running', 'completed', or 'failed' |
| duration_ms | INTEGER | Enrichment time in milliseconds |
| needs_manual_review | BOOLEAN | Default false — flagged for admin review |
| notes | TEXT | Free-form notes (nullable) |
| created_at | TIMESTAMPTZ | When enrichment started |

**Key Indexes:**
- `idx_eo_enrichment_log_created_at` — `created_at DESC`
- `idx_eo_enrichment_log_eo_id_created_at` — `(eo_id, created_at DESC)`

**RLS Policies:** RLS enabled, no SELECT policies — blocks anon/authenticated, service_role bypasses

---

### `stories_enrichment_log`
**Purpose:** Per-story enrichment observability for the Stories Claude Agent (ADO-528)
**Migration:** `098_stories_enrichment_log.sql`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (BIGSERIAL) |
| story_id | BIGINT | FK to stories.id (ON DELETE CASCADE) — **nullable**: NULL = run-level heartbeat row on a healthy 0-candidate cycle (unlike EO's `eo_id`, which is NOT NULL — Stories runs 12x/day vs EO's 1x/day, so empty runs are common, not rare) |
| prompt_version | TEXT | Enrichment prompt version (e.g., 'claude-v1') |
| run_id | TEXT | Links rows from same agent run |
| status | TEXT | 'running', 'completed', or 'failed' |
| duration_ms | INTEGER | Enrichment time in milliseconds |
| needs_manual_review | BOOLEAN | Default false — flagged for admin review |
| notes | TEXT | Free-form notes (nullable) |
| created_at | TIMESTAMPTZ | When enrichment started |

**Key Indexes:**
- `idx_stories_enrichment_log_created_at` — `created_at DESC`
- `idx_stories_enrichment_log_story_id_created_at` — `(story_id, created_at DESC)`

**RLS Policies:** RLS enabled, no SELECT policies — blocks anon/authenticated, service_role bypasses

---

### `clustering_judge_log`
**Purpose:** One row per Clustering Judge verdict + run heartbeats; audit trail behind the admin Judge tab (ADO-533/537)
**Migrations:** `100_clustering_judge.sql`, widened by `104`/`105`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (identity) |
| created_at | TIMESTAMPTZ | Verdict time |
| source | TEXT | CHECK: 'inline', 'judge-agent', 'manual' ('manual' added by 104 = admin Judge tab action) |
| story_id_a / story_id_b | BIGINT | The pair; NULL on run-level heartbeat rows |
| headline_a / headline_b | TEXT | Snapshots (survive later merges/edits) |
| verdict | TEXT | CHECK: 'merge', 'keep', 'uncertain', 'unmerge' ('unmerge' added by 105) |
| confidence | NUMERIC | 0–1, nullable |
| rationale | TEXT | Judge reasoning |
| centroid_sim | NUMERIC | Decision-time similarity |
| merged | BOOLEAN | TRUE only when merge_stories actually ran (false on unmerge rows) |
| dry_run | BOOLEAN | TRUE when run was dry-run |
| run_id | TEXT | Per-run drill-down |

**RLS:** enabled, no anon/authenticated grant — admin tab reads via `admin-judge-log` edge function (service_role).
**Writers:** the inline pipeline (`source='inline'`), the admin Judge tab (`'manual'`), and — since prompt v1.2 (ADO-583, September 19, 2026) — the Clustering Judge **executor** (`scripts/clustering/execute-judge-verdicts.js` via `.github/workflows/judge-executor.yml`) on behalf of the Judge agent (`'judge-agent'`); the agent itself no longer writes. Rationale prefixes written by the executor are contractual: `deferred:` (cap / chained merge, retried next run), `failed:` (merge_stories `ok:false`, retried once), `escalated:` (second failure, logged as `uncertain`), `transient:` (HTTP/transport failure - retried, never counts toward escalation), `skipped:` (loser already merged). An executed merge whose survivor/loser the executor flipped (older `first_seen_at` survives) carries the suffix `[executor: survivor/loser flipped - story N is older]`. On a workflow re-run the executor rebuilds "what merged this run" from `story_merge_audit` (by `run_id`), not from this table.

---

### `daily_check_claims`
**Purpose:** One row per daily health check per day, so each daily check (ingest health; the Stories flag digest until December 21, 2026) runs once a day whichever run of the RSS Pipeline Health Check starts it: the Netlify daily start, the GitHub fallback, or a manual run (ADO-645)
**Migration:** `139_daily_check_claims.sql`

| Column | Type | Description |
|--------|------|-------------|
| check_name | TEXT | `'ingest_health'` or `'stories_review'` (`DAILY_CHECKS` in `scripts/lib/daily-check-claim.js`); CHECK `^[a-z_]{1,40}$`. Primary key with slot_date |
| slot_date | DATE | UTC date of the 12:00 UTC boundary that ends the day's digest slot (`dailySlot`) |
| status | TEXT | `running`, `done` or `failed` |
| run_id | TEXT | Run holding the claim: `<GitHub run id>-<attempt>`, or `local-...` |
| claimed_at | TIMESTAMPTZ | When the current holder claimed it |
| finished_at | TIMESTAMPTZ | When it was marked done or failed (NULL while running) |
| attempts | INTEGER | Runs that have held it; above 1 = a failed or stale claim was taken over, or a forced re-run |

**Functions (service_role only):** `claim_daily_check(p_check_name, p_slot_date, p_run_id, p_force)` claims atomically (`INSERT ... ON CONFLICT DO UPDATE ... WHERE`), taking over a `failed` claim, a `running` claim older than 30 minutes, or any claim when `p_force`; returns `claimed` plus the holder. `finish_daily_check(p_check_name, p_slot_date, p_run_id, p_status)` marks the caller's own running claim `done` or `failed`. A run that loses the claim writes `pipeline_skips` `daily_health_check/already_claimed`.
**RLS:** enabled, no anon/authenticated access. About 730 rows a year; no cleanup needed.

---

### `routine_heartbeats`
**Purpose:** One row per run for Claude routines that have no run-level log (ADO-624), so the routine silence check can tell a quiet day from a dead routine
**Migration:** `129_routine_heartbeats.sql`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (identity) |
| routine | TEXT | `'eo'` (EO agent, curl POST in Step 1) or `'fronts'` (front agent, `front-agent-db.js heartbeat`); CHECK `^[a-z_]{1,40}$` |
| run_id | TEXT | The run's id, nullable, at most 100 chars |
| created_at | TIMESTAMPTZ | Insert time |

**RLS:** enabled, no anon/authenticated grant. **Reader:** `scripts/monitoring/alert-routine-silence.js` (newest row per routine, `limit=1`). SCOTUS and Pardons do not write here: their run logs already get a row on every run.

---

### `story_merge_audit`
**Purpose:** Pre-merge snapshot of the loser story's `article_story` membership so a wrong merge can be reversed (ADO-533; consumed by `unmerge_story`, ADO-537)
**Migrations:** `101_clustering_judge_hardening.sql`, `105` adds `unmerged_at`, `149` adds `loser_front` and `loser_front_result`

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key (identity) |
| merged_at | TIMESTAMPTZ | When the merge executed |
| run_id | TEXT | Judge run (NULL for manual merges pre-104) |
| loser_id / survivor_id | BIGINT | The pair |
| loser_article_ids | TEXT[] | Snapshot of the loser's article ids (articles.id is TEXT `art-<uuid>`) |
| unmerged_at | TIMESTAMPTZ | Non-NULL = snapshot consumed by `unmerge_story` (each snapshot reversible once) |
| loser_front | JSONB | The loser's `story_event` row at merge time; NULL = it was on no front |
| loser_front_result | TEXT | `moved` (survivor had none and took it), `same_front`, or `dropped` (survivor kept its own, different front) |

---

### `judge_run_merge_count`
**Purpose:** DB-side hard cap for the Clustering Judge — one row per run_id counting executed merges; `merge_stories` refuses past the cap (ADO-533)
**Migration:** `101_clustering_judge_hardening.sql`

| Column | Type | Description |
|--------|------|-------------|
| run_id | TEXT | Primary key |
| merge_count | INT | Executed merges this run |
| updated_at | TIMESTAMPTZ | Last increment |

---

### `pending_submissions`
**Purpose:** Manual article submission queue

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| url | TEXT | Submitted URL |
| submitted_at | TIMESTAMPTZ | Submission time |
| processed | BOOLEAN | Processing status |
| result_id | VARCHAR | Created entry ID |

---

### `openai_usage`
**Purpose:** Track OpenAI API usage per entity

| Column | Type | Description |
|--------|------|-------------|
| id | BIGINT | Primary key |
| story_id | BIGINT | FK to stories.id |
| article_id | TEXT | FK to articles.id |
| model | TEXT | Model used |
| tokens_in | INTEGER | Input tokens |
| tokens_out | INTEGER | Output tokens |
| cost_usd | NUMERIC | Estimated cost |
| created_at | TIMESTAMPTZ | When call made |

---

## Deprecated Tables

### `job_queue` (DROPPED)
**Status:** Dropped with its RPCs and triggers by migration 145 (ADO-653, November 28, 2026). The inline `rss-tracker-supabase.js` run replaced it (TTRC-266). `upsert_article_and_enqueue_jobs` keeps its name but no longer writes jobs; it returns `{article_id, is_new}`.

### `political_entries` (DEPRECATED)
**Status:** Legacy table from pre-RSS system. Read-only historical data.

---

## Key RPCs (Stored Procedures)

| RPC | Purpose |
|-----|---------|
| `attach_or_create_article()` | Idempotent article insertion with story matching |
| `get_stories_needing_enrichment()` | Find unenriched stories for AI processing |
| `increment_budget_with_limit()` | Atomic budget check + increment |
| `merge_stories(p_loser_id, p_survivor_id, p_run_id)` | Server-side story merge: snapshot to `story_merge_audit`, repoint `article_story`, carry the front over (149), recompute survivor, tombstone loser (`status='merged_into'`). FOR UPDATE locks + per-run cap. service_role only |
| `unmerge_story(p_loser_id, p_run_id)` | Reverse a merge from its unconsumed snapshot: restore articles still on the survivor and the loser's front (149), clear tombstone, recompute both, stamp `unmerged_at` (ADO-537). Loser always restores as `active` (pre-merge status not snapshotted — harmless while lifecycle disabled). service_role only |
| `recompute_story_from_members(p_story_id)` | Rebuild a story's centroid/entities/`source_count` from actual `article_story` members (ADO-537). service_role only |

---

## Common Queries

### Active Stories
```sql
SELECT id, primary_headline, source_count, last_updated_at
FROM stories
WHERE status = 'active'
ORDER BY last_updated_at DESC
LIMIT 20;
```

### Feed Health
```sql
SELECT feed_name, is_active, failure_count, last_fetched_at
FROM feed_registry
ORDER BY last_fetched_at DESC;
```

### Daily Costs
```sql
SELECT day, spent_usd, openai_calls
FROM budgets
ORDER BY day DESC
LIMIT 7;
```

### Stories Needing Enrichment
```sql
SELECT id, primary_headline
FROM stories
WHERE last_enriched_at IS NULL
  AND status = 'active'
LIMIT 10;
```

---

## Category Enum Values

| UI Label | Database Value |
|----------|----------------|
| Corruption & Scandals | `corruption_scandals` |
| Democracy & Elections | `democracy_elections` |
| Policy & Legislation | `policy_legislation` |
| Justice & Legal | `justice_legal` |
| Executive Actions | `executive_actions` |
| Foreign Policy | `foreign_policy` |
| Corporate & Financial | `corporate_financial` |
| Civil Liberties | `civil_liberties` |
| Media & Disinformation | `media_disinformation` |
| Epstein & Associates | `epstein_associates` |
| Other | `other` |

---

## Naming Conventions

| Element | Format | Example |
|---------|--------|---------|
| Tables | `snake_case`, plural | `stories`, `feed_registry` |
| Columns | `snake_case` | `created_at`, `story_id` |
| Foreign Keys | `{table_singular}_id` | `story_id`, `article_id` |
| Indexes | `idx_{table}_{columns}` | `idx_stories_created_at` |

**Required columns:** `id`, `created_at` (timestamptz)
**Always use:** `timestamptz` (not timestamp), `jsonb` (not json), `text` (not varchar unless constrained)

---

## Schema Maintenance

### When Adding Feeds
1. Insert into `feed_registry`
2. Add compliance rule to `feed_compliance_rules`
3. Set `max_chars = 5000`, `allow_full_text = false`

### When Modifying Schema
1. Create migration in `/migrations/`
2. Use `IF NOT EXISTS` / `IF EXISTS` for idempotency
3. Test on TEST before PROD
4. Update this doc

---

**Update When:** Schema changes, new tables, column additions
