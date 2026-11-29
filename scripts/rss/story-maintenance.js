/**
 * Story housekeeping at the end of every RSS run (ADO-646). Two batched database jobs,
 * both called every run:
 *
 * 1. Embedding retirement: retire_old_article_embeddings (migration 143) clears the
 *    article embeddings of whole stories whose newest article is 30+ days old. It works
 *    through all stories in weekly passes and keeps its own place in the database, so
 *    a pass simply continues in the next run; between passes a call returns at once.
 * 2. Aging: age_story_lifecycle_states (migration 142) moves stories through
 *    emerging -> growing -> stable -> stale as their newest article gets older.
 *    Clustering only lets a new article join a stale story on strong evidence
 *    (scoring.js canReopenStaleStory).
 *
 * Both work in short calls (scripts/lib/batched-rpc.js) and never wait long for a row another
 * transaction holds: they skip it and say so (a pipeline_skips row), and a later run does it. Never throws: a failure, or a run that ends behind, writes a
 * pipeline_skips row (admin Skips tab) and the RSS run carries on.
 */

import { recordSkip, PIPELINES, REASONS } from '../lib/skip-reasons.js';
import { drainBatches } from '../lib/batched-rpc.js';

// p_max_ms keeps each call ~3 s whatever a row costs (less when the budget is nearly
// spent: scripts/lib/batched-rpc.js); the row caps only bound one call.
const STEPS = [
  { key: 'retire', step: 'retire_embeddings', job: { fn: 'retire_old_article_embeddings', args: { p_max_stories: 5000, p_max_ms: 3000 } } },
  { key: 'aging', step: 'aging', job: { fn: 'age_story_lifecycle_states', args: { p_max_rows: 2000, p_max_ms: 3000 } } },
];

/** The step names the run's stats print (npm run verify:prod checks each one ran). */
export const MAINTENANCE_STEPS = STEPS.map(({ step }) => step);

// The housekeeping never takes more than a minute of the run.
const MAX_BUDGET_MS = 60 * 1000;

async function runStep(supabase, step, job, { budgetMs, now }) {
  const skip = (reason, metadata) => recordSkip(supabase, {
    pipeline: PIPELINES.STORY_MAINTENANCE, reason, entity_type: 'pipeline', entity_id: step, metadata,
  });
  try {
    const result = await drainBatches(supabase, job, { budgetMs, now });
    if (result.pending) await skip(REASONS.MAINTENANCE_BEHIND, { step, ...result });
    // Work a job had to leave for later: rows another transaction held (rows_skipped,
    // stories_skipped), stories too big for a batched call (big_stories_skipped), or busy
    // (another call holds the whole pass).
    const heldBack = Object.entries(result).some(([column, value]) => (column.endsWith('_skipped') && value > 0) || (column === 'busy' && value));
    if (heldBack) await skip(REASONS.MAINTENANCE_SKIPPED, { step, ...result });
    return { step, ...result };
  } catch (err) {
    await skip(REASONS.MAINTENANCE_FAILED, { step, code: err.code ?? null, error: String(err.message).slice(0, 300), applied: err.applied });
    return { step, error: err.message, applied: err.applied };
  }
}

/**
 * Run both jobs inside the time until endBy (at most a minute). Each job may use an equal
 * part of what is left, so neither can starve the other, and time the retirement does not
 * need (most runs: no pass due) goes to aging.
 * @param {number} opts.endBy  epoch ms the housekeeping must finish by
 * @returns {Promise<{retire: object, aging: object}>} each job's totals, or { error } (the RSS run
 *   puts them in its stats line)
 */
export async function runStoryMaintenance(supabase, { endBy, now = Date.now }) {
  const deadline = Math.min(endBy, now() + MAX_BUDGET_MS);
  const results = {};
  for (const [i, { key, step, job }] of STEPS.entries()) {
    const budgetMs = (deadline - now()) / (STEPS.length - i);
    results[key] = await runStep(supabase, step, job, { budgetMs, now });
  }
  return results;
}
