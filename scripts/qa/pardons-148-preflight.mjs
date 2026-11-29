#!/usr/bin/env node
// ADO-263: run right BEFORE applying migration 148 to an environment. Read-only.
//   npm run pardons:preflight-148 -- test     (or: prod)
// Lists what the migration's explicit lists would miss on that database:
//   - conviction_district values the normalizer would change that are not among the 34 fixes
//   - 'person' rows with a company name that are not among the 9 listed companies
// Exit 1 when anything is missing (add it to migration 148 before applying), else 0.
// Reads through the Supabase CLI v3 (`db query --read-only`), the same way read-only checks are run
// by hand, so it needs no database keys (set SUPABASE_CLI to the CLI's path if it is not at the
// npx-cache path CLAUDE.md documents). Selects names, types, keys and districts only.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeConvictionDistrict, recipientTypeForName } from '../lib/pardon-fields.js';

const out = (s) => process.stdout.write(`${s}\n`);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REFS = { test: 'wnrjrywpcadwutfykflu', prod: 'osjbulmltfpcoldydexg' };

/** A VALUES list of 2-column rows from migration 148, by its alias ('fix' or 'company'). */
function valuesList(sql, alias) {
  const end = sql.indexOf(`) AS ${alias}(`);
  const block = sql.slice(sql.lastIndexOf('(VALUES', end), end);
  const text = (s) => (s === 'NULL' ? null : s.slice(1, -1).replace(/''/g, "'"));
  return [...block.matchAll(/\(('(?:[^']|'')*'),\s*('(?:[^']|'')*'|NULL)\)/g)].map(([, a, b]) => [text(a), text(b)]);
}

/**
 * Migration 148's district fixes ([old, new]) and companies ([source_key, name]), plus the
 * source_system the company UPDATE also requires, all read from the migration file itself.
 */
export function migration148Lists(sql = fs.readFileSync(path.join(repo, 'migrations/148_pardons_data_quality.sql'), 'utf8')) {
  const text = sql.replace(/\r\n/g, '\n');
  const companySourceSystem = text.match(/WHERE p\.source_system = '([^']+)'\s+AND p\.source_key = company\.source_key/)?.[1];
  if (!companySourceSystem) throw new Error('migration 148: company UPDATE match keys not found');
  return { fixes: valuesList(text, 'fix'), companies: valuesList(text, 'company'), companySourceSystem };
}

// The migration retypes a row only when source_system, source_key AND the exact name all match.
const companyMatch = (sourceSystem, sourceKey, name) => JSON.stringify([sourceSystem, sourceKey, name]);

/**
 * What migration 148 would leave unfixed on a database with these rows.
 * @param {{ districts: string[], people: {source_system: string, source_key: string|null, recipient_name: string}[] }} rows
 *   districts = distinct conviction_district values; people = rows still typed 'person'
 * @returns {{ uncoveredDistricts: {value: string, normalized: string|null}[], uncoveredCompanies: object[] }}
 */
export function preflight148({ districts, people }, lists = migration148Lists()) {
  const fixed = new Set(lists.fixes.map(([old]) => old));
  const matched = new Set(lists.companies.map(([key, name]) => companyMatch(lists.companySourceSystem, key, name)));
  return {
    uncoveredDistricts: districts
      .map((value) => ({ value, normalized: normalizeConvictionDistrict(value) }))
      .filter(({ value, normalized }) => normalized !== value && !fixed.has(value)),
    uncoveredCompanies: people.filter((p) => recipientTypeForName(p.recipient_name) === 'organization'
      && !matched.has(companyMatch(p.source_system, p.source_key, p.recipient_name))),
  };
}

// The Supabase CLI v3 binary: SUPABASE_CLI, else the npx-cache path CLAUDE.md documents.
const DOCUMENTED_CLI = path.join(process.env.LOCALAPPDATA || '', 'npm-cache/_npx/b96a6bd565c470ce/node_modules/@supabase/cli-windows-x64/bin/supabase.exe');
function supabaseCli() {
  const cli = [process.env.SUPABASE_CLI, DOCUMENTED_CLI].find((p) => p && fs.existsSync(p));
  if (cli) return cli;
  out(`Supabase CLI v3 not found. Set SUPABASE_CLI to its supabase.exe (tried: ${process.env.SUPABASE_CLI ? `SUPABASE_CLI=${process.env.SUPABASE_CLI}` : 'SUPABASE_CLI not set'}; documented path ${DOCUMENTED_CLI}).`);
  return process.exit(2);
}

function readOnlyQuery(cli, ref, sql) {
  const raw = execFileSync(cli, ['db', 'query', `--remote=${ref}`, '--read-only', '-o', 'json', sql], { encoding: 'utf8' });
  const parsed = JSON.parse(raw.slice(raw.indexOf('{')));
  return parsed.rows ?? parsed;
}

async function main() {
  const env = process.argv[2];
  if (!REFS[env]) {
    out('usage: npm run pardons:preflight-148 -- test|prod');
    process.exit(2);
  }
  const ref = REFS[env];
  const cli = supabaseCli();
  const districts = readOnlyQuery(cli, ref,
    'SELECT DISTINCT conviction_district AS value FROM public.pardons WHERE conviction_district IS NOT NULL').map((r) => r.value);
  const people = readOnlyQuery(cli, ref,
    "SELECT id, source_system, source_key, recipient_name FROM public.pardons WHERE recipient_type = 'person'");
  const { uncoveredDistricts, uncoveredCompanies } = preflight148({ districts, people });

  out(`Migration 148 preflight on ${env.toUpperCase()}: ${districts.length} distinct districts, ${people.length} person rows`);
  for (const d of uncoveredDistricts) out(`  MISSING district fix: ${JSON.stringify(d.value)} -> ${JSON.stringify(d.normalized)}`);
  for (const c of uncoveredCompanies) out(`  MISSING company: id ${c.id} ${JSON.stringify(c.recipient_name)} (source_key ${c.source_key})`);
  if (uncoveredDistricts.length || uncoveredCompanies.length) {
    out('FAIL: add these to migration 148 before applying it here.');
    process.exit(1);
  }
  out('PASS: migration 148 covers every row on this database.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
