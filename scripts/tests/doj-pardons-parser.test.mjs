/**
 * ADO-550: Unit tests for the DOJ pardons page parser.
 *
 * The scraper ran green for ~6 months while silently dropping every section
 * whose header used an en dash ("February 12, 2026 – 7 Pardons") instead of
 * the old hyphen. These tests pin both header formats plus the
 * unparsed-header tripwire signal.
 *
 * ADO-590: tests 10-17 pin per-row clemency types in a section whose heading
 * names both types (fixture: the real September 3, 2026 section).
 *
 * ADO-660: tests 23-26 pin headings with a descriptive word ("2 Posthumous Pardons")
 * and the two odd rows under it (fixture: the real December 2, 2026 section).
 *
 * ADO-661: tests 27-31 pin filling in a warrant link DOJ posts later, and the one
 * retry when DOJ answers 401.
 *
 * Run: node scripts/tests/doj-pardons-parser.test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  parseDOJHtml,
  clemencyTypeFromWarrantText,
  extractPdfTitle,
  resolveWarrantClemencyType,
  typeRowFromWarrant,
  insertPardons,
  fetchDOJPage,
  MAX_WARRANT_HOLDS,
  ingestTripwires,
  stalenessVerdict,
} from '../ingest/doj-pardons-scraper.js';
import { PIPELINES, REASONS, recordSkip } from '../lib/skip-reasons.js';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
  }
}

function personRow(name, href = '/pardon/media/123/dl?inline') {
  return `<tr><td><a href="${href}">${name}</a></td><td>District of Testing</td><td>12 months' imprisonment</td><td>Test offense</td></tr>`;
}

function page(bodyInner) {
  return `<html><body><div class="field-formatter--text-default">${bodyInner}</div></body></html>`;
}

// ---------- Old-format section (hyphen) ----------

await test('1. Old-format hyphen header parses', () => {
  const html = page(`
    <h3>January 15, 2026 - 12 Pardons</h3>
    <table><tbody>${personRow('Alice Old')}${personRow('Bob Old')}</tbody></table>
  `);
  const { pardons, unparsedHeaders } = parseDOJHtml(html);
  assert.equal(pardons.length, 2);
  assert.equal(pardons[0].pardon_date, '2026-01-15');
  assert.equal(pardons[0].clemency_type, 'pardon');
  assert.equal(pardons[0].recipient_name, 'Alice Old');
  assert.equal(unparsedHeaders.length, 0);
});

// ---------- New-format sections (en dash) — the ADO-550 bug ----------

await test('2. En dash header parses (the section DOJ switched to in 2026)', () => {
  const html = page(`
    <h3>February 12, 2026 – 7 Pardons</h3>
    <table><tbody>${personRow('Travis New')}</tbody></table>
  `);
  const { pardons, unparsedHeaders, newestPageDate } = parseDOJHtml(html);
  assert.equal(pardons.length, 1);
  assert.equal(pardons[0].pardon_date, '2026-02-12');
  assert.equal(newestPageDate, '2026-02-12');
  assert.equal(unparsedHeaders.length, 0);
});

await test('3. Em dash and nbsp variants also parse', () => {
  const html = page(`
    <h3>June 4, 2026 — 1 Commutation</h3>
    <table><tbody>${personRow('Carol Em')}</tbody></table>
  `);
  const { pardons, unparsedHeaders } = parseDOJHtml(html);
  assert.equal(pardons.length, 1);
  assert.equal(pardons[0].pardon_date, '2026-06-04');
  assert.equal(pardons[0].clemency_type, 'commutation');
  assert.equal(unparsedHeaders.length, 0);
});

await test('4. Mixed old and new sections in one page all parse', () => {
  const html = page(`
    <h3>January 20, 2026 - 3 Pardons (Amended)</h3>
    <table><tbody>${personRow('Old Style')}</tbody></table>
    <h3>July 3, 2026 – 17 Pardons</h3>
    <table><tbody>${personRow('New Style A')}${personRow('New Style B')}</tbody></table>
  `);
  const { pardons, newestPageDate, unparsedHeaders } = parseDOJHtml(html);
  assert.equal(pardons.length, 3);
  assert.deepEqual(pardons.map(p => p.pardon_date), ['2026-01-20', '2026-07-03', '2026-07-03']);
  assert.equal(newestPageDate, '2026-07-03');
  assert.equal(unparsedHeaders.length, 0);
});

// ---------- Tripwire signal ----------

await test('5. Date-like header that fails to parse lands in unparsedHeaders and its table is dropped', () => {
  const html = page(`
    <h3>Sometime in 2027 ~ mystery format</h3>
    <table><tbody>${personRow('Dropped Person')}</tbody></table>
  `);
  const { pardons, unparsedHeaders } = parseDOJHtml(html);
  assert.equal(pardons.length, 0);
  assert.equal(unparsedHeaders.length, 1);
  assert.match(unparsedHeaders[0], /2027/);
});

await test('5b. newestPageDate comes from parsed HEADERS, not rows (Codex P1 regression)', () => {
  // Parseable August header whose table rows are malformed (3 cells): section
  // yields zero pardons and unparsedHeaders stays empty. newestPageDate must
  // still report 2026-08-14 so the staleness tripwire can compare against DB.
  const html = page(`
    <h3>January 15, 2026 - 12 Pardons</h3>
    <table><tbody>${personRow('Old Row')}</tbody></table>
    <h3>August 14, 2026 – 5 Pardons</h3>
    <table><tbody><tr><td>Broken Person</td><td>District</td><td>Sentence</td></tr></tbody></table>
  `);
  const { pardons, unparsedHeaders, newestPageDate } = parseDOJHtml(html);
  assert.equal(pardons.length, 1);
  assert.equal(unparsedHeaders.length, 0);
  assert.equal(newestPageDate, '2026-08-14');
});

await test('6. Non-date h3 (no year) does not trip unparsedHeaders', () => {
  const html = page(`
    <h3>Frequently Asked Questions</h3>
    <h3>January 16, 2026 - 1 Pardon</h3>
    <table><tbody>${personRow('Real Person')}</tbody></table>
  `);
  const { pardons, unparsedHeaders } = parseDOJHtml(html);
  assert.equal(pardons.length, 1);
  assert.equal(unparsedHeaders.length, 0);
});

// ---------- Existing behaviors that must not regress ----------

await test('7. Group pardon proclamation paragraph still detected', () => {
  const html = page(`
    <h3>January 20, 2025 - 1 Pardon</h3>
    <p><a href="/some/proclamation">Granting Pardon to Certain Individuals (January 6)</a></p>
  `);
  const { pardons } = parseDOJHtml(html);
  assert.equal(pardons.length, 1);
  assert.equal(pardons[0].recipient_type, 'group');
});

await test('8. Rows with fewer than 4 cells and anchor-only h3s are skipped', () => {
  const html = page(`
    <h3></h3>
    <h3>May 27, 2025 - 2 Pardons</h3>
    <table><tbody>
      <tr><td>Incomplete Row</td><td>x</td></tr>
      ${personRow('Complete Row')}
    </tbody></table>
  `);
  const { pardons, unparsedHeaders } = parseDOJHtml(html);
  assert.equal(pardons.length, 1);
  assert.equal(pardons[0].recipient_name, 'Complete Row');
  assert.equal(unparsedHeaders.length, 0);
});

await test('9. Warrant relative URL is absolutized and source_key is stable', () => {
  const html = page(`
    <h3>May 27, 2025 - 2 Pardons</h3>
    <table><tbody>${personRow('Url Person', '/pardon/media/999/dl?inline')}</tbody></table>
  `);
  const { pardons } = parseDOJHtml(html);
  assert.equal(pardons[0].primary_source_url, 'https://www.justice.gov/pardon/media/999/dl?inline');
  assert.equal(pardons[0].source_key.length, 16);
});

// ---------- ADO-590: mixed pardon/commutation sections ----------

const SEPT3_COMMUTATIONS = ['Molly Ann Bloom', 'John Dougherty', 'Holly Leanne Frantzen', 'Kevin Harden', 'Jerry Haymon', 'Shemika Alfrida Williams'];
const sept3Section = fs.readFileSync(new URL('./doj-mixed-section-2026-09-03.fixture.html', import.meta.url), 'utf8');
// DOJ drops the link title on some rows (62 of 169 on September 23, 2026): the warrant PDF must decide then
const sept3NoLinkTitles = sept3Section.replace(/ title="[^"]*"/g, '');

// Minimal PDFs shaped like the DOJ warrant scans
function pdf(parts) {
  return Buffer.concat(parts.map(p => (Buffer.isBuffer(p) ? p : Buffer.from(p, 'latin1'))));
}
function directInfoPdf(infoDict) {
  return pdf([`%PDF-1.7\r1 0 obj\r<</Type/Catalog>>\rendobj\r9 0 obj\r${infoDict}\rendobj\rtrailer\r<</Root 1 0 R/Info 9 0 R>>\r%%EOF`]);
}
function objStmInfoPdf(infoDict) {
  const body = `226 0 ${infoDict}`;
  const packed = zlib.deflateSync(Buffer.from(body, 'latin1'));
  return pdf([
    `%PDF-1.7\n50 0 obj\n<</Filter/FlateDecode/First 6/Length ${packed.length}/N 1/Type/ObjStm>>stream\r\n`,
    packed,
    `\r\nendstream\nendobj\n60 0 obj\n<</Type/XRef/Root 1 0 R/Info 226 0 R/Size 227>>stream\r\nendstream\nendobj\n%%EOF`,
  ]);
}
function utf16Hex(text) {
  return Buffer.from(`﻿${text}`, 'utf16le').swap16().toString('hex').toUpperCase();
}
function fakeFetch(routes, calls = []) {
  return async (url) => {
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    if (route.throws) throw new Error(route.throws);
    const headers = route.filename ? { 'content-disposition': `inline; filename=${route.filename}` } : {};
    return new Response(route.body ?? directInfoPdf('<</Creator(HP Scan)>>'), { status: 200, headers });
  };
}

await test('10. Mixed-heading section (September 3, 2026 fixture) types each row from its warrant link: 23 pardons, 6 commutations', () => {
  const { pardons, unparsedHeaders } = parseDOJHtml(page(sept3Section));
  assert.equal(unparsedHeaders.length, 0);
  assert.equal(pardons.length, 29);
  assert.ok(pardons.every(p => p.pardon_date === '2026-09-03'));
  assert.equal(pardons.filter(p => p.clemency_type === 'pardon').length, 23);
  assert.deepEqual(pardons.filter(p => p.clemency_type === 'commutation').map(p => p.recipient_name).sort(), [...SEPT3_COMMUTATIONS].sort());
});

await test('11. Mixed heading without link titles leaves rows untyped (never the heading type); single-type headings unchanged', () => {
  const { pardons } = parseDOJHtml(page(`${sept3NoLinkTitles}
    <h3>September 8, 2026 - 1 Commutation</h3>
    <table><tbody>${personRow('Heading Typed')}</tbody></table>`));
  const sept3 = pardons.filter(p => p.pardon_date === '2026-09-03');
  assert.equal(sept3.length, 29);
  assert.ok(sept3.every(p => p.clemency_type === null), 'no mixed-section row may take the heading type');
  assert.equal(pardons.find(p => p.recipient_name === 'Heading Typed').clemency_type, 'commutation');
});

await test('12. Warrant labels name the type in every DOJ format seen so far', () => {
  assert.equal(clemencyTypeFromWarrantText('2026-09-03_Pardon_Warrant_Adamiak'), 'pardon');
  assert.equal(clemencyTypeFromWarrantText('2026-09-03_Commutation_Warrant_Bloom.pdf'), 'commutation');
  assert.equal(clemencyTypeFromWarrantText('Commutation Warrant - Larry Hoover_signed 5.28.25'), 'commutation');
  assert.equal(clemencyTypeFromWarrantText('Pardon Warrant - Kentrell Gaulden.signed 5.28.25'), 'pardon');
  assert.equal(clemencyTypeFromWarrantText('2025-05-28 Pardon KEVIN ERIC BAISDEN'), 'pardon');
  assert.equal(clemencyTypeFromWarrantText('2026-09-03 Commutation Warrant Molly Ann Bloom'), 'commutation');
  assert.equal(clemencyTypeFromWarrantText('Pardon and Commutation Warrant'), null, 'both types named');
  assert.equal(clemencyTypeFromWarrantText('Warrant scan 0041'), null, 'no type named');
  assert.equal(clemencyTypeFromWarrantText('Pardonnet Warrant'), null, 'type word inside a name');
  assert.equal(clemencyTypeFromWarrantText(null), null);
});

await test('13. PDF Title is read from a direct Info object, a UTF-16 hex string, a compressed object stream, or XMP', () => {
  assert.equal(extractPdfTitle(directInfoPdf('<</Creator(HP Scan)/Title(2026-09-03 Pardon Warrant Louis Olerio \\(Jr.\\))>>')), '2026-09-03 Pardon Warrant Louis Olerio (Jr.)');
  assert.equal(extractPdfTitle(directInfoPdf(`<</Title<${utf16Hex('2026-09-03 Commutation Warrant Kevin Harden')}>>>`)), '2026-09-03 Commutation Warrant Kevin Harden');
  assert.equal(extractPdfTitle(objStmInfoPdf('<</Creator(HP Scan)/Title(2026-09-03 Commutation Warrant John Dougherty)>>')), '2026-09-03 Commutation Warrant John Dougherty');
  assert.equal(
    extractPdfTitle(pdf(['%PDF-1.7\n<x:xmpmeta><dc:title><rdf:Alt><rdf:li xml:lang="x-default">2026-09-03 Commutation Warrant Jerry Haymon &amp; Co</rdf:li></rdf:Alt></dc:title></x:xmpmeta>\n%%EOF'])),
    '2026-09-03 Commutation Warrant Jerry Haymon & Co',
  );
  // Adamiak's real shape: Info in an object stream with no Title
  assert.equal(extractPdfTitle(objStmInfoPdf("<</CreationDate(D:20260908103313-04'00')/Creator(HP Scan)/Producer(Adobe Acrobat \\(32-bit\\) 26 Paper Capture Plug-in)>>")), null);
  assert.equal(extractPdfTitle(Buffer.from('not a pdf')), null);
});

await test('14. Warrant resolution: PDF Title first, then the download filename; disagreement and failures resolve to null', async () => {
  const u = (n) => `https://www.justice.gov/pardon/media/${n}/dl?inline`;
  const fetchImpl = fakeFetch({
    [u(1)]: { body: directInfoPdf('<</Title(2026-09-03 Commutation Warrant Molly Ann Bloom)>>'), filename: '2026-09-03_Commutation_Warrant_Bloom.pdf' },
    [u(2)]: { body: objStmInfoPdf('<</Creator(HP Scan)>>'), filename: '2026-09-03_Pardon_Warrant_Adamiak.pdf' },
    [u(3)]: { filename: '"Commutation Warrant - Larry Hoover_signed 5.28.25.pdf"' },
    [u(4)]: { body: directInfoPdf('<</Title(2026-09-03 Pardon Warrant X)>>'), filename: '2026-09-03_Commutation_Warrant_X.pdf' },
    [u(5)]: { throws: 'socket hang up' },
    [u(6)]: {},
    [u(7)]: { body: '<html><body>Access denied</body></html>', filename: '2026-09-03_Pardon_Warrant_Bot.pdf' },
  });
  const statusFetch = (status) => async () => new Response('busy', { status });
  assert.equal((await resolveWarrantClemencyType(u(1), { fetchImpl })).type, 'commutation');
  assert.equal((await resolveWarrantClemencyType(u(2), { fetchImpl })).type, 'pardon');
  assert.equal((await resolveWarrantClemencyType(u(3), { fetchImpl })).type, 'commutation');
  const conflict = await resolveWarrantClemencyType(u(4), { fetchImpl });
  assert.equal(conflict.type, null);
  assert.equal(conflict.retryable, false);
  assert.match(conflict.detail, /disagree/);
  const noType = await resolveWarrantClemencyType(u(6), { fetchImpl });
  assert.equal(noType.retryable, false, 'a readable warrant that names no type is final');
  assert.match(noType.detail, /no type in PDF Title \(none\) or filename \(none\)/);
  // Temporary failures: retryable, never a type
  const thrown = await resolveWarrantClemencyType(u(5), { fetchImpl });
  assert.deepEqual([thrown.type, thrown.retryable], [null, true]);
  assert.match(thrown.detail, /socket hang up/);
  for (const status of [408, 429, 500, 503]) {
    const r = await resolveWarrantClemencyType(u(9), { fetchImpl: statusFetch(status) });
    assert.deepEqual([r.type, r.retryable], [null, true], `HTTP ${status} should retry`);
  }
  // A dead link or a bot wall can clear up, so they retry too; insertPardons bounds how often (Codex P1 on #153)
  for (const status of [403, 404]) {
    const r = await resolveWarrantClemencyType(u(9), { fetchImpl: statusFetch(status) });
    assert.deepEqual([r.type, r.retryable], [null, true], `HTTP ${status} should retry`);
    assert.match(r.detail, new RegExp(`HTTP ${status}`));
  }
  const botPage = await resolveWarrantClemencyType(u(7), { fetchImpl });
  assert.deepEqual([botPage.type, botPage.retryable], [null, true], 'a 200 HTML page is not a warrant, even with a typed filename, and may be a bot check');
  assert.match(botPage.detail, /not a PDF/);
  const calls = [];
  const noLink = await resolveWarrantClemencyType(null, { fetchImpl: fakeFetch({}, calls) });
  assert.deepEqual([noLink.type, noLink.retryable], [null, false]);
  assert.equal(calls.length, 0, 'no fetch without a warrant link');
});

await test('15. Without link titles, the warrant PDFs still type September 3 as 23 pardons and 6 commutations', async () => {
  // Warrant filenames as DOJ serves them (Content-Disposition = the link title + .pdf)
  const routes = {};
  for (const m of sept3Section.matchAll(/href="([^"]+)"[^>]*title="([^"]+)"/g)) {
    routes[`https://www.justice.gov${m[1]}`] = { filename: m[2].endsWith('.pdf') ? m[2] : `${m[2]}.pdf` };
  }
  const { pardons } = parseDOJHtml(page(sept3NoLinkTitles));
  const fetchImpl = fakeFetch(routes);
  for (const p of pardons) assert.equal((await typeRowFromWarrant(p, { fetchImpl })).outcome, 'typed', `${p.recipient_name} was not typed`);
  assert.equal(pardons.filter(p => p.clemency_type === 'pardon').length, 23);
  assert.deepEqual(pardons.filter(p => p.clemency_type === 'commutation').map(p => p.recipient_name).sort(), [...SEPT3_COMMUTATIONS].sort());
});

await test('16. A warrant naming no type falls back to pardon; a temporary failure leaves the row untyped for a retry', async () => {
  const row = { recipient_name: 'Nobody Known', clemency_type: null, primary_source_url: 'https://www.justice.gov/pardon/media/7/dl?inline' };
  const result = await typeRowFromWarrant(row, { fetchImpl: fakeFetch({ [row.primary_source_url]: {} }) });
  assert.equal(result.outcome, 'fallback');
  assert.equal(row.clemency_type, 'pardon');
  assert.match(result.detail, /no type in PDF Title/);

  const down = { recipient_name: 'Server Down', clemency_type: null, primary_source_url: 'https://www.justice.gov/pardon/media/8/dl?inline' };
  const retry = await typeRowFromWarrant(down, { fetchImpl: fakeFetch({ [down.primary_source_url]: { throws: 'The operation was aborted due to timeout' } }) });
  assert.equal(retry.outcome, 'retry');
  assert.equal(down.clemency_type, null, 'a guess would be permanent: later runs skip existing rows');
});

await test('17. insertPardons flags a fallback row, holds an unreadable-warrant row for the next run, and fetches warrants for new rows only', async () => {
  const writes = { pardons: [], pipeline_skips: [] };
  const existingKeys = new Set(['dup-key']);
  let nextId = 900;
  const supabase = {
    from(table) {
      const q = { filters: {} };
      q.select = () => q;
      q.eq = (col, val) => { q.filters[col] = val; return q; };
      q.maybeSingle = async () => ({ data: existingKeys.has(q.filters.source_key) ? { id: 1, primary_source_url: 'https://www.justice.gov/stored' } : null, error: null });
      q.limit = async () => ({ data: [], error: null }); // no earlier warrant holds
      q.insert = (row) => { writes[table].push(row); return q; };
      q.single = async () => ({ data: { id: nextId++ }, error: null });
      return q;
    },
  };
  const url = (n) => `https://www.justice.gov/pardon/media/${n}/dl?inline`;
  const calls = [];
  const fetchImpl = fakeFetch({
    [url(1)]: {},
    [url(2)]: { filename: '2026-09-03_Commutation_Warrant_Two.pdf' },
    [url(4)]: { throws: 'The operation was aborted due to timeout' },
  }, calls);
  const rows = [
    { recipient_name: 'Untyped New', clemency_type: null, primary_source_url: url(1), pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'k1' },
    { recipient_name: 'Typed By Pdf', clemency_type: null, primary_source_url: url(2), pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'k2' },
    { recipient_name: 'Already In Db', clemency_type: null, primary_source_url: url(3), pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'dup-key' },
    { recipient_name: 'Warrant Timed Out', clemency_type: null, primary_source_url: url(4), pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'k4' },
  ];
  const stats = await insertPardons(supabase, rows, { fetchImpl });
  assert.equal(stats.inserted, 2);
  assert.equal(stats.skipped_duplicate, 1);
  assert.equal(stats.type_fallbacks, 1);
  assert.equal(stats.type_retries, 1);
  assert.deepEqual(writes.pardons.map(p => [p.recipient_name, p.clemency_type]), [['Untyped New', 'pardon'], ['Typed By Pdf', 'commutation']]);
  assert.ok(!calls.includes(url(3)), 'an existing row must not cost a warrant fetch');
  assert.equal(writes.pipeline_skips.length, 2);
  const [fallbackSkip, retrySkip] = writes.pipeline_skips;
  assert.equal(fallbackSkip.pipeline, PIPELINES.PARDONS_INGEST);
  assert.equal(fallbackSkip.reason, REASONS.CLEMENCY_TYPE_UNKNOWN);
  assert.equal(fallbackSkip.entity_type, 'pardon');
  assert.equal(fallbackSkip.entity_id, '900');
  assert.equal(fallbackSkip.metadata.inserted_as, 'pardon');
  assert.equal(fallbackSkip.metadata.warrant_url, url(1));
  assert.equal(retrySkip.pipeline, PIPELINES.PARDONS_INGEST);
  assert.equal(retrySkip.reason, REASONS.API_ERROR);
  assert.equal(retrySkip.entity_id, null, 'held row has no id yet');
  assert.equal(retrySkip.metadata.recipient_name, 'Warrant Timed Out');
  assert.match(retrySkip.metadata.detail, /timeout/);
});

await test('18. An unreadable warrant holds its row for MAX_WARRANT_HOLDS runs, then inserts it as pardon and flags it', async () => {
  const writes = { pardons: [], pipeline_skips: [] };
  // Earlier holds per source_key, as pipeline_skips api_error rows
  const holds = { k0: 0, k2: 2, k3: MAX_WARRANT_HOLDS };
  const lookups = [];
  let nextId = 700;
  const supabase = {
    from(table) {
      const q = { filters: {} };
      q.select = () => q;
      q.eq = (col, val) => { q.filters[col] = val; return q; };
      q.maybeSingle = async () => ({ data: null, error: null });
      q.limit = async (n) => {
        lookups.push({ table, ...q.filters, limit: n });
        const h = holds[q.filters['metadata->>source_key']];
        return { data: Array.from({ length: Math.min(h, n) }, (_, i) => ({ id: i })), error: null };
      };
      q.insert = (row) => { writes[table].push(row); return q; };
      q.single = async () => ({ data: { id: nextId++ }, error: null });
      return q;
    },
  };
  const botWall = async () => new Response('<html>Checking your browser</html>', { status: 200 });
  const row = (key) => ({ recipient_name: `Row ${key}`, clemency_type: null, primary_source_url: `https://www.justice.gov/pardon/media/${key}/dl?inline`, pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: key });
  const stats = await insertPardons(supabase, ['k0', 'k2', 'k3'].map(row), { fetchImpl: botWall });

  assert.deepEqual(writes.pardons.map(p => [p.source_key, p.clemency_type]), [['k3', 'pardon']], 'only the row past the hold limit is inserted');
  assert.equal(stats.type_retries, 2, 'a first hold and a hold below the limit both hold');
  assert.equal(stats.type_fallbacks, 1);
  const lookup = lookups.find(l => l['metadata->>source_key'] === 'k3');
  assert.deepEqual([lookup.table, lookup.pipeline, lookup.reason, lookup.limit], ['pipeline_skips', PIPELINES.PARDONS_INGEST, REASONS.API_ERROR, MAX_WARRANT_HOLDS]);
  const flagged = writes.pipeline_skips.find(s => s.reason === REASONS.CLEMENCY_TYPE_UNKNOWN);
  assert.equal(flagged.entity_id, '700');
  assert.match(flagged.metadata.detail, new RegExp(`not a PDF.*still unreadable after ${MAX_WARRANT_HOLDS + 1} runs`));
  const held = writes.pipeline_skips.filter(s => s.reason === REASONS.API_ERROR).map(s => s.metadata.source_key);
  assert.deepEqual(held, ['k0', 'k2'], 'each held row writes the api_error skip the next run counts');
});

// A Supabase mock whose hold-count lookup fails; failWrites names pipeline_skips reasons whose insert fails.
function skipsDownSupabase(writes, failWrites = []) {
  return {
    from(table) {
      const q = { filters: {} };
      q.select = () => q;
      q.eq = (col, val) => { q.filters[col] = val; return q; };
      q.maybeSingle = async () => ({ data: null, error: null });
      q.limit = async () => ({ data: null, error: { message: 'relation unavailable' } });
      q.insert = (row) => {
        if (table === 'pipeline_skips' && failWrites.includes(row.reason)) {
          return { then: (resolve) => resolve({ error: { message: 'insert denied' } }) };
        }
        writes[table].push(row);
        return q;
      };
      q.single = async () => ({ data: { id: 710 }, error: null });
      return q;
    },
  };
}

await test('19. A failed hold-count lookup still holds the row (never a guess on one bad fetch) and fails the run, also when the hold cannot be written', async () => {
  const botWall = async () => new Response('<html>Checking your browser</html>', { status: 200 });
  const row = () => ({ recipient_name: 'Row kerr', clemency_type: null, primary_source_url: 'https://www.justice.gov/pardon/media/kerr/dl?inline', pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'kerr' });

  // Lookup down, hold write works: held, run fails, not counted as a quiet hold.
  let writes = { pardons: [], pipeline_skips: [] };
  let stats = await insertPardons(skipsDownSupabase(writes), [row()], { fetchImpl: botWall });
  assert.equal(writes.pardons.length, 0, 'held, not guessed');
  assert.equal(stats.type_retries, 1);
  assert.deepEqual(stats.hold_count_unknown, ['Row kerr']);
  assert.deepEqual(writes.pipeline_skips.map(s => s.reason), [REASONS.API_ERROR]);
  assert.deepEqual(stats.by_date['2026-09-03'], { total: 1, held: 0, duplicate: 0 }, 'not a bounded hold, so it does not quiet the staleness check');
  assert.equal(ingestTripwires(stats).length, 1);
  assert.match(ingestTripwires(stats)[0], new RegExp(`could not be counted.*${MAX_WARRANT_HOLDS}-run limit is not enforced: Row kerr`));

  // Lookup down and hold write fails: still held (never guessed), run fails.
  writes = { pardons: [], pipeline_skips: [] };
  stats = await insertPardons(skipsDownSupabase(writes, [REASONS.API_ERROR]), [row()], { fetchImpl: botWall });
  assert.equal(writes.pardons.length, 0, 'held, not guessed');
  assert.equal(stats.type_retries, 1);
  assert.equal(stats.type_fallbacks, 0);
  assert.deepEqual(stats.hold_unrecorded, ['Row kerr']);
  assert.deepEqual(writes.pipeline_skips, []);
  assert.equal(ingestTripwires(stats).length, 1);
  assert.match(ingestTripwires(stats)[0], /held although the hold could not be recorded.*Row kerr/);
});

await test('20. Held rows on the newest DOJ date keep the staleness tripwire quiet; anything else newer than the DB still trips it', async () => {
  const writes = { pardons: [], pipeline_skips: [] };
  const supabase = {
    from(table) {
      const q = { filters: {} };
      q.select = () => q;
      q.eq = (col, val) => { q.filters[col] = val; return q; };
      q.maybeSingle = async () => ({ data: null, error: null });
      q.limit = async () => ({ data: [], error: null });
      q.insert = (row) => { writes[table].push(row); return q; };
      return q;
    },
  };
  const botWall = async () => new Response('<html>Checking your browser</html>', { status: 200 });
  const row = (key, date) => ({ recipient_name: `Row ${key}`, clemency_type: null, primary_source_url: `https://www.justice.gov/pardon/media/${key}/dl?inline`, pardon_date: date, source_system: 'doj_opa', source_key: key });
  const stats = await insertPardons(supabase, [row('a', '2026-09-02'), row('b', '2026-09-03'), row('c', '2026-09-01')], { fetchImpl: botWall });
  assert.equal(stats.inserted, 0);
  assert.equal(stats.type_retries, 3);
  assert.deepEqual(stats.by_date['2026-09-03'], { total: 1, held: 1, duplicate: 0 });

  const page = '2026-09-03';
  const day = (d) => ({ errors: 0, by_date: { [page]: d } });
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: '2026-08-20', stats }), 'held');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: null, stats }), 'held');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: '2026-08-20', stats: day({ total: 3, held: 2, duplicate: 1 }) }), 'held', 'held or already in the DB');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: '2026-08-20', stats: { ...stats, errors: 2 } }), 'stale', 'one held row must not hide failed inserts');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: '2026-08-20', stats: day({ total: 3, held: 1, duplicate: 0 }) }), 'stale', 'rows on the newest date that were neither held nor in the DB');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: '2026-08-20', stats: { errors: 0, by_date: { '2026-09-02': { total: 1, held: 1, duplicate: 0 } } } }), 'stale', 'held rows on an older date do not cover a newer section');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: '2026-08-20', stats: day({ total: 0, held: 0, duplicate: 0 }) }), 'stale');
  assert.equal(stalenessVerdict({ newestPageDate: page, newestDbDate: page, stats: day({ total: 1, held: 0, duplicate: 1 }) }), 'fresh');
});

await test('21. A hold whose skip row could not be written still holds the row (no guess) and fails the run, so it can never stay green while the grant never lands', async () => {
  const writes = { pardons: [], pipeline_skips: [] };
  let apiErrorWrites = 0;
  const supabase = {
    from(table) {
      const q = { filters: {} };
      q.select = () => q;
      q.eq = (col, val) => { q.filters[col] = val; return q; };
      q.maybeSingle = async () => ({ data: null, error: null });
      q.limit = async () => ({ data: [], error: null });
      q.insert = (row) => {
        if (table === 'pipeline_skips' && row.reason === REASONS.API_ERROR) {
          apiErrorWrites++;
          return { then: (resolve) => resolve({ error: { message: 'insert denied' } }) };
        }
        writes[table].push(row);
        return q;
      };
      q.single = async () => ({ data: { id: 720 }, error: null });
      return q;
    },
  };
  const botWall = async () => new Response('<html>Checking your browser</html>', { status: 200 });
  const row = { recipient_name: 'Row nohold', clemency_type: null, primary_source_url: 'https://www.justice.gov/pardon/media/nohold/dl?inline', pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'nohold' };
  const stats = await insertPardons(supabase, [row], { fetchImpl: botWall });

  assert.equal(apiErrorWrites, 1, 'the hold was attempted');
  assert.equal(writes.pardons.length, 0, 'held, not guessed: the only guessed insert is past a counted 3-hold history');
  assert.equal(stats.type_retries, 1);
  assert.equal(stats.type_fallbacks, 0);
  assert.deepEqual(stats.hold_unrecorded, ['Row nohold']);
  assert.deepEqual(stats.by_date['2026-09-03'], { total: 1, held: 0, duplicate: 0 }, 'an unrecorded hold does not quiet the staleness check');
  assert.equal(stalenessVerdict({ newestPageDate: '2026-09-03', newestDbDate: '2026-08-20', stats }), 'stale');
  assert.match(ingestTripwires(stats).join(' | '), /1 row\(s\) held although the hold could not be recorded.*Row nohold/);

  // recordSkip reports whether the row was written
  const ok = { from: () => ({ insert: async () => ({ error: null }) }) };
  const denied = { from: () => ({ insert: async () => ({ error: { message: 'denied' } }) }) };
  const throws = { from: () => ({ insert: async () => { throw new Error('network'); } }) };
  const skip = { pipeline: PIPELINES.PARDONS_INGEST, reason: REASONS.API_ERROR };
  assert.equal(await recordSkip(ok, skip), true);
  assert.equal(await recordSkip(denied, skip), false);
  assert.equal(await recordSkip(throws, skip), false);
  assert.equal(await recordSkip(null, skip), false);
});

await test('22. A guessed type whose review flag cannot be written counts as an error and fails the run', async () => {
  const url = (n) => `https://www.justice.gov/pardon/media/${n}/dl?inline`;
  const fetchImpl = fakeFetch({ [url('notype')]: {}, [url('over')]: { throws: 'The operation was aborted due to timeout' } });
  const rows = [
    { recipient_name: 'No Type', clemency_type: null, primary_source_url: url('notype'), pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'notype' },
    { recipient_name: 'Over Limit', clemency_type: null, primary_source_url: url('over'), pardon_date: '2026-09-03', source_system: 'doj_opa', source_key: 'over' },
  ];
  const writes = { pardons: [], pipeline_skips: [] };
  let nextId = 730;
  const supabase = {
    from(table) {
      const q = { filters: {} };
      q.select = () => q;
      q.eq = (col, val) => { q.filters[col] = val; return q; };
      q.maybeSingle = async () => ({ data: null, error: null });
      q.limit = async (n) => ({ data: Array.from({ length: n }, (_, i) => ({ id: i })), error: null }); // every row is past the hold limit
      q.insert = (row) => {
        if (table === 'pipeline_skips') return { then: (resolve) => resolve({ error: { message: 'pipeline_skips down' } }) };
        writes[table].push(row);
        return q;
      };
      q.single = async () => ({ data: { id: nextId++ }, error: null });
      return q;
    },
  };
  const stats = await insertPardons(supabase, rows, { fetchImpl });

  assert.deepEqual(writes.pardons.map(p => [p.source_key, p.clemency_type]), [['notype', 'pardon'], ['over', 'pardon']]);
  assert.equal(stats.type_fallbacks, 2);
  assert.equal(stats.errors, 2, 'an unflagged guess is an error');
  assert.deepEqual(stats.unflagged, ['No Type', 'Over Limit']);
  const trips = ingestTripwires(stats);
  assert.equal(trips.length, 1);
  assert.match(trips[0], /2 row\(s\) inserted as a guessed type without their review flag.*No Type, Over Limit/);
  assert.deepEqual(ingestTripwires({ unflagged: [], hold_count_unknown: [], hold_unrecorded: [] }), []);
});

// ---------- ADO-660: descriptive words in the heading, odd rows ----------

const dec2Section = fs.readFileSync(new URL('./doj-posthumous-section-2026-12-02.fixture.html', import.meta.url), 'utf8');

await test('23. "2 Posthumous Pardons" section (December 2, 2026 fixture) reads both rows, and the next section keeps its own type', () => {
  const { pardons, unparsedHeaders, newestPageDate } = parseDOJHtml(page(dec2Section));
  assert.deepEqual(unparsedHeaders, []);
  assert.equal(newestPageDate, '2026-12-02');
  assert.deepEqual(pardons.map(p => p.clemency_type), ['pardon', 'pardon', 'commutation', 'commutation', 'commutation']);
  assert.ok(pardons.every(p => p.pardon_date === '2026-12-02'));

  const [holiday, louis] = pardons;
  assert.equal(holiday.recipient_name, 'Eleanora Fagan, aka Billie Holiday');
  assert.equal(holiday.conviction_district, 'Eastern District of Pennsylvania');
  assert.equal(holiday.primary_source_url, 'https://www.justice.gov/pardon/media/1476031/dl?inline');

  assert.equal(louis.recipient_name, 'Joe Louis');
  assert.equal(louis.conviction_district, null, '"---" is DOJ for "none", not a value');
  assert.equal(louis.original_sentence, null);
  assert.equal(louis.offense_raw, 'All tax offenses against the United States');
  assert.equal(louis.primary_source_url, 'https://www.federalregister.gov/documents/2026/12/08/2026-24997/granting-pardon-to-joe-louis');
});

await test('24. Descriptive words before the type are accepted, and the type is still read from the heading', () => {
  const cases = [
    ['December 2, 2026 – 1 Posthumous Commutation', 'commutation'],
    ['December 2, 2026 - 2 Full and Unconditional Pardons', 'pardon'],
    ['December 2, 2026 - 3 Pre-emptive Pardons', 'pre_emptive'],
    ['December 2, 2026 – 3 Pre\u2011emptive Pardons', 'pre_emptive'], // non-breaking hyphen
    ['December 2, 2026 - 2 Posthumous Pardons (Amended)', 'pardon'],
    ['December 2, 2026 - 2 Posthumous Pardons and 1 Conditional Commutation', null], // both types: the warrant decides
  ];
  for (const [heading, type] of cases) {
    const { pardons, unparsedHeaders } = parseDOJHtml(page(`<h3>${heading}</h3><table><tbody>${personRow('Any Person')}</tbody></table>`));
    assert.deepEqual(unparsedHeaders, [], heading);
    assert.equal(pardons[0].pardon_date, '2026-12-02', heading);
    assert.equal(pardons[0].clemency_type, type, heading);
  }
});

await test('25. A heading without a readable date, or that is not a grant, still lands in unparsedHeaders (the run fails), whatever words it uses', () => {
  const headings = [
    'Sometime in 2027 – 2 Posthumous Pardons', // new Date('Sometime in 2027') is January 1, 2027
    'December 2026 – 2 Pardons',
    'December 2, 2026 – Two Posthumous Pardons',
    'December 2, 2026 – 2 Posthumous Reprieves',
    'December 2, 26 – 2 Pardons',
    'December 2 – 2 Pardons',
    'December 2, 2026 – 2 Revoked Pardons',
    'December 2, 2026 – 2 Pardons (Rescinded)',
  ];
  for (const heading of headings) {
    const { pardons, unparsedHeaders } = parseDOJHtml(page(`<h3>${heading}</h3><table><tbody>${personRow('Dropped Person')}</tbody></table>`));
    assert.equal(unparsedHeaders.length, 1, heading);
    assert.equal(pardons.length, 0, heading);
  }
});

await test('26. Tidying a name for display never changes its source_key, so rows already stored are not inserted again', () => {
  // Row 204 on PROD: DOJ typed a non-breaking space plus a space, and its key was stored from that text
  const { pardons } = parseDOJHtml(page(`<h3>December 2, 2026 - 59 Pardons</h3><table><tbody>${personRow('Gordon W.&nbsp; Lindamood')}</tbody></table>`));
  assert.equal(pardons[0].recipient_name, 'Gordon W. Lindamood');
  assert.equal(pardons[0].source_key, '42d5b893f0ceff1d');
});

// ---------- ADO-661: warrant links DOJ posts later ----------

const LINK = 'https://www.justice.gov/pardon/media/77/dl?inline';

/** Supabase mock over an in-memory pardons table, with the filters insertPardons uses. */
function tableSupabase(rows, { updateError = null, beforeUpdate = () => {} } = {}) {
  const writes = { inserts: [], updates: [], skips: [] };
  const supabase = {
    from(table) {
      const filters = [];
      let patch = null;
      const matches = () => rows.filter(r => filters.every(([col, val]) => r[col] === val));
      const q = {
        select: () => q,
        eq: (col, val) => { filters.push([col, val]); return q; },
        is: (col, val) => { filters.push([col, val]); return q; },
        maybeSingle: async () => ({ data: matches()[0] ? { ...matches()[0] } : null, error: null }),
        insert: (row) => { (table === 'pipeline_skips' ? writes.skips : writes.inserts).push(row); return q; },
        single: async () => ({ data: { id: 999 }, error: null }),
        update: (values) => { patch = values; return q; },
        then: (resolve) => {
          if (!patch) return resolve({ data: null, error: null });
          if (updateError) return resolve({ data: null, error: updateError });
          beforeUpdate(rows);
          const hit = matches();
          hit.forEach(r => Object.assign(r, patch));
          writes.updates.push({ patch, ids: hit.map(r => r.id) });
          return resolve({ data: hit.map(r => ({ id: r.id })), error: null });
        },
      };
      return q;
    },
  };
  return { supabase, writes };
}

