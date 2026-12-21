/**
 * ADO-263: one place that cleans up the DOJ fields of a pardon row before it is written.
 *
 * - recipientTypeForName(): DOJ lists companies (BitMEX's parent "HDR Global Trading Limited",
 *   "Ozy Media, Inc.", trucking LLCs) in the same table as people. A name ending in a legal-entity
 *   suffix is an 'organization' (migration 148), not a 'person'.
 * - normalizeConvictionDistrict(): DOJ writes the same court several ways ("Southern Florida",
 *   "Southern District of Florida", "Alaska", "District of Alaska"). Every value comes out in the
 *   federal court's own name: "Southern District of Florida", "District of Alaska".
 *
 * Used by the DOJ scraper for new rows. Migration 148 fixed the existing rows with the outputs of
 * this function (scripts/tests/pardon-fields.test.mjs checks the two agree).
 */

// [USPS code, name] of every state and territory with ONE federal district court.
// A bare "Alaska" is the District of Alaska.
const SINGLE_DISTRICT = [
  ['AK', 'Alaska'], ['AZ', 'Arizona'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
  ['HI', 'Hawaii'], ['ID', 'Idaho'], ['KS', 'Kansas'], ['ME', 'Maine'], ['MD', 'Maryland'],
  ['MA', 'Massachusetts'], ['MN', 'Minnesota'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'],
  ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['ND', 'North Dakota'],
  ['OR', 'Oregon'], ['RI', 'Rhode Island'], ['SC', 'South Carolina'], ['SD', 'South Dakota'],
  ['UT', 'Utah'], ['VT', 'Vermont'], ['WY', 'Wyoming'],
  ['PR', 'Puerto Rico'], ['GU', 'Guam'], ['VI', 'the Virgin Islands'], ['MP', 'the Northern Mariana Islands'],
];
// States split into Northern/Southern/... districts. A bare "Texas" cannot be turned into a court
// name, so it is left as written.
const MULTI_DISTRICT = [
  ['AL', 'Alabama'], ['AR', 'Arkansas'], ['CA', 'California'], ['FL', 'Florida'], ['GA', 'Georgia'],
  ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KY', 'Kentucky'], ['LA', 'Louisiana'],
  ['MI', 'Michigan'], ['MS', 'Mississippi'], ['MO', 'Missouri'], ['NY', 'New York'], ['NC', 'North Carolina'],
  ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['PA', 'Pennsylvania'], ['TN', 'Tennessee'], ['TX', 'Texas'],
  ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'],
];

// lowercase code or name (no leading "the") -> { name, single }
const PLACE_BY_KEY = new Map();
for (const [places, single] of [[SINGLE_DISTRICT, true], [MULTI_DISTRICT, false]]) {
  for (const [code, name] of places) {
    PLACE_BY_KEY.set(code.toLowerCase(), { name, single });
    PLACE_BY_KEY.set(name.toLowerCase().replace(/^the /, ''), { name, single });
  }
}

/** "new york", "N.Y.", "NY", "U.S. Virgin Islands" -> { name, single }, or undefined. */
function findPlace(text) {
  const key = text.toLowerCase().replace(/^(the|u\.?\s?s\.?)\s+/, '').replace(/\./g, '').trim();
  return PLACE_BY_KEY.get(key) ?? PLACE_BY_KEY.get(key.replace(/\s+/g, ''));
}

const DIRECTIONS = { n: 'Northern', s: 'Southern', e: 'Eastern', w: 'Western', c: 'Central', m: 'Middle' };
const MILITARY = {
  army: 'Army', navy: 'Navy', 'air force': 'Air Force', 'marine corps': 'Marine Corps',
  marines: 'Marine Corps', 'coast guard': 'Coast Guard', 'space force': 'Space Force',
};

const EMPTY = /^(n\/?a|none|unknown|-+)?$/i;
const DC = String.raw`(?:district of columbia|washington,?\s*d\.?\s?c\.?|d\.?\s?c\.?)`;
const DC_COURT = new RegExp(`^(?:the )?${DC}$`, 'i');
const DC_SUPERIOR_COURT = new RegExp(`^${DC} superior court$`, 'i');
const MILITARY_COURT = new RegExp(`^(?:u\\.?\\s?s\\.?\\s+)?(${Object.keys(MILITARY).join('|')})(?:\\s+court[- ]martial)?$`, 'i');
// "Southern Florida", "southern district of florida", "Southern Dist. of Florida"
const DIRECTIONAL = /^(northern|southern|eastern|western|central|middle)(?:\s+(?:district|dist\.?))?(?:\s+of)?\s+(.+)$/i;
// "S.D.N.Y.", "SDNY": only when the rest is a USPS code ("E.D. Mich." is kept as written)
const COMPACT = /^([nsewcm])\.?\s?d\.?\s?([a-z.\s]{2,6})$/i;

/** One court, e.g. "Southern Florida" -> "Southern District of Florida". Unknown text comes back trimmed. */
function normalizeOneDistrict(raw) {
  // DOJ sometimes leaves a stray mark at the end ("Middle District of Tennessee _")
  const text = raw.replace(/\s+/g, ' ').trim().replace(/[\s;,_]+$/, '');
  if (EMPTY.test(text)) return null;
  if (DC_COURT.test(text)) return 'District of Columbia';
  if (DC_SUPERIOR_COURT.test(text)) return 'District of Columbia Superior Court';

  const military = text.match(MILITARY_COURT);
  if (military) return `U.S. ${MILITARY[military[1].toLowerCase()]} court-martial`;

  const [, direction, rest] = text.match(DIRECTIONAL) ?? text.match(COMPACT) ?? [];
  // only states that really have a Northern/Southern/... court ("Northern Alaska" is kept as written)
  const directionalPlace = rest && findPlace(rest);
  if (directionalPlace && !directionalPlace.single) return `${DIRECTIONS[direction[0].toLowerCase()]} District of ${directionalPlace.name}`;

  const place = findPlace(text.replace(/^(?:the\s+)?district\s+of\s+/i, ''));
  if (place?.single) return `District of ${place.name}`;
  return text;
}

// "1." or "1. and 2." at the start of each item of a numbered list
const LIST_LABEL = String.raw`\d+\.(?:\s*(?:,|and|&)\s*\d+\.)*`;
const LIST_ITEM = new RegExp(String.raw`(${LIST_LABEL})\s*(.*?)(?=\d+\.|$)`, 'gs');

/**
 * A DOJ conviction_district in the court's own name. Several convictions come in as a numbered list
 * that lost its line breaks ("1. Middle District of Tennessee2. Eastern District of Michigan"); each
 * court is cleaned and the numbers are kept, because they line up with the numbered offense_raw:
 * "1. Middle District of Tennessee; 2. Eastern District of Michigan".
 * Running it on its own output changes nothing.
 * @param {string|null|undefined} raw
 * @returns {string|null} null when DOJ gave no district ("", "N/A")
 */
export function normalizeConvictionDistrict(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  const parts = /^\d+\./.test(text)
    ? [...text.matchAll(LIST_ITEM)].map(([, label, court]) => {
      const name = normalizeOneDistrict(court);
      return name && `${label.replace(/\s+/g, ' ')} ${name}`;
    })
    : text.split(';').map(normalizeOneDistrict);
  const courts = parts.filter(Boolean);
  return courts.length ? courts.join('; ') : null;
}

// Legal-entity suffixes at the end of a name, one optional trailing dot: "Ozy Media, Inc.",
// "Diesel Freak LLC", "HDR Global Trading Limited". Person suffixes (Jr., Sr., II, III) and
// initials ("John L.P.") never match. Migration 148's final check uses the same pattern.
export const ORGANIZATION_SUFFIX = /(^|[\s,])(inc|incorporated|llc|ltd|limited|corp|corporation|company|lp|llp|plc|pllc)\.?$/i;

/**
 * 'organization' for a company name, else 'person' (DOJ table rows are never group cards).
 * @param {string} name
 * @returns {'person'|'organization'}
 */
export function recipientTypeForName(name) {
  return ORGANIZATION_SUFFIX.test(String(name || '').trim()) ? 'organization' : 'person';
}
