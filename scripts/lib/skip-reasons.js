/**
 * Canonical pipeline + reason constants for the pipeline_skips observability table.
 *
 * ADO-466: Silent Skip Visibility
 *
 * Every call site in the codebase that skips work (continue / return-early)
 * MUST write a row to pipeline_skips before skipping — no bare console.log.
 *
 * Usage:
 *   import { PIPELINES, REASONS, recordSkip } from './lib/skip-reasons.js';
 *   await recordSkip(supabase, {
 *     pipeline: PIPELINES.RSS_ENRICHMENT,
 *     reason: REASONS.BUDGET_EXCEEDED,
 *     entity_type: 'story',
 *     entity_id: story.id,
 *     metadata: { spent_usd: 4.82, day: '2026-04-12' }
 *   });
 *
 * Add new pipelines/reasons here, not inline at call sites. Typos at call
 * sites will fail JS lookup immediately rather than silently write a
 * malformed row.
 */

export const PIPELINES = Object.freeze({
  RSS_FETCH:          'rss_fetch',          // scripts/rss/fetch_feed.js — freshness filter, dedup rejection
  RSS_ENRICHMENT:     'rss_enrichment',     // scripts/rss-tracker-supabase.js — OpenAI spend not recorded (ADO-662)
  EMBEDDINGS:         'embeddings',         // scripts/rss-tracker-supabase.js — embedding failures
  ENTITY_EXTRACTION:  'entity_extraction',  // scripts/enrichment/extract-article-entities-inline.js — parse/API errors; scripts/rss/tagging-queue.js — failed tagging tries (ADO-664)
  ENTITY_AGGREGATION: 'entity_aggregation', // scripts/aggregate-story-entities.js — no entities, empty articles
  STORY_ENRICHMENT:   'story_enrichment',   // scripts/enrichment/enrich-stories-inline.js — no-articles failure
  PARDONS_INGEST:     'pardons_ingest',     // scripts/ingest/doj-pardons-scraper.js — staleness tripwire, header parse drift, untyped mixed-section rows, refused inserts
  FRONT_ASSIGNMENT:   'front_assignment',   // front assignment agent declined a candidate (ADO-582) or the sweep RPC failed (ADO-581)
  FRONT_UPDATE_DRAFT: 'front_update_draft', // fronts update drafter (ADO-546/Wave 2) — declined to draft an update
  TRACKER_REFRESH:    'tracker_refresh',    // scripts/maintenance/refresh-tracker.js — main_line/tally refresh failed (ADO-570)
  SOCIAL_DRAFT:       'social_draft',       // scripts/social/draft-posts.js — candidate already has a social_posts row (ADO-572)
  SCOTUS_FETCH:       'scotus_fetch',       // scripts/scotus/fetch-cases.js — cluster skipped before processing (ADO-493); scripts/scotus/record-backup-skip.js — whole scheduled run skipped by the backup guard (ADO-644)
  LABEL_BACKFILL:     'label_backfill',     // record_action_labels() RPC (migration 125) — backfill label not written, or written but uncertain (ADO-594)
  DAILY_HEALTH_CHECK: 'daily_health_check', // scripts/lib/daily-check-claim.js — a daily check (ingest health, Stories digest) another run already did today (ADO-645)
  CLUSTERING:         'clustering',         // scripts/rss/candidate-generation.js — an article's ANN candidate lookup failed (ADO-635); scripts/rss-tracker-supabase.js — articles waiting for tags or not grouped (ADO-664)
  STORY_MAINTENANCE:  'story_maintenance',  // scripts/rss/story-maintenance.js — story aging or the weekly embedding retirement failed or fell behind (ADO-646)
});

