-- schema-patch-medhelp60-ciclos.sql
-- Revalida Plus, etapa 3 (Karina 2026-11-25 §7): the MedHelp 60D happens once per EDITION. A Plus
-- student goes through it twice; the second cycle starts blank and the first stays on record.
--
-- A cycle is the turma the membership is on. The only 60D state stored per student is the
-- checklist (medhelp60_checks); it now says which cycle each tick belongs to:
--   cycle_cohort_id = the turma the student was on when the item was ticked (0 = no turma: staff).
-- After the passage the student is on another turma, so the page reads an empty checklist; the
-- first cycle's ticks stay exactly as they were, under the first turma. Nothing is deleted.
--
-- (The Simulado 100Q answers need no column: every answer already has its date, and the cycle
-- begins at user_cohort_memberships.rolled_over_at.)
--
-- Existing ticks are filed under the turma the student was on when each was made. Rollback:
-- schema-patch-medhelp60-ciclos-rollback.sql.

ALTER TABLE public.medhelp60_checks
  ADD COLUMN IF NOT EXISTS cycle_cohort_id smallint NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.medhelp60_checks.cycle_cohort_id IS
  'The MedHelp 60D cycle = the turma the student was on when this item was ticked (0 = none, staff). Plain smallint on purpose, like the passage columns of user_cohort_memberships.';

-- One membership per student is the rule; if there are two, the one whose access is open wins.
UPDATE public.medhelp60_checks k
   SET cycle_cohort_id = CASE
         WHEN m.rolled_over_at IS NOT NULL AND m.rolled_over_from_cohort_id IS NOT NULL
              AND k.checked_at < m.rolled_over_at THEN m.rolled_over_from_cohort_id
         ELSE m.cohort_id END
  FROM (
    SELECT DISTINCT ON (u.user_id) u.user_id, u.cohort_id, u.rolled_over_at, u.rolled_over_from_cohort_id
      FROM public.user_cohort_memberships u
      JOIN public.cohorts c ON c.id = u.cohort_id
     ORDER BY u.user_id, (now() BETWEEN c.membership_starts_at AND c.membership_ends_at) DESC, u.joined_at DESC
  ) m
 WHERE m.user_id = k.user_id AND k.cycle_cohort_id = 0;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     WHERE i.indrelid = 'public.medhelp60_checks'::regclass AND i.indisprimary AND a.attname = 'cycle_cohort_id'
  ) THEN
    ALTER TABLE public.medhelp60_checks DROP CONSTRAINT IF EXISTS medhelp60_checks_pkey;
    ALTER TABLE public.medhelp60_checks ADD PRIMARY KEY (user_id, cycle_cohort_id, item_key);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
