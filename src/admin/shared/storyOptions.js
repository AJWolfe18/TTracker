// Category options for stories
export const STORY_CATEGORIES = [
    { value: 'corruption_scandals', label: 'Corruption & Scandals' },
    { value: 'democracy_elections', label: 'Democracy & Elections' },
    { value: 'policy_legislation', label: 'Policy & Legislation' },
    { value: 'justice_legal', label: 'Justice & Legal' },
    { value: 'executive_actions', label: 'Executive Actions' },
    { value: 'foreign_policy', label: 'Foreign Policy' },
    { value: 'corporate_financial', label: 'Corporate & Financial' },
    { value: 'civil_liberties', label: 'Civil Liberties' },
    { value: 'media_disinformation', label: 'Media & Disinformation' },
    { value: 'epstein_associates', label: 'Epstein & Associates' },
    { value: 'other', label: 'Other' }
];

export const ALARM_LEVEL_OPTIONS = [
    { value: '5', label: 'Constitutional Dumpster Fire' },
    { value: '4', label: 'Criminal Bullshit' },
    { value: '3', label: 'The Deep Swamp' },
    { value: '2', label: 'The Great Gaslight' },
    { value: '1', label: 'Accidental Sanity' },
    { value: '0', label: 'A Broken Clock Moment' }
];
export const ALARM_LEVEL_MAP = Object.fromEntries(ALARM_LEVEL_OPTIONS.map(o => [o.value, o.label]));

export const STATUS_OPTIONS = [
    { value: 'active', label: 'Active' },
    { value: 'closed', label: 'Closed' },
    { value: 'archived', label: 'Archived' }
];

const LIFECYCLE_OPTIONS = [
    { value: 'emerging', label: 'Emerging' },
    { value: 'developing', label: 'Developing' },
    { value: 'mature', label: 'Mature' }
];
