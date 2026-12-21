/**
 * RSS Tracker - Inline Supabase Implementation
 * TTRC-266: Automated RSS fetching, clustering, and enrichment
 *
 * Replaced the old job-queue worker for RSS automation
 * Runs via GitHub Actions every 2 hours
 */

import { createClient } from '@supabase/supabase-js';
import OpenAI from 'openai';
import crypto from 'crypto';
import { handleFetchFeed } from './rss/fetch_feed.js';
import { selectFeeds as selectFeedsForRun } from './rss/feed-health.js';
import { clusterArticle, resetRunState, getRunStats } from './rss/hybrid-clustering.js';
import { EMBEDDING_MODEL_V1 } from './lib/embedding-config.js';
import { recordSkip, PIPELINES, REASONS } from './lib/skip-reasons.js';
import { isFatalOpenAIError, isOutOfCreditsError } from './lib/openai-errors.js';
import { OpenAISpend, meterOpenAI } from './lib/openai-spend.js';
import {
  enrichStory as enrichStoryImpl,
  shouldEnrichStory,
  buildEntityCounter,
  toTopEntities,
  UI_TO_DB_CATEGORIES,
  ENRICHMENT_COOLDOWN_HOURS
} from './enrichment/enrich-stories-inline.js';
import { extractArticleEntities } from './enrichment/extract-article-entities-inline.js';
import { extractTopicSlug } from './rss/topic-extraction.js';
import { runStoryMaintenance } from './rss/story-maintenance.js';
import { alertOutOfCredits } from './monitoring/alert-openai-credits.js';

// =====================================================================
// Configuration & Constants
// =====================================================================

const RUNTIME_LIMIT_MS = 4 * 60 * 1000; // 4 minutes
const MAX_FEEDS_PER_RUN = 30;
const DAILY_BUDGET_LIMIT = 5.00; // $5/day
const SAVE_SPEND_EVERY_CALLS = 25; // a run killed by the step timeout loses at most this many calls
const ESTIMATED_COST_PER_STORY = 0.003; // GPT-4o-mini average
// ADO-646: story maintenance should be done 4m20s into the run (the workflow step times
// out at 5 minutes, and one call can overrun its budget by ~4 s).
const MAINTENANCE_END_MS = RUNTIME_LIMIT_MS + 20 * 1000;

// =====================================================================
// RSS Tracker Class
// =====================================================================

const say = (line) => process.stdout.write(`${line}\n`);

export class RSSTracker {
  constructor() {
    // Environment setup
    this.environment = process.env.ENVIRONMENT || 'test';
    this.runStartedAt = new Date().toISOString();
    this.startTime = Date.now();

    // Supabase client (service role key)
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    }

    this.supabase = createClient(supabaseUrl, supabaseKey);

    // OpenAI client (initialized in constructor, not top-level)
    const openaiKey = process.env.OPENAI_API_KEY;
    if (!openaiKey) {
      throw new Error('Missing OPENAI_API_KEY');
    }

    // Embeddings and tags go through the metered client (ADO-662). The retired GPT story summaries
    // book their own estimate (enrichAndBillStory), so they use the plain one.
    this.plainOpenai = new OpenAI({ apiKey: openaiKey });
    this.spend = new OpenAISpend({ limitUsd: DAILY_BUDGET_LIMIT });
    this.openai = meterOpenAI(this.plainOpenai, this.spend);

    // Stats tracking (matches admin.run_stats schema)
    this.stats = {
      feeds_total: 0,
      feeds_processed: 0,
      feeds_succeeded: 0,
      feeds_failed: 0,
      feeds_skipped_lock: 0,
      feeds_304_cached: 0,
      stories_clustered: 0,
      stories_enriched: 0,
      total_openai_cost_usd: 0,
      enrichment_skipped_budget: 0,
      enrichment_failed: 0,  // Track failed enrichments (TTRC-277)
      // TTRC-299: Embedding generation tracking
      embeddings_generated: 0,
      embedding_failures: 0,
      // TTRC-298: Entity extraction tracking
      entities_extracted: 0
    };

