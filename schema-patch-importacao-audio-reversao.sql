-- schema-patch-importacao-audio-reversao.sql — Importação de AudioCards: a reversão deixa de ter efeito imediato.
-- Karina 2026-12-14 (binding): "a reversão de uma importação de áudio tem efeito imediato e, quando um AudioCard não
-- possuía áudio anteriormente, a reversão mantém o áudio importado. [...] quero poder conferir e confirmar
-- explicitamente a restauração antes que ela produza efeitos na área do aluno. Quando houver um áudio anterior, devo
-- conseguir ouvi-lo antes de confirmar sua restauração. Quando o AudioCard não possuía áudio antes da importação, a
-- reversão deverá permitir retornar à condição anterior, sem áudio publicado. O arquivo importado deverá permanecer
-- preservado no histórico, possibilitando sua recuperação posterior, sem exclusão definitiva. Mantenha as proteções
-- contra a reversão de conteúdos que receberam alterações posteriores à importação."
-- TEST ENVIRONMENT ONLY until she authorizes the I2–I7 publication.
--
-- Requires schema-patch-previa-conteudo-etapa4.sql (lesson_audio_history, lesson_audio_restore) and
-- schema-patch-importacao-recursos.sql (resource 'audiocards'). Additive: the three live functions
-- (lesson_audio_pending_publish, lesson_audio_restore, content_import_*) are NOT changed.
--
-- WHAT IT IS
--   1. lesson_audio_history may now record "the audio was taken away": new_url becomes nullable and `source` accepts
--      'reversao_sem_audio'. A row without new_url is exactly that kind (a CHECK keeps the two in step). The imported
--      address stays in the history as the row's previous_url (and as the new_url of the publication row), so the
--      editor's audio history can restore it later with lesson_audio_restore, unchanged. Nothing is ever deleted.
--   2. Three functions, executable by service_role only, each ONE transaction, each reading the import's item itself
--      (the browser never supplies an address):
--        content_import_audio_revert_prepare(import, lesson, user)  item 'publicado' -> 'reversao_pendente'.
--            lessons is NOT written. Refused (CHANGED_AFTER) when the lesson's audio is no longer the imported one.
--        content_import_audio_revert_cancel(import, lesson, user)   'reversao_pendente' -> 'publicado'. No change to lessons.
--        content_import_audio_revert_confirm(import, lesson, user)  locks the page's log row and the lesson row, compares
--            lessons.audio_url with the imported address INSIDE the transaction (CHANGED_AFTER drops the preparation
--            and leaves the lesson alone), then writes lessons.audio_url + the history row + the item ('revertido')
--            + the audit log together:
--              · the item had a previous audio  -> audio_url = previous address (history source 'restauracao')
--              · the item had NO previous audio -> audio_url = NULL, no audio published (history source
--                'reversao_sem_audio'; the imported file stays on the CDN and in the history).
--      content_import_audio_item_index(items, lesson) is the small helper they share (position of a lesson's item).
--
-- Server only: nothing granted to anon/authenticated. Rollback: schema-patch-importacao-audio-reversao-rollback.sql
-- (refuses while a 'reversao_sem_audio' history row exists: history is never deleted). Apply with LF line endings.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. history: "the AudioCard went back to no audio" is a row too ──────────────────────────────────────────────
ALTER TABLE public.lesson_audio_history ALTER COLUMN new_url DROP NOT NULL;
ALTER TABLE public.lesson_audio_history DROP CONSTRAINT IF EXISTS lesson_audio_history_source_check;
ALTER TABLE public.lesson_audio_history ADD CONSTRAINT lesson_audio_history_source_check
  CHECK (source IN ('audio_pendente', 'restauracao', 'reversao_sem_audio'));
ALTER TABLE public.lesson_audio_history DROP CONSTRAINT IF EXISTS lesson_audio_history_no_audio_check;
ALTER TABLE public.lesson_audio_history ADD CONSTRAINT lesson_audio_history_no_audio_check
  CHECK ((new_url IS NULL) = (source = 'reversao_sem_audio'));
COMMENT ON COLUMN public.lesson_audio_history.new_url IS
  'The address the lesson pointed at after the change; NULL only for source reversao_sem_audio (the lesson went back to '
  'no published audio; previous_url is then the address that was taken away, still on the CDN).';

-- ── 2. the item of a lesson inside a page's import log ──────────────────────────────────────────────────────────
-- content_import_pages.items is a JSON array with one object per lesson of the page; this is its 0-based position.
CREATE OR REPLACE FUNCTION public.content_import_audio_item_index(p_items jsonb, p_lesson_id bigint)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT (t.ord - 1)::int
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) WITH ORDINALITY AS t(e, ord)
   WHERE (t.e ->> 'lesson_id') = p_lesson_id::text
   ORDER BY t.ord
   LIMIT 1
