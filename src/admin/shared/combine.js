// bulkCombine:start
// ADO-60: pure helpers for the Stories tab "Combine" dialog (bulk merge of duplicate stories).
// Plain functions between these markers so scripts/tests/admin-bulk-combine.test.mjs can run them.
export const COMBINE_MAX_STORIES = 20;

// Why a merge/unmerge was refused, in plain words. Shared by the Judge tab and the Stories tab Combine.
// Keys are the reason codes merge_stories (migration 102), unmerge_story (105) and admin-judge-merge return.
const MERGE_REASON_TEXT = {
    invalid_ids: 'The story ids were not valid',
    missing_run_id: 'Internal error: no run id was sent',
    loser_not_found: 'That story no longer exists',
    survivor_not_found: 'The story to keep no longer exists',
    survivor_is_merged: 'The story to keep has itself been merged into another story',
    run_merge_cap_reached: 'Hit the safety cap on merges for one run; try again',
    loser_already_merged: 'Already merged',
    not_merged_pair: 'Neither story is currently merged into the other (maybe already unmerged?)',
    no_merge_snapshot: 'No reversible snapshot exists for this merge',
    not_merged: 'That story is not currently merged away',
    snapshot_mismatch: 'The merge snapshot does not match the current tombstone — needs a manual look',
    snapshot_changed: 'The merge record changed mid-request — refresh and try again',
    survivor_moved: 'The surviving story was later merged into another story — undo that newer merge first',
    earlier_no_reply: 'An earlier merge on one of these stories got no reply, so nothing was sent; reload the Judge list to check, then try again'
};
export const mergeReasonText = (reason) => MERGE_REASON_TEXT[reason] || reason || 'unknown reason';

export const isMergedAway = (s) => !!s && (s.status === 'merged_into' || s.merged_into_story_id != null);

// Default story to keep: most articles (article_story rows, not source_count), then the oldest
// (first seen), then the lowest id. Stories already merged away, or not found, never qualify.
export function pickDefaultKeeper(stories) {
    const live = stories.filter(s => s && !s.missing && !isMergedAway(s));
    if (live.length === 0) return null;
    const seen = (s) => { const t = Date.parse(s.first_seen_at || ''); return Number.isNaN(t) ? Infinity : t; };
    return [...live].sort((a, b) =>
        (b.article_count ?? 0) - (a.article_count ?? 0) || seen(a) - seen(b) || a.id - b.id
    )[0].id;
}

// What a merge does with the fronts (migration 149): a kept story without one takes over the merged story's,
// otherwise it keeps its own. Returns the kept story's front afterwards, and a note when there is something to say.
function mergeFronts(loserId, loserFront, keptId, keptFront) {
    if (!loserFront || keptFront?.event_id === loserFront.event_id) return { front: keptFront, note: null };
    if (!keptFront) return { front: loserFront, note: `#${keptId} takes over the front "${loserFront.name}" from #${loserId}.` };
    return { front: keptFront, note: `#${loserId} is on the front "${loserFront.name}"; #${keptId} stays on "${keptFront.name}".` };
}

// What Combine will do with the chosen keeper. blocker = why it can't run (null = ok to run).
export function buildCombinePlan(stories, keeperId) {
    const keeper = stories.find(s => s.id === keeperId) || null;
    const toMerge = [];
    const skipped = [];
    const warnings = [];
    const liveIds = new Set(stories.filter(s => !s.missing && !isMergedAway(s)).map(s => s.id));
    for (const s of stories) {
        if (s.id === keeperId) continue;
        if (s.missing) skipped.push({ id: s.id, text: 'Not found — skipped' });
        else if (isMergedAway(s)) {
            const target = s.merged_into_story_id;
            skipped.push({
                id: s.id,
                text: target === keeperId
                    ? `Already part of #${keeperId} — nothing to do`
                    : liveIds.has(target)
                        ? `Already merged into #${target}, which is being combined into #${keeperId} — it comes along`
                        : `Already merged into #${target} — left as is (combine #${target} instead to bring it in)`
            });
        } else toMerge.push(s);
    }
    let blocker = null;
    if (!keeper) blocker = 'Pick the story to keep.';
    else if (keeper.missing) blocker = `#${keeper.id} was not found — pick another story to keep.`;
    else if (isMergedAway(keeper)) blocker = `#${keeper.id} is already merged into #${keeper.merged_into_story_id}, so it can't be the one to keep. Pick a live story.`;
    else if (toMerge.length === 0) blocker = 'Need at least 2 live stories to combine.';
    const articles = toMerge.reduce((n, s) => n + (s.article_count ?? 0), 0);
    if (keeper && !blocker) {
        let keptFront = keeper.front;
        for (const s of toMerge) {
            const { front, note } = mergeFronts(s.id, s.front, keeper.id, keptFront);
            keptFront = front;
            if (note) warnings.push(note);
        }
    }
    return { keeper, toMerge, skipped, articles, warnings, blocker };
}

