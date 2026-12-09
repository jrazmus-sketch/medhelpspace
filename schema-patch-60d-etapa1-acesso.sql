-- schema-patch-60d-etapa1-acesso.sql
-- MedHelp 60D independente — ETAPA 1: fundação de acesso (Karina 2026-12-08; Etapa 1 started in the TEST
-- ENVIRONMENT only on 2026-12-08). Nothing here is public: no product of the new kind exists, no page,
-- checkout or menu reads it yet, and the general switch (site_settings.medhelp60_independente_ativo) is off.
--
-- 1. EXPLICIT ACCESS LEVEL on every enrollment: user_cohort_memberships.access_level
--      'completo'     preparação completa (turmas regulares e Revalida Plus) — exactly today's access
--      'medhelp_60d'  MedHelp 60D independente — only the MedHelp 60D module of the edition's turma
--      NULL           NO ACCESS (fail-safe). An enrollment whose level cannot be established never falls
--                     back to the full preparation (Karina §10: "matrícula sem produto = completa" is unsafe).
--    The level follows the PRODUCT when there is one (trigger below); an enrollment without a product
--    (admin assignment, legacy turma order) must state its level explicitly — every write path in the app
--    does. The existing rows are all marked 'completo' here, explicitly.
--
-- 2. ONE ACCESS RULE, by level, used by the RLS helpers and by the app (viewer_access()):
--      user_has_active_membership()  counts ONLY open 'completo' enrollments → a 60D-only student never
--                                    opens the rest of the platform through it (closed by default).
--      user_has_module_access(mod)   'completo' as before; 'medhelp_60d' only for the MedHelp 60D module.
--
-- 3. NEVER RE-LOCKED — MedHelp 60D independente ONLY (Karina 2026-12-08 18:25Z, decision 4). A later exam
--    date moves the unlock date into the future. When an unlock date that had already arrived is moved into
--    the future, every 'medhelp_60d' enrollment of that turma is recorded in module_access_releases, and a
--    recorded release keeps its MedHelp 60D open. 'completo' enrollments are NOT covered: Karina did not
--    authorize changing the regular / Revalida Plus behaviour in this demand (registered as a separate issue).
--    A release never outlives its enrollment: deleting the enrollment (refund, chargeback, cancellation,
--    admin removal) or moving it to another turma deletes the release (trigger ucm_drop_module_releases_trg),
--    so a release never overrides a legitimate revocation.
--
-- 4. END OF ACCESS for 'medhelp_60d': through the exam day inclusive (Brasília day, br_today()), following
--    the OFFICIAL date in force (cohorts.test_date), or an administrative extension
--    (user_cohort_memberships.access_extended_until). 'completo' keeps the turma's access period unchanged.
--
-- ADDITIVE: two nullable columns, one table, one site setting, new functions and triggers; the two RLS
-- helpers are replaced with a result identical for every existing enrollment (all 'completo').
-- Rollback: schema-patch-60d-etapa1-acesso-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. columns ──────────────────────────────────────────────────────────────
ALTER TABLE public.user_cohort_memberships
  ADD COLUMN IF NOT EXISTS access_level text,
  ADD COLUMN IF NOT EXISTS access_extended_until date;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ucm_access_level_valid') THEN
    ALTER TABLE public.user_cohort_memberships
      ADD CONSTRAINT ucm_access_level_valid CHECK (access_level IS NULL OR access_level IN ('completo', 'medhelp_60d'));
  END IF;
END $$;

COMMENT ON COLUMN public.user_cohort_memberships.access_level IS
  'completo = preparação completa; medhelp_60d = MedHelp 60D independente; NULL = sem acesso (fail-safe). Follows the product (trigger ucm_derive_access_level).';
COMMENT ON COLUMN public.user_cohort_memberships.access_extended_until IS
  'MedHelp 60D independente: administrative extension of the access (inclusive, Brasília day). Ignored for completo.';

-- The level of a product kind. Unknown kind → NULL (no access).
CREATE OR REPLACE FUNCTION public.access_level_for_product(p_product_id smallint)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE p.kind
           WHEN 'revalida'      THEN 'completo'
           WHEN 'revalida_plus' THEN 'completo'
           WHEN 'medhelp_60d'   THEN 'medhelp_60d'
         END
    FROM public.revalida_products p WHERE p.id = p_product_id;
