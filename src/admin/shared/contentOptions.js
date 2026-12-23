// Pardons display label maps
export const CONNECTION_TYPE_LABELS = {
    mar_a_lago_vip: 'Mar-a-Lago VIP',
    major_donor: 'Major Donor',
    family: 'Family',
    political_ally: 'Political Ally',
    campaign_staff: 'Campaign Staff',
    business_associate: 'Business Associate',
    jan6_defendant: 'Jan 6 Defendant',
    fake_electors: 'Fake Electors',
    celebrity: 'Celebrity',
    no_connection: 'No Connection',
};

export const CRIME_CATEGORY_LABELS = {
    white_collar: 'White Collar',
    obstruction: 'Obstruction',
    political_corruption: 'Political Corruption',
    violent: 'Violent',
    drug: 'Drug',
    election: 'Election',
    jan6: 'Jan 6',
    other: 'Other',
};

export const CORRUPTION_LEVELS = [
    { value: 5, label: 'Pay 2 Win', color: '#dc2626', badgeClass: 'badge-critical' },
    { value: 4, label: 'Cronies-in-Chief', color: '#ea580c', badgeClass: 'badge-severe' },
    { value: 3, label: 'The Party Favor', color: '#ca8a04', badgeClass: 'badge-moderate' },
    { value: 2, label: 'The PR Stunt', color: '#3b82f6', badgeClass: 'badge-closed' },
    { value: 1, label: 'The Ego Discount', color: '#06b6d4', badgeClass: 'badge-archived' },
];

export const CORRUPTION_LEVEL_MAP = Object.fromEntries(CORRUPTION_LEVELS.map(l => [l.value, l]));

// Pardons-specific enum constants for EditPardonModal
export const PARDON_CLEMENCY_TYPES = [
    { value: 'pardon', label: 'Pardon' },
    { value: 'commutation', label: 'Commutation' },
    { value: 'pre_emptive', label: 'Pre-emptive' },
];
export const PARDON_STATUS_OPTIONS = [
    { value: 'confirmed', label: 'Confirmed' },
    { value: 'reported', label: 'Reported' },
];
export const PARDON_RECIPIENT_TYPES = [
    { value: 'person', label: 'Person' },
    { value: 'group', label: 'Group' },
    { value: 'organization', label: 'Organization' },
];
export const PARDON_POST_STATUS = [
    { value: 'quiet', label: 'Quiet' },
    { value: 'under_investigation', label: 'Under Investigation' },
    { value: 're_offended', label: 'Re-offended' },
];
export const PARDON_RESEARCH_STATUS = [
    { value: 'complete', label: 'Complete' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'pending', label: 'Pending' },
];
// Connection type keys for checkbox multi-select (reuses CONNECTION_TYPE_LABELS for display)
export const CONNECTION_TYPE_KEYS = Object.keys(CONNECTION_TYPE_LABELS);

// Fields allowed by admin-update-pardon (used for payload filtering)
export const PARDON_ALLOWED_FIELDS = [
    'recipient_name', 'nickname', 'photo_url', 'recipient_type', 'recipient_count', 'recipient_criteria',
    'pardon_date', 'clemency_type', 'status', 'case_number', 'crime_description', 'crime_category', 'original_sentence', 'conviction_date',
    'primary_connection_type', 'secondary_connection_types', 'corruption_level', 'corruption_reasoning', 'trump_connection_detail', 'donation_amount_usd',
    'summary_neutral', 'summary_spicy', 'why_it_matters', 'pattern_analysis',
    'receipts_timeline', 'pardon_advocates',
    'research_status', 'post_pardon_status', 'post_pardon_notes', 'is_public', 'needs_review', 'primary_source_url', 'source_urls'
];

// SCOTUS constants — source: public/shared/tone-system.json scotus labels
export const SCOTUS_IMPACT_LEVELS = [
    { value: 5, label: 'Constitutional Crisis', badgeClass: 'badge-critical' },
    { value: 4, label: 'Rubber-stamping Tyranny', badgeClass: 'badge-severe' },
    { value: 3, label: 'Institutional Sabotage', badgeClass: 'badge-moderate' },
    { value: 2, label: 'Judicial Sidestepping', badgeClass: 'badge-info' },
    { value: 1, label: 'Crumbs from the Bench', badgeClass: 'badge-cool' },
    { value: 0, label: 'Democracy Wins', badgeClass: 'badge-active' },
];
export const SCOTUS_IMPACT_MAP = Object.fromEntries(SCOTUS_IMPACT_LEVELS.map(l => [l.value, l]));

// Source: migration 087 CHECK constraint on scotus_cases.disposition
export const SCOTUS_DISPOSITIONS = [
    { value: 'affirmed', label: 'Affirmed' },
    { value: 'reversed', label: 'Reversed' },
    { value: 'vacated', label: 'Vacated' },
    { value: 'remanded', label: 'Remanded' },
    { value: 'reversed_and_remanded', label: 'Reversed & Remanded' },
    { value: 'vacated_and_remanded', label: 'Vacated & Remanded' },
    { value: 'affirmed_and_remanded', label: 'Affirmed & Remanded' },
    { value: 'dismissed', label: 'Dismissed' },
    { value: 'granted', label: 'Granted' },
    { value: 'denied', label: 'Denied' },
    { value: 'gvr', label: 'GVR (Grant, Vacate, Remand)' },
    { value: 'other', label: 'Other' },
];

