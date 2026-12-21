/** A date without a time is that calendar day for every reader; a timestamp is a moment, shown in their time zone. */
export function parseDate(iso: string): Date {
  return new Date(iso.includes('T') ? iso : `${iso}T00:00:00`);
}

/**
 * The day of a court date. The database stores these days as midnight UTC, which is the evening before in the US.
 * Only for display: the timeline pages and sorts on the stored value.
 */
export function courtDay(stored: unknown): string {
  return typeof stored === 'string' ? stored.slice(0, 10) : '';
}

export function fmtDate(iso: string): string {
  const d = parseDate(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Counts calendar days for the reader, not hours: at 6 PM, this morning is still "today". */
export function relDate(iso: string): string {
  const d = parseDate(iso);
  // Rounded, because a day has 23 or 25 hours when the clocks change
  const days = Math.round((midnight(new Date()) - midnight(d)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.round(days / 7)}w ago`;
  if (days < 365) return `${Math.round(days / 30)}mo ago`;
  return `${Math.round(days / 365)}y ago`;
}
