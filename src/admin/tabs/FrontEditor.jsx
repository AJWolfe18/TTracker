import { useState, useEffect, useRef } from 'react';
import {
    FRONT_TIER_LABELS, FRONT_PUBLISH_LABELS, FRONT_LIFECYCLE_LABELS, FRONT_EMPTY_FORM, FRONT_PREVIEW_DAYS,
    frontsAgentRunCT, frontsInAgentWindow, frontsSlugify, frontsBox,
} from './frontsShared.jsx';
import { FrontUpdates } from './FrontUpdates.jsx';
import { FrontMembers } from './FrontMembers.jsx';

// Pattern input with an on-blur compile check (same ~* the sweep uses).
function FrontsPatternField({ label, hint, value, onChange, error, onBlur }) {
    // One element type for every length (swapping input/textarea mid-typing lost focus).
    const [rows] = useState(() => value.length > 80 ? 3 : 1);
    return (
        <div className="form-group">
            <label className="form-label">{label}</label>
            <textarea className="form-textarea" rows={rows} value={value} onChange={e => onChange(e.target.value.replace(/[\r\n]+/g, ''))} onBlur={onBlur} spellCheck={false} style={{ fontFamily: 'monospace', fontSize: '13px', minHeight: 0, borderColor: error ? '#ef4444' : undefined }} />
            {error ? <div style={{ color: '#f87171', fontSize: '0.8rem', marginTop: '4px' }}>Not a valid pattern: {error}</div>
                : hint ? <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '4px' }}>{hint}</div> : null}
        </div>
    );
}

function FrontsPreview({ result }) {
    if (!result) return null;
    if (result.error) return <div className="error-banner" style={{ marginTop: '0.5rem' }}>{result.error}</div>;
    return (
        <div style={{ ...frontsBox('info'), borderRadius: '6px', padding: '0.6rem 0.9rem', margin: '0.5rem 0 1rem', fontSize: '0.85rem' }}>
            <div style={{ marginBottom: '0.35rem' }}>
                Matches <strong style={{ color: '#e5e7eb' }}>{result.total_matches}</strong> published stories from the last {result.days} days:
                {' '}{result.on_this_front} already on this front, {result.on_other_front} on other fronts, {result.unassigned} on no front.
                <span style={{ color: '#64748b' }}> A rough guide: when two fronts match, the lower priority number wins, and the agent skips stories it already turned down.</span>
            </div>
            {result.samples.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: '1.1rem', color: '#9ca3af' }}>
                    {result.samples.map(s => <li key={s.id}><span style={{ color: '#6b7280' }}>#{s.id}</span> {s.headline}{s.front ? <em> ({s.front})</em> : ''}</li>)}
                </ul>
            )}
        </div>
    );
}

