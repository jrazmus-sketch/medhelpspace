# Content and editorial record

> Moved here word for word from `CLAUDE.md` on 2026-12-05, so that the always-loaded file stays short. Nothing below was reworded. The only new lines are this note, the headings marked "(heading added)", and any other blockquote that starts with "Note added".
>
> **What is here:** Karina's content deliveries and editorial rules: Questões, Revalida Up, Resumos, Flashcards, AudioCards, MedVoice, MemoreCards, topic names and order, the question archive, and audio handling.
>
> **When to read it:** before any content import, card or lesson change, rename, reorder or audio upload. The entries record what is held waiting for her, what must not be touched, and the checks each import script runs.
>
> **Adding to it:** put a new dated entry in the same style as the ones here (what changed, who decided it and when, commit, patch file, tests). `CLAUDE.md` gets a line only for a rule every session must follow.

## Decisions locked in: content and editorial (heading added)

- **Revalida Up: 5 GI topics re-filed Gastro → Cirurgia Geral (2026-09-13, prod + local)**:
  Câncer Colorretal, Câncer de Esôfago, Hemorragia Digestiva, Pancreatite, Tumor de Pâncreas
  (ids 90061, 90063, 90126, 90164, 90212). Karina's first ask in "Revalida Up Update"; same
  pattern as the two earlier move patches. Patch: `schema-patch-move-gastro-cirurgia-revalida-up.sql`.
  **Her v2 rewrite is LIVE on prod + local (2026-09-13 evening): 195 topics, 862 insights**
  (190 docx + 5 follow-up .md she sent for the topics missing from the first batch), imported
  by `scripts/import-revalida-up-v2.js` — UPDATE in place keyed by slug (165 `topic_content`
  study-plan links CASCADE on delete, so never delete+reinsert), 5 slug renames on the existing
  rows (incl. SUS back to the no-"e" spelling), explicit RETIRE list (now empty), titles
  normalised to "… Revalida Up", specialty from the FOLDER with `SPECIALTY_OVERRIDES` for what
  she stated in writing. Rollback snapshots: `parsed/revalida-up-rollback-2026-09-13-{prod,local}.sql`
  (gitignored). Karina confirmed in writing (2026-09-13): Oftalmo/Otorrino/Urologia stay in
  Outros and Chagas in Infectologia — the file headers were wrong; the FOLDER is authoritative.

- **Karina's September content — LIVE on prod + local (2026-09-22)**. Questões Revalida
  (2020 → 2026.1): 200 topics / 975 q via `scripts/apply-questoes-v2.js` — her rule: **never
  delete a live question** (what came replaces IN PLACE by "Questão N · Revalida YYYY", new is
  added, what did not come stays). Figures via `scripts/import-questoes-images-v2.js`, which only
  fills an EMPTY `media_url` and keeps a reviewed `TABLE_PICTURES` list: a picture of a lab table
  she also TYPED (`.quiz-table`) is never shown next to it — extend that list, by eye, whenever a
  delivery adds typed tables. Mini simulados: 125 / 3,125 q via `scripts/apply-mini-simulados.js`
  (full rewrite in place by slug+position, batched, advisory-lock guard); the 5 Emergência mini
  simulados were DELETED at her request and their hub unpublished (it parents 4 legacy drafts).
  Rollbacks: `scripts/rollback-questoes-v2.sql`, `scripts/rollback-mini-simulados.sql` (both
  restore from `*_bk_questoes_20260920` / `*_bk_minisim_20260922`). Still open: the annulled
  questions she fixed on Drive (fresh download → re-parse → re-run, both re-run safe).

- **Resumos Narrativos v2 — LIVE on prod + local (2026-10-05, `0acdb6d`)**. Karina's "Atualização
  resumos narrativos" (217 `.md.docx`, "excluir e substituir todos") via `scripts/import-resumos-v2.js`
  (generator → `parsed/resumos-v2-import.sql`). UPDATE in place, never delete: renamed files map onto
  the LIVE slug (`MATCH`) because Questões remediation (`lib/review/remediation.ts`) finds a resumo
  by `<question-slug>-resumos`; only 3 `RENAMES` where the NEW slug is the one it wants. 16 new
  topics, first **Outros** hub (`outros-resumos`, cards clustered oftalmo → otorrino → urologia),
  8 retired to draft (explicit `RETIRE`), every Resumos hub's cards rebuilt from the delivery.
  **Outros has AREA hubs (Karina 2026-10-06, "igual ao Revalida Up", `ca53274`)**: Resumos → Outros →
  `oftalmologia-` / `otorrinolaringologia-` / `urologia-resumos` → resumos. An area hub is a
  blurb-nav-hub of the same view + specialty whose `parent_id` is the specialty's hub;
  `lib/hub-nesting.ts topLevelHubs()` keeps it out of every hub list (accordion, specialty page,
  `findSpecialtyHub`) and `findAreaHub()` adds the area crumb. `AREAS` in the importer drives it.
  **2026-10-06 (`2fc8064`)**: Meningites only in Infectologia (Karina) — `SKIP_FILES` + RETIRE.
  Bradi/Taquiarritmias carry 8 ECG figures each: `FILE_REPLACEMENTS` reads her newer .docx, pictures
  go through `scripts/prepare-resumo-images.py --upload` (1400 px lossless WebP on Bunny,
  `images/resumos/v1/…`, manifest `parsed/resumos-images.json`) and render as `figure.resumo-figure`
  (phone: readable 680 px strip that scrolls inside its frame + tap to open; sm+: fills the column).
  216 resumos live.
  Specialty = FOLDER (moved: piloro + invaginação → Pediatria, febre reumática → Pediatria,
  neuroblastoma → Pediatria). Meningites came twice (Infecto + Neuro, different texts) → second
  page `meningites-neurologia-resumos`. Scene titles are `<h3>` (TOC on xl), Word Heading 4 /
  sub-headings → `<h4>`, Word lists → `<ol>/<ul>`. **CSS gotcha fixed:** `p:has(> br:only-child)`
  hid every paragraph with exactly ONE `<br>` (1,922 in this delivery) — never reintroduce it.
  Rollback: `node scripts/snapshot-resumos.js <db>` BEFORE apply → `parsed/resumos-rollback-2026-10-05-{local,prod}.sql`
  (gitignored; rollback tested exact on local).

- **Single source Flashcards × AudioCards — LIVE on prod + local (Karina authorized 2026-11-14).**
  `flashcard_groups` holds each group and its DIRECT AudioCard link (`audiocard_lesson_id`, never matched by
  title again); every AudioCard transcript (`lessons.body_html` on `<spec>-audiocards`) is GENERATED from its
  cards by trigger — a direct write to it is REFUSED (`audiocard_transcript_generated`): edit the Flashcards.
  Every card change is logged (`flashcard_item_changes`, type editorial/clinica/nao_esclarecida, author).
  **No audio is ever suspended automatically** — the admin panel only warns; Karina decides
  (`confirm_audiocard_changes`, `set_audiocard_suspension`). Reorganizations move a group with
  `move_flashcard_group()` (same ids, AudioCard follows). Patches: `schema-patch-single-source-cards.sql` +
  `schema-patch-single-source-change-log.sql` (each with `-rollback.sql`); pre-switch backup
  `*_bk_ss_20261114` + `lessons_audiocards_bk_single_source`.

- **MemoreCards v2 — LIVE (2026-09-22, `33d7024`), stays in MedHelp 60D.** Replaces the legacy
  `*-memorecards` pages (those URLs now redirect). Image cards in `memorecard_items`, keyed to the
  **Revalida Up topic page** (`view='revalida-up'`) — Revalida Up's topic list IS the structure; a
  theme without cards shows "Em breve" and is skipped by the sequence. `/app/memorecards` +
  `/app/memorecards/[specialty]`; the 60D check (`get60dAccess`) runs before any card is read.
  Content: `scripts/prepare-memorecards.py` → `scripts/import-memorecards.js --upload` then `--apply`
  (replaces only delivered themes; bump the Bunny path version on a re-delivery). Sequence rules in
  `lib/memorecards-shared.ts`. Patch: `schema-patch-memorecards-v2.sql`.

