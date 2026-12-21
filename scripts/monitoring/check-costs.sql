-- OpenAI spend by UTC day, last 30 days, from `budgets` (written by the news job, ADO-662).
-- The daily cap is $5 (DAILY_BUDGET_LIMIT in scripts/rss-tracker-supabase.js). OpenAI has no monthly cap
-- of its own: it shares the project's $100 a month with every other service.
-- No rows between August 20, 2026 and the ADO-662 deploy: spend was not recorded then.
--
-- Read-only. Run with the Supabase CLI (CLAUDE.md, "Database Migrations"):
--   "$SB" db query --read-only --remote=<ref> -f scripts/monitoring/check-costs.sql
SELECT
  day,
  spent_usd,
  openai_calls,
  ROUND(spent_usd / 5.00 * 100, 1)                        AS percent_of_daily_cap,
  SUM(spent_usd) OVER ()                                  AS total_30_days_usd,
  ROUND(SUM(spent_usd) OVER () / 100.00 * 100, 1)         AS percent_of_monthly_budget
FROM public.budgets
WHERE day > (NOW() AT TIME ZONE 'UTC')::date - 30
ORDER BY day DESC;
