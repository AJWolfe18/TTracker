import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { frontsFmtDate, PIN_LABELS, PIN_SOURCE_LABELS, frontsFmtDay, frontsBox } from './frontsShared.jsx';

// Every Tracker pin across stories, executive orders, Supreme Court cases and pardons
// (tracker_pin, ADO-547 AC6), with a finder to pin any item by its id. Pins that can do
// nothing (closed / combined / unpublished items, ADO-554 design note) are flagged red.
export function FrontsPins({ api }) {
    const [pins, setPins] = useState([]);
    const [truncated, setTruncated] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [busy, setBusy] = useState(false);
    const [source, setSource] = useState('stories');
    const [idText, setIdText] = useState('');
    const [found, setFound] = useState(null); // pin_lookup result
    const [note, setNote] = useState('');
    const tokenRef = useRef(0);
    const findTokenRef = useRef(0); // a slow lookup must not replace a newer one (wrong item pinned)

    const load = useCallback(async () => {
        const token = ++tokenRef.current;
        setLoading(true);
        setError(null);
        try {
            const res = await api({ action: 'pins' });
            if (token !== tokenRef.current) return;
            setPins(res.pins || []);
            setTruncated(!!res.truncated);
        } catch (err) {
            if (token === tokenRef.current) setError(err.message);
        } finally {
            if (token === tokenRef.current) setLoading(false);
        }
    }, [api]);

    useEffect(() => { load(); }, [load]);

    const itemName = (src, id) => `${PIN_SOURCE_LABELS[src] || src} #${id}`;

    const find = async (e) => {
        e.preventDefault();
        const token = ++findTokenRef.current;
        setFound(null); setNotice(null); setError(null);
        const id = idText.trim().replace(/^#/, '');
        if (!id) { setError('Enter the id: the # number shown for it in its own tab.'); return; }
        try {
            const res = await api({ action: 'pin_lookup', source, entity_id: id });
            if (token !== findTokenRef.current) return;
            setFound(res);
            setNote(res.pin?.note || '');
        } catch (err) { if (token === findTokenRef.current) setError(err.message); }
    };

    const pinIt = async (pin) => {
        if (!found || busy) return;
        setBusy(true); setError(null); setNotice(null);
        try {
            const res = await api({ action: 'pin_set', source: found.source, entity_id: found.entity_id, pin, note: note.trim() || null });
            const parts = [`${itemName(found.source, found.entity_id)}: ${PIN_LABELS[pin]}.`];
            if (found.source === 'stories' && res.item && !res.dead) parts.push(res.item.main_line ? 'It is on the homepage now.' : 'It is off the homepage now.');
            if (res.reason) parts.push(res.reason);
            if (res.refresh && !res.refresh.ok) parts.push(res.refresh.error);
            setNotice({ kind: res.dead || res.refresh?.ok === false ? 'warn' : 'ok', text: parts.join(' ') });
            setFound(null); setIdText(''); setNote('');
            load();
        } catch (err) { setError(err.message); } finally { setBusy(false); }
    };

    const clear = async (src, id) => {
        if (busy) return;
        if (!confirm(`Clear the pin on ${itemName(src, id)}? The automatic homepage rule decides again.`)) return;
        setBusy(true); setError(null); setNotice(null);
        try {
            const res = await api({ action: 'pin_clear', source: src, entity_id: String(id) });
            const parts = [res.removed ? `Cleared. ${itemName(src, id)} follows the automatic homepage rule again.` : 'That pin was already gone.'];
            if (src === 'stories' && res.item) parts.push(res.item.main_line ? 'It is on the homepage now.' : 'It is off the homepage now.');
            if (res.refresh && !res.refresh.ok) parts.push(res.refresh.error);
            setNotice({ kind: res.refresh?.ok === false ? 'warn' : 'ok', text: parts.join(' ') });
            if (found && found.source === src && String(found.entity_id) === String(id)) setFound(null);
            load();
        } catch (err) { setError(err.message); } finally { setBusy(false); }
    };

    // dead pins first (they need a look), then newest first as the server sent them
    const sorted = useMemo(() => [...pins].sort((a, b) => (b.dead ? 1 : 0) - (a.dead ? 1 : 0)), [pins]);
    const deadCount = pins.filter(p => p.dead).length;
    const curPin = found?.pin?.pin || null;
    const btn = { background: '#374151', color: '#e5e7eb' };

    return (
        <>
            <div style={{ ...frontsBox('info'), borderRadius: '6px', padding: '0.75rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', lineHeight: '1.5' }}>
                The homepage (the Tracker's main line) picks items automatically. A pin overrides that for one item: <strong style={{ color: '#e5e7eb' }}>{PIN_LABELS.force_show}</strong> puts it on, <strong style={{ color: '#e5e7eb' }}>{PIN_LABELS.force_hide}</strong> keeps it off. Either way it stays in the full record. Changes reach the homepage at once.
                {' '}A pin cannot bring back a story that is closed, combined into another, or not published yet; pins like that do nothing and are flagged red.
            </div>

            <h4 style={{ margin: '0 0 0.5rem', color: '#e5e7eb' }}>Pin something</h4>
            <form className="stories-toolbar" onSubmit={find}>
                <select className="stories-select" value={source} onChange={e => { findTokenRef.current++; setSource(e.target.value); setFound(null); }} style={{ padding: '6px 10px' }} aria-label="What to pin">
                    {Object.entries(PIN_SOURCE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <input className="stories-search" style={{ maxWidth: '220px' }} placeholder="Its id (#)" value={idText} onChange={e => { findTokenRef.current++; setIdText(e.target.value); setFound(null); }} />
                <button type="submit" className="judge-row-btn" style={btn}>Find</button>
            </form>
            {found && (
                <div style={{ ...frontsBox('info'), borderRadius: '6px', padding: '0.6rem 0.9rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
                    <div><span style={{ color: '#6b7280' }}>{itemName(found.source, found.entity_id)}</span> {found.item ? (found.item.title || '(no title)') : <em>no longer exists</em>}</div>
                    {found.item && (
                        <div style={{ fontSize: '0.8rem', color: '#9ca3af', marginTop: '2px' }}>
                            {frontsFmtDay(found.item.date)}{found.item.alarm != null ? ` · alarm ${found.item.alarm}` : ''}
                            {found.source === 'stories' && !found.show.dead ? (found.item.main_line ? ' · on the homepage now' : ' · not on the homepage now') : ''}
                        </div>
                    )}
                    <div style={{ marginTop: '0.35rem' }}>Now: <strong>{curPin ? PIN_LABELS[curPin] : 'automatic (no pin)'}</strong></div>
                    {found.show.dead && <div style={{ color: '#fbbf24', marginTop: '0.35rem' }}>{found.show.reason} A pin here would do nothing.</div>}
                    {found.item && (
                        <>
                            <input className="form-input" style={{ marginTop: '0.5rem' }} maxLength={300} placeholder="Why? (optional, only admins see this)" value={note} onChange={e => setNote(e.target.value)} />
                            <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <button className="judge-row-btn" disabled={busy} onClick={() => pinIt('force_show')} style={{ background: '#065f46', color: '#d1fae5' }}>
                                    {curPin === 'force_show' ? 'Save note' : PIN_LABELS.force_show}
                                </button>
                                <button className="judge-row-btn" disabled={busy} onClick={() => pinIt('force_hide')} style={{ background: '#7f1d1d', color: '#fee2e2' }}>
                                    {curPin === 'force_hide' ? 'Save note' : PIN_LABELS.force_hide}
                                </button>
                                {curPin && <button className="judge-row-btn" disabled={busy} onClick={() => clear(found.source, found.entity_id)} style={btn}>Clear pin</button>}
                            </div>
                        </>
                    )}
                    {!found.item && curPin && (
                        <div style={{ marginTop: '0.5rem' }}><button className="judge-row-btn" disabled={busy} onClick={() => clear(found.source, found.entity_id)} style={btn}>Clear pin</button></div>
                    )}
                </div>
            )}

            {notice && <div style={{ ...frontsBox(notice.kind), borderRadius: '6px', padding: '0.5rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', wordBreak: 'break-word' }}>{notice.text}</div>}
            {error && <div className="error-banner"><strong>Error:</strong> {error}</div>}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', margin: '1.25rem 0 0.5rem' }}>
                <h4 style={{ margin: 0, color: '#e5e7eb' }}>
                    Current pins{pins.length ? ` (${pins.length})` : ''}
                    {deadCount > 0 && <span style={{ color: '#f87171', fontWeight: 400, fontSize: '0.85rem' }}> · {deadCount} {deadCount === 1 ? 'does' : 'do'} nothing</span>}
                </h4>
                <button className="judge-row-btn" disabled={loading} onClick={load} style={btn}>{loading ? '…' : '↻ Reload'}</button>
            </div>
            {truncated && <div style={{ ...frontsBox('warn'), borderRadius: '6px', padding: '0.5rem 1rem', marginBottom: '0.75rem', fontSize: '0.85rem' }}>Showing the newest 1000 pins only; the homepage also reads only the newest 1000.</div>}
            {loading && !pins.length ? (
                <div className="loading"><div className="spinner"></div>Loading…</div>
            ) : pins.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: '#6b7280' }}>No pins. The homepage is fully automatic.</div>
            ) : (
                <div style={{ overflowX: 'auto' }}>
                    <table className="mobile-stack" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                        <thead>
                            <tr style={{ textAlign: 'left', borderBottom: '1px solid #374151' }}>
                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Item</th>
                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Pin</th>
                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Check</th>
                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Changed</th>
                                <th style={{ padding: '0.5rem', color: '#9ca3af' }}></th>
                            </tr>
                        </thead>
                        <tbody>
                            {sorted.map(p => (
                                <tr key={`${p.source}:${p.entity_id}`} style={{ borderBottom: '1px solid #1f2937', background: p.dead ? 'rgba(127,29,29,0.18)' : 'transparent' }}>
                                    <td className="cell-wide" style={{ padding: '0.5rem', color: '#e5e7eb' }}>
                                        <span style={{ color: '#6b7280' }}>{itemName(p.source, p.entity_id)}</span> {p.item ? (p.item.title || '(no title)') : <em style={{ color: '#9ca3af' }}>no longer exists</em>}
                                        {p.note && <div style={{ fontSize: '0.75rem', color: '#9ca3af', marginTop: '2px' }}>Why: {p.note}</div>}
                                    </td>
                                    <td data-label="Pin" style={{ padding: '0.5rem', whiteSpace: 'nowrap', fontWeight: 600, color: p.pin === 'force_show' ? '#4ade80' : '#f87171' }}>{PIN_LABELS[p.pin] || p.pin}</td>
                                    <td data-label="Check" style={{ padding: '0.5rem', color: p.dead ? '#f87171' : '#9ca3af' }}>
                                        {p.dead ? <><strong>Does nothing.</strong> {p.reason}</> : (p.reason || <span style={{ color: '#4ade80' }}>Working</span>)}
                                    </td>
                                    <td data-label="Changed" style={{ padding: '0.5rem', color: '#9ca3af', whiteSpace: 'nowrap' }}>{frontsFmtDate(p.updated_at)}</td>
                                    <td className="cell-actions" style={{ padding: '0.5rem' }}>
                                        <button className="judge-row-btn" disabled={busy} onClick={() => clear(p.source, p.entity_id)} style={btn}>Clear</button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </>
    );
}
// ===================== end Fronts tab =====================
