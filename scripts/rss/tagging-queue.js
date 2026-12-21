/**
 * Which articles the news job still has to tag, and which have to wait for their tags before they are
 * grouped into stories (ADO-664).
 *
 * topic_slug IS NULL is the only sign that an article is not tagged yet: it is saved last, once both
 * answers were usable. An empty `entities` list says nothing, because every new article starts with one.
 *
 * Each failed try leaves a pipeline_skips row (tagging_failed). They are the retry counter, so no column
 * is needed. pipeline-skips-cleanup.yml keeps them 35 days, so they outlive the window below.
 */

import { readAll } from '../lib/read-all.js';
import { recordSkip, PIPELINES, REASONS } from '../lib/skip-reasons.js';

export const MAX_TAGGING_ATTEMPTS = 5;
// get_unclustered_articles looks back 30 whole days (migration 042). One day more, so an article that can still
// be grouped can always still be tagged, also after a long outage. Older ones are left alone.
const WINDOW_DAYS = 31;

const startOfWindow = () => {
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  day.setUTCDate(day.getUTCDate() - WINDOW_DAYS);
  return day.toISOString();
};

export class TaggingQueue {
  constructor() {
    this.since = startOfWindow();
    this.failedTries = new Map(); // article id -> number of failed tries, this run included
  }

  /** The next articles to tag, newest first. Failed ones come last, so they never hold up new ones. */
  async next(supabase, limit) {
    await this.loadFailedTries(supabase);
    const ids = (await this.untagged(supabase))
      .filter(({ id }) => this.triesOf(id) < MAX_TAGGING_ATTEMPTS)
      .sort((a, b) => this.triesOf(a.id) - this.triesOf(b.id) || Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, limit)
      .map(({ id }) => id);
    if (!ids.length) return [];

    const { data, error } = await supabase
      .from('articles').select('id, title, content, excerpt, entities').in('id', ids).limit(ids.length);
    if (error) throw new Error(error.message);
    return data.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  }

  /**
   * Counts a failed try. At the limit the article is left alone from the next run on. Throws when the try
   * cannot be saved: without the count it would be sent to OpenAI on every run, without end.
   */
  async recordFailure(supabase, id, step) {
    const attempt = this.triesOf(id) + 1;
    this.failedTries.set(id, attempt);
    const skip = { pipeline: PIPELINES.ENTITY_EXTRACTION, entity_type: 'article', entity_id: id, metadata: { step, attempt } };
    const saved = await recordSkip(supabase, { ...skip, reason: REASONS.TAGGING_FAILED });
    if (!saved) throw new Error(`the failed try of article ${id} could not be saved`);
    if (attempt >= MAX_TAGGING_ATTEMPTS) await recordSkip(supabase, { ...skip, reason: REASONS.MAX_RETRIES_EXCEEDED });
  }

  /**
   * The ids that must not be grouped yet: untagged and never tried. An article that failed at least once
   * is let through, or a broken answer would keep it off the site.
   */
  async idsToHold(supabase) {
    const ids = (await this.untagged(supabase)).map(({ id }) => id);
    return new Set(ids.filter((id) => !this.failedTries.has(id)));
  }

  untagged(supabase) {
    return readAll(() => supabase
      .from('articles').select('id, created_at').is('topic_slug', null).gte('created_at', this.since));
  }

  triesOf(id) {
    return this.failedTries.get(id) ?? 0;
  }

  async loadFailedTries(supabase) {
    const rows = await readAll(() => supabase
      .from('pipeline_skips').select('id, entity_id')
      .eq('pipeline', PIPELINES.ENTITY_EXTRACTION).eq('reason', REASONS.TAGGING_FAILED).gte('created_at', this.since));
    this.failedTries = new Map();
    for (const { entity_id: id } of rows) this.failedTries.set(id, this.triesOf(id) + 1);
  }
}
