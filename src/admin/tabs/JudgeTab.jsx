import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
    mergeReasonText, MERGE_RESULT_COLOR, runMergeJobs, buildPairPlan, invokeAdminJudgeMerge, loadMergePreviews,
    mergeWriteQueue, refusedReply, judgeRowWork,
} from '../shared/combine.js';

// ADO-656: the one confirm step for the Judge tab's ticked pairs (and a single row's merge…). Lists every
// pair (kept story, absorbed story, articles moving), each swappable. Confirm closes it straight away: the
// merges run in the background and each row in the list shows its own result.
function JudgeMergeConfirmModal({ rows, password, supabase, onClose, onConfirm }) {
    const [storiesById, setStoriesById] = useState(null); // fresh preview data, by story id
    const [frontsChecked, setFrontsChecked] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [swapped, setSwapped] = useState(() => new Set()); // row ids whose keep/absorb is flipped

    const loadInfo = useCallback(async () => {
        setLoadError(null);
        setStoriesById(null);
        try {
            const { byId, frontsChecked: checked } = await loadMergePreviews(supabase, password, rows.map(r => [r.story_id_a, r.story_id_b]));
            // Older admin-judge-merge has no article_count: source_count is the closest stand-in.
            for (const s of Object.values(byId)) s.article_count = s.article_count ?? s.source_count ?? 0;
            setFrontsChecked(checked);
            setStoriesById(byId);
        } catch (err) {
            setLoadError(err.message);
        }
    }, [rows, password, supabase]);

    useEffect(() => { loadInfo(); }, [loadInfo]);

    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') closeRef.current(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const pairs = useMemo(() => rows.map(r => (swapped.has(r.id)
        ? { key: r.id, survivorId: r.story_id_b, loserId: r.story_id_a }
        : { key: r.id, survivorId: r.story_id_a, loserId: r.story_id_b })), [rows, swapped]);
    const plan = useMemo(() => (storiesById ? buildPairPlan(pairs, storiesById) : null), [pairs, storiesById]);

    const toggleSwap = (id) => setSwapped(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const listHeadlines = useMemo(() => {
        const out = {};
        for (const r of rows) { out[r.story_id_a] = r.headline_a; out[r.story_id_b] = r.headline_b; }
        return out;
    }, [rows]);
    const headlineOf = (id) => storiesById?.[id]?.primary_headline || listHeadlines[id] || '';
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    return (
        <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div className="modal-content">
                <div className="modal-header">
                    <h3 className="modal-title">Merge {plural(rows.length, 'pair')}</h3>
                    <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
                </div>
                <div className="modal-body">
                    {loadError && (
                        <div className="error-banner">
                            <strong>Couldn't load these stories:</strong> {loadError}{' '}
                            <button className="btn-icon" onClick={loadInfo}>Try again</button>
                        </div>
                    )}
                    {!plan && !loadError && (
                        <div className="loading"><div className="spinner"></div>Checking the stories...</div>
                    )}
                    {plan && (
                        <>
                            <div className="combine-hint">
                                Each <span style={{ color: '#f87171' }}>absorbed</span> story's articles move into the <span style={{ color: '#4ade80' }}>kept</span> one, and it becomes a redirect. The pairs run top to bottom in the background; each row in the list shows its result. Every merge is logged and can be undone with <strong>unmerge</strong> (All verdicts).
                            </div>
                            <div className="combine-list">
                                {plan.map(p => (
                                    <div key={p.key} className={`combine-row${p.kind === 'merge' ? '' : ' is-gone'}`} style={{ cursor: 'default' }}>
                                        <div className="combine-row-text">
                                            <div className="combine-row-headline">
                                                <strong style={{ color: '#4ade80' }}>Keep</strong> <span className="combine-id">#{p.survivorId}</span> {headlineOf(p.survivorId)}
                                            </div>
                                            <div className="combine-row-headline" style={{ marginTop: '4px' }}>
                                                <strong style={{ color: '#f87171' }}>Absorb</strong> <span className="combine-id">#{p.loserId}</span> {headlineOf(p.loserId)}
                                            </div>
                                            <div className="combine-row-meta">
                                                {p.kind === 'merge' && <div>{plural(p.articles, 'article')} move</div>}
                                                {p.notes.map(n => <div key={n} style={{ color: '#fbbf24' }}>{n}</div>)}
                                            </div>
                                        </div>
                                        <button className="judge-row-btn" onClick={() => toggleSwap(p.key)} title="Swap which story is kept"
                                            style={{ background: '#374151', color: '#e5e7eb', flexShrink: 0 }}>
                                            ⇄ Swap
                                        </button>
                                    </div>
                                ))}
                            </div>
                            {!frontsChecked && (
                                <div className="combine-box combine-box-warn">Couldn't check the article counts and fronts (the admin-judge-merge function may need redeploying), so the counts above are approximate. The kept story takes over a front if it has none.</div>
                            )}
                        </>
                    )}
                </div>
                <div className="modal-footer">
                    <button className="btn-secondary" onClick={onClose}>Cancel</button>
                    <button className="btn-danger" onClick={() => onConfirm(pairs)} disabled={!plan}>
                        Merge {plural(rows.length, 'pair')}
                    </button>
                </div>
            </div>
        </div>
    );
}

