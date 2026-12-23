-- Migration 149: a merge carries the front to the surviving story (ADO-636)
-- What: merge_stories moves the loser's story_event row to the survivor when the survivor has none; otherwise the
--   survivor keeps its own. story_merge_audit keeps the loser's row, and unmerge_story puts it back. Ends with a
--   one-time clean-up of the stories merged before this. The admin shows the change right away, the homepage after the
--   next news run (refresh_tracker_derived).
-- EXPECT (last result): merged_stories_with_front = 0. PROD had 113 on December 21, 2026: 97 same front, 12 to move, 4 different.
-- RLS: no new table. Private helper functions, no role can call them. Needs migrations 102, 107 and 111.
-- Rollback: re-run merge_stories from 102 and unmerge_story from 107, drop trigger trg_story_event_skip_merged.
--   The new columns can stay. The clean-up stays; what it changed is in
--   story_merge_audit.loser_front.

-- ----------------------------------------------------------------------------
-- PART A: the snapshot
-- ----------------------------------------------------------------------------
ALTER TABLE public.story_merge_audit
  ADD COLUMN IF NOT EXISTS loser_front JSONB,
  ADD COLUMN IF NOT EXISTS loser_front_result TEXT
    CONSTRAINT story_merge_audit_front_result_check CHECK (loser_front_result IN ('moved', 'same_front', 'dropped'));

COMMENT ON COLUMN public.story_merge_audit.loser_front IS
  'ADO-636: the loser''s story_event row at merge time, NULL when it was on no front. unmerge_story restores it.';
COMMENT ON COLUMN public.story_merge_audit.loser_front_result IS
  'ADO-636: moved = the survivor had no front and took it; same_front = both were on it; dropped = the survivor kept its own, different front.';

-- No foreign key: it is only ever compared with the audit row in hand.
ALTER TABLE public.story_event
  ADD COLUMN IF NOT EXISTS via_merge_id BIGINT;

COMMENT ON COLUMN public.story_event.via_merge_id IS
  'ADO-636: the story_merge_audit row of the merge that brought this front to the story; NULL when it was filed on the story itself.';

-- ----------------------------------------------------------------------------
-- PART B: move and restore
-- ----------------------------------------------------------------------------
-- Callers lock story_event first (EXCLUSIVE: reads go on, other writers wait), before they lock any story. So a
-- front edit is either finished or not started, and a merge cannot deadlock with the sweep, the agent or the admin.
-- p_audit_id may be NULL (a merge from before story_merge_audit existed): then nothing is kept to restore.
CREATE OR REPLACE FUNCTION public.merge_story_front(p_loser_id BIGINT, p_survivor_id BIGINT, p_audit_id BIGINT)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_loser_front     story_event;
  v_survivor_front  BIGINT;
  v_result          TEXT;
BEGIN
  SELECT * INTO v_loser_front FROM story_event WHERE story_id = p_loser_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT event_id INTO v_survivor_front FROM story_event WHERE story_id = p_survivor_id;
  IF NOT FOUND THEN
    v_result := 'moved';
    UPDATE story_event SET story_id = p_survivor_id, via_merge_id = p_audit_id WHERE story_id = p_loser_id;
  ELSE
    v_result := CASE WHEN v_survivor_front = v_loser_front.event_id THEN 'same_front' ELSE 'dropped' END;
    DELETE FROM story_event WHERE story_id = p_loser_id;
  END IF;

  -- Never replace an earlier snapshot: a row filed on a story that was merged already is not its original front.
  UPDATE story_merge_audit
  SET loser_front = to_jsonb(v_loser_front), loser_front_result = v_result
  WHERE id = p_audit_id AND loser_front IS NULL;
  RETURN v_result;
END;
$$;

