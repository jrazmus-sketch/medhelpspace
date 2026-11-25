-- Legacy WordPress page "Termos e Condições" (id 24, slug termos-e-condicoes) → draft (Karina 2026-11-24, 14h16 BRT).
-- Its only content is the placeholder "Your terms and conditions content here." Nothing links to it; it only showed
-- up by TITLE in Buscar (search_content lists status = 'publish' only) and by a hand-typed address (the [slug] route
-- answers notFound for a non-published page unless the viewer is an admin).
-- The page and its lesson are KEPT (archived, never deleted). The official "Termos de Uso" (/termos) is another
-- thing entirely (site_content / app/termos) and is not touched.
-- Idempotent. Rollback: UPDATE public.pages SET status = 'publish', notes = NULL WHERE id = 24 AND slug = 'termos-e-condicoes';

DO $$
DECLARE n int;
BEGIN
  UPDATE public.pages
     SET status = 'draft',
         notes  = 'Arquivada em 2026-11-24 (Karina): página herdada do WordPress, só com texto de preenchimento em inglês. A página oficial é /termos.'
   WHERE id = 24 AND slug = 'termos-e-condicoes' AND type = 'plain-content';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'expected the legacy page id 24 (termos-e-condicoes), found % rows', n; END IF;
  IF EXISTS (SELECT 1 FROM public.pages WHERE id = 24 AND status = 'publish') THEN RAISE EXCEPTION 'page 24 still published'; END IF;
END $$;
