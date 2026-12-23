// The admin page's source as one text, for the tests that read it. With no arguments: every script in src/admin.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const adminDir = fileURLToPath(new URL('../../src/admin/', import.meta.url));

export function readAdminSource(...files) {
  const names = files.length
    ? files
    : readdirSync(adminDir, { recursive: true }).filter((name) => /\.jsx?$/.test(name)).sort();
  return names.map((name) => readFileSync(`${adminDir}${name}`, 'utf8').replace(/\r\n/g, '\n')).join('\n');
}