- **Fase 2 — Karina's definitive Flashcards + AudioCards + recordings — PARTLY LIVE prod + local (2026-11-18).**
  `scripts/apply-fase2-2026-11-18.js` (`--db <url>` | `--prod`, `--apply`; one transaction, deck + group NAME lookups, 15
  checks; without `--apply` it runs and rolls back) + `scripts/rollback-fase2-2026-11-18.sql` (exact restore from
  `*_bk_fase2`, proven on the rehearsal copy). Inputs in gitignored `parsed/fase2/` (delivery.json, audio-urls.json).
  LIVE: 16 themes rewritten in place through `import-cards-single-source.js` (468 cards, same ids) with their recordings
  (Bunny `AudioCards-Audio/v3/<spec>/<slug>-A.mp3` — a NEW folder per delivery, so no cached old file plays); "Ortopedia" =
  the old group "Trauma e Infecções Musculoesqueléticas" renamed (Outros), "Artrite Infecciosa" archived, both topics open
  Ortopedia; Espondiloartrites new in Reumatologia + Meu Plano link; cards a definitive file no longer has (Urologia 31–55,
  Cirurgia Pediátrica 29–30) MOVED to archive groups in `retirados-*` decks (never deleted, Revisão rows suspended); old
  `artrite-infecciosa-revalida-up` unpublished; Urologia Revalida Up via `scripts/import-revalida-up-fase2.js`.
  **HELD, untouched, waiting for Karina:** (1) the NINE groups whose cards 1–2 are in the frozen free deck
  (`free_flashcard_deck` stores card IDS — a rewrite in place changes the free deck): Perioperatório, Assistência Pré-Natal
  (also came without a recording), Doenças Hepatobiliares, Anticoncepção, Ética Médica e Medicina Legal, Assistência Clínica ao
  Parto, Diarreia e Desidratação, Sangramento Uterino Anormal, Hérnia; (2) the new recordings of Triagem Neonatal and
  Cardiopatia Congênita — they say "ecocardiograma nas 24 horas seguintes" where the published Teste do Coraçãozinho card says
  "antes da alta"; (3) Anemia Falciforme (her order: touch nothing). **Before any card import, check the free deck** — the
  script's first check is "free deck identical". Narration check = Whisper `.srt` per recording + `audiocards-asr-check.js
  --srt-dir`. **Never `SET default_transaction_read_only` on the pooler connection** (transaction pooling: it sticks to the
  server connection and the next client's write fails) — use `sql.begin('read only', …)`.

- **Fase 2b + MedVoice of Cirurgia Geral / Emergência / Ginecologia — LIVE prod + local (Karina 2026-11-18 19h19).**
  Everything the Fase 2 bullet above lists as HELD is now published (`df2c914`, `scripts/apply-fase2b-2026-11-18.js`, 17
  checks): the nine free-deck themes (she authorized it — **the free deck keeps THE SAME 50 card ids, selection and order;
  its 17 cards of those themes only got the new texts; never recalculate it by ranking**), Assistência Pré-Natal and Anemia
  Falciforme (Flashcards + AudioCards + recording; their Revalida Up pages are now "Assistência Pré-Natal Revalida Up" and
  "Doença Falciforme Revalida Up", same pages), Triagem Neonatal card 7 = "nas 24 horas seguintes" + the two Teste do
  Coraçãozinho recordings. Reações Transfusionais stays questions-only; Sepse Neonatal card 17 unchanged.
  **MedVoice (her item 8, live 2026-11-19 00h24 BRT):** `scripts/apply-medvoice-2026-11-18.js` (`--db`/`--prod`, `--apply`,
  `--report`; 10 checks; rollback `scripts/rollback-medvoice-2026-11-18.sql` from `lessons_bk_medvoice_20261118`). 47 lessons
  UPDATED IN PLACE by page + title (same ids — `lesson_completions` / `lesson_progress` cascade and Meu Plano links point at
  the lesson id) + 2 NEW lessons: the old "Diverticulite" and "Hérnia" each held two scripts under one recording, so
  "Diverticulite Complicada" and "Hérnia Estrangulada" are now their own lessons right after the parent; **since 19/11
  (her 01h08 e-mail) they ARE in Meu Plano as ADDITIONAL lessons of the topics Diverticulite / Hérnias** — a second
  `topic_content` medvoice link each (`schema-patch-medvoice-aulas-adicionais.sql`, by page + title). **A topic may have
  several MedVoice links**: derive.ts schedules each as its own audio (link-id order, main first; the card names the
  lesson only when there are several) and the topic concludes only when all are heard.
  **Obstetrícia (same e-mail):** `scripts/apply-medvoice-obstetricia-2026-11-19.js` (14 of 16 lessons in place, Bunny
  `MedVoice-Audio/v2/obstetricia/`; rollback `scripts/rollback-medvoice-obstetricia-2026-11-19.sql` from
  `lessons_bk_medvoice_obst_20261119`). **All 16 Obstetrícia lessons are definitive since 20/11** (`scripts/apply-medvoice-obstetricia-2026-11-20.js`, her 00h12 e-mail: "Prematuridade" re-recorded — 01:46 now matches the script — and the missing "Sífilis E Gestação" recording; Bunny `MedVoice-Audio/v3/obstetricia/` because v2 holds the superseded Prematuridade; rollback `scripts/rollback-medvoice-obstetricia-2026-11-20.sql`; its check proves each of the 16 has its definitive script + recording). Narration check tip: the script spells numbers ("trinta e sete") and Whisper writes digits ("37") — merge "tens e units" before comparing or the match % looks 10 points low. Recordings on Bunny `MedVoice-Audio/v2/<spec>/<stem>-m.mp3` (a NEW folder, as
  with AudioCards v3); durations by ffprobe into `audio_duration_seconds`. Inputs in gitignored `parsed/medvoice-2026-11-18/`.
  **Pediatria (Karina 23–24/11, LIVE prod + local 2026-11-24):** `scripts/apply-medvoice-pediatria-2026-11-23.js` — all 25 lessons in place
  (Cardiopatias Congênitas, lesson 437, included; Maus-tratos and Neuroblastoma now have audio), Bunny `MedVoice-Audio/v2/pediatria/`,
  rollback `scripts/rollback-medvoice-pediatria-2026-11-23.sql` from `lessons_bk_medvoice_ped_20261123`. Bunny over IPv6 is unreachable
  from this machine: upload/verify with `curl -4`.
  **Endocrinologia + Dermatologia (Karina 28/11, LIVE prod + local 2026-11-28):** `scripts/apply-medvoice-endo-dermato-2026-11-28.js` — 6 + 6 lessons in place,
  Bunny `MedVoice-Audio/v2/{endocrinologia,dermatologia}/`, rollback `scripts/rollback-medvoice-endo-dermato-2026-11-28.sql` (backups `lessons_bk_` +
  `topic_content_bk_medvoice_endo_dermato_20261128`). Four lessons had been published under a title that was not their subject; she approved
  the fix (same ids): "Hiperparatiroidismo Primário" (topic Doencas das Paratireoides), "Esporotricose" (Micoses), "Farmacodermias"
  (Farmacodermias), "Melanoma" (Melanoma). **No MedVoice for Doenças das Adrenais or Neoplasias em Dermatologia — her order, do not create one.**
  Ledger P46 (doc B v18 goes out with the 186-question publication).
  **Cardiologia + Saúde Coletiva (Karina 27–28/11, LIVE prod + local 2026-11-28):** `scripts/apply-medvoice-sc-cardio-2026-11-27.js` — 8 + 8 lessons in place
  (same ids and titles, no link moved), Bunny `MedVoice-Audio/v2/{cardiologia,saude-coletiva}/`, rollback `scripts/rollback-medvoice-sc-cardio-2026-11-27.sql`
  from `lessons_bk_medvoice_sc_cardio_20261127`. Ledger P47. The LOCAL database had no MedVoice "Atenção ao Idoso" (prod lesson 1626): added there
  as lesson 1738 — **lesson ids differ between the databases, always find a lesson by page + title**.
  **Gastro + Hemato + Infecto + Nefro (Karina 03/12, LIVE prod + local 2026-12-04 ~02h55 BRT):** `scripts/apply-medvoice-gihn-2026-12-03.js` — 22 lessons in place
  (4+8+7+3), Bunny `MedVoice-Audio/v2/<spec>/`, rollback `scripts/rollback-medvoice-gihn-2026-12-03.sql` from `lessons_bk_medvoice_gihn_20261203` (also deletes
  the archive page when empty). **Infecto "Toxoplasmose" RETIRED** (her order; content lives in Obstetrícia + Pediatria TORCH): the same lesson MOVED to the
  DRAFT page `retirados-infectologia-medvoice` — never republish it. **"Doenças Inflamatórias Intestinais" HELD on the old version** (`HELD` in the script):
  the recording had an extra sentence not in the script; her corrected recording (Bunny `MedVoice-Audio/v3/gastroenterologia/`) went live 04/12 via
  `scripts/apply-medvoice-dii-2026-12-04.js` (rollback `scripts/rollback-medvoice-dii-2026-12-04.sql`) — all 23 definitive. Ledger P51 + P52, doc B v22.
  The MedVoice of the remaining specialties is untouched and still the old set. Narration check = Whisper `.srt` per recording
  against the script; **a stretch Whisper "does not hear" is usually a transcription gap** (a cue far longer than its text):
  cut that stretch with ffmpeg and transcribe the clip alone before calling it a difference (all 8 such stretches were in the
  recordings). **Whisper (CPU) + a simulation + `next dev` + Chrome at once locked the machine — run them one at a time.**
  **Neuro + Pneumo + Psiq + Reumato (Karina 07/12 12h14 BRT, pre-authorized; LIVE prod 2026-12-07 20:24Z, local same day):**
  `scripts/apply-medvoice-npprr-2026-12-07.js` (`--db <url>` | `--prod`, `--apply`, `--report`) — the four pages hold EXACTLY the delivered set
  (7 + 8 + 6 + 5 = 26): 22 updated in place, **4 CREATED** (Crise de Asma, Derrame Parapneumônico e Empiema, Artrite Reumatoide, Espondiloartrites)
  with positions shifted through negatives to keep alphabetical order, each linked once in `topic_content` (Asma, Derrame Pleural, Artrite
  Reumatoide, Espondiloartrites). **Reumato "Artrite Infecciosa" + "Osteoartrite" RETIRED** to the DRAFT page `retirados-reumatologia-medvoice`
  (never republish); Artrite Infecciosa's Meu Plano link removed. Bunny `MedVoice-Audio/v2/<spec>/`. 22 in-transaction checks, all OK.
  Rollback `scripts/rollback-medvoice-npprr-2026-12-07.sql` from `lessons_bk_` + `topic_content_bk_medvoice_npprr_20261207` (tested exact
  locally; re-inserts the link with `OVERRIDING SYSTEM VALUE`, `topic_content.id` is an identity column). All 26 recordings checked against
  the scripts (14 flagged stretches re-transcribed as clips: all present). Ledger P54, doc B v25.
  **Final naming/link audit + sheet-4 package (Karina 07/12 23:11Z audit request, read-only; her answer 08/12 01:09Z authorized
  publication; LIVE prod 2026-12-08 01:27Z, commit 3a1779c; local NOT updated — its ids differ and its content is stale):**
  the sheet-4 rename package she authorized on 30/11 had never been published (dropped during the launch). It was revalidated
  (211/211 rows still at their surveyed names), rehearsed on a fresh prod copy (56322; apply → rollback byte-identical) and applied:
  `schema-patch-titulos-aba4-2026-11-30.sql`, with the Revalida Up internal heading (`lib/revalida-up-heading.ts`,
  test `revalida-up-titulo-interno.test.ts`). Then `schema-patch-medvoice-nomes-vinculos-2026-12-07.sql` (+rollback): old-set titles
  464/466/477 and 457 → topic name; 7 unlinked lessons (482, 516, 554, 568, 571, 587, 593) get the topic name and a direct
  `topic_content` link (MedVoice links 155 → 162); stored `lesson_title` copies of Dermatologia links 245/250/253 fixed; 8 checks.
  `plano-cenarios.ts` on the copy: 123/123. **IVAS (lesson 579) NOT linked** (her answer 5: no link to Otite, no new topic without
  her OK): no IVAS topic or Questões section exists; the official IVAS questions are classified under Otite (Outros), Laringite Viral
  (Crupe) and Faringoamigdalite Estreptocócica; the Pediatria Resumo "IVAS: Resfriado, Sinusite e Otite" is also unlinked.
  **Trauma Osteomielite / Trauma Raquimedular** still sit on the Cirurgia Geral MedVoice page although the 11/11 reorganization moved
  their questions, Flashcards and AudioCards to Outros (topic 129) and Neurologia (topic 123) — proposal sent to her, not moved.
  Ledger P55, doc B v26. Lesson: a survey that finds MedVoice only through existing links misses unlinked lessons — start from `lessons`.
- **IVAS topic + Trauma Raquimedular move (Karina 2026-12-08 02:44Z, same thread; LIVE prod 2026-12-08 03:01Z; local NOT updated):**
  `schema-patch-ivas-trm-2026-12-08.sql` (+rollback). New Pediatria topic "Infecções das Vias Aéreas Superiores (IVAS)" (prod id 273,
  slug `infeccoes-das-vias-aereas-superiores`, no questions, incidence 0 by trigger, no tier, `source_page_id` NULL) linked to MedVoice
  lesson 579 and Resumo page 6365. **Her exception to the navigation-name rule:** both materials KEEP the descriptive title
  "IVAS – Resfriado, Sinusite e Otite"; no Otite/Laringite/Faringoamigdalite question moved. Lesson 531 Trauma Raquimedular moved
  cirurgia-geral-medvoice (3654, pos 25) → neurologia-medvoice (3640, pos 8 = last, alphabetical); link 502 page_id follows; other
  positions not rewritten (gap at 25 on CG). 11 checks; programmable topics 238 → 239; MedVoice links 163. Copy rehearsal: apply →
  rollback identical, plano-cenarios 123/123 with 239. **Decided, not built:** MedVoice › Outros will have four sets (Oftalmologia,
  Otorrinolaringologia, Ortopedia, Urologia) when her new scripts/recordings arrive; Osteomielite (530) then moves to Outros › Ortopedia
  keeping its id. Until then it stays on Cirurgia Geral, no empty public page, no new lessons for those areas. Ledger P56, doc B v27.
- **MedVoice › Outros (Karina 2026-12-09 16:01Z, thread 1a25b8a5dd0a266c; LIVE prod 2026-12-09 ~17:55Z and local; DONE):**
  her delivery is ONE script + ONE recording per area. The Ortopedia file IS the Osteomielite e Infecções Osteoarticulares lesson
  ("Tema de hoje: Osteomielite e Infecções Osteoarticulares"), so per her item 2 lesson 530 moved cirurgia-geral-medvoice →
  ortopedia-medvoice with the SAME id and its script/recording/length replaced in place (no copy on CG; CG positions not rewritten).
  Oftalmologia, Otorrinolaringologia and Urologia are NEW lessons titled with the area name (prod ids 1685, 1686, 1687). Nothing retired
  (no old Outros MedVoice existed). Structure, like Questões/Resumos of Outros: `outros-medvoice` (blurb-nav-hub on the MedVoice track,
  parent = MedVoice hub, specialty Outros) with 4 cards → `oftalmologia-` / `ortopedia-` / `otorrinolaringologia-` / `urologia-medvoice`
  (text-lesson, MedVoice track, parent = outros-medvoice). **Code needed first** (commit 3ac307e, pushed and deployed 17:42Z): a
  track page nested in another track page of the same specialty is skipped by the track hub (keeps the accordion), the specialty
  page, `findSpecialtyHub` and the leaf breadcrumb (`topLevelHubs`; test `medvoice-outros-aninhado.test.ts`). Meu Plano: link 493
  (Osteomielite) keeps id/topic/lesson, only `page_id` follows; the 3 area lessons have NO per-topic link (each covers several
  topics; one link per topic would schedule the same recording per topic — same as AudioCards de Outros). MedVoice links 163.
  `scripts/apply-medvoice-outros-2026-12-09.js` (18 in-transaction checks) + `scripts/rollback-medvoice-outros-2026-12-09.sql`
  (backups `lessons_bk_`/`topic_content_bk_medvoice_outros_20261209`); Bunny `MedVoice-Audio/v2/outros/`. Checks: Whisper script ×
  audio 96.8–98.5% heard, no gaps (6 "Tchau!" after the end of Urologia = Whisper hallucination past the file end); fresh copy
  rehearsal apply → rollback identical (only `updated_at` of 530 re-stamped), plano-cenarios 123/123 before and after; verify-live
  4/4 byte-identical. Local DB: 530's title/link label aligned to prod first, then applied. Ledger P58, doc B v29.
- **Urologia Revalida Up 7 → 18 insights (Karina 2026-12-08 12:12Z; LIVE prod 13:37Z, local also updated):** P1 (06/11) left the
  page with 18 insights; the Fase 2 file of 18/11 (`urologia-revalida-up.md.docx`, 7 insights) replaced it in P35 — a content
  regression from her own file, not a rendering bug. Her new definitive file imported in place with
  `scripts/import-revalida-up-fase2.js` (`REVALIDA_FASE2_TAG=uro20261208` → `parsed/revalida-up-uro20261208-import.sql` +rollback,
  backups `*_bk_uro20261208_ru`); text identical to the file character by character; copy rehearsal apply → rollback identical;
  checked at 375 px and 1440 px (Slides "Tema 1 de 18", Ver tudo 18 h3 + 18 PADRÃO). Ledger P57 + correction of P35, doc B v28.
  Lesson: when a delivery REPLACES a Revalida Up, compare the insight count with the live page and say so before publishing.
  **Meu Plano (same commit):** a topic that has ONLY MedVoice keeps its place in the count in every phase, and one whose
  audio does not fit before the last 60 days shows as "não previsto até a prova" (forecast and simulation use one rule);
  a lesson with `lessons.audio_unavailable` (Pediatria: Maus-tratos…, Neuroblastoma — 404, not recovered, her order) is
  never scheduled as an audio activity (`schema-patch-medvoice-audio-unavailable.sql`). Ledger v14 (P36–P40).

- **DPOC conforme o GOLD 2027 — LIVE prod + local (Karina 24/11, published 2026-11-25).** `scripts/apply-dpoc-gold2027-2026-11-24.js`
  (`--db`/`--prod`, `--apply`, `--report`; 24 checks; rollback `scripts/rollback-dpoc-gold2027-2026-11-24.sql` from `*_bk_dpoc_20261124`,
  proven exact on the rehearsal copy). ONE delivery = Revalida Up `dpoc-revalida-up` + Resumo `dpoc-resumos` (same page and lesson) +
  Flashcards group DPOC (28 cards in place; old card 29 MOVED to the draft deck `retirados-pneumologia-flashcards`) + AudioCard
  (generated transcript, recording on Bunny `AudioCards-Audio/v4/pneumologia/`). Inputs in gitignored `parsed/dpoc-gold2027-2026-11-24/`
  (`tools/build.js` reuses `convert` of import-revalida-up-v2.js and import-resumos-v2.js for ONE file). **Her order: the MedVoice lesson
  "Dpoc" and `dpoc-formula` stay as they are** (Pneumologia MedVoice round / MedHelp 60D reformulation); no question or comment touched.
  Ledger/B v17 (P44 Pediatria MedVoice, P45 DPOC). The legacy WP page "Termos e Condições" (id 24) is a DRAFT since 2026-11-25
  (`schema-patch-unpublish-legacy-termos-e-condicoes.sql`); the official page is `/termos`.

- **Fase 1 — Karina's 27 question decisions + 24 definitive Revalida Up — LIVE prod + local (2026-11-18).**
  `schema-patch-fase1-2026-11-17.sql` (+ `-rollback.sql`), run AFTER the generated `parsed/revalida-up-fase1-import.sql`
  (`scripts/import-revalida-up-fase1.js`; rollback order is the reverse). 17 records moved to another section (slot by
  edition/number, residents keep their order), 9 redundant copies UNPUBLISHED — a copy is never deleted: it goes to the
  draft page `questoes-copias-despublicadas` (same ids). **The Revisão does not look at the page status**, so history of
  an unpublished copy goes to the kept copy, or its Revisão row is `suspended`; same for cards of an archived group.
  Primary topic of the 27 originals set + `aprovado`; incidence/bands only via the P20 triggers. Topic 201 renamed
  "Saúde do Trabalhador"; new section + topic Hematologia › `reacoes-transfusionais` (questions only); new topic Outros ›
  `corpo-estranho-nasal` (section Otorrinolaringologia). **Archived, kept:** Microangiopatias Trombóticas (section, Revalida
  Up, Flashcards + AudioCard, topic out of Meu Plano), Ventilação Mecânica and Delirium (Revalida Up, Flashcards +
  AudioCard) on `retirados-<specialty>-flashcards/-audiocards`; Demências had none. Revalida Up: the FILE NAME picks the
  live page (id, address and specialty kept), the title comes from the file header; "Ortopedia" reuses the old "Trauma e
  Infecções Musculoesqueléticas" page (now `ortopedia-revalida-up`, Outros); Espondiloartrites is new. Fase 2 = her
  Flashcards/AudioCards/recordings, imported together per group. Ledger v12 (P26–P30).

- **186 official questions — LIVE on prod (Karina 28/11, published 2026-11-28): 1,100 of 1,100 originals registered.**
  `scripts/apply-questoes-186-2026-11-28.js` (`--db`/`--prod`, `--apply`, `--report`; 20 checks; rollback
  `scripts/rollback-questoes-186-2026-11-28.sql` from `*_bk_q186_20261128` — refuses once any of the 186 was answered). 186 questions
  (42 annulled, 5 tables, 5 figures on Bunny `images/quizzes/<spec>/<page>-q-<n>-<ed>.png`) inserted at their chronological slot,
  19 new topics (each with its Questões section + hub card + Meu Plano quiz link), 2 transfers (2023.1 Q93 → Pediatria ›
  Reanimação Cardiopulmonar Pediátrica; 2024.2 Q55 → Pneumologia › Tabagismo), section `doencas-pulmonares-intersticiais`
  republished. Inputs/tools in gitignored `parsed/questoes-186-2026-11-28/` (parse2.py → build_import.py → import.json).
  **Her rules:** no published text of a question ever says "preliminar" (build guard); an annulled question shows "Anulada" + the
  pedagogically closest option, never an Inep key (2024.2 Q3 = C by her decision); no material is created for a new topic.
  **The LOCAL database is stale for questions and was NOT updated** (the script refuses to run there). Ledger P48, doc B v18.

- **Topic lists in alphabetical order — presentation layer ONLY — LIVE (Karina 2026-11-29, `e809461`, code only).**
  `lib/topic-order.ts` (pure): pt-BR collator, accents and capitals ignored, numbers numeric; `isAlphabeticalHubView` =
  hub views `hub` / `quiz` / `resumos` / `formula` (their cards are topics, or the areas inside Outros); `sortTopics`,
  `sortTopicsByArea` (a row is filed under its area, or its own name), `nextTopic`. Applied when the list is SHOWN in
  `blurb-nav-hub-renderer` (cards), `lib/page-siblings` ("Próximo tópico" = the next card of the same alphabetical list),
  `flashcard-renderer` (groups of a deck; the `?grupo=` slugs are still assigned in the STORED order so no address moves)
  and `text-lesson-renderer` (only MedVoice / AudioCards pages — `isTranscript`; a narrative's sections keep their sequence).
  **Never rewrite `nav_items.position`, `flashcard_items.group_position` or `lessons.position` to "fix" an order** — the
  free Flashcards deck, the imports and the admin read them; a new or renamed topic takes its place by itself. The mini
  simulados hubs (`view = simulados`), Simulados 100Q, Revalida Up, MemoreCards and the 60D schedule keep their own order.
  Dragging hub cards in the admin no longer changes these lists. Tests: `app/tests/ordem-alfabetica-temas.test.ts`.

- **Editorial name corrections — LIVE prod + local (Karina 2026-11-29, published 30/11, `cc6e7ec`, ledger P50).** Sheets 1, 2,
  3, 5, 6 of the title survey (`parsed/titulos-2026-11-29/`, generator `gen_patch.py`): 29 topic names, 16 hub cards, 232
  page titles ("… Fórmula", "… MedVoice", "Flashcards"), 54 MedVoice lesson titles, 1 Flashcards group. NAMES ONLY, found by
  natural key; nothing depends on a display name (plan links are by group id / lesson id; a group rename is carried by
  the database to its cards, AudioCard title and plan link; `flashcard_theme_topics.group_label` must be updated by hand;
  `pages.search_tsv` is generated from the title). Her conditions: "Úlceras Genitais - IST" keeps its separator; the card
  "Icterícia e Hiperbilirrubinemias" × page "Síndrome de Gilbert" untouched until she answers; **sheet 4 (same topic under
  different names across resources) NOT authorized — she wants a 3-group survey and a new proposal first, no merge,
  transfer or rename.** Patch: `schema-patch-titulos-2026-11-29.sql` (+ rollback from `*_bk_titulos_20261129`).

- **Fórmula MedHelp will be REPLACED IN FULL** by a definitive version Karina is preparing (her 29/11 e-mail): keep it as it
  is until her files + specific authorization; its present composition is not definitive for the MedHelp 60D. She will
  finish every 60D update before the 60D opens for a turma and change nothing during the 60 days.

- **Answered questions are never deleted + the 60D result is recorded per cycle (Karina 2026-11-27) — LIVE prod + local (2026-11-27, `f7af353`, patch `schema-patch-questoes-arquivo-historico-60d.sql`).** She updates the MedHelp 60D between a Plus student's two cycles. (1) Removing a
  question goes ONLY through `archive_or_delete_quiz_questions(ids)` (the admin quiz editor calls it): answered → moved WITH
  its answers to the draft page `questoes-arquivadas` (`archived_from_page_id`, `archived_at`, Revisão row suspended);
  unanswered → deleted. Triggers refuse any other delete of an answered question AND of a page with answers
  (`QUESTION_HAS_ANSWERS`; a page delete reaches `quiz_attempts.page_id` before the question trigger, hence the page guard;
  escape hatch `SET LOCAL app.allow_answered_question_delete = 'on'`). Deleting a student still works. (2)
  `medhelp60_simulado_results` = the student's Simulado 100Q result per cycle, written by `/api/quiz-attempt` at each answer
  (`medhelp60_record_simulado_result`) and NEVER recalculated; "Registro do MedHelp 60D anterior" reads only it
  (`recordedSimulados`). A simulado left with NO question (whole replacement) closes its open results (`frozen_at` →
  "(versão anterior)") and the new version starts its own row. A MemoreCards theme left without cards is not offered as a
  re-read. Proof: `node scripts/medhelp60-atualizacao-cenarios.js [--prod]` (18 scenarios, rolled back). Rollback file returns
  archived questions to their page. Tests: `app/tests/medhelp60-historico-atualizacoes.test.ts`.

- **Editorial rule, PERMANENT (Karina 2026-11-30, msg 1a22dddf0b48b785):** the NAVIGATION name of a material (hub card, page title,
  group label) is the main topic of the pedagogical classification (`topics.name`), so the student finds the same theme in every
  resource. Questões / Revalida Up / Flashcards / AudioCards follow what the exam asked and grow with it; Resumos / MedVoice / Fórmula
  are wider — the present scope of a material never narrows or changes the theme name. INTERNAL titles may stay specific. Apply it to
  every future import. No subtitles on Questões pages (a specific title can give the answer away). Old-set MedVoice titles and Fórmula
  wait for her definitive versions. A Flashcards group is never renamed while that would break its `?grupo=` address.

## Audio handling

- `audio_url` is nullable on lessons. Adding audio later is one UPDATE.
- New admin UI must support:
  - Per-lesson upload (one-off additions)
  - Bulk folder upload with filename-to-lesson matching (initial bulk add)
- Audio coverage dashboard: show % of lessons with audio per specialty.

### MedVoice audio — populated

Bunny CDN structure — two-tier:
- Original 7 specialties: `MedVoice-Audio/{specialty-slug}-feito/{title-slug}-m.mp3`
- 10 newer specialties: `MedVoice-Audio/clinica-medica-feito/{short-folder}/{title-slug}-m.mp3`
  - Folder names: `cardio-feito`, `dermato-feito`, `endocrino-feito`, `gastro-feito`,
    `hemato-feito`, `infecto-feito`, `nefro-feito`, `neuro-feito`, `pneumo-feito`,
    `psiquiatria-feito`, `reumato-feito`

- Title slug = lesson title lowercased, accents stripped (NFD), spaces→hyphens, `-m.mp3` suffix
- Script: `scripts/populate-medvoice-audio.js` — dry run by default, `--apply` to commit
- `PAGE_TO_SUBFOLDER` map stores full paths; `buildUrl` no longer appends `-feito`

**All 17 MedVoice specialties now have audio (156 lessons populated):**
`cirurgia-geral`, `clinica-medica`, `ginecologia`, `medicina-de-emergencia`, `obstetricia`,
`pediatria`, `saude-coletiva`, `cardiologia`, `dermatologia`, `endocrinologia`,
`gastroenterologia`, `hematologia`, `infectologia`, `nefrologia`, `neurologia`,
`pneumologia`, `psiquiatria`, `reumatologia`

**Gotcha:** the DB page slug for medicina-de-emergencia is `emergencia-medvoice` (not
`medicina-de-emergencia-medvoice`). The script has a manual mapping for this.

**Audiocards audio:** not yet uploaded to Bunny. Same approach will apply when ready —
update script with audiocards folder structure and re-run.

### MedVoice page type note

Only `cardiologia-medvoice` was classified `audio-lesson` by the parser (it had ZoomSounds
shortcodes). All other MedVoice pages are `text-lesson` type. Both are handled by
`TextLessonRenderer`, which will show an audio player per section when `audio_url` is set
(player not yet added to renderer — pending).

## Flashcards — four self-assessment buttons (Anki style) — PUBLISHED 2026-12-07 ~17:25Z

Karina, thread 1a234aefbbf08094: feasibility 02/12 → build authorized (test env) 03/12 → rounds 1–5 on 06/12–07/12 →
04:43Z 07/12 validation closed + PRODUCTION AUTHORIZED (own step, independent verification and rollback).

What is live:
- De novo / Difícil / Bom / Fácil with the next interval above each button (`lib/review/flashcard-anki.ts`, computed
  from the existing review_schedule state; no schedule row was rewritten). Keys 1–4 on desktop. Colours =
  `--rate-*` tokens in globals.css (AAA both themes). Only **De novo** is an error (`result = 'incorrect'`); Difícil,
  Bom and Fácil are acerto — every existing reader of `flashcard_attempts.result` (Meu Plano, theme grid, pace) keeps
  working. New optional column `flashcard_attempts.rating` + CHECK `rating = 'again' <=> result = 'incorrect'`; old
  rows keep rating NULL.
- De novo cards come back at the end of the same session in a separate recovery step "De novo — revendo · Repetição k
  de n"; the original total never grows (16 stays 16, 50 stays 50) and the progress bar counts originals only
  (`lib/review/flashcard-progress.ts`, `lib/review/flashcard-session.ts`). Presentation only: algorithm, schedules,
  history and stats unchanged.
- "Já domino isto — não revisar mais" removed from Flashcards ONLY (other materials keep it). Production had 0
  student-suspended flashcard rows at publication, so nothing needed reactivating; system-retired cards stay suspended.
- Public demo (16 cards) and the free 50-card session use the same buttons + note "Experimente a revisão espaçada";
  the free deck's saved progress format (`leads.fc_progress`, first answer per card) is unchanged, so leads keep using
  the same e-mail link (`/flashcards-revalida/acesso?t=`). The free deck card ids/order were not touched.
- Texts word for word (Karina): tip "Como funcionam os flashcards" + "O que significa cada botão" (onboarding.flashcards.*),
  sales card `sys.flashcards.body`, /flashcards-revalida `fc.sr.title` "Revisão espaçada · Memorização inteligente",
  `fc.sr.body` (opens "Na preparação completa da MedHelpSpace Revalida"), `fc.sr.card_label` "Exemplo de progressão dos
  intervalos — opção Bom", `fc.sr.card_note` "…e vai espaçando cada vez mais".

Publication: branch pub/flashcards = main 9b1e476 + merge of wt/meu-plano c61ec11 (commit e5f8e36), pushed to main.
Patches on production, in order: `schema-patch-flashcards-anki.sql` then `schema-patch-flashcards-anki-fase2-2026-12-06.sql`
(guarded: each text changes only if production still held the known previous text — all 5 matched, checked read-only
before applying). Read-only checks before/after: flashcard_attempts 19 rows, review_schedule 151 (19 flashcard), 0
duplicates — identical. Tests: `flashcards-anki`, `flashcards-anki-fase2`, `flashcards-progress-counters`,
`revisao-sessao-flashcards-requeue`; suite 1316 pass / 0 fail / 1 skip; `next build --webpack` OK.

Rollback (independent): 1) code — `git revert -m 1 e5f8e36` and push; 2) data — `schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql`
(restores the 5 previous public texts) then `schema-patch-flashcards-anki-rollback.sql` (restores the tip texts and
drops `rating` + its CHECKs). Roll the code back FIRST: the new code writes `rating`.

### Sales-page image: flipped card with the four buttons — PUBLISHED 2026-12-07 ~21:15Z

- **Asked by Karina** (e-mail 2026-12-07 17:39Z, thread 1a234aefbbf08094): the Flashcards section of the sales page
  (`/revalida`, `components/landing/system-showcase.tsx`) showed only the front of a card. She asked for a clean image of the
  real interface with the card already flipped, the answer visible and the four buttons De novo / Difícil / Bom / Fácil with
  their intervals. She authorized an image swap only; any layout or copy change goes back to her first.
- **Shipped** in commit 8cbad24: new file `public/landing/shot-flashcards-avaliacao.webp` (real member screen, Cardiologia ›
  Síndrome Coronariana Aguda, dark theme, 560×1212 like the other shots), and the section's `shot` and `alt` point at it.
  `shot-flashcards.webp` is unchanged and is still used by the free-deck page (`components/magnet/platform-peek.tsx`) and
  the admin estúdio, which were outside her request.
- **Checked** on production at 375 px: the image loads, there is no horizontal overflow, and the layout is unchanged
  (print `parsed/karina-2026-12-07-flashcards-prod/44-pagina-de-vendas-celular.png`).
- **Test-count question** (same e-mail): both full runs had the same 1,317 tests, with 1,316 passing, 0 failing and 1
  skipped. The skipped test is the `lancamento-0512` preview test, which skips itself when the gitignored `parsed/` preview
  configuration is absent. The earlier report quoted the total; the publication report quoted the passing count.
- **Rollback:** `git revert 8cbad24`.

### DPOC — Revalida 2020 Q59 and 2025.1 Q26 comments aligned with GOLD 2027 (Karina 2026-12-10)

- **Asked and authorized by Karina** (e-mail 2026-12-10 18:26Z, thread 1a2613539a52c2a8): replace the Comentário, PEGA
  REVALIDA and Resumo-chave of these two questions IN PLACE from her definitive file; statements, alternatives and answer keys
  untouched; the other DPOC questions (2021 Q75, 2022.1 Q61, 2025.1 Q21) and every other resource untouched; production
  authorized once the test-environment checks pass.
- **Shipped** on production 2026-12-10 15h42 BRT with `scripts/apply-dpoc-q59-q26-2026-12-10.js` (content only, no schema
  change). It finds the rows by exam edition + number on the Questões page `dpoc` (ids 3095 and 3099 on both databases),
  writes only `quiz_questions.explanation_html`, and runs 29 checks inside the transaction (local 29/29 with fictitious
  attempts, prod 29/29). Her text is in `parsed/dpoc-q59-q26-2026-12-10/` (`build_delivery.py` → `delivery.json`).
- 3099 is also in `MAGNET_GATED_IDS` (free "Questões Revalida" page), which reuses the same row, so that page shows the new
  comment too.
- **Recorded** as ledger publication P62, Document B v33.
- **Rollback:** `parsed/dpoc-q59-q26-2026-12-10/rollback-prod.sql` (written from the rows before the update).

### DPOC — Pegada INEP Simulado 16 Q11 and Simulado 25 Q23 explanations aligned with GOLD 2027 (Karina 2026-12-10)

- **Asked and authorized by Karina** (e-mail 2026-12-10 18:54Z, message 1a2614ebcc393e23): replace IN PLACE the
  Comentário, "Por que as outras estão erradas?" and Conceito-chave of Pegada INEP Simulado 16 Q11 (SES-GO Q36 2024, key B)
  and Simulado 25 Q23 (UNESP Q48 2023, key C) from her revised file; statements, alternatives, keys, ids, positions and links
  untouched; Simulado 6 Q1 (HCPA 2022), Simulado 22 Q5 (HCPA 2021) and every other resource untouched; production authorized
  once the test-environment checks pass.
- **Where the three blocks live in a Pegada INEP question** (`scripts/parse-pegada-inep.py`): Comentário and Conceito-chave
  are `quiz_questions.explanation_html` (`<h4>Comentário</h4>` + `<p>`s, `<h4>Conceito-chave</h4><ul class="resumo">`);
  "Por que as outras estão erradas?" is `answers[i].feedback` of each wrong alternative (plain text), which the quiz player
  shows as "Análise das alternativas incorretas". Her bold label "CONCEITO-CHAVE" is that heading, not part of the item.
- **Shipped** on production 2026-12-10 16h41 BRT with `scripts/apply-dpoc-pegada-q11-q23-2026-12-10.js` (content only, no
  schema change). It finds the rows by page slug (`pegada-inep-16` / `-25`) + position, confirmed by the source line (ids
  7349 and 7586 on prod, 8533 and 8770 locally), writes `explanation_html` and only the `feedback` of the wrong alternatives,
  and runs 48 checks in the transaction, including a hash of every other `quiz_questions` row and count + content hashes of
  `quiz_attempts`, `review_schedule`, `simulado_review_flags`, `topic_question_links`, `quiz_runs`, `lesson_completions`,
  `study_plan_simulado_pages` and `medhelp60_simulado_results` for the two questions and pages. Local 48/48 after a test
  student answered both questions in the browser (the attempts, error category and Revisão rows survived; Simulado 25
  resumed at Q24); prod 48/48 (no student had answered either question yet). Her text: `parsed/dpoc-pegada-q11-q23-2026-12-10/`
  (`build_delivery.py` → `delivery.json`); prints in `prints/`. Neither question is in a free (magnet) set.
- Her revised (D) text of Q23 is the same sentence that was already published; every other block changed.
- **Recorded** as ledger publication P63, Document B v34.
- **Rollback:** `parsed/dpoc-pegada-q11-q23-2026-12-10/rollback-prod.sql` (written from the rows before the update).

### DPOC — Mini Simulados Pneumologia Simulado 3 Q5 and Simulado 5 Q5 aligned with GOLD 2027 (Karina 2026-12-10)

- **Asked and authorized by Karina** (e-mail 2026-12-10, thread 1a26172a86a47741, request 1): replace IN PLACE the
  Comentário and Conceito-chave of Mini Simulados › Pneumologia › Simulado 3 Q5 (id 6055, key A) and Simulado 5 Q5
  (id 6105, key B), both on alpha-1-antitrypsin deficiency; her analyses of the wrong alternatives were identical to the
  published ones and were kept.
- **Shipped** on production 2026-12-10 18h02 BRT with `scripts/apply-dpoc-minisim-s3q5-s5q5-2026-12-10.js` (content only,
  43 checks in the transaction, local 43/43 with a test student, prod 43/43). Her text, report and prints:
  `parsed/dpoc-minisim-s3q5-s5q5-2026-12-10/`. Rollback: `rollback-prod.sql` there.
- **Recorded** as ledger publication P64, Document B v35.

### Free Simulado Gratuito 100Q retired; MedHelp 60D Simulado 3 old content removed (Karina 2026-12-10)

- **Asked and authorized by Karina** (same e-mail, requests 2 and 3): retire the free 100-question simulado and every link
  exclusive to it with no dead page, keep the 50 free Flashcards untouched; remove the old 100 questions of MedHelp 60D
  Simulado 3 while keeping the seven Simulados 100Q slots, without the old results showing as the new simulado's and
  without creating or importing any new simulado.
- **Code** (version 74138b7, published 2026-12-10 18h54 BRT): `/simulado-revalida/*`, `/simulado`, `/simulado-gratis` and
  `/api/leads/turma` redirect (307) to `/revalida` (`RETIRED_SIMULADO_PATHS` in `next.config.ts`); the funnel pages,
  drip cron, sitemap entry, admin `/admin/simulado-100`, the `lib/simulado/mirror.ts` sync into the 60D slot, the broadcast
  CTA and 23 admin locale keys were removed; `scripts/import-simulado-100.js` now exits with a "retired" message. The
  `simulado_questions` table and its 100 rows stay (data, not deleted). Tests: `tests/simulado-gratuito-retirado.test.ts`
  (8); `tests/simulado/medhelp-60d.test.js` expects seven empty slots.
- **Data** (2026-12-10 18h55 BRT, after the code, so the mirror could not refill the slot):
  `scripts/apply-retirada-simulado3-60d-2026-12-10.js --prod --apply` sent the 100 questions of `simulado-100q-3` through
  `archive_or_delete_quiz_questions`: 5 answered → `questoes-arquivadas` with their 13 attempts (all from admin accounts)
  and Revisão suspended; 95 unanswered deleted; the one `medhelp60_simulado_results` row frozen; page notes "Aguardando
  conteúdo."; 31/31 checks (fingerprints of every other question, attempt, review row, the free flashcard deck,
  memberships, 60D access/checks, topics, lessons, completions, quiz runs and the simulado view). Backup + `restore.sql`:
  `parsed/retirada-simulados-2026-12-10/backup-prod/` (restore rehearsed on the prod copy: identical except
  `pages.updated_at`). Rehearsal reports and prints in the same folder.
- **Recorded** as ledger publications P65 (60D Simulado 3) and P66 (free simulado), Document B v35.

### Official questions — alternatives restored to the Inep cadernos, five questions / six records (Karina 2026-12-13)

- **Decision:** Karina, e-mail 1a2708127ef75463 (13/12/2026 17:43Z, thread 1a2610761e9f7009), items 1 and 6, after the
  copy-divergence survey of 13/12: correct the transcription of the alternatives, publish on production once checked
  against the cadernos, validated in the test env, backed up, integrity-checked and with a rollback. Item 2 (permanent):
  statements and alternatives of official questions are reproduced **verbatim** from the Inep caderno — no summaries,
  adaptations or simplifications, in future imports and updates too. Item 3: comments, analysis, PEGA REVALIDA and
  Resumo-chave are never changed automatically; an incoherence is sent to her with location and excerpt.
- **Applied on production 2026-12-13 17:48Z** by `scripts/apply-transcricao-alternativas-5q-2026-12-13.js`
  (natural key page slug + exam + position; only the `text` of the named alternatives; 178/178 checks): 2020 Q77 B on
  etica-medica; 2021 Q17 B on tec; 2023.1 Q47 A–D on doencas-hepatobiliares and D on questoes-copias-despublicadas
  (pos 4, page kept unpublished); 2024.2 Q66 D on diabetes; 2025.1 Q1 D on bradiarritmias-copy (stray ✅ removed).
  Reference texts checked word for word against the cadernos in `parsed/previa-etapa3-ajustes/karina-13-12b/inep/`.
  The script refuses a `--prod` dry run (rule of 29/11): rehearsed on the prod copy (apply, rollback tested, re-apply).
  Local DB is stale for these rows (2020 Q77 copy absent) and was not changed.
- **Evidence:** `parsed/transcricao-5q-2026-12-13/` (backup-prod-antes.json, prod-depois.json, reports, rollback SQL).
  After: each of the five questions has one identical set of alternatives in every copy; keys, statements, comments,
  pages, attempts, Revisão rows, topic links and incidence unchanged. The divergent-copy key protection
  (`OFFICIAL_ALTERNATIVES` in `quiz_answer_letter_mismatches`, test "the letter written in an alternative's text…")
  stays in place.
- **Recorded** as ledger publication P71, Document B v40, with her decisions on fidelity and on the 2020 annulments
  (definitive key not on the Inep portal; Estratégia MED key used as a secondary source: Q18, Q32, Q57, Q63, Q86) and
  2026.1 (no annulled question).
- **Closed by Karina 2026-12-13 21:07Z** (e-mail 1a2713b8673fef1e): the transcription corrections and the annulled-question
  check are concluded. Archived and unpublished copies get **no editorial update**: the comment of 2023.1 Q47 on record
  2668 (archived copy, not used) and record 3400 (unpublished Bradiarritmias copy, no comment) stay as they are, by her
  decision. Her priority is the scientific and editorial quality, and the fidelity to the cadernos, of the questions
  actually published. She may later ask for a survey of these copies to decide on deleting them; **no copy is deleted
  until she asks**.

## Word import (individual and batch) — Etapa I1, official Revalida questions — TEST ENVIRONMENT ONLY (Karina 2026-12-11)

A separate improvement from the content preview. Her rule, word for word: "Mantenha os dois projetos separados,
inclusive nos relatórios, nas versões e nos procedimentos de publicação e reversão." Her message 1a263313234b1369
(thread 1a262695c04f4aa6, 03:41Z) approved the plan (I1–I7), the Word templates per resource, and "keep the
registration and show the difference" for a classification that differs. It authorized ONLY "Etapa I1 — Base
compartilhada e importação individual e em lote das Questões oficiais do Revalida", in the test environment only:
"Não autorizo nenhuma publicação em produção do sistema de importação neste momento." I2–I7 each wait for her
specific authorization. Her full text: `parsed/importacao-2026-12-10/karina-1a263313234b1369-own.txt`. Branch
`wt/importacao-i1` (worktree `mhs-wt/importacao-i1`), commits 1b5bf0f + cee9027, not pushed. Report
`parsed/importacao-2026-12-10/MedHelpSpace_Relatorio_Importacao_Etapa_I1_11-12-2026.docx`.

**Her rules (binding)** — rules only, no AI, the medical text never rewritten; what cannot be reproduced is reported,
not dropped. Statuses with her names: novo / existente com alterações / existente sem alterações / precisa de
conferência / erro de identificação ("erro" only for edition/number missing, invalid or repeated in the file; every
other problem is "precisa de conferência"; neither is importable). "Sem alterações" creates no draft, version or
record. A file already imported is recognised but a new import is allowed. Official questions are identified by
edition + original number + booklet and the copies already linked; never a new registration for an existing one.
An existing question is never reclassified (difference shown, `CLASSIFICATION_DIFFERS`); a new one gets its topic
automatically only on an unambiguous match; no area, specialty, topic or page is ever created. Import only fills
drafts; a page with a draft in progress is left out with a notice. Batch publication keeps each page's validations
and the Etapa 3 answer-key rule (key or annulment changes are published from the page editor). Restoring one
question must not undo other items on the page; students' records are never reverted. Templates downloadable from
the import page with the topics list; the free simulado stays retired and the 50 free flashcards intact. Her 2026.2
document (100 audited questions) will be an extra batch test when she sends it; it must not delay I1.

**Schema** — `schema-patch-importacao-i1.sql` + `schema-patch-importacao-i1-rollback.sql` (apply with LF line
endings), on the production COPY (56322) and LOCAL (55322) only. Requires the Etapa 3 patch. Tables
`content_imports` and `content_import_pages` (RLS on, service role only, never deleted). `content_import_write_page`
(advisory lock; IMPORT_CLOSED / PAGE_HAS_DRAFT / ALREADY_WRITTEN / NOT_ELIGIBLE — includes `questoes-arquivadas`,
`questoes-copias-despublicadas`, `retirados-%` / BASE_CHANGED). `content_import_cancel` discards only drafts nobody
edited. `content_draft_publish` = the Etapa 3 function plus: a new official question (`exam_new`) gets its
`exam_questions` row (edition, number, booklet, topic, aprovado, secondary topics) at publication, and a page
published from an import records its version. The rollback restores the Etapa 3 function verbatim and refuses while
an import draft is open or once an import published a new official question.

**Code** — `/admin/importar` (+ `[id]` detail, `modelos/*` downloads), `actions/importacao.ts` (roles super_admin +
content_admin), `lib/import/docx-reader.ts`, `lib/import/questoes-oficiais.ts` (template MHS-QO v1 and the earlier
format; "Caderno:" and "Temas secundários:" lines), `lib/import/analise-questoes.ts` (pure analysis, block
selection, "preliminar" per selected block, distribution). Admin strings in `importacao.*` (pt-BR + en). Images: no
new image is uploaded in I1 (identical image kept; new or different → "precisa de conferência" until the protected
storage of preview Etapa 4).

**Tests** — suite 1849 / 1848 pass / 0 fail / 1 skipped (158 import tests: `import-docx-reader`,
`import-questoes-oficiais`, `import-analise-questoes`). `scripts/importacao-i1-cenarios.js` 32/32 on the copy and on
local (includes student records unchanged and the 50-card free deck). Fidelity
(`app/scripts/importacao/fidelidade-questoes-oficiais.ts`, report in `parsed/importacao-2026-12-10/fidelidade/`): 188
questions from 3 real documents, 180 identical, 8 explained, 0 unexplained; 5/5 images identical. Browser checks at
375/414/768 px and desktop, light and dark.

**Production** — not authorized. When she authorizes it: patch rehearsed on a fresh production copy, then applied
(new tables and functions only; no existing table altered), then one site deploy; reversal = previous deploy + the
rollback patch. This procedure is separate from the preview's.

### Etapa I1 — complementary checks (Karina 2026-12-11, message 1a2669c2a108ae64) — TEST ENVIRONMENT ONLY

Her message (11/12 19:37Z, full text `parsed/importacao-2026-12-10/karina-1a2669c2a108ae64-own.txt`) APPROVED I1 as
built, still in the test environment, and asked for complementary checks before any production decision: "A
publicação da Etapa I1 em produção continua dependendo da minha autorização específica." I2–I7 still wait.

**What changed** (branch `wt/importacao-i1`, not pushed):
- Six blocks instead of four: the Comentário is split at its `<h4>` titles into Comentário / Análise das alternativas
  incorretas / PEGA REVALIDA / Resumo-chave (`mergeComment`). A block the document lacks keeps the published one
  (`BLOCK_ABSENT_KEPT`); a block the page lacks is inserted at its usual place.
- A risk blocks only its own block (`blockedBlocks`). A blocked block must be unticked before the question can be
  imported (`BLOCK_SELECTED_BLOCKED`, amber checkbox); the other blocks stay importable.
- Identification hardened: edition must exist or be the next one (`EDITION_NOT_OFFICIAL`), number 1–100 and within
  the edition (`NUMBER_NOT_IN_EDITION`), booklet differing from Caderno 1 is an error, and the statement is compared
  with the registered one (Dice on words, threshold 0.75: own copy 1.000, any other question ≤ 0.512 across the 188
  real questions) → `STEM_DOES_NOT_MATCH`, `STEM_MATCHES_OTHER` (names the matching number), `STEM_ALREADY_REGISTERED`.
- An import never undoes an Inep annulment or an official rectification (`ANNULMENT_REVERT`, `KEY_REVERT_OFFICIAL`).
- Italic, underline, superscript and subscript are now reproduced; only partial bold in options is still blocked.
- Template MHS-QO v2 (v1 still read, with a notice): "Referências" and internal sections are ignored, never published.
  The five v1 files were replaced by `*-v2.docx`, regenerated from the production dump taken after the DPOC bold
  (examples re-import as "sem alterações").
- Pages sharing a question are published together (`content_import_publish_group`, all or nothing); the confirmation
  lists every question per page. A question can be withdrawn from the drafts of every page of the import
  (`content_import_withdraw_question`; a page left empty is discarded); "Restaurar" is not offered for it.

**Schema** — `schema-patch-importacao-i1-complemento.sql` + `-rollback.sql` (two functions, service role only), on the
copy (56322) and local (55322) only. Production has neither I1 nor these functions (read-only check 11/12).

**Tests** — suite 1867 / 1866 pass / 0 fail / 1 skipped (176 import tests). `scripts/importacao-i1-complemento-cenarios.js`
30/30 on copy and local; the original 32 scenarios still 32/32. Fidelity: 182 identical, 6 explained, 0
unexplained, images 5/5, statement match clean. Browser on the copy (prints in
`parsed/importacao-2026-12-10/prints-i1-complemento/`): test document with 5 cases, group publication, withdrawal,
restore, v2 examples and her DPOC document (5 bold runs) all "sem alterações"; 375/414/768 px.

**Production** — still not authorized; same procedure as above plus the complement patch after the I1 patch.

### Revalida 2026.2 — 100-question batch test (Karina 2026-12-12/13, messages 1a26bf63d6b95703 thread) — TEST ENVIRONMENT ONLY

Her two audited Word files (Q01–Q43 and Q44–Q100) imported through `/admin/importar` on the production copy (56322),
no manual database step. Branch `wt/importacao-2026-2` (not pushed): 1d4927a parser (automatic lists, inline
equation, caderno page lines, disregarded-question note, annulled without letter), 6388377 + b48531b protected draft
images (bucket `questoes-rascunho`, placeholder `import-imagem:<sha>`, promoted to the CDN on publish; stem and comment
figures, several per question), e2b6162 reused Inep case confirmed in review (`distinctFrom`), b3827df newest edition
sent in parts (`EDITION_IN_PROGRESS`, `OFFICIAL_EDITION_SIZE = 100`) + `scripts/criar-temas-2026-2.js` (the six topics
she approved, copy only), 284952f preview keeps `annulled` (the admin preview graded annulled questions; same bug on
production, student page correct).

**Result on the copy** — 100 registered, keys = Inep definitive key, annulled Q26 + Q60 (internal letter A),
disregarded Q12/33/67/80 valid with the note at the top of the comment; 8 stem figures, 3 comment figures, 9 stem
tables; 710 existing questions on the 88 touched pages unchanged; 1,100 questions of 2020–2026.1 unchanged; 32 topics
changed tier; free deck 50; drafts 0; private bucket 0. Prints in `parsed/importacao-2026-12-10/revalida-2026-2/prints/`
(desktop, 375, 414, 768 px). Report `Relatorio_Teste_Importacao_Revalida_2026_2.docx` sent 13/12 (draft
r-161491122635571390) with 6 closed questions; production publication waits for her specific approval.

**Tests** — suite 2067 / 2060 pass / 1 skipped; the 6 `lancamento-0512*` failures are the worktree lacking a root
`node_modules` (30/30 with it linked). Import analysis 57/57, preview Etapa 3 20/20.

**Production would need** — patches `schema-patch-importacao-i1.sql`, `-complemento.sql`,
`schema-patch-questoes-imagens-rascunho.sql`, the topics script, deploy, real Bunny, backup + rollback.

### Import — image replacement, several figures, import revert (I7) and MemoreCards .zip (I6) (Karina 2026-12-13, message 1a27086a7d2154f7) — TEST ENVIRONMENT ONLY

She authorized, in the test environment only, item 4 (new images, replacing existing ones, several per question,
order and position, protected storage, preview, earlier versions kept) and stages I2–I7. "Não crie automaticamente
novos temas, especialidades ou classificações sem minha aprovação." Branch `wt/importacao-2026-2` (not pushed).

- **95381de — image replacement and several stem figures.** An existing question's figure that differs from the
  published one is no longer blocked: identical bytes keep the published address, a new figure stays in the protected
  bucket until publication (notice `IMAGE_REPLACED`); a published figure missing from the document blocks that block
  (`IMAGE_MISSING_IN_DOCUMENT`). Up to 10 stem figures (`MAX_STEM_IMAGES`), inlined in order and position when there
  are two or more (`STEM_IMAGES_IN_PLACE`); `media_url` only for exactly one. The comparison shows the published and
  the new figure. Hashes are fetched only from the own CDN. Template guide sentences updated (label still v2).
- **e2d243a — `schema-patch-importacao-recursos.sql`** (+ rollback): `content_imports.resource` accepts the 12
  resources of I1–I7. Applied to the copy (56322) and local (55322) only.
- **f4313c1 — I7 import revert.** `lib/import/reversao.ts` (pure), `reversao-server.ts`, `actions/importacao-reversao.ts`,
  section "Reverter a importação" on `/admin/importar/[id]`: each page the import published goes back to the version
  before it as a DRAFT (`content_version_restore_to_draft`), only when nothing was published on it since; pages that
  share an edition + number go together; key changes go to the editor. Publication is a separate step.
- **8d452dd — I6 MemoreCards .zip** (`/admin/memorecards/importar`, link on the MemoreCards list). The .zip is read in
  the browser (fflate): folder = existing Revalida Up theme matched by name only (no match or several = "precisa de
  conferência"; nothing created), file name = order; WebP/PNG/JPEG ≤ 10 MB checked by their bytes. Identical images
  keep the published address, new ones go through the Etapa 7 draft flow (`uploadMemorecardDraftImage`,
  `saveMemorecardDraft` revision 0, so an open draft is never replaced). Publication, preview, version history and
  restoration stay on the theme page. Logged in `content_imports` (resource `memorecards`) with a summary page.

**Browser on the copy** — Q29 (page 1644): figure replaced (v2, old file still served), restored (v3); two figures
(v4), restored (v5); import #5 republished (v6), reverted as a draft and published (v7), back on the original figure.
MemoreCards: test .zip with 4 folders (Cirrose changed: 2 kept, 1 new, 1 removed; Colecistite unchanged; an unknown
name; a file without order) → 1 draft, published (v1), Original restored and published (v2), cards back on the
original files, drafts 0, private bucket 0. 375/414/768 px clean. Prints in
`parsed/importacao-2026-12-10/revalida-2026-2/teste-imagens/` and `parsed/importacao-2026-12-10/memorecards-teste/`.

**Tests** — import analysis and parser tests updated for figures; `import-reversao.test.ts` 8/8;
`import-memorecards-zip.test.ts` 7/7; tsc clean apart from the two known errors in unrelated test files.

### Revalida 2026.2 — PEGA REVALIDA symbols of 26 questions, and the importer's missing-symbol warning (Karina 2026-12-13, message 1a2717409f6ad37b) — TEST ENVIRONMENT ONLY

- **Origin:** 26 questions of her Q01–Q43 Word (Q01, 08, 09, 10, 12, 17, 18, 20, 22, 23, 24, 26, 27, 29, 31, 32, 33, 34,
  36, 37, 38, 39, 40, 41, 42, 43) had the PEGA REVALIDA lines as plain paragraphs, without any symbol; the import had
  copied them exactly. On 13/12 21:03Z (1a27137d385adf44) she revoked her approval to publish them as plain paragraphs.
- **Her correction (22:09Z):** a Word with the 78 lines and their symbols (every question ❌ ❌ ✅; text unchanged,
  checked line by line). Her answer SIM: the platform keeps ❌ for traps and a purple ✔ for the correct guidance,
  whatever symbol the Word uses.
- **How it was applied:** `MedHelpSpace_Revalida_2026_2_Questoes_01_a_43_Revisadas_simbolos_PEGA.docx` = her original Word
  with only her symbol + tab inserted at the start of those 78 paragraphs (1,480 paragraphs, 78 changed, each only by
  the prefix; sha256 952e0ad4…83a1). Re-imported on the prod copy through the admin import (#67): 26 existing with
  changes, each only in the PEGA REVALIDA block, 17 without changes; 25 pages published (Q8 and Q40 share a page).
  Files in `parsed/importacao-2026-12-10/revalida-2026-2/simbolos-pega/`. **This derived file is the one the
  production import uses for Q01–Q43.**
- **Check on the copy:** 100 questions, 300 PEGA lines, each with the symbol and text of the Word (none duplicated,
  missing or swapped); before/after snapshot: only `explanation_html` of the 26 changed, only inside the PEGA segment;
  the other 6,906 questions, topics and exam records identical. Student page: Q01 at 1280 px and at 375 px (no overflow).
- **Protection (item 4):** `PEGA_UNMARKED` is now a `warning` and a risk code of the `pega` block (it was a notice):
  a PEGA line that does not start with ❌/✘/✕ or ✅/✔/✓ (a bullet does not count) makes the question "Precisa de
  conferência". A registered question cannot publish its PEGA block until the Word is fixed; a new question is held
  whole. No symbol is ever assigned by position. Her original Word now reads 26 questions "Precisa de conferência".
  Tests in `import-questoes-oficiais.test.ts` and `import-analise-questoes.test.ts`; suite 2,265, 0 fail.

### Import — Etapas I2 and I3 (lessons) and I4 and I5 (simulados, Flashcards, AudioCards), merged with I1, I6 and I7 (Karina 2026-12-13, message 1a27086a7d2154f7) — TEST ENVIRONMENT ONLY

Same authorization as the entry above. Built on two branches from the I1 base `e2d243a`, then merged into
`wt/importacao-2026-2` (1f575f3, d701297); not pushed. Production: not authorized.

**Her rules (binding, all resources)** — one Word template per resource with filled examples, a guide and a version;
identification topic → the resource's page → item by title (lessons, MedVoice, AudioCards) or by number (simulados), never
by position; text verbatim; formatting kept when compatible, else "precisa de conferência" naming the passage; unrecognized
elements reported; "Referências" and internal sections ignored and listed; statuses novo / alterado / sem alterações /
precisa de conferência / erro; identical content writes nothing; an earlier import never blocks a new one; ambiguous match
→ the admin picks; no area, specialty, topic, page or group is created; absence is not deletion; a page with a draft is
left out with a notice; each page all-or-nothing; nothing is published automatically; before/after comparison and preview;
images and audio stay in protected storage until publication. Flashcards: a changed front goes to conferência, new cards
go at the end of the group, cards are never retired, `free_flashcard_deck` and stored order untouched. AudioCards:
transcripts stay generated from the Flashcards; the import only attaches audio; published audio changes only at
publication (new CDN name, history kept); nothing is suspended; a pending audio is never overwritten.

**I2 + I3 (`wt/importacao-i2-i3`, 770186f … c9afe50)** — Resumos, Revalida Up, Fórmula MedHelp, 60D text pages (I2) and
MedVoice .zip with the Word script and MP3s (I3). `schema-patch-importacao-licoes.sql` (+ rollback, LF): CHECK widened,
`content_import_write_lessons_page(...)` (service role only), trigger `lessons_refuse_draft_image_ref`; publication is the
existing `content_draft_publish`, lesson ids kept. Code: `actions/importacao-licoes.ts`, `lib/import/licoes/*` (template
MHS-LI v1, legacy readers for earlier deliveries), downloads `/admin/importar/modelos/licoes-*`, 30 files in
`src/content/importacao/`, strings under `importacaoLicoes.*`. A page also shown in the 60D gets the notice. MedVoice: a new
lesson needs its audio; Meu Plano links are not created (notice).

**I4 + I5 (`wt/importacao-i4-i5`, c71e406 … 037922b)** — Pegada INEP, Mini Simulados, Simulados 100Q (I4); Flashcards and
AudioCard audio .zip (I5). `schema-patch-importacao-flashcards.sql` (`content_import_write_deck`, rollback included);
AudioCards needs no patch. Code: `lib/import/{simulados,analise-simulados,flashcards,analise-flashcards,audiocards,
analise-audiocards,zip-leitor,zip-audio,server-comum}.ts`, `actions/importacao-{simulados,flashcards,audiocards}.ts`,
screens under `app/admin/importar`, generators `scripts/importacao/gerar-modelos-*.py`. Engineering defaults (open to
her, none blocking): whole-paragraph bold not reproduced (notice); Pegada source line matched strictly; 100Q append-only
up to 100; Flashcards change kind `nao_esclarecida`; Word files in an audio .zip listed and ignored; 10 historic AudioCard
CDN names that no longer equal the topic need an admin pick.

**Merge (1f575f3, d701297, 873458e, 2093e2f)** — one resource select with the 12 resources; lessons → the lesson panel,
MemoreCards → link to `/admin/memorecards/importar`, others → their panels; the own-CDN check is shared
(`lib/import/cdn-proprio.ts`, accepts the public zone and the configured base — before this every published lesson figure
was flagged as different); the revert section (I7) also on lesson imports; import detail shows the template id per
resource (MHS-QO, MHS-SQ, MHS-FC); the I6 strings moved to a top-level `memorecardsImport` key (the Etapa 7 test needs
`memorecardsAdmin` flat).

**Fidelity (copy, read-only)** — Resumos 224/224, Revalida Up 196/196, Fórmula 191/191, 60D pages 18/18, MedVoice 176/176
(+3 lessons on retired pages refused by design), questions 3575/3575, cards 5286/5286, AudioCard names 190/190; every
shipped example imports as "sem alterações". Real MedVoice deliveries: all identical except Pediatria 3 (bold runs in her
Word), Gastro DII (the corrected 04/12 recording is published) and Saúde Coletiva 2 ("MedHelpSpaceRevalida" typo in her
document) — real differences, shown in the comparison. 13 legacy narrative Resumos documents are not in the template
shape and are not converted automatically.

**Browser on the copy (merged branch, dev server with a stand-in CDN)** — Resumos: one sentence added → "Existente com
alterações", figures "igual à publicada", draft (#60) published (lesson id 139 kept), reverted as a draft and published,
sentence gone, drafts 0. Flashcards: one answer changed → 1 alterado + 5 sem alterações with the AudioCard notice, draft
(#66) then cancelled, drafts 0. Pegada INEP: one comment changed → only the Comentário block flagged (not written).
AudioCards: a published MP3 → "Existente sem alterações", nothing to send. 375/768 px clean.

**Tests** — full suite 2263, 2262 pass, 0 fail, 1 skipped; lesson tests 67, `import-simulados` 39, `import-flashcards`
40, `import-audiocards` 30; scenarios `importacao-i2-i3-cenarios.js` 37/37 and `integracao-{simulados,flashcards,
audiocards}.ts` on the copy; tsc clean apart from the two known errors; eslint 0 errors.

**Production order when she authorizes it** — on a fresh production copy first, then production: `schema-patch-importacao-i1`,
`-i1-complemento`, `questoes-imagens-rascunho`, `-recursos`, `-licoes`, `-flashcards` (additive: functions, triggers,
widened CHECKs), the 2026.2 topics script only with her topic decisions, one site deploy with the real Bunny settings.
Reversal = previous deploy + the rollback patches in reverse order.

### Revalida 2026.2 and Importação Etapa I1 — PUBLISHED ON PRODUCTION (Karina 2026-12-14, message 1a2722580e4116ef)

- **Decision:** Karina, e-mail 1a2722580e4116ef (14/12/2026 01:22Z, thread 1a26bf63d6b95703), after the final report
  of 13/12: the 26 PEGA corrections and the missing-symbol protection APPROVED; ❌ red / ✔ purple kept permanently;
  **SIM** to publish on production Etapa I1, the image import, the PEGA protection, the 100 official 2026.2 questions,
  the six topics she defined (Epiglotite Aguda, Trauma na Gestante, Transtornos da Personalidade, Sopros Cardíacos na
  Infância, Uso de Substâncias Psicoativas e Redução de Danos, Coqueluche — only Questões, no other material generated)
  and their pages/links, by section 6 of the report (backup, rehearsal on the prod copy, integrity checks, tested
  reversal), with no further authorization needed. Annulled Q26, Q60; disregarded Q12 A, Q33 B, Q67 C, Q80 C (not
  annulled, official key kept). Internal references stay only in her OneDrive documents. **Etapas I2–I7 are NOT
  published**: she wants one consolidated report on them first; their production waits for her evaluation.
- **What shipped (branch `pub/importacao-2026-2`):** origin/main + the I1 work up to 95381de (I1, complementary
  checks, templates v2, image import with protected storage, image replacement, 2026.2 reader fixes, annulled preview
  fix) + the PEGA protection (893393e) + the own-CDN check (from 873458e/037922b). No I2–I7 code: the import screen
  still says the other resources wait for I2–I7. I7 (revert) is not needed by I1: the reversal is the tested script below.
- **Patches on production (13/12 22h59 BRT = 14/12 01:59Z):** `schema-patch-importacao-i1.sql`,
  `-i1-complemento.sql`, `schema-patch-questoes-imagens-rascunho.sql` (+ NOTIFY). Before applying, production's live
  `content_draft_publish` body was checked byte-identical to the Etapa 3 one the I1 patch extends (and that its
  rollback restores). Schema fingerprint after = rehearsal's, exactly.
- **Data (22h59–23h04 BRT):** `scripts/importacao-2026-2/criar-temas-2026-2.js --prod --apply --confirmo-producao`
  (topics 274–279, section pages 91120–91125, hub cards, Questões links) and
  `app/scripts/importacao/publicar-revalida-2026-2.ts --target producao` — the importer's own Server Actions in-process
  (analysis → drafts → publication), session = Justin (super_admin), review choices = the ones validated on the copy
  (topics by her matrix, Q26/Q60 internal letter A, reused cases Q4/Q94/Q99 confirmed); anything different stops the
  run before writing. Files: Q01–43 with her PEGA symbols (sha256 952e0ad4…83a1) and Q44–100 original. Imports #1 and
  #2: 100 questions, 11 figures (Bunny, `images/questoes/<slug>/`), 88 pages published.
- **Rehearsal:** the copy rebuilt twice from a fresh prod dump; patches apply → rollback (identical) → apply
  (identical) → apply (no change); topics + import; content = the reference validated on 13/12
  (`parsed/importacao-2026-12-10/publicacao-2026-2/referencia-copia-validada.json`, 0 differences); data reversal
  `scripts/importacao-2026-2/reverter-publicacao-2026-2.js` tested (everything back to before except its backup tables
  and the six section pages, kept as drafts because the import log points to them); then the full sequence again.
  Browser on the copy: new topic page, PEGA ❌ ❌ purple ✔ at 1280 and 375 px (no overflow), import screen.
- **Production checks (read-only):** 100/100 vs the validated reference (0 differences); 1,200 official questions
  (100 per edition 2020–2026.2); keys = Inep; annulled 26, 60; 300 PEGA lines (200 ❌ + 100 ✔); 9 stem tables;
  11 figures 200 on the CDN; 0 duplicates; 0 drafts, 0 private objects; every earlier question byte-identical
  (quiz fingerprint without 2026.2 = before); 710 other questions of the 88 pages unchanged; Flashcards, lessons,
  policies, free deck (50) unchanged; 32 tier changes; the six topics at incidence 1 / tier D with their Questões link.
- **Backup:** `parsed/importacao-2026-12-10/publicacao-2026-2/backup-prod-2026-12-14T0156Z/` (pg_dump of `public`).
  **Reversal:** data — `reverter-publicacao-2026-2.js --prod --apply --confirmo-producao` (questions through
  `archive_or_delete_quiz_questions`, registrations, topics; pages to draft); schema — the three `-rollback.sql`
  (the I1 rollback refuses while an import published a new question: export the log first); code — revert the commit
  or promote the previous Vercel deployment. Evidence, logs and fingerprints in the same folder.
- **Recorded** as ledger publication P72, Document B v41.

### Import — Etapas I2 to I7, consolidated validation and the I7 revert completed (Karina 2026-12-14, message 1a2722580e4116ef, item 6) — TEST ENVIRONMENT ONLY

She asked for one consolidated report on I2–I7 before deciding their production publication, and allowed in-scope
technical adjustments without a new authorization. Branch `wt/importacao-2026-2` (not pushed): 85fa333 merges
origin/main (the 2026.2 + I1 production publication) into the I2–I7 work; c25195d completes I7.

**Adjustment (I7)** — the whole-import revert covered questions, simulados and lessons only. Now also:
Flashcards imports (each deck the import published gets a revert draft through `content_version_restore_to_draft`, then
is published through `content_flashcard_draft_publish`, change kind `nao_esclarecida`, version recorded as a restore) and
AudioCards imports (`revertAudioImport`: each audio the import published and that is still live goes back to the
previous address through `lesson_audio_restore`, immediately, like the editor's audio history; an audio changed after
the import, or an AudioCard without earlier audio, is listed and left; item state `revertido`). MemoreCards keep the
per-theme restore of the theme's version history (the import only makes drafts; the summary links to each theme).
Strings under `importacao.audiocards.revert.*` (pt-BR + en).

**Validation on a production copy refreshed 14/12 (after the 2026.2 publication)** — patches `importacao-recursos`,
`-licoes`, `-flashcards`: apply → rollback identical to before → re-apply identical → third apply no change
(parsed/importacao-2026-12-10/i2-i7-consolidado/ensaio). Scenarios (…/cenarios): lessons 37/37, simulados 44 checks,
Flashcards 70 checks (incl. the I7 deck revert), AudioCards all (incl. the I7 audio revert), I1 30/32 and complement
29/30 — the failing ones are only the grant checks, because the copy is restored without privileges; the same grants
were read on production (read-only) and are correct. The I1 scenario fixture moved from 2026.2 Q1 to 2027.1 Q1, since
2026.2 now exists. Browser on the copy: both new revert sections, 375 px no overflow, no small targets, no console error.
Full suite 2265 / 2264 pass / 0 fail / 1 skipped; tsc only the two known errors; eslint clean on the changed files.

**Production order when she authorizes it** — backup, fresh copy rehearsal, then production: `schema-patch-importacao-
recursos`, `-licoes`, `-flashcards` (additive), one deploy of this branch. Reversal: previous deploy + rollback patches in
reverse order (the resources rollback refuses while imports of other resources exist; the log is history).

### Import — AudioCards revert in two steps: prepare, listen, confirm; no earlier audio goes back to no audio (Karina 2026-12-14) — TEST ENVIRONMENT ONLY

Her words (binding): the revert of an audio import took effect at once and, when an AudioCard had no audio before, kept
the imported one. She wants, as in the other editors, to check and explicitly confirm the restoration before it reaches
the student area; to listen to the previous audio before confirming it; and, when the AudioCard had no audio before the
import, the revert to return it to that condition — no published audio — with the imported file preserved in the history
and recoverable later, never deleted; and the protections against reverting content changed after the import kept.
Branch `wt/importacao-audio-reversao` (from `wt/importacao-2026-2`, not pushed), commit a378b62; this record replaces the
"revert is immediate / an AudioCard without earlier audio keeps the imported one" behaviour of the c25195d entry above.

- **What changed.** "Reverter" now only PREPARES (item state `reversao_pendente`; `lessons` is not written). The import
  detail lists each prepared AudioCard with the imported audio that plays now and a player for the audio that would come
  back — or, when there was none, a box saying it returns to no audio and that the imported file stays in the history. Each
  item and "confirmar todas" need an explicit confirmation dialog; "cancelar a preparação" changes nothing.
  Confirming with a previous audio is the old restore (history source `restauracao`); confirming without one writes
  `audio_url = NULL` and a history row `reversao_sem_audio` whose previous address is the imported file, so the editor's
  audio history ("Restaurar esta gravação", `lesson_audio_restore`, unchanged) can bring it back. Nothing is deleted: the
  file stays on the CDN. The student page shows an AudioCard with no audio as it already does for a suspended one (text, no
  player); the sync view reads it as `sem_audio` (a warning in the admin only; nothing is suspended).
- **Protection kept, now in the database.** Preparation and confirmation each compare `lessons.audio_url` with the imported
  address; the confirmation does it after locking the lesson row, in the same transaction as the audio, history, import-log
  and audit writes (`CHANGED_AFTER` drops the preparation and leaves the lesson alone). Content editors only, checked on
  the server; the three functions are executable by `service_role` only.
- **Patch** `schema-patch-importacao-audio-reversao.sql` (+ `-rollback.sql`, which refuses while a `reversao_sem_audio`
  row exists): `content_import_audio_revert_prepare / _cancel / _confirm`, helper `content_import_audio_item_index`,
  `lesson_audio_history.new_url` nullable with a CHECK tying NULL to the new source. Additive; `lesson_audio_restore` and
  `lesson_audio_pending_publish` untouched. Applied to the production copy (56322) only: apply → rollback → re-apply gave an
  identical schema fingerprint. NOT applied on production or local.
- **Code.** `actions/importacao-audiocards.ts` (`revertAudioImport` removed; `prepareAudioImportRevert`,
  `confirmAudioImportRevert`, `cancelAudioImportRevert`), `lib/import/reversao-audiocards.ts` (pure rules),
  `detalhe-audiocards-client.tsx`, `earlierAddresses()` in `lib/content-drafts/shared.ts`, strings under
  `importacao.audiocards.revert.*` and `states.*` (pt-BR + en).
- **Tests.** `scripts/importacao-audio-reversao-cenarios.js` (61 checks on the copy, one rolled-back transaction: prepare and
  cancel change nothing; confirm with and without a previous audio; the imported file restored from the history; refusal at
  preparation and at confirmation; privileges; the rollback guard), `tests/import-audiocards-reversao.test.ts` (23),
  `scripts/importacao/integracao-audiocards.ts` section 7b moved to the two-step flow (needs the test environment file; not
  run by this change). Full suite 2288 / 2287 pass / 0 fail / 1 skipped.

### Import — "Modelos e instruções de importação": page in the admin panel and general guide (Karina 2026-12-14, item 6) — TEST ENVIRONMENT ONLY

Her words (binding): after the publication she wants "os modelos definitivos de importação de todos os recursos,
acompanhados de instruções objetivas de utilização", covering Word templates; ZIP file structure; naming of documents,
images and audio; identification of existing specialties, themes and content; individual and batch import; adding or
updating content; handling of divergences; drafts, preview, publication and reversal — and "acesso a esses modelos e
instruções também pelo painel administrativo, para utilizar o importador com autonomia". Branch `wt/importacao-modelos`
(from `wt/importacao-2026-2`, not pushed), commit ab8d1f6. Test environment only: nothing applied on production, no schema
patch, no change to what any importer does.

- **Page** `/admin/importar/modelos-e-instrucoes` (server page; `requireContentAdminPage()`, so super_admin and
  content_admin only, like `/admin/importar`). Sections: start-here box (general guide, themes list), how an import works
  (6 steps), how areas / specialties / themes / existing content are recognised (no creation), one card per resource
  (12: what it imports, identification, limits and rules, reversal, the five Word downloads, template and version, link to
  its importer), `.zip` structures (MedVoice, AudioCards, MemoreCards, each with its tree and rules), naming of documents,
  images and audio, individual x batch and adding x updating, divergences (the five statuses and the cases), drafts /
  preview / publication / reversal. Prominent link at the top of `/admin/importar` and of the MemoreCards importer
  (`modelos-link.tsx`).
- **One source for numbers and file names.** `lib/import/modelos-catalogo.ts` reads the importers' own constants (questions
  per file, images per stem, lessons per file, `.zip` and audio sizes, Flashcards per file, AudioCards per `.zip`, MemoreCards
  limits); `lib/import/modelos-arquivos.ts` is the table of download names, now shared by the download route
  (`/admin/importar/modelos/[name]`, which also serves `guia-geral`), the page and the tests (`MAX_LESSONS` exported). The two
  limits that live in `"use server"` files (300 official questions, `MAX_SIM_QUESTIONS * 4` simulado questions) and the 10 MB
  image limit are repeated and checked by the test, which fails if they move.
- **General guide** `app/src/content/importacao/guia-geral-importacao-v1.docx`, generated by
  `scripts/importacao/gerar-guia-geral.py`: the four rules, then sections 1–8 in her order (Modelos Word; Estrutura dos
  arquivos ZIP; Nomenclatura; Identificação; Importação individual e em lote; Acrescentar ou atualizar; Tratamento de
  divergências; Rascunhos, pré-visualização, publicação e reversão). States that whole-paragraph bold is reproduced and that
  unrecognised formatting is flagged before publication.
- **Strings** `importacao.modelos.*` (pt-BR + en, nested keys only). The guide is Portuguese only.
- **Tests** `tests/import-modelos-instrucoes.test.ts` (23): page exists and is gated; links from both importers; the catalogue
  equals the importer's resource list; every linked file exists and every Word file in `src/content/importacao` is linked;
  the numbers equal the importers' constants; the `.zip` examples are read as described by `parseAudioName`, `layoutOfZip`,
  `titleFromFileName` and `audioStem`; pt-BR/en key and variable parity; no `asChild`, no literal colours; the guide has her
  eight sections in order, names every file and prints the limits. Full suite 2349 / 2347 pass / 1 fail / 1 skipped (the
  failure is the existing CRLF check of the AudioCards revert patch in this checkout); tsc only the two known errors.

### Import — whole-paragraph bold preserved; MemoreCards revert per theme shown in the import history (Karina 2026-12-14, message 1a275aaa37ec5e57, Parte 1) — TEST ENVIRONMENT ONLY

- **Bold.** The Word reader (`lib/import/docx-reader.ts`) now reads bold that comes from the paragraph style
  (a paragraph whose style is bold, not only runs marked bold). Heading, title, caption and quote styles are
  exempt (`withoutStyleBold`), so a heading is not turned into bold body text. Simulados and Flashcards keep
  whole-paragraph bold; the warnings `BOLD_STYLE_NOT_REPRODUCED` and `WHOLE_BOLD_NOT_REPRODUCED` and their locale
  keys were removed. Lessons keep style bold in body, lists and table cells; structural markers are unchanged.
  Formatting the importer cannot reproduce is still flagged before publication (`FORMAT_NOT_REPRODUCED`), for
  example a whole-bold "Por que as outras estão erradas?" line. I1 direct bold is unchanged.
- **MemoreCards.** The revert stays per theme through the version history (it creates a draft). The import detail
  (`[id]/memorecards-summary.tsx`) says so and links to each theme's history (`/admin/memorecards/<topicId>#mc-history-title`);
  the history list is `memorecards-historico.tsx`. i18n keys `memorecardsImport.history*` (pt-BR + en).
- **Guides.** The four guide .docx files and their generators were updated; the I1 guide now says "até 10 imagens",
  and the AudioCards guide says a folder that does not match is left aside and listed, not imported.
- Branch `wt/importacao-negrito` (0a83cd0), merged into `wt/importacao-2026-2`; guides af1cb9c.
  Test: `tests/import-negrito.test.ts`.

### Import — Etapas I2 to I7 PUBLISHED ON PRODUCTION (Karina 2026-12-14, message 1a275aaa37ec5e57, Parte 1)

- Authorized by Karina on the conditions of her Parte 1 (whole-paragraph bold, explicit AudioCard revert, MemoreCards
  revert per theme shown in the history, all protections kept, definitive templates also in the admin panel), by the
  procedure of section 6 of the consolidated report. No new authorization was needed once the conditions were met.
- Order on 2026-12-14: prod backup 18:50Z (`pg_dump` of public, 296 tables, kept in
  `parsed/importacao-2026-12-10/i2-i7-publicacao/`); suite 2348 pass / 0 fail / 1 skip; copy 56322 reset from a fresh
  dump; patches `schema-patch-importacao-recursos`, `-licoes`, `-flashcards`, `-audio-reversao` applied in that order;
  scenarios I1 32/32, I1 complement 30/30, I2–I3 37/37, audio revert 61/61; rollbacks in reverse order returned the copy
  to the production state exactly; re-applied; content hashes unchanged. Production 20:45Z (+ local 55322, NOTIFY on
  all three databases), deploy `3469a91` Ready 20:57Z.
- **Rehearsal lesson:** the copy is restored with `--no-privileges`, so the grants of the older import functions and of
  `content_imports` / `content_import_pages` come back open on the copy and the I1 grant scenarios fail there. Production
  was checked read-only and is correct; on the copy the production grants were put back before the rerun.
- **Build lesson:** the first deploy (`da5e873`) failed the Vercel type check: `app/scripts/importacao/*.ts` import the
  root `postgres` package, which the app build does not install. `app/tsconfig.json` now excludes `scripts`. Locally a
  worktree hides this when it has a root `node_modules` junction; check with the junction removed.
- Checks after publication (read-only): the 10 `content_import*` functions are service-role only; `content_drafts`,
  `content_imports`, `content_import_pages`, `lesson_audio_history`, `lesson_audio_pending` have no anon/authenticated
  read; the three draft buckets are private; the import log still has its 2 earlier entries; pages, lessons, questions,
  Flashcards, topic links, site texts and the free deck have the same hashes as before. `/admin/importar/modelos-e-instrucoes`
  and its 53 downloads answer only to super_admin / content_admin (student 403, visitor to login), checked on the copy.

### 2026-12-15 — Material links to Meu Plano topics (80 links) + permanent admin check `/admin/vinculos` — PUBLISHED ON PRODUCTION

- Decided by Karina: 14/12 23:18Z (msg `1a276da027c85d94`, categories A–C, the check, section 6.1–6.5) and 15/12 01:17Z
  (msg `1a27746febf5f7fa`: production authorized once her conditions were validated, no new authorization needed).
- **Links (data only):** `schema-patch-vinculos-materiais-2026-12-14.sql` (category A, 30 links) and
  `schema-patch-vinculos-materiais-bc-2026-12-15.sql` (categories B + C, 50 links). Rows resolve by natural key and must
  match exactly one published row; re-running is a no-op; rollbacks delete by note. Counts after publication:
  Resumos 216/209/7, Revalida Up 190/190/0, Flashcards 190/190/0, AudioCards 190/190/0, MedVoice 170/164/6 —
  956 published, 943 linked, 13 without a link, all justified (none technical).
- **The 13 without a link (`material_link_exceptions`):** `excecao_intencional` — MedVoice Oftalmologia, Otorrinolaringologia,
  Urologia (area lessons) and Avaliação da Dor Torácica (Karina 15/12: broad lesson, not to be tied to SCA alone; stays
  published in Emergência); `sem_tema` — Resumos SCC, Osteoartrite, Neoplasias do SN, Anemia de Doença Crônica, Doença
  Celíaca, Transtornos Psicóticos, Abdome Agudo Hemorrágico + MedVoice Transtornos Psicóticos and Abdome Agudo
  Hemorrágico (Karina 15/12: kept published without a specific link, no new topic, no reclassification; may be
  reassessed by future incidence).
- **The check (`schema-patch-conferencia-vinculos-2026-12-15.sql` + rollback):** view `material_link_check` (both
  directions, recomputed live: a page or lesson created by hand also appears as "aguardando vinculação"), exceptions with
  a required justification, append-only `material_link_history` written by triggers on `topic_content`, the exceptions
  and the Revisão indications (actor, source painel/importação/patch/sistema, reason, before/after), and service-role
  RPCs (`material_link_create/move/delete`, `material_exception_set/clear`, `review_indication_set/clear`). Nothing is
  linked by name and a missing link never blocks a publication. Fórmula MedHelp and MemoreCards are out of the check.
  Admin page `/admin/vinculos` (content roles), dashboard tile, import detail section; `/admin/revalida-up` redirects there.
- **Revisão indicates the Resumo by pedagogical relevance, not link order** (Karina 15/12): `review_material_indications`
  (per exam question: any published Resumo; per topic: one of its own Resumos). `remediationForQuestions` reads the
  question's indication, then the topic's, then the old rules (first-linked Resumo, else Revalida Up, else the
  single-topic section fallback). Seeds: Revalida 2026.1 Q96 (Monoartrite Aguda) keeps the Artrite Infecciosa Resumo;
  AVC Isquêmico, Infecções Neurológicas, Doenças Orificiais and Estudos Epidemiológicos keep the Resumo they had (AIT,
  Meningites, Hemorroidas, Bioestatística are complementary). View `review_indication_check` warns (never blocks) when a
  topic gets a second Resumo without an indication. Revisão over all 5,338 questions: 4,958 unchanged, 370 move from
  Revalida Up to the topic's Resumo, 10 get a link for the first time, 0 lost, 0 other changes.
- **60D:** `matchFormulaPages` no longer matches by a `-resumos` stem (a new Resumo link would have pulled the Gota,
  Bioestatística and Câncer de Estômago Fórmula pages into the schedule); alias `torchs → infeccoes-congenitas`.
  Fórmula pages that match no topic still appear in the schedule; MemoreCards follow the topic's Revalida Up page.
  Fórmula-by-topic map identical before and after.
- **Order on 2026-12-15:** suite 2386 pass / 0 fail / 1 skip; copy 56322 reset from a fresh dump; conference → links A →
  links BC (≈0.3 s each); rollbacks in reverse returned `topic_content` to the same hash and the 25-key snapshot to
  identical; re-applied twice (no-op). Production: backup `parsed/vinculos-materiais-2026-12-15/publicacao/backup-prod-2026-12-15T0134Z`
  (296 tables); conference 01:37Z; push `ab33571` → deploy Ready; links A 01:47:49Z, BC 01:47:51Z; NOTIFY. Read-only checks:
  the production snapshot equals the rehearsal's after-state on all 25 keys (questions, classification, topics incidence /
  ranking / tiers, Flashcards, lessons and audio, pages, nav, free deck, progress, review schedule, attempts, study
  plans, 60D) and Revisão equals the rehearsal (0 differences). Local 55322 has the schema; its link data was refused by
  the guards because the local content is older than production (expected).
- Tests: `tests/conferencia-vinculos.test.ts`, `tests/medhelp60-cronograma.test.ts`, `tests/r1-topic-questions.test.ts`.
  Scripts: `scripts/vinculos-materiais-verificacao.ts`, `scripts/revisao-remediacao-verificacao.ts` (test environment only).

### 2026-12-15 — Material links project CLOSED by Karina (msg `1a2778e8fd5f02a6`): standing rules

Karina approved the final report and closed the project ("Não são necessárias novas alterações neste projeto"). She asked
that the approved decisions, exceptions and rules stay recorded here. They are binding for future work:

- **Revisão indication:** when a topic has more than one Resumo, Revisão indicates the one chosen for pedagogical
  relevance (`review_material_indications`), never the one that happens to be linked first. A question can have its
  own indication (Revalida 2026.1 Q96 → Artrite Infecciosa, because the question is about investigating septic
  arthritis, not diagnosing gout; Gota stays a complementary Resumo of Monoartrite Aguda). A topic that gets a second
  Resumo without an indication only raises a warning in `/admin/vinculos`.
- **Preservation in imports, updates and renames:** links point at stable ids (page id for Resumo / Revalida Up,
  Flashcards group id, lesson id for MedVoice; AudioCards follow their group), never at names. Content is updated in
  place, so its ids and links survive updates and imports; renaming a page, group or lesson never undoes a link. An
  import that replaces material must keep the same rows (in-place update), not delete and re-create them.
- **New materials without a link:** `material_link_check` is recomputed on every visit from the published materials,
  so a material published by an import OR created by hand appears as "aguardando vinculação" in `/admin/vinculos`, in
  the import's detail page and in the admin dashboard tile. It is a warning only: a missing link never blocks
  publication, and nothing is linked or suggested by name — the topic is always a person's choice.
- **Exceptions in force:** intentional — MedVoice Oftalmologia, Otorrinolaringologia, Urologia (area lessons, kept out of
  repeated Meu Plano scheduling) and Avaliação da Dor Torácica (broad differential of chest pain; stays published in
  Emergência); without a matching topic — Resumos SCC, Osteoartrite, Neoplasias do SN, Anemia de Doença Crônica,
  Doença Celíaca, Transtornos Psicóticos, Abdome Agudo Hemorrágico and MedVoice Transtornos Psicóticos and Abdome
  Agudo Hemorrágico (no new topic and no reclassification to link them; may be reassessed by future Revalida incidence).
- **Fórmula MedHelp and MemoreCards** stay out of this check; Karina will evaluate them separately once their content
  update is finished. Nothing to build for them until she asks.
