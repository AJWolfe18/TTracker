import { useState, useCallback, useRef } from 'react';

// ===================== Fronts tab (ADO-547) =====================
// Run fronts without SQL: list + edit fronts, tune the keyword sweep and the assignment agent,
// file / move / remove stories (one at a time or in bulk), and the unassigned pool.
// All reads and writes go through the password-gated admin-fronts edge function (service_role);
// every write there refreshes the Tracker main line (refresh_tracker_derived).
export const FRONT_TIER_LABELS = { flagship: 'Primary (flagship)', major: 'Active (major)', standard: 'Watch (standard)' };
export const FRONT_PUBLISH_LABELS = { draft: 'Draft', review: 'In review', published: 'Live' };
export const FRONT_LIFECYCLE_LABELS = { open: 'Still open', dormant: 'Quiet (set by the daily job)', resolved: 'Resolved' };
export const FRONT_EMPTY_FORM = {
    name: '', slug: '', dek: '', alarm_level: '3', tier: 'standard', lifecycle: 'open', publish_state: 'draft', started_at: '',
    sweep_pattern: '', sweep_coword: '', sweep_priority: '100', sweep_summary: false, agent_pattern: '', agent_definition: ''
};
// Preview window choices; admin_preview_front_rule (migration 134) accepts 1-90 days.
export const FRONT_PREVIEW_DAYS = [30, 60, 90];
// The daily fronts agent runs at 14:00 UTC for a few minutes; the window has margin.
// In Central time that is 9:00 AM in summer and 8:00 AM in winter, so the copy is computed.
export const frontsAgentRunCT = (minute = 0) => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 14, minute))
        .toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
};
export const frontsInAgentWindow = () => {
    const d = new Date();
    const m = d.getUTCHours() * 60 + d.getUTCMinutes();
    return m >= 13 * 60 + 55 && m <= 14 * 60 + 20;
};
export const frontsFmtDate = (iso) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
export const frontsAgo = (iso) => {
    if (!iso) return '—';
    const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 60) return mins < 1 ? 'just now' : `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
};
const frontsAlarmClass = (lvl) => lvl >= 5 ? 'badge-critical' : lvl === 4 ? 'badge-severe' : lvl === 3 ? 'badge-moderate' : lvl === 2 ? 'badge-minor' : 'badge-closed';
export const frontsSlugify = (s) => s.toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
// Tracker pins (tracker_pin, ADO-554): the values stay internal; Josh sees "homepage" words.
export const PIN_LABELS = { force_show: 'Always show on homepage', force_hide: 'Never show on homepage' };
export const PIN_SOURCE_LABELS = { stories: 'Story', eos: 'Executive order', scotus: 'Supreme Court case', pardons: 'Pardon' };
// Updates on a front (event_updates): 'pending' only exists for AI drafts.
export const UPDATE_STATE_LABELS = { approved: 'Shown', rejected: 'Hidden', pending: 'Waiting for review' };
export const frontsToday = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local
export const frontsLocalDate = (iso) => iso ? new Date(iso).toLocaleDateString('en-CA') : '';
// DATE columns (EO date, pardon_date) parse as UTC midnight and would show a day early in US time.
export const frontsFmtDay = (d) => frontsFmtDate(d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00Z` : d);
export const frontsBox = (kind) => ({
    ok: { background: '#064e3b', border: '1px solid #10b981', color: '#d1fae5' },
    warn: { background: '#422006', border: '1px solid #b45309', color: '#fde68a' },
    info: { background: '#111827', border: '1px solid #374151', color: '#d1d5db' }
}[kind] || {});

// One call shape for every action; a non-2xx body's message reaches the admin.
export function useFrontsApi(password, supabase) {
    return useCallback(async (body) => {
        const { data, error: fnError } = await supabase.functions.invoke('admin-fronts', {
            headers: { 'x-admin-password': password },
            body
        });
        if (fnError) {
            let errBody = null;
            try { if (fnError.context) errBody = await fnError.context.json(); } catch (_) {}
            const reasons = { front_not_found: 'that front no longer exists - refresh the list', story_not_found: 'no story with that number', update_not_found: 'that update no longer exists - reload the list', item_not_found: 'nothing with that id' };
            const err = new Error(errBody?.error || reasons[errBody?.reason] || errBody?.reason || fnError.message || 'Request failed');
            err.body = errBody;
            throw err;
        }
        return data;
    }, [password, supabase]);
}

