#!/usr/bin/env node
// Runs every suite in the qa:smoke chain, 4 at a time, and prints only the failures.
// The list comes from package.json, so a suite added to qa:smoke is picked up here too.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const AT_ONCE = 4;
const TAIL_LINES = 40;
const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
const suites = [...scripts['qa:smoke'].matchAll(/npm run (qa:[\w-]+)/g)].map((match) => match[1]);
if (suites.length === 0) throw new Error('No suites found in the qa:smoke script');

function run(suite) {
  return new Promise((resolve) => {
    // shell: npm is a .cmd file on Windows
    const child = spawn(`npm run ${suite}`, { shell: true });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => resolve({ suite, passed: false, output: String(error) }));
    child.on('close', (code) => resolve({ suite, passed: code === 0, output }));
  });
}

const waiting = [...suites];
const failed = [];
async function worker() {
  while (waiting.length > 0) {
    const result = await run(waiting.shift());
    if (!result.passed) failed.push(result);
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, worker));

for (const { suite, output } of failed) {
  process.stdout.write(`\nFAILED ${suite}\n${output.trimEnd().split('\n').slice(-TAIL_LINES).join('\n')}\n`);
}
process.stdout.write(`${suites.length - failed.length} of ${suites.length} smoke suites passed\n`);
process.exitCode = failed.length > 0 ? 1 : 0;
