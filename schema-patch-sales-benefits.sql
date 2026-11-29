-- schema-patch-sales-benefits.sql
-- Revalida Plus, etapa 4, part 4 (Karina 2026-11-25 §5 / 2026-11-28): the lists of benefits shown
-- on the sales page and on the store are data she edits — add, delete, hide, reorder, per product —
-- with a DRAFT she can preview before publishing.
--
-- surface:  'sales' = the price card of the sales page (/revalida)
--           'store' = each card of the store (/loja)
--           'store_60d' = the three MedHelp 60D lines of the store's panel
-- scope:    product_id NULL + kind NULL  = every product
--           kind 'revalida' / 'revalida_plus' = only products of that kind
--           product_id                   = only that product
-- stage:    'published' = what the pages show; 'draft' = her working copy (a whole list per surface).
--
-- The pages read this ONLY while site_settings.catalog_source = 'produtos' (and in the preview);
-- until then they keep their present lists, so nothing public changes with this patch. The
-- published rows are seeded with exactly the text each page shows today (an inline edit already
-- made in site_content wins over the original wording). Rollback: -rollback.sql.

CREATE TABLE IF NOT EXISTS public.sales_benefits (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  surface     text NOT NULL CHECK (surface IN ('sales', 'store', 'store_60d')),
  stage       text NOT NULL DEFAULT 'published' CHECK (stage IN ('published', 'draft')),
  product_id  smallint REFERENCES public.revalida_products(id) ON DELETE CASCADE,
  kind        text CHECK (kind IN ('revalida', 'revalida_plus')),
  text        text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 300),
  position    integer NOT NULL DEFAULT 0,
  visible     boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (product_id IS NULL OR kind IS NULL)
);
COMMENT ON TABLE public.sales_benefits IS
  'Benefit lines of the sales page and the store, per surface, with a draft and a published list. Read by the pages only under catalog_source = produtos (and by the preview). Written only through sales_benefits_save_draft / _publish / _discard_draft.';
CREATE INDEX IF NOT EXISTS sales_benefits_surface_stage ON public.sales_benefits (surface, stage, position, id);

ALTER TABLE public.sales_benefits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sales_benefits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sales_benefits TO service_role;

-- Replaces the DRAFT list of one surface with the rows given, in the order given.
-- p_rows: [{ "text": "...", "visible": true, "kind": null | "revalida" | "revalida_plus", "product_id": null | 7 }, ...]
CREATE OR REPLACE FUNCTION public.sales_benefits_save_draft(p_surface text, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_n integer;
BEGIN
  IF p_surface NOT IN ('sales', 'store', 'store_60d') THEN RAISE EXCEPTION 'BENEFITS_BAD_SURFACE'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'BENEFITS_BAD_ROWS'; END IF;
  IF jsonb_array_length(p_rows) > 40 THEN RAISE EXCEPTION 'BENEFITS_TOO_MANY'; END IF;
  DELETE FROM sales_benefits WHERE surface = p_surface AND stage = 'draft';
  INSERT INTO sales_benefits (surface, stage, product_id, kind, text, position, visible)
  SELECT p_surface, 'draft',
         NULLIF(r.item->>'product_id', '')::smallint,
         NULLIF(r.item->>'kind', ''),
         btrim(r.item->>'text'),
         r.ord::int,
         COALESCE((r.item->>'visible')::boolean, true)
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(item, ord);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- The draft becomes the published list (one transaction). Refused when there is no draft.
CREATE OR REPLACE FUNCTION public.sales_benefits_publish(p_surface text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_n integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sales_benefits WHERE surface = p_surface AND stage = 'draft') THEN
    RAISE EXCEPTION 'BENEFITS_NO_DRAFT';
  END IF;
  DELETE FROM sales_benefits WHERE surface = p_surface AND stage = 'published';
  UPDATE sales_benefits SET stage = 'published', updated_at = now() WHERE surface = p_surface AND stage = 'draft';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION public.sales_benefits_discard_draft(p_surface text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_n integer;
BEGIN
  DELETE FROM sales_benefits WHERE surface = p_surface AND stage = 'draft';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

REVOKE ALL ON FUNCTION public.sales_benefits_save_draft(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_benefits_publish(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_benefits_discard_draft(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sales_benefits_save_draft(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.sales_benefits_publish(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.sales_benefits_discard_draft(text) TO service_role;

-- Seed: today's lists, word for word (site_content wins where she already edited a line inline).
INSERT INTO public.sales_benefits (surface, stage, text, position)
SELECT s.surface, 'published', COALESCE(NULLIF(btrim(c.value), ''), s.fallback), s.pos
  FROM (VALUES
    ('sales', 1, 'pricing.included.0',          'Estudo por Questões'),
    ('sales', 2, 'pricing.included.1',          'Resumos Narrativos'),
    ('sales', 3, 'pricing.included.2',          'MedVoice'),
    ('sales', 4, 'pricing.included.3',          'Revalida Up'),
    ('sales', 5, 'pricing.included.flashcards', 'Flashcards'),
    ('sales', 6, 'pricing.included.4',          'Audiocards'),
    ('sales', 7, 'pricing.included.5',          'MedHelp 60D — liberado 60 dias antes'),
    ('sales', 8, 'pricing.included.6',          'Acesso em celular, tablet e computador'),
    ('sales', 9, 'pricing.included.7',          'Atualizações contínuas'),
    ('store', 1, 'loja.included.0',          'Estudo por Questões — questões oficiais + simulados comentados'),
    ('store', 2, 'loja.included.1',          'Resumos Narrativos — casos clínicos com raciocínio e conduta'),
    ('store', 3, 'loja.included.2',          'MedVoice — treinamento de decisão em áudios curtos'),
    ('store', 4, 'loja.included.3',          'Revalida Up — mini-resumos: padrão + decisão treinada'),
    ('store', 5, 'loja.included.flashcards', 'Flashcards — revisão ativa por especialidade com repetição espaçada'),
    ('store', 6, 'loja.included.4',          'Audiocards — flashcards em áudio com o que já caiu'),
    ('store', 7, 'loja.included.5',          'Guia de estudos completo'),
    ('store', 8, 'loja.included.6',          'Acesso em celular, tablet e computador'),
    ('store', 9, 'loja.included.7',          'Tema claro e escuro'),
    ('store', 10, 'loja.included.8',         'Atualizações contínuas'),
    ('store_60d', 1, NULL, 'Fórmula MedHelp — atalhos de prova, macetes e mnemônicos'),
    ('store_60d', 2, NULL, 'MemoreCards — cards visuais de alta fixação por especialidade'),
    ('store_60d', 3, NULL, 'Simulados completos (100 questões) para treinar o dia da prova')
  ) AS s(surface, pos, content_key, fallback)
  LEFT JOIN public.site_content c ON c.key = s.content_key
 WHERE NOT EXISTS (SELECT 1 FROM public.sales_benefits b WHERE b.surface = s.surface);

NOTIFY pgrst, 'reload schema';