export function FrontEditor({ api, eventId, fronts, frontsById, onSaved, onChanged, onBack, leaveGuardRef, confirmLeave }) {
    const isNew = eventId == null;
    const [loaded, setLoaded] = useState(null); // the row as last read/saved
    const [form, setForm] = useState(FRONT_EMPTY_FORM);
    const [loading, setLoading] = useState(!isNew);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [ruleErrors, setRuleErrors] = useState({});
    const [preview, setPreview] = useState({});
    const [slugTouched, setSlugTouched] = useState(false);
    const [pane, setPane] = useState('settings'); // 'settings' | 'updates'
    const [previewDays, setPreviewDays] = useState(30);
    const formDirtyRef = useRef(false);
    const updateDirtyRef = useRef(false); // an open update form on the Updates pane has edits
    const createdIdRef = useRef(null);

    const toForm = (f) => ({
        name: f.name || '', slug: f.slug || '', dek: f.dek || '', alarm_level: String(f.alarm_level ?? 3), tier: f.tier, lifecycle: f.lifecycle,
        publish_state: f.publish_state, started_at: f.started_at ? f.started_at.slice(0, 10) : '',
        sweep_pattern: f.sweep_pattern || '', sweep_coword: f.sweep_coword || '', sweep_priority: String(f.sweep_priority ?? 100),
        sweep_summary: !!f.sweep_summary, agent_pattern: f.agent_pattern || '', agent_definition: f.agent_definition || ''
    });

    useEffect(() => {
        // a create already returned the saved row; refetching it for the new id could wipe edits typed since
        if (isNew || createdIdRef.current === eventId) return;
        let alive = true;
        (async () => {
            try {
                const res = await api({ action: 'get', event_id: eventId });
                if (!alive) return;
                setLoaded(res.front);
                setForm(toForm(res.front));
            } catch (err) {
                if (alive) setError(err.message);
            } finally {
                if (alive) setLoading(false);
            }
        })();
        return () => { alive = false; };
    }, [api, eventId, isNew]);

    // Unsaved edits: the form against the row as last read/saved (the empty form for a new front).
    // A save resets the form from the server row, so the page is clean again after it (so does a
    // retire, whose confirm says when it throws unsaved edits away).
    const savedForm = loaded ? toForm(loaded) : FRONT_EMPTY_FORM;
    formDirtyRef.current = Object.keys(FRONT_EMPTY_FORM).some(k => form[k] !== savedForm[k]);
    useEffect(() => {
        const check = () => formDirtyRef.current || updateDirtyRef.current;
        leaveGuardRef.current = check;
        return () => { if (leaveGuardRef.current === check) leaveGuardRef.current = null; };
    }, [leaveGuardRef]);

    const set = (k, v) => setForm(prev => {
        const next = { ...prev, [k]: v };
        if (k === 'name' && isNew && !slugTouched) next.slug = frontsSlugify(v);
        return next;
    });

    const checkRule = async (k) => {
        const v = form[k]; // untrimmed: spaces are part of a pattern
        if (!v.trim() || v === (loaded?.[k] || '')) { setRuleErrors(p => ({ ...p, [k]: null })); return; }
        try {
            const res = await api({ action: 'check_pattern', pattern: v });
            setRuleErrors(p => ({ ...p, [k]: res.error || null }));
        } catch (err) {
            setRuleErrors(p => ({ ...p, [k]: null })); // the save re-checks; don't block on a failed check call
        }
    };

    const runPreview = async (kind) => {
        // untrimmed, as saved: spaces are part of a pattern (trim only detects a blank field)
        const pattern = kind === 'agent' ? form.agent_pattern : form.sweep_pattern;
        if (!pattern.trim()) { setPreview(p => ({ ...p, [kind]: { error: 'Enter a pattern first.' } })); return; }
        setPreview(p => ({ ...p, [kind]: { error: null, loading: true, samples: [] } }));
        try {
            const res = await api({ action: 'preview', kind, pattern, coword: form.sweep_coword.trim() ? form.sweep_coword : null, summary: form.sweep_summary, days: previewDays, event_id: eventId });
            setPreview(p => ({ ...p, [kind]: res }));
        } catch (err) {
            setPreview(p => ({ ...p, [kind]: { error: err.message } }));
        }
    };

    // Only changed fields go to the server (all of them for a new front).
    const changedFields = () => {
        const out = {};
        const base = loaded ? toForm(loaded) : null;
        for (const k of Object.keys(FRONT_EMPTY_FORM)) {
            if (!isNew && k === 'slug') continue;
            if (base && base[k] === form[k]) continue;
            let v = form[k];
            if (k === 'alarm_level' || k === 'sweep_priority') v = Number(v);
            else if (k === 'started_at') v = v ? `${v}T00:00:00Z` : null;
            else if (typeof v === 'string') v = v.trim() === '' ? null : v;
            if (isNew && v === null) continue;
            out[k] = v;
        }
        return out;
    };

    const save = async () => {
        const fields = changedFields();
        if (!Object.keys(fields).length) { setNotice({ kind: 'info', text: 'Nothing changed.' }); return; }
        const agentTouched = ['agent_pattern', 'agent_definition', 'publish_state'].some(k => k in fields);
        if (agentTouched && frontsInAgentWindow() && !confirm(`The daily fronts agent is running right now (${frontsAgentRunCT()}-${frontsAgentRunCT(15)} CT). Changing a front's agent rules or Live status mid-run can make that run skip stories for this front. Save anyway? (Waiting until ${frontsAgentRunCT(20)} CT is safer.)`)) return;
        if (fields.publish_state === 'published' && loaded?.publish_state !== 'published' && !confirm(`Make "${form.name}" Live? It appears on the public site, and its stories count toward the Tracker.`)) return;
        setSaving(true);
        setError(null);
        setNotice(null);
        try {
            const res = await api({ action: 'save', event_id: eventId, fields });
            setLoaded(res.front);
            setForm(toForm(res.front));
            setRuleErrors({});
            const warn = [...(res.warnings || []), ...(res.refresh && !res.refresh.ok ? [res.refresh.error] : [])];
            setNotice({ kind: warn.length ? 'warn' : 'ok', text: [res.created ? `Created "${res.front.name}".` : 'Saved.', ...warn].join(' ') });
            if (res.created) createdIdRef.current = res.front.id;
            onSaved(res.front.id);
        } catch (err) {
            if (err.body?.rule_errors) setRuleErrors(err.body.rule_errors);
            setError(err.body?.rule_errors ? 'One of the patterns is not valid (see the red message below). Nothing was saved.' : err.message);
        } finally {
            setSaving(false);
        }
    };

    const retire = async () => {
        if (frontsInAgentWindow() && !confirm(`The daily fronts agent is running right now (${frontsAgentRunCT()}-${frontsAgentRunCT(15)} CT). Retiring a front mid-run can make that run skip stories. Retire anyway? (Waiting until ${frontsAgentRunCT(20)} CT is safer.)`)) return;
        if (!confirm(`Retire "${loaded.name}"?\n\nIt goes back to Draft (off the public site) and its keyword sweep and agent pattern are cleared, so no new stories are filed to it. Its ${frontsById[eventId]?.story_count ?? ''} stories stay on it. You can edit it and make it Live again later.${formDirtyRef.current ? '\n\nYour unsaved changes on this page are thrown away.' : ''}`)) return;
        setSaving(true);
        setError(null);
        setNotice(null);
        try {
            const res = await api({ action: 'retire', event_id: eventId });
            setLoaded(res.front);
            setForm(toForm(res.front));
            const prev = res.previous || {};
            const kept = [
                prev.sweep_pattern && `old keyword pattern: ${prev.sweep_pattern}`,
                prev.sweep_coword && `old required word: ${prev.sweep_coword}${prev.sweep_summary ? ' (also searched summaries)' : ''}`,
                prev.agent_pattern && `old agent pattern: ${prev.agent_pattern}`
            ].filter(Boolean);
            const warn = [...(res.warnings || []), ...(res.refresh && !res.refresh.ok ? [res.refresh.error] : [])];
            setNotice({ kind: warn.length ? 'warn' : 'ok', text: [`Retired.`, kept.length ? `Copy these if you may want them back - ${kept.join(' | ')}` : '', ...warn].filter(Boolean).join(' ') });
            onChanged();
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    };

    if (loading) return <div className="loading"><div className="spinner"></div>Loading…</div>;
    if (!isNew && !loaded) return <div>{error && <div className="error-banner"><strong>Error:</strong> {error}</div>}<button className="judge-row-btn" onClick={onBack}>Back</button></div>;

    const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0 1rem' };
    const section = { borderTop: '1px solid #334155', paddingTop: '1rem', marginTop: '0.5rem' };
    const agentOn = form.publish_state === 'published' && form.agent_pattern.trim() && form.agent_definition.trim();
    // One look-back window for both previews (TEST's newest stories can be older than 30 days).
    const previewRow = { display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' };
    const previewWindow = (
        <select className="stories-select" value={previewDays} onChange={e => setPreviewDays(Number(e.target.value))} aria-label="How far back the preview looks" style={{ padding: '4px 8px', fontSize: '0.85rem' }}>
            {FRONT_PREVIEW_DAYS.map(d => <option key={d} value={d}>last {d} days</option>)}
        </select>
    );

    return (
        <div>
            <button className="judge-row-btn" onClick={onBack} style={{ background: '#374151', color: '#e5e7eb', marginBottom: '1rem' }}>← All fronts</button>
            <h3 style={{ margin: '0 0 1rem', color: '#f8fafc' }}>{isNew ? 'New front' : loaded.name}</h3>
            {!isNew && (
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                    <button className={`tab-btn ${pane === 'settings' ? 'active' : ''}`} onClick={() => pane !== 'settings' && confirmLeave(() => setPane('settings'), updateDirtyRef.current)} style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem' }}>
                        Settings and stories
                    </button>
                    <button className={`tab-btn ${pane === 'updates' ? 'active' : ''}`} onClick={() => setPane('updates')} style={{ padding: '0.25rem 0.75rem', fontSize: '0.85rem' }}>
                        Updates{frontsById[eventId]?.update_count ? ` (${frontsById[eventId].update_count} shown)` : ''}
                    </button>
                </div>
            )}

            {pane === 'updates' && !isNew ? <FrontUpdates api={api} eventId={eventId} front={loaded} onChanged={onChanged} dirtyRef={updateDirtyRef} /> : (<>
            {error && <div className="error-banner"><strong>Error:</strong> {error}</div>}
            {notice && <div style={{ ...frontsBox(notice.kind), borderRadius: '6px', padding: '0.5rem 1rem', marginBottom: '1rem', fontSize: '0.9rem', wordBreak: 'break-word' }}>{notice.text}</div>}

            {/* locked while saving: the save replaces the whole form with the server row, so an
                edit typed mid-request would be lost and the page would look clean */}
            <fieldset disabled={saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <div style={grid}>
                <div className="form-group">
                    <label className="form-label">Name</label>
                    <input className="form-input" value={form.name} onChange={e => set('name', e.target.value)} placeholder="The Epstein Files" />
                </div>
                <div className="form-group">
                    <label className="form-label">Web address name (slug)</label>
                    <input className="form-input" value={form.slug} disabled={!isNew} onChange={e => { setSlugTouched(true); set('slug', e.target.value); }} style={{ opacity: isNew ? 1 : 0.6 }} />
                    <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '4px' }}>{isNew ? 'Lowercase and hyphens. Fixed once created.' : 'Fixed: links and agent records use it.'}</div>
                </div>
            </div>
            <div className="form-group">
                <label className="form-label">Summary (one paragraph, shown on the front's page)</label>
                <textarea className="form-textarea" rows={3} value={form.dek} onChange={e => set('dek', e.target.value)} />
            </div>
            <div style={grid}>
                <div className="form-group">
                    <label className="form-label">Status</label>
                    <select className="form-select" value={form.publish_state} onChange={e => set('publish_state', e.target.value)}>
                        {Object.entries(FRONT_PUBLISH_LABELS).map(([v, l]) => <option key={v} value={v}>{l}{v === 'published' ? ' (on the site)' : ' (hidden)'}</option>)}
                    </select>
                </div>
                <div className="form-group">
                    <label className="form-label">Tier</label>
                    <select className="form-select" value={form.tier} onChange={e => set('tier', e.target.value)}>
                        {Object.entries(FRONT_TIER_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                </div>
                <div className="form-group">
                    <label className="form-label">Alarm (0-5)</label>
                    <select className="form-select" value={form.alarm_level} onChange={e => set('alarm_level', e.target.value)}>
                        {[5, 4, 3, 2, 1, 0].map(n => <option key={n} value={String(n)}>{n}</option>)}
                    </select>
                </div>
                <div className="form-group">
                    <label className="form-label">Still going?</label>
                    <select className="form-select" value={form.lifecycle} onChange={e => set('lifecycle', e.target.value)}>
                        {Object.entries(FRONT_LIFECYCLE_LABELS).filter(([v]) => v !== 'dormant' || form.lifecycle === 'dormant' || loaded?.lifecycle === 'dormant').map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                </div>
                <div className="form-group">
                    <label className="form-label">Started</label>
                    <input type="date" className="form-input" value={form.started_at} onChange={e => set('started_at', e.target.value)} />
                </div>
            </div>

            <div style={section}>
                <h4 style={{ margin: '0 0 0.25rem', color: '#e5e7eb' }}>Keyword sweep (runs every 2 hours)</h4>
                <p style={{ margin: '0 0 0.75rem', color: '#94a3b8', fontSize: '0.85rem' }}>
                    Files any story on no front whose headline matches the pattern. Case does not matter; use | for "or", e.g. <code>(epstein|maxwell)</code>. Leave empty for no sweep. It never moves a story that is already on a front.
                </p>
                <FrontsPatternField label="Headline pattern" value={form.sweep_pattern} onChange={v => set('sweep_pattern', v)} error={ruleErrors.sweep_pattern} onBlur={() => checkRule('sweep_pattern')} />
                <FrontsPatternField label="Required word (optional)" hint="If set, the headline must ALSO match this, e.g. (election|vote|ballot). Stops false hits." value={form.sweep_coword} onChange={v => set('sweep_coword', v)} error={ruleErrors.sweep_coword} onBlur={() => checkRule('sweep_coword')} />
                <div style={grid}>
                    <div className="form-group">
                        <label className="form-label">Priority (lower wins)</label>
                        <input type="number" min="1" max="32767" className="form-input" value={form.sweep_priority} onChange={e => set('sweep_priority', e.target.value)} />
                        <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '4px' }}>When two fronts match one story, the lower number gets it.</div>
                    </div>
                    <div className="form-group">
                        <label className="form-checkbox-row" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '1.6rem', color: '#d1d5db', fontSize: '0.9rem' }}>
                            <input type="checkbox" className="bulk-checkbox" checked={form.sweep_summary} onChange={e => set('sweep_summary', e.target.checked)} />
                            Also search summaries (only when the headline has the required word)
                        </label>
                    </div>
                </div>
                <div style={previewRow}>
                    <button className="judge-row-btn" onClick={() => runPreview('sweep')} disabled={preview.sweep?.loading} style={{ background: '#1e3a8a', color: '#dbeafe' }}>
                        {preview.sweep?.loading ? 'Checking…' : 'Preview matches'}
                    </button>
                    {previewWindow}
                </div>
                <FrontsPreview result={preview.sweep?.loading ? null : preview.sweep} />
            </div>

            <div style={section}>
                <h4 style={{ margin: '0 0 0.25rem', color: '#e5e7eb' }}>Assignment agent (runs daily at {frontsAgentRunCT()} CT)</h4>
                <p style={{ margin: '0 0 0.75rem', color: '#94a3b8', fontSize: '0.85rem' }}>
                    Claude reads stories the sweep missed and decides which front, if any, they belong on. It only considers this front when it is <strong>Live</strong> and has <strong>both</strong> a candidate pattern and a definition.
                    {' '}Currently: <strong style={{ color: agentOn ? '#4ade80' : '#fbbf24' }}>{agentOn ? 'on' : 'off'}</strong>.
                </p>
                <div style={{ ...frontsBox('warn'), borderRadius: '6px', padding: '0.5rem 0.9rem', marginBottom: '0.75rem', fontSize: '0.85rem' }}>
                    Don't save changes here (or retire the front) between {frontsAgentRunCT()} and {frontsAgentRunCT(15)} CT (14:00-14:15 UTC) while the daily agent run is going; it can make that run skip stories for this front.
                </div>
                <FrontsPatternField label="Candidate pattern (headline or summary)" hint="Broader than the sweep on purpose: it only decides which stories the agent looks at." value={form.agent_pattern} onChange={v => set('agent_pattern', v)} error={ruleErrors.agent_pattern} onBlur={() => checkRule('agent_pattern')} />
                <div className="form-group">
                    <label className="form-label">Definition (what belongs on this front and what does not, in plain words)</label>
                    <textarea className="form-textarea" rows={8} value={form.agent_definition} onChange={e => set('agent_definition', e.target.value)} />
                </div>
                <div style={previewRow}>
                    <button className="judge-row-btn" onClick={() => runPreview('agent')} disabled={preview.agent?.loading} style={{ background: '#1e3a8a', color: '#dbeafe' }}>
                        {preview.agent?.loading ? 'Checking…' : 'Preview candidates'}
                    </button>
                    {previewWindow}
                </div>
                <FrontsPreview result={preview.agent?.loading ? null : preview.agent} />
            </div>
            </fieldset>

            <div style={{ ...section, display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : isNew ? 'Create front' : 'Save changes'}</button>
                {!isNew && (loaded.publish_state === 'published' || loaded.sweep_pattern || loaded.agent_pattern) && (
                    <button className="judge-row-btn" onClick={retire} disabled={saving} style={{ background: '#7f1d1d', color: '#fee2e2' }} title="Take it off the site and stop new stories reaching it">Retire front</button>
                )}
            </div>

            {!isNew && <FrontMembers api={api} eventId={eventId} front={loaded} fronts={fronts} frontsById={frontsById} onChanged={onChanged} />}
            </>)}
        </div>
    );
}
