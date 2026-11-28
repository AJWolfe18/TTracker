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

// p_max_ms keeps each call ~3 s whatever a row costs; the row caps only bound one call.
const AGING = { fn: 'age_story_lifecycle_states', args: { p_max_rows: 2000, p_max_ms: 3000 } };
const RETIRE = {
  fn: 'retire_old_article_embeddings',
  args: { p_after_story_id: 0, p_max_stories: 5000, p_max_ms: 3000 },
  cursor: { arg: 'p_after_story_id', column: 'next_story_id' },
};

// The housekeeping never takes more than a minute of the run.
const MAX_BUDGET_MS = 60 * 1000;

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
 * Aging every run; on Sundays also the embedding retirement. The time until endBy (at most
 * a minute) is shared: each step may use an equal part of what is left, so a long aging
 * backlog cannot starve the retirement, and time a step does not need passes to the next.
 * @param {number} opts.endBy  epoch ms the housekeeping must finish by
 * @returns {Promise<{aging: object, retire?: object}>}
 */
export async function runStoryMaintenance(supabase, { endBy, now = Date.now, log = () => {} }) {
  const start = now();
  const deadline = Math.min(endBy, start + MAX_BUDGET_MS);
  const steps = [{ key: 'aging', step: 'aging', job: AGING }];
  if (isRetireDay(new Date(start))) steps.push({ key: 'retire', step: 'retire_embeddings', job: RETIRE });
  const results = {};
  for (const [i, { key, step, job }] of steps.entries()) {
    const budgetMs = (deadline - now()) / (steps.length - i);
    results[key] = await runStep(supabase, step, job, { budgetMs, now, log });
  }
  return results;
}
