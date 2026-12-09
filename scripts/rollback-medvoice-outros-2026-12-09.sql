-- Rollback of scripts/apply-medvoice-outros-2026-12-09.js (MedVoice › Outros, Karina 09/12/2026).
-- run-sql.js runs the file in one transaction: the Osteomielite lesson goes back to Cirurgia Geral MedVoice (same id, old script, recording, length
-- and position) and its Meu Plano link back to that page; the three new lessons, the four area pages, their cards and
-- the Outros MedVoice page are removed. The backups are kept.
--   node scripts/run-sql.js scripts/rollback-medvoice-outros-2026-12-09.sql            (production)
--   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres node scripts/run-sql.js scripts/rollback-medvoice-outros-2026-12-09.sql
-- Note: a student's completion or listening point on one of the three NEW lessons is removed with it (cascade).
set local lock_timeout = '5s';

do $$
begin
  if (select count(*) from lessons_bk_medvoice_outros_20261209) <> 1 then raise exception 'backup lessons_bk_medvoice_outros_20261209 must hold exactly the Osteomielite lesson'; end if;
  if (select count(*) from topic_content_bk_medvoice_outros_20261209) <> 1 then raise exception 'backup topic_content_bk_medvoice_outros_20261209 must hold exactly its Meu Plano link'; end if;
  if exists (select 1 from lessons l join lessons_bk_medvoice_outros_20261209 b on b.page_id = l.page_id and b.position = l.position where l.id <> b.id) then
    raise exception 'the old position of the Osteomielite lesson on Cirurgia Geral MedVoice is taken - check by hand';
  end if;
end $$;

update lessons l set page_id = b.page_id, position = b.position, title = b.title, body_html = b.body_html, audio_url = b.audio_url,
       audio_added_at = b.audio_added_at, audio_duration_seconds = b.audio_duration_seconds
  from lessons_bk_medvoice_outros_20261209 b where l.id = b.id;

update topic_content c set page_id = b.page_id, question_filter = b.question_filter
  from topic_content_bk_medvoice_outros_20261209 b where c.id = b.id;

delete from lessons where page_id in (select id from pages where slug in ('oftalmologia-medvoice', 'ortopedia-medvoice', 'otorrinolaringologia-medvoice', 'urologia-medvoice'));
delete from nav_items where source_page_id = (select id from pages where slug = 'outros-medvoice');
delete from pages where slug in ('oftalmologia-medvoice', 'ortopedia-medvoice', 'otorrinolaringologia-medvoice', 'urologia-medvoice');
delete from pages where slug = 'outros-medvoice';

do $$
begin
  if exists (select 1 from pages where slug in ('outros-medvoice', 'oftalmologia-medvoice', 'ortopedia-medvoice', 'otorrinolaringologia-medvoice', 'urologia-medvoice')) then
    raise exception 'pages still present';
  end if;
  if not exists (select 1 from lessons l join pages p on p.id = l.page_id where p.slug = 'cirurgia-geral-medvoice' and l.title = 'Osteomielite e Infecções Osteoarticulares') then
    raise exception 'Osteomielite not back on Cirurgia Geral MedVoice';
  end if;
end $$;

