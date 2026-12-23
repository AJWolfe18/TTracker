import { useState, useEffect } from 'react';
import {
    PIN_LABELS, frontsBox, frontsSummarize, FrontsStoryRows, FrontsBulkBar, useFrontsStoryPage,
} from './frontsShared.jsx';

// A front's stories: add one by number, bulk move / remove.
export function FrontMembers({ api, eventId, front, fronts, frontsById, onChanged }) {
    const [search, setSearch] = useState('');
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState(null);
    const [addId, setAddId] = useState('');
    const [found, setFound] = useState(null); // lookup result for "add by number"
    const [pinBusyId, setPinBusyId] = useState(null);
    const page = useFrontsStoryPage((cursor, q) => api({ action: 'members', event_id: eventId, cursor, search: q }), [api, eventId]);

    // Homepage menu on a member row: pin_set / pin_clear (both refresh the Tracker server-side).
    const setPin = async (s, value) => {
        if (pinBusyId) return;
        setPinBusyId(s.id); setNotice(null); page.setError(null);
        try {
            const res = value
                ? await api({ action: 'pin_set', source: 'stories', entity_id: s.id, pin: value })
                : await api({ action: 'pin_clear', source: 'stories', entity_id: String(s.id) });
            // main_line only when the refresh ran (else it is the stale value); dead/reason come
            // from the story's own status, so they hold either way
            page.patchStory(s.id, {
                pin: value, pin_dead: value ? !!res.dead : false, pin_reason: value && res.dead ? res.reason : null,
                ...(res.item && res.refresh?.ok ? { main_line: !!res.item.main_line } : {})
            });
            const parts = [value ? `#${s.id}: ${PIN_LABELS[value]}.` : `#${s.id}: back to automatic (the homepage rule decides).`];
            if (res.item && res.refresh?.ok) parts.push(res.item.main_line ? 'It is on the homepage now.' : 'It is off the homepage now.');
            if (value && res.dead) parts.push(res.reason);
            if (res.refresh && !res.refresh.ok) parts.push(res.refresh.error);
            setNotice({ kind: (value && res.dead) || res.refresh?.ok === false ? 'warn' : 'ok', text: parts.join(' ') });
        } catch (err) { page.setError(err.message); } finally { setPinBusyId(null); }
    };

    useEffect(() => { page.fetchPage('', false); }, [page.fetchPage]);

    const after = (res, name, mode) => {
        setNotice({ kind: res.refresh?.ok === false || (mode === 'unassign' && (res.results || []).some(r => r.sweep_would_refile)) ? 'warn' : 'ok', text: frontsSummarize(res, name, frontsById, mode) });
        onChanged();
    };

    const move = async (targetId, ids) => {
        if (busy) return;
        setBusy(true); setNotice(null); page.setError(null);
        try {
            const res = await api({ action: 'assign', event_id: targetId, story_ids: ids, move: true, from_event_id: eventId });
            // a story found on no front is not on this one either: drop it from the list too
            page.dropIds((res.results || []).filter(r => r.status === 'moved' || r.status === 'no_longer_on_front').map(r => Number(r.story_id)));
            after(res, frontsById[targetId]?.name || 'the front', 'assign');
        } catch (err) { page.setError(err.message); } finally { setBusy(false); }
    };

    const remove = async (ids) => {
        if (busy) return;
        if (!confirm(`Remove ${ids.length} ${ids.length === 1 ? 'story' : 'stories'} from ${front.name}? ${ids.length === 1 ? 'It goes' : 'They go'} back to "Stories with no front". To put ${ids.length === 1 ? 'it' : 'them'} on another front, use Move instead.`)) return;
        setBusy(true); setNotice(null); page.setError(null);
        try {
            const res = await api({ action: 'unassign', event_id: eventId, story_ids: ids });
            page.dropIds((res.results || []).filter(r => r.status === 'removed').map(r => Number(r.story_id)));
            after(res, front.name, 'unassign');
        } catch (err) { page.setError(err.message); } finally { setBusy(false); }
    };

    const lookup = async (e) => {
        e.preventDefault();
        setFound(null); setNotice(null); page.setError(null);
        const id = Number(addId.trim().replace(/^#/, ''));
        if (!Number.isSafeInteger(id) || id <= 0) { page.setError('Enter a story number, e.g. 17254'); return; }
        try {
            const res = await api({ action: 'lookup', story_id: id });
            setFound(res.story);
        } catch (err) { page.setError(err.message); }
    };

    const fileFound = async (moveIt) => {
        if (busy || !found) return;
        setBusy(true); page.setError(null);
        try {
            const res = await api({ action: 'assign', event_id: eventId, story_ids: [found.id], move: moveIt, ...(moveIt ? { from_event_id: found.event_id } : {}) });
            after(res, front.name, 'assign');
            if ((res.results || []).some(r => r.status === 'assigned' || r.status === 'moved')) {
                setFound(null); setAddId('');
                page.fetchPage(search, false);
            } else if ((res.results || []).some(r => r.status === 'no_longer_on_front' || r.status === 'on_other_front')) {
                // the story changed front meanwhile: look it up again so the buttons match where it is now
                const fresh = await api({ action: 'lookup', story_id: found.id });
                setFound(fresh.story);
            }
        } catch (err) { page.setError(err.message); } finally { setBusy(false); }
    };

    const foundFront = found?.event_id ? frontsById[found.event_id] : null;

    return (
        <div style={{ borderTop: '1px solid #334155', paddingTop: '1rem', marginTop: '1.5rem' }}>
            <h4 style={{ margin: '0 0 0.25rem', color: '#e5e7eb' }}>Stories on this front{frontsById[eventId]?.story_count != null ? ` (${frontsById[eventId].story_count})` : ''}</h4>
            <p style={{ margin: '0 0 0.75rem', color: '#94a3b8', fontSize: '0.85rem' }}>
                Each story's <strong>Homepage</strong> menu overrides the automatic homepage rule for that one story. Leave it on automatic unless the rule gets it wrong. All pins are listed under "Homepage pins".
            </p>

            <form className="stories-toolbar" onSubmit={lookup}>
                <input className="stories-search" style={{ maxWidth: '260px' }} inputMode="numeric" placeholder="Add a story by its number (#)" value={addId} onChange={e => { setAddId(e.target.value); setFound(null); }} />
                <button type="submit" className="judge-row-btn" style={{ background: '#374151', color: '#e5e7eb' }}>Find</button>
            </form>
            {found && (
                <div style={{ ...frontsBox('info'), borderRadius: '6px', padding: '0.6rem 0.9rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
                    <div><span style={{ color: '#6b7280' }}>#{found.id}</span> {found.primary_headline}</div>
                    <div style={{ marginTop: '0.4rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        {found.status !== 'active' ? <span style={{ color: '#fbbf24' }}>This story is {found.status}; only active stories can be filed.</span>
                            : found.event_id === eventId ? <span style={{ color: '#4ade80' }}>Already on this front.</span>
                            : found.event_id ? (
                                <>
                                    <span style={{ color: '#fbbf24' }}>Already on {foundFront?.name || `front #${found.event_id}`}.</span>
                                    <button className="judge-row-btn" disabled={busy} onClick={() => fileFound(true)} style={{ background: '#b45309', color: '#fff' }}>Move it here</button>
                                </>
                            ) : (
                                <>
                                    {!found.enriched && <span style={{ color: '#fbbf24' }}>Not published yet (no summary), so it won't show until it is.</span>}
                                    <button className="judge-row-btn" disabled={busy} onClick={() => fileFound(false)} style={{ background: '#2563eb', color: '#fff' }}>File it here</button>
                                </>
                            )}
                    </div>
                </div>
            )}

            <form className="stories-toolbar" onSubmit={e => { e.preventDefault(); page.fetchPage(search, false); }}>
                <input className="stories-search" placeholder="Search this front's headlines (press Enter)" value={search} onChange={e => setSearch(e.target.value)} />
                <button type="submit" className="judge-row-btn" style={{ background: '#374151', color: '#e5e7eb' }}>Search</button>
                {search && <button type="button" className="judge-row-btn" style={{ background: '#374151', color: '#e5e7eb' }} onClick={() => { setSearch(''); page.fetchPage('', false); }}>Clear</button>}
            </form>

            {notice && <div style={{ ...frontsBox(notice.kind), borderRadius: '6px', padding: '0.5rem 1rem', marginBottom: '1rem', fontSize: '0.9rem' }}>{notice.text}</div>}
            {page.error && <div className="error-banner"><strong>Error:</strong> {page.error}</div>}
            <FrontsBulkBar
                count={page.selected.size}
                fronts={fronts}
                excludeId={eventId}
                verb="Move"
                busy={busy}
                onApply={(targetId) => move(targetId, [...page.selected])}
                onRemove={() => remove([...page.selected])}
                onClear={() => page.setSelected(new Set())}
            />
            {page.loading && !page.stories.length ? (
                <div className="loading"><div className="spinner"></div>Loading…</div>
            ) : page.stories.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: '#6b7280' }}>{search ? 'No stories on this front match that search.' : 'No stories on this front yet.'}</div>
            ) : (
                <FrontsStoryRows stories={page.stories} selected={page.selected} onToggle={page.toggle} onToggleAll={page.toggleAll} showAdded frontsById={frontsById}
                    onPin={page.pinsAvailable ? setPin : undefined} pinBusyId={pinBusyId} />
            )}
            {page.cursor != null && (
                <button className="load-more-btn" disabled={page.loading} onClick={() => page.fetchPage(search, true, page.cursor)}>
                    {page.loading ? 'Loading…' : 'Load 50 more'}
                </button>
            )}
        </div>
    );
}
