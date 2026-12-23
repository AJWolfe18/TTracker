import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
    isMergedAway, pickDefaultKeeper, buildCombinePlan, MERGE_RESULT_COLOR, MERGE_RETRY_KINDS, runMergeJobs,
    invokeAdminJudgeMerge, loadMergePreviews, mergeWriteQueue,
} from './combine.js';

// ADO-60: "Combine" dialog — merge several duplicate stories into one, through the same audited
// admin-judge-merge 'merge' action the Judge tab uses (one call per story, so each merge is logged
// and individually undoable from the Judge tab).
export function CombineStoriesModal({ stories, password, supabase, onClose, onFinished }) {
    const [info, setInfo] = useState(null);         // [{...story, article_count, front, missing}]
    const [frontsChecked, setFrontsChecked] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [keeperId, setKeeperId] = useState(null);
    const [running, setRunning] = useState(false);
    const [queued, setQueued] = useState(false);    // waiting behind other merges on the page (ADO-656)
    const [results, setResults] = useState(null);   // null until Combine starts
    const busyRef = useRef(false);                  // sync double-click guard (state updates are async)

    const invokeMerge = (body) => invokeAdminJudgeMerge(supabase, password, body);

    // One preview per extra story, anchored on the first: each reply carries both stories,
    // so N-1 calls give fresh status, article count and front for all N.
    const loadInfo = useCallback(async () => {
        setLoadError(null);
        setInfo(null);
        const anchor = stories[0].id;
        let byId;
        let checked;
        try {
            ({ byId, frontsChecked: checked } = await loadMergePreviews(supabase, password, stories.slice(1).map(s => [anchor, s.id])));
        } catch (err) {
            setLoadError(err.message);
            return;
        }
        const merged = stories.map(row => {
            const fresh = byId[row.id];
            if (!fresh) return { ...row, missing: true };
            // Older admin-judge-merge has no article_count: fall back to the list's count (also article_story rows).
            return { ...row, ...fresh, article_count: fresh.article_count ?? row.article_count ?? 0, front: fresh.front ?? null };
        });
        setFrontsChecked(checked);
        setInfo(merged);
        setKeeperId(pickDefaultKeeper(merged));
    }, [stories, password, supabase]);

    useEffect(() => { loadInfo(); }, [loadInfo]);

    const plan = useMemo(() => (info ? buildCombinePlan(info, keeperId) : null), [info, keeperId]);
    const done = results !== null && !running;

    const handleClose = () => { if (!busyRef.current) onClose(); };
    const closeRef = useRef(handleClose);
    closeRef.current = handleClose;

    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') closeRef.current(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const runCombine = async () => {
        if (busyRef.current || !plan || plan.blocker || results) return;
        busyRef.current = true;
        setRunning(true);
        setQueued(true);
        const out = [];
        setResults([]);
        // The shared runner (also the Judge tab's "Merge selected"): one merge at a time, a failure
        // on one story does not stop the rest, every reply is shown as it lands, and one Tracker refresh follows the batch.
        await runMergeJobs(
            plan.toMerge.map(s => ({ key: s.id, survivorId: plan.keeper.id, loserId: s.id })),
            { invokeMerge, via: 'stories_combine', queue: mergeWriteQueue, onStart: () => setQueued(false), onResult: (row) => { out.push(row); setResults([...out]); } }
        );
        for (const sk of plan.skipped) out.push({ id: sk.id, kind: 'skipped', text: sk.text });
        setResults([...out]);
        busyRef.current = false;
        setRunning(false);
        onFinished(plan.keeper.id, out);
    };

    const headlineOf = (id) => (info || stories).find(s => s.id === id)?.primary_headline || '(No headline)';
    const fmtWhen = (iso) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-';
    const counts = (results || []).reduce((c, r) => { c[r.kind] = (c[r.kind] || 0) + 1; return c; }, {});
    const doneCount = (results || []).filter(r => r.kind !== 'skipped').length;
    const notDone = MERGE_RETRY_KINDS.reduce((n, k) => n + (counts[k] || 0), 0); // failed, no reply or not run

    return (
        <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) handleClose(); }}>
            <div className="modal-content">
                <div className="modal-header">
                    <h3 className="modal-title">Combine {stories.length} stories</h3>
                    <button className="modal-close" onClick={handleClose} disabled={running} aria-label="Close">×</button>
                </div>
                <div className="modal-body">
                    {loadError && (
                        <div className="error-banner">
                            <strong>Couldn't load the selected stories:</strong> {loadError}{' '}
                            <button className="btn-icon" onClick={loadInfo}>Try again</button>
                        </div>
                    )}
                    {!info && !loadError && (
                        <div className="loading"><div className="spinner"></div>Checking the selected stories...</div>
                    )}

                    {info && results === null && (
                        <>
                            <div className="combine-hint">Pick the story to keep. The others are merged into it: their articles move over and each becomes a redirect to it.</div>
                            <div className="combine-list">
                                {info.map(s => {
                                    const gone = s.missing || isMergedAway(s);
                                    const isKeeper = keeperId === s.id;
                                    return (
                                        <label key={s.id} className={`combine-row${isKeeper ? ' is-keeper' : ''}${gone ? ' is-gone' : ''}`}>
                                            <input type="radio" name="combine-keeper" checked={isKeeper} disabled={gone}
                                                onChange={() => setKeeperId(s.id)} aria-label={`Keep story ${s.id}`} />
                                            <div className="combine-row-text">
                                                <div className="combine-row-headline">
                                                    <span className="combine-id">#{s.id}</span> {s.primary_headline || '(No headline)'}
                                                    {isKeeper && <span className="badge badge-enriched" style={{ marginLeft: '6px' }}>Keep</span>}
                                                </div>
                                                <div className="combine-row-meta">
                                                    {s.missing ? <span style={{ color: '#f87171' }}>Not found</span> : (
                                                        <>
                                                            {s.article_count} article{s.article_count === 1 ? '' : 's'}
                                                            {' · updated '}{fmtWhen(s.last_updated_at)}
                                                            {s.front ? <> · front: {s.front.name}</> : null}
                                                            {isMergedAway(s) ? <span style={{ color: '#fbbf24' }}> · already merged into #{s.merged_into_story_id}</span> : null}
                                                        </>
                                                    )}
                                                </div>
                                            </div>
                                        </label>
                                    );
                                })}
                            </div>

                            {plan?.blocker ? (
                                <div className="combine-box combine-box-block">{plan.blocker}</div>
                            ) : plan && (
                                <div className="combine-box">
                                    <strong>{plan.toMerge.length} {plan.toMerge.length === 1 ? 'story' : 'stories'} merged into #{plan.keeper.id}, {plan.articles} article{plan.articles === 1 ? '' : 's'} moved.</strong>
                                    {' '}#{plan.keeper.id} will have {(plan.keeper.article_count ?? 0) + plan.articles} articles.
                                </div>
                            )}
                            {plan && plan.skipped.length > 0 && (
                                <div className="combine-box combine-box-note">
                                    {plan.skipped.map(sk => <div key={sk.id}>#{sk.id}: {sk.text}</div>)}
                                </div>
                            )}
                            {plan && plan.warnings.length > 0 && (
                                <div className="combine-box combine-box-warn">
                                    {plan.warnings.map((w, i) => <div key={i}>{w}</div>)}
                                </div>
                            )}
                            {!frontsChecked && (
                                <div className="combine-box combine-box-warn">Couldn't check the article counts and fronts (the admin-judge-merge function may need redeploying), so the counts above are from the list. The kept story takes over a front if it has none.</div>
                            )}
                            <div className="combine-hint">Each merge is logged on the Judge tab (All verdicts) and can be undone there one story at a time with <strong>unmerge</strong>.</div>
                        </>
                    )}

                    {results !== null && (
                        <>
                            <div className="combine-hint">
                                {running
                                    ? (queued && doneCount === 0
                                        ? 'Waiting for other merges on this page (for example a Judge tab batch) to finish first...'
                                        : `Combining into #${plan.keeper.id}... ${doneCount} of ${plan.toMerge.length} done.`)
                                    : `Finished: ${counts.merged || 0} merged, ${(counts.already || 0) + (counts.skipped || 0)} already merged or skipped, ${notDone} not done${counts.unknown ? ` (${counts.unknown} with no reply: reload the Judge list to check)` : ''}.`}
                            </div>
                            <div className="combine-list">
                                {results.map(r => (
                                    <div key={r.id} className="combine-row" style={{ cursor: 'default' }}>
                                        <div className="combine-row-text">
                                            <div className="combine-row-headline"><span className="combine-id">#{r.id}</span> {headlineOf(r.id)}</div>
                                            <div className="combine-row-meta" style={{ color: MERGE_RESULT_COLOR[r.kind] }}>{r.text}</div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {done && notDone > 0 && (
                                <div className="combine-hint">The stories not done and #{plan.keeper.id} stay ticked, so you can try again.</div>
                            )}
                        </>
                    )}
                </div>
                <div className="modal-footer">
                    {results === null ? (
                        <>
                            <button className="btn-secondary" onClick={handleClose}>Cancel</button>
                            <button className="btn-danger" onClick={runCombine} disabled={!plan || !!plan.blocker}>
                                {plan && !plan.blocker ? `Combine ${plan.toMerge.length} into #${plan.keeper.id}` : 'Combine'}
                            </button>
                        </>
                    ) : (
                        <button className="btn-primary" onClick={handleClose} disabled={running}>{running ? 'Combining...' : 'Close'}</button>
                    )}
                </div>
            </div>
        </div>
    );
}
