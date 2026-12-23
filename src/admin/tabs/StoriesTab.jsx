import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { STORY_CATEGORIES, ALARM_LEVEL_OPTIONS, ALARM_LEVEL_MAP, STATUS_OPTIONS } from '../shared/storyOptions.js';
import { useToast, UndoToast } from '../shared/toast.jsx';
import { COMBINE_MAX_STORIES, MERGE_RETRY_KINDS } from '../shared/combine.js';
import { CombineStoriesModal } from '../shared/CombineStoriesModal.jsx';

// Edit Story Modal Component
function EditStoryModal({ story, onClose, onSave, onShowUndo, onRefresh, supabase, password }) {
    const [formData, setFormData] = useState({
        primary_headline: story?.primary_headline || '',
        primary_source: story?.primary_source || '',
        primary_source_url: story?.primary_source_url || '',
        primary_actor: story?.primary_actor || '',
        status: story?.status || 'active',
        alarm_level: story?.alarm_level ?? '',
        category: story?.category || '',
        summary_spicy: story?.summary_spicy || ''
    });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const [isConflict, setIsConflict] = useState(false);

    // Capture original last_updated_at for optimistic locking
    const originalLastUpdatedAt = story?.last_updated_at;

    // Escape key closes modal
    useEffect(() => {
        const handler = (e) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [onClose]);

    const handleChange = (field, value) => {
        setFormData(prev => ({ ...prev, [field]: value }));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setSaving(true);
        setError(null);

        try {
            // Prepare update payload - only include changed fields
            const updates = {};
            if (formData.primary_headline !== story.primary_headline) updates.primary_headline = formData.primary_headline;
            if (formData.primary_source !== story.primary_source) updates.primary_source = formData.primary_source;
            if (formData.primary_source_url !== story.primary_source_url) updates.primary_source_url = formData.primary_source_url;
            if (formData.primary_actor !== story.primary_actor) updates.primary_actor = formData.primary_actor || null;
            if (formData.status !== story.status) updates.status = formData.status;
            const newAlarmLevelEdit = formData.alarm_level === '' ? null : parseInt(formData.alarm_level, 10);
            const oldAlarmLevelEdit = story.alarm_level ?? null;
            if (newAlarmLevelEdit !== oldAlarmLevelEdit) updates.alarm_level = newAlarmLevelEdit;
            if (formData.category !== story.category) updates.category = formData.category || null;

            if (formData.summary_spicy !== (story.summary_spicy || '')) updates.summary_spicy = formData.summary_spicy || null;

            if (Object.keys(updates).length === 0) {
                onClose();
                return;
            }

            // Update story via authenticated edge function with optimistic locking
            const { data, error: updateError } = await supabase.functions.invoke(
                'admin-update-story',
                {
                    headers: { 'x-admin-password': password },
                    body: {
                        story_id: story.id,
                        updates,
                        original_last_updated_at: originalLastUpdatedAt
                    }
                }
            );

            if (updateError) {
                // Supabase-js wraps non-2xx as FunctionsHttpError — extract body for conflict check
                let body = data;
                try {
                    if (!body && updateError.context) body = await updateError.context.json();
                } catch (_) {}

                if (body?.conflict) {
                    setIsConflict(true);
                    setError(body.error || 'Record was modified by another process. Close and refresh to get the latest data.');
                    setSaving(false);
                    return;
                }
                throw new Error(body?.error || updateError.message || 'Update failed');
            }
            if (data?.error) throw new Error(data.error);

            // Get the first changed field for undo toast
            const changedFields = data.changed_fields || {};
            const firstChangedField = Object.keys(changedFields)[0];

            onSave(data.story, firstChangedField ? {
                entityType: 'story',
                entityId: String(story.id),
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

    return React.createElement('div', { className: 'modal-overlay' },
        React.createElement('div', { className: 'modal-content' },
            React.createElement('div', { className: 'modal-header' },
                React.createElement('h3', { className: 'modal-title' }, 'Edit Story #' + story.id),
                React.createElement('button', { className: 'modal-close', onClick: onClose }, '×')
            ),
            React.createElement('form', { onSubmit: handleSubmit },
                React.createElement('div', { className: 'modal-body' },
                    error && React.createElement('div', { className: 'error-banner', style: { marginBottom: '16px' } },
                        error,
                        isConflict && React.createElement('button', {
                            type: 'button',
                            className: 'btn-primary',
                            style: { marginLeft: '12px', padding: '4px 12px', fontSize: '13px' },
                            onClick: () => { onRefresh && onRefresh(); onClose(); }
                        }, 'Close & Refresh')
                    ),

                    // Primary Headline
                    React.createElement('div', { className: 'form-group' },
                        React.createElement('label', { className: 'form-label' }, 'Primary Headline'),
                        React.createElement('input', {
                            type: 'text',
                            className: 'form-input',
                            value: formData.primary_headline,
                            onChange: (e) => handleChange('primary_headline', e.target.value),
                            required: true
                        })
                    ),

                    // Source + Source URL
                    React.createElement('div', { className: 'form-row' },
                        React.createElement('div', { className: 'form-group' },
                            React.createElement('label', { className: 'form-label' }, 'Primary Source'),
                            React.createElement('input', {
                                type: 'text',
                                className: 'form-input',
                                value: formData.primary_source,
                                onChange: (e) => handleChange('primary_source', e.target.value)
                            })
                        ),
                        React.createElement('div', { className: 'form-group' },
                            React.createElement('label', { className: 'form-label' }, 'Primary Actor'),
                            React.createElement('input', {
                                type: 'text',
                                className: 'form-input',
                                value: formData.primary_actor,
                                onChange: (e) => handleChange('primary_actor', e.target.value),
                                placeholder: 'Person or organization'
                            })
                        )
                    ),

                    // Source URL
                    React.createElement('div', { className: 'form-group' },
                        React.createElement('label', { className: 'form-label' }, 'Primary Source URL'),
                        React.createElement('input', {
                            type: 'url',
                            className: 'form-input',
                            value: formData.primary_source_url,
                            onChange: (e) => handleChange('primary_source_url', e.target.value)
                        })
                    ),

                    // Status + Severity
                    React.createElement('div', { className: 'form-row' },
                        React.createElement('div', { className: 'form-group' },
                            React.createElement('label', { className: 'form-label' }, 'Status'),
                            React.createElement('select', {
                                className: 'form-select',
                                value: formData.status,
                                onChange: (e) => handleChange('status', e.target.value)
                            },
                                STATUS_OPTIONS.map(opt =>
                                    React.createElement('option', { key: opt.value, value: opt.value }, opt.label)
                                )
                            )
                        ),
                        React.createElement('div', { className: 'form-group' },
                            React.createElement('label', { className: 'form-label' }, 'Alarm Level'),
                            React.createElement('select', {
                                className: 'form-select',
                                value: formData.alarm_level,
                                onChange: (e) => handleChange('alarm_level', e.target.value)
                            },
                                React.createElement('option', { value: '' }, 'Not set'),
                                ALARM_LEVEL_OPTIONS.map(opt =>
                                    React.createElement('option', { key: opt.value, value: opt.value }, opt.label)
                                )
                            )
                        )
                    ),

                    // Category
                    React.createElement('div', { className: 'form-group' },
                        React.createElement('label', { className: 'form-label' }, 'Category'),
                        React.createElement('select', {
                            className: 'form-select',
                            value: formData.category,
                            onChange: (e) => handleChange('category', e.target.value)
                        },
                            React.createElement('option', { value: '' }, 'Not set'),
                            STORY_CATEGORIES.map(opt =>
                                React.createElement('option', { key: opt.value, value: opt.value }, opt.label)
                            )
                        )
                    ),

                    // Summary Spicy
                    React.createElement('div', { className: 'form-group' },
                        React.createElement('label', { className: 'form-label' }, 'Summary (Spicy)'),
                        React.createElement('textarea', {
                            className: 'form-textarea',
                            value: formData.summary_spicy,
                            onChange: (e) => handleChange('summary_spicy', e.target.value),
                            rows: 4,
                            placeholder: 'Editorial, opinionated take on the story...'
                        })
                    )
                ),
                React.createElement('div', { className: 'modal-footer' },
                    React.createElement('button', { type: 'button', className: 'btn-secondary', onClick: onClose, disabled: saving }, 'Cancel'),
                    React.createElement('button', { type: 'submit', className: 'btn-primary', disabled: saving || isConflict },
                        saving ? 'Saving...' : 'Save Changes'
                    )
                )
            )
        )
    );
}

// Stories Tab Component
export function StoriesTab({ password, supabase, onReviewChanged }) {
    const [stories, setStories] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState(null);
    const [cursor, setCursor] = useState(null);
    const [offset, setOffset] = useState(null);
    const [hasMore, setHasMore] = useState(false);

    // Filters
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('active');
    const [enrichmentFilter, setEnrichmentFilter] = useState('enriched');
    const [alarmLevelFilter, setAlarmLevelFilter] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('');
    const [sortBy, setSortBy] = useState('last_updated_at');
    const [sortDir, setSortDir] = useState('desc');

    // Detail expansion
    const [expandedId, setExpandedId] = useState(null);

    // Edit modal state
    const [editingStory, setEditingStory] = useState(null);

    // Re-enrichment state (track which stories are currently enriching)
    const [enrichingIds, setEnrichingIds] = useState(new Set());
    const enrichSnapshotsRef = useRef({}); // { storyId: originalLastEnrichedAt }
    const enrichingIdsRef = useRef(enrichingIds);
    enrichingIdsRef.current = enrichingIds;

    // Toast context
    const toast = useToast();

    // ADO-60 Combine: ticked stories (id -> list row), kept across searches and filter changes
    // so duplicates found under different searches can be combined together.
    const [selected, setSelected] = useState(() => new Map());
    const [combineStories, setCombineStories] = useState(null); // snapshot while the dialog is open

    const toggleSelect = (story) => {
        if (!selected.has(story.id) && selected.size >= COMBINE_MAX_STORIES) {
            toast?.addToast(`You can combine up to ${COMBINE_MAX_STORIES} stories at once.`, 'error');
            return;
        }
        setSelected(prev => {
            const next = new Map(prev);
            if (next.has(story.id)) next.delete(story.id);
            else if (next.size < COMBINE_MAX_STORIES) next.set(story.id, story);
            return next;
        });
    };

    const openCombine = () => {
        if (selected.size < 2) return;
        setCombineStories([...selected.values()]);
    };

    // After the batch: reload the list and Home's Judge count (same refresh the Judge tab does after
    // a merge). Keep the keeper + the stories not done (failed, no reply, not run) ticked so a retry is one
    // click; clear the rest.
    const handleCombineFinished = (keeperId, results) => {
        fetchStories(false, null, null);
        onReviewChanged?.();
        const failedIds = results.filter(r => MERGE_RETRY_KINDS.includes(r.kind)).map(r => r.id); // failed, no reply or not run
        setSelected(prev => {
            const next = new Map();
            if (failedIds.length > 0) {
                for (const id of [keeperId, ...failedIds]) if (prev.has(id)) next.set(id, prev.get(id));
            }
            return next;
        });
        const merged = results.filter(r => r.kind === 'merged').length;
        toast?.addToast(
            `Combine finished: ${merged} merged into #${keeperId}${failedIds.length ? `, ${failedIds.length} not done` : ''}`,
            failedIds.length ? 'error' : 'success'
        );
    };

    // Poll enriching stories until last_enriched_at changes (or 2 min timeout)
    const hasEnriching = enrichingIds.size > 0;
    useEffect(() => {
        if (!hasEnriching) return;
        const interval = setInterval(async () => {
            try {
                const ids = [...enrichingIdsRef.current];
                for (const id of ids) {
                    const { data } = await supabase.functions.invoke('admin-stories', {
                        headers: { 'x-admin-password': password },
                        body: { search: String(id), limit: 1 }
                    });
                    const fresh = data?.stories?.find(s => s.id === id);
                    if (!fresh) continue;
                    const oldEnrichedAt = enrichSnapshotsRef.current[id];
                    if (fresh.last_enriched_at && fresh.last_enriched_at !== oldEnrichedAt) {
                        toast?.addToast(`Story #${id} enrichment complete`, 'success');
                        delete enrichSnapshotsRef.current[id];
                        setEnrichingIds(prev => { const s = new Set(prev); s.delete(id); return s; });
                        setStories(prev => prev.map(s => s.id === id ? { ...s, ...fresh } : s));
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

    // Debounce search input
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(search);
        }, 500);
        return () => clearTimeout(timer);
    }, [search]);

    // Fetch stories from edge function
    const fetchStories = useCallback(async (append = false, pageCursor = null, pageOffset = null) => {
        if (append) {
            setLoadingMore(true);
        } else {
            setLoading(true);
        }
        setError(null);

        try {
            const reqBody = { limit: 25, sortBy, sortDir };
            if (debouncedSearch) reqBody.search = debouncedSearch;
            if (statusFilter) reqBody.status = statusFilter;
            if (enrichmentFilter) reqBody.enrichment = enrichmentFilter;
            if (alarmLevelFilter) reqBody.alarmLevel = alarmLevelFilter;
            if (categoryFilter) reqBody.category = categoryFilter;
            if (pageCursor) reqBody.cursor = pageCursor;
            if (pageOffset != null && pageOffset > 0) reqBody.offset = pageOffset;

            const { data, error: fnError } = await supabase.functions.invoke(
                'admin-stories',
                {
                    headers: { 'x-admin-password': password },
                    body: reqBody
                }
            );

            if (fnError) throw new Error(fnError.message || 'Failed to fetch stories');

            if (append) {
                setStories(prev => [...prev, ...(data.stories || [])]);
            } else {
                setStories(data.stories || []);
            }

            setCursor(data.pagination?.next_cursor || null);
            setOffset(data.pagination?.next_offset || null);
            setHasMore(data.pagination?.has_more || false);
        } catch (err) {
            console.error('Stories fetch error:', err);
            setError(err.message);
        } finally {
            setLoading(false);
            setLoadingMore(false);
        }
    }, [supabase, password, debouncedSearch, statusFilter, enrichmentFilter, alarmLevelFilter, categoryFilter, sortBy, sortDir]);

    // Re-fetch when filters change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => {
        setCursor(null);
        setOffset(null);
        setExpandedId(null);
        fetchStories(false, null, null);
    }, [debouncedSearch, statusFilter, enrichmentFilter, alarmLevelFilter, categoryFilter, sortBy, sortDir]);

    // Poll for enrichment completion when any story is pending
    const hasPendingStories = useMemo(() => stories.some(s => s.enrichment_status === 'pending'), [stories]);
    const storiesRef = useRef(stories);
    storiesRef.current = stories;

    useEffect(() => {
        if (!hasPendingStories) return;

        const interval = setInterval(async () => {
            try {
                // Snapshot pending IDs from latest state at poll time
                const pendingIds = new Set(
                    storiesRef.current.filter(s => s.enrichment_status === 'pending').map(s => s.id)
                );
                if (pendingIds.size === 0) return;

                // Fetch ALL pending stories (not just current view) so we detect completion
                // even if user changed filters while enrichment was running
                const { data } = await supabase.functions.invoke('admin-stories', {
                    headers: { 'x-admin-password': password },
                    body: { limit: 100, enrichment: 'pending', sortBy: 'id', sortDir: 'desc' }
                });

                // Stories still pending according to the server
                const stillPendingIds = new Set((data?.stories || []).map(s => s.id));

                // Any ID we tracked as pending that's NOT in the pending result has transitioned
                for (const id of pendingIds) {
                    if (!stillPendingIds.has(id)) {
                        // Fetch the individual story to find out what it transitioned to
                        const { data: detail } = await supabase.functions.invoke('admin-stories', {
                            headers: { 'x-admin-password': password },
                            body: { search: String(id), limit: 1 }
                        });
                        const fresh = detail?.stories?.find(s => s.id === id);
                        const status = fresh?.enrichment_status || 'enriched';
                        const label = status === 'failed'
                            ? `Story #${id} enrichment failed`
                            : `Story #${id} enrichment complete`;
                        toast?.addToast(label, status === 'failed' ? 'error' : 'success');

                        // Update the story in local state
                        if (fresh) {
                            setStories(prev => prev.map(s => s.id === id ? { ...s, ...fresh } : s));
                        }
                    }
                }

                // Also update any pending stories still in our list with fresh data
                if (data?.stories) {
                    const freshMap = new Map(data.stories.map(s => [s.id, s]));
                    setStories(prev => prev.map(s => freshMap.has(s.id) ? { ...s, ...freshMap.get(s.id) } : s));
                }
            } catch (_) {
                // Silently ignore polling errors
            }
        }, 15000);

        return () => clearInterval(interval);
    }, [hasPendingStories, supabase, password, toast]);

    // Load more handler
    const handleLoadMore = () => {
        if (hasMore) {
            fetchStories(true, cursor, offset);
        }
    };

    // Format date for display
    const formatDate = (iso) => {
        if (!iso) return '-';
        const d = new Date(iso);
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    };

    const formatDateTime = (iso) => {
        if (!iso) return '-';
        const d = new Date(iso);
        return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    };

    // Get enrichment badge
    const getEnrichmentBadge = (story) => {
        if (story.enrichment_failure_count > 0) {
            return { class: 'badge-failed', label: `Failed (${story.enrichment_failure_count})` };
        }
        if (story.enrichment_status === 'pending') {
            return { class: 'badge-pending', label: 'Pending' };
        }
        if (story.last_enriched_at) {
            return { class: 'badge-enriched', label: 'Enriched' };
        }
        return { class: 'badge-pending', label: 'Pending' };
    };

    // Get status badge
    const getStatusBadge = (status) => {
        if (status === 'active') return { class: 'badge-active', label: 'Active' };
        if (status === 'closed') return { class: 'badge-closed', label: 'Closed' };
        if (status === 'archived') return { class: 'badge-archived', label: 'Archived' };
        if (status === 'merged_into') return { class: 'badge-closed', label: 'Merged' };
        return { class: 'badge-closed', label: status || 'Unknown' };
    };

    // Get alarm level badge
    const getAlarmBadge = (level) => {
        if (level === 5) return { class: 'badge-critical', label: 'Dumpster Fire' };
        if (level === 4) return { class: 'badge-severe', label: 'Criminal BS' };
        if (level === 3) return { class: 'badge-moderate', label: 'Deep Swamp' };
        if (level === 2) return { class: 'badge-minor', label: 'Gaslight' };
        if (level === 1) return { class: 'badge-closed', label: 'Accidental Sanity' };
        if (level === 0) return { class: 'badge-closed', label: 'Broken Clock' };
        return { class: 'badge-closed', label: '-' };
    };

    // Format category for display
    const formatCategory = (cat) => {
        if (!cat) return '-';
        const map = {
            corruption_scandals: 'Corruption',
            democracy_elections: 'Democracy',
            policy_legislation: 'Policy',
            justice_legal: 'Justice',
            executive_actions: 'Executive',
            foreign_policy: 'Foreign Policy',
            corporate_financial: 'Corporate',
            civil_liberties: 'Civil Liberties',
            media_disinformation: 'Media',
            epstein_associates: 'Epstein',
            other: 'Other'
        };
        return map[cat] || cat;
    };

    // Toggle detail expansion
    const toggleDetail = (id) => {
        setExpandedId(expandedId === id ? null : id);
    };

    // Handle edit button click
    const handleEdit = (story) => {
        setEditingStory(story);
    };

    // State for undo toast
    const [undoInfo, setUndoInfo] = useState(null);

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

            // Refresh the story in the list
            const storyId = parseInt(undoInfo.entityId, 10);
            setStories(prev => prev.map(s =>
                s.id === storyId
                    ? { ...s, [data.field]: data.restored_value }
                    : s
            ));

            toast?.addToast(`Restored ${data.field.replace(/_/g, ' ')}`, 'success');
            setUndoInfo(null);
        } catch (err) {
            console.error('Undo error:', err);
            toast?.addToast(err.message || 'Failed to undo', 'error');
        }
    };

    // Handle save from edit modal
    const handleSaveEdit = (updatedStory, undoData) => {
        // Update the story in the list
        setStories(prev => prev.map(s => s.id === updatedStory.id ? { ...s, ...updatedStory } : s));
        setEditingStory(null);

        // Show undo toast if there's undo data
        if (undoData) {
            setUndoInfo(undoData);
        } else {
            toast?.addToast('Story updated successfully', 'success');
        }
    };

    // Handle re-enrichment
    const handleReEnrich = async (story) => {
        // Check if already enriching
        if (enrichingIds.has(story.id)) return;

        // Snapshot current enriched_at so polling can detect completion
        enrichSnapshotsRef.current[story.id] = story.last_enriched_at || null;

        // Add to enriching set
        setEnrichingIds(prev => new Set([...prev, story.id]));

        try {
            // Call trigger-enrichment edge function
            const { data, error: fnError } = await supabase.functions.invoke(
                'trigger-enrichment',
                {
                    headers: { 'x-admin-password': password },
                    body: { entity_type: 'story', entity_id: story.id }
                }
            );

            if (fnError) {
                // Extract real error from response body (supabase-js hides it behind generic message)
                let detail = fnError.message;
                try {
                    const body = fnError.context ? await fnError.context.json() : data;
                    if (body?.error) detail = body.error;
                } catch (_) {}
                throw new Error(detail || 'Failed to trigger re-enrichment');
            }

            // Check for budget error
            if (data?.error) {
                throw new Error(data.error);
            }

            // Update the story in the list to show pending enrichment
            setStories(prev => prev.map(s =>
                s.id === story.id
                    ? { ...s, enrichment_status: 'pending', enrichment_failure_count: 0 }
                    : s
            ));

            toast?.addToast(`Story queued for re-enrichment (~$${(data?.estimated_cost || 0.003).toFixed(3)})`, 'success');
            // Keep enrichingIds — polling will clear it when last_enriched_at changes
        } catch (err) {
            console.error('Re-enrichment error:', err);
            toast?.addToast(err.message || 'Failed to trigger re-enrichment', 'error');
            // Only clear on error
            delete enrichSnapshotsRef.current[story.id];
            setEnrichingIds(prev => {
                const newSet = new Set(prev);
                newSet.delete(story.id);
                return newSet;
            });
        }
    };

    // Handle archive/unarchive toggle
    const handleToggleArchive = async (story) => {
        const newStatus = story.status === 'archived' ? 'active' : 'archived';
        // Optimistic update
        setStories(prev => prev.map(s => s.id === story.id ? { ...s, status: newStatus } : s));
        try {
            const { data, error: fnError } = await supabase.functions.invoke(
                'admin-update-story',
                {
                    headers: { 'x-admin-password': password },
                    body: {
                        story_id: story.id,
                        updates: { status: newStatus },
                        original_last_updated_at: story.last_updated_at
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
            // Update local row with server response for continued locking
            setStories(prev => prev.map(s => s.id === story.id ? { ...s, ...data.story } : s));

            const changedFields = data.changed_fields || {};
            const firstField = Object.keys(changedFields)[0];
            if (firstField) {
                setUndoInfo({
                    entityType: 'story',
                    entityId: String(story.id),
                    fieldName: firstField,
                    oldValue: changedFields[firstField]?.old
                });
            } else {
                toast?.addToast(newStatus === 'archived' ? 'Archived' : 'Unarchived', 'success');
            }
        } catch (err) {
            console.error('Toggle archive error:', err);
            // Revert optimistic update
            setStories(prev => prev.map(s => s.id === story.id ? { ...s, status: story.status } : s));
            toast?.addToast(err.message || 'Failed to toggle archive', 'error');
        }
    };

    return (
        <div>
            {/* Toolbar: Search + Filters */}
            <div className="stories-toolbar">
                <input
                    type="text"
                    className="stories-search"
                    placeholder="Search headlines..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
                <select
                    className="stories-select"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                >
                    <option value="">All Statuses</option>
                    <option value="active">Active</option>
                    <option value="closed">Closed</option>
                    <option value="archived">Archived</option>
                </select>
                <select
                    className="stories-select"
                    value={enrichmentFilter}
                    onChange={(e) => setEnrichmentFilter(e.target.value)}
                >
                    <option value="">All Enrichment</option>
                    <option value="enriched">Enriched</option>
                    <option value="failed">Failed</option>
                    <option value="pending">Pending</option>
                </select>
                <select
                    className="stories-select"
                    value={alarmLevelFilter}
                    onChange={(e) => setAlarmLevelFilter(e.target.value)}
                >
                    <option value="">All Alarm Levels</option>
                    {ALARM_LEVEL_OPTIONS.map(opt =>
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                    )}
                </select>
                <select
                    className="stories-select"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                >
                    <option value="">All Categories</option>
                    <option value="corruption_scandals">Corruption & Scandals</option>
                    <option value="democracy_elections">Democracy & Elections</option>
                    <option value="policy_legislation">Policy & Legislation</option>
                    <option value="justice_legal">Justice & Legal</option>
                    <option value="executive_actions">Executive Actions</option>
                    <option value="foreign_policy">Foreign Policy</option>
                    <option value="corporate_financial">Corporate & Financial</option>
                    <option value="civil_liberties">Civil Liberties</option>
                    <option value="media_disinformation">Media & Disinformation</option>
                    <option value="epstein_associates">Epstein & Associates</option>
                    <option value="other">Other</option>
                </select>
                <select
                    className="stories-select"
                    value={`${sortBy}-${sortDir}`}
                    onChange={(e) => {
                        const [col, dir] = e.target.value.split('-');
                        setSortBy(col);
                        setSortDir(dir);
                    }}
                >
                    <option value="id-desc">Newest First</option>
                    <option value="id-asc">Oldest First</option>
                    <option value="alarm_level-desc">Alarm (High→Low)</option>
                    <option value="alarm_level-asc">Alarm (Low→High)</option>
                    <option value="last_updated_at-desc">Recently Updated</option>
                </select>
            </div>

            {/* ADO-60: selection bar for combining duplicate stories */}
            {selected.size > 0 && (
                <div className="combine-bar">
                    <strong>{selected.size} selected</strong>
                    <button className="btn-danger" onClick={openCombine} disabled={selected.size < 2}>
                        Combine…
                    </button>
                    <button className="btn-secondary" onClick={() => setSelected(new Map())}>Clear</button>
                    <span className="combine-bar-hint">
                        {selected.size < 2
                            ? 'Tick at least 2 duplicate stories to combine them.'
                            : 'Ticks stay while you search, so you can gather duplicates from different searches.'}
                    </span>
                </div>
            )}

            {error && (
                <div className="error-banner">
                    <strong>Error:</strong> {error}
                </div>
            )}

            {loading ? (
                <div className="loading">
                    <div className="spinner"></div>
                    Loading stories...
                </div>
            ) : (
                <div className="card">
                    <div className="card-header">
                        <h2 className="card-title">Stories</h2>
                        <span className="stories-count">
                            Showing {stories.length} stories
                            {hasMore && ' (more available)'}
                        </span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table className="stories-table">
                            <thead>
                                <tr>
                                    <th className="select-cell" title="Tick duplicate stories, then Combine"></th>
                                    <th>ID</th>
                                    <th>Headline</th>
                                    <th>Alarm Level</th>
                                    <th>Category</th>
                                    <th>Status</th>
                                    <th>Enrichment</th>
                                    <th>Articles</th>
                                    <th>Created</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {stories.length === 0 && (
                                    <tr>
                                        <td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                                            No stories found matching your filters.
                                        </td>
                                    </tr>
                                )}
                                {stories.map(story => {
                                    const statusBadge = getStatusBadge(story.status);
                                    const enrichBadge = getEnrichmentBadge(story);
                                    const isExpanded = expandedId === story.id;

                                    return React.createElement(React.Fragment, { key: story.id },
                                        <tr>
                                            <td className="select-cell">
                                                <label className="select-hit" title="Select to combine with other duplicates">
                                                    <input
                                                        type="checkbox"
                                                        checked={selected.has(story.id)}
                                                        onChange={() => toggleSelect(story)}
                                                        aria-label={`Select story ${story.id}`}
                                                    />
                                                </label>
                                            </td>
                                            <td style={{ color: '#64748b', fontSize: '13px' }}>{story.id}</td>
                                            <td
                                                className="headline-cell"
                                                onClick={() => toggleDetail(story.id)}
                                                title={story.primary_headline}
                                            >
                                                {story.primary_headline || '(No headline)'}
                                            </td>
                                            <td>
                                                <span className={`badge ${getAlarmBadge(story.alarm_level).class}`}>
                                                    {getAlarmBadge(story.alarm_level).label}
                                                </span>
                                            </td>
                                            <td style={{ color: '#94a3b8', fontSize: '13px', whiteSpace: 'nowrap' }}>
                                                {formatCategory(story.category)}
                                            </td>
                                            <td>
                                                <span className={`badge ${statusBadge.class}`}>{statusBadge.label}</span>
                                            </td>
                                            <td>
                                                <span className={`badge ${enrichBadge.class}`}>{enrichBadge.label}</span>
                                            </td>
                                            <td style={{ textAlign: 'center', color: '#94a3b8' }}>
                                                {story.article_count}
                                            </td>
                                            <td style={{ color: '#94a3b8', fontSize: '13px', whiteSpace: 'nowrap' }}>
                                                {formatDate(story.first_seen_at)}
                                            </td>
                                            <td>
                                                <div className="row-actions">
                                                    <button
                                                        className="btn-icon"
                                                        onClick={() => handleEdit(story)}
                                                        title="Edit story"
                                                    >
                                                        ✏️ Edit
                                                    </button>
                                                    <button
                                                        className={`btn-icon ${enrichingIds.has(story.id) || story.enrichment_status === 'pending' ? 'enriching' : ''}`}
                                                        onClick={() => handleReEnrich(story)}
                                                        disabled={enrichingIds.has(story.id) || story.enrichment_status === 'pending'}
                                                        title="Re-enrich with AI"
                                                    >
                                                        {enrichingIds.has(story.id)
                                                            ? React.createElement(React.Fragment, null,
                                                                React.createElement('span', { className: 'spinner-sm' }),
                                                                'Enriching...'
                                                              )
                                                            : story.enrichment_status === 'pending'
                                                                ? React.createElement(React.Fragment, null,
                                                                    React.createElement('span', { className: 'spinner-sm' }),
                                                                    'Pending...'
                                                                  )
                                                                : '🤖 Re-enrich'
                                                        }
                                                    </button>
                                                    <button
                                                        className="btn-icon"
                                                        onClick={() => handleToggleArchive(story)}
                                                        title={story.status === 'archived' ? 'Unarchive' : 'Archive'}
                                                    >
                                                        {story.status === 'archived' ? '📥 Unarchive' : '📤 Archive'}
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>,
                                        isExpanded && (
                                            <tr className="story-detail-row">
                                                <td colSpan={10}>
                                                    <div className="story-detail-content">
                                                        <div>
                                                            <dt>Category</dt>
                                                            <dd>{story.category || '-'}</dd>
                                                            <dt>Severity</dt>
                                                            <dd>{ALARM_LEVEL_MAP[String(story.alarm_level)] || '-'}</dd>
                                                            <dt>Source Count</dt>
                                                            <dd>{story.source_count ?? '-'}</dd>
                                                        </div>
                                                        <div>
                                                            <dt>Last Updated</dt>
                                                            <dd>{formatDateTime(story.last_updated_at)}</dd>
                                                            <dt>Last Enriched</dt>
                                                            <dd>{formatDateTime(story.last_enriched_at)}</dd>
                                                            <dt>Enrichment Failures</dt>
                                                            <dd>{story.enrichment_failure_count}</dd>
                                                        </div>
                                                    </div>
                                                </td>
                                            </tr>
                                        )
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

            {/* ADO-60: Combine dialog */}
            {combineStories && (
                <CombineStoriesModal
                    stories={combineStories}
                    password={password}
                    supabase={supabase}
                    onClose={() => setCombineStories(null)}
                    onFinished={handleCombineFinished}
                />
            )}

            {/* Edit Story Modal */}
            {editingStory && (
                <EditStoryModal
                    story={editingStory}
                    onClose={() => setEditingStory(null)}
                    onSave={handleSaveEdit}
                    onRefresh={() => fetchStories(false, null, null)}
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
