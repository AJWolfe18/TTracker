# Budget Enforcement Reference

Hard limits and the "always state cost implications" rule live in `CLAUDE.md`. This doc holds the operational detail (moved from CLAUDE.md).

## Cost per Operation
- Story enrichment: ~$0.003/story (GPT-4o-mini)
- Code review: $0 (local, on the Claude and ChatGPT subscriptions)
- Article scraping: Free (no API costs)
- Database queries: free within the 250 GB/month of data transfer on Supabase Pro ($25/month), then $0.09/GB
- **Re-cluster job (1800 articles):** ~5-7GB egress (2-3% of the monthly allowance)
- **MCP query (articles with content):** ~5KB per row
- **MCP query (articles with embeddings):** ~6KB per row

## Before Making OpenAI Calls
```sql
-- Check today's spend via Supabase MCP
SELECT spent_usd, openai_calls
FROM budgets
WHERE day = CURRENT_DATE;

-- If spent_usd > $5.00, HALT enrichment
-- Log warning and skip enrichment job
```

## Budget Monitoring
- Daily budget tracked in `budgets` table
- Auto-enforced in `rss-tracker-supabase.js`
- Manual check: Query budgets table before proposing new AI features
