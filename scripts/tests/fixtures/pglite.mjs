// Shared helpers for the PGlite migration tests (scripts/tests/*-pglite.test.mjs): load PGlite, read
// a migration file, and a tiny named-test runner.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// Line endings normalised so tests can search the text whether git checked it out with CRLF or LF.
export const migration = (file) => fs.readFileSync(path.join(repo, 'migrations', file), 'utf8').replace(/\r\n/g, '\n');

/**
 * PGlite, or exit 0 with a SKIP line when it is not installed (it is not a declared dependency, so a
 * machine without it must not fail qa:smoke).
 */
export async function pgliteOrSkip(testName) {
  try {
    // Bare specifier: Node walks up parent folders, so a git worktree finds the main checkout's copy.
    return (await import('@electric-sql/pglite')).PGlite;
  } catch {
    process.stdout.write(`${testName}: SKIP (@electric-sql/pglite not installed)\n`);
    process.exit(0);
  }
}

/** Run sql as a database role, with the JWT role claim auth.role() reads, then reset. Returns the rows. */
export async function as(db, role, sql) {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.role', '${role}', false);`);
  try {
    return (await db.query(sql)).rows;
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.role', '', false);`);
  }
}

/**
 * Runs a whole migration file. Returns the NOTICE messages it raised and the first row of the
 * result whose first column is `verifyColumn` (the migration's closing verify SELECT).
 */
export async function applyMigration(db, sql, verifyColumn) {
  const notices = [];
  const results = await db.exec(sql, { onNotice: (n) => notices.push(n.message) });
  return { notices, verify: results.find((r) => r.fields[0]?.name === verifyColumn)?.rows[0] };
}

/**
 * Named tests that print "ok"/"FAIL" as they go. The first failure throws, which stops the file.
 * @returns {{test: (name: string, fn: () => Promise<void>) => Promise<void>, passed: () => number}}
 */
export function testRunner(out) {
  let passed = 0;
  return {
    test: async (name, fn) => {
      try { await fn(); passed += 1; out(`  ok  ${name}`); }
      catch (e) { out(`  FAIL ${name}`); throw e; }
    },
    passed: () => passed,
  };
}
