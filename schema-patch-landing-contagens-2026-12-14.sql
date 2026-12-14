-- Sales-page indicators without redundant copies (Karina 2026-12-14, 1a275ad6dbb5d43d).
-- Counting only: no question, flashcard, page or link is changed.
--  questoes   = questions on published pages, an official question counted ONCE per
--               exam_questions row (UNIQUE edition + number; a question Inep reused in
--               another edition is its own row and is counted in each edition);
--               questions without an official key are counted one by one.
--  flashcards = cards on published pages, a card counted once per identical
--               (question text, answer, image); cards that only cover the same subject
--               differ in text and are all counted.
-- Read by lib/landing/stats.ts with the service-role client only.
-- Additive: one new function, no table is locked or rewritten.

BEGIN;
SET LOCAL lock_timeout = '3s';

create or replace function public.landing_content_counts()
returns table (questoes bigint, flashcards bigint)
language sql
stable
set search_path = public
as $$
  select
    (select count(*) filter (where q.exam_question_id is null)
            + count(distinct q.exam_question_id)
       from quiz_questions q
       join pages p on p.id = q.page_id
      where p.status = 'publish'
        and q.archived_at is null),
    (select count(distinct (f.text, f.answer, coalesce(f.image_url, '')))
       from flashcard_items f
       join pages p on p.id = f.page_id
      where p.status = 'publish');
$$;

revoke all on function public.landing_content_counts() from public, anon, authenticated;
grant execute on function public.landing_content_counts() to service_role;

-- The sentence keeps Karina's wording; only the typed number becomes the live token,
-- the same {flashcards} value the numbers band shows (SiteText vars).
update site_content
   set value = '{flashcards} flashcards que voltam no momento certo.', updated_at = now()
 where key = 'sys.flashcards.tagline'
   and value = '5.385 flashcards que voltam no momento certo.';

COMMIT;
