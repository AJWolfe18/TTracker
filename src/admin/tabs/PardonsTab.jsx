import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
    CONNECTION_TYPE_LABELS, CRIME_CATEGORY_LABELS, CORRUPTION_LEVELS, CORRUPTION_LEVEL_MAP, PARDON_CLEMENCY_TYPES,
    PARDON_STATUS_OPTIONS, PARDON_RECIPIENT_TYPES, PARDON_POST_STATUS, PARDON_RESEARCH_STATUS, CONNECTION_TYPE_KEYS,
    PARDON_ALLOWED_FIELDS,
} from '../shared/contentOptions.js';
import { useToast, UndoToast } from '../shared/toast.jsx';

// Edit Pardon Modal Component
function EditPardonModal({ pardon, onClose, onSave, onRefresh, supabase, password }) {
    const h = React.createElement;
    const [formData, setFormData] = useState(() => ({
        // Identity
        recipient_name: pardon?.recipient_name || '',
        nickname: pardon?.nickname || '',
        photo_url: pardon?.photo_url || '',
        recipient_type: pardon?.recipient_type || '',
        recipient_count: pardon?.recipient_count ?? '',
        recipient_criteria: pardon?.recipient_criteria || '',
        // Pardon & Crime
        pardon_date: pardon?.pardon_date || '',
        clemency_type: pardon?.clemency_type || '',
        status: pardon?.status || '',
        case_number: pardon?.case_number || '',
        crime_description: pardon?.crime_description || '',
        crime_category: pardon?.crime_category || '',
        original_sentence: pardon?.original_sentence || '',
        conviction_date: pardon?.conviction_date || '',
        // Trump Connection
        primary_connection_type: pardon?.primary_connection_type || '',
        secondary_connection_types: pardon?.secondary_connection_types || [],
        corruption_level: pardon?.corruption_level ?? '',
        corruption_reasoning: pardon?.corruption_reasoning || '',
        trump_connection_detail: pardon?.trump_connection_detail || '',
        donation_amount_usd: pardon?.donation_amount_usd ?? '',
        // AI Content
        summary_neutral: pardon?.summary_neutral || '',
        summary_spicy: pardon?.summary_spicy || '',
        why_it_matters: pardon?.why_it_matters || '',
        pattern_analysis: pardon?.pattern_analysis || '',
        // Admin & Sources
        research_status: pardon?.research_status || '',
        needs_review: pardon?.needs_review ?? false,
        is_public: pardon?.is_public ?? false,
        post_pardon_status: pardon?.post_pardon_status || '',
        post_pardon_notes: pardon?.post_pardon_notes || '',
        primary_source_url: pardon?.primary_source_url || '',
        // JSONB
        source_urls: JSON.stringify(pardon?.source_urls || [], null, 2),
        receipts_timeline: JSON.stringify(pardon?.receipts_timeline || [], null, 2),
        pardon_advocates: JSON.stringify(pardon?.pardon_advocates || [], null, 2),
    }));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const [isConflict, setIsConflict] = useState(false);
    const [jsonErrors, setJsonErrors] = useState({});
    const [openSections, setOpenSections] = useState({ identity: true, pardon_crime: true, trump_connection: false, ai_content: false, admin_sources: false });

    const originalUpdatedAt = pardon?.updated_at;

    // Escape key closes modal
    useEffect(() => {
        const handler = (e) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [onClose]);

    const handleChange = (field, value) => {
        if (field === 'recipient_type' && value !== 'group') {
            setFormData(prev => ({ ...prev, [field]: value, recipient_count: '', recipient_criteria: '' }));
        } else {
            setFormData(prev => ({ ...prev, [field]: value }));
        }
    };

    const toggleSection = (section) => {
        setOpenSections(prev => ({ ...prev, [section]: !prev[section] }));
    };

    const toggleSecondaryConnection = (type) => {
        setFormData(prev => {
            const current = prev.secondary_connection_types || [];
            const next = current.includes(type) ? current.filter(t => t !== type) : [...current, type];
            return { ...prev, secondary_connection_types: next };
        });
    };

    // JSONB field change with validation
    const handleJsonChange = (field, value) => {
        setFormData(prev => ({ ...prev, [field]: value }));
        if (value.trim() === '' || value.trim() === '[]') {
            setJsonErrors(prev => ({ ...prev, [field]: null }));
            return;
        }
        try {
            const parsed = JSON.parse(value);
            if (!Array.isArray(parsed)) {
                setJsonErrors(prev => ({ ...prev, [field]: 'Must be a JSON array' }));
            } else {
                setJsonErrors(prev => ({ ...prev, [field]: null }));
            }
        } catch (e) {
            setJsonErrors(prev => ({ ...prev, [field]: 'Invalid JSON: ' + e.message }));
        }
    };

    // Auto-format JSON on blur
    const handleJsonBlur = (field) => {
        const value = formData[field];
        if (!value || value.trim() === '') return;
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) {
                setFormData(prev => ({ ...prev, [field]: JSON.stringify(parsed, null, 2) }));
            }
        } catch (_) { /* leave as-is if invalid */ }
    };

    const hasJsonErrors = Object.values(jsonErrors).some(e => e);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (hasJsonErrors) return;

        // Validate pardons_group_fields_chk constraint
        const rt = formData.recipient_type;
        if (rt === 'group') {
            const count = formData.recipient_count === '' ? null : parseInt(formData.recipient_count, 10);
            const criteria = (formData.recipient_criteria || '').trim();
            if (!count || count <= 0 || !criteria) {
                setError('Group pardons require both Recipient Count (>0) and Recipient Criteria.');
                return;
            }
        } else if (rt === 'person' || rt === 'organization') {
            const count = formData.recipient_count === '' ? null : parseInt(formData.recipient_count, 10);
            const criteria = (formData.recipient_criteria || '').trim();
            if (count !== null || criteria) {
                setError('Person and organization pardons cannot have Recipient Count or Recipient Criteria. Clear those fields first.');
                return;
            }
        }

        setSaving(true);
        setError(null);

        try {
            const updates = {};

            // Text fields
            const textFields = ['recipient_name', 'nickname', 'recipient_criteria', 'case_number', 'crime_description', 'original_sentence', 'corruption_reasoning', 'trump_connection_detail', 'post_pardon_notes', 'summary_neutral', 'summary_spicy', 'why_it_matters', 'pattern_analysis'];
            for (const f of textFields) {
                const newVal = formData[f] || null;
                const oldVal = pardon[f] || null;
                if (newVal !== oldVal) updates[f] = newVal;
            }

            // URL fields
            for (const f of ['photo_url', 'primary_source_url']) {
                const newVal = formData[f] || null;
                const oldVal = pardon[f] || null;
                if (newVal !== oldVal) updates[f] = newVal;
            }

            // Enum fields (string)
            for (const f of ['clemency_type', 'status', 'recipient_type', 'crime_category', 'primary_connection_type', 'research_status', 'post_pardon_status']) {
                const newVal = formData[f] || null;
                const oldVal = pardon[f] || null;
                if (newVal !== oldVal) updates[f] = newVal;
            }

            // Date fields
            for (const f of ['pardon_date', 'conviction_date']) {
                const newVal = formData[f] || null;
                const oldVal = pardon[f] || null;
                if (newVal !== oldVal) updates[f] = newVal;
            }

            // Boolean fields
            for (const f of ['is_public', 'needs_review']) {
                if (formData[f] !== (pardon[f] ?? false)) updates[f] = formData[f];
            }

            // Integer: corruption_level
            const newCorruption = formData.corruption_level === '' ? null : parseInt(formData.corruption_level, 10);
            const oldCorruption = pardon.corruption_level ?? null;
            if (newCorruption !== oldCorruption) updates.corruption_level = newCorruption;

            // Integer: recipient_count
            const newCount = formData.recipient_count === '' ? null : parseInt(formData.recipient_count, 10);
            const oldCount = pardon.recipient_count ?? null;
            if (newCount !== oldCount) updates.recipient_count = newCount;

            // Numeric: donation_amount_usd
            const newDonation = formData.donation_amount_usd === '' ? null : parseFloat(formData.donation_amount_usd);
            const oldDonation = pardon.donation_amount_usd ?? null;
            if (newDonation !== oldDonation) updates.donation_amount_usd = newDonation;

            // text[]: secondary_connection_types (compare sorted)
            const newSCT = [...(formData.secondary_connection_types || [])].sort();
            const oldSCT = [...(pardon.secondary_connection_types || [])].sort();
            if (JSON.stringify(newSCT) !== JSON.stringify(oldSCT)) updates.secondary_connection_types = formData.secondary_connection_types;

            // JSONB fields
            for (const f of ['source_urls', 'receipts_timeline', 'pardon_advocates']) {
                const rawText = formData[f];
                const newParsed = (!rawText || rawText.trim() === '' || rawText.trim() === '[]') ? [] : JSON.parse(rawText);
                const oldVal = pardon[f] || [];
                if (JSON.stringify(newParsed) !== JSON.stringify(oldVal)) updates[f] = newParsed;
            }

            // Filter to ALLOWED_FIELDS only
            const filteredUpdates = {};
            for (const key of Object.keys(updates)) {
                if (PARDON_ALLOWED_FIELDS.includes(key)) filteredUpdates[key] = updates[key];
            }

            if (Object.keys(filteredUpdates).length === 0) {
                onClose();
                return;
            }

            const { data, error: fnError } = await supabase.functions.invoke(
                'admin-update-pardon',
                {
                    headers: { 'x-admin-password': password },
                    body: {
                        pardon_id: pardon.id,
                        updates: filteredUpdates,
                        original_updated_at: originalUpdatedAt
                    }
                }
            );

            if (fnError) {
                let body = data;
                try {
                    if (!body && fnError.context) body = await fnError.context.json();
                } catch (_) {}
                if (body?.conflict) {
                    setIsConflict(true);
                    setError(body.error || 'Record was modified by another process. Close and refresh to get the latest data.');
                    setSaving(false);
                    return;
                }
                throw new Error(body?.error || fnError.message || 'Update failed');
            }
            if (data?.error) throw new Error(data.error);

            const changedFields = data.changed_fields || {};
            const firstChangedField = Object.keys(changedFields)[0];

            onSave(data.pardon, firstChangedField ? {
                entityType: 'pardon',
                entityId: String(pardon.id),
                fieldName: firstChangedField,
                oldValue: changedFields[firstChangedField]?.old
            } : null);
        } catch (err) {
            console.error('Save error:', err);
            setError(err.message || 'Failed to save changes');
        } finally {
            setSaving(false);
        }
    };

    // Helper: section header
    const sectionHeader = (key, label) =>
        h('div', { className: 'form-section-header', onClick: () => toggleSection(key) },
            h('h4', null, label),
            h('span', { className: 'form-section-arrow' + (openSections[key] ? ' open' : '') }, '\u25B6')
        );

    // Helper: label with optional red asterisk (indicates field is displayed on public site)
    const fieldLabel = (label, used) =>
        used ? h('label', { className: 'form-label' }, label, h('span', { style: { color: '#ef4444', marginLeft: '3px' } }, '*')) : h('label', { className: 'form-label' }, label);

    // Helper: text input field
    const textField = (field, label, opts = {}) =>
        h('div', { className: 'form-group' },
            fieldLabel(label, opts.used),
            h('input', {
                type: opts.type || 'text',
                className: 'form-input',
                value: formData[field],
                onChange: (ev) => handleChange(field, ev.target.value),
                placeholder: opts.placeholder || '',
                ...opts.inputProps
            })
        );

    // Helper: select field
    const selectField = (field, label, options, used) =>
        h('div', { className: 'form-group' },
            fieldLabel(label, used),
            h('select', {
                className: 'form-select',
                value: formData[field],
                onChange: (ev) => handleChange(field, ev.target.value)
            },
                h('option', { value: '' }, 'Not set'),
                options.map(opt =>
                    h('option', { key: opt.value, value: opt.value }, opt.label)
                )
            )
        );

    // Helper: textarea field
    const textareaField = (field, label, rows = 3, used = false) =>
        h('div', { className: 'form-group' },
            fieldLabel(label, used),
            h('textarea', {
                className: 'form-textarea',
                value: formData[field],
                onChange: (ev) => handleChange(field, ev.target.value),
                rows
            })
        );

    // Helper: JSONB textarea
    const jsonField = (field, label, rows = 4, used = false) =>
        h('div', { className: 'form-group' },
            fieldLabel(label, used),
            h('textarea', {
                className: 'form-textarea' + (jsonErrors[field] ? ' json-error' : ''),
                value: formData[field],
                onChange: (ev) => handleJsonChange(field, ev.target.value),
                onBlur: () => handleJsonBlur(field),
                rows
            }),
            jsonErrors[field] && h('div', { className: 'json-error-msg' }, jsonErrors[field])
        );

    // Helper: boolean checkbox
    const boolField = (field, label, used = false) =>
        h('div', { className: 'form-group', style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('input', {
                type: 'checkbox',
                checked: formData[field],
                onChange: (ev) => handleChange(field, ev.target.checked),
                style: { accentColor: '#3b82f6', width: '16px', height: '16px' }
            }),
            used
                ? h('label', { className: 'form-label', style: { marginBottom: 0 } }, label, h('span', { style: { color: '#ef4444', marginLeft: '3px' } }, '*'))
                : h('label', { className: 'form-label', style: { marginBottom: 0 } }, label)
        );

    return h('div', { className: 'modal-overlay' },
        h('div', { className: 'modal-content' },
            h('div', { className: 'modal-header' },
                h('h3', { className: 'modal-title' }, 'Edit Pardon #' + pardon.id + (pardon.recipient_name ? ' - ' + pardon.recipient_name : '')),
                h('button', { className: 'modal-close', onClick: onClose }, '\u00D7')
            ),
            h('form', { onSubmit: handleSubmit },
                h('div', { className: 'modal-body' },
                    // Error banner
                    error && h('div', { className: 'error-banner', style: { marginBottom: '16px' } },
                        error,
                        isConflict && h('button', {
                            type: 'button',
                            className: 'btn-primary',
                            style: { marginLeft: '12px', padding: '4px 12px', fontSize: '13px' },
                            onClick: () => { onRefresh && onRefresh(); onClose(); }
                        }, 'Close & Refresh')
                    ),

                    // Section 1: Identity (open)
                    sectionHeader('identity', 'Identity'),
                    openSections.identity && h('div', null,
                        textField('recipient_name', 'Recipient Name', { used: true }),
                        h('div', { className: 'form-row' },
                            textField('nickname', 'Nickname', { used: true }),
                            selectField('recipient_type', 'Recipient Type', PARDON_RECIPIENT_TYPES, true)
                        ),
                        h('div', { className: 'form-row' },
                            formData.recipient_type === 'group' && textField('recipient_count', 'Recipient Count', { type: 'number', inputProps: { min: 1 }, used: true }),
                            textField('photo_url', 'Photo URL', { type: 'url' })
                        ),
                        formData.recipient_type === 'group' && textField('recipient_criteria', 'Recipient Criteria', { used: true })
                    ),

                    // Section 2: Pardon & Crime (open)
                    sectionHeader('pardon_crime', 'Pardon & Crime'),
                    openSections.pardon_crime && h('div', null,
                        h('div', { className: 'form-row' },
                            textField('pardon_date', 'Pardon Date', { type: 'date', used: true }),
                            selectField('clemency_type', 'Clemency Type', PARDON_CLEMENCY_TYPES, true)
                        ),
                        h('div', { className: 'form-row' },
                            selectField('status', 'Status', PARDON_STATUS_OPTIONS, true),
                            selectField('crime_category', 'Crime Category', Object.entries(CRIME_CATEGORY_LABELS).map(([v, l]) => ({ value: v, label: l })), true)
                        ),
                        textareaField('crime_description', 'Crime Description', 3, true),
                        h('div', { className: 'form-row' },
                            textField('case_number', 'Case Number'),
                            textField('conviction_date', 'Conviction Date', { type: 'date' })
                        ),
                        textField('original_sentence', 'Original Sentence', { used: true })
                    ),

                    // Section 3: Trump Connection (collapsed)
                    sectionHeader('trump_connection', 'Trump Connection'),
                    openSections.trump_connection && h('div', null,
                        h('div', { className: 'form-row' },
                            selectField('primary_connection_type', 'Primary Connection', Object.entries(CONNECTION_TYPE_LABELS).map(([v, l]) => ({ value: v, label: l })), true),
                            selectField('corruption_level', 'Corruption Level', CORRUPTION_LEVELS.map(l => ({ value: String(l.value), label: l.value + ' - ' + l.label })), true)
                        ),
                        h('div', { className: 'form-group' },
                            h('label', { className: 'form-label' }, 'Secondary Connection Types'),
                            h('div', { className: 'form-checkbox-row' },
                                CONNECTION_TYPE_KEYS.map(type =>
                                    h('label', { key: type, className: 'form-checkbox' + (formData.secondary_connection_types.includes(type) ? ' checked' : '') },
                                        h('input', {
                                            type: 'checkbox',
                                            checked: formData.secondary_connection_types.includes(type),
                                            onChange: () => toggleSecondaryConnection(type)
                                        }),
                                        CONNECTION_TYPE_LABELS[type]
                                    )
                                )
                            )
                        ),
                        textareaField('corruption_reasoning', 'Corruption Reasoning', 3),
                        textareaField('trump_connection_detail', 'Trump Connection Detail', 3, true),
                        textField('donation_amount_usd', 'Donation Amount (USD)', { type: 'number', inputProps: { min: 0, step: '0.01' }, used: true })
                    ),

                    // Section 4: AI Content (collapsed)
                    sectionHeader('ai_content', 'AI Content'),
                    openSections.ai_content && h('div', null,
                        textareaField('summary_neutral', 'Summary (Neutral)', 4),
                        textareaField('summary_spicy', 'Summary (Spicy)', 4, true),
                        textareaField('why_it_matters', 'Why It Matters', 3, true),
                        textareaField('pattern_analysis', 'Pattern Analysis', 3, true)
                    ),

                    // Section 5: Admin & Sources (collapsed)
                    sectionHeader('admin_sources', 'Admin & Sources'),
                    openSections.admin_sources && h('div', null,
                        h('div', { className: 'form-row' },
                            selectField('research_status', 'Research Status', PARDON_RESEARCH_STATUS, true),
                            selectField('post_pardon_status', 'Post-Pardon Status', PARDON_POST_STATUS)
                        ),
                        h('div', { style: { display: 'flex', gap: '24px', marginBottom: '16px' } },
                            boolField('is_public', 'Published', true),
                            boolField('needs_review', 'Needs Review', true)
                        ),
                        textareaField('post_pardon_notes', 'Post-Pardon Notes', 2, true),
                        textField('primary_source_url', 'Primary Source URL', { type: 'url', used: true }),
                        jsonField('source_urls', 'Source URLs (JSON array of URL strings)', 3),
                        jsonField('receipts_timeline', 'Receipts Timeline (JSON array of objects)', 5, true),
                        jsonField('pardon_advocates', 'Pardon Advocates (JSON array)', 4)
                    )
                ),
                h('div', { className: 'modal-footer' },
                    h('button', { type: 'button', className: 'btn-secondary', onClick: onClose, disabled: saving }, 'Cancel'),
                    h('button', { type: 'submit', className: 'btn-primary', disabled: saving || isConflict || hasJsonErrors },
                        saving ? 'Saving...' : 'Save Changes'
                    )
                )
            )
        )
    );
}