// Source: migration 087 CHECK constraint on scotus_cases.case_type
export const SCOTUS_CASE_TYPES = [
    { value: 'merits', label: 'Merits' },
    { value: 'procedural', label: 'Procedural' },
    { value: 'shadow_docket', label: 'Shadow Docket' },
    { value: 'cert_stage', label: 'Cert Stage' },
    { value: 'unclear', label: 'Unclear' },
];

// Source: migration 087 CHECK constraint on scotus_cases.qa_status
export const SCOTUS_QA_STATUSES = [
    { value: 'pending_qa', label: 'Pending QA' },
    { value: 'approved', label: 'Approved' },
    { value: 'flagged', label: 'Flagged' },
    { value: 'rejected', label: 'Rejected' },
    { value: 'human_override', label: 'Human Override' },
];

// Source: migration 087 CHECK constraint on scotus_cases.enrichment_status
export const SCOTUS_ENRICHMENT_STATUSES = [
    { value: 'pending', label: 'Pending' },
    { value: 'enriched', label: 'Enriched' },
    { value: 'flagged', label: 'Flagged' },
    { value: 'failed', label: 'Failed' },
];

// Source: migration 087 CHECK constraint on scotus_cases.prevailing_party
export const SCOTUS_PREVAILING_PARTIES = [
    { value: 'petitioner', label: 'Petitioner' },
    { value: 'respondent', label: 'Respondent' },
    { value: 'partial', label: 'Partial' },
    { value: 'unclear', label: 'Unclear' },
];

// ─── EO Constants (ADO-480) ───────────────────────────────────────────────

// Tone-system spicy labels per alarm_level (copied from FALLBACK_EO_LABELS in the old public EO page, deleted in ADO-643)
export const EO_ALARM_LEVELS = [
    { value: 5, label: 'Authoritarian Power Grab', badgeClass: 'badge-critical' },
    { value: 4, label: 'Weaponized Executive', badgeClass: 'badge-severe' },
    { value: 3, label: 'Corporate Giveaway', badgeClass: 'badge-moderate' },
    { value: 2, label: 'Smoke and Mirrors', badgeClass: 'badge-info' },
    { value: 1, label: 'Surprisingly Not Terrible', badgeClass: 'badge-cool' },
    { value: 0, label: 'Actually Helpful', badgeClass: 'badge-active' },
];
export const EO_ALARM_MAP = Object.fromEntries(EO_ALARM_LEVELS.map(l => [l.value, l]));

// Source: agent prompt v1 (docs/features/eo-claude-agent/prompt-v1.md) — canonical category enum
export const EO_CATEGORY_OPTIONS = [
    { value: 'immigration_border', label: 'Immigration & Border' },
    { value: 'environment_energy', label: 'Environment & Energy' },
    { value: 'health_care', label: 'Health Care' },
    { value: 'education', label: 'Education' },
    { value: 'justice_civil_rights_voting', label: 'Justice & Civil Rights / Voting' },
    { value: 'natsec_foreign', label: 'Natsec & Foreign' },
    { value: 'economy_jobs_taxes', label: 'Economy / Jobs / Taxes' },
    { value: 'technology_data_privacy', label: 'Technology / Data / Privacy' },
    { value: 'infra_housing_transport', label: 'Infrastructure / Housing / Transport' },
    { value: 'gov_ops_workforce', label: 'Gov Ops & Workforce' },
];

export const EO_ACTION_TIERS = [
    { value: 'direct', label: 'Direct' },
    { value: 'systemic', label: 'Systemic' },
    { value: 'tracking', label: 'Tracking' },
];

export const EO_SUB_TABS = [
    { value: 'needs_review', label: 'Needs Review' },
    { value: 'unenriched', label: 'Unenriched' },
    { value: 'unpublished', label: 'Unpublished' },
    { value: 'published', label: 'Published' },
    { value: 'failed', label: 'Failed' },
    { value: 'all', label: 'All' },
];

// Claude EO agent prompt versions. Add new entries when the agent prompt is bumped
// (e.g., 'v1.2', 'v2'). Keeps bulk-publish eligibility decoupled from a single literal
// so future bumps don't break the admin UI (ADO-481).
//
// IMPORTANT: 'v1' is intentionally NOT in this list — it's the column default and was
// also written by the retired GPT pipeline. A row at 'v1' is either unenriched (schema
// default) or legacy GPT output, NOT Claude-enriched. The Claude agent now writes 'v1.1'.
//
// MUST stay in lockstep with CLAUDE_AGENT_VERSIONS in:
//   - supabase/functions/admin-executive-orders/index.ts
//   - supabase/functions/admin-update-executive-orders/index.ts
// Drift is caught by the contract test in scripts/tests/admin-eo-contracts.test.mjs.
const CLAUDE_AGENT_VERSIONS = ['v1.1'];
export const isClaudeEnriched = (pv) => pv != null && CLAUDE_AGENT_VERSIONS.includes(pv);
