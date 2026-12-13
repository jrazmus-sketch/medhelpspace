-- Importação de conteúdos — Etapas I2 a I7, base compartilhada (Karina 2026-12-13, message 1a27086a7d2154f7, item 5:
-- "Autorizo … a implementação das Etapas I2 a I7 no ambiente de testes"). TEST ENVIRONMENT ONLY.
--
-- Requires schema-patch-importacao-i1.sql. Additive: the import log (content_imports) accepts the other resources.
-- Everything else of I1 (one page's draft written all or nothing by content_import_write_page, cancel, publication
-- through content_draft_publish) is already page-generic and is reused as it is.
--
--   questoes_oficiais  Questões do Revalida (I1)
--   resumos            Resumos (I2)
--   revalida_up        Revalida Up (I2)
--   formula            Fórmula MedHelp (I2)
--   paginas_60d        text pages of the MedHelp 60D (I2)
--   medvoice           MedVoice, Word + MP3 (I3)
--   pegada_inep        Pegada INEP (I4)
--   mini_simulados     Mini Simulados (I4)
--   simulados_100q     Simulados 100Q, MedHelp 60D included (I4)
--   flashcards         Flashcards (I5)
--   audiocards         AudioCards audio only (I5)
--   memorecards        MemoreCards images (I6)
--
-- Rollback: schema-patch-importacao-recursos-rollback.sql (refuses while an import of another resource exists).

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.content_imports DROP CONSTRAINT IF EXISTS content_imports_resource_check;
ALTER TABLE public.content_imports ADD CONSTRAINT content_imports_resource_check CHECK (resource IN (
  'questoes_oficiais', 'resumos', 'revalida_up', 'formula', 'paginas_60d', 'medvoice', 'pegada_inep',
  'mini_simulados', 'simulados_100q', 'flashcards', 'audiocards', 'memorecards'));

COMMIT;