// PardonsTab Component
export function PardonsTab({ password, supabase }) {
    const [pardons, setPardons] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState(null);
    const [cursor, setCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);

    // Sub-tab: '' = All, 'false' = Drafts, 'true' = Published
    const [isPublicFilter, setIsPublicFilter] = useState('');

    // Filters
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [crimeCategoryFilter, setCrimeCategoryFilter] = useState('');
    const [connectionTypeFilter, setConnectionTypeFilter] = useState('');
    const [corruptionLevelFilter, setCorruptionLevelFilter] = useState('');
    const [researchStatusFilter, setResearchStatusFilter] = useState('');
    const [enrichmentFilter, setEnrichmentFilter] = useState('');
    const [needsReviewFilter, setNeedsReviewFilter] = useState('');
    const [sortBy, setSortBy] = useState('pardon_date');
    const [sortDir, setSortDir] = useState('desc');

    // Edit / Enrich / Undo state
    const [editingPardon, setEditingPardon] = useState(null);
    const [enrichingIds, setEnrichingIds] = useState(new Set());
    const enrichSnapshotsRef = useRef({}); // { pardonId: originalEnrichedAt }
    const [undoInfo, setUndoInfo] = useState(null);

    // Request token for race control
    const fetchTokenRef = useRef(0);

    // Toast context
    const toast = useToast();

    // Debounce search input (300ms)
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(search);
        }, 300);
        return () => clearTimeout(timer);
    }, [search]);

    // Poll enriching pardons until enriched_at changes (or 2 min timeout)
    const hasEnriching = enrichingIds.size > 0;
    const enrichingIdsRef = useRef(enrichingIds);
    enrichingIdsRef.current = enrichingIds;
    useEffect(() => {
        if (!hasEnriching) return;
        const interval = setInterval(async () => {
            try {
                const ids = [...enrichingIdsRef.current];
                for (const id of ids) {
                    const { data } = await supabase.functions.invoke('admin-pardons', {
                        headers: { 'x-admin-password': password },
                        body: { search: String(id), limit: 1 }
                    });
                    const fresh = data?.pardons?.find(p => p.id === id);
                    if (!fresh) continue;
                    const oldEnrichedAt = enrichSnapshotsRef.current[id];
                    if (fresh.enriched_at && fresh.enriched_at !== oldEnrichedAt) {
                        toast?.addToast(`Pardon #${id} enrichment complete`, 'success');
                        delete enrichSnapshotsRef.current[id];
                        setEnrichingIds(prev => { const s = new Set(prev); s.delete(id); return s; });
                        setPardons(prev => prev.map(p => p.id === id ? { ...p, ...fresh } : p));
                    }
                }
            } catch (_) { /* silently ignore polling errors */ }
        }, 15000);
        // 2 min timeout: clear all enriching states
        const timeout = setTimeout(() => {
            enrichSnapshotsRef.current = {};
            setEnrichingIds(new Set());
        }, 120000);
        return () => { clearInterval(interval); clearTimeout(timeout); };
    }, [enrichingIds.size]);

    // Fetch pardons from edge function
    const fetchPardons = useCallback(async (loadMore = false, nextCursor = null) => {
        const token = ++fetchTokenRef.current;

        if (loadMore) {
            setLoadingMore(true);
        } else {
            setLoading(true);
        }
        setError(null);

        try {
            const reqBody = { limit: 25, sortBy, sortDir };
            if (debouncedSearch) reqBody.search = debouncedSearch;
            if (isPublicFilter !== '') reqBody.isPublic = isPublicFilter;
            if (crimeCategoryFilter) reqBody.crimeCategory = crimeCategoryFilter;
            if (connectionTypeFilter) reqBody.connectionType = connectionTypeFilter;
            if (corruptionLevelFilter) reqBody.corruptionLevel = corruptionLevelFilter;
            if (researchStatusFilter) reqBody.researchStatus = researchStatusFilter;
            if (enrichmentFilter) reqBody.enrichment = enrichmentFilter;
            if (needsReviewFilter !== '') reqBody.needsReview = needsReviewFilter;
            if (nextCursor) reqBody.cursor = nextCursor;

            const { data, error: fnError } = await supabase.functions.invoke(
                'admin-pardons',
                {
                    headers: { 'x-admin-password': password },
                    body: reqBody
                }
            );

            if (fnError) throw new Error(fnError.message || 'Failed to fetch pardons');

            // Stale response check
            if (token !== fetchTokenRef.current) return;

            if (loadMore) {
                setPardons(prev => [...prev, ...(data.pardons || [])]);
            } else {
                setPardons(data.pardons || []);
            }

            setCursor(data.pagination?.next_cursor || null);
            setHasMore(data.pagination?.has_more || false);
        } catch (err) {
            if (token !== fetchTokenRef.current) return;
            console.error('Pardons fetch error:', err);
            setError(err.message);
        } finally {
            if (token === fetchTokenRef.current) {
                setLoading(false);
                setLoadingMore(false);
            }
        }
    }, [supabase, password, debouncedSearch, isPublicFilter, crimeCategoryFilter, connectionTypeFilter, corruptionLevelFilter, researchStatusFilter, enrichmentFilter, needsReviewFilter, sortBy, sortDir]);

    // Re-fetch when filters change
    useEffect(() => {
        setCursor(null);
        fetchPardons(false, null);
    }, [fetchPardons, debouncedSearch, isPublicFilter, crimeCategoryFilter, connectionTypeFilter, corruptionLevelFilter, researchStatusFilter, enrichmentFilter, needsReviewFilter, sortBy, sortDir]);

    // Load more handler with guard
    const handleLoadMore = () => {
        if (hasMore && !loadingMore) {
            fetchPardons(true, cursor);
        }
    };

    // Format date for display
    const formatDate = (d) => {
        if (!d) return '-';
        const date = new Date(d + (d.includes('T') ? '' : 'T00:00:00'));
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    };

    // Get corruption badge
    const getCorruptionBadge = (level) => {
        const info = CORRUPTION_LEVEL_MAP[level];
        if (!info) return { class: 'badge-archived', label: '-' };
        return { class: info.badgeClass, label: `${level} - ${info.label}` };
    };

    // Get research status badge
    const getResearchBadge = (status) => {
        if (status === 'complete') return { class: 'badge-active', label: 'Complete' };
        if (status === 'in_progress') return { class: 'badge-pending', label: 'In Progress' };
        return { class: 'badge-archived', label: 'Pending' };
    };

    // Get published badge
    const getPublishedBadge = (isPublic) => {
        return isPublic
            ? { class: 'badge-active', label: 'Published' }
            : { class: 'badge-pending', label: 'Draft' };
    };

    // Get enrichment badge
    const getEnrichmentBadge = (enrichedAt) => {
        return enrichedAt
            ? { class: 'badge-active', label: 'Enriched' }
            : { class: 'badge-archived', label: 'Not Enriched' };
    };

    // Handle edit button click
    const handleEdit = (pardon) => {
        setEditingPardon(pardon);
    };

    // Handle save from edit modal
    const handleSaveEdit = (updatedPardon, undoData) => {
        setPardons(prev => prev.map(p => p.id === updatedPardon.id ? { ...p, ...updatedPardon } : p));
        setEditingPardon(null);
        if (undoData) {
            setUndoInfo(undoData);
        } else {
            toast?.addToast('Pardon updated successfully', 'success');
        }
    };

    // Handle undo action
    const handleUndo = async () => {
        if (!undoInfo) return;
        try {
            // ADO-525: the RPC is service_role only now; the edge function checks the admin password
            const { data, error: fnError } = await supabase.functions.invoke('admin-undo', {
                headers: { 'x-admin-password': password },
                body: { entity_type: undoInfo.entityType, entity_id: String(undoInfo.entityId) }
            });
            if (fnError) {
                let body = data;
                try { if (!body && fnError.context) body = await fnError.context.json(); } catch (_) {}
                throw new Error(body?.error || fnError.message || 'Undo failed');
            }
            if (!data?.success) throw new Error(data?.error || 'Undo failed');
            toast?.addToast(`Restored ${data.field.replace(/_/g, ' ')}`, 'success');
            setUndoInfo(null);
            // Refresh list to get correct updated_at for continued locking
            fetchPardons(false, null);
        } catch (err) {
            console.error('Undo error:', err);
            toast?.addToast(err.message || 'Failed to undo', 'error');
        }
    };

    // Handle re-enrichment
    const handleReEnrich = async (pardon) => {
        if (enrichingIds.has(pardon.id)) return;
        enrichSnapshotsRef.current[pardon.id] = pardon.enriched_at || null;
        setEnrichingIds(prev => new Set([...prev, pardon.id]));
        try {
            const { data, error: fnError } = await supabase.functions.invoke(
                'trigger-enrichment',
                {
                    headers: { 'x-admin-password': password },
                    body: { entity_type: 'pardon', entity_id: pardon.id }
                }
            );
            if (fnError) {
                let detail = fnError.message;
                try {
                    const body = fnError.context ? await fnError.context.json() : data;
                    if (body?.error) detail = body.error;
                } catch (_) {}
                throw new Error(detail || 'Failed to trigger re-enrichment');
            }
            if (data?.error) throw new Error(data.error);
            // ADO-553: re-enrich = reset for the Claude agent's next daily run (no GPT cost).
            // Completion is hours away, so clear the spinner now instead of polling for it.
            toast?.addToast('Pardon reset and unpublished — Claude agent re-enriches and republishes on its next daily run', 'success');
            delete enrichSnapshotsRef.current[pardon.id];
            setEnrichingIds(prev => {
                const s = new Set(prev);
                s.delete(pardon.id);
                return s;
            });
        } catch (err) {
            console.error('Re-enrichment error:', err);
            toast?.addToast(err.message || 'Failed to trigger re-enrichment', 'error');
            // Only clear on error
            delete enrichSnapshotsRef.current[pardon.id];
            setEnrichingIds(prev => {
                const s = new Set(prev);
                s.delete(pardon.id);
                return s;
            });
        }
    };

    // Handle publish toggle
    const handleTogglePublish = async (pardon) => {
        const newIsPublic = !pardon.is_public;
        // Optimistic update
        setPardons(prev => prev.map(p => p.id === pardon.id ? { ...p, is_public: newIsPublic } : p));
        try {
            const { data, error: fnError } = await supabase.functions.invoke(
                'admin-update-pardon',
                {
                    headers: { 'x-admin-password': password },
                    body: {
                        pardon_id: pardon.id,
                        updates: { is_public: newIsPublic },
                        original_updated_at: pardon.updated_at
                    }
                }
            );
            if (fnError) {
                let body = data;
                try {
                    if (!body && fnError.context) body = await fnError.context.json();
                } catch (_) {}
                throw new Error(body?.error || fnError.message || 'Toggle failed');
            }
            if (data?.error) throw new Error(data.error);
            // Update local row with server-returned updated_at for continued locking
            setPardons(prev => prev.map(p => p.id === pardon.id ? { ...p, ...data.pardon } : p));

            const changedFields = data.changed_fields || {};
            const firstField = Object.keys(changedFields)[0];
            if (firstField) {
                setUndoInfo({
                    entityType: 'pardon',
                    entityId: String(pardon.id),
                    fieldName: firstField,
                    oldValue: changedFields[firstField]?.old
                });
            } else {
                toast?.addToast(newIsPublic ? 'Published' : 'Unpublished', 'success');
            }
        } catch (err) {
            console.error('Toggle publish error:', err);
            // Revert optimistic update
            setPardons(prev => prev.map(p => p.id === pardon.id ? { ...p, is_public: pardon.is_public } : p));
            toast?.addToast(err.message || 'Failed to toggle publish', 'error');
        }
    };

    // Approve & Publish: atomically clears needs_review and sets is_public=true.
    // Required for flagged rows — a plain publish would be reverted by the DB trigger.
    const handleApproveAndPublish = async (pardon) => {
        setPardons(prev => prev.map(p => p.id === pardon.id ? { ...p, is_public: true, needs_review: false } : p));
        try {
            const { data, error: fnError } = await supabase.functions.invoke(
                'admin-update-pardon',
                {
                    headers: { 'x-admin-password': password },
                    body: {
                        pardon_id: pardon.id,
                        updates: { is_public: true, needs_review: false },
                        original_updated_at: pardon.updated_at
                    }
                }
            );
            if (fnError) {
                let body = data;
                try { if (!body && fnError.context) body = await fnError.context.json(); } catch (_) {}
                throw new Error(body?.error || fnError.message || 'Approve failed');
            }
            if (data?.error) throw new Error(data.error);
            setPardons(prev => prev.map(p => p.id === pardon.id ? { ...p, ...data.pardon } : p));
            toast?.addToast('Approved & Published', 'success');
        } catch (err) {
            console.error('Approve & publish error:', err);
            setPardons(prev => prev.map(p => p.id === pardon.id ? { ...p, is_public: pardon.is_public, needs_review: pardon.needs_review } : p));
            toast?.addToast(err.message || 'Failed to approve', 'error');
        }
    };

    const subTabs = [
        { value: '', label: 'All' },
        { value: 'false', label: 'Drafts' },
        { value: 'true', label: 'Published' },
    ];

    return (
        <div>
            {/* Sub-tabs: All / Drafts / Published */}
            <div style={{ display: 'flex', gap: '4px', marginBottom: '16px' }}>
                {subTabs.map(tab => (
                    <button
                        key={tab.value}
                        className={`tab-btn ${isPublicFilter === tab.value ? 'active' : ''}`}
                        onClick={() => setIsPublicFilter(tab.value)}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* Toolbar: Search + Filters */}
            <div className="stories-toolbar">
                <input
                    type="text"
                    className="stories-search"
                    placeholder="Search by name or ID..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
                <select
                    className="stories-select"
                    value={crimeCategoryFilter}
                    onChange={(e) => setCrimeCategoryFilter(e.target.value)}
                >
                    <option value="">All Crime Categories</option>
                    {Object.entries(CRIME_CATEGORY_LABELS).map(([val, label]) =>
                        <option key={val} value={val}>{label}</option>
                    )}
                </select>
                <select
                    className="stories-select"
                    value={connectionTypeFilter}
                    onChange={(e) => setConnectionTypeFilter(e.target.value)}
                >
                    <option value="">All Connections</option>
                    {Object.entries(CONNECTION_TYPE_LABELS).map(([val, label]) =>
                        <option key={val} value={val}>{label}</option>
                    )}
                </select>
                <select
                    className="stories-select"
                    value={corruptionLevelFilter}
                    onChange={(e) => setCorruptionLevelFilter(e.target.value)}
                >
                    <option value="">All Corruption Levels</option>
                    {CORRUPTION_LEVELS.map(l =>
                        <option key={l.value} value={l.value}>{l.value} - {l.label}</option>
                    )}
                </select>
                <select
                    className="stories-select"
                    value={researchStatusFilter}
                    onChange={(e) => setResearchStatusFilter(e.target.value)}
                >
                    <option value="">All Research Status</option>
                    <option value="complete">Complete</option>
                    <option value="in_progress">In Progress</option>
                    <option value="pending">Pending</option>
                </select>
                <select
                    className="stories-select"
                    value={enrichmentFilter}
                    onChange={(e) => setEnrichmentFilter(e.target.value)}
                >
                    <option value="">All Enrichment</option>
                    <option value="enriched">Enriched</option>
                    <option value="pending">Not Enriched</option>
                </select>
                <select
                    className="stories-select"
                    value={needsReviewFilter}
                    onChange={(e) => setNeedsReviewFilter(e.target.value)}
                >
                    <option value="">All Review Status</option>
                    <option value="true">Needs Review</option>
                    <option value="false">Cleared</option>
                </select>
                <select
                    className="stories-select"
                    value={`${sortBy}-${sortDir}`}
                    onChange={(e) => {
                        const val = e.target.value;
                        const lastDash = val.lastIndexOf('-');
                        setSortBy(val.substring(0, lastDash));
                        setSortDir(val.substring(lastDash + 1));
                    }}
                >
                    <option value="pardon_date-desc">Date (Newest)</option>
                    <option value="pardon_date-asc">Date (Oldest)</option>
                    <option value="corruption_level-desc">Corruption (High-Low)</option>
                    <option value="corruption_level-asc">Corruption (Low-High)</option>
                    <option value="name-asc">Name (A-Z)</option>
                    <option value="name-desc">Name (Z-A)</option>
                    <option value="id-desc">ID (Newest)</option>
                    <option value="id-asc">ID (Oldest)</option>
                </select>
            </div>

            {error && (
                <div className="error-banner">
                    <strong>Error:</strong> {error}
                </div>
            )}

            {loading ? (
                <div className="loading">
                    <div className="spinner"></div>
                    Loading pardons...
                </div>
            ) : (
                <div className="card">
                    <div className="card-header">
                        <h2 className="card-title">Pardons</h2>
                        <span className="stories-count">
                            Showing {pardons.length} pardons
                            {hasMore && ' (more available)'}
                        </span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table className="stories-table">
                            <thead>
                                <tr>
                                    <th>ID</th>
                                    <th>Name</th>
                                    <th>Date</th>
                                    <th>Clemency</th>
                                    <th>Corruption</th>
                                    <th>Connection</th>
                                    <th>Category</th>
                                    <th>Published</th>
                                    <th>Research</th>
                                    <th>Enriched</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pardons.length === 0 && (
                                    <tr>
                                        <td colSpan={11} style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                                            No pardons found matching your filters.
                                        </td>
                                    </tr>
                                )}
                                {pardons.map(pardon => {
                                    const corruptBadge = getCorruptionBadge(pardon.corruption_level);
                                    const pubBadge = getPublishedBadge(pardon.is_public);
                                    const resBadge = getResearchBadge(pardon.research_status);
                                    const enrBadge = getEnrichmentBadge(pardon.enriched_at);

                                    return (
                                        <tr key={pardon.id}>
                                            <td style={{ color: '#64748b', fontSize: '13px' }}>{pardon.id}</td>
                                            <td style={{ maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#e2e8f0' }} title={pardon.recipient_name}>
                                                {pardon.recipient_name || '(Unknown)'}
                                            </td>
                                            <td style={{ color: '#94a3b8', fontSize: '13px', whiteSpace: 'nowrap' }}>
                                                {formatDate(pardon.pardon_date)}
                                            </td>
                                            <td style={{ color: '#94a3b8', fontSize: '13px', whiteSpace: 'nowrap' }}>
                                                {pardon.clemency_type || '-'}
                                            </td>
                                            <td>
                                                <span className={`badge ${corruptBadge.class}`}>{corruptBadge.label}</span>
                                            </td>
                                            <td style={{ color: '#94a3b8', fontSize: '13px', whiteSpace: 'nowrap' }}>
                                                {CONNECTION_TYPE_LABELS[pardon.primary_connection_type] || pardon.primary_connection_type || '-'}
                                            </td>
                                            <td style={{ color: '#94a3b8', fontSize: '13px', whiteSpace: 'nowrap' }}>
                                                {CRIME_CATEGORY_LABELS[pardon.crime_category] || pardon.crime_category || '-'}
                                            </td>
                                            <td>
                                                <span className={`badge ${pubBadge.class}`}>{pubBadge.label}</span>
                                            </td>
                                            <td>
                                                <span className={`badge ${resBadge.class}`}>{resBadge.label}</span>
                                            </td>
                                            <td>
                                                <span className={`badge ${enrBadge.class}`}>{enrBadge.label}</span>
                                            </td>
                                            <td>
                                                <div className="row-actions">
                                                    <button className="btn-icon" onClick={() => handleEdit(pardon)} title="Edit">
                                                        ✏️ Edit
                                                    </button>
                                                    <button
                                                        className={`btn-icon${enrichingIds.has(pardon.id) ? ' enriching' : ''}`}
                                                        onClick={() => handleReEnrich(pardon)}
                                                        disabled={enrichingIds.has(pardon.id)}
                                                        title="Re-enrich"
                                                    >
                                                        {enrichingIds.has(pardon.id)
                                                            ? <><span className="spinner-sm"></span> Enriching</>
                                                            : '🤖 Enrich'
                                                        }
                                                    </button>
                                                    {pardon.needs_review && !pardon.is_public ? (
                                                        <button className="btn-icon" onClick={() => handleApproveAndPublish(pardon)} title="Clear review flag and publish" style={{color: '#16a34a'}}>
                                                            ✅ Approve & Publish
                                                        </button>
                                                    ) : (
                                                        <button className="btn-icon" onClick={() => handleTogglePublish(pardon)} title={pardon.is_public ? 'Unpublish' : 'Publish'}>
                                                            {pardon.is_public ? '📤 Unpublish' : '📥 Publish'}
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {hasMore && (
                        <div style={{ padding: '0 20px 20px' }}>
                            <button
                                className="load-more-btn"
                                onClick={handleLoadMore}
                                disabled={loadingMore}
                            >
                                {loadingMore ? 'Loading...' : 'Load More'}
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Edit Pardon Modal */}
            {editingPardon && (
                <EditPardonModal
                    pardon={editingPardon}
                    onClose={() => setEditingPardon(null)}
                    onSave={handleSaveEdit}
                    onRefresh={() => fetchPardons(false, null)}
                    supabase={supabase}
                    password={password}
                />
            )}

            {/* Undo Toast */}
            {undoInfo && (
                <div className="toast-container">
                    <UndoToast
                        entityType={undoInfo.entityType}
                        entityId={undoInfo.entityId}
                        fieldName={undoInfo.fieldName}
                        oldValue={undoInfo.oldValue}
                        onUndo={handleUndo}
                        onDismiss={() => setUndoInfo(null)}
                    />
                </div>
            )}
        </div>
    );
}
