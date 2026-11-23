-- Rollback of scripts/apply-termos-ingles-2026-11-23.js (termos em inglês → português, Karina 23/11/2026).
-- Restores every field written by that publication from the backup taken inside the same transaction,
-- then drops the backup (so the publication can be applied again). Run with: node scripts/run-sql.js <this file>
BEGIN;
UPDATE public.quiz_questions q
   SET question = b.question, answers = b.answers, explanation_html = b.explanation_html
  FROM public.quiz_questions_bk_ingles_20261123 b
 WHERE b.id = q.id;
UPDATE public.lessons l
   SET body_html = b.body_html
  FROM public.lessons_bk_ingles_20261123 b
 WHERE b.id = l.id;
UPDATE public.simulado_questions s
   SET comentario = b.comentario, distratores = b.distratores, conceito_chave = b.conceito_chave
  FROM public.simulado_questions_bk_ingles_20261123 b
 WHERE b.id = s.id;
DROP TABLE public.quiz_questions_bk_ingles_20261123;
DROP TABLE public.lessons_bk_ingles_20261123;
DROP TABLE public.simulado_questions_bk_ingles_20261123;
COMMIT;
