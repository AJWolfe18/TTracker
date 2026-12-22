// ADO-664: an article is sent to OpenAI for tags until it is finished, never after that, and it is not
// grouped into a story before it was tried. Runs the real job (RSSTracker) several times in a row on one
// fake database, because the bugs here only show over more than one run.
// Run: node scripts/tests/article-tagging.test.mjs
import assert from 'node:assert/strict';
import { MAX_TAGGING_ATTEMPTS } from '../rss/tagging-queue.js';
import { chatAnswer, fakeDb, fakeOpenAI, newsJob, skips } from './fixtures/news-job.mjs';
import { testRunner } from './fixtures/pglite.mjs';

const { test, passed } = testRunner((line) => process.stdout.write(`${line}\n`));
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => (ms === 150 ? setImmediate(fn) : realTimeout(fn, ms, ...args)); // no pause between articles

const HOUR = 60 * 60 * 1000;
const hoursAgo = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
/** A new article, as the feed step saves it: entities is [] from the start (migration 022). */
const article = (id, more = {}) => ({ id, title: id, content: 'Text', excerpt: null, embedding_v1: null, entities: [], topic_slug: null, created_at: hoursAgo(1), ...more });
const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const NOTHING_TO_TAG = () => chatAnswer('{"entities":[]}');

/** A database that answers get_unclustered_articles like migration 042: embedded, in no story, newest first. */
function newsDb(articles, options = {}) {
  const db = fakeDb({ articles, article_story: [], pipeline_skips: [] }, {
    ...options,
    rpc: async (name, args) => {
      if (name !== 'get_unclustered_articles') return { data: null, error: null };
      const grouped = new Set(db.tables.article_story.map((row) => row.article_id));
      const found = db.tables.articles.filter((a) => a.embedding_v1 && !grouped.has(a.id));
      found.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      return { data: found.slice(0, args.limit_count).map(({ id, created_at }) => ({ id, published_date: created_at.slice(0, 10) })), error: null };
    },
  });
  return db;
}

/** One news run after another on the same database. Returns what this run tagged and grouped. */
async function run(db, answers) {
  const openai = fakeOpenAI(answers);
  const job = newsJob(db, openai);
  const grouped = [];
  job.clusterArticle = async (id) => {
    const { topic_slug: slug } = db.tables.articles.find((a) => a.id === id);
    grouped.push({ id, slug });
    db.tables.article_story.push({ article_id: id });
    return { story_id: 1 };
  };
  await job.enrichArticles();
  await job.extractArticleEntitiesPhase();
  await job.clusterArticles();
  const titles = (kind) => openai.calls.filter((call) => call.kind === kind).map((call) => /^Title: (.+)/.exec(call.text)[1]);
  const [entities, slugs] = [titles('entities'), titles('slug')];
  return { job, grouped, entities, slugs, sent: [...new Set([...entities, ...slugs])] };
}

await test('checked once with nothing to tag: finished, and never sent again', async () => {
  const db = newsDb([article('empty')]);
  const first = await run(db, { entities: NOTHING_TO_TAG });
  assert.deepEqual([first.entities, first.slugs], [['empty'], ['empty']]);
  assert.deepEqual([db.tables.articles[0].entities, db.tables.articles[0].topic_slug], [[], 'TRUMP-FIRES-WRAY']);
  const second = await run(db);
  assert.deepEqual([second.entities, second.slugs], [[], []]);
});