$$;
REVOKE ALL ON FUNCTION public.access_level_for_product(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.access_level_for_product(smallint) TO service_role;

-- Existing enrollments: explicit. A row with a product follows it; a row without one is a legacy
-- turma enrollment = preparação completa.
UPDATE public.user_cohort_memberships m
   SET access_level = COALESCE(public.access_level_for_product(m.product_id), 'completo')
 WHERE m.access_level IS NULL;

-- The product decides the level whenever there is one (insert, or a product change: upgrade, a refund
-- that keeps the row under another order). No product → the value the writer gave (or NULL = no access).
CREATE OR REPLACE FUNCTION public.ucm_derive_access_level()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.product_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.access_level IS DISTINCT FROM OLD.access_level) THEN
    NEW.access_level := public.access_level_for_product(NEW.product_id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ucm_derive_access_level() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ucm_derive_access_level_trg ON public.user_cohort_memberships;
CREATE TRIGGER ucm_derive_access_level_trg
  BEFORE INSERT OR UPDATE OF product_id, access_level ON public.user_cohort_memberships
  FOR EACH ROW EXECUTE FUNCTION public.ucm_derive_access_level();

-- ── 2. releases that are never taken back ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.module_access_releases (
  user_id           uuid     NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cohort_id         smallint NOT NULL REFERENCES public.cohorts(id) ON DELETE CASCADE,
  content_module_id smallint NOT NULL REFERENCES public.content_modules(id) ON DELETE CASCADE,
  released_on       date     NOT NULL,
  recorded_at       timestamptz NOT NULL DEFAULT now(),
  reason            text     NOT NULL DEFAULT 'unlock_date_moved_later',
  PRIMARY KEY (user_id, cohort_id, content_module_id)
);
CREATE INDEX IF NOT EXISTS module_access_releases_cohort_idx ON public.module_access_releases (cohort_id);
ALTER TABLE public.module_access_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.module_access_releases FROM anon, authenticated;
DROP POLICY IF EXISTS module_access_releases_admin_read ON public.module_access_releases;
CREATE POLICY module_access_releases_admin_read ON public.module_access_releases FOR SELECT
  USING (current_user_role() = ANY (ARRAY['super_admin', 'content_admin', 'support_admin', 'billing_admin']));
COMMENT ON TABLE public.module_access_releases IS
  'MedHelp 60D independente only: a MedHelp 60D already open for a medhelp_60d enrollment stays open when its unlock date is later moved into the future (Karina 2026-12-08, decision 4). Deleted with the enrollment.';

-- An unlock date that had ALREADY ARRIVED moves into the future → record every enrollment of the turma.
CREATE OR REPLACE FUNCTION public.record_module_releases_on_unlock_move()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.unlock_date <= public.br_today() AND NEW.unlock_date > public.br_today() THEN
    INSERT INTO public.module_access_releases (user_id, cohort_id, content_module_id, released_on)
    SELECT m.user_id, NEW.cohort_id, NEW.content_module_id, OLD.unlock_date
      FROM public.user_cohort_memberships m
     WHERE m.cohort_id = NEW.cohort_id AND m.access_level = 'medhelp_60d'
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.record_module_releases_on_unlock_move() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS cohort_module_access_record_releases_trg ON public.cohort_module_access;
CREATE TRIGGER cohort_module_access_record_releases_trg
  AFTER UPDATE OF unlock_date ON public.cohort_module_access
  FOR EACH ROW EXECUTE FUNCTION public.record_module_releases_on_unlock_move();

-- A release belongs to its enrollment: gone with it (revocation) or when it moves to another turma.
CREATE OR REPLACE FUNCTION public.ucm_drop_module_releases()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.cohort_id IS DISTINCT FROM OLD.cohort_id OR NEW.access_level IS DISTINCT FROM OLD.access_level THEN
    DELETE FROM public.module_access_releases r WHERE r.user_id = OLD.user_id AND r.cohort_id = OLD.cohort_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.ucm_drop_module_releases() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ucm_drop_module_releases_trg ON public.user_cohort_memberships;
CREATE TRIGGER ucm_drop_module_releases_trg
  AFTER DELETE OR UPDATE OF cohort_id, access_level ON public.user_cohort_memberships
  FOR EACH ROW EXECUTE FUNCTION public.ucm_drop_module_releases();

-- ── 3. the access rule ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.medhelp60_module_id()
RETURNS smallint LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT id FROM public.content_modules WHERE slug = 'medhelp-60d';
$$;

-- 'medhelp_60d' enrollment open: from the purchase through the exam day (inclusive) or the extension.
CREATE OR REPLACE FUNCTION public.medhelp60_membership_is_open(p_cohort_id smallint, p_extended_until date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.cohorts c
     WHERE c.id = p_cohort_id
       AND public.br_today() <= GREATEST(c.test_date, p_extended_until)
  );
$$;
REVOKE ALL ON FUNCTION public.medhelp60_membership_is_open(smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_membership_is_open(smallint, date) TO service_role;

-- Is this enrollment open, by its level? NULL level → never.
CREATE OR REPLACE FUNCTION public.membership_level_is_open(
  p_access_level text, p_cohort_id smallint, p_rollover_to_cohort_id smallint, p_product_id smallint, p_extended_until date
)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE p_access_level
           WHEN 'completo'    THEN public.membership_is_open(p_cohort_id, p_rollover_to_cohort_id, p_product_id)
           WHEN 'medhelp_60d' THEN public.medhelp60_membership_is_open(p_cohort_id, p_extended_until)
           ELSE false
         END;
$$;
REVOKE ALL ON FUNCTION public.membership_level_is_open(text, smallint, smallint, smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.membership_level_is_open(text, smallint, smallint, smallint, date) TO service_role;

-- The full preparation (every non-module page): open 'completo' enrollments ONLY.
CREATE OR REPLACE FUNCTION public.user_has_active_membership()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    WHERE ucm.user_id = auth.uid()
      AND ucm.access_level = 'completo'
      AND membership_is_open(ucm.cohort_id, ucm.rollover_to_cohort_id, ucm.product_id)
  )
$$;

-- A date-gated module. 'completo': EXACTLY as before (open turma + unlock date reached). 'medhelp_60d': only
-- the MedHelp 60D module, from the unlock date, or for good once recorded as released (never re-locked).
CREATE OR REPLACE FUNCTION public.user_has_module_access(mod_id smallint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    JOIN cohort_module_access a ON a.cohort_id = ucm.cohort_id
                               AND a.content_module_id = mod_id
    WHERE ucm.user_id = auth.uid()
      AND (
        (ucm.access_level = 'completo'
          AND membership_is_open(ucm.cohort_id, ucm.rollover_to_cohort_id, ucm.product_id)
          AND a.unlock_date <= br_today())
        OR (ucm.access_level = 'medhelp_60d'
          AND mod_id = medhelp60_module_id()
          AND medhelp60_membership_is_open(ucm.cohort_id, ucm.access_extended_until)
          AND (a.unlock_date <= br_today()
               OR EXISTS (SELECT 1 FROM module_access_releases r
                           WHERE r.user_id = ucm.user_id AND r.cohort_id = ucm.cohort_id AND r.content_module_id = mod_id)))
      )
  )
$$;

-- Any open MedHelp 60D independente enrollment (admits the student to the 60D area in later stages).
CREATE OR REPLACE FUNCTION public.user_has_medhelp60_enrollment()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_cohort_memberships ucm
     WHERE ucm.user_id = auth.uid()
       AND ucm.access_level = 'medhelp_60d'
       AND medhelp60_membership_is_open(ucm.cohort_id, ucm.access_extended_until)
  )
$$;
REVOKE ALL ON FUNCTION public.user_has_medhelp60_enrollment() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_has_medhelp60_enrollment() TO authenticated, service_role;

-- The viewer's enrollments with everything the app needs to decide, in ONE call (lib/access/viewer-access.ts).
-- Own rows only (auth.uid()). Rows without a level are left out: they give no access.
CREATE OR REPLACE FUNCTION public.viewer_access()
RETURNS TABLE (
  cohort_id smallint,
  access_level text,
  is_open boolean,
  access_ends_on date,
  medhelp60_unlock_date date,
  medhelp60_open boolean,
  rolled_over_from_cohort_id smallint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.cohort_id,
         m.access_level,
         membership_level_is_open(m.access_level, m.cohort_id, m.rollover_to_cohort_id, m.product_id, m.access_extended_until),
         CASE m.access_level
           WHEN 'medhelp_60d' THEN GREATEST(c.test_date, m.access_extended_until)
           ELSE (c.membership_ends_at AT TIME ZONE 'America/Sao_Paulo')::date
         END,
         a.unlock_date,
         a.unlock_date IS NOT NULL AND (
           a.unlock_date <= br_today()
           OR (m.access_level = 'medhelp_60d' AND EXISTS (SELECT 1 FROM module_access_releases r
                       WHERE r.user_id = m.user_id AND r.cohort_id = m.cohort_id AND r.content_module_id = a.content_module_id))
         ),
         m.rolled_over_from_cohort_id
    FROM user_cohort_memberships m
    JOIN cohorts c ON c.id = m.cohort_id
    LEFT JOIN cohort_module_access a ON a.cohort_id = m.cohort_id AND a.content_module_id = medhelp60_module_id()
   WHERE m.user_id = auth.uid()
     AND m.access_level IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.viewer_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.viewer_access() TO authenticated, service_role;

-- Enrollments without a level (no access) — for the admin alert.
CREATE OR REPLACE FUNCTION public.memberships_without_access_level()
RETURNS TABLE (user_id uuid, cohort_id smallint, product_id smallint, joined_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.user_id, m.cohort_id, m.product_id, m.joined_at
    FROM public.user_cohort_memberships m
   WHERE m.access_level IS NULL;
$$;
REVOKE ALL ON FUNCTION public.memberships_without_access_level() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.memberships_without_access_level() TO service_role;

-- ── 4. the general switch (off) ─────────────────────────────────────────────
INSERT INTO public.site_settings (key, value) VALUES ('medhelp60_independente_ativo', 'false')
ON CONFLICT (key) DO NOTHING;

-- ── 5. checks ───────────────────────────────────────────────────────────────
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM public.user_cohort_memberships WHERE access_level IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'CHECK 1: % enrollment(s) without a level after the backfill', n; END IF;
  SELECT count(*) INTO n FROM public.user_cohort_memberships WHERE access_level <> 'completo';
  IF n > 0 THEN RAISE EXCEPTION 'CHECK 2: % existing enrollment(s) not completo', n; END IF;
  IF public.medhelp60_module_id() IS NULL THEN RAISE EXCEPTION 'CHECK 3: module medhelp-60d not found'; END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
