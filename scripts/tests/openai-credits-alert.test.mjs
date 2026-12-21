// ADO-663: when OpenAI is out of credits, the news job posts one alert that says so, once a day, and the
// workflow's general failure alert stays quiet for that case only. Runs the real job (RSSTracker.run) on
// fakes, with the real daily claim (migration 139) on PGlite. Discord is always a fake: nothing is sent.
// SKIPS (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/openai-credits-alert.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import OpenAI from 'openai';
import { isFatalOpenAIError, isOutOfCreditsError } from '../lib/openai-errors.js';
import { alertOutOfCredits } from '../monitoring/alert-openai-credits.js';
import { fakeDb, fakeOpenAI, chatAnswer, newsJob, skips } from './fixtures/news-job.mjs';
import { migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const { test, passed } = testRunner(out);
const PGlite = await pgliteOrSkip('openai-credits-alert');

// Error bodies as OpenAI sends them, built by the real client
const apiError = (status, body) => OpenAI.APIError.generate(status, { error: body }, undefined, new Headers());
const NO_CREDITS = apiError(429, { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' });
const BAD_KEY = apiError(401, { message: 'Incorrect API key provided: sk-x.', type: 'invalid_request_error', code: 'invalid_api_key' });
const TOO_FAST = apiError(429, { message: 'Rate limit reached for requests', type: 'requests', code: 'rate_limit_exceeded' });

await test('no credits is told apart from a bad key, a permission problem and a rate limit', () => {
  assert.deepEqual([NO_CREDITS, BAD_KEY, apiError(403, {}), TOO_FAST].map(isOutOfCreditsError), [true, false, false, false]);
  assert.deepEqual([NO_CREDITS, BAD_KEY, apiError(403, {}), TOO_FAST].map(isFatalOpenAIError), [true, true, true, false]);
});

const pg = new PGlite();
await pg.exec('create role anon; create role authenticated; create role service_role;');
await pg.exec(migration('139_daily_check_claims.sql'));
const CLAIM_ARGS = {
  claim_daily_check: ['p_check_name', 'p_slot_date', 'p_run_id', 'p_force'],
  finish_daily_check: ['p_check_name', 'p_slot_date', 'p_run_id', 'p_status'],
};
async function claims(name, args) {
  if (!CLAIM_ARGS[name]) return { data: null, error: null };
  const values = CLAIM_ARGS[name].map((arg) => args[arg]);
  const { rows } = await pg.query(`select * from public.${name}($1, $2, $3, $4)`, values);
  return { data: name === 'finish_daily_check' ? rows[0].finish_daily_check : rows, error: null };
}

const outputFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'credits-')), 'output');
let posts = [], discordUp = true, runNumber = 0;
globalThis.fetch = async (url, init) => {
  assert.equal(url, 'https://discord.test/hook', 'no test may reach a real address');
  posts.push(JSON.parse(init.body).embeds[0]);
  return new Response(null, { status: discordUp ? 204 : 500 });
};

/** One GitHub run of the news job whose OpenAI fails with `error`. Returns what it posted, logged and told the workflow. */
async function runJob(error, { waiting = 3 } = {}) {
  posts = [];
  fs.writeFileSync(outputFile, '');
  Object.assign(process.env, { DISCORD_WEBHOOK_URL: 'https://discord.test/hook', ALERT_ENV: 'prod', GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: outputFile, GITHUB_RUN_ID: String(++runNumber), GITHUB_RUN_ATTEMPT: '1' });
  delete process.env.DAILY_CHECK_FORCE;
  const articles = Array.from({ length: waiting }, (_, i) => ({ id: `a${i}`, title: 'T', content: 'C', embedding_v1: null, created_at: new Date().toISOString() }));
  const job = newsJob(fakeDb({ articles }, { rpc: claims }), fakeOpenAI({ embedding: () => { throw error; } }));
  job.selectFeeds = async () => [];
  const logged = [];
  const { log, error: logError } = console;
  const write = process.stdout.write;
  console.log = console.error = (...parts) => logged.push(parts.join(' '));
  process.stdout.write = (text) => { logged.push(String(text)); return true; };
  try {
    await assert.rejects(job.run(), (err) => err === error, 'the run must still fail');
  } finally {
    Object.assign(console, { log, error: logError });
    process.stdout.write = write;
  }
  return { posts, log: logged.join('\n'), told: fs.readFileSync(outputFile, 'utf8').includes('out_of_credits_reported=true') };
}

await test('a bad key posts nothing here, so the general failure alert goes out', async () => {
  const run = await runJob(BAD_KEY);
  assert.deepEqual([run.posts.length, run.told], [0, false]);
});

