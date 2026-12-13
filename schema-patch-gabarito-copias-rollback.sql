-- Rollback of schema-patch-gabarito-copias.sql (Karina 2026-12-11).
--
-- Removes the two triggers and their functions and restores content_draft_key_changes as installed by
-- schema-patch-previa-conteudo-etapa3.sql (identical on production and in the test environment on 11/12/2026). What
-- the corrections already published wrote stays: the copies keep the corrected key, their log rows
-- (propagated_from) and their page versions ('gabarito_copia') are history and are never deleted — so the column and
-- the widened content_versions.source check stay too. A key correction published after this rollback reaches only
-- the record edited, as before.

BEGIN;
SET LOCAL lock_timeout = '3s';

DROP TRIGGER IF EXISTS quiz_answer_key_changes_to_copies ON public.quiz_answer_key_changes;
DROP TRIGGER IF EXISTS quiz_answer_key_changes_own_count ON public.quiz_answer_key_changes;
DROP FUNCTION IF EXISTS public.quiz_answer_key_changes_to_copies();
DROP FUNCTION IF EXISTS public.quiz_answer_key_changes_own_count();

CREATE OR REPLACE FUNCTION public.content_draft_key_changes(p_page_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(jsonb_agg(x.row ORDER BY x.ord, x.change), '[]'::jsonb)
    FROM (
      SELECT d.ord, 'key' AS change, jsonb_build_object(
               'change', 'key',
               'question_id', q.id,
               'position', d.ord,
               'question', left(regexp_replace(coalesce(d.item ->> 'question', ''), '<[^>]*>', '', 'g'), 160),
               'previous_key', quiz_answer_key_of(q.answers),
               'new_key', quiz_answer_key_of(d.item -> 'answers'),
               'answers_recorded', (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = q.id),
               'official', q.exam_question_id IS NOT NULL) AS row
        FROM content_drafts cd
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(cd.payload -> 'questions', '[]'::jsonb)) WITH ORDINALITY AS d(item, ord)
        JOIN quiz_questions q ON q.id = (d.item ->> 'id')::bigint AND q.page_id = cd.page_id
       WHERE cd.page_id = p_page_id
         AND d.item ->> 'id' IS NOT NULL
         AND quiz_answer_key_changed(q.answers, d.item -> 'answers')
      UNION ALL
      SELECT d.ord, 'annulment', jsonb_build_object(
               'change', 'annulment',
               'annulled', (d.item ->> 'annulled')::boolean,
               'question_id', q.id,
               'position', d.ord,
               'question', left(regexp_replace(coalesce(d.item ->> 'question', ''), '<[^>]*>', '', 'g'), 160),
               'previous_key', quiz_answer_key_of(q.answers),
               'new_key', quiz_answer_key_of(d.item -> 'answers'),
               'answers_recorded', (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = q.id),
               'official', true)
        FROM content_drafts cd
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(cd.payload -> 'questions', '[]'::jsonb)) WITH ORDINALITY AS d(item, ord)
        JOIN quiz_questions q ON q.id = (d.item ->> 'id')::bigint AND q.page_id = cd.page_id
        JOIN exam_questions e ON e.id = q.exam_question_id
       WHERE cd.page_id = p_page_id
         AND d.item ->> 'id' IS NOT NULL
         AND jsonb_typeof(d.item -> 'annulled') = 'boolean'
         AND (d.item ->> 'annulled')::boolean IS DISTINCT FROM e.annulled
    ) x
$function$
;

REVOKE ALL ON FUNCTION public.content_draft_key_changes(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_draft_key_changes(bigint) TO service_role;

DROP FUNCTION IF EXISTS public.quiz_answer_texts(jsonb);
DROP FUNCTION IF EXISTS public.quiz_key_letters(jsonb);

COMMIT;