// JudgeTab Component — Clustering Judge verdict observability (ADO-533)
// Mirrors SkipsTab: password-gated edge function (admin-judge-log, service_role), no anon exposure.
export function JudgeTab({ password, supabase, onReviewChanged }) {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [hours, setHours] = useState(168);
    const [verdictFilter, setVerdictFilter] = useState('');
    const [sourceFilter, setSourceFilter] = useState('');
    const [storyInput, setStoryInput] = useState('');   // what's typed in the box
    const [storyFilter, setStoryFilter] = useState('');  // applied on Enter — drives the fetch
    // 'needs_review' = uncertain pairs nobody has decided on yet (the to-do list); 'all' = full log
    const [view, setView] = useState('needs_review');
    const fetchTokenRef = useRef(0);

    // Manual merge state (ADO-537) — human override for uncertain/missed Judge verdicts
    const [manualSurvivor, setManualSurvivor] = useState('');
    const [manualLoser, setManualLoser] = useState('');
    const [manualPreview, setManualPreview] = useState(null);
    const [manualBusy, setManualBusy] = useState(false);
    const [manualError, setManualError] = useState(null);
    const [manualResult, setManualResult] = useState(null);
    const [showMergeModal, setShowMergeModal] = useState(false);
    const [unmergeRow, setUnmergeRow] = useState(null);
    const manualBusyRef = useRef(false);

    // ADO-656: tick boxes + background merges/dismisses on the list rows. A click queues its write on
    // mergeWriteQueue (one write at a time, in click order) and only that row shows Queued…/Merging…; the
    // rest stay clickable, and the list is not reloaded under the cursor (↻ does). Row statuses live in
    // judgeRowWork (page-wide) and this tab mirrors them.
    const [selected, setSelected] = useState(() => new Set()); // ticked row ids
    const [rowStatus, setRowStatus] = useState(() => judgeRowWork.status);
    const [confirmRows, setConfirmRows] = useState(null);      // rows in the open merge confirm
    useEffect(() => {
        judgeRowWork.listeners.add(setRowStatus);
        return () => { judgeRowWork.listeners.delete(setRowStatus); };
    }, []);

    const TIME_RANGES = [
        { label: '24h', value: 24 },
        { label: '7d', value: 168 },
        { label: '30d', value: 720 }
    ];
    const VERDICTS = ['merge', 'keep', 'uncertain', 'unmerge'];
    const SOURCES = ['judge-agent', 'inline', 'manual'];

    const VERDICT_COLOR = {
        merge: '#f87171',      // red — a merge changes the record, worth the eye
        keep: '#4ade80',       // green — left as-is
        uncertain: '#fbbf24',  // amber — flagged
        unmerge: '#60a5fa'     // blue — a merge was reversed
    };

    const fetchVerdicts = useCallback(async () => {
        const token = ++fetchTokenRef.current;
        const startedAt = Date.now(); // ADO-656: no-reply marks older than this load are cleared by it
        setLoading(true);
        setError(null);
        try {
            // A story search always uses the full log (it's for finding an old merge).
            const reviewView = view === 'needs_review' && !storyFilter;
            const reqBody = reviewView ? { view: 'needs_review', limit: 100 } : { hours, limit: 100 };
            if (!reviewView && verdictFilter) reqBody.verdict = verdictFilter;
            if (sourceFilter) reqBody.source = sourceFilter;
            if (storyFilter) reqBody.story_id = Number(storyFilter); // server ignores the time window for story searches

            const { data: result, error: fnError } = await supabase.functions.invoke(
                'admin-judge-log',
                {
                    headers: { 'x-admin-password': password },
                    body: reqBody
                }
            );
            if (fnError) throw new Error(fnError.message || 'Failed to load judge verdicts');
            if (token !== fetchTokenRef.current) return;
            // An older admin-judge-log ignores view and returns the plain log; don't show that as the review list.
            if (reviewView && result?.view !== 'needs_review') {
                setData(null);
                throw new Error('The Needs review list needs the latest admin-judge-log edge function. Deploy it, then refresh.');
            }
            mergeWriteQueue.clearUnsureBefore(startedAt);
            setData(result);
        } catch (err) {
            if (token === fetchTokenRef.current) setError(err.message);
        } finally {
            if (token === fetchTokenRef.current) setLoading(false);
        }
    }, [view, hours, verdictFilter, sourceFilter, storyFilter, password, supabase]);

    useEffect(() => {
        fetchVerdicts();
    }, [fetchVerdicts]);

    const clearFilters = () => {
        setVerdictFilter('');
        setSourceFilter('');
        setStoryInput('');
        setStoryFilter('');
    };

    const validateManualIds = (survivorVal, loserVal) => {
        const survivor = Number(survivorVal);
        const loser = Number(loserVal);
        if (!Number.isSafeInteger(survivor) || survivor <= 0 || !Number.isSafeInteger(loser) || loser <= 0) {
            return { error: 'Both story ids must be positive integers.' };
        }
        if (survivor === loser) {
            return { error: 'Survivor and loser must be different stories.' };
        }
        return { survivor, loser };
    };

    // After a successful dismiss/merge/unmerge: reload this list AND Home's global count
    // (Home's count is always the unfiltered total, whatever filter this list has on).
    const refreshAfterAction = () => {
        fetchVerdicts();
        onReviewChanged?.();
    };

    const callJudgeMerge = async (action, survivorId, loserId) => {
        manualBusyRef.current = true;
        setManualBusy(true);
        setManualError(null);
        try {
            const call = () => invokeAdminJudgeMerge(supabase, password, { action, survivor_id: survivorId, loser_id: loserId });
            // Writes wait their turn in the page's write queue (ADO-656); a preview does not.
            return await (action === 'preview' ? call() : mergeWriteQueue.push([survivorId, loserId], call, refusedReply));
        } catch (err) {
            setManualError(err.message);
            return null;
        } finally {
            manualBusyRef.current = false;
            setManualBusy(false);
        }
    };

    // Fetches the two stories and opens the confirm popup. survivorVal/loserVal are passed
    // explicitly (not read from state) so swapManualIds can re-open it in the same tick.
    const openMergeModal = async (survivorVal, loserVal) => {
        const ids = validateManualIds(survivorVal, loserVal);
        if (ids.error) {
            setManualError(ids.error);
            return;
        }
        setManualResult(null);
        const result = await callJudgeMerge('preview', ids.survivor, ids.loser);
        if (result) {
            setManualPreview(result);
            setShowMergeModal(true);
        }
    };

    const closeMergeModal = () => {
        setShowMergeModal(false);
        setManualPreview(null);
    };

    const handleManualMerge = async () => {
        if (manualBusyRef.current) return; // sync double-click guard (state update is async)
        const ids = validateManualIds(manualSurvivor, manualLoser);
        if (ids.error) {
            setManualError(ids.error);
            return;
        }
        const result = await callJudgeMerge('merge', ids.survivor, ids.loser);
        if (!result) return; // error already shown; keep the popup open for retry/cancel
        closeMergeModal();
        if (result.ok && result.skipped) {
            // Double-submit or already-merged loser: the merge already happened — report as done, not as an error.
            setManualResult(`Story was already merged${result.survivor_id ? ` into #${result.survivor_id}` : ''} — nothing to do.`);
            refreshAfterAction();
            return;
        }
        if (result.ok && !result.skipped) {
            setManualResult(`Merged #${result.loser_id} into #${result.survivor_id} — ${result.articles_moved} article${result.articles_moved === 1 ? '' : 's'} moved, survivor now has ${result.survivor_source_count} source${result.survivor_source_count === 1 ? '' : 's'}.${result.log_error ? ' (Warning: Judge log write failed — merge itself succeeded.)' : ''}`);
            setManualSurvivor('');
            setManualLoser('');
            refreshAfterAction();
        } else {
            setManualError(`Merge not executed: ${mergeReasonText(result.reason)}${result.survivor_points_to ? ` (that story is merged into #${result.survivor_points_to})` : ''}`);
        }
    };

    // Swap keep/absorb roles; if the popup is open, re-preview with the swapped roles.
    const swapManualIds = () => {
        const s = manualSurvivor;
        const l = manualLoser;
        setManualSurvivor(l);
        setManualLoser(s);
        setManualError(null);
        if (showMergeModal) {
            openMergeModal(l, s);
        } else {
            setManualPreview(null);
        }
    };

    const handleUnmerge = async () => {
        if (manualBusyRef.current || !unmergeRow) return;
        const row = unmergeRow;
        const result = await callJudgeMerge('unmerge', row.story_id_a, row.story_id_b);
        if (!result) return; // error shown; popup stays open for cancel
        setUnmergeRow(null);
        if (result.ok) {
            setManualResult(`Unmerged #${result.loser_id} from #${result.survivor_id} — ${result.articles_restored} article${result.articles_restored === 1 ? '' : 's'} restored, story is live again.`);
            refreshAfterAction();
        } else {
            setManualError(`Unmerge not executed: ${mergeReasonText(result.reason)}`);
        }
    };

    // Dismiss = "keep these separate": logs a manual 'keep' verdict (no story changes).
    // The Judge treats it as settled, so the pair only comes back if a new article joins either story.
    // Runs in the background like a merge: only this row is locked, and it reports inline.
    const handleDismiss = async (row) => {
        if (judgeRowWork.inFlight.has(row.id)) return;
        startRows([row.id], 'queued', 'Queued…');
        let status;
        try {
            const result = await mergeWriteQueue.push([row.story_id_a, row.story_id_b], () => {
                setStatus(row.id, { kind: 'running', text: 'Dismissing…' });
                return invokeAdminJudgeMerge(supabase, password, { action: 'dismiss', survivor_id: row.story_id_a, loser_id: row.story_id_b });
            }, refusedReply);
            status = result?.ok
                ? { kind: 'dismissed', text: 'Dismissed: they stay separate. The Judge won\'t raise this pair again unless a new article joins either story.' }
                : result?.reason === 'earlier_no_reply'
                    ? { kind: 'not_run', text: `Dismiss not sent: ${mergeReasonText(result.reason)}` }
                    : { kind: 'failed', text: `Dismiss failed: ${mergeReasonText(result?.reason)}` };
        } catch (err) {
            status = err?.indeterminate
                ? { kind: 'unknown', text: `${err.message}, so the result is unknown. Reload to check.` }
                : { kind: 'failed', text: `Dismiss failed: ${err.message}` };
        }
        finishRow(row.id, status);
        if (status.kind === 'dismissed') onReviewChanged?.();
    };

    // ADO-656: rows ticked (or one row's merge…) -> one confirm -> merges in the background through the
    // runner the Stories tab Combine uses. Each row shows queued / merging… / its result.
    const ROW_STATUS_COLOR = { ...MERGE_RESULT_COLOR, queued: '#94a3b8', running: '#fbbf24', dismissed: '#4ade80' };
    const isLockedStatus = (st) => st?.kind === 'queued' || st?.kind === 'running';
    const isSettledStatus = (st) => st?.kind === 'merged' || st?.kind === 'already' || st?.kind === 'dismissed';
    const isIdleStatus = (st) => !isLockedStatus(st) && !isSettledStatus(st); // no status yet, or failed
    const isHeartbeat = (row) => row.story_id_a == null && row.story_id_b == null;
    const canMergeRow = (row) => !isHeartbeat(row) && !row.merged && row.verdict !== 'unmerge';
    const canSelectRow = (row) => canMergeRow(row) && isIdleStatus(rowStatus[row.id]);

    const setStatus = (id, status) => judgeRowWork.update(prev => ({ ...prev, [id]: status }));
    const startRows = (ids, kind, text) => {
        ids.forEach(id => judgeRowWork.inFlight.add(id));
        setSelected(prev => {
            if (!ids.some(id => prev.has(id))) return prev;
            const next = new Set(prev);
            ids.forEach(id => next.delete(id));
            return next;
        });
        judgeRowWork.update(prev => {
            const next = { ...prev };
            ids.forEach(id => { next[id] = { kind, text }; });
            return next;
        });
    };
    const finishRow = (id, status) => {
        judgeRowWork.inFlight.delete(id);
        setStatus(id, status);
    };

    const toggleSelect = (row) => setSelected(prev => {
        const next = new Set(prev);
        if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
        return next;
    });
    const selectableRows = (data?.rows || []).filter(canSelectRow);
    const selectAll = () => setSelected(new Set(selectableRows.map(r => r.id)));
    // In list order, so chained pairs run in the order they are shown.
    const openConfirmSelected = () => setConfirmRows((data?.rows || []).filter(r => selected.has(r.id)));

    // A reload (↻, a filter, an unmerge) brings fresh rows: drop ticks on rows that are gone, so "Merge
    // selected" never includes a row you can't see, and drop finished results (the server's data is newer).
    // Rows still queued or merging keep their status, and so do failed / not-run ones, until read and retried.
    // A no-reply "unknown" is dropped once its stories are no longer unsure (fetchVerdicts clears the marks
    // older than the load: that load is the check the row asks for).
    useEffect(() => {
        if (!data) return;
        const rowById = new Map((data.rows || []).map(r => [String(r.id), r]));
        setSelected(prev => ([...prev].every(id => rowById.has(String(id))) ? prev : new Set([...prev].filter(id => rowById.has(String(id))))));
        const stillUnsure = (row) => !!row && [row.story_id_a, row.story_id_b].some(id => id != null && mergeWriteQueue.isUnsure(id));
        const keep = (id, st) => isLockedStatus(st) || st.kind === 'failed' || st.kind === 'not_run'
            || (st.kind === 'unknown' && stillUnsure(rowById.get(id)));
        judgeRowWork.update(prev => Object.fromEntries(Object.entries(prev).filter(([id, st]) => keep(id, st))));
    }, [data]);

    const runPairs = async (pairs) => {
        setConfirmRows(null);
        const todo = pairs.filter(p => !judgeRowWork.inFlight.has(p.key)); // a double-clicked confirm runs once
        if (todo.length === 0) return;
        startRows(todo.map(p => p.key), 'queued', 'Queued…');
        await runMergeJobs(todo, {
            invokeMerge: (body) => invokeAdminJudgeMerge(supabase, password, body),
            via: 'judge_bulk',
            queue: mergeWriteQueue,
            onStart: (job) => setStatus(job.key, { kind: 'running', text: 'Merging…' }),
            onResult: (r) => finishRow(r.key, { kind: r.kind, text: `#${r.loserId} into #${r.survivorId}: ${r.text}` })
        });
        onReviewChanged?.(); // Home's count only; this list stays as it is
    };

    // Escape closes whichever confirm popup is open (matches the Edit modals)
    useEffect(() => {
        if (!showMergeModal && !unmergeRow) return;
        const onKey = (e) => { if (e.key === 'Escape') { closeMergeModal(); setUnmergeRow(null); } };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [showMergeModal, unmergeRow]);

    const formatTimestamp = (iso) => {
        if (!iso) return '—';
        const d = new Date(iso);
        const now = new Date();
        const mins = Math.floor((now.getTime() - d.getTime()) / 60000);
        if (mins < 1) return 'just now';
        if (mins < 60) return `${mins}m ago`;
        const hrs = Math.floor(mins / 60);
        if (hrs < 24) return `${hrs}h ago`;
        return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    };

    const manualInputStyle = { background: '#111827', border: '1px solid #374151', borderRadius: '6px', color: '#e5e7eb', padding: '0.4rem 0.6rem', width: '130px', fontSize: '0.9rem' };

    const renderPreviewStory = (story, role, missingId) => (
        <div style={{ flex: '1 1 260px', background: '#111827', border: `1px solid ${role === 'survivor' ? '#4ade80' : '#f87171'}`, borderRadius: '6px', padding: '0.75rem' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: 700, color: role === 'survivor' ? '#4ade80' : '#f87171', textTransform: 'uppercase', marginBottom: '0.35rem' }}>
                {role === 'survivor' ? 'Survivor (keeps articles)' : 'Loser (tombstoned)'}
            </div>
            {story ? (
                <>
                    <div style={{ color: '#e5e7eb', marginBottom: '0.35rem' }}>
                        <span style={{ color: '#6b7280', fontSize: '0.8rem' }}>#{story.id}</span> {story.primary_headline || '—'}
                    </div>
                    <div style={{ color: '#9ca3af', fontSize: '0.8rem' }}>
                        status: <strong style={{ color: story.status === 'active' ? '#4ade80' : '#fbbf24' }}>{story.status}</strong>
                        {story.article_count != null
                            ? <>{' · '}{story.article_count} article{story.article_count === 1 ? '' : 's'}</>
                            : <>{' · '}{story.source_count ?? 0} source{story.source_count === 1 ? '' : 's'}</>}
                        {story.front ? <>{' · front: '}{story.front.name}</> : null}
                        {story.first_seen_at ? ` · first seen ${new Date(story.first_seen_at).toLocaleDateString()}` : ''}
                        {story.merged_into_story_id ? <span style={{ color: '#f87171' }}> · already merged into #{story.merged_into_story_id}</span> : null}
                    </div>
                </>
            ) : (
                <div style={{ color: '#f87171' }}>Story #{missingId} not found</div>
            )}
        </div>
    );

    const reviewView = view === 'needs_review' && !storyFilter;
    const smallBtn = { padding: '0.25rem 0.75rem', fontSize: '0.85rem' };

    return (
        // A flex column, not a grid: a grid item can't stick, and the "Merge selected" bar has to.
        <div className="dashboard-grid" style={{ display: 'flex', flexDirection: 'column' }}>
            {selected.size > 0 && (
                <div className="combine-bar" style={{ marginBottom: 0 }}>
                    <strong>{selected.size} selected</strong>
                    <button className="btn-danger" onClick={openConfirmSelected}>Merge selected ({selected.size})</button>
                    <button className="btn-secondary" onClick={() => setSelected(new Set())}>Clear</button>
                    <span className="combine-bar-hint">One confirm for all of them. Merges run in the background and each row shows its result.</span>
                </div>
            )}
            {(manualResult || (manualError && !showMergeModal && !unmergeRow)) && (
                <div>
                    {manualError && !showMergeModal && !unmergeRow && <div className="error-banner" style={{ marginBottom: 0 }}><strong>Error:</strong> {manualError}</div>}
                    {manualResult && (
                        <div style={{ background: 'rgba(74,222,128,0.1)', border: '1px solid #4ade80', borderRadius: '6px', padding: '0.6rem 1rem', color: '#4ade80', fontSize: '0.9rem' }}>
                            {manualResult}
                        </div>
                    )}
                </div>
            )}

            <div className="card">
                <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <h2 className="card-title"><span>Clustering Judge</span></h2>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <button className={`tab-btn ${reviewView ? 'active' : ''}`} onClick={() => { setView('needs_review'); setStoryInput(''); setStoryFilter(''); }} style={smallBtn}
                            title="Uncertain pairs nobody has decided on yet">
                            Needs review
                        </button>
                        <button className={`tab-btn ${!reviewView ? 'active' : ''}`} onClick={() => setView('all')} style={smallBtn}>
                            All verdicts
                        </button>
                        {!reviewView && (
                            <>
                                <span style={{ width: '1px', height: '20px', background: '#334155' }}></span>
                                {TIME_RANGES.map(r => (
                                    <button
                                        key={r.value}
                                        className={`tab-btn ${hours === r.value ? 'active' : ''}`}
                                        onClick={() => setHours(r.value)}
                                        style={smallBtn}
                                    >
                                        {r.label}
                                    </button>
                                ))}
                            </>
                        )}
                        <button onClick={fetchVerdicts} disabled={loading} className="tab-btn" style={smallBtn} title="Refresh">
                            {loading ? '...' : '↻'}
                        </button>
                    </div>
                </div>
                <div className="card-body">
                    <div style={{ background: '#111827', border: '1px solid #374151', borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', color: '#d1d5db', lineHeight: '1.5' }}>
                        {reviewView ? (
                            <>
                                <strong style={{ color: '#e5e7eb' }}>Your to-do list.</strong> Pairs the Judge marked <strong style={{ color: '#fbbf24' }}>uncertain</strong> that nobody has decided on yet (last 30 days). For each one: <strong style={{ color: '#e5e7eb' }}>merge</strong> if they're the same event, or <strong style={{ color: '#e5e7eb' }}>dismiss</strong> to keep them separate. Either way it drops off this list.
                            </>
                        ) : (
                            <>
                                <strong style={{ color: '#e5e7eb' }}>What is this?</strong> Every "same real-world event?" verdict from the Clustering Judge. <strong style={{ color: '#e5e7eb' }}>merge</strong> = fragments combined into one story (reversible — losers are tombstoned, never deleted), <strong style={{ color: '#e5e7eb' }}>keep</strong> = left as separate, <strong style={{ color: '#e5e7eb' }}>uncertain</strong> = flagged, not merged. <code>dry_run</code> rows are validation-only (no story was changed). If a merge looks wrong, hit <strong style={{ color: '#60a5fa' }}>unmerge</strong> on that row to reverse it.
                            </>
                        )}
                    </div>

                    {/* filter chips */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem', alignItems: 'center' }}>
                        {!reviewView && (
                            <>
                                <span style={{ fontSize: '0.85rem', color: '#9ca3af' }}>Verdict:</span>
                                {VERDICTS.map(v => (
                                    <button key={v}
                                        onClick={() => setVerdictFilter(verdictFilter === v ? '' : v)}
                                        style={{ background: verdictFilter === v ? (VERDICT_COLOR[v] || '#3b82f6') : '#374151', color: verdictFilter === v ? '#111827' : '#e5e7eb', border: 'none', padding: '0.25rem 0.6rem', borderRadius: '4px', fontSize: '0.8rem', cursor: 'pointer', fontWeight: 600 }}>
                                        {v}
                                    </button>
                                ))}
                            </>
                        )}
                        <span style={{ fontSize: '0.85rem', color: '#9ca3af', marginLeft: reviewView ? 0 : '0.5rem' }}>Source:</span>
                        {SOURCES.map(s => (
                            <button key={s}
                                onClick={() => setSourceFilter(sourceFilter === s ? '' : s)}
                                style={{ background: sourceFilter === s ? '#3b82f6' : '#374151', color: '#e5e7eb', border: 'none', padding: '0.25rem 0.6rem', borderRadius: '4px', fontSize: '0.8rem', cursor: 'pointer' }}>
                                {s}
                            </button>
                        ))}
                        <span style={{ fontSize: '0.85rem', color: '#9ca3af', marginLeft: '0.5rem' }}>Story:</span>
                        <input type="number" min="1" value={storyInput} placeholder="id + Enter"
                            title="Find every verdict touching this story id, any age (ignores the time range)"
                            onChange={(e) => setStoryInput(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') setStoryFilter(e.target.value.trim()); }}
                            style={{ background: '#111827', border: storyFilter ? '1px solid #3b82f6' : '1px solid #374151', borderRadius: '4px', color: '#e5e7eb', padding: '0.25rem 0.5rem', width: '110px', fontSize: '0.8rem' }} />
                        {(verdictFilter || sourceFilter || storyFilter) && (
                            <button onClick={clearFilters} style={{ background: 'none', border: 'none', color: '#60a5fa', cursor: 'pointer', textDecoration: 'underline', fontSize: '0.85rem' }}>clear</button>
                        )}
                    </div>

                    {error && <div className="error-banner"><strong>Error:</strong> {error}</div>}

                    {loading && !data ? (
                        <div className="loading"><div className="spinner"></div>Loading…</div>
                    ) : data ? (
                        <>
                            <div style={{ marginBottom: '1rem', fontSize: '0.9rem', color: '#9ca3af' }}>
                                {data.view === 'needs_review' ? (
                                    <>
                                        <strong style={{ color: '#e5e7eb' }}>{(data.total_count ?? 0).toLocaleString()}</strong> pair{data.total_count === 1 ? '' : 's'} to review (last 30 days)
                                        {data.rows && data.rows.length < (data.total_count ?? 0) && <span style={{ marginLeft: '0.5rem' }}>· showing the newest {data.rows.length}</span>}
                                        {selectableRows.length > 1 && (
                                            <button onClick={selectAll} style={{ background: 'none', border: 'none', color: '#60a5fa', cursor: 'pointer', textDecoration: 'underline', fontSize: '0.85rem', marginLeft: '0.5rem', padding: '0.5rem 0' }}>
                                                tick all {selectableRows.length}
                                            </button>
                                        )}
                                    </>
                                ) : (
                                    <>
                                        <strong style={{ color: '#e5e7eb' }}>{(data.total_count ?? 0).toLocaleString()}</strong> verdict{data.total_count === 1 ? '' : 's'} {data.filters?.story_id ? <>touching story <strong style={{ color: '#e5e7eb' }}>#{data.filters.story_id}</strong> (all time)</> : <>in last {TIME_RANGES.find(r => r.value === data.time_range_hours)?.label || `${data.time_range_hours}h`}</>}
                                        {data.by_verdict && (
                                            <span style={{ marginLeft: '0.75rem' }}>
                                                {data.by_verdict.map(v => (
                                                    <span key={v.verdict} style={{ marginRight: '0.75rem', color: VERDICT_COLOR[v.verdict] || '#e5e7eb' }}>
                                                        {v.verdict}: <strong>{v.count}</strong>
                                                    </span>
                                                ))}
                                            </span>
                                        )}
                                        {data.merged_count != null && (
                                            <span style={{ marginLeft: '0.5rem', color: '#f87171' }}>· {data.merged_count} executed merge{data.merged_count === 1 ? '' : 's'}</span>
                                        )}
                                    </>
                                )}
                            </div>

                            {(!data.rows || data.rows.length === 0) ? (
                                <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>
                                    {data.view === 'needs_review'
                                        ? 'Nothing to review. Every uncertain pair has been handled.'
                                        : data.filters?.story_id ? `No verdicts touch story #${data.filters.story_id}.` : 'No verdicts recorded in this time range.'}
                                </div>
                            ) : (
                                <div style={{ overflowX: 'auto' }}>
                                    <table className="judge-table mobile-stack" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                                        <thead>
                                            <tr style={{ textAlign: 'left', borderBottom: '1px solid #374151' }}>
                                                <th style={{ padding: '0.5rem', width: '36px' }} title="Tick pairs, then Merge selected"></th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>When</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Source</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Story A</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Story B</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Verdict</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Conf</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Sim</th>
                                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Rationale</th>
                                                <th style={{ padding: '0.5rem' }}></th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.rows.map(row => {
                                                const st = rowStatus[row.id];
                                                const locked = isLockedStatus(st);
                                                const settled = isSettledStatus(st);
                                                const idle = !locked && !settled;
                                                return (
                                                    <tr key={row.id} style={{ borderBottom: '1px solid #1f2937', background: row.merged ? 'rgba(248,113,113,0.06)' : 'transparent' }}>
                                                        <td style={{ padding: '0.5rem 0 0.5rem 0.5rem', width: '36px' }}>
                                                            {canMergeRow(row) && !settled && (
                                                                <label className="select-hit" title="Tick to merge with the other ticked pairs (A is kept)">
                                                                    <input type="checkbox" checked={selected.has(row.id)} disabled={locked}
                                                                        onChange={() => toggleSelect(row)}
                                                                        aria-label={`Select pair #${row.story_id_a} and #${row.story_id_b}`} />
                                                                </label>
                                                            )}
                                                        </td>
                                                        <td data-label="When" style={{ padding: '0.5rem', color: '#d1d5db', whiteSpace: 'nowrap' }}>{formatTimestamp(row.created_at)}</td>
                                                        <td data-label="Source" style={{ padding: '0.5rem', color: '#9ca3af' }}>
                                                            {row.source}{row.dry_run ? <span style={{ color: '#6b7280' }}> (dry)</span> : null}
                                                        </td>
                                                        {isHeartbeat(row) ? (
                                                            <td className="cell-wide" colSpan={2} style={{ padding: '0.5rem', color: '#6b7280', fontStyle: 'italic' }}>heartbeat — 0 candidate pairs</td>
                                                        ) : (
                                                            <>
                                                                <td className="cell-wide" data-label="A" style={{ padding: '0.5rem', color: '#e5e7eb', maxWidth: '260px' }}>
                                                                    <span style={{ color: '#6b7280', fontSize: '0.75rem' }}>#{row.story_id_a}</span> {row.headline_a || '—'}
                                                                </td>
                                                                <td className="cell-wide" data-label="B" style={{ padding: '0.5rem', color: '#e5e7eb', maxWidth: '260px' }}>
                                                                    <span style={{ color: '#6b7280', fontSize: '0.75rem' }}>#{row.story_id_b}</span> {row.headline_b || '—'}
                                                                </td>
                                                            </>
                                                        )}
                                                        <td data-label="Verdict" style={{ padding: '0.5rem', whiteSpace: 'nowrap' }}>
                                                            {row.verdict && (
                                                                <span style={{ color: VERDICT_COLOR[row.verdict] || '#e5e7eb', fontWeight: 700 }}>{row.verdict}</span>
                                                            )}
                                                            {row.merged && <span title="merge executed" style={{ marginLeft: '0.35rem', color: '#f87171' }}>●</span>}
                                                        </td>
                                                        <td data-label="Conf" style={{ padding: '0.5rem', color: '#9ca3af' }}>{row.confidence != null ? Number(row.confidence).toFixed(2) : '—'}</td>
                                                        <td data-label="Sim" style={{ padding: '0.5rem', color: '#9ca3af' }}>{row.centroid_sim != null ? Number(row.centroid_sim).toFixed(3) : '—'}</td>
                                                        <td className="cell-wide" data-label="Why" style={{ padding: '0.5rem', color: '#d1d5db', maxWidth: '340px' }}>{row.rationale || '—'}</td>
                                                        <td className="cell-actions" style={{ padding: '0.5rem', whiteSpace: 'nowrap' }}>
                                                            {st && (
                                                                <div style={{ color: ROW_STATUS_COLOR[st.kind], fontSize: '0.8rem', whiteSpace: 'normal', maxWidth: '280px', marginBottom: idle ? '0.35rem' : 0 }}>
                                                                    {st.text}
                                                                </div>
                                                            )}
                                                            {idle && (
                                                                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                                                                    {!isHeartbeat(row) && row.merged && (
                                                                        <button onClick={() => { setManualError(null); setManualResult(null); setUnmergeRow(row); }}
                                                                            title="Reverse this merge — restores the absorbed story as its own story"
                                                                            className="judge-row-btn" style={{ background: '#1e3a5f', color: '#60a5fa' }}>
                                                                            unmerge
                                                                        </button>
                                                                    )}
                                                                    {canMergeRow(row) && (
                                                                        <button onClick={() => setConfirmRows([row])}
                                                                            title="Confirm and merge this pair (A = kept, B = absorbed — swappable in the confirm)"
                                                                            className="judge-row-btn" style={{ background: '#374151', color: '#e5e7eb' }}>
                                                                            merge…
                                                                        </button>
                                                                    )}
                                                                    {!isHeartbeat(row) && !row.merged && !row.dry_run && row.verdict === 'uncertain' && (
                                                                        <button onClick={() => handleDismiss(row)}
                                                                            title="Keep these as separate stories and clear this pair from the review list"
                                                                            className="judge-row-btn" style={{ background: '#14532d', color: '#4ade80' }}>
                                                                            dismiss
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </>
                    ) : null}
                </div>
            </div>

            {/* Manual merge card — ADO-537: human override for uncertain/missed Judge verdicts */}
            <div className="card">
                <div className="card-header">
                    <h2 className="card-title"><span>Manual Merge</span></h2>
                </div>
                <div className="card-body">
                    <div style={{ background: '#111827', border: '1px solid #374151', borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', color: '#d1d5db', lineHeight: '1.5' }}>
                        Merge any two stories by id (for pairs the Judge never flagged). For pairs in the list above, tick them and use <strong style={{ color: '#e5e7eb' }}>Merge selected</strong>, or the row's <strong style={{ color: '#e5e7eb' }}>merge…</strong> button. A confirmation popup shows exactly what will happen — nothing changes until you confirm there.
                    </div>
                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '0.75rem' }}>
                        <label style={{ fontSize: '0.8rem', color: '#4ade80', display: 'flex', flexDirection: 'column', gap: '0.25rem', fontWeight: 600 }}>
                            Keep
                            <input type="number" min="1" value={manualSurvivor} style={manualInputStyle} placeholder="story id"
                                onChange={(e) => { setManualSurvivor(e.target.value); setManualResult(null); }} />
                        </label>
                        <label style={{ fontSize: '0.8rem', color: '#f87171', display: 'flex', flexDirection: 'column', gap: '0.25rem', fontWeight: 600 }}>
                            Absorb
                            <input type="number" min="1" value={manualLoser} style={manualInputStyle} placeholder="story id"
                                onChange={(e) => { setManualLoser(e.target.value); setManualResult(null); }} />
                        </label>
                        <button onClick={() => openMergeModal(manualSurvivor, manualLoser)} disabled={manualBusy || !manualSurvivor || !manualLoser}
                            style={{ background: '#dc2626', color: '#fff', border: 'none', padding: '0.4rem 0.9rem', borderRadius: '6px', fontSize: '0.85rem', fontWeight: 700, cursor: (manualBusy || !manualSurvivor || !manualLoser) ? 'not-allowed' : 'pointer', opacity: (manualBusy || !manualSurvivor || !manualLoser) ? 0.5 : 1 }}>
                            {manualBusy ? '...' : 'Review & merge…'}
                        </button>
                    </div>
                </div>
            </div>

            {showMergeModal && manualPreview && (
                <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) closeMergeModal(); }}>
                    <div className="modal-content">
                        <div className="modal-header">
                            <h3 className="modal-title">Confirm story merge</h3>
                            <button className="modal-close" onClick={closeMergeModal}>×</button>
                        </div>
                        <div className="modal-body">
                            {manualError && <div className="error-banner"><strong>Error:</strong> {manualError}</div>}
                            {manualPreview.warnings && manualPreview.warnings.length > 0 && (
                                <div style={{ background: 'rgba(251,191,36,0.1)', border: '1px solid #fbbf24', borderRadius: '6px', padding: '0.6rem 1rem', marginBottom: '0.75rem', color: '#fbbf24', fontSize: '0.85rem' }}>
                                    {manualPreview.warnings.map((w, i) => <div key={i}>{w}</div>)}
                                </div>
                            )}
                            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                {renderPreviewStory(manualPreview.survivor, 'survivor', manualSurvivor)}
                                {renderPreviewStory(manualPreview.loser, 'loser', manualLoser)}
                            </div>
                            <div style={{ marginTop: '0.75rem', fontSize: '0.85rem', color: '#9ca3af' }}>
                                The <span style={{ color: '#f87171' }}>red</span> story's articles move into the <span style={{ color: '#4ade80' }}>green</span> story, and the red one becomes a redirect. If it turns out wrong, <strong style={{ color: '#60a5fa' }}>unmerge</strong> on the merge row (All verdicts view) reverses it.
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button onClick={swapManualIds} disabled={manualBusy} className="tab-btn" style={{ padding: '0.4rem 0.9rem', fontSize: '0.85rem' }}>⇄ Swap keep/absorb</button>
                            <button onClick={closeMergeModal} disabled={manualBusy} className="tab-btn" style={{ padding: '0.4rem 0.9rem', fontSize: '0.85rem' }}>Cancel</button>
                            {manualPreview.ok && manualPreview.survivor?.status !== 'merged_into' && (
                                <button onClick={handleManualMerge} disabled={manualBusy}
                                    style={{ background: '#dc2626', color: '#fff', border: 'none', padding: '0.4rem 0.9rem', borderRadius: '6px', fontSize: '0.85rem', fontWeight: 700, cursor: 'pointer' }}>
                                    {manualBusy ? 'Merging…' : `Merge #${manualLoser} into #${manualSurvivor}`}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
            {confirmRows && (
                <JudgeMergeConfirmModal rows={confirmRows} password={password} supabase={supabase}
                    onClose={() => setConfirmRows(null)} onConfirm={runPairs} />
            )}
            {unmergeRow && (
                <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setUnmergeRow(null); }}>
                    <div className="modal-content">
                        <div className="modal-header">
                            <h3 className="modal-title">Undo this merge?</h3>
                            <button className="modal-close" onClick={() => setUnmergeRow(null)}>×</button>
                        </div>
                        <div className="modal-body">
                            {manualError && <div className="error-banner"><strong>Error:</strong> {manualError}</div>}
                            <div style={{ color: '#d1d5db', fontSize: '0.9rem', lineHeight: '1.6' }}>
                                <div style={{ marginBottom: '0.5rem' }}><span style={{ color: '#6b7280', fontSize: '0.75rem' }}>#{unmergeRow.story_id_a}</span> <strong style={{ color: '#e5e7eb' }}>{unmergeRow.headline_a || '—'}</strong></div>
                                <div style={{ marginBottom: '0.75rem' }}><span style={{ color: '#6b7280', fontSize: '0.75rem' }}>#{unmergeRow.story_id_b}</span> <strong style={{ color: '#e5e7eb' }}>{unmergeRow.headline_b || '—'}</strong></div>
                                The absorbed story gets its articles back and becomes its own live story again. The stats of both stories are recalculated.
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button onClick={() => setUnmergeRow(null)} disabled={manualBusy} className="tab-btn" style={{ padding: '0.4rem 0.9rem', fontSize: '0.85rem' }}>Cancel</button>
                            <button onClick={handleUnmerge} disabled={manualBusy}
                                style={{ background: '#2563eb', color: '#fff', border: 'none', padding: '0.4rem 0.9rem', borderRadius: '6px', fontSize: '0.85rem', fontWeight: 700, cursor: 'pointer' }}>
                                {manualBusy ? 'Unmerging…' : 'Unmerge these stories'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
