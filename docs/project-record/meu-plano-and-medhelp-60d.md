# Meu Plano and MedHelp 60D record

> Moved here word for word from `CLAUDE.md` on 2026-12-05, so that the always-loaded file stays short. Nothing below was reworded. The only new lines are this note, the headings marked "(heading added)", and any other blockquote that starts with "Note added".
>
> **What is here:** the study plan (Meu Plano), its forecast to the exam, mini simulados, Revisão by choice, and the MedHelp 60D module and schedule, as Karina specified them.
>
> **When to read it:** before changing the plan, the forecast, review scheduling or anything in the 60D module. Much of the wording on those pages is hers and is checked by tests.
>
> **Adding to it:** put a new dated entry in the same style as the ones here (what changed, who decided it and when, commit, patch file, tests). `CLAUDE.md` gets a line only for a rule every session must follow.

## Decisions locked in: Meu Plano and MedHelp 60D (heading added)

- **MedHelp 60D module** (original migration): 37 pages (WP id 3018 + all `parent_id`
  descendants) were gated behind this module. Unlock date = `cohorts.test_date - 60 days`,
  maintained automatically by trigger. Identify descendants by recursive walk from id 3018
  (`slug = medhelp-60d`); tag every page in the subtree with `content_module_id = 1`.

- **Revalida Up ⇄ Fórmula MedHelp swap (2026-06-20)**: gating is driven entirely by
  `pages.content_module_id` (checked in the `[slug]` route via `requireActiveMembership`),
  NOT by the WP subtree. The swap flipped it: **Revalida Up → `content_module_id = NULL`
  (day-1, ungated)**, surfaced in the dashboard grid, the Estudar dropdown, and per-specialty
  cards, at `/app/revalida-up`; **Fórmula MedHelp → `content_module_id = 1` (gated in 60D)**,
  reached from the 60D accordion at `/app/formula-medhelp`. So the set of pages with
  `content_module_id = 1` is now Fórmula + the legacy MemoreCards/Simulados subtree, NOT
  Revalida Up. Patch: `schema-patch-swap-revalida-formula-gating.sql` (reversible).

