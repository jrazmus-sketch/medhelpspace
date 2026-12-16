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
3. If application code must be reverted, revert it only to a version that already reads `access_level` AND keeps every
   Etapa 2 gate (server page/route/API refusals, the review allow-list, the scoped counters) — i.e. Etapa 2 or later.
   Never deploy a version older than that while 60D enrollments exist: it would open non-contracted content or read
   them as full access (Karina 2026-12-08 20:44Z: a reversal must preserve Etapa 1 AND Etapa 2, the contracted rights,
   orders, enrollments, history and progress; never release non-contracted content nor remove purchased resources;
   to be covered by the final integrated tests).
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
**Karina 2026-12-08 20:44Z: SIM.** Kept as implemented (60D independente only; regular/Plus rules untouched, the regular
re-lock issue stays a separate record). Added: if INEP postpones WITHOUT a new official date she may suspend new sales
(the product's "Suspender a venda" or the general switch — commercial only, rights untouched); resuming = her
commercial authorization (super_admin re-authorizes). A finished campaign is never reactivated and a running one is
never restarted (Etapa 3 end rule).

### MedHelp 60D independente — Etapa 2, permissões e segurança — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 08/12 19:10Z: Etapa 1 approved, Etapas 2 and 3 authorized, test environment only (nothing in production, nothing on sale
without her specific go). Branch `wt/60d-etapa2` (worktree `mhs-wt/60d-etapa2`, from the approved Etapa 1 commit `1ccf73b`), NOT
merged, NOT on production. The schema patch was NOT applied to any database by the builder: it was only rehearsed inside a
rolled-back transaction on the local database.

What Etapa 2 is. A student whose enrollment is `medhelp_60d` (and who holds no open `completo` enrollment) gets scope
`medhelp60`; everyone else keeps today's behaviour. The scope is `full | medhelp60 | none`
(`lib/access/viewer-access.ts` `getAccessScope()`): staff are `full`, an open `completo` enrollment is `full` (the broadest
right wins), `medhelp60Only` is `medhelp60`, otherwise `none` (the existing flow — store, ClinAct — unchanged). Staff previewing
as a 60D-only student (view-as `medhelp60`, honoured ONLY for staff, b0ae56e) are `medhelp60`. The rights come ONLY from the
enrollment rows: the commercial switch `medhelp60_independente_ativo` is never read by any access code (a test enforces it).
- Content scope: a page opens for a 60D-only student only if it is published AND (`content_module_id = 1` OR its track is
  `audiocards`), and only while the enrollment is open and the MedHelp 60D is open (AudioCards open WITH module 1, never
  before). Decided from the page row, never from the URL: `lib/access/content-scope.ts` (pure, `isMedhelp60ScopePage`) mirrors
  the database function `medhelp60_page_in_scope`; SQL = TypeScript proven equal on all 1429 pages. Content stays read with the
  service-role client AFTER the page gate, so there is no RLS change.
- Schema patch `schema-patch-60d-etapa2-permissoes.sql` + `-rollback.sql` (additive: four functions, no table touched, one
  transaction): `medhelp60_page_in_scope(bigint)`, `viewer_medhelp60_can_open_page(bigint)` (authenticated + service_role, the
  only one the browser may call), `medhelp60_review_item_allowed(text, bigint)`, `medhelp60_review_schedule_rows(uuid)` (the last
  three and the scope function are service_role only; REVOKE then explicit GRANT). Rollback drops the four functions.
- Revisão through an allow-list by ORIGIN, one rule in the database (`lib/access/review-scope.ts` consults it; the TS mirror
  `isMedhelp60ReviewItemAllowed` is proven equal on 1429 pages / 6813 questions): `formula` (Fórmula MedHelp page, module 1),
  `memorecard` (a Revalida Up page with MemoreCards items, or a legacy module-1 `…memorecards` deck), `quiz_question` (a question
  of a Simulado 100Q: page view `simulados`, module 1, published). Everything else (flashcards, ordinary and simulado questions,
  clinact_case, empty, NULL, unknown types) is refused for any id. A Simulado 100Q answer never enrols a question by itself:
  for a 60D-only student `gradeReviewItem` needs an existing, non-suspended row. "Pontos fracos" does not exist for them, and a
  session shows no link to a Resumo or a Revalida Up page. Leftover review rows of an earlier life are never deleted, they are
  just never read. Counters, the nav badge, the session, the re-read decks and the stats are computed from the allowed rows only
  (`lib/review/medhelp60-review.ts`, pure) — never "everything except".
- Every Server Action / API refuses on its own (they are public POST endpoints): `quiz-attempt` and `activity` routes,
  `review`, `review-mode`, `flashcard-sm2`, `flashcard-attempts`, `lesson-completions`, `lesson-progress`, `study-plan`.
  Lesson writes check that the lesson's own page is one the student may open (`lib/access/page-access.ts`, the page id sent is
  never trusted). `study-plan-settings` and `actions/medhelp60.ts` were already staff-only / own-scope: no change.
- Navigation for a 60D-only student: Início, MedHelp 60D, Revisão, Dicas (`MEDHELP60_NAV`); no Estudar menu, no Meu Plano, no
  search, no Relatório. Breadcrumbs map to `/app/medhelp-60d` through `medhelp60Href`. Announcements target only `completo`
  rows; the cron (weekly summary, daily plan, missed days, milestones, review-due, expiry e-mails) sends to `completo` rows only,
  with the SAME recipients for every regular student. Readers of `user_cohort_memberships` that used a NULL-level row as an
  enrollment (exam date for the review cadence, Meu Plano, 60D cycle) now ignore NULL-level rows.
- Admin: view-as "Aluno do MedHelp 60D"; Members list and drawer show the access level per row (`completo` /
  `MedHelp 60D independente` / no level, the last one highlighted); `Acesso prorrogado até` on a 60D row
  (`setAccessExtendedUntil`: member-access role, 60D rows only, a real date today or later or empty to clear, audit action
  `membership_access_extended` with before/after, returns values, never throws); `assignMemberToCohort` returns
  `{ ok: false, error: "HAS_60D" }` for a member who holds a 60D enrollment (one student, one enrollment); the admin bell counts
  enrollments without a level (`memberships_without_access_level()`). New keys in `locales/admin/pt-BR.json` and `en.json`
  (`members.access.*`, `adminBell.membershipsWithoutLevel`, `auditLog.actions.membership_access_extended`).

Access matrix (route → full / medhelp60 / none). Full-only (`requireFullAccess`, a 60D-only student is sent to
`/app/medhelp-60d`): `/app` (dashboard), `/app/plano`, `/app/plano/roteiro`, `/app/relatorio`, `/app/buscar`,
`/app/estudo-por-questoes` (+ `/simulados/[colecao]`), `/app/revalida-up` (+ `/[specialty]`), the specialty hub branch of
`/app/[specialty]`. Open to a 60D-only student (`requireMemberArea`): `/app/medhelp-60d`, `/app/memorecards`
(+ `/[specialty]`), `/app/simulados-100q`, `/app/comecar`, `/app/revisao`, `/app/acesso-encerrado`, plus `/app/perfil` and
`/app/configuracoes` (layout-gated). Decided from the page row (`requirePageAccess`): `/app/[specialty]/[slug]`, the type hubs
under `/app/[specialty]`, `/app/revisao/sessao`. A student with scope `none` is sent to the existing flow, unchanged.

Proof: `scripts/60d-etapa2-cenarios.js` (local hosts only, ONE always-rolled-back transaction, test users prefixed
`zz-60d-et2-`, the patch applied and rolled back inside it) 57/57: 17 existing students identical before/after the patch and
after the rollback; the patch idempotent; grants; scope parity on 1429 pages (256 in scope: every module-1 and AudioCards page,
nothing else, no draft); allow-list parity (formula, memorecard, quiz_question); the exam day inclusive, the day after closed,
the extension, a postponed exam (a student already released stays open, a late joiner waits), exam brought forward; `completo` +
`medhelp_60d` keeps the full access; no level = no access and appears in the alert; Revisão rows and counters; the general switch
ON/OFF gives identical answers; cron recipients of the 15 regular students identical. After the run the local database held no
trace (function absent, 21 memberships, 0 test rows). Tests `medhelp60-independente-etapa2.test.ts` (56 tests: classifiers,
nav, the route matrix, source gates, API/action refusals, view-as, the switch is not read, patch/rollback structure, extension
date, members list, alert, i18n parity); full suite 1396 tests, 1395 pass, 0 fail, 1 pre-existing skip (baseline 1338). `tsc`: no
error in the changed code (2 pre-existing errors in untouched test files).
Four older tests were touched, minimally, because they pinned a code shape or an environment this stage legitimately changes:
`medhelp60-ciclos` (the number of `d60RereadsPaused` calls in `queries.ts` 3 → 4: the 60D-only badge branch), `revisao-ajustes-finais`
and `revisao-releitura-sem-duplicidade` (they run the real actions, which now consult the server-only access seam: mocked as
`full`, plus one new test that runs a 60D-only student through the same actions), and `tests/helpers/fake-supabase.ts` (`.not()`,
and the seeded enrollments carry `access_level: "completo"` as in the real data). `flashcards-anki-fase2` still holds because
`flashcard-sm2.ts` asks `isLimitedScopeViewer()` and never names the 60D.

