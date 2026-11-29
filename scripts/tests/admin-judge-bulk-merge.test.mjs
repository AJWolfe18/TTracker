/**
 * ADO-656: the admin Judge tab "Merge selected" (tick several Judge pairs, one confirm, merges run in the
 * background while the rest of the list stays clickable).
 *
 * Runs the real helpers extracted from public/admin.html (text/babel script, between the
 * `bulkCombine:start` / `bulkCombine:end` markers, the same block the Stories tab Combine test uses):
 * the shared merge runner, the per-story lock and the confirm-list plan, against a fake admin-judge-merge
 * that behaves like merge_stories (migration 102). Also checks the Judge tab is wired to them.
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

const { runMergeJobs, createStoryLock, buildPairPlan } = new Function(
  `${helperSrc[1]}\nreturn { runMergeJobs, createStoryLock, buildPairPlan };`,
)();

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

// A fake admin-judge-merge: stories { id: { articles, mergedInto } }. Replies like merge_stories does.
// Records every call, and fails the test if two calls touching the same story are ever in flight together.
function fakeServer(stories, { delayMs = 5, failLoser = null, throwOnceForLoser = null, noReplyForLoser = null } = {}) {
  const calls = [];
  const busy = new Map(); // story id -> calls in flight touching it
  let overlap = null;
  const invokeMerge = async (body) => {
    calls.push(body);
    if (body.action === 'refresh') return { ok: true };
    const ids = [body.survivor_id, body.loser_id];
    for (const id of ids) {
      if (busy.get(id)) overlap = `story #${id} touched by two calls at once`;
      busy.set(id, (busy.get(id) || 0) + 1);
    }
    try {
      await tick(delayMs);
      const s = stories[body.survivor_id];
      const l = stories[body.loser_id];
      if (body.action === 'preview') {
        return { ok: !!(s && l), survivor: s && { id: body.survivor_id, merged_into_story_id: s.mergedInto }, loser: l && { id: body.loser_id, merged_into_story_id: l.mergedInto } };
      }
      if (throwOnceForLoser === body.loser_id) {
        throwOnceForLoser = null;
        l.mergedInto = body.survivor_id; // the merge commits, but the reply is lost
        s.articles += l.articles;
        l.articles = 0;
        throw new Error('Request timed out');
      }
      if (!s || !l) return { ok: false, reason: !s ? 'survivor_not_found' : 'loser_not_found' };
      if (noReplyForLoser === body.loser_id && body.action === 'merge') {
        noReplyForLoser = null;
        // The client gives up, but the server finishes the merge later (after the re-check).
        setTimeout(() => { l.mergedInto = body.survivor_id; s.articles += l.articles; l.articles = 0; }, delayMs * 3);
        throw Object.assign(new Error('No reply after 90 seconds'), { noReply: true });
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
      for (const id of ids) busy.set(id, busy.get(id) - 1);
    }
  };
  return { invokeMerge, calls, overlap: () => overlap };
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
  // One merge call per pair, no retry against another story.
  assert.deepEqual(server.calls.map((c) => [c.survivor_id, c.loser_id]), [[1, 2], [2, 3]]);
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

test('a lost reply is re-checked: a merge that committed is reported as merged', async () => {
  const db = stories({ 1: 1, 2: 1 });
  const server = fakeServer(db, { throwOnceForLoser: 2 });
  const [row] = await runMergeJobs([{ key: 'a', survivorId: 1, loserId: 2 }], { invokeMerge: server.invokeMerge });
  assert.equal(row.kind, 'merged');
  assert.match(row.text, /reply was lost/);
  assert.equal(server.calls.at(-1).action, 'preview');
});

test('no reply (timeout): result unknown, its stories are not touched again in the batch, and the refresh is still sent', async () => {
  // The merge of 2 into 1 times out and commits only after the re-check; the runner can't know it landed.
  const db = stories({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 });
  const server = fakeServer(db, { noReplyForLoser: 2 });
  const lock = createStoryLock();
  const results = await runMergeJobs(
    [{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'b', survivorId: 2, loserId: 3 }, { key: 'c', survivorId: 4, loserId: 5 }],
    { invokeMerge: server.invokeMerge, via: 'judge_bulk', runExclusive: lock },
  );
  assert.deepEqual(results.map((r) => r.kind), ['unknown', 'not_run', 'merged']);
  assert.match(results[0].text, /No reply after 90 seconds, so the result is unknown.*Reload to check/);
  assert.match(results[1].text, /Not run: an earlier merge of #2 in this batch got no reply/);
  assert.equal(server.calls.filter((c) => c.survivor_id === 2).length, 0, 'nothing sent for the blocked pair');
  assert.equal(server.calls.at(-1).action, 'refresh');

  // Only "unknown" results (no pair classified merged): the end-of-batch refresh is still sent.
  const db2 = stories({ 1: 1, 2: 1 });
  const lonely = fakeServer(db2, { noReplyForLoser: 2 });
  const [row] = await runMergeJobs([{ key: 'a', survivorId: 1, loserId: 2 }], { invokeMerge: lonely.invokeMerge, via: 'judge_bulk' });
  assert.equal(row.kind, 'unknown');
  assert.deepEqual(lonely.calls.map((c) => c.action), ['merge', 'preview', 'refresh']);
});

test('no reply: a row click on the same stories waits until the batch ends', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 4: 1 });
  const server = fakeServer(db, { noReplyForLoser: 2, delayMs: 50 });
  const lock = createStoryLock();
  let lastPairDone = false;
  const batch = runMergeJobs(
    [{ key: 'a', survivorId: 1, loserId: 2 }, { key: 'c', survivorId: 3, loserId: 4 }],
    { invokeMerge: server.invokeMerge, runExclusive: lock, onResult: (r) => { if (r.key === 'c') lastPairDone = true; } },
  );
  // One click queued while pair a's merge is still waiting for its reply, one after it timed out.
  await tick(20);
  const early = lock([1, 2], async () => lastPairDone);
  await tick(105); // pair a has timed out (~100 ms); pair c is running (~100-150 ms)
  const late = lock([1, 2], async () => lastPairDone);
  await batch;
  assert.equal(await early, true, 'a click queued during the wait does not slip in before the hold');
  assert.equal(await late, true, 'a click after the timeout waits for the batch');
});

test('Stories tab Combine: a keeper merged away mid-batch reports "already merged", nothing is written', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 9: 1 });
  db[1].mergedInto = 9;
  const server = fakeServer(db);
  const [row] = await runMergeJobs([{ key: 2, survivorId: 1, loserId: 2 }], { invokeMerge: server.invokeMerge, via: 'stories_combine' });
  assert.equal(row.kind, 'not_run');
  assert.match(row.text, /#1 was already merged into #9/);
  assert.equal(db[2].mergedInto, null);
  assert.deepEqual(server.calls.map((c) => c.action), ['merge', 'refresh']);
});

test('a batch (via set) sends one Tracker refresh at the end; a single merge (no via) leaves it to the server', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1 });
  const server = fakeServer(db);
  await runMergeJobs(
    [{ key: 2, survivorId: 1, loserId: 2 }, { key: 3, survivorId: 1, loserId: 3 }],
    { invokeMerge: server.invokeMerge, via: 'judge_bulk' },
  );
  assert.deepEqual(server.calls.map((c) => [c.action, c.via]), [['merge', 'judge_bulk'], ['merge', 'judge_bulk'], ['refresh', undefined]]);
  const single = fakeServer(stories({ 1: 1, 2: 1 }));
  await runMergeJobs([{ key: 2, survivorId: 1, loserId: 2 }], { invokeMerge: single.invokeMerge });
  assert.deepEqual(single.calls.map((c) => c.action), ['merge'], 'no via: the server refreshed after the merge itself');
  const none = fakeServer(stories({}));
  await runMergeJobs([], { invokeMerge: none.invokeMerge, via: 'judge_bulk' });
  assert.deepEqual(none.calls, [], 'no merge sent: no refresh');
});

// ---- the per-story lock (a row click while a batch runs) ----
test('lock: a row click on B+C while the batch runs A+B waits for it; unrelated pairs run side by side', async () => {
  const db = stories({ 1: 1, 2: 1, 3: 1, 7: 1, 8: 1 });
  const server = fakeServer(db, { delayMs: 15 });
  const lock = createStoryLock();
  const started = [];
  const opts = { invokeMerge: server.invokeMerge, runExclusive: lock, onStart: (job) => started.push(job.key) };
  const batch = runMergeJobs([{ key: 'ab', survivorId: 1, loserId: 2 }], opts);
  const click = runMergeJobs([{ key: 'bc', survivorId: 2, loserId: 3 }], opts);
  const other = runMergeJobs([{ key: 'xy', survivorId: 7, loserId: 8 }], opts);
  await tick(5);
  assert.deepEqual(started.sort(), ['ab', 'xy'], 'B+C waits; the unrelated pair does not');
  const [[ab], [bc], [xy]] = await Promise.all([batch, click, other]);
  assert.equal(server.overlap(), null);
  assert.deepEqual([ab.kind, bc.kind, xy.kind], ['merged', 'not_run', 'merged'], 'B+C ran after A+B, so B was already in A');
});

test('lock: a task that throws does not block the next one on the same story', async () => {
  const lock = createStoryLock();
  await assert.rejects(lock([1, 2], async () => { throw new Error('boom'); }));
  assert.equal(await lock([2, 3], async () => 'ran'), 'ran');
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

test('plan: a story on a front the kept story is not on gets a warning', () => {
  const front = { event_id: 4, name: 'The Epstein Files' };
  const plan = buildPairPlan([{ key: 'a', survivorId: 1, loserId: 2 }], { 1: preview(1), 2: preview(2, { front }) });
  assert.match(plan[0].notes[0], /front "The Epstein Files"; merging does not move front membership/);
  const same = buildPairPlan([{ key: 'a', survivorId: 1, loserId: 2 }], { 1: preview(1, { front }), 2: preview(2, { front }) });
  assert.deepEqual(same[0].notes, []);
});

// ---- wiring in the Judge tab ----
const judgeTab = adminHtml.match(/function JudgeTab\([\s\S]*?\n {8}}\n/)?.[0];
const confirmModal = adminHtml.match(/function JudgeMergeConfirmModal\([\s\S]*?\n {8}}\n/)?.[0];

test('Judge tab: rows have tick boxes and a "Merge selected" bar, merges go through the shared runner and lock', () => {
  assert.ok(judgeTab, 'JudgeTab not found');
  assert.match(judgeTab, /type="checkbox" checked=\{selected\.has\(row\.id\)\}/);
  assert.match(judgeTab, /Merge selected \(\{selected\.size\}\)/);
  assert.match(judgeTab, /className="combine-bar"/, 'sticky bar, reachable at phone width');
  assert.match(judgeTab, /runMergeJobs\(todo, \{[\s\S]*?via: 'judge_bulk',[\s\S]*?runExclusive: judgeStoryLock,/);
  assert.match(adminHtml, /\n {8}const judgeStoryLock = createStoryLock\(\);/, 'one lock for the page, not per mount');
});

test('every admin-judge-merge write takes the page-wide lock: Manual Merge card, unmerge, Stories tab Combine', () => {
  const callJudgeMerge = judgeTab.match(/const callJudgeMerge = async[\s\S]*?\n {12}\};/)?.[0];
  assert.ok(callJudgeMerge, 'callJudgeMerge not found');
  assert.match(callJudgeMerge, /action === 'preview' \? call\(\) : judgeStoryLock\(\[survivorId, loserId\], call\)/);
  const combine = adminHtml.match(/function CombineStoriesModal[\s\S]*?\n {8}}\n/)[0];
  assert.match(combine, /via: 'stories_combine', runExclusive: judgeStoryLock/);
  assert.doesNotMatch(adminHtml, /followMergedKeeper|mergeOneJob|so this went there/, 'no redirect code left: never write to a story the confirm did not show');
});

test('row work is page-wide (survives leaving and reopening the Judge tab), and a stuck call times out', () => {
  assert.match(adminHtml, /\n {8}const judgeRowWork = \{/);
  assert.match(judgeTab, /useState\(\(\) => judgeRowWork\.status\)/);
  assert.match(judgeTab, /judgeRowWork\.listeners\.add\(setRowStatus\)/);
  assert.doesNotMatch(judgeTab, /inFlightRef/);
  assert.match(adminHtml, /async function invokeAdminJudgeMerge[\s\S]*?new Error\('No reply after 90 seconds'\), \{ noReply: true \}[\s\S]*?Promise\.race\(\[/);
  assert.match(judgeTab, /onClick=\{\(\) => setConfirmRows\(\[row\]\)\}/, "a row's merge… uses the same confirm");
});

test('Judge tab: a running merge locks only its own row, and the list is not reloaded after a merge or dismiss', () => {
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
  assert.match(dismiss, /judgeStoryLock\(\[row\.story_id_a, row\.story_id_b\]/);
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
if (failed) process.exit(1);
