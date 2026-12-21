-- ADO-660 one-off, PROD: pardon 178 (Stephen Michael Ames) shows "---" as his district and sentence.
-- DOJ types "---" to mean "none"; the scraper stores that as empty since PR #214, but only for new rows.
-- Expected result: one row, 178, both columns null. Stops with an error unless exactly 1 row matches.
-- Rollback: UPDATE public.pardons SET conviction_district = '---', original_sentence = '---' WHERE id = 178;
DO $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.pardons
     SET conviction_district = NULL, original_sentence = NULL
   WHERE id = 178
     AND recipient_name = 'Stephen Michael Ames'
     AND conviction_district = '---'
     AND original_sentence = '---';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'expected to clear 1 row, matched %', v_rows;
  END IF;
END $$;

SELECT id, recipient_name, conviction_district, original_sentence FROM public.pardons WHERE id = 178;