await test('130 waiting articles behind 60 finished ones with no tags: all tagged once, none grouped untagged', async () => {
  const finished = many(60, (i) => article(`finished-${i}`, { topic_slug: 'DONE', embedding_v1: '[1]', created_at: hoursAgo(0.5) }));
  const waiting = many(130, (i) => article(`waiting-${i}`, { created_at: hoursAgo(2 + i / 10) }));
  const db = newsDb([...finished, ...waiting]);
  db.tables.article_story.push(...finished.map(({ id }) => ({ article_id: id })));

  const runs = [];
  for (let i = 0; i < 4; i++) runs.push(await run(db));

  assert.deepEqual(runs.map((r) => r.entities.length), [50, 50, 30, 0]);
  assert.equal(new Set(runs.flatMap((r) => r.entities)).size, 130, 'no article is sent twice');
  assert.deepEqual(runs.map((r) => r.grouped.length), [50, 50, 30, 0]);
  assert.ok(runs.flatMap((r) => r.grouped).every(({ slug }) => slug), 'every article was tagged before it was grouped');
  assert.deepEqual(skips(db, 'waiting_for_tags').map((row) => row.metadata.articles), [50, 30]);
});

await test('held-back articles do not crowd out the ready ones', async () => {
  const held = many(150, (i) => article(`held-${i}`, { embedding_v1: '[1]' }));
  const ready = many(20, (i) => article(`ready-${i}`, { embedding_v1: '[1]', topic_slug: 'READY', created_at: hoursAgo(30) }));
  const { grouped } = await run(newsDb([...held, ...ready]));
  assert.equal(grouped.filter(({ id }) => id.startsWith('ready')).length, 20);
  assert.equal(grouped.length, 70);
});

const FAILURES = {
  'an unreadable answer': { entities: () => chatAnswer('not json') },
  'an answer in the wrong shape': { entities: () => chatAnswer('{"people":"none"}') },
  'a refused article': { entities: () => { throw Object.assign(new Error('invalid request'), { status: 400 }); } },
  'no usable slug': { slug: () => chatAnswer('?') },
};
for (const [name, answers] of Object.entries(FAILURES)) {
  await test(`${name}: grouped anyway, tried again up to the limit, then left alone`, async () => {
    const db = newsDb([article('bad')]);
    const first = await run(db, answers);
    assert.deepEqual(first.grouped, [{ id: 'bad', slug: null }]);
    for (let i = 1; i < MAX_TAGGING_ATTEMPTS; i++) assert.deepEqual((await run(db, answers)).sent, ['bad']);
    assert.equal(skips(db, 'max_retries_exceeded').length, 1);
    assert.deepEqual((await run(db, answers)).sent, []);
    assert.deepEqual(skips(db, 'tagging_failed').map((row) => row.metadata.attempt), [1, 2, 3, 4, 5]);
  });
}

await test('a failed article that answers later is finished', async () => {
  const db = newsDb([article('late')]);
  await run(db, FAILURES['a refused article']);
  await run(db);
  assert.equal(db.tables.articles[0].topic_slug, 'TRUMP-FIRES-WRAY');
  assert.deepEqual((await run(db)).entities, []);
});

await test('entities that were found are not asked for again when only the slug failed', async () => {
  const db = newsDb([article('half')]);
  await run(db, FAILURES['no usable slug']);
  const second = await run(db);
  assert.deepEqual([second.entities, second.slugs], [[], ['half']]);
});

await test('failed articles never keep a new one waiting', async () => {
  const db = newsDb(many(50, (i) => article(`bad-${i}`)));
  await run(db, FAILURES['a refused article']);
  db.tables.articles.push(article('new', { created_at: hoursAgo(5) }));
  assert.equal((await run(db)).entities[0], 'new');
});

await test('an article at the retry limit is still grouped, and articles past the window are neither tagged nor held', async () => {
  const db = newsDb([article('given-up', { embedding_v1: '[1]' }), article('old', { embedding_v1: '[1]', created_at: hoursAgo(32 * 24) })]);
  db.tables.pipeline_skips.push(...many(MAX_TAGGING_ATTEMPTS, (i) => ({ id: i + 1, pipeline: 'entity_extraction', reason: 'tagging_failed', entity_id: 'given-up', created_at: hoursAgo(3) })));
  const { entities, grouped } = await run(db);
  assert.deepEqual(entities, []);
  assert.deepEqual(grouped.map(({ id }) => id).sort(), ['given-up', 'old']);
});

