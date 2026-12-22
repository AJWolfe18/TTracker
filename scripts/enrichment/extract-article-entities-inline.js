/**
 * TTRC-298: Article Entity Extraction Module
 *
 * Shared module for extracting entities from article content.
 * Used by:
 *   - rss-tracker-supabase.js (pipeline entity extraction phase)
 *   - backfill-article-entities-inline.js (historical backfill)
 *
 * Features:
 *   - GPT-4o-mini extraction with canonical IDs
 *   - Entity deduplication (one vote per entity per article)
 *   - Defensive JSON parsing (separates parse vs API errors)
 *   - Normalization via entity-normalization.js
 */

import { normalizeEntities } from '../lib/entity-normalization.js';
import { recordSkip, PIPELINES, REASONS } from '../lib/skip-reasons.js';
import { isFatalOpenAIError } from '../lib/openai-errors.js';

// ============================================================================
// Entity Extraction Prompt
// ============================================================================

export const ENTITY_EXTRACTION_PROMPT = `You are a political entity extractor. Return ONLY valid JSON object.

Extract 3-8 key entities from this news article using CANONICAL IDs:

Entity formats (STRICT - use exactly these patterns):
* PERSON (US): US-<LASTNAME> (e.g., US-TRUMP, US-BIDEN, US-PELOSI)
* PERSON (International): <CC>-<LASTNAME> where CC is 2-letter country code
* ORG: ORG-<ABBREV> (e.g., ORG-DOJ, ORG-DHS, ORG-SUPREME-COURT, ORG-FBI)
* LOCATION: LOC-<NAME> (e.g., LOC-USA, LOC-TEXAS, LOC-UKRAINE)
* EVENT: EVT-<NAME> (e.g., EVT-JAN6, EVT-GOVERNMENT-SHUTDOWN)

=== INTERNATIONAL FIGURES - Use country code, NOT US- ===
- Netanyahu → IL-NETANYAHU
- Putin → RU-PUTIN
- Zelensky/Zelenskyy → UA-ZELENSKY
- MBS / Mohammed bin Salman → SA-MBS
- Xi Jinping → CN-XI
- Maduro → VE-MADURO
- Orban → HU-ORBAN
- Erdogan → TR-ERDOGAN
- Starmer / Farage (UK) → UK-STARMER, UK-FARAGE

=== POLITICAL PARTIES - Use canonical form ===
- Democrats / Democratic Party → ORG-DEM
- Republicans / GOP → ORG-GOP

=== EVENTS - Use full canonical form ===
- Government shutdown → EVT-GOVERNMENT-SHUTDOWN (not EVT-SHUTDOWN)
- Epstein files/scandal → EVT-EPSTEIN-FILES
- Do NOT invent new event IDs if a canonical one exists; use the canonical ID or omit

=== CRITICAL RULES ===
- Always use LOC-USA for the United States (NOT ORG-US or ORG-USA)
- Use ORG- prefix for government agencies: ORG-DOJ, ORG-WHITE-HOUSE, ORG-CONGRESS, ORG-SENATE
- State names use LOC- prefix: LOC-TEXAS, LOC-CALIFORNIA (NOT US-TEXAS)
- If unsure about canonical ID, OMIT the entity

=== NEVER USE these generic/garbage IDs ===
- US-MAYOR, US-PRESIDENT (use specific person name like US-BIDEN)
- ORG-GOVERNMENT, ORG-COURT, ORG-ADMINISTRATION (too vague)
- ORG-POLICE (use specific like ORG-CAPITOL-POLICE or ORG-NYPD)
- US-FUNDING, US-POLICY, US-REFORM, US-CITIZENS (concepts, not entities)

=== FUNDAMENTAL RULE ===
Only emit entities that are PEOPLE, ORGANIZATIONS, LOCATIONS, or NAMED EVENTS.
Do NOT create entities for generic concepts (e.g., 'funding', 'policy', 'citizens', 'reform').

Examples:
GOOD: "US-TRUMP" for Donald Trump
GOOD: "IL-NETANYAHU" for Netanyahu (NOT US-NETANYAHU)
GOOD: "SA-MBS" for Mohammed bin Salman
GOOD: "LOC-USA" for United States
GOOD: "ORG-DEM" for Democrats
BAD: "US-NETANYAHU" - wrong prefix, use IL-NETANYAHU
BAD: "ORG-DEMOCRATS" - use ORG-DEM
BAD: "US-FUNDING" - not an entity, omit
BAD: "ORG-GOVERNMENT" - too vague, omit

Return JSON object format:
{
  "entities": [
    {
      "id": "US-TRUMP",
      "name": "Donald Trump",
      "type": "PERSON",
      "confidence": 0.95
    }
  ]
}

Guidelines:
- Only include entities with confidence ≥0.70
- Sort by importance/salience
- Prefer fewer high-quality entities over many weak ones
- Keep diverse types (not all PERSONs unless justified)
- If you cannot assign canonical ID, omit the entity
- Return empty array {"entities": []} if no entities found

IMPORTANT: Return ONLY the JSON object with "entities" key.`;