Not done / residual risks (for Karina's and Justin's validation): the admin bar labels are hard-coded pt-BR, as the existing
bar already is; announcements are filtered by `completo` rows in the app, but the RLS on user-session reads may still target by
any cohort row; the in-app "60D unlocked" announcement is not shown to a 60D-only student; `/app/comecar` tips may link to
routes a 60D-only student cannot open (they redirect to `/app/medhelp-60d`; the page's own copy is Etapa 4); `setViewAs` now
returns `{ ok }` and `setAccessExtendedUntil` returns values (Server Action errors are redacted in production); the scenarios need
the Etapa 1 patch already applied; the local database holds one seeded real 60D-only user (`aluno-60d-independente@local.test`).
Payments, checkout and the catalog (Etapa 3) are untouched, and regular / Plus behaviour is unchanged.
Production order when authorized: Etapa 1 patch, then this patch (`node scripts/run-sql.js schema-patch-60d-etapa2-permissoes.sql`,
additive, quiet hour), then the code; rollback = code revert, then `schema-patch-60d-etapa2-permissoes-rollback.sql`.

### MedHelp 60D independente — Etapa 4, interface do intensivo — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 08/12 19:10Z authorized Etapas 2 and 3 in the test environment, and the Etapa 4 interface follows them. Branch `wt/60d-etapa4`
(worktree `mhs-wt/60d-etapa4`, from `wt/60d-integracao` with the approved Etapas 1+2+3), NOT merged, NOT on production, nothing public.
Code only: NO schema patch, no database change, no new table. A student whose scope is `medhelp60` (a `medhelp_60d` enrollment and no
open `completo` one) now has a product of their own; regular and Revalida Plus students see exactly what they saw before (the same
components render, tests prove it).

- `/app` for a 60D-only student (`components/intensivo/intensivo-home.tsx`; `app/app/page.tsx` branches on `getAccessScope()` BEFORE
  `requireFullAccess()`, so the regular dashboard path is untouched). Before the opening: "Matrícula confirmada", product "MedHelp 60D
  — Intensivo de Reta Final", the edition (turma name), a short presentation, the six included resources, the opening date (Brasília
  day), automatic release, access guidance and the support channel (`/suporte`). Everything contracted is shown LOCKED, AudioCards
  included (they open with module 1, never before). After the opening: welcome, time to the exam, progress from the cronograma
  ticks, "Próximas atividades" and two clear entries ("Abrir o MedHelp 60D", "Ir para a Revisão"). A student who also holds a
  `completo` enrollment is `full` and keeps today's dashboard.
- Exam date wording (default, not a new decision): while `date_confirmed` is false the opening date is labelled "data estimada" and
  the countdown shows no number ("Data oficial a confirmar"); the access-end line prints no day. Only a confirmed exam shows
  "N dias" and the day (`lib/access/intensivo.ts`, pure: `openingStatement`, `examCountdown`, `accessEndStatement`).
- `/app/medhelp-60d` for a 60D-only student (`components/intensivo/intensivo-page.tsx`; the regular body of the page is untouched).
  Cards: Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards (new, links only to AudioCards content, never Flashcards),
  Revisão, Cronograma estratégico; "Seu progresso" (time to the exam, phase, N of M ticks, bar, chips per kind, next activities);
  the cronograma; the previous-cycle block. Before the opening it is the pre-sale state (presentation + opening date, nothing
  openable). `?fora=1` shows why the student landed here: "Esse conteúdo não faz parte do MedHelp 60D. Estes são os conteúdos do seu
  intensivo." (open) or "Esse conteúdo ainda não está aberto: o MedHelp 60D abre na data indicada abaixo." (before the opening);
  `requireFullAccess` / `requirePageAccess` add it to their redirect.
- "Ajustar disponibilidade de estudo" (exact text) opens, inside the 60D page, Meu Plano's OWN availability editor (moved unchanged
  to `app/app/plano/availability-editor.tsx`, one component for both pages, `variant="medhelp60"` hides the pauses / temporary
  reduction). It saves to the same storage (`study_plans`, via `useAutosave`). Server side, `setAvailableDays`,
  `setRecurringOffDays` and `setDailyMinutes` accept a 60D-only student ONLY while their 60D is open (`getAvailabilityUser`);
  every other Meu Plano action still refuses. The weekly load vs the planned load and the incompatibility note reuse the cronograma
  computation (`lib/medhelp60/intensivo-load.ts`, `availabilityFit`), updated live while the student edits, and no activity is ever
  removed from the schedule. There is no second planning system.