const storedRow = (link) => ({ id: 180, recipient_name: 'Stored Name', source_system: 'doj_opa', source_key: 'k180', primary_source_url: link, summary_neutral: 'Written up' });
const pageRow = (link) => ({ recipient_name: 'Page Name', pardon_date: '2026-12-02', clemency_type: 'pardon', source_system: 'doj_opa', source_key: 'k180', primary_source_url: link });

await test('27. A stored row with an empty link gets the link DOJ now has, and nothing else changes', async () => {
  const rows = [storedRow(null)];
  const { supabase, writes } = tableSupabase(rows);
  const stats = await insertPardons(supabase, [pageRow(LINK)]);
  assert.equal(stats.links_added, 1);
  assert.equal(stats.skipped_duplicate, 1);
  assert.equal(stats.inserted, 0);
  assert.deepEqual(rows, [storedRow(LINK)]);
  assert.deepEqual(writes.updates, [{ patch: { primary_source_url: LINK }, ids: [180] }]);
  assert.deepEqual(writes.inserts, []);
  assert.deepEqual(ingestTripwires(stats), []);

  const again = await insertPardons(supabase, [pageRow(LINK)]);
  assert.equal(again.links_added, 0, 'the next run has nothing left to add');
});

await test('28. A stored link is never changed, also when it was saved between the read and the write', async () => {
  const kept = 'https://www.justice.gov/pardon/media/1/dl?inline';
  let rows = [storedRow(kept)];
  let mock = tableSupabase(rows);
  let stats = await insertPardons(mock.supabase, [pageRow(LINK)]);
  assert.equal(stats.links_added, 0);
  assert.deepEqual(rows, [storedRow(kept)]);
  assert.deepEqual(mock.writes.updates, []);

  rows = [storedRow(null)];
  mock = tableSupabase(rows, { beforeUpdate: (r) => { r[0].primary_source_url = kept; } });
  stats = await insertPardons(mock.supabase, [pageRow(LINK)]);
  assert.equal(stats.links_added, 0);
  assert.deepEqual(rows, [storedRow(kept)]);
});

