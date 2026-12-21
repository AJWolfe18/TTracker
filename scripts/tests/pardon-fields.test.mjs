// ADO-263: scripts/lib/pardon-fields.js (company detection + conviction_district normalizer), the
// DOJ scraper using it, and migration 148 agreeing with it (the migration's fixes are this code's output).
// Run: node scripts/tests/pardon-fields.test.mjs
import assert from 'node:assert/strict';
import { normalizeConvictionDistrict as normalize, recipientTypeForName, ORGANIZATION_SUFFIX } from '../lib/pardon-fields.js';
import { parseDOJHtml, insertPardons, ingestTripwires } from '../ingest/doj-pardons-scraper.js';
import { REASONS } from '../lib/skip-reasons.js';
import { migration, testRunner } from './fixtures/pglite.mjs';
import { migration148Lists, preflight148 } from '../qa/pardons-148-preflight.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const { test, passed } = testRunner(out);

const M148 = migration('148_pardons_data_quality.sql');
const { fixes: FIXES, companies: COMPANIES } = migration148Lists(M148);

await test('migration 148: every district fix is exactly what the normalizer gives', () => {
  assert.equal(FIXES.length, 35);
  for (const [before, after] of FIXES) assert.equal(normalize(before), after, before);
});

await test('migration 148: every listed company is an organization by name', () => {
  assert.equal(COMPANIES.length, 10);
  for (const [, name] of COMPANIES) assert.equal(recipientTypeForName(name), 'organization', name);
});

await test('normalizer output is stable (running it twice changes nothing)', () => {
  for (const [, after] of FIXES) assert.equal(normalize(after), after, after);
});

await test('district: directional, plain-state, DC, territory, military and empty forms', () => {
  const cases = {
    'Southern Florida': 'Southern District of Florida',
    'southern district of florida': 'Southern District of Florida',
    'SOUTHERN DISTRICT OF FLORIDA': 'Southern District of Florida',
    'Southern Dist. of Florida': 'Southern District of Florida',
    'S.D.N.Y.': 'Southern District of New York',
    SDNY: 'Southern District of New York',
    'E.D. MI': 'Eastern District of Michigan',
    // Bluebook state abbreviations are not decoded: kept as written
    'E.D. Mich.': 'E.D. Mich.',
    'Western  Washington ': 'Western District of Washington',
    Alaska: 'District of Alaska',
    'district of alaska': 'District of Alaska',
    'District of Columbia': 'District of Columbia',
    'Washington, D.C.': 'District of Columbia',
    'D.C.': 'District of Columbia',
    'DC Superior Court': 'District of Columbia Superior Court',
    'District of Columbia Superior Court': 'District of Columbia Superior Court',
    'Puerto Rico': 'District of Puerto Rico',
    'U.S. Virgin Islands': 'District of the Virgin Islands',
    'District of the Virgin Islands': 'District of the Virgin Islands',
    Guam: 'District of Guam',
    Army: 'U.S. Army court-martial',
    'Navy Court-Martial': 'U.S. Navy court-martial',
    'U.S. Air Force': 'U.S. Air Force court-martial',
    // a state with several districts cannot become a court name: kept as written
    Texas: 'Texas',
    // a direction with a one-court state is not a real court: kept as written
    'Northern Alaska': 'Northern Alaska',
    'Northern Mariana Islands': 'District of the Northern Mariana Islands',
    // unknown text comes back trimmed, never lost
    'Superior Court of Arizona, Maricopa County': 'Superior Court of Arizona, Maricopa County',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(normalize(raw), want, raw);
  for (const empty of [null, undefined, '', '  ', 'N/A', 'n/a', 'None', '-']) assert.equal(normalize(empty), null, String(empty));
});

await test('district: numbered lists keep their numbers (they line up with offense_raw)', () => {
  assert.equal(normalize('1. and 2. Eastern Arkansas3. Western Missouri'),
    '1. and 2. Eastern District of Arkansas; 3. Western District of Missouri');
  assert.equal(normalize('1. Southern District of New York2. District of Minnesota'),
    '1. Southern District of New York; 2. District of Minnesota');
  assert.equal(normalize('1. Southern Florida 2. N/A'), '1. Southern District of Florida');
  assert.equal(normalize('Southern Florida; Alaska'), 'Southern District of Florida; District of Alaska');
});

await test('recipient type: legal-entity suffixes only; person suffixes stay people', () => {
  for (const name of ['HDR Global Trading Limited', 'Ozy Media, Inc.', 'Diesel Freak LLC', 'Acme Corp.',
    'Acme Corporation', 'Acme Holdings, LLC', 'Acme Partners LP', 'Acme Ltd', 'Acme Company']) {
    assert.equal(recipientTypeForName(name), 'organization', name);
  }
  for (const name of ['Terence Dale Sutton, Jr.', 'Juan Mercado, III', 'Darryl Strawberry, Sr.', 'Dr. Billy A. Cannon',
    'Marian I Morgan', 'Michael Wayne Hanzuk, II', 'Thomas Co', 'Robert Allen L.P.', 'Mary L.T.D.', 'Lincoln Carpenter', 'Vincent Coinc', '', null]) {
    assert.equal(recipientTypeForName(name), 'person', String(name));
  }
});

await test('scraper: a company row is an organization and its district is normalized', () => {
  const html = `<div class="field_body">
    <h3>July 3, 2026 - 2 Pardons</h3>
    <table><tbody>
      <tr><td><a href="/w1">Clancy Logistics Inc.</a></td><td>Southern Florida</td><td>2019</td><td>Fraud</td></tr>
      <tr><td><a href="/w2">Timothy Curtis Clancy, II</a></td><td>1. Middle Tennessee2. Alaska</td><td>2019</td><td>Fraud</td></tr>
      <tr><td><a href="/w3">Jane Roe</a></td><td></td><td></td><td>Theft</td></tr>
    </tbody></table></div>`;
  const [company, person, blank] = parseDOJHtml(html).pardons;
  assert.equal(company.recipient_type, 'organization');
  assert.equal(company.conviction_district, 'Southern District of Florida');
  assert.equal(person.recipient_type, 'person');
  assert.equal(person.conviction_district, '1. Middle District of Tennessee; 2. District of Alaska');
  assert.equal(blank.conviction_district, null);
});

await test('scraper: a refused insert writes a skip row and fails the run; a company refused by the old CHECK names migration 148', async () => {
  const writes = { pardons: [], pipeline_skips: [] };
  // A database without migration 148: the old CHECK refuses 'organization'; one row throws.
  const supabase = {
    from(table) {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: null }) };
      q.insert = (row) => {
        if (table === 'pipeline_skips') { writes.pipeline_skips.push(row); return Promise.resolve({ error: null }); }
        if (row.recipient_name === 'Throws') throw new Error('network down');
        q.single = async () => (row.recipient_type === 'organization'
          ? { data: null, error: { code: '23514', message: 'violates check constraint "pardons_recipient_type_check"' } }
          : (writes.pardons.push(row), { data: { id: 1 }, error: null }));
        return q;
      };
      return q;
    },
  };
  const row = (name, type) => ({ recipient_name: name, recipient_type: type, clemency_type: 'pardon', pardon_date: '2026-07-03', source_system: 'doj_opa', source_key: name });
  const stats = await insertPardons(supabase, [row('Jane Roe', 'person'), row('Diesel Freak LLC', 'organization'), row('Throws', 'person')]);
  assert.equal(stats.inserted, 1);
  assert.equal(stats.errors, 2);
  assert.deepEqual(writes.pipeline_skips.map((s) => [s.reason, s.metadata.recipient_name]),
    [[REASONS.INSERT_FAILED, 'Diesel Freak LLC'], [REASONS.INSERT_FAILED, 'Throws']]);
  assert.match(writes.pipeline_skips[0].metadata.detail, /needs migration 148/);
  const trips = ingestTripwires(stats);
  assert.equal(trips.length, 1);
  assert.match(trips[0], /2 row\(s\) could not be stored.*Diesel Freak LLC \(needs migration 148.*Throws \(network down\)/);
});