- Navigation for a 60D-only student, desktop and mobile: the menu lights Início, MedHelp 60D, Revisão or Dicas for every page of
  the intensivo (`medhelp60NavActive`, header and bottom bar use the same function); back / next on a content page is the
  resource's own index (`lib/access/scoped-siblings.ts`), never a specialty hub; the bell links stay in scope (empty text
  "Você receberá avisos sobre o seu MedHelp 60D aqui.", footer "Abrir o MedHelp 60D →"); Dicas (`/app/comecar`), the welcome box,
  the tip boxes and the coachmarks read a 60D variant (`MEDHELP60_TIPS`, `MEDHELP60_GUIDE_GROUPS`, site_content prefix
  `onboarding.medhelp60`; the regular tips, `TIPS`, `COACH_KEYS`, `GUIDE_GROUPS` and `TIP_PLACES` are untouched, and the escolha
  tip's last sentence points to the cronograma instead of Meu Plano); Revisão and the AudioCards index speak the intensivo's
  language (the AudioCards intro for a 60D-only student is the new site_content key `audiocards.hub.intro.medhelp60`, with a
  fallback text).
- Link audit: every `/app/...` address written in the intensivo components, in the 60D tips and in the guide is inside the scope
  (`medhelp60Href`); every refused route (`/app/plano`, `/estudo-por-questoes`, `/buscar`, `/relatorio`, `/flashcards`,
  `/revalida-up`, `/resumos`, `/medvoice`, the specialty hubs) lands on `/app/medhelp-60d?fora=1` with the notice. Checked with a
  grep plus a real request per page.
- Browser check (local, 375 / 414-fluid / 768): no horizontal overflow on the pre-sale and open home, the 60D page (pre-sale and
  open), tap targets at 44 px for what is new, no console error; the availability round trip (2 h chosen, the fit note updated
  live, saved, kept after a reload, set back to 1 h) as `zz-60d-et4-aberto@local.test`.

Tests: `medhelp60-independente-etapa4.test.ts`, 30 tests, all pass (wording and resources; opening / countdown / access end; the
load computation on a built cronograma; nav matrix; scoped siblings; tips for a regular student unchanged and for a 60D-only
student in scope; the `/app` and `/app/medhelp-60d` ordering; the cronograma renders as before without the slot; the pre-opening
locked cards; the loader writes nothing; the shared editor; the availability guard; the href scan; bell; `?fora=1` gates;
Revisão / AudioCards copy; regular components unchanged; semantic tokens and no `asChild`). The existing tests that reference a changed file (34 files, 567 tests)
and the access / 60D / Revisão files (18 files, 258 tests) pass; the full suite was not run. Three older tests were touched, minimally, because they pinned a code shape this stage legitimately changes:
`plano-settings-and-speed` and `plano-tempo-diario` (the AvailabilityEditor now lives in `availability-editor.tsx`; the same
assertions read that file) and `dicas-plataforma` (the guide passes `place={place}`, which is `TIP_PLACES[key]` for everyone but a
60D-only student). `tsc`: only the 2 known errors in untouched test files.

Local test users (password `devpass1234`): `zz-60d-et4-presale@local.test` (60D-only, turma Revalida 2027.1, exam NOT confirmed:
pre-opening, opening estimated), `zz-60d-et4-aberto@local.test` (60D-only, turma "Turma de teste 60D (local)", exam 19/12/2026
confirmed, open); already existing: `aluno-60d-independente@local.test` (60D-only, open), `aluno-regular-et1@local.test` (regular),
`dev@local.test` (super_admin, view-as: cookie `mhs-viewas=medhelp60`).

Not done / residual (for Karina's and Justin's validation): an expired 60D-only student still sees the generic `acesso-encerrado`
screen (the end of access is Etapa 1 / 2 behaviour); announcements with `cohort_id` NULL stay visible to everyone, and an
admin-authored announcement could carry a link outside the scope; there is no local turma with a future confirmed exam, so
"confirmed exam before the opening" is covered by the pure tests only; `components/content/medhelp-60d-cronograma.tsx` got one
optional prop (`availabilitySlot`) and an `intensivo` flag on the week block, which may need a manual merge with Etapa 5 edits to
the same file. Etapa 5 owns the automatic ticks, `actions/medhelp60.ts` writes and `lib/review/*`; none of them was touched, and the
public sales page, `/loja`, `/checkout` and the catalog (main session) were not touched either.
Production order when authorized: no patch; the code only, after Etapas 1-3 are in place (their patches first).

Lead's browser check (2026-12-08, integration branch): staff previewing "como aluno do MedHelp 60D" saw the edition of the
next turma ahead above the exam date and weeks of their OWN (past) turma ("Prova realizada", "Período encerrado"). Fixed:
`loadD60(userId, admin, { staffPreviewAs60d })` makes the schedule count back from the same next turma ahead for that preview
only; the regular 60D page and Meu Plano call it without the flag (rule unchanged). Test: "staff preview 'como aluno do MedHelp
60D'…" in `medhelp60-independente-etapa4.test.ts`. Browser round trip on the integrated branch: a Fórmula "Concluir leitura" ticked
`formula:<page>` in the current cycle and "Quero revisar" scheduled it at 3 days; finishing a MemoreCards theme ticked
`memore:<page>` and enrolled it at 3 days; the cronograma count went 8 → 9 of 227.

### MedHelp 60D independente — Etapa 5, revisão espaçada e sincronização das atividades — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 08/12 (Etapas 2 and 3 authorized, test environment only; nothing in production, nothing on sale without her specific go).
Branch `wt/60d-etapa5` (worktree `mhs-wt/60d-etapa5`), NOT merged, NOT on production. NO schema patch: the stage needed none, so
nothing was applied to any database by the builder (the scenario script runs on the local database inside one transaction that is
always rolled back).

What Etapa 5 is. For a student whose scope is `medhelp60` (a 60D-only enrollment, no open `completo` enrollment; staff previewing
as that student count too), the INITIAL completion of a Fórmula MedHelp page, or of a MemoreCards theme, ticks the matching
activity of the MedHelp 60D cronograma (`medhelp60_checks`, key `formula:<pageId>` / `memore:<Revalida Up pageId>`) in the
student's CURRENT cycle. It makes no difference whether the content was opened from the cronograma or from the index: the tick
follows the content, not the route.
- Write paths (the only two). Fórmula: `recordLessonCompletion` ("Concluir leitura", `actions/lesson-completions.ts`) — after its
  own upsert succeeds, and only when the viewer's scope is `medhelp60`, it runs `syncD60CompletionTick("formula", pageId)`.
  MemoreCards: `enrollMemorecardReread` (`actions/review.ts`, called by the study-mode pass over a theme) — right after the
  allow-list check and BEFORE the "re-read not due" early exit, so a pass that enrols nothing still ticks. Both call the sync
  through a lazy `await import(...)`, inside a `try/catch`: a regular or Revalida Plus student never loads the new code, and a
  failure of the tick never undoes or hides the completion (the student can still tick by hand).
- Review is told apart from the initial completion by the PATH, not by a flag: the spaced-review writers (`concludeFormulaReview`,
  `concludeMemorecardReview` in `review-mode.ts`, `completeFormulaReread`, `setFormulaReviewChoice`, `gradeReviewItem`,
  `actions/medhelp60.ts`) were NOT changed and never call the sync (a test pins this on the source and on behaviour). A spaced
  review never ticks and never resets the ladder.
- Logic. `lib/medhelp60/cronograma-sync.ts` is pure (no server imports): `d60SyncKey(kind, page)` builds the key from the page row
  (published; Fórmula = view `formula`, type `plain-content`, not the hub `formula-medhelp`; MemoreCards = view `revalida-up`) and
  is proven equal to the keys `buildCronograma` produces; `syncCompletionTick(ports, kind, pageId)` checks in order: valid id,
  scope `medhelp60` (otherwise nothing else is read), user, key from the page, the Etapa 2 review allow-list
  (`reviewItemAllowedForViewer`), the cycle, then the tick. It never throws. `lib/medhelp60/cronograma-sync-server.ts` wires the
  ports: scope from `getAccessScope()`, user from the user session, page from the admin client, cycle from `getD60Cycle(userId)`
  (the membership whose window is open now, else the last one; staff preview = cycle 0), tick = `upsert(..., { onConflict:
  "user_id,cycle_cohort_id,item_key", ignoreDuplicates: true })` i.e. `ON CONFLICT DO NOTHING`, which needs only the INSERT grant
  (`authenticated` has no UPDATE on `medhelp60_checks`) and cannot duplicate or fail under a double click or a race. Then
  `revalidatePath("/app/medhelp-60d")`.
- Security model: scope and cycle are decided on the server; the page id sent by the browser is checked against the page row and
  the allow-list, never trusted; the tick is written with the student's own session (RLS: own rows only); the key CHECK
  `^(formula|memore|sim|sim-correcao):[0-9]+$` stays as it was.
- History is never destroyed. Un-ticking by hand (existing behaviour) removes only the `medhelp60_checks` row: the
  `lesson_completions` row and the `review_schedule` row stay as they were. The activity can be ticked again by hand, or by a new
  non-review completion; the server accepts a repeated "Concluir leitura" and re-ticks.
- Regular and Revalida Plus students: no change, proven. Scope `full` (also a student holding both rights) and scope `none` never
  reach the sync: no cycle read, no admin client, no extra write (tests on the real actions with a fake database; scenario
  script on the real SQL; a Plus student who passed to the next edition keeps the tick of their first cycle exactly as it was).
- No new mandatory activities, no second algorithm, no second history: the cronograma is still 8 weeks, `lastDays.days === 4`,
  no 9th week, no "Reta final" section (a test pins it).

Section 5 verified, no real gap found, no code change needed for it. Pinned by tests: the Fórmula "Quero revisar" box is optional
and can be unmarked (unticked = suspended, the row and its history kept; ladder 3 → 7 → 14 → 30, never moved to the eve of the exam,
offered only while an exam is ahead); MemoreCards are enrolled automatically at 3/7/14/30 days capped at the eve of the exam; the
Simulado 100Q individual selection takes only WRONG questions and only of a Simulado 100Q, never the regular question bank;
AudioCards never enter the review (26 AudioCards pages, none allowed); counters, the nav badge, sessions and stats are computed
from the allowed rows only (Etapa 2); the recent flows (Revisão choice, re-read decks) are unchanged.

Proof: `scripts/60d-etapa5-cenarios.js` (local hosts only, ONE always-rolled-back transaction, test users prefixed `zz-60d-et5-`,
real SQL with RLS as the `authenticated` role and the student's JWT claims, the real TS modules for the decision, the cycle pick
and the ladders) 41/41; after the rollback 0 `zz-60d-et5-` users and 0 `zz5-` cohorts. It covers: the real data (191 Fórmula pages
and 34 MemoreCards themes all keyed and allow-listed; 26 AudioCards pages never); 60D-only Fórmula (tick once, no duplicate on a
repeat, review never ticks, untick keeps completion and review, re-tick on a new completion, manual tick); MemoreCards (tick plus
enrolment, early pass, ladder 3 → 7 → 14 → 29 for an exam 30 days out, untick and re-tick, eve cap for an exam in 3 days);
regular, Plus, `completo` + 60D and no-enrollment students (no tick); a 60D-only student before the opening (refused); the cycle
(the current one; the ended edition's ticks untouched); RLS refuses another user's tick and its deletion; the CHECK refuses bad
keys; the 30 existing students' ticks, completions and review rows identical before and after. Tests
`medhelp60-independente-etapa5.test.ts`: 33 (pure key rules, ports decision, the real actions on a fake database, review never
ticks, untick/re-tick, regular/Plus untouched, lazy-import source pins, cronograma shape, Section 5); three deliberate breakages
were caught (mutation check) and restored. Together with the ten related existing files (`medhelp60-ciclos`, `-cronograma`,
`-historico-atualizacoes`, `-independente-etapa1/2/3`, `memorecards-v2`, `review-remediation-and-reread`, `revisao-escolha-60d`,
`revisao-formula-modo-estudo-e-revisao`): 229 tests, 229 pass. One helper changed, backward-compatible:
`tests/helpers/fake-supabase.ts` (`upsert` honours `ignoreDuplicates`). The full suite was not run by the builder. `tsc`: no error
in the changed code (the 2 pre-existing errors in `clinact-sales-fundadora` and `payment-p1-fixes` tests).

Defaults decided and limits (for validation): (1) a Fórmula "new completion" has no button of its own — after "Concluir leitura"
the footer reads "Concluído"; the server re-ticks a repeated call, and the manual tick is the approved alternative; no UI change
was made because the page footer is outside this stage and a new button needs copy; (2) a study-mode MemoreCards pass on or after
the day that theme's re-read is due IS the spaced review ("uma revisão não conta como conclusão"): it climbs the ladder as before
and ticks nothing; the first pass, and an early pass after a manual untick, tick (lead's review of the builder's commit, which
ticked on a due pass too; test "a MemoreCards pass in study mode on the day its re-read is due IS the review"); (3) completions made before the student's current 60D-only enrollment do not
tick retroactively, only new ones; (4) a Fórmula page that is not `plain-content` never auto-ticks (none exists besides the hub);
(5) staff previewing as a 60D-only student also tick (cycle 0, or their own cycle). Etapa 4 (the 60D page, home, nav, availability
editor) and the public sales, catalog and checkout code were not touched.
Rollback = revert the code commit; there is nothing in the database to undo, and any ticks written meanwhile are ordinary student
data (the manual checklist writes the same rows).

### MedHelp 60D independente — Etapa 6, e-mails — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 08/12 (the 60D independente demand, test environment only; nothing in production, nothing on sale without her specific go).
Branch `wt/60d-etapa6` (worktree `mhs-wt/60d-etapa6`, from `wt/60d-integracao` 0a80b04, which carries Etapas 1 to 5), NOT merged, NOT
pushed, NOT on production. One schema patch, applied to the LOCAL database only: `schema-patch-60d-etapa6-emails.sql` (+ `-rollback.sql`).
No e-mail was ever sent by the builder: every test and scenario uses stand-in senders, the scenario script deletes `RESEND_API_KEY`
before anything loads, and every scenario recipient is `zz-60d-et6-*@cenario.test`.

What Etapa 6 is. The automatic e-mails of a student whose enrollment is the MedHelp 60D alone (`access_level = 'medhelp_60d'`):
eight admin-editable templates (`email_templates`, edited at /admin/email-templates, visual editor on) and the rules that choose
WHICH one goes out, to WHOM and WHEN. Pure decisions in `lib/medhelp60/emails.ts` (no server imports); readers, the daily runner and
the confirmation sender in `lib/medhelp60/emails-server.ts` (the client is an argument; the confirmation has an optional sender
seam for tests; the production default is `sendTemplateEmail`).

| kind | goes out | to |
|---|---|---|
| `60d-ind-presale` | payment confirmed BEFORE the opening, exam date official (`cohorts.date_confirmed`): "Acesso programado", the opening date | the buyer |
| `60d-ind-presale-tbc` | same, exam date NOT confirmed: "60 dias antes da prova", no date | the buyer |
| `60d-ind-open` | payment confirmed AFTER the opening: immediate access, the six resources, the access-end line | the buyer |
| `60d-ind-release` | the opening arrives: ONE "conteúdos disponíveis" per student and edition | a student who was waiting |
| `60d-ind-opening-update` | a student still WAITING: the official opening date changed (exam confirmed, postponed or moved up) | that student only |
| `60d-ind-opening-tbc` | a student still WAITING: the date is no longer confirmed (no date in the text) | that student only |
| `60d-ind-access-warning` | 7 days before the last day of access (exam day inclusive, or the administrative extension); only a firm date | the student |
| `60d-ind-access-ended` | the day after the last day, only if the access really ended; no button, no date | the student |

Rules (her section 5), as built. (1) The opening the e-mail speaks of is the one the content gate uses (`cohort_module_access.unlock_date`
for module 1 = `MEDHELP_60D_MODULE_ID`), so a buyer after a postponement gets "acesso programado" with the NEW date, never "available
now". (2) Release once: a buyer who waited is released when `unlock_date <= br_today()`; deduped by `email_log` UNIQUE
(user, `60d-ind-release`, cohortId); a missed cron day is caught up; a post-opening buyer never gets it (their confirmation was
the notice); a student with a recorded release (`module_access_releases`, written by the Etapa 1 trigger when an arrived unlock date
is moved into the future) never gets a second one. (3) Postponement: a student who already had access is told NOTHING (no
"blocked", no "new release", no update); a student still waiting is told once per real change. What a waiting student was last told
is kept in `email_log` itself (no new table): the confirmation writes `<cohortId>:1:<state>` under the pre-sale kind, each update
writes `<cohortId>:<seq+1>:<state>` under its own kind, state = `<day>|official` or `tbc`. A student with no record gets a SILENT
baseline row (`60d-ind-opening-baseline`), never a spurious e-mail. While the exam is unconfirmed the forecast is never printed and
a change of it is not news. (4) Access end = the later of `cohorts.test_date` and `access_extended_until`, the exam day inclusive,
the same rule as `viewer_access()`; the warning fires exactly 7 days before and only for a firm date (official exam, or an
extension); "ended" only after the last day, within 3 days of it, once per end day; neither goes to a student who holds ANOTHER valid
enrollment (checked with `membership_level_is_open()`, and any doubt or read error = "has one": never say "ended" on a doubt).
(5) Bells: `60d-ind-release`, `60d-ind-opening`, `60d-ind-access-warning`, `60d-ind-access-ended`, through the cron's own
`insertNotification` (existing icons only), so each has the same dedupe as every other bell.

Sender inventory (every code path that can e-mail a person; decision for a 60D-only student).
- Purchase confirmation, `lib/pagbank/finalize.ts`: CHANGED, one branch. An order whose product kind is `medhelp_60d` calls
  `sendMedhelp60Confirmation` (lazy import); every other order keeps the exact call it had (`sendPurchaseConfirmation({ to, name,
  cohortName: boughtName })`, source-pinned). The `purchase`/orderId claim, its release on a failed send and the order of the steps are
  untouched; a failed 60D send releases the claim too.
- Admin "resend welcome", `resendWelcomeEmail` (`actions/admin.ts`): CHANGED. A `medhelp_60d` enrollment gets its own confirmation
  (recording nothing); every other student gets the old call.
- Daily cron `api/cron/lifecycle-notifications`: [1/8] `60d-unlock` (regular "Memorecards… todos os recursos de reta final"):
  CHANGED, reads every member EXCEPT the 60D-only ones (`access_level IS NULL OR <> 'medhelp_60d'`, so every old recipient, a NULL
  row included, still gets it; the filter syntax was checked against the local PostgREST). [2/8] 7-day expiry and [3/8] expiry
  notice: unchanged (already `completoOnly`, Etapa 2). NEW [3b/8]: the 60D-only step above, with the cron's own `sendOne`.
  [4/8] weekly summary, [5/8] daily plan, [6/8] missed days, [7/8] milestones, [8/8] review due: unchanged (already `completo`
  only, Etapa 2: a 60D-only student has no Meu Plano).
- Lead drips (`lead-drip`, `lead-recovery`, `simulado-drip`, `flashcards-drip`): unchanged; they exclude anyone holding ANY
  `user_cohort_memberships` row, so a 60D-only buyer leaves the funnels at the purchase.
- In-app announcements by turma (`lib/announcements.ts`): unchanged (Etapa 2: only `completo`).
- Other mail that reaches a person regardless of product: support ticket replies and replies by an admin, admin alerts and the admin
  digest (to admins), launch alert (to admins), ClinAct subscription and confirmation e-mails (a separate product): unchanged.
- The member drawer's e-mail history names the nine new kinds (pt-BR and en), so none shows as a raw kind.

Regular and Revalida Plus: nothing changed, proven four ways. (a) Golden masters of the base commit in the test: the 44 existing
templates and the 52 existing sample values are byte-identical (sha256). (b) Source pins: the finalizer's non-60D call, the admin
resend's non-60D call, the cron's steps and filters, and the cron's reserve → send → release mechanics. (c) The runner only reads
`access_level = 'medhelp_60d'`: tests and the scenario script show regular, Plus (passed to the next edition) and no-level students
with 0 e-mail, 0 log row, 0 bell and byte-identical enrollments across 130 simulated days. (d) The scenario compares the 30 existing
students' enrollments, e-mail log rows, notifications and every other template before and after: identical.

Defaults decided (for Karina's validation). (1) The TEXTS are a proposal: she has not written them; they are not her words, and the
whole set is hers to approve or edit in the admin editor (the seed never overwrites an edited row). (2) The cron runs once a day at
08:00 BRT; the gate opens at 00:00 BRT of the opening day, so the release e-mail can arrive a few hours after the content opened. (3)
"Ended" is sent even if the exam date was never confirmed, because the database closes the access at `test_date` regardless; the text
carries no date. (4) A student with no record of what they were told is baselined silently the first run after the patch. (5) The
warning and "ended" are sent once per end day: an extension to a later day gives a new warning. (6) Subjects use a colon, not a dash,
because the product name already contains one.

Proof. `app/tests/medhelp60-independente-etapa6.test.ts`: 45 tests, 45 pass (kinds, variables, editor, drawer labels, seed patch ===
code defaults, rollback patch, rendered wording with no leftover tag and no date when unconfirmed, no full-preparation words and no
price, every decision matrix, the loader past the 1000-row cap, the other-enrollment check, the real runner on a fake database
for release once, post-opening buyer, postponement step by step, waiting-student changes, silent baseline, end of access with and
without extension, another enrollment, regular/Plus untouched, failure isolation, an unreadable log, the confirmation sender, the
golden masters and the source pins; mutation check: three deliberate breakages of the rules were caught, each in the expected tests,
and restored). One older assertion changed: `medhelp60-independente-etapa2.test.ts` ("lifecycle cron… the 60D-unlock step") now
expects `getCohortMembers(cohort.id, { exclude60dOnly: true })` instead of the unfiltered call. Related files (Etapas 1 to 6,
`payment-truth-and-relay`, `verificar-pagamento-pagbank`, `payment-p1-fixes`, `email-social-footer`, `br-date-and-engine`,
`notificacoes-pagina-inicial`, `cupons-lancamento-0512`, `clinact-black-friday`, `broadcast-access-link`): 312 tests, 312 pass.
Full suite (`npm test`): 1545 tests, 1539 pass, 6 fail, 0 skipped; the 6 are in `lancamento-0512.test.ts` and
`lancamento-0512-agendamento.test.ts` and fail with `Cannot find module '…\mhs-wt\60d-etapa6\node_modules\postgres'` (the worktree
has no root `node_modules`; the scripts they spawn exit 1 instead of 2): environmental, not related to this stage, not re-checked on
the base commit. `tsc --noEmit`: only the 2 pre-existing errors (`clinact-sales-fundadora`, `payment-p1-fixes` tests). One helper
extended, backward-compatible: `tests/helpers/fake-supabase.ts` (`range`, `unique`, `rpc`).
`scripts/60d-etapa6-cenarios.js` (local hosts only, ONE always-rolled-back transaction, a thin client over that transaction so the
app's own readers and runner run against the real tables, triggers and `viewer_access()` as the student): 56/56; after the rollback
0 test users, turmas, products and 60D log rows. It covers: the 8 database templates equal the code defaults and render; pre-sale
with the official date, pre-sale with the date to be confirmed, after the opening; a repeated confirmation records once; the
release once and never again; the real trigger moving the unlock date with the exam date; a waiting student told official →
official → to be confirmed → official; released students told nothing after a postponement (the database's own release records,
gate still open) and a new buyer waiting for the new date, released once at it; the 7-day warning, the exam day inclusive,
"ended" the day after, an extension (same day and later day), another valid enrollment; the code's open/closed equals the
database's for every end-of-access student; regular, Plus, no-level students untouched; the mixed-turma recipients of the regular
`60d-unlock` step. The models rendered with the real renderer and sample data are in
`parsed/60d-avulso-2026-12-08/etapa6-emails/` (8 files + an index), produced by `scripts/60d-etapa6-emails-html.js`.

Local database: the seed was applied twice (idempotent: 8 rows, sort 70 to 77, all active, `updated_by` empty) and the rollback was
rehearsed: removes the 8 untouched rows, keeps an admin-edited one and says so (NOTICE), and the seed re-applies. Not applied to
production; not to be applied before Karina approves the texts.

Rollback = revert the code commit, then run `schema-patch-60d-etapa6-emails-rollback.sql` (only if the seed was applied; a missing
row falls back to the code text, so a send never fails either way). It deletes the untouched `60d-ind-%` templates only
(`updated_by IS NULL`); an edited one stays and is reported. Known limitation: if an admin account that edited a template is deleted
later, its `updated_by` becomes NULL and the rollback would remove that template too. The e-mail log history and every student,
order and enrollment are never touched, and a student's rights do not depend on a template.

Not verified by the builder: a real send through Resend (the senders are stand-ins by design); the payment finalizer executed
end-to-end (its 60D branch is proven by source pins and by the confirmation function under test, not by running
`finalizePaidOrder`, which also fires the admin alert and the Meta event); the production cron schedule; the visual look of the
models in an e-mail client (HTML only).

### MedHelp 60D independente — Etapas 6 and 7 merged and validated together — TEST ENVIRONMENT ONLY (2026-12-08)

`wt/60d-etapa6` (merge c43dcaa) and `wt/60d-etapa7` (merge 086aeb7) merged into `wt/60d-integracao`, so that branch now carries Etapas 1 to 7.
NOT pushed, NOT on production. The Etapa 7 entry is in `commerce-and-fiscal.md`.
- `scripts/60d-integracao.ts`: section N (the 60D confirmation e-mail over the real purchase flow with a simulated payment: pre-sale →
  `60d-ind-presale*`, after the opening → `60d-ind-open`, a regular student and an upgraded student → `not_a_60d_enrollment`) and an
  upgrade check; 56/56 on the local database.
- Scenario scripts on the merged branch, local database and the rehearsal copy (port 56322, patches 1, 2, 3, 6 and 7 applied; stopped
  afterwards): Etapa 1 40/40, Etapa 2 58/58, Etapa 3 78/78, Etapa 5 41/41, Etapa 6 56/56, Etapa 7 85/85, identical on both.
  Full suite 1568/1568, 0 skipped (the 6 `lancamento-0512` failures seen in the Etapa 6 worktree were environmental: no root
  `node_modules` there). `tsc`: only the 2 known errors.
- Fixes found while taking the report prints: the admin audit log printed nested details as "[object Object]" (the upgrade's
  before/after); nested values are now JSON and long values wrap (a0a1b3b). The Etapa 7 demo data ticked two Fórmula hub pages
  that are not on the schedule; it now ticks the first two Fórmula items of `medhelp60_edition_items` (439dbf9).
- E-mail models rendered with a simulated edition (exam 14/03/2027, opening 13/01/2027), never the real 2027.1 dates (4b6145b).
- Reports for Karina: `parsed/60d-avulso-2026-12-08/MedHelp60D_Independente_Etapa6_Relatorio_08-12-2026` and `…Etapa7…` (docx +
  pdf, built by `build_relatorio_etapa6.py` / `build_relatorio_etapa7.py`; prints in `prints-etapa67/`). Two closed questions are open
  with her in the Etapa 7 report: billing_admin may upgrade (default no); an upgrade with its own paid order survives the refund of
  the 60D order (default yes).

### MedHelp 60D independente — production runbook, rehearsed on a fresh copy of production (2026-12-09)

Preparation only. Nothing ran on production except a read-only `pg_dump`. Applying these patches on production still waits for
Karina's explicit go.

- **Copy refreshed on 09/12 ~02:03Z** from a read-only `pg_dump` of production's `public` schema. Tables holding personal data were
  left out, so the copy has 0 orders and 0 `auth.users` rows, and the 19 foreign keys to `auth.users` are missing there. Full `supabase
  start` fails on this machine with ContainerCreateError ("failed to copy secret file"), so the copy runs with
  `npx --yes supabase@3.1.0 db start` from `mhs-rehearsal`. The dump was deleted and the copy stopped afterwards.
- **Order on production:** `schema-patch-60d-etapa1-acesso.sql` → `…etapa2-permissoes.sql` → `…etapa3-catalogo.sql` →
  `…etapa6-emails.sql` → `…etapa7-upgrade.sql`, each with `node scripts/run-sql.js <file>`. Apply the patches first and deploy the
  code afterwards, because the code expects the new columns and functions. Whether the code now on production runs cleanly on the
  patched schema has not been tested yet (see the last point). The general
  switch `medhelp60_independente_ativo` is created `false`, so nothing becomes visible until it is turned on.
- **Every patch and rollback now sets `SET LOCAL lock_timeout = '3s'`** right after `BEGIN`, as in the other recent patches. A patch
  that cannot get its lock fails and rolls back instead of queueing visitors' queries behind it; run it again a minute later.
- **Rehearsed timings and locks (each applied twice):**

  | Patch | 1st / 2nd run | Strong locks (AccessExclusive) |
  |---|---|---|
  | Etapa 1 | 10 / 6 ms | `user_cohort_memberships`, `cohort_module_access`, `module_access_releases` |
  | Etapa 2 | 32 / 31 ms | none (AccessShare only) |
  | Etapa 3 | 10 / 8 ms | `revalida_products` (read by the public store), `orders`, `user_cohort_memberships`, `cohort_module_access`, `revalida_campaigns`, `revalida_campaign_products` |
  | Etapa 6 | 3 / 2 ms | none (row locks on `email_templates`) |
  | Etapa 7 | 8 / 6 ms | `user_cohort_memberships`, `medhelp60_upgrades` |

  `cohorts` gets only ShareRowExclusive (foreign keys), which does not block reads; `pages` and `site_content` are not touched.
  Because Etapa 3 locks the store's product table for a few milliseconds, run the sequence at a quiet hour.
- **Scenarios on the fresh copy:** Etapa 1 40/40, Etapa 2 58/58, Etapa 3 78/78, Etapa 5 41/41, Etapa 6 56/56, Etapa 7 85/85.
- **Rollback, rehearsed in reverse order** 7 → 6 → 3 → 2 → 1 (34 / 2 / 8 / 4 / 5 ms), all OK. A schema dump after the rollbacks
  matches the production dump line for line, except the auth foreign keys the copy never had and one CHECK constraint printed with
  different parentheses by the newer `pg_dump`. The Etapa 6 rollback removes all 8 60D e-mail templates.
- **Never re-run an earlier patch after a later one.** Etapas 3 and 7 replace functions that Etapa 1 (and Etapa 3) also define;
  re-running the earlier file would silently put the older bodies back. Etapa 1 refuses on its own once 60D enrollments exist
  (its CHECK 2 requires every enrollment to be `completo`), Etapa 3 does not. Etapa 7 can be re-run.
- **Gap between the patches and the deploy.** `access_level` has no default; the code now on production writes admin-created
  enrollments without a product, so in that gap they get no level (= no access). Keep the gap short, and right after the deploy
  run `memberships_without_access_level()` read-only and fix any row it lists.
- **Independent review (09/12, read-only, money and access paths).** One P0, one P1 and four P2s; all fixed or handled here
  (bdbee9d):
  - P0: `finalize` writes the enrollment before it marks the order paid, and `medhelp60_purchase_block` counted that row as
    "already enrolled". A retry after a failed status flip, or a webhook racing the Pix poll, left a paid order pending and told
    the admins to refund a legitimate payment. The block now ignores the enrollment granted by the order being confirmed.
    A genuinely blocked 60D payment is recorded as paid and alerted once, like a duplicate payment, so it can be refunded
    from Financeiro (the refund route only accepts paid orders).
  - P1: an upgrade after a postponement re-locked the MedHelp 60D the student already had (the level change dropped the
    release, and the `completo` rule looked only at the unlock date). Etapa 7 §8 keeps releases on a level change and the
    `completo` branch of `user_has_module_access` / `viewer_access` honours a recorded release. Regular students have none.
    Still open with Karina: an upgraded student at a LATER postponement follows the full-preparation rule (re-locked until
    the new date), because releases are recorded only for `medhelp_60d` rows.
  - P2: the lock timeout (above), the re-run rule and the deploy gap (above); a genuinely blocked Pix payment pending forever
    (covered by the P0 fix).
  - Tests: integration 60/60 (5 new), Etapa 7 scenarios 91/91 (6 new, including the 6 replaced functions restored exactly by
    the rollback), suite 1568/1568.
- **Re-rehearsed on the copy after the fixes:** order 1 → 2 → 3 → 6 → 7 twice each (4–38 ms, same locks); scenarios Etapa 1
  40/40, 2 58/58, 3 78/78, 5 41/41, 6 55/55 (its REST check runs on local only), 7 91/91; rollbacks 7 → 6 → 3 → 2 → 1 OK.
  The copy is left without the 60D patches, like production, and stopped.
- **Setting up the copy for these scenarios.** A `public`-only dump leaves out three things the scenarios need, so they were
  added on the copy by hand: the `on_auth_user_created` trigger on `auth.users` (without it the cron e-mails find no
  profile), one `email_settings` row (taken from the local database; the table's data is excluded from the dump), and
  production's grants on `medhelp60_checks` (the dump has `--no-privileges`; production gives `authenticated` INSERT but not
  UPDATE, checked read-only on 09/12). A refresh of the copy must add them again.
- **Production code on the patched schema: tested (final audit, 09/12).** The regression scenarios for the existing features
  (turma deletion 19/19, Revalida Plus 31/31, regular 60D update 18/18, catalog 7/10) give identical results on the copy
  without the patches, on the patched copy with the code now on production (main), and on the patched copy with the branch
  code. So the patches can go first and the deploy right after, and the code can be rolled back without undoing the database.
  The catalog script dates from 25/11: its 3 failures expect the store to read the turmas and accept a published product
  without a price, which the 04/12 launch changed; they are the same before and after the patches.
- **Reversal once 60D enrollments exist (Karina 2026-12-09, msg 1a25bc53b8659812, section 5 — binding).** The rehearsed
  rollback (patches 8 → 1 and the previous code) may be used only while no MedHelp 60D independente order or enrollment
  that gives access exists. After that, never return to code older than the 60D access and security foundation (Etapas
  1–2): production's old code sends 60D-only students to /loja on every route (no leak, but the purchased content is
  lost). The strategy is then: suspend new sales if needed (manual "Suspender a venda" or the general switch); keep every
  acquired right, order, payment, enrollment and history; keep the access foundation; fix forward without removing what
  the students bought.
- **Etapa 8 changed after this rehearsal (09/12 afternoon):** it now also adds two columns to `revalida_products`
  (brief ACCESS EXCLUSIVE on the store's product table; on `cohorts` only ShareRowExclusive on the first run, which does
  not block reads). Re-rehearsed on the copy on 09/12 ~17:55Z (refreshed from production at 17:32Z, plus the MedVoice
  Outros data change): order 1 → 2 → 3 → 6 → 7 → 8 twice each, 2–31 ms per patch (Etapa 8 6 ms); rollback 8 → 1 OK
  (2–39 ms). After the rollback the `public` schema matches the pre-patch dump except line endings in restored function
  bodies (the rollback files are CRLF) and two function grants: the dump (`--no-privileges`) had left
  `admin_upgrade_membership_to_plus` and `revoke_membership_for_order` executable by anon/authenticated, and the rollback
  revokes them, which is what production has (checked read-only). Copy left without the 60D patches and stopped.

### MedHelp 60D independente — final integrated audit of Etapas 1–7 (Karina 2026-12-09, test environment only)

Karina's message 1a258bde0b802005 (09/12 02:59Z) authorised the final integrated audit, the six resource texts of the
60D sales page and a check of the mobile WhatsApp button. Nothing was published; production was only read.

- **Sales page (9f2efb8).** The six "O que está incluído" descriptions word for word. On a 375 px phone the WhatsApp button
  covered "Acesso imediato após a confirmação do pagamento."; `WhatsAppButton` takes an optional `avoidSelector`, passed only
  by the 60D page, so the button fades away while it would sit on the price card. Every other page renders it as before.
  Her quick edits to the regular page's 60D section were checked read-only on production; no patch writes `site_content`.
- **Fixes found by the audit (no rule changed):**
  - `acd53ef`: the 'acesso encerrado' e-mail no longer says the access ran until the exam day (wrong after an extension).
  - `51f9f00`: a member who bought the 60D could not be deleted. `ON DELETE SET NULL` on `orders.user_id` hit
    `orders_medhelp60_guard` (MEDHELP60_ORDER_REWRITE); the guard now lets that exact change through.
  - `51f9f00`: two different 60D orders of the same student confirmed at the same instant left the second one paid with no
    alert. `finalize` now raises one `payment_problem` / `duplicate_payment` alert naming the order to refund (60D only; the
    same race for regular turmas is pre-existing and recorded as a separate item).
  - `5162230`: before the opening, a page outside the 60D said "ainda não está aberto". `requirePageAccess` sends
    `?fora=aguarde` only for pages in the 60D scope (`medhelp60PageInScope`) and `?fora=1` ("não faz parte") otherwise.
- **Results.**
  - Local: Etapa 1 40/40, 2 58/58, 3 79/79, 5 41/41, 6 58/58 (E11, E12 new), 7 129/129 (section R new).
  - Copy: the same counts, except Etapa 6 at 57/57 (its REST check runs on local only).
  - Integration: 73/73. P1–P6 are new: true concurrency, a late payment after the upgrade, the order snapshot, scenario 2
    through the real loaders, an unconfirmed date, and RLS tried directly as the student.
  - Suite: 1570/1570.
- **Prints:** `parsed/60d-avulso-2026-12-08/prints-auditoria-final/`. They show the student before the opening (a01–a04),
  after it (b01–b09 on desktop, c01–c04 on mobile) and the admin e-mail editor (d01). The sales-page prints are in
  `prints-vendas-v3/`.
- **Report:** `MedHelp60D_Independente_Auditoria_Final_Etapas_1-7_09-12-2026` (.docx and .pdf, 14 sections), built by
  `build_auditoria_final.py`. Reply draft r1509699694714021886.
- **Open with Karina, each as a closed question with a default:**
  - A (default Sim): a postponement with no new date keeps 60D-only access open until the new official date or the
    extension, with an admin alert.
  - B (default Não): no 9th e-mail for students already released.
  - C (default Sim): end warnings are suppressed only when another enrollment keeps the 60D itself open.
  - D (default Sim): a Revalida Plus order is refused as the upgrade payment; legacy orders with no product stay accepted.
  - E (default Sim): an upgraded student follows the full-preparation rule at a later postponement.
  - The home countdown fix (31de341, wt/home-contagem).

### MedHelp 60D independente — Etapa 8 (decisions 1–6), final commercial texts, reversal safety (Karina 2026-12-09, test environment only)

Karina's message 1a25903f45fa196f (09/12 04:15Z) answered decisions A–F of the final audit and authorized, in the test
environment only, the decisions and the final commercial texts. Nothing was published. Report:
`MedHelp60D_Independente_Relatorio_Complementar_Final_09-12-2026` (docx + pdf, parsed/60d-avulso-2026-12-08).

- **Decision 1 (Sim) — exam postponed without a new official date** (`schema-patch-60d-etapa8-decisoes.sql` + exact
  rollback, b3dd80f / f620a68). 60D independente only:
  - `medhelp60_module_open` = a recorded release, or (`date_confirmed` AND opening day reached). **Consequence: the 60D
    independente opens automatically only when the edition's exam date is ticked as confirmed in Turmas.**
  - `medhelp60_membership_is_open`: no end while the date is not official; then the new exam day (inclusive) or the
    extension. `viewer_access` gives no end day in that state, so no end warning or 'ended' e-mail goes out.
  - Trigger on `cohorts` (true → false) records a release (reason `exam_date_unconfirmed`) for 60D rows already open.
  - The Etapa 1 unlock-move trigger no longer releases while the date is unofficial, nor in the statement that makes it
    official again (a one-statement mark, cleared by a statement trigger).
  - Admin bell `medhelp60_without_official_exam_date()` (super_admin, support_admin).
  - The store says "Acesso programado." and hides the campaign's end date without an official date (126bb67).
  - The triggers are created only when missing, so the patch takes no ACCESS EXCLUSIVE lock on `cohorts`.
- **Decision 2 (Não):** no 9th e-mail.
- **Decision 3 (Sim):** end warnings are suppressed only by another open enrollment of the SAME edition
  (`emails-server.ts`). With one enrollment per edition this means they always go.
- **Decision 4 (Sim):** the upgrade refuses a Revalida Plus order (`UPGRADE_ORDER_PLUS`) and an order not identified as
  the full preparation of the same edition (`UPGRADE_ORDER_UNIDENTIFIED`); a legacy order without product passes only
  with a 'revalida' snapshot and the same edition. No financial rule.
- **Decision 5 (asked, not implemented):** an upgraded student who opened normally is re-locked by a later
  postponement that moves the opening ahead (proved in the Etapa 8 scenarios). Recommended: also record releases for
  upgraded students from a 60D order. Sent as question 1, default Sim.
- **Decision 6:** the home countdown fix (31de341) is merged into the package (fa4a7b3), not published on its own.
  `relatorio/page.tsx` has the same instant-based count; sent as question 2.
- **Commercial texts (sections 3, 4):** built by a Sonnet agent on wt/60d-comercial (828cde0, e86c911, f6d3304), merged
  in 04d7d74.
  - Price lines come only from the product, the campaign and PagBank's stored answer.
  - "Investimento" is the public label of the regular moment; it is a code default and not admin-editable.
  - The end line reads "Condição especial até dd/mm/aaaa." (last valid day).
  - The 60D product is always read as 'parcelado'.
- **Catalog script (section 7):** checks 2, 4 and 5 replaced by checks of the current rules. Results: local 86/86 (the
  current and the candidate catalog patch files); copy 28/28 both without and with the 60D patches. The count depends
  on the number of products.
- **Reversal safety (section 8)** — `scripts/60d-reversao-codigo-antigo.js`, 19 member routes probed per student:
  - Production's code (main b0ae56e) on the fully patched DB: 60D-only students are sent to /loja on every route. No
    leak, but the purchased content is lost.
  - Old code is therefore NOT safe after 60D enrollments exist. Confirmed strategy: suspend sales, keep rights and
    structures, fix forward.
  - Deleted accounts (Etapa 8 scenarios): order kept with user NULL, refundable, the enrollment is not recreated. Two
    fixes:
    - b8c8e0e: Financeiro left NULL user ids out of the profiles lookup. A NULL in `in` failed the whole batch of 200
      and blanked buyers' e-mails; production has 9 such orders (refunded internal tests).
    - f620a68: the Etapa 7 refund audit row hit `admin_audit_log_target_user_id_fkey` for a deleted upgraded student.
  - Financeiro early publication is sent as question 3.
- **Rehearsal on the copy:** order 1 → 2 → 3 → 6 → 7 → 8, twice each, 2–36 ms per patch. Scenarios: Etapa 1 40, 2 58,
  3 79, 5 41, 6 58, 7 129 and 8 47, all passing. Rollback 8 → 1 OK; the copy was left like production and stopped.
  - The copy lacks `user_cohort_memberships_user_id_fkey` (dump artifact; production has it). It was added NOT VALID on
    the copy; a refresh must add it again.
- **Local results:** the same scenario counts (Etapa 6 59); integration 73/73; suite 1593/1593; tsc shows only the 2
  known errors.
- **Prints:** `prints-vendas-final` (3 moments × desktop/mobile). Local `installment_quotes` for 89700 and 109700 were
  seeded only for the prints and removed after.

### MedHelp 60D independente — upgrade releases, report countdown, no sale without an official date (Karina 2026-12-09, test environment only)

Karina's message 1a25bc53b8659812 (09/12) answered the three questions of the Etapa 8 report (1 Sim, 2 Sim, 3 Sim with
a separate authorization), approved the sales page for good (texts and layout frozen as presented; "Investimento" stays
a fixed label, no admin field for it), approved the reversal strategy and asked whether new 60D sales stop by themselves
when the exam date stops being official. Nothing was published; production was only read. Records:
`MedHelp60D_Independente_Registro_Complementar_09-12-2026` and `Financeiro_Correcao_Isolada_Procedimento_09-12-2026`
(docx + pdf, parsed/60d-avulso-2026-12-08).

- **Question 1 (Sim) — upgraded students keep a legitimately released 60D** (`schema-patch-60d-etapa8-decisoes.sql`,
  b68c336). New `medhelp60_independente_row(user, cohort, level)`: a `medhelp_60d` row, or a `completo` row with an
  ACTIVE `medhelp60_upgrades` row for the same student and edition. Both release triggers (exam date unticked, opening
  moved ahead) use it instead of `access_level = 'medhelp_60d'`, under the same conditions, so a release is recorded only
  for a 60D that was already open. Regular students and Revalida Plus are untouched (the general fix for the regular 60D
  stays a separate demand). Scenarios P1-A…P1-I: upgrade after the opening + official postponement, + unticked date;
  upgrade before the opening (no early release); postponement before the upgrade; undo (release and extension kept);
  60D order refunded with a paid upgrade order (kept); 60D order refunded alone (removed); upgrade order refunded (back
  to 60D, kept); Revalida Plus student (unchanged); `completo` without an active upgrade (no release).
- **Question 2 (Sim) — performance report countdown** (405d355). `relatorio/page.tsx` now uses `examCountdown()` from
  `lib/exam-countdown.ts`, the same count as the home and Meu Plano (Brasília calendar). Presentation only. Tests:
  21h00 / 22h30 / 23h59:59 BRT → 30, 00h00 → 29, exam day 0, never negative, no official date → nothing shown, date
  change recounted.
- **Question 3 (Sim, separate authorization) — Financeiro alone.** Branch `wt/financeiro-isolado` (132bdd5, worktree
  `mhs-wt/financeiro-isolado`, from main b0ae56e): only `admin/billing/page.tsx` and its test, the same file content as
  b8c8e0e in the package. No migration (`orders.customer_email` exists on production since the member-deletion patch).
  tsc: the 2 known errors only; suite 1,326 pass, 0 fail, 1 skipped. Read-only check of production on 09/12 17:27Z:
  9 orders with `user_id` NULL, all refunded internal tests, all with `customer_email`; nothing deleted. Publication
  waits for Karina's separate authorization.
- **Section 4 — sales without an official exam date.** Before: they did NOT stop by themselves (`toSaleProduct` and
  `medhelp60_product_sellable` ignored `date_confirmed`; the page showed "Acesso programado"); only the manual
  "Suspender a venda" or the general switch stopped them. Now (b68c336, test environment):
  - Database: `medhelp60_product_sellable` also requires the first edition's `date_confirmed`, so `orders_medhelp60_guard`
    refuses a new 60D order (`MEDHELP60_NOT_FOR_SALE`), including the direct checkout and charge routes.
  - App: `toSaleProduct` returns nothing for a 60D product without an official date (store card hidden, `/medhelp-60d`
    404, checkout and charge route refuse); the admin catalog preview still shows it.
  - Unticking the date withdraws the sale authorization of that edition's 60D products (new columns
    `revalida_products.sales_suspended_reason = 'exam_date_unconfirmed'`, `sales_suspended_at`), with an
    `admin_audit_log` row `medhelp60_sales_auto_suspend`. So sales never come back by themselves: a new official date in
    Turmas plus "Autorizar a venda" by a super_admin with Karina's authorization (the action refuses `NO_OFFICIAL_DATE`).
  - Admin: bell item (super_admin, billing_admin) from `medhelp60_sales_suspended_no_official_date()`, and an amber line on
    the product card with the resumption rule.
  - Kept: enrolled students and their releases, a pending order created before the suspension (confirmed with its
    amount), campaigns (not moved; an ended campaign is never reactivated), every other commercial rule.
  - Visual state: only the 404 of `/medhelp-60d` (same as the manual suspension); prints `prints-suspensao/s01` (desktop)
    and `s02` (mobile).
- **PagBank cents (section 3).** No value or rounding rule changed. How PagBank spreads the 3 cents over the real
  instalments is checked in the definitive PagBank validation. Store, sales page and checkout keep one source (product,
  campaign, PagBank's stored answer).
- **Reversal (section 5):** recorded as binding in the production runbook above.
- **Results (local):** Etapa 1 40/40, 2 58/58, 3 79/79, 5 41/41, 6 59/59, 7 129/129 (the Plus check now marks the date
  official before authorizing), 8 82/82 (36 new); integration 75/75 (P5 rewritten for the official-date rule);
  regressions turma deletion 20/20, Revalida Plus 31/31, regular 60D update 18/18, catalog 86/86; suite 1602/1602; tsc
  only the 2 known errors.
- **Results (copy, 09/12 ~17:55Z, see the runbook bullet above):** Etapa 1 40/40, 2 58/58, 3 79/79, 5 41/41, 6 58/58
  (its REST check is local only), 7 129/129, 8 82/82. Regressions identical without the patches, with the patches and
  main's code, and with the patches and the branch: turma deletion 19/19, Revalida Plus 31/31, regular 60D update
  18/18, catalog 28/28 (branch script; the copy has no accounts, so it stops after scenario 28, as before) and 7/10
  (main's script, the same 3 known failures). Integration, suite and tsc run on local only. Before the runs the copy got
  the manual additions again: `on_auth_user_created`, the `email_settings` row, production's grants on
  `medhelp60_checks` (authenticated DELETE/INSERT/SELECT, anon none; checked read-only) and the NOT VALID
  `user_cohort_memberships_user_id_fkey`.

### 2026-12-09 — Meu Plano → activity → "Concluir e voltar ao Meu Plano"; MedVoice opens the scheduled lesson — PUBLISHED 23:49Z

Karina's e-mail 09/12/2026 20h23 BRT ("URGENTE — Correções na navegação do Meu Plano e registro de conclusão do
MedVoice", message 1a25d1ebf5b57900) authorized fixing and publishing at once after integrated tests. Commit `a109e71`
(code only, no database change), pushed 23:49Z with Justin's OK; Vercel success 23:51Z; logs 0 error / 0 5xx after it.
- **Cause, MedVoice (her items 3+4):** the plan linked `<page>#section-<lessonId>`; the lesson page selects its lesson
  with `?s=`, so the page's FIRST lesson opened (her plan: Ética Médica e Medicina Legal → Atenção ao Idoso played).
  Production read-only: her Ética lesson had no record; Atenção ao Idoso was completed in July. Now `lessonHref()` =
  `?s=<id>`. Completion rule unchanged: 95% of the audio → `mhs:lesson-complete` → `lesson_completions` upsert with
  `ignoreDuplicates` (a replay keeps the first record); opening the page records nothing.
- **Plan context:** `lib/study-plan/plan-context.ts`. Meu Plano's activity rows (`today-list.tsx`, only they) add
  `?plano=<scheduled units>` (questions / cards; 1 for a lesson). The content route parses it (`parsePlanParam`) and
  passes it to the renderers; without it every page is exactly as before (Estudar, hubs, search).
- **Questões:** the set is ordered for a plan visit — not answered, then last answer wrong, then the rest
  (`orderForPlanVisit`, never for simulados); strip "N de M questões programadas respondidas"; at M the plan box
  (`PlanDoneBox`, `components/content/plan-session.tsx`) replaces "Próxima questão", with "Continuar respondendo além da
  programação" apart. Going back waits for the answer's POST.
- **Flashcards:** counted on each card's FIRST answer (`answerPlan().recordAttempt`, the plan's own rule; the "De novo"
  repeat never counts); plan view at M, "Continuar estudando além da programação" resumes (repeats included). SM-2,
  the four buttons, intervals and history untouched. Going back waits for the queued writes.
- **MedVoice:** `PlanLessonPanel` only for the lesson named by `?s=` with `plano`; listens to the player's event (never
  fires it); no "contínuo" auto-advance away from the scheduled lesson; list links (`?s=`) drop `plano`.
- **Revalida Up:** plan strip; once concluded by its own rule, the plan box. Not shown on a Revisão-session visit.
Tests: `plano-navegacao-retorno` (9); `plano-cobertura` and `revisao-ajustes-finais` updated for `?s=` / the extra prop.
Integrated rehearsal on LOCAL (zz-plano-poucas, zz-plano-muitas), desktop + 375 px, her 8 steps; evidence in
`parsed/meu-plano-navegacao-2026-12-09/ensaio/`. Ledger P59 (no pedagogical impact), doc B v30. The MedHelp 60D
candidate was re-based on it (`ebf872c`, suite 1615/1615).

### 2026-12-10 — MedHelp 60D independente: TECHNICAL publication on production (hidden, no commercial activation)

Karina's e-mail 09/12/2026 16h44 BRT (message 1a25c567d900bc4e) authorized the technical publication, product hidden
and without commercial activation, conditional on hosting monitoring and the pre-checks, "em horário de pouco
movimento, conforme as verificações de atividade da plataforma". Justin asked to run it at once on 09/12 ~21h BRT.
- **Activity check (read-only):** in the 2 hours before, the only activity was one admin account (Karina's own tests);
  no member activity, no order; one open session (that admin).
- **Pre-check:** `publicacao-tecnica/checks/prod-pre.json` (3 profiles, 2 memberships, 9 refunded test orders, no 60D
  structure, no 60D order/enrollment). Candidate `ebf872c` = prod `a109e71` + the 60D work (contains the Financeiro fix
  `30963ed` and the Meu Plano fix `a109e71`); suite 1615/1615, tsc clean.
- **Backup:** `pg_dump -Fc` of the 14 tables in `backup-tables.txt` →
  `parsed/60d-avulso-2026-12-08/publicacao-tecnica/backup/pre-60d-20261209T2359Z.dump` (14 TABLE DATA entries).
- **Patches, in the rehearsed order, one transaction each, `lock_timeout 3s`, no failure or retry (~00:00Z):**
  `schema-patch-60d-etapa1-acesso`, `-etapa2-permissoes`, `-etapa3-catalogo`, `-etapa6-emails`, `-etapa7-upgrade`,
  `-etapa8-decisoes`. Local DB already had them.
- **Code:** `git push origin ebf872c:main` 00:00:28Z (fast-forward from `a109e71`); Vercel success 00:01:58Z.
- **Post-check:** `checks/prod-post.json` + `prod-post.diff.json`: every business table hash identical except
  `email_templates` 35→43 (+8 60D templates) and `site_settings` 11→12 (`medhelp60_independente_ativo` = false); the
  35 + 11 pre-existing rows compared one by one against the backup: 0 changed. Orders, memberships, roles, cron,
  progress counts unchanged; `memberships_without_access_level()` 0; 60D products 0; e-mails sent since publication 0.
- **Pages:** /, /revalida, /loja, the 4 checkouts, /clinact, /login 200; /app, /app/plano, /admin → login;
  /medhelp-60d 404; /previa/medhelp-60d → login; `/checkout?cohort=medhelp-60d` → /loja. Vercel logs since the
  deploy: 0 errors, 0 5xx.
- **Rollback (only while no 60D order/enrollment exists):** code → Vercel rollback to `a109e71`; data → the etapa
  rollback files 8→1. After the commercial launch there is no return to a version before the access foundation
  (Karina, item 10). Never restore the backup wholesale over legitimate movement.
- Still pending before commercial activation: Karina's item 11 list (e-mail texts and provider validation, PagBank
  installments/rounding/payments/notifications, 7 Simulados 100Q, other announced materials, edital, exam date, her
  specific authorization); upgrade financial rules stay undefined.

### 2026-12-10 — Revisão: MedHelp 60D items only while the 60D is open for the viewer — PUBLISHED 00:37Z (1fe0cff)

Karina's e-mail 09/12/2026 21h21 BRT ("URGENTE — Possível falha de permissões na Revisão — Revalida 2027.1", message
1a25d53fb4f47b5e): in "Visualizando como membro · Revalida 2027.1" the Revisão listed "Reler memorecards" (19) and
"Reler Fórmula MedHelp" (1). She authorized the fix and immediate publication if a real permission failure was found.
- **Cause:** the Revisão lists, counters, session and nav badge read the signed-in account's own `review_schedule` rows
  and never asked whether the 60D is open for the viewer. View-as changes the page gates (`get60dAccess`), not the
  rows (Karina's admin account studied the 60D). Production (read-only): only the two super_admin accounts had 60D
  review rows. Real-student edge case (rows exist while the 60D is closed — date moved later, moved between turmas):
  titles listed (links blocked by the page gates) and the "Revisar hoje" session SERVED a Simulado 100Q question.
- **Fix:** `lib/review/d60-review-gate.ts` (`d60ClosedForViewer` = `!get60dAccess().unlocked`, the same answer the 60D
  pages use; `hiddenD60QuestionRows` = the viewer's rows of questions on content_module 1 pages). `lib/review/queries.ts`:
  while closed, MemoreCards/Fórmula re-read lists are empty; counters, session ("due", "wrong", "weak"), Pontos fracos
  and the badge leave out MemoreCards, Fórmula and 60D questions. Rows never changed or deleted; with the 60D open
  everything is exactly as before. The 60D-only allow-list path is unchanged.
- Tests: `revisao-60d-fechado` (5); `medhelp60-ciclos` and `flashcards-anki-fase2` badge assertion updated.
  Local rehearsal (zz-revisao-2027-1@local.test, member 2027.1; dev@local.test in view-as 2027.1), before/after, 60D
  closed and opened, 375 px: evidence `parsed/revisao-permissoes-2026-12-10/ensaio/`. Ledger P60 (no pedagogical
  impact), doc B v31.
- Not changed (admin-only, closed question to Karina): in view-as, a direct URL to a 60D content page still opens for
  staff (`requireActiveMembership` staff bypass); a real student is refused.

### 2026-12-10 — View-as follows the previewed turma's 60D permissions; Revisão tip without "Reler memorecards" while the 60D is closed — PUBLISHED 01:32Z (ab6856a)

Karina's e-mail 09/12/2026 22h17 BRT (reply in the same thread, message 1a25d8705e5e21e1): P60 approved; items 1 and 2
authorized for publication after test-env validation; items 3–5 (access history) are an investigation and proposal only,
nothing built.
- **Item 1 — view-as is faithful to the turma:** `lib/viewas-server.ts` (`getStaffViewAs`, staff-gated like every other
  reader; `staffPreviewingCohort`). In `requireActiveMembership` the staff bypass no longer applies to content_module 1
  while the staff member previews a turma (`cohort:<slug>`) whose 60D is closed (`get60dAccess`): a direct URL lands on
  `/app/acesso-encerrado?motivo=modulo-bloqueado`, the same as a student. `mayPreviewDrafts()` hides drafts while
  previewing a turma (`[specialty]/[slug]` and `revisao/sessao`). "Sair" restores full admin access at once. The
  "admin", "unlocked" and "medhelp60" view-as modes are unchanged.
- **Item 2 — tip:** `Tip.bodyWhen60dClosed` + `tipBody()` in `lib/onboarding/tips.ts`; the Revisão coachmark and the
  /app/comecar guide pick the variant while the 60D is closed for the viewer. Text = Karina's sentence without the
  "Reler memorecards" clause; editable inline through site_content `onboarding.revisao.body_60d_bloqueado`
  (`schema-patch-revisao-dica-60d-2026-12-10.sql`, guarded insert, applied local + prod; rollback file alongside).
- Tests: `viewas-fiel-e-dica-revisao` (5). Suite 1618 pass (6 = the worktree-only lancamento-0512 env failures).
  Local rehearsal with a common account, admin normal mode and admin in view-as 2027.1 (direct URLs, Fórmula hub,
  Revisão session, drafts, 60D closed and released, 375 px and desktop): `parsed/revisao-permissoes-2026-12-10/ensaio-viewas/`.
  Ledger P61 (no pedagogical impact), doc B v32. Rollback: Vercel → `1fe0cff`; the site_content row may stay (same text
  as the code fallback).
- **Items 3–5 (investigation, read-only):** no page-view or blocked-attempt record exists. What is stored with a date:
  `quiz_attempts` (each answer), `flashcard_attempts`, `lesson_completions` (Concluir), `lesson_progress` (MedVoice audio
  position, latest only), `quiz_runs` (latest start per page), `medhelp60_checks`, `medhelp60_simulado_results`,
  `review_schedule` (latest review only), `module_access_releases`. The admin members list shows only "last activity"
  (`get_last_activity_per_user` = latest answer or completion) and the drawer shows aggregate counts. Vercel request
  logs carry path/time/status without user identity (about 10 days visible on 10/12). View-as acts under the admin's own
  account. Production on 10/12: every 60D usage record belongs to the two super_admin accounts. Proposal sent to Karina
  (new `access_events` table: opened/blocked/completed, viewer kind, no IP; admin drawer timeline + 60D panel;
  12-month retention).
- **Access history = POSTPONED PROPOSAL, NOT AUTHORIZED (Karina 09/12/2026 23h13 BRT, message 1a25db9f493bc253).** She
  declined development for now (storage, infrastructure, performance and maintenance cost; stability first while sales
  start). Do not build, implement or publish it, and make no database, infrastructure or admin-panel change for it. Keep
  the existing activity, completion and progress records and the P60/P61 access blocks as they are. It is NOT a pending
  technical task; it may be re-evaluated only when she asks, once real students use the platform.
- **Access history = DEFINITIVELY REJECTED (Karina 16/12/2026, message `1a280b8ed535ca44`).** "Decidi definitivamente
  não implementar essa funcionalidade." It is removed from future projects and pending items, and is not to be developed
  or included in the platform's scope. The existing pedagogical tracking, study history, progress and Revisão
  mechanisms are kept as they are.

### 2026-12-15 — Revisão: Resumo indicated by pedagogical relevance; 60D Fórmula matching no longer uses Resumo links — PUBLISHED

- Karina 15/12 (msg `1a27746febf5f7fa`). Full entry, counts and checks: `content-and-editorial.md`, "Material links to
  Meu Plano topics (80 links)". Revisão order: question indication → topic indication → first-linked Resumo → Revalida
  Up → single-topic section fallback (`lib/review/queries.ts`). 60D: `matchFormulaPages` matches by topic slug or the
  `-revalida-up` / `-quiz` stems plus `FORMULA_STEM_ALIASES` (now with `torchs`); unmatched Fórmula pages still appear.
  Meu Plano scenarios 123/123 with the 80 links; no duplicate activities.
