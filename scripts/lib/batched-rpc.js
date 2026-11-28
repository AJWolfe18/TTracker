/**
 * Drain a batched database function (ADO-646). The function does a slice of the work per
 * call and returns one row with more_pending = true while work remains (migrations 142 and
 * 143; refresh_tracker_derived in migration 136 uses the same contract, with its own loop in
 * tracker-refresh.js). The API cancels a statement after ~8 s, so a backlog is worked off in
 * short calls until it is caught up or the time budget runs out.
 * Dependency-free: it needs only an object with rpc(fn, args) -> { data, error }.
 */

/**
 * Call fn until it reports more_pending = false or budgetMs has passed. Sums every numeric
 * column it returns (rows_changed, took_ms, ...).
 * With `cursor: { arg, column }` the function pages by cursor: each call after the first
 * sends the previous row's `column` as argument `arg` (that column is not summed).
 * @returns {Promise<{calls:number, pending:boolean, [column:string]:number|boolean}>}
 *   pending = work was still waiting when the budget ran out
 * @throws the RPC error, with `code` and `applied` = the totals earlier calls already committed
 */
export async function drainBatches(supabase, { fn, args, cursor }, { budgetMs, now = Date.now }) {
  const started = now();
  const totals = { calls: 0 };
  let callArgs = args;
  for (;;) {
    const { data, error } = await supabase.rpc(fn, callArgs);
    if (error) {
      throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code, applied: { ...totals } });
    }
    totals.calls += 1;
    const row = (Array.isArray(data) ? data[0] : data) ?? {};
    for (const [column, value] of Object.entries(row)) {
      if (typeof value === 'number' && column !== cursor?.column) totals[column] = (totals[column] ?? 0) + value;
    }
    if (!row.more_pending) return { ...totals, pending: false };
    if (now() - started >= budgetMs) return { ...totals, pending: true };
    if (cursor) callArgs = { ...args, [cursor.arg]: row[cursor.column] };
  }
}
