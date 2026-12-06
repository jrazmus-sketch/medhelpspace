-- flashcards-dispensados-contagem-readonly.sql
-- READ-ONLY count of Flashcards that left the Revisão through "Já domino isto — não revisar mais".
-- (Karina 2026-12-06, item 2.) Run on PRODUCTION only inside `sql.begin('read only', ...)` — it is SELECT-only.
--
-- How those cards are stored: review_schedule (item_type = 'flashcard') has `suspended boolean`. The button
-- (actions/review.ts suspendReviewItem) set suspended = true on the student's own row; the row keeps its
-- ease / interval / due date / history. Every queue and count filters `suspended = false`, so the card
-- never comes back: not in Revisão (hoje / só as que errei / pontos fracos), not in the nav badge, not in
-- Meu Plano, not in the Relatório ("Agendados", "Dominados"), not in the "itens para revisar" notification.
--
-- CAUTION: `suspended = true` on a flashcard row has a SECOND origin — the system retires cards
-- (scripts/apply-fase2*.js, apply-dpoc-*.js, schema-patch-fase1-*.sql move them to a draft `retirados-*`
-- page and suspend the student's rows). Those must NEVER be reactivated. So the rows are split by origin
-- using the card's page: published and not `retirados-*` = chosen by the student.

-- 1) By origin (rows and distinct students)
WITH s AS (
  SELECT rs.user_id, rs.item_id, rs.ease_factor, rs.interval_days, rs.repetitions, rs.lapses, rs.due_date,
         rs.last_reviewed_at, pr.role,
         CASE
           WHEN p.id IS NULL THEN 'orfao (cartao nao existe mais)'
           WHEN p.status <> 'publish' OR p.slug LIKE 'retirados-%' THEN 'retirado pelo sistema (pagina retirada)'
           ELSE 'dispensado pelo aluno (Ja domino isto)'
         END AS origem
    FROM review_schedule rs
    LEFT JOIN flashcard_items fi ON fi.id = rs.item_id
    LEFT JOIN pages p            ON p.id = fi.page_id
    LEFT JOIN profiles pr        ON pr.id = rs.user_id
   WHERE rs.item_type = 'flashcard' AND rs.suspended
)
SELECT origem,
       count(*)                                         AS linhas,
       count(DISTINCT user_id)                          AS alunos,
       count(DISTINCT user_id) FILTER (WHERE role = 'member') AS alunos_members
  FROM s
 GROUP BY origem
 ORDER BY origem;

-- 2) The ones chosen by the student: what state they were left in
--    (interval >= 21 = "dominado" by the Relatório's rule; due_date < today = would come due all at once)
WITH s AS (
  SELECT rs.user_id, rs.interval_days, rs.repetitions, rs.due_date, rs.last_reviewed_at
    FROM review_schedule rs
    JOIN flashcard_items fi ON fi.id = rs.item_id
    JOIN pages p            ON p.id = fi.page_id
   WHERE rs.item_type = 'flashcard' AND rs.suspended
     AND p.status = 'publish' AND p.slug NOT LIKE 'retirados-%'
)
SELECT count(*)                                                    AS linhas,
       count(DISTINCT user_id)                                     AS alunos,
       count(*) FILTER (WHERE interval_days >= 21)                 AS intervalo_21_ou_mais,
       count(*) FILTER (WHERE repetitions = 0)                     AS ultimo_foi_erro,
       count(*) FILTER (WHERE due_date <= (now() AT TIME ZONE 'America/Sao_Paulo')::date)  AS ja_venceriam_hoje,
       count(*) FILTER (WHERE due_date >  (now() AT TIME ZONE 'America/Sao_Paulo')::date)  AS ainda_no_futuro,
       min(last_reviewed_at)::date                                 AS mais_antigo,
       max(last_reviewed_at)::date                                 AS mais_recente
  FROM s;

-- 3) How concentrated: dismissed cards per student (top 15, no personal data — ids only)
SELECT rs.user_id, count(*) AS cartoes_dispensados
  FROM review_schedule rs
  JOIN flashcard_items fi ON fi.id = rs.item_id
  JOIN pages p            ON p.id = fi.page_id
 WHERE rs.item_type = 'flashcard' AND rs.suspended
   AND p.status = 'publish' AND p.slug NOT LIKE 'retirados-%'
 GROUP BY rs.user_id
 ORDER BY cartoes_dispensados DESC
 LIMIT 15;

-- 4) For scale: all flashcard rows of the platform (suspended or not)
SELECT count(*) AS linhas_flashcard, count(*) FILTER (WHERE suspended) AS suspensas,
       count(DISTINCT user_id) AS alunos_com_flashcards
  FROM review_schedule
 WHERE item_type = 'flashcard';

-- 5) Site copy held in the database that still names the old flow (DB copy WINS over code fallbacks).
--    Run on production to see which rows the patch schema-patch-flashcards-anki-fase2-2026-12-06.sql must touch.
SELECT key, left(value, 160) AS inicio
  FROM site_content
 WHERE value ~* '(acertei|errei|some do caminho|autoavalia)'
    OR key LIKE 'fc.%'
 ORDER BY key;

SELECT kind, active
  FROM email_templates
 WHERE body_html ~* '(acertei|errei|some do caminho)' OR subject ~* '(acertei|errei)'
 ORDER BY kind;
