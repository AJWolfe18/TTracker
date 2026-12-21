// A news job (RSSTracker) on an in-memory database and a scripted OpenAI, for the tests that check
// what the job sends to OpenAI, what it stores and what it records.
process.env.SUPABASE_URL ||= 'https://test.local';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';
process.env.OPENAI_API_KEY ||= 'test-key';

const { RSSTracker } = await import('../../rss-tracker-supabase.js');
const { meterOpenAI } = await import('../../lib/openai-spend.js');

const MAX_ROWS = 1000; // like PostgREST, whatever limit is asked for
const sorted = (list, by, ascending) => [...list].sort((a, b) => (a[by] < b[by] ? -1 : 1) * (ascending ? 1 : -1));

/** The rows an RPC returns, with the filters PostgREST applies on top. */
function rpcQuery(answer) {
  let shape = (list) => list, max = MAX_ROWS;
  const then = (step) => { const before = shape; shape = (list) => step(before(list)); return query; };
  const query = {
    select: () => query,
    order: (by, { ascending = true } = {}) => then((list) => sorted(list, by, ascending)),
    gt: (column, value) => then((list) => list.filter((row) => row[column] > value)),
    limit: (n) => { max = Math.min(n, MAX_ROWS); return query; },
    then: (resolve, reject) => answer.then((result) => (Array.isArray(result?.data) ? { ...result, data: shape(result.data).slice(0, max) } : result)).then(resolve, reject),
  };
  return query;
}

/** Tables are plain arrays of rows. Only the filters the news job uses are supported. */
export function fakeDb(tables = {}, { rpc = async () => ({ data: null, error: null }), fail = {} } = {}) {
  const rows = (table) => (tables[table] ??= []);
  const rpcCalls = [];
  const isNull = (value) => value === null || value === undefined;

  const from = (table) => {
    const filters = [];
    let patch = null, max = MAX_ROWS, sort = null;
    const run = () => {
      if (fail[table]) return { data: null, error: { message: fail[table] }, count: null };
      let found = rows(table).filter((row) => filters.every((keep) => keep(row)));
      if (sort) found = sorted(found, sort.by, sort.ascending);
      found = found.slice(0, max);
      if (patch) found.forEach((row) => Object.assign(row, patch));
      return { data: found.map((row) => ({ ...row })), error: null, count: found.length };
    };
    const where = (keep) => { filters.push(keep); return query; };
    const query = {
      select: () => query,
      update: (values) => { patch = values; return query; },
      insert: async (row) => {
        if (fail[table]) return { error: { message: fail[table] } };
        rows(table).push({ id: rows(table).length + 1, created_at: new Date().toISOString(), ...row });
        return { error: null };
      },
      eq: (column, value) => where((row) => row[column] === value),
      upsert: (row, { onConflict }) => {
        const existing = rows(table).find((r) => r[onConflict] === row[onConflict]);
        if (existing) Object.assign(existing, row); else rows(table).push({ ...row });
        return query.eq(onConflict, row[onConflict]);
      },
      gt: (column, value) => where((row) => row[column] > value),
      gte: (column, value) => where((row) => row[column] >= value),
      in: (column, values) => where((row) => values.includes(row[column])),
      is: (column) => where((row) => isNull(row[column])),
      order: (by, { ascending = true } = {}) => { sort = { by, ascending }; return query; },
      limit: (n) => { max = Math.min(n, MAX_ROWS); return query; },
      single: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; },
      then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject),
    };
    return query;
  };
  return { from, tables, rpcCalls, rpc: (name, args) => { rpcCalls.push({ name, args }); return rpcQuery(rpc(name, args)); } };
}

const usage = (prompt_tokens, completion_tokens = 0) => ({ prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens });
export const embeddingAnswer = (tokens = 500) => ({ data: [{ embedding: [0.1, 0.2] }], usage: usage(tokens) });
export const chatAnswer = (content, prompt = 1000, completion = 100) => ({ choices: [{ message: { content } }], usage: usage(prompt, completion) });

/** OpenAI with scripted answers. `calls` lists what was sent: 'embedding', 'entities' or 'slug' plus the text. */
export function fakeOpenAI({ embedding = () => embeddingAnswer(), entities = () => chatAnswer('{"entities":[{"id":"US-TRUMP","confidence":0.9}]}'), slug = () => chatAnswer('TRUMP-FIRES-WRAY') } = {}) {
  const calls = [];
  const answer = async (kind, text, reply) => { calls.push({ kind, text }); return reply(text); };
  return {
    calls,
    embeddings: { create: ({ input }) => answer('embedding', input, embedding) },
    chat: { completions: { create: ({ messages, response_format }) => (response_format
      ? answer('entities', messages[1].content, entities)
      : answer('slug', messages[1].content, slug)) } },
  };
}

/** An RSSTracker on the fakes, with its OpenAI calls metered as in a real run. */
export function newsJob(db, openai) {
  const job = new RSSTracker();
  job.supabase = db;
  job.openai = meterOpenAI(openai, job.spend);
  return job;
}

export const skips = (db, reason) => (db.tables.pipeline_skips ?? []).filter((row) => !reason || row.reason === reason);