// Plain-language summary of an assign/unassign result list.
export function frontsSummarize(res, frontName, frontsById, mode) {
    const results = res?.results || [];
    const by = (s) => results.filter(r => r.status === s);
    const parts = [];
    if (mode === 'unassign') {
        const removed = by('removed');
        if (removed.length) parts.push(`Removed ${removed.length} from ${frontName}.`);
        if (by('not_on_front').length) parts.push(`${by('not_on_front').length} were not on it any more.`);
        const back = removed.filter(r => r.sweep_would_refile).length;
        if (back) parts.push(`${back} ${back === 1 ? 'matches' : 'match'} a keyword rule, so the automatic sweep may file ${back === 1 ? 'it' : 'them'} again (on whichever front has that rule).`);
        const agentBack = removed.filter(r => r.agent_may_refile && !r.sweep_would_refile).length;
        if (agentBack) parts.push(`${agentBack} ${agentBack === 1 ? 'matches' : 'match'} an assignment-agent pattern, so the daily agent will look at ${agentBack === 1 ? 'it' : 'them'} again.`);
        if (back || agentBack) parts.push('Removing does not stop that. To keep a story off a front, move it to the right front instead, or tighten the rule.');
    } else {
        if (by('assigned').length) parts.push(`Filed ${by('assigned').length} on ${frontName}.`);
        if (by('moved').length) parts.push(`Moved ${by('moved').length} to ${frontName}.`);
        if (by('already_on_front').length) parts.push(`${by('already_on_front').length} were already there.`);
        const other = by('on_other_front');
        if (other.length) {
            const names = {};
            other.forEach(r => { const n = frontsById[r.from_event_id]?.name || `front #${r.from_event_id}`; names[n] = (names[n] || 0) + 1; });
            parts.push(`${other.length} ${other.length === 1 ? 'is' : 'are'} already on another front (${Object.entries(names).map(([n, c]) => `${n}: ${c}`).join(', ')}); nothing changed for ${other.length === 1 ? 'it' : 'them'}.`);
        }
        const gone = by('no_longer_on_front').length;
        if (gone) parts.push(`Skipped ${gone} ${gone === 1 ? 'story' : 'stories'} with no current front. Use File to assign ${gone === 1 ? 'it' : 'them'} to a front.`);
        if (by('story_not_found').length) parts.push(`${by('story_not_found').length} not found.`);
        if (by('story_not_active').length) parts.push(`${by('story_not_active').length} skipped (merged or closed stories can't be filed).`);
    }
    if (res?.refresh && !res.refresh.ok) parts.push(res.refresh.error);
    return parts.join(' ') || 'Nothing changed.';
}

