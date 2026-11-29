-- schema-patch-medhelp60-totais-ciclo.sql
-- Karina 2026-11-28 (17h14 BRT): the record of a finished MedHelp 60D cycle must say "X de Y itens" —
-- the items the student ticked AND the total of items that edition had. The total is consolidated at
-- the CLOSE of the cycle and never recalculated when materials are added, removed or replaced later.
--
-- The schedule is rebuilt in the app on every load (nothing but the ticks is stored), so the database
-- cannot count the items by itself. Two pieces:
--   1. medhelp60_edition_items — ONE row: the tickable items the 60D has today (their checklist keys).
--      The app refreshes it whenever a 60D schedule is built and once a day (cron).
--   2. medhelp60_cycle_totals — one row per student per cycle, written by a trigger at the moment of
--      the passage to the next edition: ticked and total per kind, counted against (1) as it was at
--      that moment. Nothing writes to it afterwards.
-- The trigger can never stop a passage (exception handler). Rollback: -rollback.sql.

CREATE TABLE IF NOT EXISTS public.medhelp60_edition_items (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  item_keys   jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.medhelp60_edition_items IS
  'ONE row: the checklist keys of the tickable items of the MedHelp 60D as it is today (formula:<page>, memore:<page>, sim:<n>, sim-correcao:<n>; materials not delivered are not in it). Refreshed by the app; read only by the passage trigger to consolidate medhelp60_cycle_totals.';
INSERT INTO public.medhelp60_edition_items (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.medhelp60_edition_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medhelp60_edition_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.medhelp60_edition_items TO service_role;

CREATE TABLE IF NOT EXISTS public.medhelp60_cycle_totals (
  user_id           uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cycle_cohort_id   smallint NOT NULL,
  formula_ticked    integer NOT NULL, formula_total    integer NOT NULL,
  memore_ticked     integer NOT NULL, memore_total     integer NOT NULL,
  simulados_ticked  integer NOT NULL, simulados_total  integer NOT NULL,
  correcoes_ticked  integer NOT NULL, correcoes_total  integer NOT NULL,
  closed_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, cycle_cohort_id)
);
COMMENT ON TABLE public.medhelp60_cycle_totals IS
  'The checklist of a FINISHED MedHelp 60D cycle of one student: items ticked and items the edition had, per kind, consolidated at the passage to the next edition and never recalculated. cycle_cohort_id is a plain number on purpose (the record outlives the turma).';
ALTER TABLE public.medhelp60_cycle_totals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medhelp60_cycle_totals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.medhelp60_cycle_totals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.medhelp60_cycle_totals TO service_role;
DROP POLICY IF EXISTS medhelp60_cycle_totals_select_own ON public.medhelp60_cycle_totals;
CREATE POLICY medhelp60_cycle_totals_select_own ON public.medhelp60_cycle_totals
  FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.medhelp60_close_cycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  BEGIN
    INSERT INTO medhelp60_cycle_totals (user_id, cycle_cohort_id,
      formula_ticked, formula_total, memore_ticked, memore_total,
      simulados_ticked, simulados_total, correcoes_ticked, correcoes_total)
    SELECT NEW.user_id, NEW.rolled_over_from_cohort_id,
      count(*) FILTER (WHERE x.kind = 'formula' AND x.ticked),      count(*) FILTER (WHERE x.kind = 'formula'),
      count(*) FILTER (WHERE x.kind = 'memore' AND x.ticked),       count(*) FILTER (WHERE x.kind = 'memore'),
      count(*) FILTER (WHERE x.kind = 'sim' AND x.ticked),          count(*) FILTER (WHERE x.kind = 'sim'),
      count(*) FILTER (WHERE x.kind = 'sim-correcao' AND x.ticked), count(*) FILTER (WHERE x.kind = 'sim-correcao')
    FROM (
      SELECT split_part(k.key, ':', 1) AS kind,
             EXISTS (SELECT 1 FROM medhelp60_checks c
                      WHERE c.user_id = NEW.user_id AND c.cycle_cohort_id = NEW.rolled_over_from_cohort_id
                        AND c.item_key = k.key) AS ticked
        FROM (SELECT DISTINCT jsonb_array_elements_text(e.item_keys) AS key FROM medhelp60_edition_items e) k
    ) x
    ON CONFLICT (user_id, cycle_cohort_id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'medhelp60_close_cycle: % (the passage is not affected)', SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.medhelp60_close_cycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS user_cohort_memberships_close_d60_cycle_trg ON public.user_cohort_memberships;
CREATE TRIGGER user_cohort_memberships_close_d60_cycle_trg
  AFTER UPDATE OF rolled_over_at ON public.user_cohort_memberships
  FOR EACH ROW
  WHEN (NEW.rolled_over_at IS DISTINCT FROM OLD.rolled_over_at AND NEW.rolled_over_at IS NOT NULL
        AND NEW.rolled_over_from_cohort_id IS NOT NULL)
  EXECUTE FUNCTION public.medhelp60_close_cycle();

NOTIFY pgrst, 'reload schema';
