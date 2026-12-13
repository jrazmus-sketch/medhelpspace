-- schema-patch-questoes-imagens-rascunho.sql — Importação (I1): armazenamento protegido das IMAGENS de questões
-- oficiais ainda não publicadas (a figura do enunciado e as figuras dentro do comentário).
-- Same model as preview Etapa 4 (audio-rascunho) and Etapa 7 (memorecards-rascunho): a new image waits in a PRIVATE
-- bucket, the draft names it, and only the publication copies it to the CDN under a NEW unguessable name.
--
-- WHAT IT IS (additive: one private storage bucket, one trigger function, one trigger; nothing existing is changed)
--   1. bucket `questoes-rascunho` (private, images only, 10 MB). No storage.objects policy is created: only the
--      service role reaches it, and administrators see an image through a signed address (one hour). Production's
--      storage.buckets is empty until a patch creates its bucket, so this patch creates it on every database.
--   2. quiz_questions_refuse_draft_image_ref — a draft names a protected image as `rascunho-imagem:<bucket>/<path>`
--      (in quiz_questions.media_url, or as the src of an <img> inside the question / answers / explanation_html of
--      the draft). That value never becomes a published address: the publication copies the file to the CDN first
--      and rewrites the draft to the public address; this guard refuses the reference in quiz_questions whatever the
--      path that writes it (the publication, an import, a script, the admin panel). A student page can never be handed
--      a draft reference.
--
-- Apply to the test environment only until the importer is approved: local (55322) and the copy (56322).
-- Rollback: schema-patch-questoes-imagens-rascunho-rollback.sql. Apply with LF line endings.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. protected storage ─────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('questoes-rascunho', 'questoes-rascunho', false, 10485760, ARRAY['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 10485760, allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

-- ── 2. guard: a draft image reference is never a published value ─────────────
CREATE OR REPLACE FUNCTION public.quiz_questions_refuse_draft_image_ref()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.media_url ILIKE 'rascunho-imagem:%'
     OR NEW.question ILIKE '%rascunho-imagem:%'
     OR NEW.explanation_html ILIKE '%rascunho-imagem:%'
     OR NEW.answers::text ILIKE '%rascunho-imagem:%' THEN
    RAISE EXCEPTION 'DRAFT_IMAGE_NOT_PUBLISHED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS quiz_questions_refuse_draft_image_ref ON public.quiz_questions;
CREATE TRIGGER quiz_questions_refuse_draft_image_ref
  BEFORE INSERT OR UPDATE OF question, answers, media_url, explanation_html ON public.quiz_questions
  FOR EACH ROW
  WHEN (
    NEW.media_url ILIKE 'rascunho-imagem:%'
    OR NEW.question ILIKE '%rascunho-imagem:%'
    OR NEW.explanation_html ILIKE '%rascunho-imagem:%'
    OR NEW.answers::text ILIKE '%rascunho-imagem:%'
  )
  EXECUTE FUNCTION public.quiz_questions_refuse_draft_image_ref();

COMMENT ON FUNCTION public.quiz_questions_refuse_draft_image_ref() IS
  'Refuses a protected draft image reference (rascunho-imagem:…) in a published question: the publication copies the '
  'image to the CDN and rewrites the address first (importação I1, images of official questions).';

COMMIT;