// Checkbox story list shared by the unassigned pool and a front's member list.
// onPin(story, 'force_show' | 'force_hide' | null) adds the homepage menu to each row.
export function FrontsStoryRows({ stories, selected, onToggle, onToggleAll, showAdded, frontsById, onPin, pinBusyId }) {
    const allOn = stories.length > 0 && stories.every(s => selected.has(s.id));
    return (
        <div style={{ overflowX: 'auto' }}>
            {/* The header checkbox is hidden on phones (stacked rows), so select-all is also a button. */}
            <button className="judge-row-btn" onClick={() => onToggleAll(!allOn)} style={{ background: '#374151', color: '#e5e7eb', marginBottom: '0.5rem' }}>
                {allOn ? 'Clear selection' : `Select all ${stories.length} shown`}
            </button>
            <table className="mobile-stack" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1px solid #374151' }}>
                        <th style={{ padding: '0.5rem', width: '32px' }}>
                            <input type="checkbox" className="bulk-checkbox" checked={allOn} onChange={() => onToggleAll(!allOn)} title="Select every story on this page" />
                        </th>
                        <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Story</th>
                        <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Alarm</th>
                        <th style={{ padding: '0.5rem', color: '#9ca3af' }}>First seen</th>
                        {showAdded && <th style={{ padding: '0.5rem', color: '#9ca3af' }}>Added</th>}
                    </tr>
                </thead>
                <tbody>
                    {stories.map(s => (
                        <tr key={s.id} style={{ borderBottom: '1px solid #1f2937', background: selected.has(s.id) ? 'rgba(59,130,246,0.08)' : 'transparent' }}>
                            <td style={{ padding: '0.5rem', verticalAlign: 'top' }}>
                                <input type="checkbox" className="bulk-checkbox" checked={selected.has(s.id)} onChange={() => onToggle(s.id)} aria-label={`Select story ${s.id}`} />
                            </td>
                            <td className="cell-wide" style={{ padding: '0.5rem', color: '#e5e7eb' }} onClick={() => onToggle(s.id)}>
                                <span style={{ color: '#6b7280' }}>#{s.id}</span> {s.primary_headline}
                                <div style={{ fontSize: '0.75rem', color: '#9ca3af', marginTop: '2px' }}>
                                    {s.category ? s.category.replace(/_/g, ' ') : 'no category'}
                                    {s.action_label ? ` · ${s.action_label}` : ''}
                                    {s.main_line ? ' · on the homepage (Tracker main line)' : ''}
                                    {s.status && s.status !== 'active' && !s.merged_into_story_id ? ` · ${s.status}` : ''}
                                </div>
                                {s.merged_into_story_id && (
                                    // Should not happen since migration 149: a merge moves the front, and filing a merged story is refused.
                                    <div style={{ fontSize: '0.75rem', color: '#f87171', marginTop: '2px' }}>
                                        Combined into #{s.merged_into_story_id}. Remove this one, then add #{s.merged_into_story_id} with "Add a story by its number".
                                    </div>
                                )}
                                {onPin && (
                                    // stopPropagation: a click on the menu must not tick the row
                                    <div onClick={e => e.stopPropagation()} style={{ marginTop: '4px' }}>
                                        <select className="stories-select" value={s.pin || ''} disabled={pinBusyId === s.id} onChange={e => onPin(s, e.target.value || null)}
                                            aria-label={`Homepage setting for story ${s.id}`}
                                            style={{ padding: '3px 6px', fontSize: '0.75rem', color: s.pin === 'force_show' ? '#4ade80' : s.pin === 'force_hide' ? '#f87171' : undefined }}>
                                            <option value="">Homepage: automatic</option>
                                            <option value="force_show">{PIN_LABELS.force_show}</option>
                                            <option value="force_hide">{PIN_LABELS.force_hide}</option>
                                        </select>
                                        {pinBusyId === s.id && <span style={{ color: '#9ca3af', fontSize: '0.75rem', marginLeft: '0.4rem' }}>saving…</span>}
                                        {pinBusyId !== s.id && s.pin === 'force_show' && (s.pin_dead ?? !s.main_line) && (
                                            // pin_dead/pin_reason come back from pin_set; on a fresh load, a refreshed
                                            // force_show is off the main line only when the story is out of the rule's scope
                                            <div style={{ color: '#f87171', fontSize: '0.75rem', marginTop: '2px' }}>{s.pin_reason || 'This pin does nothing yet: the story is closed, combined into another, or not published yet.'}</div>
                                        )}
                                    </div>
                                )}
                            </td>
                            <td data-label="Alarm" style={{ padding: '0.5rem', whiteSpace: 'nowrap' }}>
                                {s.alarm_level != null ? <span className={`badge ${frontsAlarmClass(s.alarm_level)}`}>{s.alarm_level}</span> : '—'}
                            </td>
                            <td data-label="First seen" style={{ padding: '0.5rem', color: '#d1d5db', whiteSpace: 'nowrap' }}>{frontsFmtDate(s.first_seen_at)}</td>
                            {showAdded && (
                                <td data-label="Added" style={{ padding: '0.5rem', color: '#9ca3af', whiteSpace: 'nowrap' }} title={s.note || ''}>
                                    {frontsFmtDate(s.assigned_at)} · {s.assigned_by === 'human' ? 'by hand' : 'automatic'}{s.reassigned_at ? ` · moved here by hand${s.reassigned_from_event_id && frontsById?.[s.reassigned_from_event_id] ? ` (first on ${frontsById[s.reassigned_from_event_id].name})` : ''}` : ''}
                                </td>
                            )}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

// Bulk action bar: "File / Move N selected to [front]" (+ optional remove).
export function FrontsBulkBar({ count, fronts, excludeId, verb, busy, onApply, onRemove, onClear }) {
    const [target, setTarget] = useState('');
    const options = fronts.filter(f => f.id !== excludeId).slice().sort((a, b) => a.name.localeCompare(b.name));
    if (!count) return null;
    return (
        <div style={{ position: 'sticky', top: 0, zIndex: 5, display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', background: '#1e3a8a', border: '1px solid #3b82f6', borderRadius: '6px', padding: '0.5rem 0.75rem', marginBottom: '0.75rem', color: '#dbeafe', fontSize: '0.9rem' }}>
            <strong>{count} selected</strong>
            <span>{verb} to</span>
            <select className="stories-select" value={target} onChange={e => setTarget(e.target.value)} style={{ padding: '6px 10px', minWidth: '180px' }}>
                <option value="">choose a front…</option>
                {options.map(f => <option key={f.id} value={f.id}>{f.name}{f.publish_state !== 'published' ? ` (${FRONT_PUBLISH_LABELS[f.publish_state]})` : ''}</option>)}
            </select>
            <button className="judge-row-btn" disabled={busy || !target} onClick={() => onApply(Number(target))} style={{ background: '#2563eb', color: '#fff' }}>
                {busy ? '…' : verb}
            </button>
            {onRemove && (
                <button className="judge-row-btn" disabled={busy} onClick={onRemove} style={{ background: '#7f1d1d', color: '#fee2e2' }}>
                    Remove from this front
                </button>
            )}
            <button className="judge-row-btn" disabled={busy} onClick={onClear} style={{ background: '#374151', color: '#e5e7eb' }}>Clear</button>
        </div>
    );
}

// Paged, searchable story list with selection. load(cursor, search) -> { stories, next_cursor }.
export function useFrontsStoryPage(load, deps) {
    const [stories, setStories] = useState([]);
    const [cursor, setCursor] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [selected, setSelected] = useState(() => new Set());
    const [pinsAvailable, setPinsAvailable] = useState(true);
    const tokenRef = useRef(0);
    const searchRef = useRef('');

    const fetchPage = useCallback(async (search, append, fromCursor) => {
        const token = ++tokenRef.current;
        setLoading(true);
        setError(null);
        try {
            // "Load more" keeps the search the first page used, not whatever is typed now
            const q = append ? searchRef.current : search;
            searchRef.current = q;
            const res = await load(append ? fromCursor : null, q);
            if (token !== tokenRef.current) return;
            setStories(prev => append ? [...prev, ...(res.stories || [])] : (res.stories || []));
            setCursor(res.next_cursor ?? null);
            setPinsAvailable(res.pins_available !== false);
            if (!append) setSelected(new Set());
        } catch (err) {
            if (token === tokenRef.current) setError(err.message);
        } finally {
            if (token === tokenRef.current) setLoading(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);

    const toggle = (id) => setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
    const toggleAll = (on) => setSelected(on ? new Set(stories.map(s => s.id)) : new Set());
    const dropIds = (ids) => {
        const gone = new Set(ids);
        setStories(prev => prev.filter(s => !gone.has(s.id)));
        setSelected(prev => { const n = new Set(prev); ids.forEach(i => n.delete(i)); return n; });
    };
    const patchStory = (id, patch) => setStories(prev => prev.map(s => s.id === id ? { ...s, ...patch } : s));
    return { stories, cursor, loading, error, setError, selected, setSelected, fetchPage, toggle, toggleAll, dropIds, patchStory, pinsAvailable };
}
