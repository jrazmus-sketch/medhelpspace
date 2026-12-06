-- schema-patch-catalogo-rascunho-textos-rollback.sql
-- Undoes schema-patch-catalogo-rascunho-textos.sql. Roll the CODE back first (the admin and the preview
-- read these tables). Published texts are untouched: only the unpublished drafts are lost — export
-- them first if they matter:
--   SELECT * FROM revalida_product_text_drafts;  SELECT * FROM site_content_drafts;

DROP FUNCTION IF EXISTS public.site_content_drafts_publish(uuid, jsonb, text[], text[]);
DROP FUNCTION IF EXISTS public.site_content_drafts_publish(uuid, jsonb, text[]);
DROP FUNCTION IF EXISTS public.site_content_drafts_publish(uuid, jsonb);
DROP FUNCTION IF EXISTS public.site_content_draft_save(text, text, uuid);
DROP FUNCTION IF EXISTS public.revalida_product_text_draft_publish(smallint, uuid, jsonb);
DROP FUNCTION IF EXISTS public.revalida_product_text_draft_save(smallint, jsonb, uuid);
DROP FUNCTION IF EXISTS public.revalida_product_public_texts(smallint);
DROP FUNCTION IF EXISTS public.revalida_product_text_columns();
DROP TABLE IF EXISTS public.site_content_drafts;
DROP TABLE IF EXISTS public.revalida_product_text_drafts;

NOTIFY pgrst, 'reload schema';