export const REASONS = Object.freeze({
  BUDGET_EXCEEDED:       'budget_exceeded',       // daily OpenAI budget cap hit
  SPEND_NOT_RECORDED:    'spend_not_recorded',    // news job: today's OpenAI spend could not be read, saved or priced, so `budgets` understates it (ADO-662)
  PHASE_FAILED:          'phase_failed',          // news job: a whole phase (embeddings, tags, clustering) could not do its work this run (ADO-662)
  TIME_LIMIT:            'time_limit',            // news job: a phase used up its share of the 4 minutes; the next run continues (ADO-662)
  FRESHNESS_FILTER:      'freshness_filter',      // article outside freshness window
  NO_ARTICLES:           'no_articles',           // story/entity aggregation had zero articles linked
  NO_ENTITIES:           'no_entities',           // entity aggregation found no entities
  EMBEDDING_FAILURE:     'embedding_failure',     // single-attempt embedding call failed
  MAX_RETRIES_EXCEEDED:  'max_retries_exceeded',  // embedding or tagging (ADO-664) retried too many times
  TAGGING_FAILED:        'tagging_failed',        // news job: one failed try to tag an article (metadata.step, attempt); these rows are the retry counter (ADO-664)
  WAITING_FOR_TAGS:      'waiting_for_tags',      // news job: embedded articles held back from grouping until they are tagged; metadata.articles = how many (ADO-664)
  GROUPING_FAILED:       'grouping_failed',       // news job: one article could not be grouped into a story this run; the next run tries again (ADO-664)
  PARSE_ERROR:           'parse_error',           // JSON/response parse failed
  API_ERROR:             'api_error',             // external API call errored
  STALENESS_TRIPWIRE:    'staleness_tripwire',    // source has newer data than DB but run inserted nothing
  REFRESH_FAILED:        'refresh_failed',        // refresh_tracker_derived() RPC errored; previous flags left in place (ADO-570)
  REFRESH_BEHIND:        'refresh_behind',        // refresh-tracker.js ran out of time with main_line rows still pending; next run continues (ADO-638)
  ALREADY_DRAFTED:       'already_drafted',       // social_posts UNIQUE(platform, entity_type, entity_id) hit on insert (ADO-572)
  SWEEP_FAILED:          'sweep_failed',          // assign_fronts_sweep() RPC errored; no assignments made this cycle (ADO-581)
  AGENT_DECLINED:        'agent_declined',        // front assignment agent judged a candidate and declined; metadata.front + rationale (ADO-582)
  CLEMENCY_TYPE_UNKNOWN: 'clemency_type_unknown', // DOJ mixed pardon/commutation section row whose warrant named no type; inserted as 'pardon' (ADO-590)
  INSERT_FAILED:         'insert_failed',         // DOJ pardon row, or a warrant link added later (ADO-661), the database refused (or the write threw); the run fails. A company row refused by a CHECK = migration 148 missing (ADO-263)
  MALFORMED_DECIDED_AT:  'malformed_decided_at',  // SCOTUS cluster date_filed missing, invalid, before the run's since date or in the future (ADO-493)
  OLDER_DECISION:        'older_decision',        // SCOTUS cluster is an earlier decision on a docket whose row already holds a later one (ADO-603)
  ALREADY_LABELED:       'already_labeled',       // label backfill: story got an agent or human action label after the page was read; kept (ADO-594)
  STORY_NOT_FOUND:       'story_not_found',       // label backfill: story id no longer exists (merged or deleted) when the page was recorded (ADO-594)
  LABEL_UNCERTAIN:       'label_uncertain',       // label backfill: label written, but the agent was unsure (PRD 14.2 edge case 12); review these first (ADO-594)
  ALREADY_CLAIMED:       'already_claimed',       // daily check: another run is doing or did this check for the day (daily_check_claims, migration 139); metadata names that run (ADO-645)
  BACKUP_RUN_SKIPPED:    'backup_run_skipped',    // SCOTUS backup guard: a scheduled run skipped because a finished Netlify-started run fetched in the last 20 hours (ADO-644)
  ANN_LOOKUP_FAILED:     'ann_lookup_failed',     // find_similar_stories() RPC errored (e.g. statement timeout); the article clustered on the other candidate blocks only (ADO-635)
  MAINTENANCE_FAILED:    'maintenance_failed',    // story aging / embedding retirement RPC errored; earlier batches of the run stay done, the next run retries (ADO-646)
  EMBEDDING_RETIRED:     'embedding_retired',     // the article was retired (migration 143) while the RSS run made its embedding; the embedding was not saved (ADO-646)
  MAINTENANCE_SKIPPED:   'maintenance_skipped',   // story aging / embedding retirement left work for later: rows another transaction held, another call holding the pass (busy), or a story too big for a batched call (metadata: *_skipped counts, busy) (ADO-646)
  MAINTENANCE_BEHIND:    'maintenance_behind',    // story aging / embedding retirement ran out of run time with work pending; the next run continues (ADO-646)
});

/**
 * Record a skip event.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {object} skip
 * @param {string} skip.pipeline     — use PIPELINES.*
 * @param {string} skip.reason       — use REASONS.*
 * @param {string} [skip.entity_type]
 * @param {string|number|null} [skip.entity_id] — coerced to string; 0 is preserved, only null/undefined becomes NULL
 * @param {object} [skip.metadata]
 * @returns {Promise<boolean>} true when the row was written; resolves (false) even on insert failure
 *   (skip-logging must not break the pipeline). Callers whose logic depends on the row existing check it.
 */
export async function recordSkip(supabase, { pipeline, reason, entity_type, entity_id, metadata }) {
  if (!pipeline || !reason) {
    console.warn('[skip-reasons] recordSkip called without pipeline or reason — ignoring');
    return false;
  }
  if (!supabase || typeof supabase.from !== 'function') {
    console.warn(`[skip-reasons] recordSkip called without supabase client (pipeline=${pipeline}, reason=${reason})`);
    return false;
  }
  try {
    const { error } = await supabase
      .from('pipeline_skips')
      .insert({
        pipeline,
        reason,
        entity_type: entity_type || null,
        entity_id: entity_id != null ? String(entity_id) : null,
        metadata: metadata || null,
      });
    if (error) {
      console.warn(`[skip-reasons] insert failed (pipeline=${pipeline}, reason=${reason}):`, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[skip-reasons] recordSkip threw (pipeline=${pipeline}, reason=${reason}):`, err?.message || err);
    return false;
  }
}