await test('preflight: lists districts and companies migration 148 would miss, and nothing else', () => {
  const clean = preflight148({
    districts: ['Southern Florida', 'District of Idaho', 'N/A', 'Army'],
    people: [
      { source_system: 'doj_opa', source_key: '8a0f9dfada56e53a', recipient_name: 'HDR Global Trading Limited' },
      { source_system: 'doj_opa', source_key: 'k1', recipient_name: 'Jane Roe' },
    ],
  });
  assert.deepEqual(clean, { uncoveredDistricts: [], uncoveredCompanies: [] });
  const missing = preflight148({
    districts: ['1. Eastern Texas 2. District of Minnesota', 'Northern Alaska'],
    people: [
      { id: 7, source_system: 'doj_opa', source_key: 'new', recipient_name: 'New Trucking LLC' },
      // Codex round 2: listed key, but the migration also needs the exact name and source_system
      { id: 39, source_system: 'doj_opa', source_key: '8a0f9dfada56e53a', recipient_name: 'HDR Global Trading, Limited' },
      { id: 43, source_system: 'manual', source_key: '1ff3ff5cb60339ed', recipient_name: 'Ozy Media, Inc.' },
    ],
  });
  assert.deepEqual(missing.uncoveredDistricts, [
    { value: '1. Eastern Texas 2. District of Minnesota', normalized: '1. Eastern District of Texas; 2. District of Minnesota' },
  ]); // "Northern Alaska" is kept as written by the normalizer, so the SQL check flags it instead
  assert.deepEqual(missing.uncoveredCompanies.map((c) => c.recipient_name),
    ['New Trucking LLC', 'HDR Global Trading, Limited', 'Ozy Media, Inc.']);
  assert.equal(migration148Lists(M148).companySourceSystem, 'doj_opa'); // read from the migration's UPDATE
});

await test('migration 148: the final check uses the same company-name pattern', () => {
  assert.ok(M148.includes(`~* '${ORGANIZATION_SUFFIX.source}'`));
});

out(`pardon-fields: ${passed()} passed`);
