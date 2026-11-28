/**
 * Drain a batched database function (ADO-646). The function does a slice of the work per
 * call, stops itself after p_max_ms, and returns one row with more_pending = true while work
 * remains (migrations 142 and 143; refresh_tracker_derived in migration 136 uses the same
 * contract, with its own loop in tracker-refresh.js). The API cancels a statement after ~8 s,
 * so a backlog is worked off in short calls until it is caught up or the time budget runs out.
 * Dependency-free: it needs only an object with rpc(fn, args) -> { data, error }.
 */

// A call can run past its p_max_ms by the row in progress (up to ~0.7 s for a stories row
// that writes the HNSW index), the function's candidate query (~0.6 s on PROD) and the round
// trip. Keep that much of the budget in hand: never start a call with less than this left.
export const HEADROOM_MS = 2000;

/**
 * Call fn until it reports more_pending = false or the budget is spent. Before each call the
 * time left is checked, and the call's p_max_ms is cut to fit inside it (so the budget is a
 * hard limit, give or take HEADROOM_MS). Sums every numeric column it returns.
 * With `cursor: { arg, column }` the function pages by cursor: each call after the first
 * sends the previous row's `column` as argument `arg` (that column is not summed).
 * @returns {Promise<{calls:number, pending:boolean, [column:string]:number|boolean}>}
 *   pending = work was (or may be) still waiting when the budget ran out
 * @throws the RPC error, with `code` and `applied` = the totals earlier calls already committed
 */
export async function drainBatches(supabase, { fn, args, cursor }, { budgetMs, now = Date.now }) {
  const deadline = now() + budgetMs;
  const totals = { calls: 0 };
  let callArgs = args;
  for (;;) {
    const usable = deadline - now() - HEADROOM_MS;
    if (usable <= 0) return { ...totals, pending: true };
    const p_max_ms = Math.max(1, Math.floor(Math.min(args.p_max_ms ?? usable, usable)));
    const { data, error } = await supabase.rpc(fn, { ...callArgs, p_max_ms });
    if (error) {
      throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code, applied: { ...totals } });
    }
    totals.calls += 1;
    const row = (Array.isArray(data) ? data[0] : data) ?? {};
    for (const [column, value] of Object.entries(row)) {
      if (typeof value === 'number' && column !== cursor?.column) totals[column] = (totals[column] ?? 0) + value;
    }
    if (!row.more_pending) return { ...totals, pending: false };
    if (cursor) callArgs = { ...args, [cursor.arg]: row[cursor.column] };
  }
}