-- Files a story on a front from a snapshot. Skips a front that was deleted since, and drops links to an update or
-- an earlier front that are gone.
CREATE OR REPLACE FUNCTION public.restore_story_front(p_story_id BIGINT, p_front JSONB, p_via_merge_id BIGINT)
RETURNS VOID
LANGUAGE sql
SET search_path = pg_catalog, public, extensions
AS $$
  INSERT INTO story_event (story_id, event_id, event_update_id, assigned_by, confidence, assigned_at,
                           reassigned_at, reassigned_from_event_id, note, via_merge_id)
  SELECT p_story_id, f.event_id,
         (SELECT eu.id FROM event_updates eu WHERE eu.id = f.event_update_id AND eu.event_id = f.event_id),
         f.assigned_by, f.confidence, f.assigned_at, f.reassigned_at,
         (SELECT e.id FROM events e WHERE e.id = f.reassigned_from_event_id),
         f.note, p_via_merge_id
  FROM jsonb_populate_record(NULL::story_event, p_front) f
  WHERE EXISTS (SELECT 1 FROM events e WHERE e.id = f.event_id)
  ON CONFLICT (story_id) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.unmerge_story_front(p_audit_id BIGINT)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_audit  story_merge_audit;
  v_front  story_event;
  v_next   story_merge_audit;
BEGIN
  SELECT * INTO v_audit FROM story_merge_audit WHERE id = p_audit_id;
  IF v_audit.loser_front IS NULL THEN
    RETURN;
  END IF;

  -- The snapshot decides, not a row filed on the story while it was merged away.
  DELETE FROM story_event WHERE story_id = v_audit.loser_id;

  IF v_audit.loser_front_result = 'moved' THEN
    -- The survivor only had this front through the loser, so the row itself goes back, with whatever was added to it
    -- since (a link to an update, a renamed or combined front). When someone moved the survivor to another front, that
    -- stays, and the loser gets its snapshot.
    v_front := jsonb_populate_record(NULL::story_event, v_audit.loser_front);
    UPDATE story_event SET story_id = v_audit.loser_id, via_merge_id = v_front.via_merge_id
    WHERE story_id = v_audit.survivor_id
      AND via_merge_id = p_audit_id
      AND reassigned_at IS NOT DISTINCT FROM v_front.reassigned_at;

    IF FOUND THEN
      -- Another story still merged into the survivor may have brought a front as well: that one takes its place.
      SELECT * INTO v_next FROM story_merge_audit a
      WHERE a.survivor_id = v_audit.survivor_id AND a.unmerged_at IS NULL AND a.id <> p_audit_id
        AND EXISTS (SELECT 1 FROM events e WHERE e.id = (a.loser_front->>'event_id')::BIGINT)
      ORDER BY a.merged_at, a.id LIMIT 1;
      IF FOUND THEN
        PERFORM restore_story_front(v_next.survivor_id, v_next.loser_front, v_next.id);
        UPDATE story_merge_audit SET loser_front_result = 'moved' WHERE id = v_next.id;
      END IF;
      RETURN;
    END IF;
  END IF;

  PERFORM restore_story_front(v_audit.loser_id, v_audit.loser_front, (v_audit.loser_front->>'via_merge_id')::BIGINT);
END;
$$;

-- Filing a story that was merged away does nothing: the agent or the sweep may have picked it just before the merge.
-- The insert waits for the merge's table lock first, so this always sees the outcome. The agent records the refusal.
CREATE OR REPLACE FUNCTION public.skip_front_for_merged_story()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stories WHERE id = NEW.story_id AND status = 'merged_into') THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_story_event_skip_merged ON public.story_event;
CREATE TRIGGER trg_story_event_skip_merged
  BEFORE INSERT ON public.story_event
  FOR EACH ROW EXECUTE FUNCTION public.skip_front_for_merged_story();