// One admin-judge-merge 'merge' reply (or a request error) -> a result row.
function classifyMergeResult(loserId, result, errorMessage) {
    if (errorMessage) return { id: loserId, kind: 'failed', text: `Failed: ${errorMessage}` };
    if (!result) return { id: loserId, kind: 'failed', text: 'Failed: no reply from the server' };
    if (result.ok && result.skipped) {
        return { id: loserId, kind: 'already', text: `Already merged${result.survivor_id ? ` into #${result.survivor_id}` : ''} — nothing to do` };
    }
    if (result.ok) {
        const n = result.articles_moved ?? 0;
        return {
            id: loserId,
            kind: 'merged',
            text: `Merged — ${n} article${n === 1 ? '' : 's'} moved${result.log_error ? ' (warning: the Judge log entry failed to save, so it can\'t be undone from the Judge tab)' : ''}`
        };
    }
    return {
        id: loserId,
        kind: 'failed',
        text: `Failed: ${mergeReasonText(result.reason)}${result.survivor_points_to ? ` (#${result.survivor_points_to})` : ''}`
    };
}
// Result kinds: merged | already (the pair is one story already) | failed | unknown (no reply) |
// not_run (nothing was written: the kept story was already merged away, or an earlier merge in the batch
// got no reply) | skipped (Combine's plan left the story out). failed, unknown and not_run can be retried.
export const MERGE_RESULT_COLOR = { merged: '#4ade80', already: '#94a3b8', skipped: '#94a3b8', not_run: '#fbbf24', failed: '#f87171', unknown: '#fbbf24' };
export const MERGE_RETRY_KINDS = ['failed', 'unknown', 'not_run'];

// ADO-656: every admin-judge-merge write on the page (Judge "Merge selected" and row merge/dismiss, the
// Manual Merge card, unmerge, the Stories tab Combine) goes through one queue: one write at a time, in click
// order. A write waits only for the write in front of it, so nothing can deadlock.
// A write with no definitive answer (see exchangeAdminJudgeMerge) leaves its two stories "unsure": a later
// write touching one of them is refused when it reaches the front (never waits) until a Judge list load
// that started after the mark.
// When the queue empties, one Tracker refresh is sent (not waited for) if a batch merge went out since the
// last one (via set: it skips its own).
function createWriteQueue() {
    const unsure = new Map(); // story id -> when its merge got no reply (ms)
    let tail = Promise.resolve();
    let pending = 0;          // writes queued or running
    let refreshWith = null;   // invokeMerge of a batch merge sent since the last refresh

    const finish = () => {
        if (--pending > 0 || !refreshWith) return;
        const send = refreshWith;
        refreshWith = null;
        send({ action: 'refresh' }).catch(() => { /* the next pipeline run refreshes anyway */ });
    };

    const queue = {
        isUnsure: (id) => unsure.has(id),
        markUnsure(ids) { ids.forEach(id => unsure.set(id, Date.now())); },
        // A Judge list load that started at startedAt shows those stories' state after the no-reply.
        clearUnsureBefore(startedAt) { for (const [id, at] of unsure) if (at < startedAt) unsure.delete(id); },
        needsRefresh(invokeMerge) { refreshWith = invokeMerge; },
        // task() runs after every write queued before it. If one of storyIds is unsure by then, it is not run
        // and refused(storyId) is the result instead. A task that throws an indeterminate error (no definitive
        // answer) marks its stories.
        push(storyIds, task, refused) {
            pending++;
            const run = tail.then(async () => {
                const blocked = storyIds.find(id => unsure.has(id));
                if (blocked != null) return refused(blocked);
                try {
                    return await task();
                } catch (err) {
                    if (err?.indeterminate) queue.markUnsure(storyIds);
                    throw err;
                }
            });
            tail = run.then(finish, finish);
            return run;
        }
    };
    return queue;
}

// ADO-656: the merge runner shared by the Stories tab Combine and the Judge tab "Merge selected".
// Queues one audited admin-judge-merge 'merge' call per job (all at once, so the batch stays together in
// click order) and reports each result as it lands. A failure never stops the rest.
// jobs: [{ key, survivorId, loserId }]. via ('stories_combine' | 'judge_bulk') tells admin-judge-merge which
// screen asked and makes it skip its per-merge Tracker refresh; the queue sends one when it empties.
export async function runMergeJobs(jobs, { invokeMerge, via, queue = createWriteQueue(), onStart, onResult }) {
    const runs = jobs.map(job => queue.push(
        [job.survivorId, job.loserId],
        async () => {
            onStart?.(job);
            if (via) queue.needsRefresh(invokeMerge);
            const row = await mergeOnce(job, invokeMerge, via);
            if (row.kind === 'unknown') queue.markUnsure([job.survivorId, job.loserId]);
            return row;
        },
        (blocked) => ({ id: job.loserId, kind: 'not_run', text: `Not run: an earlier merge on #${blocked} got no reply. Reload the Judge list to check, then try again.` })
    ));
    const results = [];
    for (let i = 0; i < jobs.length; i++) {
        const { key, survivorId, loserId } = jobs[i];
        const row = await runs[i].catch(err => ({ id: loserId, kind: 'failed', text: `Failed: ${err.message}` }));
        results.push({ ...row, key, survivorId, loserId });
        // A bug in one row's display must not stop the rest from being reported.
        try { onResult?.(results[i]); } catch (err) { console.error('Merge result display failed:', err); }
    }
    return results;
}

// One merge call -> a result row. Never writes to any story but the two in the pair: if the story to keep
// was already merged away (A+B, then B+C), the pair reports "already merged into #X", nothing is written,
// and the row stays retryable (not_run), since its absorbed story is still separate.
// Whether the server answered is decided only by exchangeAdminJudgeMerge: an error marked indeterminate
// (no definitive answer) is "unknown"; any other error is the server's own refusal, so "failed".
async function mergeOnce({ survivorId, loserId }, invokeMerge, via) {
    let reply;
    try {
        reply = await invokeMerge({ action: 'merge', survivor_id: survivorId, loser_id: loserId, ...(via ? { via } : {}) });
    } catch (err) {
        return err?.indeterminate
            ? { id: loserId, kind: 'unknown', text: `${err.message}, so the result is unknown (the merge may still finish). Reload the Judge list to check.` }
            : classifyMergeResult(loserId, null, err.message);
    }
    if (reply?.ok === false && reply.reason === 'survivor_is_merged' && reply.survivor_points_to) {
        const into = reply.survivor_points_to;
        return into === loserId
            ? { id: loserId, kind: 'already', text: `Already merged: #${survivorId} is part of #${loserId} — nothing to do` }
            : { id: loserId, kind: 'not_run', text: `#${survivorId} was already merged into #${into}, so nothing was written` };
    }
    return classifyMergeResult(loserId, reply);
}

// ADO-656: what the Judge tab's "Merge selected" confirm list shows, assuming each pair goes through.
// pairs: [{ key, survivorId, loserId }] in run order; storiesById: fresh preview data
// ({ id, primary_headline, article_count, merged_into_story_id, front }, missing ids absent).
// Each item: { ...pair, articles, kind: 'merge' | 'nothing' | 'missing', notes: [] }. A pair whose story is
// already merged away (now, or by a pair above it) writes nothing, the same as the runner does.
export function buildPairPlan(pairs, storiesById) {
    const into = new Map();   // story id -> story it is (or by then will be) merged into
    const counts = new Map(); // story id -> article count once the earlier pairs have run
    const fronts = new Map(); // story id -> front once the earlier pairs have run
    for (const s of Object.values(storiesById)) {
        if (s.merged_into_story_id != null) into.set(s.id, s.merged_into_story_id);
        counts.set(s.id, s.article_count ?? 0);
        fronts.set(s.id, s.front);
    }
    const followMerges = (id) => { // to the live story at the end of a chain (seen guards a corrupt loop)
        const seen = new Set();
        while (into.has(id) && !seen.has(id)) { seen.add(id); id = into.get(id); }
        return id;
    };
    return pairs.map(pair => {
        const { survivorId, loserId } = pair;
        const missing = [survivorId, loserId].filter(id => !storiesById[id]);
        if (missing.length) {
            return { ...pair, articles: 0, kind: 'missing', notes: [`#${missing.join(' and #')} not found, so this pair will fail`] };
        }
        const gone = [loserId, survivorId].find(id => into.has(id));
        if (gone != null) {
            // An earlier pair that fails leaves the story live, and this pair then runs: say "if".
            const live = followMerges(gone);
            const tip = gone === survivorId && live !== loserId ? ` Tick #${live} and #${loserId} together if they belong in one story.` : '';
            const why = storiesById[gone].merged_into_story_id != null
                ? `#${gone} is already part of #${live}, so nothing is written for this pair.`
                : `If the pairs above go through, #${gone} will be part of #${live} by then, so nothing is written for this pair.`;
            return { ...pair, articles: 0, kind: 'nothing', notes: [why + tip] };
        }
        const notes = [];
        const { front, note } = mergeFronts(loserId, fronts.get(loserId), survivorId, fronts.get(survivorId));
        fronts.set(survivorId, front);
        if (note) notes.push(note);
        const articles = counts.get(loserId) ?? 0;
        counts.set(survivorId, (counts.get(survivorId) ?? 0) + articles);
        counts.set(loserId, 0);
        into.set(loserId, survivorId);
        return { ...pair, articles, kind: 'merge', notes };
    });
}

// ADO-656: the ONE place that decides whether admin-judge-merge gave a definitive answer. The whole
// exchange (request + reading any error body) runs inside one deadline: 90 seconds for a write, 15 for a
// read-only preview. Returns exactly one of:
//   { definitive: true, data }   a decoded 2xx reply: the server says what happened
//   { definitive: true, error }  a decoded 4xx the server sent on purpose (bad input, wrong password)
//   { definitive: false, reason } timeout, network/fetch/relay error, 5xx, or a reply that can't be read:
//                                 the write may or may not have happened
async function exchangeAdminJudgeMerge(supabase, password, body, seconds = body.action === 'preview' ? 15 : 90) {
    const exchange = async () => {
        let res;
        try {
            res = await supabase.functions.invoke('admin-judge-merge', { headers: { 'x-admin-password': password }, body });
        } catch (err) {
            return { definitive: false, reason: `Connection problem (${err?.message || 'request failed'})` };
        }
        const { data, error: fnError } = res || {};
        if (!fnError) {
            return data && typeof data === 'object' ? { definitive: true, data } : { definitive: false, reason: 'The reply could not be read' };
        }
        // Only an HTTP error from the function itself carries a server decision; fetch and relay errors don't.
        const status = fnError.name === 'FunctionsHttpError' ? fnError.context?.status : undefined;
        if (!status) return { definitive: false, reason: `Connection problem (${fnError.message || 'no reply'})` };
        if (status >= 500) return { definitive: false, reason: `Server error ${status}` };
        try {
            const errBody = await fnError.context.json();
            return { definitive: true, error: errBody?.detail || errBody?.error || `HTTP ${status}` };
        } catch (_) {
            return { definitive: false, reason: `The reply could not be read (HTTP ${status})` };
        }
    };
    let timer;
    const deadline = new Promise(resolve => {
        timer = setTimeout(() => resolve({ definitive: false, reason: `No reply after ${seconds} seconds` }), seconds * 1000);
    });
    try {
        return await Promise.race([exchange(), deadline]);
    } finally {
        clearTimeout(timer);
    }
}

// The same call for code that wants the reply or an error. An error marked indeterminate means "no
// definitive answer": the page's write queue marks the stories unsure, and a merge row shows "unknown".
export async function invokeAdminJudgeMerge(supabase, password, body, seconds) {
    const out = await exchangeAdminJudgeMerge(supabase, password, body, seconds);
    if (!out.definitive) throw Object.assign(new Error(out.reason), { indeterminate: true });
    if (out.error) throw new Error(out.error);
    return out.data;
}
// bulkCombine:end

// Fresh status, article count and front for every story in pairs ([[keepId, absorbId], ...]): one
// admin-judge-merge 'preview' per pair, 5 at a time. Shared by the Combine dialog and the Judge confirm.
export async function loadMergePreviews(supabase, password, pairs) {
    const byId = {};
    let frontsChecked = true;
    for (let i = 0; i < pairs.length; i += 5) {
        const replies = await Promise.all(pairs.slice(i, i + 5).map(([survivorId, loserId]) =>
            invokeAdminJudgeMerge(supabase, password, { action: 'preview', survivor_id: survivorId, loser_id: loserId })
        ));
        for (const reply of replies) {
            if (reply?.survivor) byId[reply.survivor.id] = reply.survivor;
            if (reply?.loser) byId[reply.loser.id] = reply.loser;
            if (reply?.fronts_checked !== true) frontsChecked = false;
        }
    }
    return { byId, frontsChecked };
}

// ADO-656: the page's one write queue (see createWriteQueue). Module level, so leaving and reopening the
// Judge tab mid-batch keeps the order.
export const mergeWriteQueue = createWriteQueue();
// What a write refused by the queue (an earlier write on that story got no reply) returns to the popups.
export const refusedReply = (storyId) => ({ ok: false, reason: 'earlier_no_reply', story_id: storyId });

// ADO-656: the Judge rows' background work, page-wide like the queue, so a Judge tab reopened mid-batch
// still shows which rows are queued or merging. status: row id -> { kind, text }.
export const judgeRowWork = {
    inFlight: new Set(), // row ids queued or running (sync double-click guard)
    status: {},
    listeners: new Set(),
    update(change) {
        this.status = change(this.status);
        this.listeners.forEach(fn => fn(this.status));
    }
};
