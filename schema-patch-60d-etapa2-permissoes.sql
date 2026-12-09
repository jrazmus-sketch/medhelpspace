-- schema-patch-60d-etapa2-permissoes.sql
-- MedHelp 60D independente — ETAPA 2: permissões e segurança (Karina 2026-12-08; started in the TEST ENVIRONMENT
-- only). Builds on schema-patch-60d-etapa1-acesso.sql (access_level per enrollment). Nothing here is public: the
-- general switch (site_settings.medhelp60_independente_ativo) is a COMMERCIAL switch and is NOT read by any of
-- these functions — the rights come only from the enrollment rows, so switching it off never grants or removes one.
--
-- WHAT A 60D-ONLY STUDENT MAY OPEN (Karina's scope, decided on the server):
--   · every published page of the MedHelp 60D module (Fórmula MedHelp, MemoreCards, Simulados 100Q, the 60D pages);
--   · every published AudioCards page (track slug 'audiocards') — complementary, free use, NOT in the schedule and NOT
--     in the spaced review. They open together with the module: nothing contracted only by the intensive is released
--     before the opening, AudioCards included.
--   Everything else (Questões, Resumos, Revalida Up pages, Flashcards, MedVoice, ClinAct…) stays closed — by
--   omission: a page the functions below do not name is refused.
--
-- 1. medhelp60_page_in_scope(page)            — the scope above (no viewer involved)
-- 2. viewer_medhelp60_can_open_page(page)     — scope AND the signed-in viewer holds an OPEN 'medhelp_60d' enrollment
--                                                 whose MedHelp 60D is open (unlock date reached or release recorded)
-- 3. medhelp60_review_item_allowed(type, id)  — the Revisão allow-list BY ORIGIN of the material:
--                                                 formula       a Fórmula MedHelp page of module 1
--                                                 memorecard    a MemoreCards deck: a Revalida Up theme that has cards
--                                                               (v2, keyed by the theme page) or a legacy module-1 deck
--                                                 quiz_question a question of a Simulado 100Q (view 'simulados', module 1)
--                                                 anything else (flashcards, ordinary questions, unknown) → false
-- 4. medhelp60_review_schedule_rows(user)     — the student's review_schedule rows that pass the allow-list
--
-- ADDITIVE: new functions only. No table is touched, no existing function is changed, so every 'completo' student
-- (regular / Revalida Plus) sees exactly what they saw before. Rollback: schema-patch-60d-etapa2-permissoes-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. the scope ─────────────────────────────────────────────────────────────
-- The AudioCards track is resolved by its slug, never by its id. No track with that slug → no AudioCards page is in
-- scope (the comparison with NULL is never true).
CREATE OR REPLACE FUNCTION public.medhelp60_page_in_scope(p_page_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.pages p
     WHERE p.id = p_page_id
       AND p.status = 'publish'
       AND (
            p.content_module_id = public.medhelp60_module_id()
         OR p.track_id = (SELECT t.id FROM public.tracks t WHERE t.slug = 'audiocards')
       )
  );
$$;
REVOKE ALL ON FUNCTION public.medhelp60_page_in_scope(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_page_in_scope(bigint) TO service_role;

-- ── 2. the viewer's right to open a page of the scope ────────────────────────
-- Strictly the 'medhelp_60d' branch of user_has_module_access(): the enrollment itself is open (through the exam day
-- or the administrative extension) AND its MedHelp 60D is open (unlock date reached, or a release recorded before a
-- postponement). A 'completo' enrollment is deliberately NOT considered here: the full preparation opens through its
-- own rule and the app never asks this question of a full viewer.
CREATE OR REPLACE FUNCTION public.viewer_medhelp60_can_open_page(p_page_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.medhelp60_page_in_scope(p_page_id)
     AND EXISTS (
       SELECT 1
         FROM public.user_cohort_memberships ucm
         JOIN public.cohort_module_access a
           ON a.cohort_id = ucm.cohort_id AND a.content_module_id = public.medhelp60_module_id()
        WHERE ucm.user_id = auth.uid()
          AND ucm.access_level = 'medhelp_60d'
          AND public.medhelp60_membership_is_open(ucm.cohort_id, ucm.access_extended_until)
          AND (
                a.unlock_date <= public.br_today()
             OR EXISTS (SELECT 1 FROM public.module_access_releases r
                         WHERE r.user_id = ucm.user_id AND r.cohort_id = ucm.cohort_id
                           AND r.content_module_id = a.content_module_id)
          )
     );
$$;
REVOKE ALL ON FUNCTION public.viewer_medhelp60_can_open_page(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.viewer_medhelp60_can_open_page(bigint) TO authenticated, service_role;

-- ── 3. the Revisão allow-list (by origin) ────────────────────────────────────
-- item_id: formula → the page id; memorecard → the page id (the theme's Revalida Up page, MemoreCards v2, or a legacy
-- module-1 deck); quiz_question → the question id. Anything not named is NOT allowed.
CREATE OR REPLACE FUNCTION public.medhelp60_review_item_allowed(p_item_type text, p_item_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(CASE p_item_type
    WHEN 'formula' THEN EXISTS (
      SELECT 1 FROM public.pages p
       WHERE p.id = p_item_id AND p.status = 'publish'
         AND p.view = 'formula' AND p.content_module_id = public.medhelp60_module_id())
    WHEN 'memorecard' THEN EXISTS (
      SELECT 1 FROM public.pages p
       WHERE p.id = p_item_id AND p.status = 'publish'
         AND (
              (p.view = 'revalida-up'
                AND EXISTS (SELECT 1 FROM public.memorecard_items mi WHERE mi.topic_page_id = p.id))
           OR (p.content_module_id = public.medhelp60_module_id() AND p.slug ~ '(^|-)memorecards$')
         ))
    WHEN 'quiz_question' THEN EXISTS (
      SELECT 1 FROM public.quiz_questions q
        JOIN public.pages p ON p.id = q.page_id
       WHERE q.id = p_item_id AND p.status = 'publish'
         AND p.view = 'simulados' AND p.content_module_id = public.medhelp60_module_id())
    ELSE false
  END, false);
$$;
REVOKE ALL ON FUNCTION public.medhelp60_review_item_allowed(text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_review_item_allowed(text, bigint) TO service_role;

-- ── 4. the student's allowed review rows ─────────────────────────────────────
-- Every counter and list of the Revisão of a 60D-only student starts from these rows (lib/access/review-scope.ts),
-- so a row left over from an earlier life as a 'completo' student (flashcards, ordinary questions) never shows up.
CREATE OR REPLACE FUNCTION public.medhelp60_review_schedule_rows(p_user_id uuid)
RETURNS SETOF public.review_schedule LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.*
    FROM public.review_schedule r
   WHERE r.user_id = p_user_id
     AND r.item_type IN ('formula', 'memorecard', 'quiz_question')
     AND public.medhelp60_review_item_allowed(r.item_type, r.item_id)
   ORDER BY r.id;
$$;
REVOKE ALL ON FUNCTION public.medhelp60_review_schedule_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_review_schedule_rows(uuid) TO service_role;

-- ── 5. checks ────────────────────────────────────────────────────────────────
DO $$
DECLARE n int;
BEGIN
  IF public.medhelp60_module_id() IS NULL THEN RAISE EXCEPTION 'CHECK 1: module medhelp-60d not found (Etapa 1 patch missing?)'; END IF;
  -- Nothing outside the module and the AudioCards track is in scope.
  SELECT count(*) INTO n FROM public.pages p
   WHERE public.medhelp60_page_in_scope(p.id)
     AND p.content_module_id IS DISTINCT FROM public.medhelp60_module_id()
     AND p.track_id IS DISTINCT FROM (SELECT t.id FROM public.tracks t WHERE t.slug = 'audiocards');
  IF n > 0 THEN RAISE EXCEPTION 'CHECK 2: % page(s) in scope outside module 1 / AudioCards', n; END IF;
  -- The full preparation's own pages are never in scope.
  SELECT count(*) INTO n FROM public.pages p
   WHERE p.content_module_id IS NULL
     AND p.track_id IS DISTINCT FROM (SELECT t.id FROM public.tracks t WHERE t.slug = 'audiocards')
     AND public.medhelp60_page_in_scope(p.id);
  IF n > 0 THEN RAISE EXCEPTION 'CHECK 3: % ordinary page(s) in scope', n; END IF;
  -- The allow-list names nothing but its three types.
  IF public.medhelp60_review_item_allowed('flashcard', 1) OR public.medhelp60_review_item_allowed('clinact_case', 1)
     OR public.medhelp60_review_item_allowed('', 1) OR public.medhelp60_review_item_allowed(NULL, 1) THEN
    RAISE EXCEPTION 'CHECK 4: the allow-list admits a type it must refuse';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