await test('Discord down: the run log says so, and the general failure alert goes out', async () => {
  discordUp = false;
  const run = await runJob(NO_CREDITS);
  discordUp = true;
  assert.equal(run.told, false);
  assert.match(run.log, /::error title=Discord alert not delivered::/);
  assert.match(run.log, /NOT delivered; the general failure alert goes out instead/);
});

await test('the next failed run posts: cause, fix and number of waiting articles', async () => {
  const { posts: [alert, ...more], told } = await runJob(NO_CREDITS, { waiting: 7 });
  assert.equal(more.length, 0);
  assert.equal(told, true);
  assert.match(alert.title, /OpenAI is out of credits/);
  assert.match(alert.description, /7 articles are saved and waiting/);
  assert.match(alert.description, /https:\/\/platform\.openai\.com\/settings\/organization\/billing/);
  assert.doesNotMatch(alert.title + alert.description, /[—–]/);
});

await test('later failed runs the same day stay quiet, and so does the general alert', async () => {
  for (let i = 0; i < 3; i++) {
    const run = await runJob(NO_CREDITS);
    assert.deepEqual([run.posts.length, run.told], [0, true]);
  }
});

await test('the next day posts one reminder, even when the articles cannot be counted', async () => {
  const sent = [];
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
  const db = fakeDb({}, { rpc: claims, fail: { articles: 'timeout' } });
  const options = { supabase: db, now: tomorrow, env: { GITHUB_RUN_ID: 'next-day' }, log: () => {}, post: async (embed) => { sent.push(embed); return true; } };
  assert.equal(await alertOutOfCredits(options), true);
  assert.equal(await alertOutOfCredits(options), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].description, /the number could not be read/);
});

await test('after a top-up, articles the tag step has not reached are held back from grouping', async () => {
  // as the database makes them: entities default to [], topic_slug to NULL
  const articles = Array.from({ length: 60 }, (_, i) => ({ id: `a${i}`, title: `T${i}`, content: 'C', entities: [], topic_slug: null, created_at: new Date(Date.now() - i * 60_000).toISOString() }));
  const db = fakeDb({ articles });
  const job = newsJob(db, fakeOpenAI({
    entities: () => chatAnswer('{"entities":[]}'),
    slug: (text) => chatAnswer(text.startsWith('Title: T7\n') ? '???' : 'SOME-EVENT'), // T7 never gets a usable slug
  }));
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => realSetTimeout(fn, 0); // skip the pause between articles
  try { await job.extractArticleEntitiesPhase(); } finally { globalThis.setTimeout = realSetTimeout; }
  const ready = await job.holdUntagged(articles.map(({ id }) => ({ id })));
  assert.deepEqual(ready.map(({ id }) => id), articles.slice(0, 50).map(({ id }) => id));
  assert.deepEqual(skips(db, 'awaiting_tags').map((row) => row.metadata), [{ count: 10 }]);

  // a failed check must not stop the news: everything is grouped as before, and the run says so
  const broken = newsJob(fakeDb({}, { fail: { articles: 'timeout' } }), fakeOpenAI());
  assert.equal((await broken.holdUntagged([{ id: 'x' }])).length, 1);
  assert.equal(skips(broken.supabase, 'phase_failed').length, 1);
});

await test('workflows: the general alert is silenced only by a delivered credits alert with nothing else broken', () => {
  for (const name of ['prod', 'test']) {
    const yml = fs.readFileSync(new URL(`../../.github/workflows/rss-tracker-${name}.yml`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const condition = /- name: Discord alert \(on failure\)\n\s+if: (.+)/.exec(yml)[1];
    const posts = (reported, fronts, refresh) => Function('failure', 'steps', `return ${condition}`)(
      () => true, { rss: { outputs: { out_of_credits_reported: reported } }, fronts: { outcome: fronts }, refresh: { outcome: refresh } });
    assert.equal(posts('true', 'success', 'success'), false);
    assert.equal(posts(undefined, 'success', 'success'), true);
    assert.equal(posts('true', 'failure', 'success'), true);
    assert.equal(posts('true', 'success', 'failure'), true);
    for (const id of ['rss', 'fronts', 'refresh']) assert.match(yml, new RegExp(`\\n        id: ${id}\\n`));
    const job = yml.slice(yml.indexOf('id: rss'), yml.indexOf('run: node scripts/rss-tracker-supabase.js'));
    assert.match(job, /DISCORD_WEBHOOK_URL: \$\{\{ secrets\.DISCORD_WEBHOOK_URL \}\}/);
    assert.match(job, new RegExp(`ALERT_ENV: ${name}\\n`));
  }
});

out(`openai-credits-alert: ${passed()} passed`);
