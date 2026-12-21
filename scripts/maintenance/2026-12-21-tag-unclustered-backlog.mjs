#!/usr/bin/env node
// One-time catch-up, December 21, 2026: OpenAI ran out of credits on December 16, so 548 PROD
// articles were saved but never embedded, tagged or clustered. The RSS job embeds 100 articles a run
// but tags at most 50, so left alone it would cluster many of them without tags and split stories.
// This fills in the tags first, with the RSS job's own two extractors; the job then embeds and
// clusters the articles as usual.
//
//   tag    reads the waiting articles (read-only), tags them, saves the answers to <out.json>.
//          Writes nothing to the database. Re-running only does the articles still missing an answer.
//   apply  writes the saved tags. Fills blanks only, and only on articles that are still not embedded
//          and not in a story, so a second run changes nothing.
//   Add --dry-run to apply to count the rows it would fill, without writing.
//
// Usage (the database is always named by hand, never defaulted):
//   node --env-file=.env scripts/maintenance/2026-12-21-tag-unclustered-backlog.mjs <tag|apply> <project-ref> <out.json> [--dry-run]
//   SUPABASE_CLI = path to the v3 Supabase CLI. OPENAI_API_KEY is needed for tag only.

import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import OpenAI from 'openai';
import { extractArticleEntities } from '../enrichment/extract-article-entities-inline.js';
import { extractTopicSlug } from '../rss/topic-extraction.js';

const say = (line) => process.stdout.write(`${line}\n`);
const [mode, ref, outFile, flag] = process.argv.slice(2);
const dryRun = flag === '--dry-run';
const cli = process.env.SUPABASE_CLI;
if (!['tag', 'apply'].includes(mode) || !/^[a-z]{20}$/.test(ref || '') || !outFile || !cli || (flag && !dryRun)) {
  throw new Error('Usage: SUPABASE_CLI=<path> node ... <tag|apply> <project-ref> <out.json> [--dry-run]');
}

// The articles this catch-up is about: saved since the outage began, not embedded, not in a story.
const WAITING = `a.created_at >= '2026-12-16T00:00:00Z' AND a.embedding_v1 IS NULL
  AND a.embedding_retired_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.article_story s WHERE s.article_id = a.id)`;
const NO_ENTITIES = `(a.entities IS NULL OR a.entities = '[]'::jsonb)`;

const chunk = (list, size) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const quote = (text) => `'${text.replaceAll("'", "''")}'`;

async function inParallel(items, limit, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: limit }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

/** Runs one SQL statement through the CLI and returns its rows. Throws unless rows came back. */
async function query(sql, access) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tag-backlog-'));
  const file = path.join(dir, 'query.sql');
  writeFileSync(file, sql);
  try {
    const args = ['db', 'query', `--remote=${ref}`, access, '--agent', 'yes', '-f', file];
    const { code, stdout, stderr } = await new Promise((resolve, reject) => {
      const child = spawn(cli, args, { timeout: 60_000 });
      const got = { stdout: '', stderr: '' };
      for (const name of ['stdout', 'stderr']) {
        child[name].setEncoding('utf8');
        child[name].on('data', (text) => { got[name] += text; });
      }
      child.on('error', reject);
      child.on('close', (exit) => resolve({ code: exit, ...got }));
    });
    const answer = code === 0 && stdout.includes('{') ? JSON.parse(stdout.slice(stdout.indexOf('{'))) : null;
    if (!Array.isArray(answer?.rows)) throw new Error(`query failed (exit ${code}): ${(stdout + stderr).slice(-400)}`);
    return answer.rows;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const saved = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : { ref, tags: {} };
if (saved.ref !== ref) throw new Error(`${outFile} holds tags for ${saved.ref}, not ${ref}`);
const save = () => {
  writeFileSync(`${outFile}.tmp`, JSON.stringify(saved));
  renameSync(`${outFile}.tmp`, outFile);
};

/** The entities, or null when the call failed. The extractor answers an API or parse failure with an
 *  empty list, the same as "no entities"; only its skip report tells them apart, so listen for that. */
async function entitiesOrNull(openai, id, title, text) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let failed = false;
    const listener = { from: () => ({ insert: async () => { failed = true; return { error: null }; } }) };
    const { entities } = await extractArticleEntities(title, text, openai, { supabase: listener, articleId: id });
    if (!failed) return entities;
  }
  return null;
}

async function tag() {
  // The extractors catch ordinary API errors and return nothing, so let the client retry them first
  const openai = new OpenAI({ maxRetries: 4, timeout: 30_000 });
  const ids = (await query(
    `SELECT a.id FROM public.articles a WHERE ${WAITING} AND ${NO_ENTITIES} AND a.topic_slug IS NULL ORDER BY a.id`,
    '--read-only',
  )).map((row) => row.id);
  const todo = ids.filter((id) => !saved.tags[id]);
  say(`${ids.length} waiting articles, ${todo.length} still to tag`);

  const articles = [];
  await inParallel(chunk(todo, 50), 4, async (part) => {
    articles.push(...await query(
      `SELECT a.id, a.title, a.content, a.excerpt FROM public.articles a WHERE a.id IN (${part.map(quote).join(',')})`,
      '--read-only',
    ));
  });

  const missed = [];
  await inParallel(articles, 8, async ({ id, title, content, excerpt }) => {
    // Same inputs as extractArticleEntitiesPhase() in rss-tracker-supabase.js
    const text = content || excerpt || '';
    const [entities, slug] = await Promise.all([
      entitiesOrNull(openai, id, title, text),
      extractTopicSlug(title, text, excerpt || '', openai),
    ]);
    if (!entities || !slug) { missed.push(id); return; } // failed call or unusable slug: try again next run
    saved.tags[id] = { entities, topic_slug: slug };
    if (Object.keys(saved.tags).length % 50 === 0) save();
  });
  save();

  const done = ids.filter((id) => saved.tags[id]);
  say(`tagged ${done.length} of ${ids.length} (${done.filter((id) => !saved.tags[id].entities.length).length} with no entities), missed ${missed.length}`);
  if (missed.length) say(`missed: ${missed.join(' ')}`);
}

async function apply() {
  const rows = Object.entries(saved.tags).map(([id, tags]) => ({ id, ...tags }));
  let filled = 0;
  for (const part of chunk(rows, 100)) {
    const tags = `jsonb_to_recordset(${quote(JSON.stringify(part))}::jsonb) AS t(id text, entities jsonb, topic_slug text)`;
    const match = `a.id = t.id AND ${WAITING} AND ${NO_ENTITIES} AND a.topic_slug IS NULL`;
    const [{ n }] = dryRun
      ? await query(`SELECT count(*)::int AS n FROM public.articles a JOIN ${tags} ON ${match}`, '--read-only')
      : await query(
        `WITH filled AS (
           UPDATE public.articles a SET entities = t.entities, topic_slug = t.topic_slug FROM ${tags} WHERE ${match} RETURNING a.id
         ) SELECT count(*)::int AS n FROM filled`,
        '--yes',
      );
    filled += n;
    say(`${dryRun ? 'would fill' : 'filled'} ${n} of ${part.length}`);
  }
  say(`total ${dryRun ? 'would fill' : 'filled'}: ${filled} of ${rows.length}`);
}

await (mode === 'tag' ? tag() : apply());
