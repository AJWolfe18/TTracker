#!/usr/bin/env node
// ADO-640 only: proves the admin split is a move. Compares the old page's lines with the lines in the new files,
// ignoring order, indentation and import/export. Usage: node check-admin-move.mjs <old-admin.html> <new files...>
import { readFileSync } from 'node:fs';

const [oldFile, ...newFiles] = process.argv.slice(2);
if (!oldFile || newFiles.length === 0) throw new Error('Usage: check-admin-move.mjs <old-admin.html> <new files...>');
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const inside = (text, open, close) => text.slice(text.indexOf(open) + open.length, text.lastIndexOf(close));

function countLines(text) {
  const counts = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^export (default )?/, '');
    if (line && !/^import\b/.test(line)) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

function onlyIn(a, b) {
  return [...a].flatMap(([line, count]) => (count > (b.get(line) ?? 0) ? [`${count - (b.get(line) ?? 0)}x ${line}`] : []));
}

const page = read(oldFile);
const before = countLines(`${inside(page, '<style>', '</style>')}\n${inside(page, '<script type="text/babel">', '</script>')}`);
const after = countLines(newFiles.map(read).join('\n'));
const lost = onlyIn(before, after);
const added = onlyIn(after, before);
process.stdout.write(`LOST (${lost.length})\n${lost.join('\n')}\n\nADDED (${added.length})\n${added.join('\n')}\n`);