await test('29. While DOJ still has no link, the stored row is left alone', async () => {
  const rows = [storedRow(null)];
  const { supabase, writes } = tableSupabase(rows);
  const stats = await insertPardons(supabase, [pageRow(null)]);
  assert.equal(stats.links_added, 0);
  assert.equal(stats.skipped_duplicate, 1);
  assert.deepEqual(rows, [storedRow(null)]);
  assert.deepEqual(writes, { inserts: [], updates: [], skips: [] });
});

await test('30. A link the database refuses is logged and fails the run', async () => {
  const rows = [storedRow(null)];
  const { supabase, writes } = tableSupabase(rows, { updateError: { message: 'update denied', code: '42501' } });
  const stats = await insertPardons(supabase, [pageRow(LINK)]);
  assert.equal(stats.links_added, 0);
  assert.equal(stats.errors, 1);
  assert.match(ingestTripwires(stats)[0], /Page Name \(warrant link not added: update denied\)/);
  assert.equal(writes.skips[0].reason, REASONS.INSERT_FAILED);
  assert.equal(writes.skips[0].metadata.error_code, '42501');
  assert.deepEqual(writes.inserts, [], 'never inserted a second time');
});

await test('31. DOJ page fetch: a 401 is retried once, a second 401 fails, any other error is not retried', async () => {
  const answers = (...statuses) => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      const status = statuses[calls.length - 1];
      return new Response(status === 200 ? '<html>ok</html>' : 'no', { status });
    };
    return { calls, opts: { fetchImpl, retryWaitMs: 1 } };
  };

  let doj = answers(401, 200);
  assert.equal(await fetchDOJPage(doj.opts), '<html>ok</html>');
  assert.equal(doj.calls.length, 2);

  doj = answers(401, 401, 200);
  await assert.rejects(fetchDOJPage(doj.opts), /DOJ fetch failed: 401/);
  assert.equal(doj.calls.length, 2, 'one retry only');

  doj = answers(500, 200);
  await assert.rejects(fetchDOJPage(doj.opts), /DOJ fetch failed: 500/);
  assert.equal(doj.calls.length, 1);

  doj = answers(200);
  assert.equal(await fetchDOJPage(doj.opts), '<html>ok</html>');
  assert.equal(doj.calls.length, 1);
});

console.log(`\ndoj-pardons-parser: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