$$;

-- ── 3. prepare: nothing changes for the students ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.content_import_audio_revert_prepare(p_import_id bigint, p_lesson_id bigint, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pg     public.content_import_pages%ROWTYPE;
  idx    integer;
  it     jsonb;
  cur    text;
  newu   text;
  prev   text;
BEGIN
  SELECT cip.* INTO pg
    FROM public.content_import_pages cip
    JOIN public.content_imports ci ON ci.id = cip.import_id
   WHERE cip.import_id = p_import_id AND ci.resource = 'audiocards'
     AND public.content_import_audio_item_index(cip.items, p_lesson_id) IS NOT NULL
   ORDER BY cip.page_id
   LIMIT 1
   FOR UPDATE OF cip;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;

  idx := public.content_import_audio_item_index(pg.items, p_lesson_id);
  it := pg.items -> idx;
  newu := nullif(btrim(it ->> 'new_url'), '');
  prev := nullif(btrim(it ->> 'previous_url'), '');
  IF it ->> 'state' = 'reversao_pendente' THEN RETURN jsonb_build_object('ok', false, 'error', 'ALREADY_PREPARED'); END IF;
  IF it ->> 'state' IS DISTINCT FROM 'publicado' OR newu IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_PUBLISHED'); END IF;

  -- the protection against undoing later work: the lesson must still play the imported audio
  SELECT audio_url INTO cur FROM public.lessons WHERE id = p_lesson_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;
  IF cur IS DISTINCT FROM newu THEN RETURN jsonb_build_object('ok', false, 'error', 'CHANGED_AFTER'); END IF;
  IF prev IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.lesson_audio_history h
                                       WHERE h.lesson_id = p_lesson_id AND (h.previous_url = prev OR h.new_url = prev)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_IN_HISTORY');
  END IF;

  UPDATE public.content_import_pages
     SET items = jsonb_set(items, ARRAY[idx::text],
                           it || jsonb_build_object('state', 'reversao_pendente',
                                                    'revert_prepared_at', to_jsonb(now()),
                                                    'revert_prepared_by', to_jsonb(p_user))),
         updated_at = now()
   WHERE import_id = pg.import_id AND page_id = pg.page_id;
  INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_user, 'content_import_audio_revert_prepared', NULL,
          jsonb_build_object('import_id', p_import_id, 'lesson_id', p_lesson_id, 'to', CASE WHEN prev IS NULL THEN 'no_audio' ELSE 'previous' END));
  RETURN jsonb_build_object('ok', true, 'kind', CASE WHEN prev IS NULL THEN 'no_audio' ELSE 'previous' END,
                            'previous_url', prev, 'new_url', newu);
END;
$$;