- **Meu Plano = a time-budgeted schedule with a forecast to the exam — LIVE prod + local (Karina 2026-11-17).**
  `lib/study-plan/`: `derive.ts` builds a queue of per-material activities → `schedule.ts` fills every study day
  by MINUTES (never above the student's time: Revisão first ≤ half the day, no limit in the last 14 days → the
  week's MINI simulado in the last 60 days → new content) → today's list + the forecast on `/app/plano`
  ("Previstos até a prova: X de Y", partial progress, hints; her wording is "não previstos até a prova", NEVER
  "ficam de fora" — a test refuses it). Nothing is stored: re-derived from real progress on every load.
  **Each material finishes on its own evidence** (Questões all answered ≥70%; Flashcards every card of the group
  seen; Revalida Up page concluded; MedVoice lesson concluded) and a topic leaves only when every selected one is
  done. **Below 70%:** the wrong questions already in the Revisão are never asked again by the plan
  (`review-outcomes.ts` — a Revisão answer writes NO `quiz_attempts` row, so review outcomes are merged in for
  mastery, in the plan AND the Roteiro). Times live in `study_plan_settings` (one row, edited at `/admin/plano`,
  audited `plan_settings_update`); student "Ritmo de estudo" = `study_plans.pace_mode` (auto learns from the gaps
  between answers, clamped 0.5×–2×). MedVoice uses `lessons.audio_duration_seconds`
  (`scripts/measure-audio-durations.js` → re-run after new audios). **The MedHelp 60D materials (Fórmula,
  MemoreCards, Simulados 100Q) are NOT scheduled by Meu Plano** — she wants an own 60D schedule later (after her
  reorganization + a consolidated survey); the plan's "simulado" is the regular 25-question mini simulado, at most
  25% of the week's study time. Attempts are read paginated (`user-rows.ts`). Validation:
  `node --import ./app/tests/helpers/alias-hook.mjs scripts/plano-cenarios.ts [<DATABASE_URL>]` (read-only).
  Patches: `schema-patch-plano-cobertura.sql` (+ rollback), `schema-patch-medvoice-audio-durations.sql`.

- **Mini simulados no Meu Plano — o plano reserva o tempo, o aluno escolhe o simulado (Karina 2026-11-17, second round).**
  `lib/study-plan/simulado.ts` (pure). **Frequency** = `study_plans.simulados_per_week` (NULL = Automática, the 25%
  reference of `/admin/plano`; 1 | 2 = the student's choice, no 25% limit), picked in Meu Plano › Disponibilidade
  (`simulado-frequency-editor.tsx`): the impact (weekly time + forecast "de N para M") is shown BEFORE Confirmar, and a
  frequency whose sessions alone exceed the week's study time is **never viable** — refused in the editor AND in
  `setSimuladoFrequency`; a saved one that stops fitting falls back to Automática with a notice (`simulado.inForce`).
  **Split + resume:** a session that does not fit a day takes the whole QUESTIONS that fit and continues on the next
  study days; the block always shows the TOTAL "Tempo estimado" plus "Hoje: cerca de N min". A mini simulado in
  progress (answered in the last 7 days) becomes **"Continuar mini simulado"**, straight to its page; while one is open
  no new one is asked for, and one begun in an EARLIER week stands in for the new week's first session (never lost,
  never programmed twice). **Runs:** `quiz_runs(user_id, page_id, started_at)` — the current run is every answer since
  `started_at` (no row = whole history). The player (`QuizPlayer` `run` prop, mini simulados only — never a 60D
  Simulado 100Q or a `?tema=` view) reopens on the first unanswered question; "Recomeçar" / retaking a finished one
  sends `newRun` on the next answer and `/api/quiz-attempt` moves `started_at` to that answer's own DB timestamp —
  **`quiz_attempts` rows are never deleted**. Times are ESTIMATES (answers × pace; sessions are not timed) and the
  screens say so. View `study_plan_simulado_pages` (question ids per
  page). Scenarios 7–13 in `scripts/plano-cenarios.ts`.
  **Third round (Karina 2026-11-17, 23h06):** (1) the regular mini simulados are scheduled through the WHOLE preparation — the
  last-60-days window belongs to the MedHelp 60D, never tie them to the phase again; (2) a mini simulado left for more than 7 days
  is still the pending one (`inProgress.stale`): the block keeps "Continuar" and adds "Escolher outro mini simulado" under the card
  (`PlanItem.secondary`), that day opens no second session, and once ANY other mini simulado was answered after it the old one is
  no longer offered (the choice was made; `quiz_attempts` untouched); (3) a NEW session is opened only when it can be finished in
  the study time left before the exam (`simRoomAfter` in schedule.ts) — a session already begun is always continued. Patch: `schema-patch-mini-simulado-frequencia.sql` (+ rollback).
  **MedVoice (her note, same day):** the current set is outdated — she will send a full replacement and ALL old
  MedVoice get removed together with it; do not recover the 4 missing recordings (481, 579, 582, 583).

- **Meu Plano — tempo de estudo POR DIA + page presentation (Karina 2026-11-18, 12h00).** The student types hours and
  minutes per study day (`study_plans.daily_minutes`, 10–960, NULL = 60) and picks the days; the weekly total is derived
  and only shown ("Sua disponibilidade: 5 h por dia de estudo · 3 dias por semana · 15 h semanais"). `weekly_hours`,
  `intensity`, `temp_intensity*` are no longer read for the plan (kept in the table for rollback); "Intensidade base" is
  gone; "Reduzir o tempo de estudo por um período" = `temp_daily_minutes` + `temp_daily_until` (must be below the
  regular time). Saved plans were converted keeping their load (weekly × 60 ÷ study days, else leve 30 / padrão 60 /
  intenso 120 — never weekly hours turned into daily hours). One wording source: `lib/study-plan/availability.ts`
  (pure, client-safe); `DerivedPlan.routine` + `examDate` are what the page summary shows ("Sua rotina / Prova
  considerada / Editar meu plano" — the routine ACTUALLY used; an unconfirmed date is shown as "data estimada, ainda não
  confirmada"). The phase subtitle is not shown to the student (rules unchanged). Forecast = three separate lines
  (conclusão integral · avanço parcial · tempo que cabe); "Restante para hoje" vs "Tempo realizado hoje (estimativa)";
  cards say "N de M questões respondidas · K programadas para hoje"; "Áreas que você deseja priorizar" / "Áreas excluídas
  do planejamento" (her sentences, tested verbatim); "Onde focar": under 10 answers = "dados iniciais", none = "Ainda sem
  respostas para avaliar". Quick tip `onboarding.plano.body` = her text (DB row + `tips.ts`). Scenarios 14–16 in
  `scripts/plano-cenarios.ts`; tests `app/tests/plano-tempo-diario.test.ts`. Patch: `schema-patch-plano-tempo-diario.sql`
  (+ rollback).

- **MedHelp 60D — cronograma na página, checklist manual, uma só disponibilidade com o Meu Plano (Karina 2026-11-17 23h06;
  built 2026-11-18).** `lib/medhelp60/cronograma.ts` (PURE: `buildCronograma`, `d60Position`, `matchFormulaPages`) builds a
  FIXED sequence from the turma's exam date: 8 weeks of 7 days from the unlock day (exam − 60); the 4 days after week 8 hold no new item.
  Units = topics with a Fórmula MedHelp page and/or MemoreCards, in ranking order (frequency desc, then name; Fórmula pages
  that match no topic last), dealt evenly over the 8 weeks; Simulados 100Q 1–7 in weeks 1–7 (Simulado N in week N), each followed by its correction; **week 8 programmes NO new simulado
  (Karina 2026-11-19)** and keeps its topics — NO reserve of time is computed for it (she refused a fixed 5 h 50 min). The page
  says "organizada em oito semanas" (her sentence, tested verbatim) and never names a separate "reta final": the whole 60D IS
  the reta final, and there is no block after week 8. Checklist keys carry the simulado's NUMBER, not its week, so moving a simulado between weeks keeps the ticks.
  **Nothing is stored except the ticks** (`medhelp60_checks`, keys `formula:<page id>` / `memore:<Revalida Up page id>` /
  `sim:<n>` / `sim-correcao:<n>`, RLS own rows) — the schedule is rebuilt on every load, so a material delivered later appears
  in its place with the same key. A material not delivered = item shown as "Material pendente", not tickable, 0 minutes
  (today: Simulados 1, 2, 4–7 — only `simulado-100q-3` has questions). Fórmula pages have NO stored topic link: matched by
  address (slug minus `-formula` = topic slug or the stem of the topic's quiz / Revalida Up / resumo page). Loader
  `lib/medhelp60/cronograma-server.ts loadD60()`; action `actions/medhelp60.ts setD60Check`; UI
  `components/content/medhelp-60d-cronograma.tsx` on `/app/medhelp-60d` (week load × the student's weekly time; when it does
  not fit the page SAYS so — never removes or reorders). **Meu Plano (Karina 2026-11-19, 01h12 — binding):** during the WHOLE 60D period (`inD60` in derive.ts: exam − 60 days up to
  the eve, every week, Simulado 100Q available or pending, and the days after week 8) the plan adds NOTHING of the regular course:
  no mini simulado (not even one in progress), no Revisão, no content — `planMinutesForDay` is 0 there, so the FORECAST counts the
  regular course only up to the day before the 60D begins ("N dias de estudo até o início do MedHelp 60D"; panel hidden inside
  the 60D). The day shows ONE block "MedHelp 60D — semana N" (the week's unticked minutes over its study days, `signals.sixtyD`
  from `fetch.ts`, href `/app/medhelp-60d`), her notice "Durante o MedHelp 60D, o Meu Plano programa somente…", and never a
  number of "free minutes" (any such number would have to be the real balance of the day). Regular resources stay open by the
  student's choice. **Tests and `plano-cenarios.ts` that exercise the regular plan must use an exam MORE than 60 days away.**
  Time estimates: three `d60_*` columns on `study_plan_settings`, in
  `PLAN_SETTING_FIELDS` (group "d60" at /admin/plano); answering a Simulado 100Q = its questions × `minutesPerQuestion`.
  Distribution from any database: `node --import ./app/tests/helpers/alias-hook.mjs scripts/medhelp60-distribuicao.ts
  [<DATABASE_URL>] --exame <date>` (read-only). Tests: `app/tests/medhelp60-cronograma.test.ts`. Patch:
  `schema-patch-medhelp60-cronograma.sql` (+ rollback).

- **Revisão by the student's CHOICE for the 60D materials (Karina 2026-11-19, 13h27 EST).** Fórmula MedHelp: ONE
  "Quero revisar" box between "Concluir leitura" and "Próximo tópico" (`page-complete-footer.tsx`, Fórmula pages only) →
  `review_schedule` item_type **`formula`** (item_id = page id), re-reads on the MemoreCards ladder 3/7/14/30 but **NEVER moved to the eve** (her 19/11 20h21 rule: a step on/after the exam is simply not offered — `formulaRereadNext` / `formulaRereadOffered`, offered only while the student has an exam ahead; MemoreCards keep the eve cap);
  a due re-read is done when the student reaches the page's footer; listed in the Revisão as "Reler Fórmula MedHelp" with
  "Já domino isto" per row. **Concluding the page or ticking the 60D checklist NEVER enrols it.** Simulados 100Q: an answer NEVER
  enters the Revisão (`/api/quiz-attempt` skips `gradeReviewItem` by the question's OWN page); only a WRONG question the student
  ticks (correction step or result list) enters — next day, then SM-2. Unticking = `suspended = true` (same as "Já domino", so the
  box follows it); re-ticking an active item changes nothing (no duplicate, no reset); re-answering never touches it. MemoreCards
  stay automatic. Rules in `lib/review/revisao-escolha.ts` + `actions/review.ts` (`setSimuladoQuestionReviewChoice`,
  `setFormulaReviewChoice`, `completeFormulaReread`). The patch suspended every 100Q row created automatically before (backup
  `review_schedule_bk_100q_20261119`) — those were never a student's choice. Same e-mail: her 4-paragraph 60D transition text in
  the Meu Plano forecast (replaces the deadline sentence), the "Entram no cálculo…" footer REMOVED (rules unchanged), Meu Plano tip
  "estima o que cabe do curso regular até a abertura do MedHelp 60D", 60D tip section "Escolha o que deseja revisar"
  (`Tip.section`, site_content `onboarding.medhelp-60d.escolha.*`). Patch: `schema-patch-revisao-escolha-60d.sql` (+ rollback).
  Tests: `app/tests/revisao-escolha-60d.test.ts`.

- **Meu Plano — the topic an answer BEGINS is the topic the student was studying — LIVE prod + local (Karina authorized 2026-11-29; published 30/11 00h10 BRT, `e0a7161`, ledger P49, doc B v20).**
  Cause of "Previstos até a prova" 23 vs 32 concluded: a question filed under two topics (66 of 1,100 originals, 79 topics)
  marked BOTH as started, and started topics go first (`derive.ts`), so low-incidence topics jumped the forecast order.
  Now every NEW answer records `quiz_attempts.study_topic_id` (nullable, FK topics ON DELETE SET NULL): Meu Plano / Roteiro
  links always carry `?tema=<topic slug>` (filtered view) or `?estudo=<topic slug>` (context only, page unchanged), and
  `/api/quiz-attempt` accepts the topic ONLY when `topic_question_links` links that question to it. Rule in
  `lib/study-plan/topic-questions.ts topicBegunBy()`: recorded topic → it; question of ONE topic → it; shared question
  without a recorded topic → the topic whose main section holds the copy answered, when exactly one; else it begins NO
  topic. **The answer still counts for the progress of every topic it belongs to** — only "started" (priority) changes.
  **Old answers are never modified or given a topic afterwards.** "Previstos até a prova" is an ESTIMATE (topics of
  similar incidence at the cut line and Revisão time move it by a few topics). Scenarios 17–24 in
  `scripts/plano-cenarios.ts`; tests `app/tests/plano-tema-iniciado.test.ts`. Patch:
  `schema-patch-quiz-attempt-study-topic.sql` (+ rollback; roll the code back first). Atenção Básica: 39 = primary
  originals (incidence), 44 = what the plan asks (39 + 5 secondary).
  On CURRENT production data the reference scenario reads forecast 81 / concluded 77 (2 of the 102 checks of
  `plano-cenarios.ts` fail on that margin; the old code gave 81 / 87 with 19 forecast topics missed) — reported to
  Karina, investigate only if she says yes. **The rehearsal copy was older than the 28/11 publications: refresh it
  before validating a plan change, and re-run the scenarios read-only on production after publishing.**

### 2026-12-06 — Corrections A + B, grouped day, "Em andamento" (P49), adiantar per day, Microangiopatias link — PUBLISHED

Karina's e-mail 06/12/2026 17h06 BRT (thread 1a2235fcbfe7813b) authorized publishing the five Meu Plano corrections
immediately. Commit `429b4a2` on main (same tree as the validated test commit `4dd79c9`), pushed 20:37Z; Vercel
production deploy Ready. Patch `schema-patch-microangiopatias-vinculo-2026-12-05.sql` (+ rollback) applied on
production (it was already on LOCAL): removed only `exam_question_secondary_topics (411, 54)`; backup table
`exam_question_secondary_topics_bk_micro_20261205`. Before applying, read-only check: 411 = 2023.1 Q11,
`survey_theme` "Trombocitopenia imune", primary topic 47 "Distúrbio da Hemostasia Primária", and (411, 54) was topic
54's only question link. Read-only snapshots before/after in `parsed/karina-2026-12-06-publicacao-meu-plano/`
(secondary links 72 → 71, topic 54 links 1 → 0, every other count and hash identical). Ledger P53, doc B v24.
Programmable topics 239 → 238 (measured on the production copy; production now has exactly that data condition).
The LOCAL database shows 218 topics in scope because it lacks newer content (e.g. the 186-question import was
never loaded locally) — not a plan bug. Time split rule: Revisão first, up to `reviewMaxShare` (50%) of the day
(whole day only in the final taper phase), then the mini simulado in what is left (whole questions; an unfinished one
continues on the next study day), then new topics; future days reserve 20–50% for Revisão. Tests:
`plano-correcoes-a-b`, `plano-agrupamento`, `plano-selo-em-andamento`, `plano-adiantar-dia`; full suite 1144/1144.
Scenarios were NOT re-run on production (29/11 permanent rule).

### Revisão flow — MemoreCards, Fórmula MedHelp, Questões — PUBLISHED 2026-12-07 ~02:20Z

Karina (thread 1a243c1cae07d587; 04/12 request, 06/12 adjustments, 07/12 00:21Z approval + production authorization).
- MemoreCards and Fórmula MedHelp opened from the Revisão run in "Modo revisão": "Concluir revisão" (only the click
  records), "Voltar à revisão", "Revisão concluída" → "Próxima revisão" in the Revisão list order; studying from Estudar,
  MedHelp 60D and Meu Plano is unchanged (same page, mode from `?revisao=` + the page really pending in the student's
  review — `formulaPageMode`, `lib/review/review-mode.ts`). "Quero revisar" hidden (not unchecked) in review mode.
- Fórmula tip of its own (`onboarding.formula.*`, Karina's text word for word, "Como usar a Fórmula MedHelp"); none in
  review mode; Resumos keep "Como ler os resumos".
- Revisão menu highlighted (desktop + bottom nav) in review mode (`use-review-nav.ts`).
- Questões of the Revisão: "Revisar o resumo do tema" / "Revisar o tema no Revalida Up" record the answer FIRST
  (`recordThenLeave`; error text "Não foi possível registrar a resposta. Tente de novo.", option kept, no navigation),
  then open the content in review mode (no Concluir leitura / Concluído / Próximo tópico / Próximo tema / Marcar como
  concluído; Revalida Up last slide does not auto-complete); "Voltar à revisão" resumes the same item with the answer.
- "Próxima revisão" opens the next content at the top (`ScrollToTopOnMount`). Revisão list shows 5 + "Ver todos (N)".
Branch wt/memorecards-revisao (9e67b50 … d0a54f0), merged as 7661aec on top of main f2805df and pushed to main; data
patch `schema-patch-revisao-ajustes-finais-2026-12-06.sql` (3 new site_content keys, ON CONFLICT DO NOTHING; + rollback).
The NEW Flashcards (Anki buttons) are NOT in this publication: compatibility with the production Flashcards (Errei /
Acertei) was checked on the publication tree before pushing (mixed session, 1 schedule row per item, no duplicates).
Read-only production counts before/after the deploy identical (review_schedule 151, 0 duplicates, lesson_completions
31, quiz_attempts 185, flashcard_attempts 19). Tests: `revisao-modo-revisao`, `revisao-formula-modo-estudo-e-revisao`,
`revisao-releitura-sem-duplicidade`, `revisao-questoes-resumo-sessao`, `revisao-ajustes-finais`; suite 1219 / 0 fail.

Chronology (Karina, thread 1a243c1cae07d587): 04/12 01:11Z bug report (Reler MemoreCards → "Próximo tema" left the
review list) · 05/12 03:00Z rules (only the click concludes; interrupted = stays pending; counters refresh at once; not a
new Meu Plano topic) · 06/12 report → 20:17Z Fórmula study/review split + Questões fix · 21:59Z six final adjustments ·
07/12 00:21Z Fórmula tip text + production authorization · ~02:20Z published · 04:49Z Karina: demand CLOSED, record the
rules, history and rollback here.

Final rules (binding): review mode only when opened from the Revisão page AND the item is really in the student's
review (pending today or reviewed today); any other entry (Estudar, MedHelp 60D, Meu Plano, old links) = study mode,
unchanged. Only "Concluir revisão" records a review — reaching the last card or the end of the page never does; one
record per item per day (two clicks / two tabs / study + review the same day never advance twice). Hiding "Quero
revisar" in review mode never unchecks it. A review never counts as a new topic in Meu Plano. Questões record the answer
before any support content opens; support content opened from the session never creates a completion record.

Rollback (independent of every other publication): 1) code — `git revert -m 1 7661aec` and push (Vercel redeploys);
2) data — `node scripts/run-sql.js schema-patch-revisao-ajustes-finais-2026-12-06-rollback.sql` (removes the 3
`onboarding.formula.*` rows only while they still hold the published text). No schema change to undo; review_schedule,
lesson_completions and quiz_attempts rows written meanwhile are ordinary student data and stay.

### MedHelp 60D independente — Etapa 1, fundação de acesso — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 08/12 (thread 1a255abbf4a6c233): standalone MedHelp 60D approved in principle; 18:13Z commercial launch only after
the official edital and her authorization; complete product as soon as possible, built in the test environment with a
report and her validation per stage, nothing in production or on sale without her specific go. Karina authorized ONLY
Etapa 1, test environment (18:25Z msg 1a256e7d0d7c2f24, which replaces earlier instructions in conflict). Branch `wt/60d-etapa1` (worktree `mhs-wt/60d-etapa1`), NOT merged, NOT on production.

What Etapa 1 is (`schema-patch-60d-etapa1-acesso.sql` + `-rollback.sql`, applied to the LOCAL database only):
- `user_cohort_memberships.access_level`: `completo` (turmas regulares and Revalida Plus — today's access),
  `medhelp_60d` (only the MedHelp 60D module of the edition's turma), NULL = no access (fail-safe, no default). The
  product decides when there is one (trigger `ucm_derive_access_level_trg`; `medhelp_60d` kind arrives with the catalog
  in Etapa 3); without a product the writer states it — the 3 app writes (admin turma change, admin new member,
  `finalizePaidOrder` for a turma order without product) write `completo`. Existing rows backfilled `completo`.
- `user_has_active_membership()` counts only open `completo` rows; `user_has_module_access()` lets `medhelp_60d` open
  only module `medhelp-60d`. Result identical for every existing student (proved on local and on a fresh copy of
  production).
- Never re-locked, MedHelp 60D independente ONLY (Karina 18:25Z, decision 4): `module_access_releases` + trigger on
  `cohort_module_access.unlock_date` — when an unlock date that had already arrived moves into the future, every
  `medhelp_60d` enrollment of the turma is recorded and stays open. A release is deleted with its enrollment
  (refund / chargeback / cancellation / admin removal) or when it changes turma or level (`ucm_drop_module_releases_trg`),
  so it never overrides a revocation. `completo` (regular / Plus) is NOT changed: a postponement after the opening still
  closes their MedHelp 60D again, exactly as today — Karina registered that as a SEPARATE issue and did not authorize
  fixing it in this demand.
- `medhelp_60d` access ends on the exam day inclusive (br_today, follows `cohorts.test_date`) or
  `access_extended_until` (administrative extension). `completo` keeps the turma's period.
- `viewer_access()` (own rows) → `lib/access/viewer-access.ts` `getViewerAccess()`; `get60dAccess()` now reads it and
  honours a release. `memberships_without_access_level()` for the admin alert (UI in Etapa 2).
- General switch `site_settings.medhelp60_independente_ativo = 'false'` + `isMedhelp60IndependenteAtivo()`.
- Until Etapa 2, a `medhelp_60d` student is sent to /loja by every /app page (closed by default).

Proof: `scripts/60d-etapa1-cenarios.js` (local hosts only, one rolled-back transaction) 36/36 on local and on the copy
refreshed from production 08/12 18:33Z (2 real enrollments, identical answers before/after/after rollback);
apply → rollback → apply rehearsed on the copy (apply 0.2 s); rollback function bodies identical to production's.
Tests `medhelp60-independente-etapa1.test.ts`; suite 1337 / 0 fail. Local API check as a 60D-only and a regular test
student; pages /app, /app/medhelp-60d, /app/revisao 200 for the regular student, 307 → /loja for the 60D-only one.
Production order when authorized: patch FIRST (the app writes `access_level`), then the code; quiet hour.

#### Post-sale technical reversal procedure (Karina 2026-12-08, Etapa 2 "reversão técnica")

Once a MedHelp 60D order or `medhelp_60d` enrollment exists, BOTH rollback files refuse (`ROLLBACK_REFUSED`): dropping
`access_level` would turn every 60D-only student into a student of the full preparation, and dropping the product
kind would orphan paid orders. The procedure instead, in this order:
1. Stop new sales without touching any right: general switch off and/or the product's sale suspended (super_admin,
   Comercial → Produtos e campanhas). Neither is read by any access rule, so no student gains or loses access.
2. Keep every database structure and its data: `access_level`, `access_extended_until`, `module_access_releases`,
   the product, its orders, campaigns, enrollments, progress and history stay exactly as they are.
3. If application code must be reverted, revert it only to a version that already reads `access_level` (Etapa 1 or
   later). Never deploy a version older than Etapa 1 while 60D enrollments exist: it would read them as full access.
4. A data correction (a wrong level, a duplicate) goes through the normal admin paths and the refund function
   `revoke_membership_for_order`, one enrollment at a time, audited — never by dropping structures.
5. Only after the last 60D enrollment has ended AND been exported, and with Karina's written go, could the structures
   be removed; that is a new, separately rehearsed patch, not these rollback files.

#### Exam postponement × commercial wording — proposal awaiting Karina (2026-12-08)

Her approved rule stands (students who already had access keep it; new buyers wait for the new opening). Recommended
(option 1, keep selling with scheduled access): the store and checkout derive "Acesso programado." from the SAME
unlock date the access gate uses, so after a postponement they automatically stop announcing immediate access, with
no manual step; a running launch campaign keeps its end (never restarted) and its wording returns to "pré-venda"
while buyers wait. Suspending sales (option 2) stays available as an admin action at any moment. Option 3 (immediate
access to new buyers after the first opening) would change her approved rule and was NOT implemented. Sent to her as
a yes/no decision with default yes; nothing changes until she answers.