    this.runStatus = 'success';
    this.tagAttempted = new Set(); // articles the tag step handled in this run, whatever came of it
  }

  // ===================================================================
  // Feed Processing
  // ===================================================================

  /**
   * Select active feeds for this run
   * Max 30 feeds, ordered by last_fetched_at (oldest first), plus stopped feeds due their daily
   * retry (ADO-625, scripts/rss/feed-health.js)
   */
  async selectFeeds() {
    const { feeds, retryCount } = await selectFeedsForRun(this.supabase, { maxFeeds: MAX_FEEDS_PER_RUN });

    this.stats.feeds_total = feeds.length;
    console.log(`📋 Selected ${this.stats.feeds_total} feeds for processing` +
      (retryCount ? ` (${retryCount} stopped feed(s) on their daily retry)` : ''));

    return feeds;
  }

  /**
   * Process a single feed with safe lock pattern
   */
  async processFeed(feed) {
    let lockAcquired = false;

    try {
      // Acquire advisory lock
      const { data, error } = await this.supabase
        .rpc('acquire_feed_lock', { feed_id_param: feed.id });

      if (error) throw error;
      lockAcquired = !!data;

      if (!lockAcquired) {
        console.log(`⏭ Feed ${feed.id} already locked, skipping`);
        this.stats.feeds_skipped_lock++;
        return;
      }

      // Fetch feed via existing fetch_feed.js logic
      console.log(`📡 Fetching feed ${feed.id}: ${feed.source_name}`);

      const result = await handleFetchFeed({
        feed_id: feed.id,
        url: feed.feed_url,  // Column is feed_url, not url
        source_name: feed.source_name
      }, this.supabase);

      // Guard against missing result
      if (!result || typeof result.status === 'undefined') {
        console.warn(`❌ Feed ${feed.id} returned no status, treating as failure`);
        this.stats.feeds_failed++;
        return;
      }

      // Track results
      if (result.status === 304) {
        this.stats.feeds_304_cached++;
      }

      this.stats.feeds_processed++;
      this.stats.feeds_succeeded++;

    } catch (err) {
      this.stats.feeds_failed++;
      console.error(`❌ Feed ${feed.id} failed:`, err.message);
    } finally {
      // Release lock (safe pattern)
      if (lockAcquired) {
        try {
          await this.supabase.rpc('release_feed_lock', { feed_id_param: feed.id });
        } catch (releaseErr) {
          console.error(`⚠️ Failed to release lock for feed ${feed.id}:`, releaseErr.message);
        }
      }
    }
  }

  /**
   * Process all feeds with runtime guard
   */
  async processFeeds(feeds) {
    for (const feed of feeds) {
      // Runtime guard: break at 4 minutes
      if (Date.now() - this.startTime > RUNTIME_LIMIT_MS) {
        console.log('⏱ Runtime limit reached (4 min), stopping feed processing');
        this.runStatus = 'partial_success';
        break;
      }

      await this.processFeed(feed);
    }
  }

  // ===================================================================
  // OpenAI spend (ADO-662)
  // ===================================================================

  /** Reads what was already spent today, once per run, before the first OpenAI call. */
  async loadSpend() {
    const error = await this.spend.openDay(this.supabase);
    // Carry on: one run costs a few cents at most, and stopping would stop the news.
    if (error) await this.reportSpendProblem('read', `today's OpenAI spend could not be read (${error}), so the daily cap only counts this run`);
  }

  /** True when the day's spend is at the cap. Checked before each article, so no call is made past it. */
  async budgetReached(pipeline, phase) {
    if (this.spend.unsavedCalls >= SAVE_SPEND_EVERY_CALLS) await this.spend.save(this.supabase); // saveSpend reports a failure
    if (!this.spend.atLimit()) return false;
    const spent = this.spend.spentTodayUsd;
    await this.recordProblem(pipeline, REASONS.BUDGET_EXCEEDED, phase,
      `daily OpenAI cap reached ($${spent.toFixed(4)} of $${DAILY_BUDGET_LIMIT})`,
      { spent_usd: spent, limit: DAILY_BUDGET_LIMIT, day: this.spend.day });
    return true;
  }

  /** Saves the run's spend at the end, and says so when part of it is missing from `budgets`. */
  async saveSpend() {
    const { usd, calls, unpriced } = this.spend.run;
    await this.spend.save(this.supabase);
    const { failed } = this.spend;
    this.stats.openai_calls = calls;
    say(`[RSS] OpenAI spend this run: $${usd.toFixed(6)} in ${calls} calls`);
    if (failed.calls) await this.reportSpendProblem('save', `${failed.calls} OpenAI calls ($${failed.usd.toFixed(6)}) may be missing from budgets (${failed.error})`);
    if (unpriced) await this.reportSpendProblem('price', `${unpriced} OpenAI calls have no known price (scripts/lib/openai-spend.js)`);
  }

  async reportSpendProblem(stage, message) {
    say(`::warning title=OpenAI spend not fully recorded::${message.replace(/\s+/g, ' ')}`);
    await this.recordProblem(PIPELINES.RSS_ENRICHMENT, REASONS.SPEND_NOT_RECORDED, 'openai_spend', message, { stage });
  }

  /** A phase that stopped early or could not do its work: the run is not a full success, and a skip row says why. */
  async recordProblem(pipeline, reason, phase, message, metadata = {}) {
    say(`[RSS] ${phase}: ${message}`);
    if (this.runStatus === 'success') this.runStatus = 'partial_success';
    await recordSkip(this.supabase, {
      pipeline, reason, entity_type: 'pipeline', entity_id: phase, metadata: { message, ...metadata }
    });
  }

  // ===================================================================
  // Article Embedding (TTRC-299)
  // ===================================================================

  /**
   * Generate embeddings for articles that don't have them yet.
   * Must run BEFORE clustering so hybrid scoring has embeddings to work with.
   * Uses the same model and storage format the old job-queue worker used, for consistency.
   */
  async enrichArticles() {
    try {
      // Query ALL articles without embeddings (no time filter - clears backlog)
      // TTRC-320: Order by NEWEST first - prioritize current run's articles
      // Old logic (ascending: true) caused 54% of new articles to miss embeddings
      // ADO-646: a retired article (old story, migration 143) is never embedded: the query
      // skips it, and so does the save, in case it was retired while its embedding was made.
      // Until migration 143 is applied the column does not exist (42703) and nothing has
      // been retired, so both run without that filter.
      const notRetired = (query) => (this.retiredColumn === false ? query : query.is('embedding_retired_at', null));
      const articlesToEmbed = () => notRetired(this.supabase
        .from('articles')
        .select('id, title, content, excerpt')
        .is('embedding_v1', null))
        .order('created_at', { ascending: false })
        .limit(100);
      let { data: articles, error } = await articlesToEmbed();
      if (error?.code === '42703') {
        this.retiredColumn = false;
        ({ data: articles, error } = await articlesToEmbed());
      }

      if (error) {
        await this.recordProblem(PIPELINES.EMBEDDINGS, REASONS.PHASE_FAILED, 'rss_embeddings', `could not read the articles (${error.message})`);
        return;
      }

      if (!articles || articles.length === 0) {
        console.log('✅ No articles need embeddings');
        return;
      }

      console.log(`🔢 Generating embeddings for ${articles.length} articles...`);

      for (const article of articles) {
        // Runtime guard: stop at 60% to leave room for clustering + enrichment
        if (Date.now() - this.startTime > RUNTIME_LIMIT_MS * 0.6) {
          await this.recordProblem(PIPELINES.EMBEDDINGS, REASONS.TIME_LIMIT, 'rss_embeddings', 'out of time, the rest waits for the next run');
          break;
        }
        if (await this.budgetReached(PIPELINES.EMBEDDINGS, 'rss_embeddings')) break;

        try {
          // Build input: title + first 2000 chars of content (matches worker pattern)
          // TTRC-299: Sanitize to avoid undefined titles and raw HTML in embeddings
          const rawContent = article.content || article.excerpt || '';
          const cleanContent = String(rawContent).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          const safeTitle = (typeof article.title === 'string' && article.title.trim().length > 0)
            ? article.title.trim()
            : 'Untitled';
          const embeddingInput = `${safeTitle}\n\n${cleanContent.slice(0, 2000)}`;

          // Generate embedding via OpenAI (same model as worker)
          const response = await this.openai.embeddings.create({
            model: EMBEDDING_MODEL_V1,
            input: embeddingInput
          });

          // Validate embedding response structure
          const embedding = response?.data?.[0]?.embedding;
          if (!Array.isArray(embedding) || embedding.length === 0) {
            console.error(`❌ Invalid embedding response for ${article.id}`);
            this.stats.embedding_failures++;
            await recordSkip(this.supabase, {
              pipeline: PIPELINES.EMBEDDINGS,
              reason: REASONS.EMBEDDING_FAILURE,
              entity_type: 'article',
              entity_id: article.id,
              metadata: { cause: 'invalid_embedding_response' }
            });
            continue;
          }

          // Store as pgvector string format (matches existing pattern from worker)
          const { error: updateError, count: saved } = await notRetired(this.supabase
            .from('articles')
            .update({
              embedding_v1: `[${embedding.join(',')}]`,
              embedding_model_v1: EMBEDDING_MODEL_V1
            }, { count: 'exact' })
            .eq('id', article.id));

          if (updateError) {
            console.error(`❌ Failed to store embedding for ${article.id}:`, updateError.message);
            this.stats.embedding_failures++;
            await recordSkip(this.supabase, {
              pipeline: PIPELINES.EMBEDDINGS,
              reason: REASONS.EMBEDDING_FAILURE,
              entity_type: 'article',
              entity_id: article.id,
              metadata: { cause: 'db_update_failed', message: updateError.message }
            });
            continue;
          }

          if (saved === 0) {
            // Retired (or deleted) while its embedding was being made: keep it NULL.
            await recordSkip(this.supabase, {
              pipeline: PIPELINES.EMBEDDINGS,
              reason: REASONS.EMBEDDING_RETIRED,
              entity_type: 'article',
              entity_id: article.id,
              metadata: { cause: 'retired_before_save' }
            });
            continue;
          }

          this.stats.embeddings_generated++;
        } catch (err) {
          console.error(`❌ Embedding failed for ${article.id}:`, err.message);
          this.stats.embedding_failures++;

          if (isFatalOpenAIError(err)) {
            await recordSkip(this.supabase, {
              pipeline: PIPELINES.EMBEDDINGS,
              reason: REASONS.API_ERROR,
              entity_type: 'article',
              entity_id: article.id,
              metadata: { error_status: err.status, error_type: err.type, message: err.message?.slice(0, 200) }
            });
            this.runStatus = 'failed';
            console.error(`🚨 FATAL: OpenAI auth/payment error (${err.status}). Aborting embeddings.`);
            throw err;
          }

          await recordSkip(this.supabase, {
            pipeline: PIPELINES.EMBEDDINGS,
            reason: REASONS.EMBEDDING_FAILURE,
            entity_type: 'article',
            entity_id: article.id,
            metadata: { cause: 'api_exception', message: err.message }
          });
        }
      }

      console.log(`✅ Embeddings complete: ${this.stats.embeddings_generated} generated, ${this.stats.embedding_failures} failed`);

    } catch (err) {
      if (isFatalOpenAIError(err)) throw err;
      await this.recordProblem(PIPELINES.EMBEDDINGS, REASONS.PHASE_FAILED, 'rss_embeddings', err.message);
    }
  }

  // ===================================================================
  // Article Entity Extraction (TTRC-298)
  // ===================================================================

  /**
   * Extract entities from articles for clustering signals.
   * TTRC-298: Entities enable 25% weight in hybrid scoring.
   * Runs after embeddings, before clustering.
   */
  async extractArticleEntitiesPhase() {
    try {
      console.log('[RSS] === PHASE: ARTICLE ENTITY EXTRACTION ===');

      // Query articles needing extraction (include excerpt-only articles)
      // TTRC-306: Also include articles without topic_slug for slug extraction
      const { data: articles, error } = await this.supabase
        .from('articles')
        .select('id, title, content, excerpt, entities, topic_slug')
        .or('entities.is.null,entities.eq.[],topic_slug.is.null')
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) {
        await this.recordProblem(PIPELINES.ENTITY_EXTRACTION, REASONS.PHASE_FAILED, 'rss_entity_extraction', `could not read the articles (${error.message})`);
        return;
      }

      if (!articles?.length) {
        console.log('[RSS] No articles need entity extraction');
        return;
      }

      console.log(`[RSS] Extracting entities and topic slugs for ${articles.length} articles`);
      let entitiesExtracted = 0, slugsExtracted = 0, failed = 0;

      for (const article of articles) {
        // Runtime guard
        if (Date.now() - this.startTime > RUNTIME_LIMIT_MS * 0.7) {
          await this.recordProblem(PIPELINES.ENTITY_EXTRACTION, REASONS.TIME_LIMIT, 'rss_entity_extraction', 'out of time, the rest waits for the next run');
          break;
        }
        if (await this.budgetReached(PIPELINES.ENTITY_EXTRACTION, 'rss_entity_extraction')) break;
        this.tagAttempted.add(article.id);

        const content = article.content || article.excerpt || '';
        const updateFields = {};

        // TTRC-306: Extract entities if missing
        const needsEntities = !article.entities || article.entities.length === 0;
        if (needsEntities) {
          const { entities } = await extractArticleEntities(
            article.title,
            content,
            this.openai,
            { supabase: this.supabase, articleId: article.id }
          );
          updateFields.entities = entities.length > 0 ? entities : [];
          if (entities.length > 0) {
            entitiesExtracted++;
          }
        }

        // TTRC-306: Extract topic slug if missing (idempotent)
        const needsSlug = !article.topic_slug;
        if (needsSlug) {
          const slug = await extractTopicSlug(article.title, content, article.excerpt || '', this.openai);
          if (slug) {
            updateFields.topic_slug = slug;
            slugsExtracted++;
          }
        }

        // Update if any fields need to be set
        if (Object.keys(updateFields).length > 0) {
          const { error: updateError } = await this.supabase
            .from('articles')
            .update(updateFields)
            .eq('id', article.id);

          if (updateError) {
            console.error(`[RSS] Failed to update article ${article.id}:`, updateError.message);
            failed++;
            continue;
          }
        }

        // Rate limiting (150ms between calls)
        await new Promise(r => setTimeout(r, 150));
      }

      say(`[RSS] Extraction complete: ${entitiesExtracted} entities, ${slugsExtracted} slugs, ${failed} failed`);
      this.stats.entities_extracted = entitiesExtracted;
      this.stats.slugs_extracted = slugsExtracted;

    } catch (err) {
      if (isFatalOpenAIError(err)) throw err;
      await this.recordProblem(PIPELINES.ENTITY_EXTRACTION, REASONS.PHASE_FAILED, 'rss_entity_extraction', err.message);
    }
  }

  // ===================================================================
  // Clustering
  // ===================================================================

  /**
   * Articles the tag step has not reached yet wait for the next run (ADO-663): grouped without tags they
   * miss the entity and topic signals, and split stories. It matters after an outage, when a run embeds more
   * articles than it can tag. No topic slug means not reached: a new article starts with an empty entity
   * list, so that list says nothing. One that was tried in this run and still has no slug goes ahead.
   */
  async holdUntagged(articles) {
    const { data, error } = await this.supabase
      .from('articles')
      .select('id')
      .in('id', articles.map((article) => article.id))
      .is('topic_slug', null);
    if (error) {
      await this.recordProblem(PIPELINES.CLUSTERING, REASONS.PHASE_FAILED, 'rss_clustering', `could not check for untagged articles, so none were held back (${error.message})`);
      return articles;
    }
    const untagged = new Set(data.map((article) => article.id).filter((id) => !this.tagAttempted.has(id)));
    if (!untagged.size) return articles;
    say(`[RSS] ${untagged.size} articles are not tagged yet and wait for the next run`);
    await recordSkip(this.supabase, {
      pipeline: PIPELINES.CLUSTERING,
      reason: REASONS.AWAITING_TAGS,
      entity_type: 'pipeline',
      entity_id: 'rss_clustering',
      metadata: { count: untagged.size }
    });
    return articles.filter((article) => !untagged.has(article.id));
  }

  /**
   * Cluster unclustered articles into stories using hybrid scoring.
   * TTRC-299: Now calls clusterArticle() directly for semantic clustering.
   * RPC only returns articles with embeddings (migration 042).
   */
  async clusterArticles() {
    try {
      // Get unclustered articles via RPC
      // NOTE: RPC now only returns articles WITH embeddings (migration 042)
      const { data: articles, error } = await this.supabase
        .rpc('get_unclustered_articles', { limit_count: 100 });

      if (error) throw error;

      if (!articles || articles.length === 0) {
        console.log('✅ No unclustered articles found');
        return;
      }

      console.log(`🔗 Clustering ${articles.length} articles via hybrid scoring...`);

      // TTRC-299: Use hybrid clustering (validated in TTRC-236)
      // clusterArticle() is the single source of truth for all clustering decisions
      for (const article of await this.holdUntagged(articles)) {
        // Runtime guard
        if (Date.now() - this.startTime > RUNTIME_LIMIT_MS) {
          console.log('⏱ Runtime limit reached, stopping clustering');
          this.runStatus = 'partial_success';
          break;
        }

        try {
          // Call hybrid clustering - handles candidate generation, scoring, and story assignment
          const result = await clusterArticle(article.id);

          // TTRC-299: Guard against null/invalid clustering result
          if (!result || !result.story_id) {
            console.warn(`⚠️ Clustering returned no decision for article ${article.id}`);
            continue;
          }

          // Log clustering decision with score for observability
          const scoreStr = (typeof result.score === 'number') ? result.score.toFixed(3) : 'N/A';
          console.log(`[cluster] Article ${article.id} → Story ${result.story_id} (${result.status || 'unknown'}, score: ${scoreStr})`);

          this.stats.stories_clustered++;
        } catch (err) {
          console.error(`❌ Clustering failed for ${article.id}:`, err.message);
          // Continue with next article - don't fail the whole run
        }
      }

      console.log(`✅ Clustered ${this.stats.stories_clustered} articles`);

    } catch (err) {
      await this.recordProblem(PIPELINES.CLUSTERING, REASONS.PHASE_FAILED, 'rss_clustering', err.message);
    }
  }

  // ===================================================================
  // Enrichment
  // ===================================================================

  /**
   * Enrich a single story with atomic budget check
   */
  async enrichAndBillStory(story) {
    // Check budget atomically BEFORE enrichment
    const today = new Date().toISOString().split('T')[0];

    const { data, error } = await this.supabase.rpc('increment_budget_with_limit', {
      day_param: today,
      amount_usd: ESTIMATED_COST_PER_STORY,
      call_count: 1,
      daily_limit: DAILY_BUDGET_LIMIT
    });

    if (error) throw error;

    // Guard against malformed response
    if (!data || !Array.isArray(data) || !data[0]) {
      throw new Error('increment_budget_with_limit returned no data');
    }

    if (!data[0].success) {
      console.log(`⏸ Budget cap reached ($${DAILY_BUDGET_LIMIT}/day). Remaining: $${data[0].remaining}`);
      this.stats.enrichment_skipped_budget++;
      this.runStatus = 'partial_success';
      return false; // Signal to break enrichment loop
    }

    // Proceed with enrichment (call aliased import - no recursion)
    const result = await enrichStoryImpl(story, {
      supabase: this.supabase,
      openaiClient: this.plainOpenai
    });

    // Track cost
    this.stats.total_openai_cost_usd += result.cost;
    this.stats.stories_enriched++;

    console.log(`✅ Enriched story ${story.id}: $${result.cost.toFixed(6)} (${result.category})`);

    return true; // Continue enriching
  }

  /**
   * Enrich stories needing enrichment
   */
  async enrichStories() {
    try {
      // Get active stories needing enrichment (12h cooldown)
      const cooldownCutoff = new Date(Date.now() - ENRICHMENT_COOLDOWN_HOURS * 60 * 60 * 1000).toISOString();

      const { data: stories, error } = await this.supabase
        .from('stories')
        .select(`
          id,
          primary_headline,
          last_enriched_at,
          article_story!inner ( article_id )
        `)
        .eq('status', 'active')
        .or(`last_enriched_at.is.null,last_enriched_at.lt.${cooldownCutoff}`)
        .order('last_enriched_at', { ascending: true, nullsFirst: true })
        .limit(50);

      if (error) throw error;

      if (!stories || stories.length === 0) {
        console.log('✅ No stories need enrichment');
        return;
      }

      console.log(`🤖 Enriching ${stories.length} stories...`);

      for (const story of stories) {
        // Runtime guard (RUNTIME_LIMIT_MS = 4min, this.startTime set in constructor)
        if (Date.now() - this.startTime > RUNTIME_LIMIT_MS) {
          console.log('⏱ Runtime limit reached, stopping enrichment');
          this.runStatus = 'partial_success';
          break;
        }

        // NEW: Wrap enrichment call in try-catch (TTRC-277)
        // enrichAndBillStory throws on failure (no swallow inside)
        try {
          const shouldContinue = await this.enrichAndBillStory(story);
          if (!shouldContinue) {
            break; // Budget cap reached
          }
        } catch (enrichErr) {
          console.error(`❌ Enrichment failed for story ${story.id}:`, enrichErr.message);
          this.stats.enrichment_failed++;

          if (isFatalOpenAIError(enrichErr)) {
            await recordSkip(this.supabase, {
              pipeline: PIPELINES.STORY_ENRICHMENT,
              reason: REASONS.API_ERROR,
              entity_type: 'story',
              entity_id: story.id,
              metadata: { error_status: enrichErr.status, error_type: enrichErr.type, message: enrichErr.message?.slice(0, 200) }
            });
            this.runStatus = 'failed';
            console.error(`🚨 FATAL: OpenAI auth/payment error (${enrichErr.status}). Aborting enrichment.`);
            throw enrichErr;
          }

          await recordSkip(this.supabase, {
            pipeline: PIPELINES.STORY_ENRICHMENT,
            reason: REASONS.API_ERROR,
            entity_type: 'story',
            entity_id: story.id,
            metadata: { message: enrichErr.message?.slice(0, 200) }
          });

          this.runStatus = 'partial_success';

          try {
            await this.supabase
              .from('stories')
              .update({ last_enriched_at: new Date().toISOString() })
              .eq('id', story.id);
          } catch (updateErr) {
            console.error(`⚠️ Failed to update last_enriched_at for story ${story.id}:`, updateErr.message);
          }

          continue;
        }
      }

      console.log(`✅ Enriched ${this.stats.stories_enriched} stories (cost: $${this.stats.total_openai_cost_usd.toFixed(4)})`);

    } catch (err) {
      if (isFatalOpenAIError(err)) throw err;
      console.error('❌ Enrichment failed:', err.message);
    }
  }

  // ===================================================================
  // Story Maintenance (ADO-646)
  // ===================================================================

  /**
   * Age stories and continue the weekly embedding retirement, every run
   * (scripts/rss/story-maintenance.js), aiming to finish MAINTENANCE_END_MS into the run.
   * The results go into this.stats, which the run's end-of-run stats line prints; problems also
   * write pipeline_skips rows.
   */
  async maintainStories() {
    this.stats.story_maintenance = await runStoryMaintenance(this.supabase, { endBy: this.startTime + MAINTENANCE_END_MS });
  }

  // ===================================================================
  // Run Stats Logging
  // ===================================================================

  /**
   * Log run stats to admin.run_stats via RPC wrapper (fail-safe)
   * Uses log_run_stats RPC (migration 036) to access admin schema
   */
  async finalizeRunStats(status) {
    const finalStatus = status || this.runStatus || 'success';

    try {
      const { error } = await this.supabase.rpc('log_run_stats', {
        p_environment: this.environment,
        p_run_started_at: this.runStartedAt,
        p_run_finished_at: new Date().toISOString(),
        p_status: finalStatus,
        p_feeds_total: this.stats.feeds_total,
        p_feeds_processed: this.stats.feeds_processed,
        p_feeds_succeeded: this.stats.feeds_succeeded,
        p_feeds_failed: this.stats.feeds_failed,
        p_feeds_skipped_lock: this.stats.feeds_skipped_lock,
        p_feeds_304_cached: this.stats.feeds_304_cached,
        p_stories_clustered: this.stats.stories_clustered,
        p_stories_enriched: this.stats.stories_enriched,
        p_total_openai_cost_usd: this.stats.total_openai_cost_usd + this.spend.run.usd,
        p_enrichment_skipped_budget: this.stats.enrichment_skipped_budget,
        p_enrichment_failed: this.stats.enrichment_failed,  // 15th param (TTRC-277)
        p_entities_extracted: this.stats.entities_extracted  // 16th param (TTRC-298)
      });

      if (error) throw error;
      console.log(`📊 Run stats logged: ${finalStatus}`);
    } catch (finalizeErr) {
      console.error('[WARNING] Failed to log run stats:', finalizeErr.message);
      // Do NOT rethrow: run itself succeeded
    }
  }

  // ===================================================================
  // Main Run Flow
  // ===================================================================

  async run() {
    try {
      // TTRC-321 Phase 0: Set global run start for diagnostic logging
      globalThis.__RUN_START__ = new Date();
      console.log(`[RUN_START] ${globalThis.__RUN_START__.toISOString()}`);

      // Reset run state for batch dedup tracking
      resetRunState();

      console.log(`🚀 RSS Tracker starting (${this.environment.toUpperCase()})`);
      console.log(`⏰ Started at: ${this.runStartedAt}`);

      // 1. Process feeds
      const feeds = await this.selectFeeds();
      await this.processFeeds(feeds);

      await this.loadSpend();

      // 2. Generate embeddings for new articles (TTRC-299)
      // Must run BEFORE clustering so hybrid scoring has embeddings
      await this.enrichArticles();

      // 3. Extract entities from articles (TTRC-298)
      // Must run BEFORE clustering so entity overlap scoring works
      await this.extractArticleEntitiesPhase();
      await this.spend.save(this.supabase); // now, because clustering can run into the step timeout

      // 4. Cluster articles using hybrid scoring (TTRC-299)
      await this.clusterArticles();

      // 5. Enrich stories with AI summaries
      // Stories Claude Agent (docs/features/stories-claude-agent/) now owns enrichment,
      // running on its own 2-hour cloud-agent cron. Legacy GPT-4o-mini path kept as a
      // 60-day cold-standby rollback — re-enable only if the Claude agent needs to be
      // paused. Story rows created by clustering stay invisible (summary_neutral IS NULL,
      // TTRC-119 gate) until either path enriches them.
      if (process.env.ENABLE_LEGACY_STORY_ENRICHMENT === 'true') {
        console.log('⚠️  ENABLE_LEGACY_STORY_ENRICHMENT=true — running retired GPT enrichment path');
        await this.enrichStories();
      }

      // 6. Embedding retirement + story aging (ADO-646). Never throws.
      await this.maintainStories();

      // 7. Save the OpenAI spend, then log final stats
      await this.saveSpend();
      await this.finalizeRunStats();

      const elapsed = ((Date.now() - this.startTime) / 1000).toFixed(1);
      console.log(`✅ RSS Tracker complete in ${elapsed}s`);
      console.log(`📊 Stats:`, this.stats);

      // Log clustering override stats (TTRC-323/324 v2, TTRC-326)
      const clusterStats = getRunStats() ?? {};
      // Guard against undefined/null clusterStats and tier fields (AI code review blocker)
      const tierA = Number(clusterStats.attached324TierA ?? 0);
      const tierB = Number(clusterStats.attached324TierB ?? 0);
      const rpcFails = Number(clusterStats.latestArticlePubRpcFails ?? 0);
      const summaryObj = {
        type: 'CLUSTERING_SUMMARY',
        created: clusterStats.created,
        attached_normal: clusterStats.attachedNormal,
        attached_321_same_run: clusterStats.attached321SameRun,
        attached_323_exact_title: clusterStats.attached323ExactTitle,
        // Backwards compat - keep old key for one release
        attached_324_slug_embed: tierA + tierB,
        // New tier-specific keys (v2)
        attached_324_tier_a: tierA,
        attached_324_tier_b: tierB
      };
      // TTRC-326: Only log RPC failures if > 0 (avoid noise)
      if (rpcFails > 0) {
        summaryObj.latest_article_pub_rpc_fails = rpcFails;
      }
      // TTRC-336: Add batch dedup stats if any were considered
      const batchConsidered = Number(clusterStats.batchDedupConsidered ?? 0);
      if (batchConsidered > 0) {
        summaryObj.batch_dedup_considered = batchConsidered;
        summaryObj.batch_dedup_attached = Number(clusterStats.batchDedupAttached ?? 0);
        summaryObj.batch_dedup_rejected = Number(clusterStats.batchDedupRejected ?? 0);
        summaryObj.batch_dedup_shadow = Number(clusterStats.batchDedupShadow ?? 0);
      }
      console.log(JSON.stringify(summaryObj));

    } catch (err) {
      console.error('💥 RSS Tracker failed:', err.message);
      this.runStatus = 'failed';
      await this.saveSpend(); // the calls made before the failure still cost money
      await this.finalizeRunStats('failed');
      if (isOutOfCreditsError(err)) await alertOutOfCredits({ supabase: this.supabase });
      throw err;
    }
  }
}

// =====================================================================
// Main Entry Point
// =====================================================================

async function main() {
  // Kill switch guard
  if (process.env.RSS_TRACKER_RUN_ENABLED !== 'true') {
    console.log('🛑 RSS Tracker disabled via RSS_TRACKER_RUN_ENABLED');
    return;
  }

  const tracker = new RSSTracker();
  await tracker.run();
}

// Execute
main().catch(err => {
  console.error('💥 Fatal error:', err);
  process.exit(1);
});
