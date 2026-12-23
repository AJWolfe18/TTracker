import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
    FRONT_TIER_LABELS, FRONT_PUBLISH_LABELS, frontsAgentRunCT, frontsAgo, frontsBox, useFrontsApi, frontsSummarize,
    FrontsStoryRows, FrontsBulkBar, useFrontsStoryPage,
} from './frontsShared.jsx';
import { FrontsPins } from './FrontsPins.jsx';
import { FrontEditor } from './FrontEditor.jsx';

// leaveGuardRef / confirmLeave come from AdminDashboard (unsaved-edits prompt).
export function FrontsTab({ password, supabase, leaveGuardRef, confirmLeave }) {
    const api = useFrontsApi(password, supabase);
    const [view, setView] = useState('list'); // 'list' | 'pool' | 'pins' | 'front'
    const [fronts, setFronts] = useState([]);
    const [listLoading, setListLoading] = useState(true);
    const [listError, setListError] = useState(null);
    const [openId, setOpenId] = useState(null); // null + view 'front' = new front
    const [editorKey, setEditorKey] = useState(0); // new key per open, kept when a create assigns the id
    const tokenRef = useRef(0);

    const loadFronts = useCallback(async () => {
        const token = ++tokenRef.current;
        setListLoading(true);
        setListError(null);
        try {
            const res = await api({ action: 'list' });
            if (token === tokenRef.current) setFronts(res.fronts || []);
        } catch (err) {
            if (token === tokenRef.current) setListError(err.message);
        } finally {
            if (token === tokenRef.current) setListLoading(false);
        }
    }, [api]);

    useEffect(() => { loadFronts(); }, [loadFronts]);

    const frontsById = useMemo(() => Object.fromEntries(fronts.map(f => [f.id, f])), [fronts]);
    // Every way off a front's page asks first when it has unsaved edits.
    const openFront = (id) => confirmLeave(() => { setOpenId(id); setEditorKey(k => k + 1); setView('front'); });
    const goView = (v) => confirmLeave(() => setView(v));

    return (
        <div className="dashboard-grid" style={{ gridTemplateColumns: '1fr' }}>
            <div className="card">
                <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <h2 className="card-title"><span>Fronts</span></h2>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <button className={`tab-btn ${view === 'list' ? 'active' : ''}`} onClick={() => goView('list')} style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem' }}>
                            All fronts{fronts.length ? ` (${fronts.length})` : ''}
                        </button>
                        <button className={`tab-btn ${view === 'pool' ? 'active' : ''}`} onClick={() => goView('pool')} style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem' }}>
                            Stories with no front
                        </button>
                        <button className={`tab-btn ${view === 'pins' ? 'active' : ''}`} onClick={() => goView('pins')} style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem' }}>
                            Homepage pins
                        </button>
                        <button className="tab-btn" onClick={() => openFront(null)} style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem', background: '#065f46', color: '#d1fae5' }}>
                            + New front
                        </button>
                        <button onClick={loadFronts} disabled={listLoading} className="tab-btn" style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem' }} title="Reload">
                            {listLoading ? '...' : '↻'}
                        </button>
                    </div>
                </div>
                <div className="card-body">
                    {listError && <div className="error-banner"><strong>Error:</strong> {listError}</div>}
                    {view === 'list' && <FrontsList fronts={fronts} loading={listLoading} onOpen={openFront} />}
                    {view === 'pool' && <FrontsPool api={api} fronts={fronts} frontsById={frontsById} onChanged={loadFronts} />}
                    {view === 'pins' && <FrontsPins api={api} />}
                    {view === 'front' && (
                        <FrontEditor
                            key={editorKey}
                            api={api}
                            eventId={openId}
                            fronts={fronts}
                            frontsById={frontsById}
                            onSaved={(id) => { loadFronts(); if (id !== openId) setOpenId(id); }}
                            onChanged={loadFronts}
                            onBack={() => goView('list')}
                            leaveGuardRef={leaveGuardRef}
                            confirmLeave={confirmLeave}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}

function FrontsList({ fronts, loading, onOpen }) {
    if (loading && !fronts.length) return <div className="loading"><div className="spinner"></div>Loading…</div>;
    if (!fronts.length) return <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>No fronts yet. Use + New front.</div>;
    const live = (f) => f.publish_state === 'published';
    return (
        <>
            <div style={{ ...frontsBox('info'), borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', lineHeight: '1.5' }}>
                A <strong style={{ color: '#e5e7eb' }}>front</strong> is an ongoing topic that groups stories. Only <strong style={{ color: '#e5e7eb' }}>Live</strong> fronts show on the site. Stories reach a front three ways: the <strong style={{ color: '#e5e7eb' }}>keyword sweep</strong> (every 2 hours, by headline), the <strong style={{ color: '#e5e7eb' }}>assignment agent</strong> (daily at {frontsAgentRunCT()} CT, Live fronts with a definition), or by hand here. Open a front to edit it, change its rules, or file and move its stories.
            </div>
            <div style={{ overflowX: 'auto' }}>
                <table className="mobile-stack" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                        <tr style={{ textAlign: 'left', borderBottom: '1px solid #374151' }}>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Front</th>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Status</th>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Tier</th>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Stories</th>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Last activity</th>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Filed automatically by</th>
                            <th style={{ padding: '0.5rem', color: '#9ca3af' }}></th>
                        </tr>
                    </thead>
                    <tbody>
                        {fronts.map(f => (
                            <tr key={f.id} style={{ borderBottom: '1px solid #1f2937', opacity: live(f) ? 1 : 0.75 }}>
                                <td className="cell-wide" style={{ padding: '0.5rem', color: '#e5e7eb', cursor: 'pointer' }} onClick={() => onOpen(f.id)}>
                                    <div style={{ fontWeight: 600 }}>{f.name}</div>
                                    <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>{f.slug} · alarm {f.alarm_level}</div>
                                </td>
                                <td data-label="Status" style={{ padding: '0.5rem', whiteSpace: 'nowrap', color: live(f) ? '#4ade80' : '#9ca3af', fontWeight: 600 }}>
                                    {FRONT_PUBLISH_LABELS[f.publish_state] || f.publish_state}{f.lifecycle !== 'open' ? ` · ${f.lifecycle}` : ''}
                                </td>
                                <td data-label="Tier" style={{ padding: '0.5rem', color: '#d1d5db', whiteSpace: 'nowrap' }}>{(FRONT_TIER_LABELS[f.tier] || f.tier).split(' ')[0]}</td>
                                <td data-label="Stories" style={{ padding: '0.5rem', color: '#d1d5db' }}>{f.story_count ?? '—'}</td>
                                <td data-label="Last activity" style={{ padding: '0.5rem', color: '#d1d5db', whiteSpace: 'nowrap' }}>{frontsAgo(f.last_activity_at)}</td>
                                <td data-label="Filed by" style={{ padding: '0.5rem', color: '#9ca3af', whiteSpace: 'nowrap' }}>
                                    {[f.has_sweep ? 'sweep' : null, f.agent_active ? 'agent' : (f.has_agent_pattern || f.has_agent_definition) ? 'agent (off)' : null].filter(Boolean).join(' + ') || 'hand only'}
                                </td>
                                <td className="cell-actions" style={{ padding: '0.5rem' }}>
                                    <button className="judge-row-btn" onClick={() => onOpen(f.id)} style={{ background: '#374151', color: '#e5e7eb' }}>Open</button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </>
    );
}

// Stories with no front: active, enriched, newest first. Bulk file.
function FrontsPool({ api, fronts, frontsById, onChanged }) {
    const [search, setSearch] = useState('');
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState(null);
    const [pendingMove, setPendingMove] = useState(null); // { items: [{ id, from }], eventId } offered after an on_other_front result
    const page = useFrontsStoryPage((cursor, q) => api({ action: 'pool', cursor, search: q }), [api]);

    useEffect(() => { page.fetchPage('', false); }, [page.fetchPage]);

    // move = false: file `ids`. move = true: move `items` ({ id, from }) in one call; each story
    // names the front it was seen on, and the server only moves it if it is still there.
    const file = async (eventId, ids, move, items) => {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        setPendingMove(null);
        page.setError(null);
        try {
            const res = await api(move
                ? { action: 'assign', event_id: eventId, story_ids: items.map(it => it.id), move: true, from_event_ids: items.map(it => it.from) }
                : { action: 'assign', event_id: eventId, story_ids: ids, move: false });
            const name = frontsById[eventId]?.name || 'the front';
            setNotice({ kind: res.refresh?.ok === false ? 'warn' : 'ok', text: frontsSummarize(res, name, frontsById, 'assign') });
            // stories still on another front, or on none (a move never files), stay in the list
            const done = (res.results || []).filter(r => r.status !== 'on_other_front' && r.status !== 'no_longer_on_front').map(r => Number(r.story_id));
            page.dropIds(done);
            // a NULL front (the story left its front mid-call) cannot be offered as a move
            const other = (res.results || []).filter(r => r.status === 'on_other_front' && r.from_event_id != null)
                .map(r => ({ id: Number(r.story_id), from: Number(r.from_event_id) }));
            if (other.length) setPendingMove({ items: other, eventId });
            onChanged();
        } catch (err) {
            page.setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <div style={{ ...frontsBox('info'), borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', lineHeight: '1.5' }}>
                Published stories that are on no front, newest first. Tick the ones that belong together, pick a front, and file them in one go. This is also where a new topic shows up first: if you see a run of related stories, make a front for them.
            </div>
            <form className="stories-toolbar" onSubmit={e => { e.preventDefault(); page.fetchPage(search, false); }}>
                <input className="stories-search" placeholder="Search headlines (press Enter)" value={search} onChange={e => setSearch(e.target.value)} />
                <button type="submit" className="judge-row-btn" style={{ background: '#374151', color: '#e5e7eb' }}>Search</button>
                {search && <button type="button" className="judge-row-btn" style={{ background: '#374151', color: '#e5e7eb' }} onClick={() => { setSearch(''); page.fetchPage('', false); }}>Clear</button>}
            </form>
            {notice && <div style={{ ...frontsBox(notice.kind), borderRadius: '6px', padding: '0.5rem 1rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
                {notice.text}
                {pendingMove && (
                    <button className="judge-row-btn" disabled={busy} onClick={() => file(pendingMove.eventId, null, true, pendingMove.items)} style={{ marginLeft: '0.5rem', background: '#b45309', color: '#fff' }}>
                        Move {pendingMove.items.length === 1 ? 'it' : `those ${pendingMove.items.length}`} to {frontsById[pendingMove.eventId]?.name}
                    </button>
                )}
            </div>}
            {page.error && <div className="error-banner"><strong>Error:</strong> {page.error}</div>}
            <FrontsBulkBar
                count={page.selected.size}
                fronts={fronts}
                verb="File"
                busy={busy}
                onApply={(eventId) => file(eventId, [...page.selected], false)}
                onClear={() => page.setSelected(new Set())}
            />
            {page.loading && !page.stories.length ? (
                <div className="loading"><div className="spinner"></div>Loading…</div>
            ) : page.stories.length === 0 ? (
                <div style={{ padding: '2rem', textAlign: 'center', color: '#6b7280' }}>{search ? 'No unfiled stories match that search.' : 'Every published story is on a front.'}</div>
            ) : (
                <FrontsStoryRows stories={page.stories} selected={page.selected} onToggle={page.toggle} onToggleAll={page.toggleAll} />
            )}
            {page.cursor != null && (
                <button className="load-more-btn" disabled={page.loading} onClick={() => page.fetchPage(search, true, page.cursor)}>
                    {page.loading ? 'Loading…' : 'Load 50 more'}
                </button>
            )}
        </>
    );
}