REVOKE ALL ON FUNCTION public.skip_front_for_merged_story() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.merge_story_front(BIGINT, BIGINT, BIGINT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.restore_story_front(BIGINT, JSONB, BIGINT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.unmerge_story_front(BIGINT) FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- PART C: merge_stories = migration 102 plus step 2b and 'front' in the answer
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_stories(
  p_loser_id    BIGINT,
  p_survivor_id BIGINT,
  p_run_id      TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_merge_cap CONSTANT INT := 10;   -- hard per-run cap (matches prompt cap)
  v_run_count INT;
  v_loser_status      TEXT;
  v_loser_merged      BIGINT;
  v_loser_first_seen  TIMESTAMPTZ;
  v_loser_last_upd    TIMESTAMPTZ;
  v_surv_status       TEXT;
  v_surv_merged       BIGINT;
  v_loser_article_ids TEXT[];
  v_moved   INT := 0;
  v_new_count INT := 0;
  v_audit_id  BIGINT;
  v_front     TEXT;
BEGIN
  -- 1. Validate
  IF p_loser_id IS NULL OR p_survivor_id IS NULL OR p_loser_id = p_survivor_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_ids');
  END IF;

  -- p_run_id is REQUIRED (Codex P1): the DB-side hard cap is enforced per run_id, so a caller that omits
  -- it (stale prompt, malformed run, ad-hoc service-role call) would otherwise bypass the cap entirely.
  -- Reject before any mutation. The live agent always passes its RUN_ID.
  IF p_run_id IS NULL OR p_run_id = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'missing_run_id');
  END IF;

  -- 1a. Lock both story rows in ascending id order to serialize concurrent merges of the same
  --     loser/survivor and prevent a lost-update race on the tombstone pointer (Codex P1). Ordering by
  --     id avoids A->B / B->A deadlocks. Rows that don't exist are simply not locked; the NOT FOUND
  --     checks below still catch a missing loser/survivor.
  LOCK TABLE story_event IN EXCLUSIVE MODE; -- before any story lock, see PART B (ADO-636)
  PERFORM 1 FROM stories WHERE id IN (p_loser_id, p_survivor_id) ORDER BY id FOR UPDATE;

  SELECT status, merged_into_story_id, first_seen_at, last_updated_at
    INTO v_loser_status, v_loser_merged, v_loser_first_seen, v_loser_last_upd
    FROM stories WHERE id = p_loser_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'loser_not_found');
  END IF;

  SELECT status, merged_into_story_id
    INTO v_surv_status, v_surv_merged
    FROM stories WHERE id = p_survivor_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'survivor_not_found');
  END IF;

  -- Already merged (idempotent no-op) — do not double-merge or reopen a tombstone.
  IF v_loser_status = 'merged_into' OR v_loser_merged IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'skipped', true, 'reason', 'loser_already_merged',
                              'survivor_id', v_loser_merged);
  END IF;
  IF v_surv_status = 'merged_into' OR v_surv_merged IS NOT NULL THEN
    -- Refuse to merge into a tombstone; caller should target the ultimate survivor.
    RETURN jsonb_build_object('ok', false, 'reason', 'survivor_is_merged',
                              'survivor_points_to', v_surv_merged);
  END IF;

  -- 1b. Atomically reserve a merge slot against the per-run hard cap BEFORE mutating anything (Codex P2).
  --     ON CONFLICT ... WHERE merge_count < cap makes check-and-increment one atomic step, so concurrent
  --     same-run calls cannot collectively exceed the cap. No row returned => already at cap => abort.
  --     Rolls back with the transaction if a later merge step throws (never over-counts on failure).
  -- (p_run_id is guaranteed non-null by the required-arg check above, so this always runs.)
  INSERT INTO judge_run_merge_count (run_id, merge_count, updated_at)
  VALUES (p_run_id, 1, NOW())
  ON CONFLICT (run_id) DO UPDATE
    SET merge_count = judge_run_merge_count.merge_count + 1, updated_at = NOW()
    WHERE judge_run_merge_count.merge_count < v_merge_cap
  RETURNING merge_count INTO v_run_count;
  IF v_run_count IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'run_merge_cap_reached',
                              'cap', v_merge_cap, 'run_id', p_run_id);
  END IF;

  -- 1c. Snapshot the loser's article membership BEFORE repointing, so a wrong merge is reversible.
  SELECT COALESCE(ARRAY_AGG(article_id), ARRAY[]::text[])
    INTO v_loser_article_ids
    FROM article_story WHERE story_id = p_loser_id;
  INSERT INTO story_merge_audit (run_id, loser_id, survivor_id, loser_article_ids)
  VALUES (p_run_id, p_loser_id, p_survivor_id, v_loser_article_ids)
  RETURNING id INTO v_audit_id;

  -- 2. Repoint article_story loser -> survivor.
  UPDATE article_story a
  SET story_id = p_survivor_id
  WHERE a.story_id = p_loser_id
    AND NOT EXISTS (
      SELECT 1 FROM article_story b
      WHERE b.story_id = p_survivor_id AND b.article_id = a.article_id
    );
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  -- Drop any loser links that couldn't move (article already on survivor).
  DELETE FROM article_story WHERE story_id = p_loser_id;

  -- 2b. The survivor takes over the loser's front (ADO-636).
  v_front := merge_story_front(p_loser_id, p_survivor_id, v_audit_id);

  -- 3 + 4 + P2. Recompute survivor centroid + entity_counter + top_entities + latest_article_published_at
  -- from its (now-merged) members; widen time span; union the loser's topic_slugs (clustering bridge).
  WITH sa AS (
    SELECT a.embedding_v1, a.published_at
    FROM article_story asg
    JOIN articles a ON a.id = asg.article_id
    WHERE asg.story_id = p_survivor_id
  ),
  ctr AS (
    SELECT AVG(embedding_v1) AS exact_centroid
    FROM sa WHERE embedding_v1 IS NOT NULL
  ),
  recency AS (
    SELECT MAX(published_at) AS max_pub FROM sa
  ),
  ent_counts AS (
    SELECT (ent->>'id') AS entity_id, COUNT(*)::int AS cnt
    FROM article_story asg
    JOIN articles a ON a.id = asg.article_id
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.entities, '[]'::jsonb)) ent
    WHERE asg.story_id = p_survivor_id
      AND (ent->>'id') IS NOT NULL AND (ent->>'id') <> ''
    GROUP BY (ent->>'id')
  ),
  counter AS (
    SELECT
      COALESCE(jsonb_object_agg(entity_id, cnt), '{}'::jsonb) AS counter_json,
      COALESCE(ARRAY(
        SELECT entity_id FROM ent_counts
        ORDER BY cnt DESC, entity_id ASC
        LIMIT 5
      ), ARRAY[]::text[]) AS top5
    FROM ent_counts
  ),
  -- Union survivor + loser topic_slugs (dedup, drop NULLs) so the slug candidate block still matches
  -- future articles that would have hit the loser's unique slugs. ADO-533 P2.
  slugs AS (
    SELECT COALESCE(ARRAY(
      SELECT DISTINCT sl FROM (
        SELECT unnest(COALESCE((SELECT topic_slugs FROM stories WHERE id = p_survivor_id), ARRAY[]::text[])) AS sl
        UNION
        SELECT unnest(COALESCE((SELECT topic_slugs FROM stories WHERE id = p_loser_id), ARRAY[]::text[])) AS sl
      ) u
      WHERE sl IS NOT NULL AND sl <> ''
    ), ARRAY[]::text[]) AS merged_slugs
  )
  UPDATE stories s
  SET centroid_embedding_v1      = COALESCE((SELECT exact_centroid FROM ctr), s.centroid_embedding_v1),
      entity_counter             = (SELECT counter_json FROM counter),
      top_entities               = (SELECT top5 FROM counter),
      topic_slugs                = (SELECT merged_slugs FROM slugs),
      latest_article_published_at = COALESCE((SELECT max_pub FROM recency), s.latest_article_published_at),
      first_seen_at              = LEAST(s.first_seen_at, v_loser_first_seen),
      last_updated_at            = GREATEST(s.last_updated_at, v_loser_last_upd)
  WHERE s.id = p_survivor_id;

  -- 5. Recount source_count from actual member rows.
  SELECT COUNT(*)::int INTO v_new_count FROM article_story WHERE story_id = p_survivor_id;
  UPDATE stories SET source_count = v_new_count WHERE id = p_survivor_id;

  -- 6. Tombstone the loser (redirect, never delete).
  UPDATE stories
  SET status = 'merged_into',
      merged_into_story_id = p_survivor_id
  WHERE id = p_loser_id;

  -- (cap slot already reserved+incremented atomically in step 1b — no post-merge increment needed.)

  RETURN jsonb_build_object(
    'ok', true,
    'skipped', false,
    'loser_id', p_loser_id,
    'survivor_id', p_survivor_id,
    'articles_moved', v_moved,
    'survivor_source_count', v_new_count,
    'front', v_front
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- PART D: unmerge_story = migration 107 plus the front
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.unmerge_story(
  p_loser_id BIGINT,
  p_run_id   TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_audit_id        BIGINT;
  v_survivor_id     BIGINT;
  v_article_ids     TEXT[];
  v_locked_survivor BIGINT;
  v_loser_status    TEXT;
  v_loser_merged    BIGINT;
  v_surv_status     TEXT;
  v_surv_merged     BIGINT;
  v_moved           INT := 0;
BEGIN
  IF p_loser_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_ids');
  END IF;
  IF p_run_id IS NULL OR p_run_id = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'missing_run_id');
  END IF;

  -- Latest un-consumed snapshot for this loser. PRE-LOCK pass: this only identifies which
  -- survivor row to lock — the authoritative read happens again below, under the locks.
  SELECT id, survivor_id, loser_article_ids
    INTO v_audit_id, v_survivor_id, v_article_ids
    FROM story_merge_audit
    WHERE loser_id = p_loser_id AND unmerged_at IS NULL
    ORDER BY merged_at DESC, id DESC
    LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_merge_snapshot');
  END IF;

  -- Lock both story rows in ascending id order (deadlock-safe, serializes vs merge_stories).
  LOCK TABLE story_event IN EXCLUSIVE MODE; -- before any story lock, see PART B (ADO-636)
  PERFORM 1 FROM stories WHERE id IN (p_loser_id, v_survivor_id) ORDER BY id FOR UPDATE;

  -- Re-read the snapshot now that we hold the locks (codex P2 on PR #109): in the pre-lock
  -- window a concurrent unmerge could have consumed the row we selected and a re-merge written
  -- a fresh one — acting on the stale copy would restore an outdated article set and leave the
  -- new snapshot unconsumed. unmerge_story/merge_stories callers serialize on these story-row
  -- locks, so this second read is authoritative.
  v_locked_survivor := v_survivor_id;
  SELECT id, survivor_id, loser_article_ids
    INTO v_audit_id, v_survivor_id, v_article_ids
    FROM story_merge_audit
    WHERE loser_id = p_loser_id AND unmerged_at IS NULL
    ORDER BY merged_at DESC, id DESC
    LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_merge_snapshot');
  END IF;
  IF v_survivor_id <> v_locked_survivor THEN
    -- The pair changed while we waited for the locks — we hold locks on the wrong survivor row.
    -- Refuse rather than proceed; the caller just retries against the current state.
    RETURN jsonb_build_object('ok', false, 'reason', 'snapshot_changed');
  END IF;

  SELECT status, merged_into_story_id
    INTO v_loser_status, v_loser_merged
    FROM stories WHERE id = p_loser_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'loser_not_found');
  END IF;

  -- Only reverse a merge that is actually in effect and matches the snapshot.
  IF v_loser_status <> 'merged_into' OR v_loser_merged IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_merged');
  END IF;
  IF v_loser_merged <> v_survivor_id THEN
    -- Tombstone points somewhere the snapshot doesn't know about (shouldn't happen; refuse).
    RETURN jsonb_build_object('ok', false, 'reason', 'snapshot_mismatch',
                              'tombstone_points_to', v_loser_merged,
                              'snapshot_survivor', v_survivor_id);
  END IF;

  -- The survivor must still be a live story. If it was itself merged away after the original merge
  -- (live Judge keeps running), the snapshot articles have moved on to a NEWER survivor — restoring
  -- here would resurrect an empty shell and report success. Refuse with the forwarding pointer so
  -- the operator can unmerge at the current survivor level instead.
  SELECT status, merged_into_story_id
    INTO v_surv_status, v_surv_merged
    FROM stories WHERE id = v_survivor_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'survivor_not_found');
  END IF;
  IF v_surv_status = 'merged_into' OR v_surv_merged IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'survivor_moved',
                              'survivor_points_to', v_surv_merged);
  END IF;

  -- Move the snapshot articles back. Only rows still sitting on the survivor move; articles
  -- deleted or re-clustered elsewhere since the merge are skipped (article_story is UNIQUE(article_id)).
  UPDATE article_story
  SET story_id = p_loser_id
  WHERE story_id = v_survivor_id
    AND article_id = ANY(COALESCE(v_article_ids, ARRAY[]::text[]));
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  -- Restore the loser as a live story.
  UPDATE stories
  SET status = 'active',
      merged_into_story_id = NULL
  WHERE id = p_loser_id;

  -- Recompute both sides from their current members.
  PERFORM recompute_story_from_members(p_loser_id);
  PERFORM recompute_story_from_members(v_survivor_id);

  -- Give the loser its front back (ADO-636).
  PERFORM unmerge_story_front(v_audit_id);

  -- Consume the snapshot.
  UPDATE story_merge_audit SET unmerged_at = NOW() WHERE id = v_audit_id;

  -- ADO-539 (Codex PR #113 P1): this row IS the Judge's memory that the pair must stay
  -- separate (migration 106 suppresses on it, and 'unmerge' is the one verdict whose loss
  -- lets the Judge override a human). Written here, in the unmerge's own transaction, so the
  -- memory cannot be lost to a failed post-commit insert. Human unmerges are the only callers
  -- of this function, hence source='manual'.
  INSERT INTO clustering_judge_log
    (source, story_id_a, story_id_b, headline_a, headline_b,
     verdict, rationale, merged, dry_run, run_id)
  SELECT 'manual', v_survivor_id, p_loser_id, ss.primary_headline, ls.primary_headline,
         'unmerge',
         format('Manual unmerge via admin Judge tab: #%s restored from #%s', p_loser_id, v_survivor_id),
         false, false, p_run_id
  FROM stories ss
  JOIN stories ls ON ls.id = p_loser_id
  WHERE ss.id = v_survivor_id;

  RETURN jsonb_build_object(
    'ok', true,
    'loser_id', p_loser_id,
    'survivor_id', v_survivor_id,
    'articles_restored', v_moved,
    'audit_id', v_audit_id
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- PART E: one-time clean-up, one story at a time, oldest merge first. A front that lands on a story that was itself
-- merged away is picked up again, so a chain (A into B, B into C) ends at C.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_merge RECORD;
BEGIN
  LOCK TABLE story_event IN EXCLUSIVE MODE;
  FOR v_step IN 1..10000 LOOP  -- far more than there are; ends a merge loop, which the last result would then show
    SELECT l.id AS loser_id, l.merged_into_story_id AS survivor_id, a.id AS audit_id INTO v_merge
    FROM story_event se
    JOIN stories l ON l.id = se.story_id AND l.status = 'merged_into'
    JOIN stories sv ON sv.id = l.merged_into_story_id
    LEFT JOIN LATERAL (
      SELECT id, merged_at FROM story_merge_audit
      WHERE loser_id = l.id AND survivor_id = l.merged_into_story_id AND unmerged_at IS NULL
      ORDER BY merged_at DESC, id DESC LIMIT 1
    ) a ON TRUE
    ORDER BY a.merged_at NULLS FIRST, a.id, l.id
    LIMIT 1;
    EXIT WHEN NOT FOUND;
    PERFORM merge_story_front(v_merge.loser_id, v_merge.survivor_id, v_merge.audit_id);
  END LOOP;
END;
$$;

SELECT count(*) AS merged_stories_with_front
FROM story_event se JOIN stories s ON s.id = se.story_id
WHERE s.status = 'merged_into';
