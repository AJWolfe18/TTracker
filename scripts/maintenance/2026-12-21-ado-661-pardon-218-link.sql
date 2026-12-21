-- ADO-661: one-time PROD fix, add the DOJ warrant link to pardon 218 (Power Performance Enterprises).
-- WHY: DOJ renamed the company to "Power Performance Enterprises, Inc", so the daily job no longer matches
--   row 218. It came in again as row 239 (hidden), which has the link. This copies that link to 218.
-- Changes that one field; updated_at moves to today, as for the other 61 rows (Josh, December 21, 2026).
-- EXPECT (last statement): one row, 218, is_public true, link .../media/1476301/dl?inline
-- ROLLBACK: UPDATE public.pardons SET primary_source_url = NULL WHERE id = 218;
BEGIN;
DO $$
DECLARE
  n INTEGER;
BEGIN
  UPDATE public.pardons
     SET primary_source_url = 'https://www.justice.gov/pardon/media/1476301/dl?inline'
   WHERE id = 218
     AND recipient_name = 'Power Performance Enterprises'
     AND pardon_date = DATE '2026-12-02'
     AND primary_source_url IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN
    RAISE EXCEPTION 'expected 1 row, got %: nothing changed', n;
  END IF;
END $$;
COMMIT;
SELECT id, recipient_name, is_public, primary_source_url FROM public.pardons WHERE id = 218;