await test('more than 1,000 failure rows are all counted', async () => {
  const db = newsDb([article('given-up')]);
  const failure = (i, id) => ({ id: i, pipeline: 'entity_extraction', reason: 'tagging_failed', entity_id: id, created_at: hoursAgo(3) });
  db.tables.pipeline_skips.push(...many(1100, (i) => failure(i + 1, `other-${i}`)), ...many(MAX_TAGGING_ATTEMPTS, (i) => failure(2000 + i, 'given-up')));
  assert.deepEqual((await run(db)).entities, []);
});

await test('after a 25-day outage the oldest articles are still tagged before they are grouped', async () => {
  const db = newsDb(many(60, (i) => article(`a${i}`, { created_at: hoursAgo(25 * 24 - i) })));
  const grouped = [...(await run(db)).grouped, ...(await run(db)).grouped];
  assert.equal(grouped.length, 60);
  assert.ok(grouped.every(({ slug }) => slug));
});

/** The whole run(), which decides if the workflow goes red. */
async function wholeRun(db, clusterArticle = async (id) => { db.tables.article_story.push({ article_id: id }); return { story_id: 1 }; }) {
  const job = newsJob(db, fakeOpenAI());
  job.selectFeeds = async () => [];
  job.clusterArticle = clusterArticle;
  await job.run();
}

await test('articles held because tagging broke: nothing is grouped blind, and the run fails so the alert goes out', async () => {
  const db = newsDb([article('a', { embedding_v1: '[1]' })], { fail: { pipeline_skips: 'statement timeout' } });
  await assert.rejects(wholeRun(db), /1 articles wait for tags, and tagging failed \(statement timeout\)/);
  assert.deepEqual(db.tables.article_story, []);
});

await test('the untagged articles cannot be read: nothing is grouped blind, and the run fails', async () => {
  const db = newsDb([article('a', { embedding_v1: '[1]' })], { fail: { articles: 'statement timeout' } });
  await assert.rejects(wholeRun(db), /could not be grouped \(statement timeout\)/);
  assert.deepEqual(db.tables.article_story, []);
});

await test('a normal run, a backlog and a tagging error that holds nothing do not fail the run', async () => {
  await wholeRun(newsDb([article('a')]));
  await wholeRun(newsDb(many(80, (i) => article(`a${i}`))));
  await wholeRun(newsDb([article('done', { embedding_v1: '[1]', topic_slug: 'DONE' })], { fail: { pipeline_skips: 'timeout' } }));
});

await test('more than 1,000 given-up or held articles do not hide the ones behind them', async () => {
  const failure = (i, id) => ({ id: i, pipeline: 'entity_extraction', reason: 'tagging_failed', entity_id: id, created_at: hoursAgo(3) });
  const givenUp = many(1100, (i) => article(`given-up-${i}`));
  const db = newsDb([...givenUp, article('behind', { created_at: hoursAgo(48) })]);
  db.tables.pipeline_skips.push(...many(1100 * MAX_TAGGING_ATTEMPTS, (i) => failure(i + 1, `given-up-${i % 1100}`)));
  assert.deepEqual((await run(db)).entities, ['behind']);

  const held = many(1200, (i) => article(`held-${i}`, { embedding_v1: '[1]' }));
  const { grouped } = await run(newsDb([...held, article('ready', { embedding_v1: '[1]', topic_slug: 'READY', created_at: hoursAgo(72) })]));
  assert.ok(grouped.some(({ id }) => id === 'ready'));
});

const DOWN = Object.assign(new Error('overloaded'), { status: 503 });
for (const step of ['entities', 'slug']) {
  await test(`OpenAI is down (${step}): no try is used up, nothing is grouped untagged, and the run fails`, async () => {
    const db = newsDb(many(5, (i) => article(`a${i}`)));
    for (let i = 0; i < 6; i++) {
      const down = await run(db, { [step]: () => { throw DOWN; } });
      assert.equal(down.sent.length, 3, 'stops after three errors in a row');
      assert.deepEqual(down.grouped, []);
      assert.match(down.job.groupingBlocked, /5 articles wait for tags, and tagging failed \(overloaded\)/);
    }
    assert.equal(skips(db, 'tagging_failed').length, 0);
    const back = await run(db);
    assert.equal(back.grouped.length, 5);
    assert.ok(back.grouped.every(({ slug }) => slug));
  });
}

