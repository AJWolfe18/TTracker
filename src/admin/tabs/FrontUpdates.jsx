import { useState, useEffect, useCallback, useRef } from 'react';
import { frontsFmtDate, UPDATE_STATE_LABELS, frontsToday, frontsLocalDate, frontsBox } from './frontsShared.jsx';

// A front's updates (event_updates, ADO-547 AC5): the dated developments on the front's page.
// Written here = approved at once (decided by a human). The database only shows approved
// updates of Live fronts to the public (RLS, migration 111), so nothing here gates visibility.
export function FrontUpdates({ api, eventId, front, onChanged, dirtyRef }) {
    const [updates, setUpdates] = useState([]);
    const [cursor, setCursor] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [editing, setEditing] = useState(null); // null | 'new' | update id
    const tokenRef = useRef(0);

    const load = useCallback(async (fromCursor) => {
        const token = ++tokenRef.current;
        setLoading(true);
        setError(null);
        try {
            const res = await api({ action: 'updates', event_id: eventId, cursor: fromCursor || null });
            if (token !== tokenRef.current) return;
            setUpdates(prev => fromCursor ? [...prev, ...(res.updates || [])] : (res.updates || []));
            setCursor(res.next_cursor ?? null);
        } catch (err) {
            if (token === tokenRef.current) setError(err.message);
        } finally {
            if (token === tokenRef.current) setLoading(false);
        }
    }, [api, eventId]);

    useEffect(() => { load(null); }, [load]);

    const live = front?.publish_state === 'published';

    const onSaved = (res, wasNew) => {
        const l = res.links;
        const parts = [l?.error || (wasNew ? 'Update added.' : res.changed ? 'Update saved.' : 'The text was unchanged.')];
        if (l && !l.error) {
            if (l.linked.length) parts.push(`It covers ${l.linked.length} ${l.linked.length === 1 ? 'story' : 'stories'}.`);
            if (l.unlinked.length) parts.push(`${l.unlinked.length} ${l.unlinked.length === 1 ? 'story is' : 'stories are'} no longer linked to it.`);
            if (l.taken_from_other_update.length) parts.push(`${l.taken_from_other_update.map(i => `#${i}`).join(', ')} moved over from another update (a story belongs to one update at most).`);
            if (l.not_on_front.length) parts.push(`Not on this front, so not linked: ${l.not_on_front.map(i => `#${i}`).join(', ')}. File ${l.not_on_front.length === 1 ? 'it' : 'them'} on this front first (Settings and stories).`);
        }
        if (res.refresh && !res.refresh.ok) parts.push(res.refresh.error);
        if (wasNew && !live) parts.push('This front is not Live, so the update is not public yet.');
        setNotice({ kind: l?.error || l?.not_on_front?.length || res.refresh?.ok === false ? 'warn' : 'ok', text: parts.join(' ') });
        setEditing(null);
        load(null);
        onChanged();
    };

    const onDeleted = (res) => {
        setNotice({ kind: res.refresh?.ok === false ? 'warn' : 'ok', text: ['Update deleted.', res.refresh?.ok === false ? res.refresh.error : ''].filter(Boolean).join(' ') });
        setEditing(null);
        load(null);
        onChanged();
    };

    return (
        <div>
            <div style={{ ...frontsBox(live ? 'info' : 'warn'), borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', lineHeight: '1.5' }}>
                Updates are the dated developments on this front's page, newest first. What you write here goes straight in as approved; there is no review step.
                {' '}{live ? 'This front is Live, so updates set to Shown are public.' : <strong>This front is not Live, so nobody outside the admin sees its updates yet.</strong>}
            </div>
            {notice && <div style={{ ...frontsBox(notice.kind), borderRadius: '6px', padding: '0.5rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', wordBreak: 'break-word' }}>{notice.text}</div>}
            {error && <div className="error-banner"><strong>Error:</strong> {error}</div>}

            {editing === 'new' ? (
                <FrontUpdateForm api={api} eventId={eventId} update={null} onSaved={onSaved} onCancel={() => setEditing(null)} dirtyRef={dirtyRef} />
            ) : (
                <button className="judge-row-btn" disabled={editing != null} onClick={() => { setNotice(null); setEditing('new'); }} style={{ background: '#065f46', color: '#d1fae5', marginBottom: '1rem' }}>
                    + Add an update
                </button>
            )}

            {loading && !updates.length ? (
                <div className="loading"><div className="spinner"></div>Loading…</div>
            ) : updates.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: '#6b7280' }}>No updates on this front yet.</div>
            ) : updates.map(u => editing === u.id ? (
                <FrontUpdateForm key={u.id} api={api} eventId={eventId} update={u} onSaved={onSaved} onDeleted={onDeleted} onCancel={() => setEditing(null)} dirtyRef={dirtyRef} />
            ) : (
                <div key={u.id} style={{ border: '1px solid #374151', borderRadius: '6px', padding: '0.6rem 0.9rem', marginBottom: '0.6rem', opacity: u.approval_state === 'approved' ? 1 : 0.8 }}>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.8rem', color: '#9ca3af' }}>
                        <span>{frontsFmtDate(u.happened_at)}</span>
                        <span className={`badge ${u.significance === 'major' ? 'badge-severe' : 'badge-minor'}`}>{u.significance === 'major' ? 'Major' : 'Minor'}</span>
                        <span style={{ fontWeight: 600, color: u.approval_state === 'approved' ? '#4ade80' : u.approval_state === 'rejected' ? '#f87171' : '#fbbf24' }}>{UPDATE_STATE_LABELS[u.approval_state] || u.approval_state}</span>
                        <span>{u.created_by === 'agent' ? `drafted by AI${u.was_edited ? ', edited by hand' : ''}` : 'written by hand'}</span>
                        <button className="judge-row-btn" disabled={editing != null} onClick={() => { setNotice(null); setEditing(u.id); }} style={{ marginLeft: 'auto', background: '#374151', color: '#e5e7eb' }}>Edit</button>
                    </div>
                    <div style={{ color: '#f8fafc', fontWeight: 600, marginTop: '0.35rem' }}>{u.headline}</div>
                    {u.body && <div style={{ color: '#d1d5db', whiteSpace: 'pre-wrap', marginTop: '0.25rem', fontSize: '0.9rem' }}>{u.body}</div>}
                    {u.stories?.length > 0 && (
                        <div style={{ fontSize: '0.8rem', color: '#9ca3af', marginTop: '0.4rem' }}>
                            Covers: {u.stories.map(s => <div key={s.id}><span style={{ color: '#6b7280' }}>#{s.id}</span> {s.headline}</div>)}
                        </div>
                    )}
                </div>
            ))}
            {cursor != null && (
                <button className="load-more-btn" disabled={loading} onClick={() => load(cursor)}>{loading ? 'Loading…' : 'Load more'}</button>
            )}
        </div>
    );
}

// New / edit form for one update. Only changed fields are sent; the server whitelists them.
// dirtyRef.current is true while the form differs from what it opened with (unsaved-edits prompt).
function FrontUpdateForm({ api, eventId, update, onSaved, onDeleted, onCancel, dirtyRef }) {
    const isNew = !update;
    const initDate = isNew ? frontsToday() : frontsLocalDate(update.happened_at);
    const initIds = isNew ? [] : (update.stories || []).map(s => String(s.id));
    const [initForm] = useState(() => ({
        headline: update?.headline || '', body: update?.body || '', date: initDate,
        significance: update?.significance || 'minor', approval_state: update?.approval_state || 'approved', stories: initIds.join(', ')
    }));
    const [form, setForm] = useState(initForm);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const set = (k, v) => setForm(p => ({ ...p, [k]: v }));

    // Story numbers compare as a sorted set, so "2, 1" after "1, 2" is not an edit.
    const idKey = (s) => JSON.stringify([...new Set(s.split(/[\s,]+/).map(x => x.replace(/^#/, '')).filter(Boolean))].sort());
    const dirty = Object.keys(initForm).some(k => k === 'stories' ? idKey(form[k]) !== idKey(initForm[k]) : form[k] !== initForm[k]);
    useEffect(() => { dirtyRef.current = dirty; }, [dirty, dirtyRef]);
    useEffect(() => () => { dirtyRef.current = false; }, [dirtyRef]);

    const save = async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!form.headline.trim()) { setError('Write a headline.'); return; }
        if (!form.date) { setError('Pick the date it happened.'); return; }
        const ids = [...new Set(form.stories.split(/[\s,]+/).map(x => x.replace(/^#/, '')).filter(Boolean))];
        if (ids.some(x => !/^\d+$/.test(x))) { setError('Stories: numbers only, separated by commas (for example 17254, 17260).'); return; }
        const fields = {};
        if (isNew || form.headline.trim() !== update.headline) fields.headline = form.headline;
        if (isNew || form.body.trim() !== (update.body || '')) fields.body = form.body;
        // noon UTC: the same calendar day in every US time zone
        if (isNew || form.date !== initDate) fields.happened_at = `${form.date}T12:00:00Z`;
        if (isNew || form.significance !== update.significance) fields.significance = form.significance;
        if (!isNew && form.approval_state !== update.approval_state) fields.approval_state = form.approval_state;
        const storiesChanged = ids.length !== initIds.length || ids.some(x => !initIds.includes(x));
        if (!isNew && !Object.keys(fields).length && !storiesChanged) { onCancel(); return; }
        setBusy(true);
        setError(null);
        try {
            const res = await api({ action: 'save_update', event_id: eventId, update_id: update?.id ?? null, fields, ...(storiesChanged ? { story_ids: ids.map(Number) } : {}) });
            onSaved(res, isNew);
        } catch (err) {
            setError(err.message);
            setBusy(false);
        }
    };

    const del = async () => {
        if (busy) return;
        if (!confirm(`Delete this update?\n\n"${update.headline}"\n\nIt disappears from the front's page for good. To keep it but take it off the page, set it to Hidden instead.`)) return;
        setBusy(true);
        setError(null);
        try {
            onDeleted(await api({ action: 'delete_update', event_id: eventId, update_id: update.id }));
        } catch (err) {
            setError(err.message);
            setBusy(false);
        }
    };

    const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0 1rem' };
    return (
        <form onSubmit={save} style={{ border: '1px solid #3b82f6', borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', background: 'rgba(30,58,138,0.15)' }}>
            <h4 style={{ margin: '0 0 0.75rem', color: '#e5e7eb' }}>{isNew ? 'New update' : 'Edit update'}</h4>
            {error && <div className="error-banner"><strong>Error:</strong> {error}</div>}
            <div className="form-group">
                <label className="form-label">Headline</label>
                <input className="form-input" value={form.headline} maxLength={300} onChange={e => set('headline', e.target.value)} placeholder="Judge blocks the order nationwide" />
            </div>
            <div className="form-group">
                <label className="form-label">What happened (optional)</label>
                <textarea className="form-textarea" rows={4} value={form.body} maxLength={5000} onChange={e => set('body', e.target.value)} />
            </div>
            <div style={grid}>
                <div className="form-group">
                    <label className="form-label">Date it happened</label>
                    <input type="date" className="form-input" value={form.date} max={frontsToday()} onChange={e => set('date', e.target.value)} />
                </div>
                <div className="form-group">
                    <label className="form-label">Importance</label>
                    <select className="form-select" value={form.significance} onChange={e => set('significance', e.target.value)}>
                        <option value="major">Major (a turning point)</option>
                        <option value="minor">Minor (a routine step)</option>
                    </select>
                </div>
                {!isNew && (
                    <div className="form-group">
                        <label className="form-label">On the front's page?</label>
                        <select className="form-select" value={form.approval_state} onChange={e => set('approval_state', e.target.value)}>
                            {update.approval_state === 'pending' && <option value="pending">Waiting for review (not shown)</option>}
                            <option value="approved">Shown</option>
                            <option value="rejected">Hidden</option>
                        </select>
                    </div>
                )}
            </div>
            <div className="form-group">
                <label className="form-label">Stories it covers (optional)</label>
                <input className="form-input" inputMode="numeric" value={form.stories} onChange={e => set('stories', e.target.value)} placeholder="Story numbers, e.g. 17254, 17260" />
                <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '4px' }}>Only stories already on this front. A story can belong to one update; linking it here takes it off any other.</div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add update' : 'Save update'}</button>
                <button type="button" className="judge-row-btn" disabled={busy} onClick={onCancel} style={{ background: '#374151', color: '#e5e7eb' }}>Cancel</button>
                {!isNew && <button type="button" className="judge-row-btn" disabled={busy} onClick={del} style={{ background: '#7f1d1d', color: '#fee2e2', marginLeft: 'auto' }}>Delete</button>}
            </div>
        </form>
    );
}
