# Code Patterns & Best Practices

## Purpose
Reusable code patterns for TrumpyTracker. **Follow these patterns to maintain consistency.** Claude Code adds new patterns here when implementing reusable solutions.

---

## Database Queries

### Cursor Pagination (REQUIRED)
**Use this pattern, NOT offset pagination.**

```javascript
// Frontend: StoryList.jsx pattern
const [stories, setStories] = useState([]);
const [cursor, setCursor] = useState(null);
const [hasMore, setHasMore] = useState(true);

const loadMore = async () => {
  const { data, error } = await supabase
    .from('stories')
    .select('*')
    .order('created_at', { ascending: false })
    .lt('created_at', cursor) // Use cursor from last result
    .limit(20);

  if (error) {
    console.error('Load failed:', error);
    return;
  }

  setStories(prev => [...prev, ...data]);
  
  // Set cursor to last item's timestamp
  if (data.length > 0) {
    setCursor(data[data.length - 1].created_at);
  }
  
  // Check if more results exist
  setHasMore(data.length === 20);
};
```

**Why:** Performance at scale, cost optimization  
**Created:** Migration 018  
**Used in:** StoryList.jsx, ArticleList.jsx  
**Reference:** [Supabase Pagination Docs](https://supabase.com/docs/guides/api/pagination)

---

### Joining with Counts
**Pattern for story + article count queries**

```javascript
const { data, error } = await supabase
  .from('stories')
  .select(`
    *,
    article_count:article_story(count)
  `)
  .order('created_at', { ascending: false })
  .limit(20);
```

**Why:** Single query instead of N+1  
**Created:** Story view implementation  
**Used in:** StoryList.jsx, StoryDetail.jsx

---

### Nested Relations
**Pattern for fetching story with articles and sources**

```javascript
const { data, error } = await supabase
  .from('stories')
  .select(`
    *,
    article_story (
      *,
      sources (
        name,
        url
      )
    )
  `)
  .eq('id', storyId)
  .single();
```

**Why:** Single query for full story view  
**Created:** Story detail page  
**Used in:** StoryDetail.jsx

---

### Selection Guard with Inner Join
**Pattern for selecting records that MUST have related data**

```javascript
// Example: Select only stories that have articles
const { data: stories, error } = await supabase
  .from('stories')
  .select(`
    id,
    primary_headline,
    last_enriched_at,
    article_story!inner ( article_id )  // !inner = MUST have ≥1 article
  `)
  .eq('status', 'active')
  .order('last_enriched_at', { ascending: true, nullsFirst: true })
  .limit(50);
```

**How `!inner` works:**
- PostgREST inner join syntax
- Only returns parent records that have ≥1 matching child record
- Automatically filters out orphaned records
- More efficient than client-side filtering or separate "exists" queries

**When to use:**
- Enrichment: Only stories with articles can be enriched
- Processing: Only orders with line items should be processed
- Display: Only playlists with tracks should be shown
- Any scenario where related data is **required**, not optional

**Why:** Prevents "No related records found" errors at processing time. Filters at query level instead of after fetch.

**Created:** TTRC-280 (Enrichment retry)  
**Date:** November 20, 2025  
**Used in:** `scripts/rss-tracker-supabase.js` (enrichStories method)

**Alternative (for optional relations):**
```javascript
// !left = Include parent even if no children (optional relation)
const { data } = await supabase
  .from('stories')
  .select(`
    *,
    article_story!left ( article_id )  // May return 0 articles
  `)
```

---

## Error Handling

### Edge Functions Pattern
**ALWAYS use this structure for Edge Functions**

```typescript
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

Deno.serve(async (req: Request) => {
  try {
    // Parse input
    const { param } = await req.json();
    
    // Validate input
    if (!param) {
      return new Response(
        JSON.stringify({ error: 'Missing required parameter' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Main logic
    const result = await someOperation(param);

    // Success response
    return new Response(
      JSON.stringify({ data: result }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    // Log for debugging in Supabase logs
    console.error('Function failed:', error);
    
    // User-friendly error response
    return new Response(
      JSON.stringify({ 
        error: 'Internal server error',
        message: error.message 
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
});
```

**Why:** Consistent error handling, better debugging  
**Created:** RSS Edge Functions  
**Used in:** All Edge Functions in `supabase/functions/`

---

### React Component Error Boundaries
**Pattern for UI error handling**

```javascript
const [error, setError] = useState(null);
const [loading, setLoading] = useState(true);

useEffect(() => {
  const fetchData = async () => {
    try {
      setLoading(true);
      setError(null);
      
      const { data, error } = await supabase
        .from('stories')
        .select('*');

      if (error) throw error;
      
      setStories(data);
    } catch (err) {
      console.error('Fetch failed:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  fetchData();
}, []);

// UI rendering
if (loading) return <div>Loading...</div>;
if (error) return <div>Error: {error}</div>;
```

**Why:** User-friendly error states, prevent crashes  
**Created:** Story view components  
**Used in:** All data-fetching components

---

## React Patterns (Reference)

> **Note:** The site is a React + TypeScript app in `src/`. Check the existing hooks in `src/hooks/` first.

### Custom Hook for Data Fetching
**Reusable hook pattern**

```javascript
// hooks/useStories.js
export function useStories() {
  const [stories, setStories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [hasMore, setHasMore] = useState(true);

  const loadMore = async () => {
    try {
      setLoading(true);
      
      let query = supabase
        .from('stories')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(20);

      if (cursor) {
        query = query.lt('created_at', cursor);
      }

      const { data, error } = await query;
      
      if (error) throw error;

      setStories(prev => cursor ? [...prev, ...data] : data);
      
      if (data.length > 0) {
        setCursor(data[data.length - 1].created_at);
      }
      
      setHasMore(data.length === 20);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMore();
  }, []);

  return { stories, loading, error, loadMore, hasMore };
}
```

**Why:** DRY principle, reusable logic  
**Created:** Story list refactor  
**Used in:** StoryList.jsx, HomePage.jsx

---

## TypeScript Types (Edge Functions)

> **Note:** TypeScript is used in Edge Functions and in the React app (`src/`).

### Supabase Generated Types
**Use generated types in Edge Functions**

```typescript
// Import generated types
import { Database } from '../types/supabase';

type Story = Database['public']['Tables']['stories']['Row'];
type StoryInsert = Database['public']['Tables']['stories']['Insert'];
type StoryUpdate = Database['public']['Tables']['stories']['Update'];

// Use in functions
async function getStory(id: string): Promise<Story | null> {
  const { data } = await supabase
    .from('stories')
    .select('*')
    .eq('id', id)
    .single();
  
  return data;
}
```

**Why:** Type safety, auto-complete, catch errors  
**Created:** TypeScript migration  
**Generated via:** `supabase-test:generate_typescript_types`  
**Used in:** All TypeScript files

---

## File Organization

### Current Project Structure
```
index.html                  # Vite entry for the React app (src/)
admin.html                  # Vite entry for the admin page (src/admin/)

public/
├── shared.js               # Legacy helpers (no page loads it; kept for its test)
└── supabase-browser-config.js  # Supabase client config (admin page)

scripts/
├── rss-tracker-supabase.js # Main RSS pipeline
├── enrichment/             # AI enrichment
│   ├── enrich-stories-inline.js
│   ├── prompts/            # Per-feature prompts
│   │   ├── stories.js
│   │   └── pardons.js
│   ├── prompts.js          # Barrel re-export (backwards compat)
│   └── scraper.js
└── rss/                    # RSS parsing
    └── fetch_feed.js

supabase/functions/         # Edge Functions
├── stories-active/
├── stories-detail/
└── articles-manual/
```

**Note:** The site is React + TypeScript in `src/`. The admin page is React + JavaScript in `src/admin/`, one file per tab.
**Created:** Project structure
**Reference:** Repository root

---

## Styling Patterns

### Tailwind Class Organization
**Order classes for readability**

```jsx
// Layout → Spacing → Typography → Colors → Effects
<div className="
  flex flex-col              // Layout
  p-4 gap-4                  // Spacing
  text-lg font-semibold      // Typography
  bg-white text-gray-900     // Colors
  rounded-lg shadow-md       // Effects
  hover:shadow-lg            // States
">
```

**Why:** Consistent, scannable  
**Created:** UI refactor  
**Used in:** All components

---

## Environment Variables

### Supabase Client Setup
**ALWAYS use environment variables**

```javascript
// src/config/supabase.js
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
```

**Why:** Security, easy environment switching  
**Created:** Initial setup  
**Used in:** All components importing Supabase

---

## Testing Patterns

### Manual Test Checklist (Until Puppeteer Setup)
**Run before every PR**

```markdown
- [ ] Feature works in Chrome
- [ ] Feature works in Firefox  
- [ ] Mobile responsive (DevTools mobile view)
- [ ] No console errors
- [ ] Network tab shows efficient queries
- [ ] Loading states display correctly
- [ ] Error states display correctly
- [ ] Empty states display correctly
```

**Why:** Catch bugs before PR  
**Created:** QA process  
**Used in:** Every feature implementation

---

## Performance Patterns

### Debouncing User Input
**For search, filters, etc.**

```javascript
import { useState, useEffect } from 'react';

function SearchComponent() {
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedTerm, setDebouncedTerm] = useState('');

  // Debounce search term
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedTerm(searchTerm);
    }, 500); // 500ms delay

    return () => clearTimeout(timer);
  }, [searchTerm]);

  // Fetch when debounced term changes
  useEffect(() => {
    if (debouncedTerm) {
      fetchResults(debouncedTerm);
    }
  }, [debouncedTerm]);

  return (
    <input 
      value={searchTerm}
      onChange={(e) => setSearchTerm(e.target.value)}
      placeholder="Search stories..."
    />
  );
}
```

**Why:** Reduce API calls, better UX  
**Created:** Search feature  
**Used in:** Search, filters

---

## Content Extraction Patterns

### Mozilla Readability with Three-Tier Fallback
**ALWAYS use this pattern for article scraping**

```javascript
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';

/**
 * Tier 1: Mozilla Readability (intelligent extraction)
 */
function extractMainTextWithReadability(html, articleUrl) {
  // JSDOM with secure defaults: no script execution, no external resources
  const dom = new JSDOM(html, { url: articleUrl });

  const reader = new Readability(dom.window.document, {
    keepClasses: false // Cleaner text output
  });

  const article = reader.parse();
  if (!article || !article.textContent) return '';

  return article.textContent.replace(/\s+/g, ' ').trim();
}

/**
 * Tier 2: Regex fallback (proven method)
 */
function extractFallbackWithRegex(html) {
  // Look for <article> or common content containers
  let m = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  let chunk = m?.[1];
  if (!chunk) {
    m = html.match(/<(div|section)\b[^>]*(article-body|story-body|entry-content)[^>]*>([\s\S]*?)<\/\1>/i);
    chunk = m?.[3];
  }
  if (!chunk) return '';

  // Strip HTML tags and clean
  return chunk
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Main scraper: Try Readability → Regex → RSS
 */
async function scrapeArticleBody(url) {
  const html = await fetchHTML(url);
  let text = '';

  // Tier 1: Try Readability
  try {
    text = extractMainTextWithReadability(html, url);
    if (text && text.length >= 300) {
      console.log(`scraped_ok method=readability host=${host} len=${text.length}`);
      return text;
    }
  } catch (e) {
    console.log(`readability_fail host=${host} err=${e.message}`);
  }

  // Tier 2: Try regex fallback
  const alt = extractFallbackWithRegex(html);
  if (alt && alt.length >= 300) {
    console.log(`scraped_ok method=regex_fallback host=${host} len=${alt.length}`);
    return alt;
  }

  // Tier 3: Return empty (RSS fallback handled by caller)
  return '';
}
```

**Why:**
- **Readability:** Battle-tested Firefox Reader Mode algorithm, 70-80% success rate
- **Regex fallback:** Proven method for sites where Readability fails
- **RSS fallback:** Always works, uses article description
- **Observable:** Logs which method succeeded for monitoring

**Security:**
- JSDOM uses secure defaults (no script execution, no external resources)
- Never use `runScripts: "outside-only"` or similar (too permissive)
- Only pass `url` option to JSDOM for context

**When to use:**
- Scraping news articles from allow-listed domains
- Need clean, ad-free article text
- Want graceful degradation (Readability → Regex → RSS)

**When NOT to use:**
- JavaScript-rendered content (need Playwright/Puppeteer)
- Paywalled sites (will fail gracefully to RSS)
- Non-article pages (use regex patterns only)

**Created:** 2025-11-09 (TTRC-260)  
**Used in:** `scripts/enrichment/scraper.js`  
**Dependencies:** `jsdom`, `@mozilla/readability`  
**Reference:** [Mozilla Readability](https://github.com/mozilla/readability)

---

## Adding New Patterns

**When Code implements something reusable:**

1. Document the pattern here
2. Include:
   - Code example
   - Why use this pattern
   - Where it's used
   - When it was created
3. Note in PR: "Added pattern to code-patterns.md"

---

_Last Updated: 2026-01-12_
_Maintained by: Claude Code_
_Reference: `/docs/database/database-schema.md` for schema details_
