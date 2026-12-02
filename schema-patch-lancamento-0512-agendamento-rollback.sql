-- Rollback of schema-patch-lancamento-0512-agendamento.sql.
-- First unschedule the jobs: node scripts/lancamento-0512/3-agendar.js --db <url> --apply --remover
-- (the job would otherwise call a function that no longer exists).
-- commercial_launch_ticks is the evidence of the scheduled runs: save it before if it has rows.
-- pg_cron and pg_net are LEFT INSTALLED on purpose: they may have been there before this patch (Supabase Database
-- Webhooks use it), and nothing else depends on this patch having created it.

SET LOCAL lock_timeout = '3s';
DROP FUNCTION IF EXISTS public.launch_0512_scheduled_tick();
DROP TABLE IF EXISTS public.commercial_launch_ticks;
DELETE FROM public.site_settings WHERE key = 'launch_0512_site_url';
NOTIFY pgrst, 'reload schema';
