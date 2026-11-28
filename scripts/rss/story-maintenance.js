/**
 * Story housekeeping at the end of every RSS run (ADO-646).
 *
 * 1. Aging, every run: age_story_lifecycle_states (migration 142) moves stories
 *    through emerging -> growing -> stable -> stale as their newest article gets older.
 *    Clustering only lets a new article join a stale story on strong evidence
 *    (scoring.js canReopenStaleStory).
 * 2. Embedding retirement, on Sundays (UTC): retire_old_article_embeddings
 *    (migration 143) clears the article embeddings of whole stories whose newest
 *    article is 30+ days old. Every Sunday run calls it; the first one does the
 *    week's work and the rest find nothing, so a missed run costs nothing.
 *
 * Both work in short calls (scripts/lib/batched-rpc.js); a backlog simply continues in
 * the next run. Never throws: a failure, or a run that ends behind, writes a
 * pipeline_skips row (admin Skips tab) and the RSS run carries on.
 */

import { recordSkip, PIPELINES, REASONS } from '../lib/skip-reasons.js';
import { drainBatches } from '../lib/batched-rpc.js';

// p_max_ms keeps each call ~3 s whatever a row costs; the row caps only bound one call's scan.
const AGING = { fn: 'age_story_lifecycle_states', args: { p_max_rows: 2000, p_max_ms: 3000 } };
const RETIRE = { fn: 'retire_old_article_embeddings', args: { p_max_stories: 2000, p_max_ms: 3000 } };

// Time for the whole housekeeping: up to a minute, but at least 10 s even when the run
// itself ran long, so aging never stalls behind a slow clustering phase.
const MAX_BUDGET_MS = 60 * 1000;
const MIN_BUDGET_MS = 10 * 1000;

/** Sunday in UTC: the weekly embedding retirement day. */
export function isRetireDay(date) {
  return date.getUTCDay() === 0;
}

async function runStep(supabase, step, job, { budgetMs, now, log }) {
  const skip = (reason, metadata) => recordSkip(supabase, {
    pipeline: PIPELINES.STORY_MAINTENANCE, reason, entity_type: 'pipeline', entity_id: step, metadata,
  });
  if (budgetMs <= 0) {
    log(`[story-maintenance] ${step}: no time left this run`);
    await skip(REASONS.MAINTENANCE_BEHIND, { step, calls: 0 });
    return { step, pending: true, calls: 0 };
  }
  try {
    const result = await drainBatches(supabase, job, { budgetMs, now });
    log(`[story-maintenance] ${step}: ${JSON.stringify(result)}`);
    if (result.pending) await skip(REASONS.MAINTENANCE_BEHIND, { step, ...result });
    return { step, ...result };
  } catch (err) {
    log(`[story-maintenance] ${step} failed: ${err.message}`);
    await skip(REASONS.MAINTENANCE_FAILED, { step, code: err.code ?? null, error: String(err.message).slice(0, 300), applied: err.applied });
    return { step, error: err.message, applied: err.applied };
  }
}

/**
 * Aging first (every run), then the Sunday retirement with whatever time is left.
 * @param {number} opts.endBy  epoch ms the housekeeping should finish by
 * @returns {Promise<{aging: object, retire?: object}>}
 */
export async function runStoryMaintenance(supabase, { endBy, now = Date.now, log = () => {} }) {
  const start = now();
  const deadline = start + Math.min(MAX_BUDGET_MS, Math.max(MIN_BUDGET_MS, endBy - start));
  const left = () => deadline - now();
  const results = { aging: await runStep(supabase, 'aging', AGING, { budgetMs: left(), now, log }) };
  if (isRetireDay(new Date(start))) {
    results.retire = await runStep(supabase, 'retire_embeddings', RETIRE, { budgetMs: left(), now, log });
  }
  return results;
}
