/**
 * The Discord alert for "OpenAI is out of credits" (ADO-663). Only a top-up fixes it, and until then no
 * new story appears, so it must not look like any other failed run (August 24 and December 16, 2026).
 *
 * Called by the news job when it stops on that error. The first failed run of a day posts; the other
 * failed runs of that day stay quiet, and the next day posts again as the reminder. A day runs from
 * 12:00 UTC (6 AM Central in winter) to 12:00 UTC, like the daily checks, so reminders come in the morning.
 * When Discord does not accept the alert, the next failed run tries again.
 *
 * It tells the workflow through a step output, so the general "Pipeline Failed" alert is not posted as
 * well. That alert still goes out when this one could not be delivered.
 *
 * Rules: docs/reference/discord-alerts.md
 */

import { appendFileSync } from 'node:fs';
import { postDiscordReported, COLORS } from '../lib/discord.js';
import { runOncePerDay, PROBLEM_ALERTS } from '../lib/daily-check-claim.js';

const BILLING_PAGE = 'https://platform.openai.com/settings/organization/billing/overview';
const WAITING_WINDOW_DAYS = 30;
// The news job tags at most this many articles a run but embeds more, so a bigger backlog is grouped partly untagged
const TAGGED_PER_RUN = 50;

/** How many saved articles are in no story yet, or null when that cannot be read. Never throws. */
async function waitingArticles(supabase, now) {
  const since = new Date(now - WAITING_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  try {
    const { count, error } = await supabase
      .from('articles')
      .select('id, article_story!left(article_id)', { count: 'exact', head: true })
      .is('article_story', null)
      .gte('created_at', since);
    if (error || count === null) throw new Error(error?.message || 'no count');
    return count;
  } catch (err) {
    process.stdout.write(`[openai-credits] could not count the waiting articles: ${err.message}\n`);
    return null;
  }
}

function alertText(waiting) {
  const saved = waiting === null ? 'New articles (the number could not be read) are' : waiting === 1 ? '1 article is' : `${waiting} articles are`;
  const next = waiting !== null && waiting <= TAGGED_PER_RUN
    ? 'Nothing else is needed: the job runs every 2 hours and picks up where it stopped.'
    : `**Before you add credits:** if more than ${TAGGED_PER_RUN} articles are waiting, ask Claude to pause the schedule and tag the backlog, or some stories will split into duplicates.`;
  return [
    `The news job stopped because the OpenAI account has no credits left, or reached its spending limit. ${saved} saved and waiting.`,
    `**To fix it:** add credits at ${BILLING_PAGE}`,
    `${next} Until it is fixed this alert repeats once a day.`,
  ].join('\n\n');
}

/**
 * @param {object} options
 * @param {import('@supabase/supabase-js').SupabaseClient} options.supabase
 * @returns {Promise<boolean>} true when Josh has been told today, by this run or an earlier one
 */
export async function alertOutOfCredits({ supabase, env = process.env, now = Date.now(), log = (line) => process.stdout.write(`${line}\n`), post = postDiscordReported }) {
  const result = await runOncePerDay(
    { supabase, check: PROBLEM_ALERTS.OPENAI_CREDITS, env, now, log },
    async () => post({
      title: 'OpenAI is out of credits: no new stories until it is topped up',
      description: alertText(await waitingArticles(supabase, now)),
      color: COLORS.error,
    }, { env }),
    (delivered) => delivered,
  );
  const told = result !== false; // null: an earlier run told Josh today
  if (told && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'out_of_credits_reported=true\n');
  if (!told) log('[openai-credits] the out-of-credits alert was NOT delivered; the general failure alert goes out instead');
  return told;
}
