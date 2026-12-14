-- Rollback of schema-patch-landing-contagens-2026-12-14.sql
BEGIN;
SET LOCAL lock_timeout = '3s';

update site_content
   set value = '5.385 flashcards que voltam no momento certo.', updated_at = now()
 where key = 'sys.flashcards.tagline'
   and value = '{flashcards} flashcards que voltam no momento certo.';
drop function if exists public.landing_content_counts();

COMMIT;
