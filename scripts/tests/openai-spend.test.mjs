// ADO-662: what the news job spends on OpenAI reaches `budgets`, the $5 daily cap stops embeddings and
// tags, and a spend that cannot be recorded is reported. The save runs against the real
// increment_budget (migration 019) when PGlite is installed.
// Run: node scripts/tests/openai-spend.test.mjs
import assert from 'node:assert/strict';
import { costUsd, OpenAISpend, meterOpenAI } from '../lib/openai-spend.js';
import { fakeDb, fakeOpenAI, embeddingAnswer, chatAnswer, newsJob, skips } from './fixtures/news-job.mjs';
import { migration, testRunner } from './fixtures/pglite.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const { test, passed } = testRunner(out);
const today = new Date().toISOString().slice(0, 10);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const article = (id, more = {}) => ({ id, title: `Title ${id}`, content: 'Text', excerpt: null, embedding_v1: null, entities: null, topic_slug: null, created_at: new Date().toISOString(), ...more });

await test('prices: input, cached input, output and embeddings; unknown is null, never free', () => {
  near(costUsd('gpt-4o-mini', { prompt_tokens: 1e6, completion_tokens: 1e6 }), 0.75);
  near(costUsd('gpt-4o-mini', { prompt_tokens: 2000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 1000 } }), 0.000225);
  near(costUsd('text-embedding-ada-002', { prompt_tokens: 500, total_tokens: 500 }), 0.00005);
  assert.equal(costUsd('some-new-model', { prompt_tokens: 5 }), null);
  assert.equal(costUsd('gpt-4o-mini', undefined), null);
});

await test('a failed call costs nothing; an answered one counts even when it is unusable', async () => {
  const spend = new OpenAISpend({ limitUsd: 5 });
  const openai = meterOpenAI(fakeOpenAI({ embedding: () => { throw new Error('timeout'); }, slug: () => chatAnswer('???') }), spend);
  await assert.rejects(openai.embeddings.create({ model: 'text-embedding-ada-002', input: 'x' }), /timeout/);
  assert.equal(spend.run.calls, 0);
  await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{}, { content: 'x' }] });
  assert.equal(spend.run.calls, 1);
  near(spend.run.usd, 0.00021);
});

await test('a run past midnight UTC books each day separately and starts the new day at zero', async () => {
  let day = '2026-12-21';
  const spend = new OpenAISpend({ limitUsd: 0.0001, today: () => day });
  spend.record('text-embedding-ada-002', { prompt_tokens: 1000 });
  assert.equal(spend.atLimit(), true);
  day = '2026-12-22';
  assert.equal(spend.atLimit(), false);
  spend.record('text-embedding-ada-002', { prompt_tokens: 100 });
  const db = fakeDb();
  await spend.save(db);
  assert.deepEqual(db.rpcCalls.map(({ args }) => [args.p_day, args.p_calls]), [['2026-12-21', 1], ['2026-12-22', 1]]);
  near(spend.spentTodayUsd, 0.00001);
});

await test('a run saves the real cost of embeddings, tags and slugs, even when nothing was found', async () => {
  const db = fakeDb({ articles: [article('a'), article('b')] });
  const job = newsJob(db, fakeOpenAI({ entities: () => chatAnswer('{"entities":[]}') }));
  await job.loadSpend();
  await job.enrichArticles();
  await job.extractArticleEntitiesPhase();
  await job.saveSpend();
  const [{ name, args }] = db.rpcCalls;
  assert.equal(name, 'increment_budget');
  assert.equal(args.p_day, today);
  assert.equal(args.p_calls, 6); // 2 articles: an embedding, entities and a slug each
  near(args.p_cost, 2 * 0.00005 + 4 * 0.00021);
  assert.equal(job.runStatus, 'success');
  assert.equal(db.tables.budgets[0].cap_usd, 5, 'the admin page shows cap_usd');
});

await test('opening the day keeps what was already spent', async () => {
  const db = fakeDb({ budgets: [{ day: today, spent_usd: '1.250000', cap_usd: 50 }] });
  const job = newsJob(db, fakeOpenAI());
  await job.loadSpend();
  assert.equal(job.spend.spentTodayUsd, 1.25);
  assert.deepEqual(db.tables.budgets, [{ day: today, spent_usd: '1.250000', cap_usd: 5 }]);
});