/** Saving tags fails with this error; everything else works. */
function breakSaving(db, error) {
  const from = db.from;
  db.from = (table) => {
    const query = from(table);
    if (table !== 'articles') return query;
    const update = query.update;
    return Object.assign(query, { update: (values) => ('topic_slug' in values ? { eq: async () => ({ error }) } : update(values)) });
  };
  return () => { db.from = from; };
}

await test('the database cannot save the tags: no try is used up, and the articles wait until it can', async () => {
  const db = newsDb(many(5, (i) => article(`a${i}`)));
  const repair = breakSaving(db, { code: '57014', message: 'statement timeout' });
  for (let i = 0; i < 6; i++) {
    const down = await run(db);
    assert.deepEqual([down.sent.length, down.grouped.length], [3, 0]);
    assert.match(down.job.groupingBlocked, /tagging failed \(the tags could not be saved \(statement timeout\)\)/);
  }
  assert.equal(skips(db, 'tagging_failed').length, 0);
  repair();
  assert.equal((await run(db)).grouped.filter(({ slug }) => slug).length, 5);
});

await test('tags the database can never store count as a failed try, so they do not loop', async () => {
  const db = newsDb([article('odd')]);
  breakSaving(db, { code: '22P05', message: 'unsupported Unicode escape sequence' });
  for (let i = 0; i < MAX_TAGGING_ATTEMPTS; i++) await run(db);
  assert.deepEqual((await run(db)).sent, []);
});

await test('one timeout: that article waits for the next run, the others go on', async () => {
  const db = newsDb([article('a'), article('b')]);
  let calls = 0;
  const first = await run(db, { entities: () => { if (++calls === 1) throw new Error('timeout'); return NOTHING_TO_TAG(); } });
  assert.deepEqual([first.sent.length, first.grouped.length, first.job.groupingBlocked], [2, 1, null]);
  assert.equal((await run(db)).grouped.length, 1);
});

await test('an article from the first day the grouping query still returns is tagged first', async () => {
  const day = new Date();
  day.setUTCHours(0, 0, 1, 0);
  day.setUTCDate(day.getUTCDate() - 30);
  const { grouped } = await run(newsDb([article('edge', { embedding_v1: '[1]', created_at: day.toISOString() })]));
  assert.ok(grouped[0].slug);
});

await test('a failed try that cannot be counted stops the tagging for this run', async () => {
  const db = newsDb([article('a'), article('b')]);
  const from = db.from;
  db.from = (table) => (table === 'pipeline_skips' ? { ...from(table), insert: async () => ({ error: { message: 'read only' } }) } : from(table));
  const { job, sent } = await run(db, FAILURES['a refused article']);
  assert.equal(sent.length, 1);
  assert.equal(job.runStatus, 'partial_success');
});

await test('one article that cannot be grouped is recorded; when none can, the run fails', async () => {
  const groupAll = (fails) => async (id) => { if (fails(id)) throw new Error('link not saved'); return { story_id: 1 }; };
  const db = newsDb([article('a'), article('b')]);
  await wholeRun(db, groupAll((id) => id === 'a'));
  assert.deepEqual(skips(db, 'grouping_failed').map((row) => row.entity_id), ['a']);
  await assert.rejects(wholeRun(newsDb([article('a'), article('b')]), groupAll(() => true)), /no article could be grouped \(link not saved\)/);
  await wholeRun(newsDb([article('a')]), groupAll(() => true)); // a single bad article raises no alert
});

process.stdout.write(`article-tagging: ${passed()} passed\n`);
