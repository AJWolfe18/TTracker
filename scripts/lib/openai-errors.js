/**
 * Shared OpenAI error classification for fatal auth/payment failures.
 * Used by rss-tracker, entity extraction, topic extraction, and backfill scripts.
 */

/** No credits left, or the account's spending limit is reached: only a top-up (or a higher limit) fixes it. */
export function isOutOfCreditsError(error) {
  if (error?.status === 402) return true;
  if (error?.code === 'insufficient_quota' || error?.type === 'insufficient_quota') return true;
  const message = (error?.message || '').toLowerCase();
  return message.includes('exceeded your current quota') || message.includes('insufficient_quota');
}

/** Not about what was sent: no answer (connection, timeout), too many requests, or a fault at OpenAI. */
export function isTemporaryOpenAIError(error) {
  if (isFatalOpenAIError(error)) return false;
  return !error?.status || [408, 409, 429].includes(error.status) || error.status >= 500;
}

/** Every later call would fail too: no credits, a bad key or a missing permission. */
export function isFatalOpenAIError(error) {
  if (isOutOfCreditsError(error)) return true;
  if (error?.status === 401 || error?.status === 403) return true;
  return ['authentication_error', 'permission_error', 'organization_invalid'].includes(error?.type);
}
