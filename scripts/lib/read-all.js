const PAGE_SIZE = 1000; // PostgREST never returns more rows than this, whatever limit is asked for

/**
 * Every row of a PostgREST query (a table or a set-returning RPC), page by page, in id order.
 * @param {() => object} query builds the query afresh for each page; it must select `id`
 * @throws when a page cannot be read, so a partial list is never taken for the whole
 */
export async function readAll(query) {
  const rows = [];
  for (;;) {
    let page = query().order('id', { ascending: true }).limit(PAGE_SIZE);
    if (rows.length) page = page.gt('id', rows.at(-1).id);
    const { data, error } = await page;
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}
