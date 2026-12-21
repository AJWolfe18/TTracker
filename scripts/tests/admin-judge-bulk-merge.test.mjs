/**
 * ADO-656: the admin Judge tab "Merge selected" (tick several Judge pairs, one confirm, merges run in the
 * background while the rest of the list stays clickable).
 *
 * Runs the real helpers extracted from public/admin.html (text/babel script, between the
 * `bulkCombine:start` / `bulkCombine:end` markers, the same block the Stories tab Combine test uses):
 * the page's write queue, the shared merge runner and the confirm-list plan, against a fake
 * admin-judge-merge that behaves like merge_stories (migration 102). Also checks the Judge tab is wired to them.
 *
 * Run: node scripts/tests/admin-judge-bulk-merge.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const adminHtml = readFileSync(`${repoRoot}public/admin.html`, 'utf8').replace(/\r\n/g, '\n');
const helperSrc = adminHtml.match(/\/\/ bulkCombine:start([\s\S]*?)\/\/ bulkCombine:end/);
assert.ok(helperSrc, 'bulkCombine:start/end markers not found in admin.html');

const { runMergeJobs, createWriteQueue, buildPairPlan, invokeAdminJudgeMerge } = new Function(
  `${helperSrc[1]}\nreturn { runMergeJobs, createWriteQueue, buildPairPlan, invokeAdminJudgeMerge };`,
)();

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
// Fails instead of hanging: a deadlock shows up as a test failure, not a stuck run.
const within = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms (deadlock?)`)), ms)),
]);

// A fake admin-judge-merge: stories { id: { articles, mergedInto } }. Replies like merge_stories does.
// Records every call, and notes if two writes are ever in flight at the same time (the queue must prevent it).
function fakeServer(stories, { delayMs = 5, failLoser = null, throwOnceForLoser = null, noReplyForLoser = null } = {}) {
  const calls = [];
  let writesInFlight = 0;
  let overlap = null;
  const invokeMerge = async (body) => {
    calls.push(body);
    if (body.action === 'refresh') return { ok: true };
    const isWrite = body.action !== 'preview';
    if (isWrite && writesInFlight > 0) overlap = `two writes at once (${body.action} ${body.survivor_id}<-${body.loser_id})`;
    if (isWrite) writesInFlight++;
    try {
      await tick(delayMs);
      const s = stories[body.survivor_id];
      const l = stories[body.loser_id];
      if (body.action === 'preview') {
        return { ok: !!(s && l), survivor: s && { id: body.survivor_id, merged_into_story_id: s.mergedInto }, loser: l && { id: body.loser_id, merged_into_story_id: l.mergedInto } };
      }
      if (body.action === 'dismiss') return { ok: true };
      if (throwOnceForLoser === body.loser_id) {
        throwOnceForLoser = null;
        l.mergedInto = body.survivor_id; // the merge commits, but the reply is lost
        s.articles += l.articles;
        l.articles = 0;
        throw Object.assign(new Error('Connection problem (Failed to send a request)'), { indeterminate: true });
      }
      if (!s || !l) return { ok: false, reason: !s ? 'survivor_not_found' : 'loser_not_found' };
      if (noReplyForLoser === body.loser_id) {
        noReplyForLoser = null;
        // The client gives up, but the server finishes the merge later (after the re-check).
        setTimeout(() => { l.mergedInto = body.survivor_id; s.articles += l.articles; l.articles = 0; }, delayMs * 3);
        throw Object.assign(new Error('No reply after 90 seconds'), { indeterminate: true });
      }
      if (failLoser === body.loser_id) return { ok: false, reason: 'run_merge_cap_reached' };
      if (l.mergedInto != null) return { ok: true, skipped: true, reason: 'loser_already_merged', survivor_id: l.mergedInto };
      if (s.mergedInto != null) return { ok: false, reason: 'survivor_is_merged', survivor_points_to: s.mergedInto };
      const moved = l.articles;
      s.articles += moved;
      l.articles = 0;
      l.mergedInto = body.survivor_id;
      return { ok: true, articles_moved: moved, survivor_source_count: s.articles };
    } finally {
      if (isWrite) writesInFlight--;
    }
  };
  const writes = () => calls.filter((c) => c.action !== 'preview').map((c) => (c.action === 'refresh' ? 'refresh' : `${c.action} ${c.survivor_id}<-${c.loser_id}`));
  return { invokeMerge, calls, writes, overlap: () => overlap };
}

const stories = (spec) => Object.fromEntries(Object.entries(spec).map(([id, articles]) => [id, { articles, mergedInto: null }]));

// ---- the runner ----
test('A+B then B+C: run in order, never together; B+C reports "already merged into #A" and leaves C alone', async () => {
  const db = stories({ 1: 4, 2: 2, 3: 3 });
  const server = fakeServer(db);
  const results = await runMergeJobs(
    [{ key: 'ab', survivorId: 1, loserId: 2 }, { key: 'bc', survivorId: 2, loserId: 3 }],
    { invokeMerge: server.invokeMerge },
  );
  assert.equal(server.overlap(), null);
  assert.deepEqual(results.map((r) => [r.key, r.kind]), [['ab', 'merged'], ['bc', 'not_run']]);
  assert.match(results[1].text, /#2 was already merged into #1, so nothing was written/);
  assert.equal(db[2].mergedInto, 1);
  assert.equal(db[3].mergedInto, null, 'C is never written to: the confirm showed B as the keeper, not A');
  assert.equal(db[1].articles, 6);
  assert.deepEqual(server.writes(), ['merge 1<-2', 'merge 2<-3'], 'one merge call per pair, no retry against another story');
});

test('a pair whose story was already absorbed reports "already merged into #X", not an error', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1 });
  const server = fakeServer(db);
  const results = await runMergeJobs(
    [{ key: 'ab', survivorId: 1, loserId: 2 }, { key: 'cb', survivorId: 3, loserId: 2 }, { key: 'ba', survivorId: 2, loserId: 1 }],
    { invokeMerge: server.invokeMerge },
  );
  assert.deepEqual(results.map((r) => r.kind), ['merged', 'already', 'already']);
  assert.match(results[1].text, /Already merged into #1/);
  assert.match(results[2].text, /Already merged: #2 is part of #1 — nothing to do/);
  assert.equal(db[3].mergedInto, null, 'C is left alone');
});

test('one failure does not stop the rest, and each result says why', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 4: 1 });
  const server = fakeServer(db, { failLoser: 2 });
  const results = await runMergeJobs(
    [{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'b', survivorId: 1, loserId: 9 }, { key: 'c', survivorId: 3, loserId: 4 }],
    { invokeMerge: server.invokeMerge },
  );
  assert.deepEqual(results.map((r) => r.kind), ['failed', 'failed', 'merged']);
  assert.match(results[0].text, /safety cap/);
  assert.match(results[1].text, /no longer exists/);
});

test('a lost reply is "unknown", never re-checked into merged or failed', async () => {
  const db = stories({ 1: 1, 2: 1 });
  const server = fakeServer(db, { throwOnceForLoser: 2 });
  const [row] = await runMergeJobs([{ key: 'a', survivorId: 1, loserId: 2 }], { invokeMerge: server.invokeMerge });
  assert.equal(row.kind, 'unknown');
  assert.match(row.text, /Connection problem.*the result is unknown/);
  assert.deepEqual(server.calls.map((c) => c.action), ['merge'], 'no re-check call');
});

test('a definitive server refusal (an error without indeterminate) is "failed" and marks nothing unsure', async () => {
  const queue = createWriteQueue();
  const invokeMerge = async (body) => {
    if (body.loser_id === 2) throw new Error('survivor_id and loser_id must be positive integers');
    return { ok: true, articles_moved: 1 };
  };
  const results = await runMergeJobs([{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'b', survivorId: 2, loserId: 3 }], { invokeMerge, queue });
  assert.deepEqual(results.map((r) => r.kind), ['failed', 'merged']);
  assert.equal(queue.isUnsure(2), false);
});

test('no reply (timeout): result unknown, later writes on its stories are refused at once, the refresh is still sent', async () => {
  // The merge of 2 into 1 times out and commits only after the re-check; the runner can't know it landed.
  const db = stories({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 });
  const server = fakeServer(db, { noReplyForLoser: 2 });
  const queue = createWriteQueue();
  const results = await runMergeJobs(
    [{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'b', survivorId: 2, loserId: 3 }, { key: 'c', survivorId: 4, loserId: 5 }],
    { invokeMerge: server.invokeMerge, via: 'judge_bulk', queue },
  );
  await tick(5); // the closing refresh is sent, not waited for
  assert.deepEqual(results.map((r) => r.kind), ['unknown', 'not_run', 'merged']);
  assert.match(results[0].text, /No reply after 90 seconds, so the result is unknown.*Reload the Judge list to check/);
  assert.match(results[1].text, /Not run: an earlier merge on #2 got no reply/);
  assert.deepEqual(server.writes(), ['merge 1<-2', 'merge 4<-5', 'refresh'], 'nothing sent for the refused pair');

  // Only an "unknown" result (no pair classified merged): the refresh is still sent when the queue empties.
  const lonely = fakeServer(stories({ 1: 1, 2: 1 }), { noReplyForLoser: 2 });
  const q2 = createWriteQueue();
  const [row] = await runMergeJobs([{ key: 'a', survivorId: 1, loserId: 2 }], { invokeMerge: lonely.invokeMerge, via: 'judge_bulk', queue: q2 });
  await tick(5);
  assert.equal(row.kind, 'unknown');
  assert.deepEqual(lonely.calls.map((c) => c.action), ['merge', 'refresh']);
});

test("Codex round 2 interleaving: batch A+B, C+D plus a queued row action on B+C; A+B times out -> no hang", async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 4: 1 });
  const server = fakeServer(db, { noReplyForLoser: 2, delayMs: 20 });
  const queue = createWriteQueue();
  const opts = { invokeMerge: server.invokeMerge, via: 'judge_bulk', queue };
  const batch = runMergeJobs([{ key: 'ab', survivorId: 1, loserId: 2 }, { key: 'cd', survivorId: 3, loserId: 4 }], opts);
  await tick(5); // A+B is running
  const merge = runMergeJobs([{ key: 'bc', survivorId: 2, loserId: 3 }], opts); // a row's merge… on B+C
  const dismiss = queue.push([2, 3], () => server.invokeMerge({ action: 'dismiss', survivor_id: 2, loser_id: 3 }), (id) => ({ ok: false, reason: 'earlier_no_reply', story_id: id }));
  const [[ab, cd], [bc], dismissed] = await within(Promise.all([batch, merge, dismiss]), 2000, 'the queue');
  await tick(5);
  assert.deepEqual([ab.kind, cd.kind, bc.kind], ['unknown', 'merged', 'not_run']);
  assert.deepEqual(dismissed, { ok: false, reason: 'earlier_no_reply', story_id: 2 });
  assert.equal(server.overlap(), null);
  assert.deepEqual(server.writes(), ['merge 1<-2', 'merge 3<-4', 'refresh']);
});

test('one write at a time, in click order: a row click during a batch waits its turn, even on unrelated stories', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 7: 1, 8: 1 });
  const server = fakeServer(db, { delayMs: 10 });
  const queue = createWriteQueue();
  const started = [];
  const opts = { invokeMerge: server.invokeMerge, queue, onStart: (job) => started.push(job.key) };
  const batch = runMergeJobs([{ key: 'ab', survivorId: 1, loserId: 2 }, { key: 'xy', survivorId: 7, loserId: 8 }], opts);
  const click = runMergeJobs([{ key: 'bc', survivorId: 2, loserId: 3 }], opts);
  await tick(3);
  assert.deepEqual(started, ['ab'], 'only the front of the queue runs');
  const [[ab, xy], [bc]] = await Promise.all([batch, click]);
  assert.deepEqual(started, ['ab', 'xy', 'bc']);
  assert.equal(server.overlap(), null);
  assert.deepEqual([ab.kind, xy.kind, bc.kind], ['merged', 'merged', 'not_run'], 'B+C ran after A+B, so B was already in A');
});

test('queue: a write that throws does not stop the next; a no-reply throw marks its stories unsure until cleared', async () => {
  const queue = createWriteQueue();
  const refused = (id) => `refused #${id}`;
  await assert.rejects(queue.push([1, 2], async () => { throw new Error('boom'); }, refused));
  assert.equal(await queue.push([2, 3], async () => 'ran', refused), 'ran');
  await assert.rejects(queue.push([4, 5], async () => { throw Object.assign(new Error('No reply after 90 seconds'), { indeterminate: true }); }, refused));
  assert.equal(await queue.push([5, 6], async () => 'ran', refused), 'refused #5');
  // A Judge list load that started before the no-reply does not clear it; one that started after does.
  queue.clearUnsureBefore(Date.now() - 60000);
  assert.equal(await queue.push([5, 6], async () => 'ran', refused), 'refused #5');
  await tick(2);
  queue.clearUnsureBefore(Date.now());
  assert.equal(await queue.push([5, 6], async () => 'ran', refused), 'ran');
});

test('Stories tab Combine: a keeper merged away mid-batch reports "already merged" and nothing is written (retryable)', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 9: 1 });
  db[1].mergedInto = 9;
  const server = fakeServer(db);
  const queue = createWriteQueue();
  const [row] = await runMergeJobs([{ key: 2, survivorId: 1, loserId: 2 }], { invokeMerge: server.invokeMerge, via: 'stories_combine', queue });
  await tick(5); // the closing refresh is sent, not waited for
  assert.equal(row.kind, 'not_run');
  assert.match(row.text, /#1 was already merged into #9/);
  assert.equal(db[2].mergedInto, null);
  assert.deepEqual(server.writes(), ['merge 1<-2', 'refresh']);
});

test('one Tracker refresh when the queue empties after batch merges; none for a single merge (the server did it)', async () => {
  const server = fakeServer(stories({ 1: 1, 2: 1, 3: 1, 4: 1 }));
  const queue = createWriteQueue();
  const opts = { invokeMerge: server.invokeMerge, via: 'judge_bulk', queue };
  // Two batches queued back to back: still one refresh, after both.
  await Promise.all([
    runMergeJobs([{ key: 2, survivorId: 1, loserId: 2 }, { key: 3, survivorId: 1, loserId: 3 }], opts),
    runMergeJobs([{ key: 4, survivorId: 1, loserId: 4 }], opts),
  ]);
  await tick(5); // the closing refresh is sent, not waited for
  assert.deepEqual(server.calls.map((c) => [c.action, c.via]), [['merge', 'judge_bulk'], ['merge', 'judge_bulk'], ['merge', 'judge_bulk'], ['refresh', undefined]]);
  const single = fakeServer(stories({ 1: 1, 2: 1 }));
  const q2 = createWriteQueue();
  await runMergeJobs([{ key: 2, survivorId: 1, loserId: 2 }], { invokeMerge: single.invokeMerge, queue: q2 });
  await tick(5);
  assert.deepEqual(single.calls.map((c) => c.action), ['merge'], 'no via: the server refreshed after the merge itself');
});

// ---- the real exchange (exchangeAdminJudgeMerge via invokeAdminJudgeMerge) against a fake Supabase client ----
// Error shapes follow @supabase/functions-js: FunctionsHttpError has the Response as context; fetch and relay
// errors do not carry a server decision.
const httpError = (status, json) => ({ name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status, json } });
const fetchError = () => ({ name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('fetch failed') });
const relayError = () => ({ name: 'FunctionsRelayError', message: 'Relay Error invoking the Edge Function', context: { status: 502, json: async () => ({}) } });

// A fake supabase client over the fakeServer stories. reply(body) can override the reply for one call.
function fakeSupabase(server, reply = () => null) {
  return {
    functions: {
      invoke: async (name, { body }) => {
        assert.equal(name, 'admin-judge-merge');
        const special = await reply(body);
        if (special) return special;
        try { return { data: await server.invokeMerge(body), error: null }; } catch (err) { return { data: null, error: fetchError() }; }
      },
    },
  };
}

test('exchange: transport error before the commit -> unknown, and B+C is refused (the late A+B commit carries nothing)', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1 });
  const server = fakeServer(db);
  const supabase = fakeSupabase(server, (body) => {
    if (body.action === 'merge' && body.loser_id === 2) {
      setTimeout(() => { db[2].mergedInto = 1; }, 30); // the server commits after the connection dropped
      return { data: null, error: fetchError() };
    }
    return null;
  });
  const queue = createWriteQueue();
  const results = await runMergeJobs(
    [{ key: 'ab', survivorId: 1, loserId: 2 }, { key: 'bc', survivorId: 2, loserId: 3 }],
    { invokeMerge: (body) => invokeAdminJudgeMerge(supabase, 'pw', body), via: 'judge_bulk', queue },
  );
  assert.deepEqual(results.map((r) => r.kind), ['unknown', 'not_run']);
  assert.match(results[0].text, /Connection problem.*the result is unknown/);
  assert.deepEqual(server.writes(), ['refresh'], 'B+C was never sent (only the closing refresh)');
  await tick(40);
  assert.equal(db[3].mergedInto, null);
});

test('exchange: a stalled error body is "unknown" within the deadline and the queue moves on', async () => {
  const server = fakeServer(stories({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 }));
  const never = () => new Promise(() => {});
  const supabase = fakeSupabase(server, (body) => {
    if (body.loser_id === 2) return { data: null, error: httpError(400, never) };   // body never completes
    if (body.loser_id === 4) return { data: null, error: httpError(504, never) };   // 5xx: not even read
    if (body.loser_id === 6) return never();                                         // no reply at all
    return null;
  });
  const queue = createWriteQueue();
  const started = Date.now();
  const results = await within(runMergeJobs(
    [{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'b', survivorId: 3, loserId: 4 }, { key: 'c', survivorId: 5, loserId: 6 }, { key: 'd', survivorId: 1, loserId: 3 }],
    { invokeMerge: (body) => invokeAdminJudgeMerge(supabase, 'pw', body, 0.05), queue },
  ), 2000, 'the queue');
  assert.deepEqual(results.map((r) => r.kind), ['unknown', 'unknown', 'unknown', 'not_run']);
  assert.match(results[0].text, /No reply after 0\.05 seconds/);
  assert.match(results[1].text, /Server error 504/);
  assert.match(results[2].text, /No reply after 0\.05 seconds/);
  assert.ok(Date.now() - started < 1000);
});

test('exchange: a decoded 4xx is definitive (failed, nothing unsure); relay, thrown and unreadable replies are not', async () => {
  const server = fakeServer(stories({ 1: 1, 2: 1, 3: 1 }));
  const replies = {
    2: { data: null, error: httpError(400, async () => ({ error: 'survivor_id and loser_id must be different stories' })) },
    3: { data: null, error: relayError() },
  };
  const supabase = fakeSupabase(server, (body) => replies[body.loser_id] || null);
  const queue = createWriteQueue();
  const results = await runMergeJobs(
    [{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'b', survivorId: 1, loserId: 3 }],
    { invokeMerge: (body) => invokeAdminJudgeMerge(supabase, 'pw', body), queue },
  );
  assert.deepEqual(results.map((r) => r.kind), ['failed', 'unknown']);
  assert.match(results[0].text, /Failed: survivor_id and loser_id must be different stories/);
  assert.equal(queue.isUnsure(2), false, 'a definitive refusal marks nothing');
  assert.equal(queue.isUnsure(3), true);

  const thrown = { functions: { invoke: async () => { throw new TypeError('NetworkError'); } } };
  await assert.rejects(invokeAdminJudgeMerge(thrown, 'pw', { action: 'merge' }), (err) => err.indeterminate === true && /Connection problem/.test(err.message));
  const unreadable = { functions: { invoke: async () => ({ data: null, error: httpError(409, async () => { throw new SyntaxError('bad json'); }) }) } };
  await assert.rejects(invokeAdminJudgeMerge(unreadable, 'pw', { action: 'merge' }), (err) => err.indeterminate === true && /could not be read \(HTTP 409\)/.test(err.message));
  const emptyOk = { functions: { invoke: async () => ({ data: null, error: null }) } };
  await assert.rejects(invokeAdminJudgeMerge(emptyOk, 'pw', { action: 'merge' }), (err) => err.indeterminate === true);
  const ok = { functions: { invoke: async () => ({ data: { ok: true }, error: null }) } };
  assert.deepEqual(await invokeAdminJudgeMerge(ok, 'pw', { action: 'merge' }), { ok: true });
});

// ---- the confirm list ----
const preview = (id, extra = {}) => ({ id, primary_headline: `Story ${id}`, article_count: 1, merged_into_story_id: null, front: null, ...extra });

test('plan: chained pairs say which pair will write nothing, and how many articles move', () => {
  const byId = { 1: preview(1, { article_count: 4 }), 2: preview(2, { article_count: 2 }), 3: preview(3, { article_count: 3 }) };
  const plan = buildPairPlan([{ key: 'ab', survivorId: 1, loserId: 2 }, { key: 'bc', survivorId: 2, loserId: 3 }], byId);
  assert.deepEqual(plan.map((p) => [p.kind, p.articles]), [['merge', 2], ['nothing', 0]]);
  assert.match(plan[1].notes[0], /If the pairs above go through, #2 will be part of #1 by then, so nothing is written for this pair\. Tick #1 and #3 together/);
  // Reverse order: C joins B first, then B (with C's articles) joins A. Both pairs write.
  const reversed = buildPairPlan([{ key: 'bc', survivorId: 2, loserId: 3 }, { key: 'ab', survivorId: 1, loserId: 2 }], byId);
  assert.deepEqual(reversed.map((p) => [p.kind, p.articles]), [['merge', 3], ['merge', 5]]);
});

test('plan: already-merged stories and missing stories are flagged, not counted, and never redirected', () => {
  const byId = { 1: preview(1), 2: preview(2, { merged_into_story_id: 1 }), 3: preview(3), 5: preview(5, { merged_into_story_id: 9 }) };
  const plan = buildPairPlan([
    { key: 'a', survivorId: 1, loserId: 2 }, // #2 is already in #1
    { key: 'b', survivorId: 3, loserId: 2 }, // #2 is already in #1
    { key: 'c', survivorId: 5, loserId: 3 }, // #5 is already in #9: nothing, and #3 does NOT go to #9
    { key: 'd', survivorId: 1, loserId: 4 }, // #4 not found
  ], byId);
  assert.deepEqual(plan.map((p) => p.kind), ['nothing', 'nothing', 'nothing', 'missing']);
  assert.match(plan[0].notes[0], /#2 is already part of #1, so nothing is written/);
  assert.doesNotMatch(plan[0].notes[0], /Tick/, 'no tip when the absorbed story is the one already merged');
  assert.match(plan[2].notes[0], /#5 is already part of #9, so nothing is written for this pair\. Tick #9 and #3 together/);
  // The tip follows a chain to the live story: #6 -> #9 -> #10 suggests #10, never the merged-away #9.
  const chain = buildPairPlan([{ key: 'e', survivorId: 6, loserId: 3 }], { 3: preview(3), 6: preview(6, { merged_into_story_id: 9 }), 9: preview(9, { merged_into_story_id: 10 }) });
  assert.match(chain[0].notes[0], /#6 is already part of #10.*Tick #10 and #3 together/);
  assert.match(plan[3].notes[0], /#4 not found/);
  assert.ok(plan.every((p) => !('target' in p)));
});

test('plan: a story on a front the kept story is not on gets a note, and later pairs count with the front it took over', () => {
  const front = { event_id: 4, name: 'The Epstein Files' };
  const plan = buildPairPlan([{ key: 'a', survivorId: 1, loserId: 2 }], { 1: preview(1), 2: preview(2, { front }) });
  assert.deepEqual(plan[0].notes, ['#1 takes over the front "The Epstein Files" from #2.']);
  const chain = buildPairPlan([{ key: 'a', survivorId: 2, loserId: 3 }, { key: 'b', survivorId: 1, loserId: 2 }], { 1: preview(1), 2: preview(2), 3: preview(3, { front }) });
  assert.deepEqual(chain[1].notes, ['#1 takes over the front "The Epstein Files" from #2.']);
  const same = buildPairPlan([{ key: 'a', survivorId: 1, loserId: 2 }], { 1: preview(1, { front }), 2: preview(2, { front }) });
  assert.deepEqual(same[0].notes, []);
});

// ---- wiring in the Judge tab ----
const judgeTab = adminHtml.match(/function JudgeTab\([\s\S]*?\n {8}}\n/)?.[0];
const confirmModal = adminHtml.match(/function JudgeMergeConfirmModal\([\s\S]*?\n {8}}\n/)?.[0];

test('Judge tab: rows have tick boxes and a "Merge selected" bar, merges go through the shared runner and queue', () => {
  assert.ok(judgeTab, 'JudgeTab not found');
  assert.match(judgeTab, /type="checkbox" checked=\{selected\.has\(row\.id\)\}/);
  assert.match(judgeTab, /Merge selected \(\{selected\.size\}\)/);
  assert.match(judgeTab, /className="combine-bar"/, 'sticky bar, reachable at phone width');
  assert.match(judgeTab, /runMergeJobs\(todo, \{[\s\S]*?via: 'judge_bulk',[\s\S]*?queue: mergeWriteQueue,/);
  assert.match(adminHtml, /\n {8}const mergeWriteQueue = createWriteQueue\(\);/, 'one queue for the page, not per mount');
});

test('every admin-judge-merge write goes through the one queue: Manual Merge card, unmerge, dismiss, Stories tab Combine', () => {
  const callJudgeMerge = judgeTab.match(/const callJudgeMerge = async[\s\S]*?\n {12}\};/)?.[0];
  assert.ok(callJudgeMerge, 'callJudgeMerge not found');
  assert.match(callJudgeMerge, /action === 'preview' \? call\(\) : mergeWriteQueue\.push\(\[survivorId, loserId\], call, refusedReply\)/);
  const combine = adminHtml.match(/function CombineStoriesModal[\s\S]*?\n {8}}\n/)[0];
  assert.match(combine, /via: 'stories_combine', queue: mergeWriteQueue/);
  assert.doesNotMatch(adminHtml, /createStoryLock|judgeStoryLock|runExclusive|batchDone/, 'no per-story lock or hold left');
  assert.doesNotMatch(adminHtml, /followMergedKeeper|mergeOneJob|so this went there/, 'no redirect code left: never write to a story the confirm did not show');
  const fetchVerdicts = judgeTab.match(/const fetchVerdicts = useCallback[\s\S]*?\n {12}\}, \[/)?.[0];
  assert.ok(fetchVerdicts, 'fetchVerdicts not found');
  assert.match(fetchVerdicts, /const startedAt = Date\.now\(\)[\s\S]*?mergeWriteQueue\.clearUnsureBefore\(startedAt\);\s*setData\(result\)/,
    'a Judge list load clears only the no-reply marks older than its start');
  assert.match(helperSrc[1], /send\(\{ action: 'refresh' \}\)\.catch/, 'the closing refresh is not waited for, so it never holds the queue');
  assert.match(adminHtml, /seconds = body\.action === 'preview' \? 15 : 90\)/, 'a read-only preview gives up sooner than a write');
});

test('row work is page-wide (survives leaving and reopening the Judge tab), and a stuck call times out', () => {
  assert.match(adminHtml, /\n {8}const judgeRowWork = \{/);
  assert.match(judgeTab, /useState\(\(\) => judgeRowWork\.status\)/);
  assert.match(judgeTab, /judgeRowWork\.listeners\.add\(setRowStatus\)/);
  assert.doesNotMatch(judgeTab, /inFlightRef/);
  // "Did the server answer?" is decided in exchangeAdminJudgeMerge only: no other code classifies errors or re-checks.
  assert.equal((adminHtml.match(/supabase\.functions\.invoke\('admin-judge-merge'/g) || []).length, 1, 'one call site for admin-judge-merge');
  assert.match(helperSrc[1], /async function exchangeAdminJudgeMerge[\s\S]*?Promise\.race\(\[exchange\(\), deadline\]\)/);
  assert.doesNotMatch(adminHtml, /noReply|reply was lost/, 'no second classifier or re-check path left');
  assert.match(judgeTab, /onClick=\{\(\) => setConfirmRows\(\[row\]\)\}/, "a row's merge… uses the same confirm");
});

test('Judge tab: only the running row is busy, and the list is not reloaded after a merge or dismiss', () => {
  // Row buttons are no longer disabled by the tab-wide busy flag.
  const rowsBlock = judgeTab.match(/data\.rows\.map\(row => \{[\s\S]*?\n {52}\}\)\}/)?.[0];
  assert.ok(rowsBlock, 'row rendering not found');
  assert.doesNotMatch(rowsBlock, /manualBusy/);
  assert.match(rowsBlock, /\{idle && \(/);
  const runPairs = judgeTab.match(/const runPairs = async[\s\S]*?\n {12}\};/)?.[0];
  const dismiss = judgeTab.match(/const handleDismiss = async[\s\S]*?\n {12}\};/)?.[0];
  assert.ok(runPairs && dismiss);
  for (const fn of [runPairs, dismiss]) {
    assert.doesNotMatch(fn, /fetchVerdicts|refreshAfterAction/);
    assert.match(fn, /onReviewChanged\?\.\(\)/);
  }
  assert.match(dismiss, /mergeWriteQueue\.push\(\[row\.story_id_a, row\.story_id_b\]/);
});

test('confirm modal: previews every pair, allows a swap per pair, and confirms all with one click', () => {
  assert.ok(confirmModal, 'JudgeMergeConfirmModal not found');
  assert.match(confirmModal, /loadMergePreviews\(supabase, password, rows\.map\(r => \[r\.story_id_a, r\.story_id_b\]\)\)/);
  assert.match(adminHtml, /async function loadMergePreviews[\s\S]*?action: 'preview'/);
  assert.match(confirmModal, /buildPairPlan\(pairs, storiesById\)/);
  assert.match(confirmModal, /toggleSwap\(p\.key\)/);
  assert.match(confirmModal, /onClick=\{\(\) => onConfirm\(pairs\)\}/);
  assert.doesNotMatch(confirmModal, /action: 'merge'/, 'the modal itself never merges');
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