await test('a phase that cannot read its articles, or runs out of time, is recorded, not called a success', async () => {
  const broken = newsJob(fakeDb({}, { fail: { articles: 'statement timeout' } }), fakeOpenAI());
  await broken.enrichArticles();
  await broken.extractArticleEntitiesPhase();
  assert.deepEqual(skips(broken.supabase, 'phase_failed').map((row) => row.pipeline), ['embeddings', 'entity_extraction']);
  assert.equal(broken.runStatus, 'partial_success');

  const late = newsJob(fakeDb({ articles: [article('a')] }), fakeOpenAI());
  late.startTime -= 3.9 * 60_000;
  await late.enrichArticles();
  await late.extractArticleEntitiesPhase();
  assert.equal(skips(late.supabase, 'time_limit').length, 2);
});

await test('at the cap: no OpenAI call at all, and one skip row per phase says why', async () => {
  const db = fakeDb({ articles: [article('a')], budgets: [{ day: today, spent_usd: 5 }] });
  const openai = fakeOpenAI();
  const job = newsJob(db, openai);
  await job.loadSpend();
  await job.enrichArticles();
  await job.extractArticleEntitiesPhase();
  assert.equal(openai.calls.length, 0);
  assert.deepEqual(skips(db, 'budget_exceeded').map((row) => [row.pipeline, row.metadata.spent_usd]), [['embeddings', 5], ['entity_extraction', 5]]);
  assert.equal(job.runStatus, 'partial_success');
});

await test('the cap stops the run midway, counting this run and what was spent before', async () => {
  const db = fakeDb({ articles: ['a', 'b', 'c'].map((id) => article(id)), budgets: [{ day: today, spent_usd: '4.900000' }] });
  const openai = fakeOpenAI({ embedding: () => embeddingAnswer(600_000) }); // $0.06 each
  const job = newsJob(db, openai);
  await job.loadSpend();
  await job.enrichArticles();
  assert.equal(openai.calls.length, 2);
});

await test('a failed save is reported, never sent twice, and still counts toward the cap', async () => {
  const db = fakeDb({ articles: [article('a')] }, { rpc: async () => { throw new Error('connection lost after the commit'); } });
  const job = newsJob(db, fakeOpenAI());
  await job.loadSpend();
  await job.enrichArticles();
  await job.spend.save(db);
  await job.saveSpend();
  assert.equal(db.rpcCalls.length, 1);
  near(job.spend.spentTodayUsd, 0.00005);
  assert.equal(job.runStatus, 'partial_success');
  const [{ metadata }] = skips(db, 'spend_not_recorded');
  assert.equal(metadata.stage, 'save');
  assert.match(metadata.message, /^1 OpenAI calls \(\$0\.000050\) may be missing from budgets \(connection lost/);
});

await test('spend that cannot be read or priced is reported, and the news still runs', async () => {
  const db = fakeDb({ articles: [article('a')] }, { fail: { budgets: 'permission denied' } });
  const openai = fakeOpenAI({ embedding: () => ({ data: [{ embedding: [1] }] }) });
  const job = newsJob(db, openai);
  await job.loadSpend();
  await job.enrichArticles();
  await job.saveSpend();
  assert.equal(openai.calls.length, 1);
  assert.deepEqual(skips(db, 'spend_not_recorded').map((row) => row.metadata.stage), ['read', 'price']);
});

const PGlite = await import('@electric-sql/pglite').then((m) => m.PGlite, () => null);
if (PGlite) {
  await test('increment_budget (migration 019) adds small amounts up without losing them', async () => {
    const pg = new PGlite();
    // budgets as PROD has it (read December 21, 2026)
    await pg.exec(`create table budgets(day date primary key, cap_usd numeric default 50, spent_usd numeric(10,6) default 0,
      openai_calls integer default 0, created_at timestamptz default now(), updated_at timestamptz default now());`);
    await pg.exec(/CREATE OR REPLACE FUNCTION increment_budget\([\s\S]*?SECURITY DEFINER;/.exec(migration('019_story_enrichment_helpers.sql'))[0]);
    const db = fakeDb({}, { rpc: async (_name, a) => { await pg.query('select increment_budget($1, $2, $3)', [a.p_day, a.p_cost, a.p_calls]); return { error: null }; } });
    const spend = new OpenAISpend({ limitUsd: 5 });
    for (let i = 0; i < 3; i++) {
      spend.record('gpt-4o-mini', { prompt_tokens: 1000, completion_tokens: 100 });
      await spend.save(db);
    }
    assert.equal(spend.failed.calls, 0);
    const { rows } = await pg.query('select spent_usd, openai_calls from budgets');
    assert.deepEqual(rows, [{ spent_usd: '0.000630', openai_calls: 3 }]);
  });
} else out('  SKIP increment_budget on PGlite (not installed)');

out(`openai-spend: ${passed()} passed`);