// ============================================================================
// Main Extraction Function
// ============================================================================

/**
 * Extract entities from article title and content
 * @param {string} title - Article title
 * @param {string} content - Article content (scraped_content or excerpt)
 * @param {OpenAI} openaiClient - OpenAI client instance
 * @param {object} [options]
 * @param {import('@supabase/supabase-js').SupabaseClient} [options.supabase] - If provided, skip events are recorded to pipeline_skips
 * @param {string|number} [options.articleId] - Article ID to associate with skip events
 * @param {(err: Error) => boolean} [options.rethrow] - Which API errors to throw instead of answering failed
 * @returns {Promise<{entities: Array, tokens: object|null, failed?: true}>} failed: no usable answer, so
 *   the empty list does not mean "nothing to tag"
 */
export async function extractArticleEntities(title, content, openaiClient, options = {}) {
  const { supabase = null, articleId = null, rethrow = isFatalOpenAIError } = options;

  // Prepare article text (truncate to 4000 chars for token efficiency)
  const articleText = `Title: ${title}\n\nContent: ${content || '(no content)'}`.slice(0, 4000);

  try {
    const response = await openaiClient.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: ENTITY_EXTRACTION_PROMPT },
        { role: 'user', content: articleText }
      ],
      temperature: 0.1,
      max_tokens: 500,
      response_format: { type: 'json_object' }
    });

    // Defensive JSON parsing - separate parse errors from API errors
    let entities = [];
    try {
      const responseText = response.choices[0].message.content || '{}';
      const parsed = JSON.parse(responseText);

      // Handle different response formats
      if (Array.isArray(parsed.entities)) {
        entities = parsed.entities;
      } else if (Array.isArray(parsed.entity)) {
        entities = parsed.entity;
      } else if (Array.isArray(parsed)) {
        entities = parsed;
      } else {
        console.warn('[entity-extraction] Unexpected JSON structure, returning empty');
        await recordSkip(supabase, {
          pipeline: PIPELINES.ENTITY_EXTRACTION,
          reason: REASONS.PARSE_ERROR,
          entity_type: 'article',
          entity_id: articleId,
          metadata: { cause: 'unexpected_json_structure' }
        });
        return { entities: [], tokens: response.usage, failed: true };
      }
    } catch (parseErr) {
      console.error('[entity-extraction] JSON parse error:', parseErr.message);
      await recordSkip(supabase, {
        pipeline: PIPELINES.ENTITY_EXTRACTION,
        reason: REASONS.PARSE_ERROR,
        entity_type: 'article',
        entity_id: articleId,
        metadata: { cause: 'json_parse_failed', message: parseErr.message }
      });
      return { entities: [], tokens: response.usage, failed: true };
    }

    // Normalize entity IDs using existing normalization module
    entities = normalizeEntities(entities);

    // Filter to high-confidence entities with valid IDs
    entities = entities.filter(e => e?.id && (e.confidence ?? 1) >= 0.70);

    // Deduplicate by entity ID (one vote per article)
    // Keep highest confidence if duplicate
    const map = new Map();
    for (const e of entities) {
      const existing = map.get(e.id);
      if (!existing || (e.confidence ?? 1) > (existing.confidence ?? 1)) {
        map.set(e.id, e);
      }
    }
    const uniqueEntities = Array.from(map.values());

    return { entities: uniqueEntities, tokens: response.usage };

  } catch (err) {
    console.error(`[entity-extraction] API error: ${err.message}`);
    await recordSkip(supabase, {
      pipeline: PIPELINES.ENTITY_EXTRACTION,
      reason: REASONS.API_ERROR,
      entity_type: 'article',
      entity_id: articleId,
      metadata: { message: err.message }
    });
    if (rethrow(err)) throw err;
    return { entities: [], tokens: null, failed: true };
  }
}