-- ── 4. cancel the preparation: back to 'publicado', lessons untouched ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.content_import_audio_revert_cancel(p_import_id bigint, p_lesson_id bigint, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pg   public.content_import_pages%ROWTYPE;
  idx  integer;
  it   jsonb;
BEGIN
  SELECT cip.* INTO pg
    FROM public.content_import_pages cip
    JOIN public.content_imports ci ON ci.id = cip.import_id
   WHERE cip.import_id = p_import_id AND ci.resource = 'audiocards'
     AND public.content_import_audio_item_index(cip.items, p_lesson_id) IS NOT NULL
   ORDER BY cip.page_id
   LIMIT 1
   FOR UPDATE OF cip;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;

  idx := public.content_import_audio_item_index(pg.items, p_lesson_id);
  it := pg.items -> idx;
  IF it ->> 'state' IS DISTINCT FROM 'reversao_pendente' THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_PREPARED'); END IF;

  UPDATE public.content_import_pages
     SET items = jsonb_set(items, ARRAY[idx::text], (it - 'revert_prepared_at' - 'revert_prepared_by') || jsonb_build_object('state', 'publicado')),
         updated_at = now()
   WHERE import_id = pg.import_id AND page_id = pg.page_id;
  INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_user, 'content_import_audio_revert_cancelled', NULL, jsonb_build_object('import_id', p_import_id, 'lesson_id', p_lesson_id));
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ── 5. confirm: the only step that changes what students hear ───────────────────────────────────────────────────
-- Lock order: the page's log row, then the lesson row (no other path locks them the other way round).
CREATE OR REPLACE FUNCTION public.content_import_audio_revert_confirm(p_import_id bigint, p_lesson_id bigint, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pg     public.content_import_pages%ROWTYPE;
  idx    integer;
  it     jsonb;
  cur    text;
  newu   text;
  prev   text;
  kind   text;
BEGIN
  SELECT cip.* INTO pg
    FROM public.content_import_pages cip
    JOIN public.content_imports ci ON ci.id = cip.import_id
   WHERE cip.import_id = p_import_id AND ci.resource = 'audiocards'
     AND public.content_import_audio_item_index(cip.items, p_lesson_id) IS NOT NULL
   ORDER BY cip.page_id
   LIMIT 1
   FOR UPDATE OF cip;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;

  idx := public.content_import_audio_item_index(pg.items, p_lesson_id);
  it := pg.items -> idx;
  IF it ->> 'state' IS DISTINCT FROM 'reversao_pendente' THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_PREPARED'); END IF;
  newu := nullif(btrim(it ->> 'new_url'), '');
  prev := nullif(btrim(it ->> 'previous_url'), '');

  -- compare-and-set: the lesson row is locked until the end of this transaction
  SELECT audio_url INTO cur FROM public.lessons WHERE id = p_lesson_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;
  IF newu IS NULL OR cur IS DISTINCT FROM newu THEN
    -- someone changed the audio after the import: the preparation is dropped and the lesson is left exactly as it is
    UPDATE public.content_import_pages
       SET items = jsonb_set(items, ARRAY[idx::text], (it - 'revert_prepared_at' - 'revert_prepared_by') || jsonb_build_object('state', 'publicado')),
           updated_at = now()
     WHERE import_id = pg.import_id AND page_id = pg.page_id;
    RETURN jsonb_build_object('ok', false, 'error', 'CHANGED_AFTER');
  END IF;

  IF prev IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.lesson_audio_history h
                    WHERE h.lesson_id = p_lesson_id AND (h.previous_url = prev OR h.new_url = prev)) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'NOT_IN_HISTORY');
    END IF;
    IF prev = cur THEN RETURN jsonb_build_object('ok', false, 'error', 'ALREADY_CURRENT'); END IF;
    UPDATE public.lessons SET audio_url = prev WHERE id = p_lesson_id;
    INSERT INTO public.lesson_audio_history (lesson_id, previous_url, new_url, source, changed_by)
    VALUES (p_lesson_id, cur, prev, 'restauracao', p_user);
    kind := 'previous';
  ELSE
    -- the AudioCard had no audio before the import: it goes back to no published audio. The imported file is NOT
    -- deleted: its address is the history row's previous_url, so "Restaurar esta gravação" can bring it back.
    UPDATE public.lessons SET audio_url = NULL WHERE id = p_lesson_id;
    INSERT INTO public.lesson_audio_history (lesson_id, previous_url, new_url, source, changed_by)
    VALUES (p_lesson_id, cur, NULL, 'reversao_sem_audio', p_user);
    kind := 'no_audio';
  END IF;

  UPDATE public.content_import_pages
     SET items = jsonb_set(items, ARRAY[idx::text],
                           it || jsonb_build_object('state', 'revertido', 'reverted_at', to_jsonb(now()),
                                                    'reverted_by', to_jsonb(p_user), 'revert_kind', kind)),
         updated_at = now()
   WHERE import_id = pg.import_id AND page_id = pg.page_id;
  INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_user, CASE WHEN kind = 'previous' THEN 'lesson_audio_restored' ELSE 'lesson_audio_cleared' END, NULL,
          jsonb_build_object('lesson_id', p_lesson_id, 'url', prev, 'previous_url', cur, 'import_id', p_import_id, 'import_revert', true));
  RETURN jsonb_build_object('ok', true, 'kind', kind, 'url', prev, 'previous_url', cur);
END;
$$;

REVOKE ALL ON FUNCTION public.content_import_audio_item_index(jsonb, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_import_audio_revert_prepare(bigint, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_import_audio_revert_cancel(bigint, bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_import_audio_revert_confirm(bigint, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_import_audio_item_index(jsonb, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_import_audio_revert_prepare(bigint, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_import_audio_revert_cancel(bigint, bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_import_audio_revert_confirm(bigint, bigint, uuid) TO service_role;

COMMIT;
