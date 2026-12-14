# App architecture and conventions

> Moved here word for word from `CLAUDE.md` on 2026-12-05, so that the always-loaded file stays short. Nothing below was reworded. The only new lines are this note, the headings marked "(heading added)", and any other blockquote that starts with "Note added".
>
> **What is here:** how the app is built: site structure, the schema summary, theme, admin roles and languages, the shadcn/Base UI workarounds, auth, data fetching, `scripts/run-sql.js`, and content rendering.
>
> **When to read it:** before changing schema, RLS, auth, roles, the admin panel, theme, data fetching or a content renderer. `CLAUDE.md` summarizes the rules from here that every session needs; this file has the full text and the reasons.
>
> **Adding to it:** put a new dated entry in the same style as the ones here (what changed, who decided it and when, commit, patch file, tests). `CLAUDE.md` gets a line only for a rule every session must follow.

## Site information architecture

- 12 medical specialties (Cardiologia, Pneumologia, Reumatologia, etc.)
- Each specialty has these per-specialty view types: main hub, `-resumos`, `-simulados`,
  `-formula`, and **Revalida Up** (`view='revalida-up'`, added 2026-06).
- Per-topic H5P quiz pages for each specialty
- MedVoice, Audiocards, and Flashcards are cross-cutting content tracks (each covers most specialties)
- MedHelp 60D is a date-gated content module. **As of 2026-06-20** it gates
  **Fórmula MedHelp** (`view='formula'`), MemoreCards, and Simulados 100Q.
  (Revalida Up was originally in 60D but was moved to day-1 main nav — see the swap
  note under *Decisions locked in*.)

## Decisions locked in: architecture and member UI (heading added)

- **Membership model**: cohort-based (not PMPro level-based). Two cohorts seeded:
  `revalida-2026-2` and `revalida-2027-1`. Both grant identical base content access;
  they differ only in time windows and when the MedHelp 60D module unlocks.

- **Notificações box on the Revalida home — the X only HIDES it (Karina 2026-11-20).** `profiles.home_notifications_hidden`
  (account-level, every device) via `actions/home-notifications.ts`; the bell shows "Mostrar notificações na página inicial"
  while it is hidden (BellFeed.homeHidden, only when there are announcements); the X leaves a notice with "Desfazer". Hiding
  NEVER dismisses, deletes or marks read: `announcement_dismissals` no longer filters anything (history; the patch turned the
  one earlier welcome dismissal into "box hidden"). Box ↔ bell sync through the `mhs:home-notifications` window event; for 10 s
  after a local change the bell ignores a stale feed. On phones the bell popover is `fixed inset-x-2` under the bell (a fixed
  right offset broke when the header icons changed). Patch: `schema-patch-home-notifications-hidden.sql` (+ rollback).

- **"Sair" must never run without a click (Karina 2026-11-26, `98cfa49`, LIVE).** `/auth/signout` is a GET route: a Next
  `<Link>` to it was loaded in advance and signed the account out on every device (her admin tab then refused every coupon
  save with "Não autenticado"). The route ignores preload requests and signs out THIS browser only (`scope: "local"`);
  every caller is `<a>` / `window.location.assign` — never `<Link>` or `router.push` (test refuses them).
  `/api/admin/coupons` answers with `errorKey` only (admin locale `coupons.*`), never a fixed sentence.

## Schema (see schema.sql for full DDL)

Tables and their purpose:

| Table | Purpose |
|---|---|
| `cohorts` | One row per exam cycle; holds `test_date` and membership window |
| `user_cohort_memberships` | User ↔ cohort join |
| `content_modules` | Named date-gated sections; `unlock_offset_days` drives the unlock date |
| `cohort_module_access` | Per-cohort unlock date for each module; trigger-maintained from `test_date` |
| `specialties` | 12 core specialties (seed rows in schema.sql) |
| `tracks` | Cross-cutting content series: `medvoice`, `audiocards`, `flashcards` |
| `pages` | All migrated pages; carries `specialty_id`, `view`, `track_id`, `content_module_id`, `notes` |
| `lessons` | One row per toggle (text-lesson / audio-lesson); `audio_url` nullable |
| `quiz_questions` | H5P QuestionSet → one row per MCQ; `answers` as JSONB `[{text, correct, feedback}]` |
| `flashcard_items` | H5P CoursePresentation+Dialogcards → one row per card; `text` / `answer`; `group_position` = slide index |
| `presentation_slides` | H5P CoursePresentation+AdvancedText/Image → one row per slide; for memorecards pages |
| `nav_items` | Blurb cards and link lists from hub pages; `target_page_id` null = incomplete |
| `review_schedule` | Unified SM-2 spaced-repetition state for the Revisão feature; one row per `(user, item_type, item_id)`, `item_type` ∈ flashcard/quiz_question/memorecard. Backfilled from `flashcard_progress`. Patch: `schema-patch-review-schedule.sql` |
| `ambassadors` | One row per contracted embaixador; carries `code` (?ref=), `coupon_id`, `status`, `contract_starts_on`/`contract_ends_on`, `commission_rate_bps`, and `access_cohort_id` (the "turma de acesso" that grants free access — NULL for non-student ambassadors). Patch: `schema-patch-ambassadors.sql` |
| `ambassador_clicks` | Referral-link landings, for the panel's click count and attribution disputes |
| `commissions` | The ledger. One `kind='sale'` row per attributed order plus negative `kind='adjustment'` rows for post-payout chargebacks. `rate_bps` is stamped at creation so rate changes never move history. Statuses are the contract's five: pendente/liberada/em_analise/paga/cancelada |
| `payouts` | One monthly repasse per ambassador; `nf_url` + status ladder already present so self-service withdrawal is a later form, not a migration |
| `flashcard_theme_topics` | Maps each flashcard theme `(specialty_id, group_label)` → `topics.id`, so `getWeightedRevalidaDeck` ranks themes by real incidence via a FK instead of fuzzy name-matching at query time (that silently dropped ~1 in 4 high-yield themes). Resolved offline by `scripts/backfill-flashcard-theme-topics.js` (exact + curated alias map); keyed by label (not card id) so it survives the full-replace flashcard regeneration — re-run the backfill after a regen. Patch: `schema-patch-flashcard-theme-topics.sql` |

**Access control** (RLS): pages with `content_module_id IS NULL` require active cohort
membership. Pages with a module set also require `cohort_module_access.unlock_date <= today`
for the user's cohort. Two helper functions (`user_has_active_membership`,
`user_has_module_access`) keep RLS policies readable.

**Track pages** get `track_id` set during import (identified by recursive `parent_id` walk from each track hub):
- medvoice: 19 pages (hub WP id 2985, slug `medvoice`)
- audiocards: 18 pages (hub WP id 3690, slug `audiocards`)
- flashcards: 18 pages (hub WP id 3767, slug `flashcards`)

Track pages may also carry `specialty_id` and `view`; the two fields are orthogonal.
The schema stores lessons as atomic toggle units; how they render (tabs, sub-pages, toggles)
is a frontend decision deferred to the new app.

## Theme requirements (non-negotiable)
- Light and dark mode supported from day one
- Semantic color tokens only; no literal colors in component code
- Theme defined in one central file (`theme.ts` or equivalent)
- WCAG AAA contrast for body text (7:1 minimum)
- User preference persisted in profiles table
  (`theme_preference`: 'light' | 'dark' | 'system'; default 'system')
- Apply theme inline before React hydration to prevent flash
- Brand purple shifts: `#7a1d91` (light mode), `#c084e8` (dark mode)
- Media (images, EKG strips) renders with subtle framing in dark mode

## Admin panel requirements

### Multi-admin support (built in from day 1, tiered when needed)

Schema designed for role-based access control from the start. For V1, only the
two operational roles are used (Justin + Karina). The other roles are defined
but unused until you need them.

**Roles:**
- `super_admin` — full access to everything (Justin, Karina)
- `content_admin` — edit pages, lessons, quizzes, modules, audio uploads; no
  access to payments, member PII beyond what's needed for content work
- `support_admin` — view member accounts, handle access issues, password resets,
  cohort assignments; no content editing or financial data
- `billing_admin` — manage payments, refunds, cohort dates, PagBank operations;
  no content access
- `member` — default for all signups; no admin access

**Schema:**
- `users.role` enum with values above; default `'member'`
- RLS policies use role checks (e.g., editing pages requires role IN 
  ('super_admin', 'content_admin'))
- Same authentication for all users; role determines what admin UI is visible
- Admins can also be members (e.g., Justin can hold a cohort membership for
  testing) — the role field is independent of cohort membership

**Future-proofing note:** if you ever need fine-grained permissions beyond
these tiers (e.g., "content admin who can edit lessons but not quizzes"),
migrate to a proper `roles` + `permissions` + `role_permissions` table
structure. Don't preemptively build that for V1.

### Admin panel bilingual support (Portuguese / English)

The admin UI must support a per-user language toggle. Justin reads Portuguese
slowly and needs English in the admin panel; Karina prefers Portuguese.

- All admin UI strings use i18n from day 1 (recommend `react-i18next` for React
  + Supabase stack)
- Translation files: `locales/admin/pt-BR.json`, `locales/admin/en.json`
- Toggle stored as `users.admin_locale` enum: `'pt-BR' | 'en'` (default `'pt-BR'`)
- Toggle accessible from the admin header (e.g., language icon in user menu)
- Switching takes effect immediately, persists across sessions and devices

**Critical:** never hardcode admin UI strings. Every label, button, error
message, table header, and tooltip in the admin panel goes through a
translation key from day 1. Retrofitting i18n later means touching every
component — much worse than the small overhead of doing it right initially.

### Member-facing site: Portuguese only (no i18n)

This is an intentional decision. The member-facing site (everything outside
`/admin`) will always be Portuguese only. No i18n infrastructure for
member-facing components. Strings are hardcoded in Portuguese directly in
components.

If this ever changes (e.g., expansion to other Portuguese-speaking markets or 
an English version for international Brazilian doctors abroad), revisit then.
For now: simpler is better.

## Frontend gotcha: shadcn v4 uses Base UI, not Radix

When CC ran `npx shadcn@latest`, it installed v4 components built on Base UI
(`@base-ui/react`) instead of Radix. Base UI does NOT support the `asChild` 
prop pattern that's standard in Radix-based shadcn.

**Workarounds used:**
- `<Button asChild><Link>` → `<Link className={buttonVariants(...)}>`
- `<DropdownMenuTrigger asChild><Button>` → directly-styled `<DropdownMenuTrigger>`
- `<DropdownMenuItem asChild><Link>` → `onClick={() => router.push(...)}` with `useRouter`

If a future session adds new shadcn components and hits "asChild is not a prop" 
errors, this is why. Either pin to an older shadcn version (Radix-based) for 
new installs, or apply the same workaround patterns.

## Frontend auth architecture

### Stack

- **Supabase Auth** (email/password) via `@supabase/ssr`
- **`createBrowserClient`** for client components (`lib/supabase/client.ts`)
- **`createServerClient`** for server components and middleware (`lib/supabase/server.ts`)
- **Next.js proxy** (`src/proxy.ts` — Next 16 renamed the `middleware` file convention to
  `proxy`) refreshes session cookies on every request; uses `auth.getUser()` (server-validated),
  not `getSession()` (cookie-only, unvalidated). Its matcher deliberately excludes `/api/*`.
- **`AuthProvider`** (`providers/auth-provider.tsx`) is the React context that holds
  `user` (Supabase `AuthUser`) and `profile` (our `profiles` table row); wraps all app routes

### Profiles table and auto-creation

Every `auth.users` INSERT fires `handle_new_user()` (SECURITY DEFINER trigger) which
inserts a `profiles` row. The `profiles` table extends auth with:
`role`, `admin_locale`, `theme_preference`, `display_name`.

### `current_user_role()` — why SECURITY DEFINER

RLS policies on `profiles` call `current_user_role()` to determine the acting role.
Without SECURITY DEFINER, evaluating those policies would try to read `profiles` again,
causing infinite recursion. The function is defined as SECURITY DEFINER so it reads
the table with superuser rights, bypassing RLS entirely.

**Never** call `current_user_role()` from client code — it only works server-side
(Postgres functions). Use `profile.role` from the React context instead.

### Role escalation prevention

The `profiles_update_own` RLS policy uses `WITH CHECK`:
```sql
current_user_role() IN ('super_admin') OR NEW.role = OLD.role
```
`current_user_role()` reads the stored value (pre-update), `NEW.role` is the
attempted value. A non-super_admin changing their own `role` fails this check.

### `USE_MOCK_DATA` flag

Set automatically in dev when `NEXT_PUBLIC_SUPABASE_URL` is absent.
Every auth call, query function, and middleware check gates on this flag.
Set `NEXT_PUBLIC_USE_MOCK_DATA=true` to force mock mode even with a Supabase URL.

### Side effects on profile load

`AuthProvider` calls `setTheme(profile.theme_preference)` and
`i18n.changeLanguage(profile.admin_locale)` immediately after fetching the profile.
`ThemeProvider` must be the outermost wrapper (it is) for `setTheme` to work here.

> Note added 2026-12-05: the `USE_MOCK_DATA` flag described above has worked only outside production builds since 2026-06-24. Both definitions (`app/src/proxy.ts` and `lib/mock-data.ts`) are gated on `NODE_ENV !== "production"`, so a stray flag in a production or preview environment cannot switch off auth.

> Note added 2026-12-05: in the section below, the subsection "TanStack Query + `lib/queries/`" is older than "CRITICAL: Always use server components for Supabase reads" and describes a pattern that member pages do not use. Where the two disagree, the server-component rule applies.

## Data fetching pattern

### CRITICAL: Always use server components for Supabase reads

`createBrowserClient` (from `@supabase/ssr`) hangs indefinitely on REST queries in
this app — the fetch initiates but never resolves. Root cause: concurrent token refresh
race condition between multiple browser client instances (refresh tokens are single-use).

**Rules:**
- All Supabase reads → `async` server components using `createClient()` from `lib/supabase/server.ts`
- Never use `useQuery` / TanStack Query hooks for Supabase reads in member-facing pages
- The only `"use client"` code that reads Supabase: `AuthProvider` (auth state subscription only)
- `lib/queries/` functions exist but are unused for member pages — don't reach for them

The server-side client works reliably (middleware proves this at ~400ms per request).

### TanStack Query + `lib/queries/`

All Supabase reads go through typed functions in `src/lib/queries/`:

```
lib/queries/
  profiles.ts      — getCurrentProfile(), useCurrentProfile()
  cohorts.ts       — getCurrentUserCohort(), getCohortModuleAccess(), use* hooks
  specialties.ts   — getSpecialties(), useSpecialties()
  pages.ts         — getPagesBySpecialty(), getPageBySlug(), use* hooks
  lessons.ts       — getLessonsForPage(), useLessonsForPage()
  quiz.ts          — getQuizQuestionsForPage(), useQuizQuestionsForPage()
  flashcards.ts    — getFlashcardsForPage(), useFlashcardsForPage()
  nav.ts           — getNavItemsForPage(), useNavItemsForPage()
  index.ts         — re-exports all of the above
```

Each file exports:
1. A query key constant (array) — use these for cache invalidation
2. An async fetch function — call directly in server components or mutations
3. A `use*` hook wrapping `useQuery` from TanStack Query v5

### Mock bypass pattern

Every fetch function checks `USE_MOCK_DATA` first and returns mock data
without hitting Supabase. This lets the entire UI run offline in dev.

```ts
export async function getLessonsForPage(pageId: number): Promise<Lesson[]> {
  if (USE_MOCK_DATA) return MOCK_LESSONS.filter((l) => l.page_id === pageId);
  const supabase = createClient();
  const { data, error } = await supabase.from("lessons").select("*")...
  if (error) throw error;
  return data ?? [];
}
```

### staleTime defaults

- Reference data (specialties, tracks): 60 min
- Cohort / module access: 10 min
- Content (pages, lessons, quiz, flashcards, nav): 5 min
- Profile: 5 min

## Running migration SQL files

> Note added 2026-12-05: the "PERMANENT RULE — rehearse in the test environment, never on production" (Karina 2026-11-29) that opened this section stays in `CLAUDE.md`, word for word, so every session reads it.

Use `scripts/run-sql.js` to execute any of the `parsed/*.sql` files against Supabase
in a single atomic transaction — the whole file succeeds or rolls back entirely.

**One-time setup:**
1. `npm install` from `medhelpspace/` (installs the `postgres` package)
2. Add your DB password to `app/.env.local`:
   ```
   SUPABASE_DB_PASSWORD=<password from Supabase dashboard → Project Settings → Database>
   ```

**Usage:**
```bash
node scripts/run-sql.js parsed/pages.sql
node scripts/run-sql.js parsed/lessons.sql
node scripts/run-sql.js schema-patch-001.sql
```

The script connects via the direct Postgres URL (`db.<project-ref>.supabase.co:5432`),
derived automatically from `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_DB_PASSWORD`.
To use the Transaction Pooler instead, set `DATABASE_URL` directly in `app/.env.local`.
(The direct `db.<ref>.supabase.co` host no longer resolves — `DATABASE_URL` via the
pooler is the working path.)

**Apply every patch to BOTH databases.** `app/.env.development.local` overrides `.env.local`
in dev, so `npm run dev` talks to the **local** Supabase while `run-sql.js` targets **prod**.
A patch applied only to prod makes dev fail with PostgREST `PGRST205 ... not found in the
schema cache`, which looks exactly like a stale-cache bug but isn't:

```bash
node scripts/run-sql.js schema-patch-foo.sql                            # prod
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres" \
  node scripts/run-sql.js schema-patch-foo.sql                         # local
```

Local PostgREST does not auto-reload; follow up with `NOTIFY pgrst, 'reload schema';`.

## Content rendering design decisions (locked in)

### Text-lesson pages (220 pages) — BUILT
- `TextLessonRenderer` (server) + `LessonSidebar` (client, IntersectionObserver)
- Section anchors: `id="section-{lesson.id}"` with `scroll-mt-24`
- Mobile: hamburger toggle above content; desktop: sticky left sidebar (w-52)
- "Próxima seção" link at bottom of each section except the last
- Audio player: **not yet added** — fetch `audio_url` per lesson, show `<audio>` when set

### H5P quiz pages (204 pages)
- One question at a time with next/prev navigation
- Immediate feedback after each answer (correct/incorrect + explanation)
- Score summary at end with breakdown
- "Refazer as erradas" (retry incorrect) button after summary
- Store quiz attempt history per-user — surface "last score" on hub pages
- Explanations come from the H5P parameters extracted during migration

### Plain-content pages (473 pages) — BUILT
- `PlainContentRenderer` (server) + `TocPanel` (client, IntersectionObserver)
- Auto-TOC: 3+ `<h2>`/`<h3>` headings → sticky right-side TOC; otherwise pure prose
- Heading IDs injected server-side (slugified, dedup-aware)
- WP inline `#b046e9` color → `.prose-brand-color` class (remapped in processHtml)

### Flashcards (3,506 items across ~12 decks)
- Card flip interaction: click/tap or space to flip
- After flip: "Errei" / "Acertei" buttons (self-assessment)
- Respect group_position from migration — render groups separately with 
  group_la

> Note added 2026-12-05: the original text ended here, in the middle of a word (`group_la`). It has been cut off like this since the first commit of `CLAUDE.md`, so nothing was lost in the move.

## Content preview before publishing — Etapas 1+2 — TEST ENVIRONMENT ONLY (2026-12-10)

Karina asked on 2026-12-10 (thread 1a2610761e9f7009) for "Pré-visualizar" in the admin content editors. She approved the plan
and authorized ONLY Etapa 1 (shared base) and Etapa 2 (lessons in the Editor completo: Resumos, Fórmula MedHelp,
Revalida Up, MedVoice, MedHelp 60D content pages), test environment only, with 9 extra conditions (18:33Z). Nothing is in
production; Etapas 3–7 are not authorized. Branch `wt/previa-editores`, commit d16aa4a (not pushed).

**Schema** — `schema-patch-previa-conteudo-etapa1.sql` (LOCAL only; rollback `schema-patch-previa-conteudo-etapa1-rollback.sql`,
which refuses once `content_versions` has rows). Only new objects:
- `content_drafts` (one draft per page: `payload`, `base` = the page as published when the draft started, `revision`)
  and `content_versions` (before/after snapshot of every publication, `source` editor|restore, `retired_lesson_ids`).
  RLS on, no policies, revoked from anon/authenticated: server only (service role).
- `content_page_snapshot(page)`, `content_draft_publish(page, revision, user, accept_live)`,
  `content_version_to_draft(page, version, user)`; service_role only, `lock_timeout 3s`, advisory lock per page.
- Publish: refuses a stale revision (DRAFT_CHANGED) and a page changed since the draft started (BASE_CHANGED, the editor
  shows the field-level differences and "Publicar meu rascunho mesmo assim" accepts only the exact state shown);
  lessons updated IN PLACE by id, two-phase reorder (UNIQUE(page_id, position) is not deferrable); a removed lesson moves
  to `retirados-<slug>` (draft page created if missing) — never deleted; generated AudioCard transcripts untouched.

**Which pages** — `isDraftEligible`: `plain-content` pages, and `text-lesson`/`audio-lesson` pages except the AudioCards
track (2). Every other editor still publishes on save (see below).

**Editor** (`/admin/pages/[id]/edit`) — autosave 1 s after typing with compare-and-set on the revision; status line
"Salvando rascunho..." / "Rascunho salvo" / "Alterações não publicadas", visible save error with retry, a second tab
stops with "Este rascunho foi alterado em outra aba…" and never overwrites; sticky bar "Cancelar alterações"
(confirmation) / "Pré-visualizar" / "Salvar e publicar" (confirmation dialog); `beforeunload` warning; pages list shows
"Rascunho pendente".

**Preview** — `/admin/pages/[id]/previa` frames `/app/previa-conteudo/[pageId]` (Computador 1280, Tablet 820, Celular 390;
`?tema=claro|escuro` forced without touching the stored theme). The route renders `ContentPageView`, the same body the
student route renders (moved out of `app/app/[specialty]/[slug]/page.tsx`), from the draft. Isolation:
- server: `proxy.ts` sets `x-mhs-previa: 1` on that path (and strips it everywhere else); `isPreviewRequest()` makes every
  study write action return without writing (lesson completion/progress, flashcard attempts/SM-2, quiz attempt helpers,
  review, review mode, 60D check, notifications, home notifications) and the inline-edit actions throw. Verified by
  calling `recordLessonCompletion`/`saveLessonPosition` directly with the preview URL (nothing written) and the student
  URL (written, then removed);
- route gated to super_admin/content_admin (a member gets the 404 page, no title naming the route), `noindex`;
- client: `PreviewModeProvider` guards in the players and buttons; `PreviewGuard` disables links leaving the page and
  fakes non-GET `/api/*` calls (visit tracking, quiz-attempt route, tips). The `/api` routes themselves are guarded only
  on the client; quizzes are not previewable until Etapa 3.

**Edição rápida (condition 2)** — until Etapa 5 it is REFUSED on a page that has an Editor-completo draft
(`PAGE_HAS_DRAFT`, toast "Esta página tem alterações não publicadas no Editor completo…"); same refusal in
`updatePageMetadata`, `updateLessons`, `savePageBody`. Without a draft it still publishes at once, as before.

**Files (condition 4)** — the audio upload stores a new file under a unique path and returns its URL; on draft pages the
URL lives in the draft until publication, the published file is never replaced, and every version keeps the previous
`audio_url`. Not exercised in the test environment, to keep test files off the production CDN. The page editor has no
image upload.

**Restore (condition 5)** — `scripts/restaurar-versao-conteudo.js --pagina <slug>` lists versions (read only); `--versao N`
shows the differences; `--por <admin e-mail> --rascunho [--publicar]` turns "the page before publication N" into a draft
(published from the editor or with `--publicar`), so ids, completions, review schedules and Meu Plano links stay; the
restore is itself a version (`source restore`). Rehearsed locally: original text back byte for byte, lesson id and
3 completions kept.

**Still publishing immediately** (condition 7): Editor completo of question/simulado pages, Flashcards, AudioCards
(track 2), hubs; navigation names, specialties, menus; Edição rápida on pages without a draft; questions' quick edits.
Site texts, store texts and e-mail templates keep their own draft/preview.

**Found and fixed in the preview** — the editor saves dividers as `<hr class="my-4 border-border">` and the Revalida Up
splitter matched only `<hr>`, so a Revalida Up page saved through the editor showed as ONE slide. `lib/revalida-up-split.ts`
accepts attributes. Read-only check on production (2026-12-10): 6 published Revalida Up pages are affected today
(malformacoes-congenitas, cardiopatia-congenita, triagem-neonatal, valvopatias, tireotoxicose, fibromialgia).

Tests: `tests/previa-conteudo-etapas-1-2.test.ts` (20) + updated source tests; suite 1645, 1644 pass, 0 fail, 1 skip.

### Content preview Etapas 1+2 — PUBLISHED on production (Karina 2026-12-10)

- Karina authorized production (message 1a2618fdc7cdc981) after the final checks (MedVoice audio in an isolated test
  storage, `BUNNY_CDN_BASE` with the production fallback and random file names; Fórmula/60D preview with no writes;
  autosave and cancel races — commit a209717, 4 more tests, 24 in `tests/previa-conteudo-etapas-1-2.test.ts`).
- `schema-patch-previa-conteudo-etapa1.sql` applied on production 2026-12-10 18h52 BRT (rehearsed on the prod copy first:
  0.24 s, rollback + re-apply, publish-in-place and version restore). Code in version 74138b7, 18h54 BRT. Read-only check
  after: both tables have RLS on, no grants to anon/authenticated, the three functions executable only by service_role,
  0 drafts/versions. Rollback: `schema-patch-previa-conteudo-etapa1-rollback.sql` (refuses once versions exist) +
  redeploy of 35edf12.
- The Revalida Up splitter fix (`lib/revalida-up-split.ts`) was published separately the same day at 18h04 BRT.
- Etapas 3–7 are NOT authorized. Before Etapa 3 Karina gets a proposal on answer-key changes for answered questions
  (`quiz_attempts` stores only `is_correct`, so past attempts are never recalculated).

## Content preview Etapa 3 — Questões and Simulados — built in the test environment (Karina 2026-12-10); production: see the 2026-12-11 entry below

Karina's message 1a2625f49246b221 (thread 1a2610761e9f7009, 23:52Z) closed Etapas 1+2, answered the two answer-key
questions (1: SIM, past answers are never recalculated; 2: SIM, with criteria) and authorized Etapa 3 in the test
environment only. Etapas 4–7 and production are NOT authorized. Branch `wt/previa-etapa3` (from origin/main dcf2e37),
commits 838a86b, 529f60c, 931e9b6, 019c233 — not pushed.

**Her criteria (binding)** — same record: spelling, formatting, transcription of the stem or alternatives, comment
updates, answer keys registered incorrectly, official Inep rectifications. "Publicar como questão nova" only for an
actual replacement or a substantial change of content; a simple key correction of an official Revalida question never
creates a new question, a duplicate or a change in topic incidence. The editor shows previous key, new key, answers
already recorded, consequences and the options; the history keeps date, time, author and (preferably) the reason.
Earlier answers and results stay as recorded; new answers use the updated key. Student notice, her text word for word:
"Gabarito atualizado" / "O gabarito desta questão foi atualizado após a sua resposta. O resultado original foi
preservado. Consulte o gabarito e o comentário atualizados." — only when the change came after the student's answer.

**Schema** — `schema-patch-previa-conteudo-etapa3.sql` (LOCAL only; rehearsed on the production copy). New table
`quiz_answer_key_changes` (question, new question, page, content version, kind `correcao_cadastro` | `retificacao_inep` |
`questao_nova` | `sem_respostas`, previous/new key, answers recorded, reason, author, time; RLS on, server only).
`quiz_answer_key_changed(before, after)`: a change only when another alternative is correct — reordering the
alternatives (key travels with its text) and fixing the wording of the correct one in place are not changes; a
different alternative marked correct and moved into the old letter is. `content_draft_key_changes(page)`.
`content_page_snapshot` adds `questions` for question pages. `content_draft_publish(page, revision, user, accept_live,
key_decisions)`: validates every question (INVALID_QUESTION), refuses an answered key change without a decision
(KEY_CHANGE_UNCONFIRMED) and "new" on an official question (KEY_CHANGE_OFFICIAL_SAME_RECORD); questions updated in place
by id (two-phase reorder); removed or renewed questions go through `archive_or_delete_quiz_questions` (answered → arquivo
with their answers). `quiz_attempts` is never updated or deleted. Rollback
`schema-patch-previa-conteudo-etapa3-rollback.sql` refuses while the key-change history has rows or a draft holds
questions; the Etapa 1 rollback now also refuses while any draft exists (her item 7b).

**Which pages** — `isDraftEligible`: `h5p-quiz` pages outside Flashcards (track 3), except `questoes-arquivadas` and
`retirados-*`: Questões, Pegada INEP, mini simulados and the MedHelp 60D Simulados 100Q.

**Editor / preview / student** — the quiz editor feeds the draft (alternatives can be moved; the key moves with its
text); the publication dialog lists each answered key change with the five items and both options (official questions:
same record only), type and reason. The preview answers questions from the draft with nothing recorded (player in preview
mode, PreviewGuard, and `/api/quiz-attempt` refuses requests whose Referer is the preview path); it reads nothing of the
viewer's record. Direct saves (`updateQuizQuestions`, Edição rápida of question fields and alternatives) are refused
while the page has a draft. The notice (`components/content/key-updated-notice.tsx`, text in
`lib/quiz/key-update-text.ts`, loader `lib/quiz/key-update-notices.ts`) shows on the question, in the simulado result
list and in the Revisão session, with the key of the earlier answer next to the current one.

**Preserved** — simulado results and runs (ids kept; nothing in `quiz_attempts`/`quiz_runs` changes), Meu Plano topic
links (derived from `exam_question_id`, and official questions always stay in the same record), Revisão rows, the 60D
Simulados 100Q (a removed question freezes the 60D result through the archive function), and the free simulado (retired
2026-12-10; its own table, sync removed — no draft can reach it).

**Tests** — `tests/previa-conteudo-etapa3.test.ts` (12); suite 1683, 1682 pass, 0 fail, 1 skip; `tsc` clean except the two
known test files. `scripts/previa-etapa3-cenarios.js` 37/37 on local and on the production copy (refreshed from a
read-only dump 2026-12-10), patch + rollback + re-apply rehearsed there, both rollbacks verified to refuse with history or
drafts present. Browser check on local (desktop/tablet/phone, light/dark): key change B→C confirmed as "correção de
cadastro" with reason, same id, student's earlier result unchanged and the notice shown; preview answers left
`quiz_attempts` unchanged; official question offered same record only. Prints:
`parsed/editor-preview-2026-12-10/prints-etapa-3/`.

**Item 7 answers** — (a) unpublished audio is NOT access-controlled: files go to the public CDN under a random,
unguessable path and are linked nowhere until publication; (b) the rollbacks refuse while drafts or history exist, and a
code-only revert leaves the tables and their data as they are.

## Content preview Etapa 3 — Karina's 11/12 conditions and PRODUCTION publication (Karina 2026-12-11)

Karina's message 1a26323ca7dda842 (thread 1a2610761e9f7009, 2026-12-11 03:26Z) approved Etapa 3 (1: SIM), authorized
production "após as verificações complementares" (2: SIM), decided that an Inep annulment keeps the same record with no
recalculation (3: SIM) and that draft audio gets protected storage planned inside Etapa 4 (4: SIM — not an authorization
to start Etapa 4). Etapas 4–7 and the Word import (thread 1a262695c04f4aa6) still need her specific authorization.

**What was added for her points** — commits 898343c, d2544d5, fb14634 on `wt/previa-etapa3`:
- Official Revalida questions keep the Inep booklet order and letters: in draft mode the editor hides add / move /
  remove alternative for them, and `content_draft_publish` refuses a changed alternative count (`OFFICIAL_ALTERNATIVES`).
- Written letters: `quiz_answer_letter_mismatches(answers)` lists positions whose "(X)" at the start of the text differs
  from the letter shown; publish refuses them (`LETTER_MISMATCH`, with position and letters) and the editor warns inline.
  `quiz_answer_text_core` strips that letter, so relabeling letters on a reorder of a non-official question is not a
  key change. On production one existing case: 2025.1 Q76 on `neoplasias-em-dermatologia` (alternative D repeats
  "(C) carcinoma basocelular."), 0 answers — proposed to Karina as a closed question; untouched until she answers.
- A reason is MANDATORY for every key change and annulment; when a key changes, the publication dialog shows her six-item
  reminder (comentário, análise das incorretas, comentários individuais, Pega Revalida, Resumo-chave, referências). No AI,
  nothing changes automatically.
- Inep annulment: the "Anulada pelo Inep" box on an official question's draft updates `exam_questions.annulled` in place
  at publication (same question, ids, links and answers; nothing recalculated), logged in `quiz_answer_key_changes` as
  `anulacao_inep` / `anulacao_revertida` (decision key `a<question id>`). A student who answered before sees "Questão
  anulada pelo Inep" (text proposed by us, pending her yes/no). Existing annulled handling (title "· Anulada", Revisão,
  Simulados) is unchanged.
- Change during an open simulado: the player sends the key it showed (`keySeen`, `lib/quiz/key-seen.ts`); `/api/quiz-attempt`
  answers 409 without recording when that key changed since, and the player asks the student to refresh the question
  ("Atualizar questão") and answer again. The comparison runs only for a viewer who may open the question's own page
  (staff; or published page + active enrollment + module access; or the 60D-only gate), so the 409 cannot reveal the key
  of a question the viewer cannot open.
- History is safe by construction: `quiz_attempts` stores only right/wrong at answer time, so reordering alternatives or
  correcting a key never rewrites an earlier result. Free simulado (retired) and the 50 free Flashcards are not reachable
  from the editor (scenario S15).

**Production** — backup: read-only `pg_dump` of the public schema 2026-12-11 03:48Z
(`parsed/editor-preview-2026-12-10/backup-prod-etapa3/`, plus the live function definitions before the patch). Rehearsal
on the production copy restored from that dump: patch 116–164 ms, re-applied without change, scenarios 60/60, data
checksums unchanged, rollback restores the live functions byte for byte and can run twice. Apply the patch and rollback
with LF line endings (the worktree checkout is CRLF; carriage returns would end up inside the function bodies). Patch
applied to production 2026-12-11 03:52:57Z (00:52 BRT), 2.1 s, 16 content/history tables identical before and after
(read-only fingerprint), 78 annulled official questions unchanged; local applied + schema reload. Code: this branch
pushed to origin/main.

**Tests** — suite 1691: 1690 pass, 0 fail, 1 skip; `tests/previa-conteudo-etapa3.test.ts` 20; `tsc` clean except the two
known test files; `scripts/previa-etapa3-cenarios.js` 60/60 local and on the production copy. Browser check on local:
official editor lock + annulled box, mandatory reason + reminder, annulment published and the student notice on a phone,
key changed during a simulado (409 → alert → refresh → answer recorded on the new key), letter warning on 2025.1 Q76.
Prints: `parsed/editor-preview-2026-12-10/prints-etapa-3-final/`.

## Content preview Etapa 3 — technical record, Karina's 11/12 answers and the annulled-question complement (Karina 2026-12-11)

Karina's messages 1a266a74a8041a5f and 1a266aad9229ad6d (thread 1a2610761e9f7009, 2026-12-11 19:49Z / 19:53Z) closed
Etapa 3 and asked for this record (her item 5); 1a2671650ebba505 (import thread, 21:50Z) authorized the annulled-question
presentation fix in the TEST ENVIRONMENT ONLY, as a complement of Etapa 3. Etapas 4–7, the production publication of
the complement and the Word import I1 on production each still need her specific OK.

**Etapa 3 as published (her item 5)** — version: origin/main f00040b (code 898343c..fb14634 on `wt/previa-etapa3`);
patch `schema-patch-previa-conteudo-etapa3.sql` applied to production 2026-12-11 03:52:57Z (00:52 BRT), code live 00:55
BRT; rollback `schema-patch-previa-conteudo-etapa3-rollback.sql` (refuses while the key-change history has rows or a
draft holds questions; apply with LF line endings). Rules, checks and tests: the two entries above. Key / annulment
rules: an official Revalida question always keeps the same record (key correction, Inep rectification and Inep annulment
alike); "questão nova" only for a real replacement; reason mandatory; earlier answers never recalculated. History
protections: `quiz_attempts` stores only right/wrong at answer time and is never updated or deleted; reordering
alternatives moves the key with its text (`quiz_answer_key_changed`), so a reorder is not a key change and an earlier
result never points at another alternative.

**Q76 2025.1 alternative D (her Q2 SIM)** — `scripts/apply-q76-2025-1-alternativa-d-2026-12-11.js`, natural key page
`neoplasias-em-dermatologia` + 2025.1/76: alternative D `(C) carcinoma basocelular.` → `(D) carcinoma espinocelular.` in
place (same record, key A unchanged, D's comment already about carcinoma espinocelular), 23 checks, rollback written
first (`parsed/previa-etapa3-ajustes/rollback-q76-{local,prod}.sql`). Applied local and production 2026-12-11 ~19h10 BRT.
The page stays a draft (retired 26/06/2026 by the Drive refresh; 0 answers, no nav, not in Meu Plano, no Revisão rows),
kept because retired content is never deleted. Ledger P68, doc B v37.

**References (her item 3)** — references inside comments are internal only, everywhere (Questões, Simulados, 60D): no
change to what students see.

**Etapa 4 scope as she defined it (item 6, NOT authorized)** — protected storage for draft audio, plus full preservation
of Flashcards: the SRS algorithm, the 4 buttons, intervals, histories, schedules, "De novo" recovery, the AudioCards
sync, the 50 free cards, Meu Plano and Revisão.

**Annulled-question complement — TEST ENVIRONMENT ONLY** — branch `wt/previa-etapa3-ajustes` commit 3559aee (not pushed,
no schema change):
- `lib/quiz/annulled.ts`: the annulment comes from `exam_questions.annulled` (shared by every copy); `annulledStatement`
  adds or removes " · Anulada" in the statement heading so the title mark follows the registration on every copy.
- Player (Questões, topic view, mini simulados, 60D Simulados 100Q) and Revisão: after answering an annulled question no
  alternative is shown as the official key and nothing says the answer is wrong (the chosen alternative is highlighted
  neutrally); one box "Questão anulada pelo Inep" / "Não há gabarito oficial vigente. Consulte o comentário."; comment,
  analysis, PEGA and Resumo-chave unchanged; the internal alternative stays in the record.
- New notice, her text word for word: "A informação de anulação desta questão foi atualizada na plataforma após a sua
  resposta. Seu resultado anterior foi preservado. Consulte o comentário atualizado." — only when the annulment was logged
  after the student's first answer to ANY copy of the question (`pickNoticeForCopies`); questions already annulled before
  the answer show only the box.
- Annulment during an open simulado: the player sends `annulledSeen`; the route records the answer (no 409, nothing lost)
  and returns `annulledNow`, and the player switches to the annulled presentation in place.
- Counting is UNCHANGED (her item 3: explain and propose first): an annulled question is still graded by the internal
  alternative in Questões oficiais, Revisão, stats, mini simulados, 60D Simulados 100Q and Meu Plano. Production
  2026-12-11: 78 annulled official questions, 11 answers by 2 accounts (9 recorded wrong), none in mini simulados or 60D.
- Copies: the annulment is one flag for every copy; a key correction is per record (`quiz_answer_key_changes`).
- Admin hints (pt-BR + en) updated; import templates say "alternativa utilizada internamente para cadastro"
  (`wt/importacao-i1` 9a4db40).
- Tests: `tests/previa-etapa3-anuladas.test.ts` (7) + `previa-conteudo-etapa3.test.ts`; suite 1698: 1697 pass, 0 fail, 1
  skip; `tsc` clean except the two known test files. Browser check on local (desktop + 375 px): prints
  `parsed/previa-etapa3-ajustes/prints/01–09`.

## Annulled questions — counting rule, Revisão holds, joint key correction of copies and the 2 headings (Karina 2026-12-11)

Karina's answers 1a26770f767ffb01 (thread 1a2610761e9f7009, 2026-12-11 23:29Z) to report r1860631277522325068. Everything
below is in the TEST ENVIRONMENT ONLY: "Nenhuma nova publicação em produção está autorizada neste momento." Her Q5: the
annulled presentation (3559aee) goes to production together with the counting rule, after validation and her OK. Etapas
4–7 and the Word import stay separate and unauthorized.

**Q1 SIM — presentation approved as built** (3559aee): neutral selection, no official key, the "Questão anulada pelo
Inep" box; the "atualizada na plataforma após a sua resposta" notice only when the student answered before the
annulment; an annulment during a session with no earlier answer shows the box without the notice.

**Q2 SIM — counting rule** (`wt/previa-etapa3-ajustes` efd017f, not pushed): an answer to an annulled question counts as
studied, never as right or wrong, and is left out of every denominator. Her example: 10 answered, 1 annulled, 7 right, 2
wrong → 7/9 = 77,8%; a session with only annulled answers shows no percentage.
- Database: `quiz_attempts.annulled` + nullable `is_correct`; a BEFORE INSERT trigger (`quiz_attempts_classify_annulled`)
  reads `exam_questions.annulled` and records the answer as annulled whatever the browser sent; CHECKs
  `quiz_attempts_annulled_unscored` and `quiz_attempts_annulled_no_error_category`. Earlier answers are NOT recalculated:
  an answer recorded before the annulment keeps its verdict.
- Revisão: no new schedule or error from an annulled answer; a pending schedule is put on hold (`suspended` +
  `review_schedule_annulment_holds`), untouched otherwise, so no recovery is forced; reverting the annulment lifts
  exactly those holds. A schedule the student suspended is not taken over.
- Meu Plano / Relatório / topic stats: annulled answers count as studied and stay out of accuracy (`validAnswered`);
  Relatório shows "N válidas para o desempenho · 1 resposta a questão anulada pelo Inep, sem acerto ou erro."
- Simulados (mini + 60D 100Q): `medhelp60_simulado_results.annulled`, % = right / (answered − annulled); frozen
  results untouched. Today no simulado question is a copy of an official exam question (prod and local), so this is
  protection for future annulments; scenario C7 and print 10 use a test-only copy.
- Patch `schema-patch-anuladas-contabilizacao.sql` (+ `-rollback.sql`, which refuses while annulled rows exist), applied
  to the LOCAL database only (16 holds created there). Scenarios `scripts/anuladas-contabilizacao-cenarios.js` 27/27.

**Q3 SIM — key correction applies to every copy** (92dd0ae): triggers on `quiz_answer_key_changes` carry a key correction
of an official question to its other copies by position, in place, in the same transaction (ids, topics, answers,
results, Meu Plano, Revisão preserved), one log row per copy (`propagated_from` → the source row, date, time, author,
reason, kind, its own answers) and a `content_versions` row (`source = 'gabarito_copia'`). A draft open on a copy's page,
a differing copy on the same page, or a different number of alternatives refuses the whole publication
(`KEY_COPIES_BLOCKED`); an unpublished copy keeps its status. `content_draft_key_changes` counts answers across copies
(the kind is asked when any copy was answered) and lists the copies; the publish dialog shows them (12 admin keys, pt-BR
+ en). It works with both versions of `content_draft_publish` (prod Etapa 3, local Etapa 3 + import I1), so the import and
the future Edição rápida go through it. Patch `schema-patch-gabarito-copias.sql` (+ rollback), LOCAL only. Scenarios
`scripts/gabarito-copias-cenarios.js` 24/24. Data: 79 official questions have 2–3 copies, none with differing keys.

**Q4 NÃO — headings only**: "Análise das alternativas incorretas:" → "Análise das alternativas:" in the comments of the
annulled 2024.2 Q37 (trauma-atendimento-inicial-e-vias-aereas) and 2022.2 Q61 (transtorno-alimentares), medical content
byte-identical. `scripts/apply-titulo-analise-alternativas-anuladas-2026-12-11.js`, natural key, 40 checks, rollback
written first; applied LOCAL only. Contradiction reported to her as a closed question: the Q37 comment does not mention
the annulment and says "A letra (B) é a melhor alternativa".

**Validation**: suite 1710: 1709 pass, 0 fail, 1 skip; `tsc` clean except the two known test files; regression scenarios
`previa-etapa3-cenarios.js` 59/59, import `importacao-i1-cenarios.js` 32/32 and complement 30/30 on the local database;
/mobile-check of the Relatório, results and publish dialog at 375/414/768 clean. Prints
`parsed/previa-etapa3-ajustes/prints-contabilizacao/01–13`. Ledger P-entry and doc B only when production is authorized.

## Content preview Etapa 4 — Flashcards / AudioCards through drafts + protected audio — TEST ENVIRONMENT ONLY (Karina 2026-12-12)

Karina authorized Etapas 4–7 for the test environment on 2026-12-12 (e-mail 1a26bfcb35ea7fdb, no per-stage OK needed,
NO production without her specific approval). Branch `wt/previa-etapa4` (0b3603a DB, 01ffb50 deck editor, 51ebdeb
protected audio), integrated with Etapas 5 and 6 on `wt/previa-integracao`. Not pushed. Nothing is in production.

**Decks through drafts** — a Flashcards page (h5p-quiz, track 3, slug not `retirados-*`) is now draft-eligible. The draft
payload gains `groups [{id|null, key, label}]` and `cards [{id|null, group_key, text, answer, image_url, tip}]`
(`content_page_snapshot` adds them). Publication = `content_flashcard_draft_publish` (internal `content_flashcard_apply`):
cards are updated IN PLACE by id (study records, review schedule and the free deck keep pointing at them); a card the
draft removes MOVES to the deck's `retirados-<slug>` page, never deleted; the 50 free-deck cards cannot be removed or
moved (`FREE_DECK_CARD`); existing group names are read-only (`INVALID_GROUP`, navigation names follow `topics.name`);
a group linked to an AudioCard cannot be removed (`GROUP_REMOVED`). `updateFlashcards` (the old editor save) no longer
deletes anything. The publish dialog shows the AudioCard transcript the publication would generate
(`content_flashcard_draft_audiocards`, a rolled-back sub-transaction) and asks the change type.

**Protected audio** — a new recording uploaded into a draft goes to the private bucket `audio-rascunho`; the draft holds
`rascunho-audio:<path>` and the preview plays it through a 1-hour signed address. Only at publication is the file copied
to the CDN under a new name (`admin-audio/<slug>/<time>-<uuid>-<name>`); a failed publication deletes the CDN copies and
restores the draft. The trigger `lessons_refuse_draft_audio_ref` makes it impossible for a `rascunho-audio:` value to
reach `lessons`. AudioCards (not draft pages) get "Publicar áudio / Descartar" through `lesson_audio_pending` and a
restorable history (`lesson_audio_pending_publish`, `lesson_audio_restore`, `lesson_audio_history`). In the test
environment Bunny is replaced by `scripts/armazenamento-teste-audio.js` (port 5480): production storage is never written.

**Edição rápida × decks (2026-12-12, integration d3414b2)** — while a deck has a draft, a quick edit of a card's front or
back goes INTO that draft by card id (same FIELD_CHANGED rule as Etapa 5) and the page in Edição rápida shows the draft's
text; a deck with no draft keeps the direct save with its change type, as before.

**Restore × decks** — Etapa 6's `content_version_restore_to_draft` handles decks: cards come back by id (from
`retirados-*` when retired), missing ones are recreated, free-deck cards are always kept; a restore never switches a page
between deck and non-deck.

**Schema** — `schema-patch-previa-conteudo-etapa4.sql` (+ `-rollback.sql`, which refuses while a draft names
`rascunho-audio`), applied to the LOCAL database only, idempotent.

**Tests** — `tests/previa-conteudo-etapa4.test.ts` (15); `scripts/previa-etapa4-cenarios.js` (34 checks, rolled back,
incl. F8 deck restore). Integration branch: suite 1796 (1795 pass, 0 fail, 1 skip); scenarios etapa3 59, etapa4 34,
etapa5 70, etapa6 96, gabarito-copias 24, anuladas 27.

## Content preview — Etapa 6, version history and restore — TEST ENVIRONMENT ONLY (2026-12-12)

Karina authorized Etapa 6 of the approved plan (section 4 + the Etapa 6 row) for the test environment only on 2026-12-12.
Branch `wt/previa-etapa6` (from 402dbc5, not pushed). Nothing is in production; Etapas 4, 5 and 7 are not part of this.

**What "version N" means** (decided here, one meaning everywhere): the page as it was PUBLISHED BY publication N
(`content_versions.after_snapshot`). The history lists it, the preview of "v N" renders it, "Restaurar esta versão"
brings it back. The one state that is not the "after" of a version is the page before the first recorded publication
(the original text): it is version 0 (the `before_snapshot` of the lowest version), and a restore of it records
`restored_from = 0`. The Etapa 1 function `content_version_to_draft` (restores the BEFORE of publication N, used by
`scripts/restaurar-versao-conteudo.js` until now) stays installed because production runs it, but nothing calls it any
more; the script now calls the new function and means the same as the screen.

**Schema** — `schema-patch-previa-conteudo-etapa6.sql` (+ `-rollback.sql`), applied to the LOCAL database only; additive
(no table touched, `content_draft_publish` / `content_version_to_draft` unchanged), `lock_timeout 3s`, service_role only.
- `content_page_draft_eligible(type, track, slug)`: SQL twin of `isDraftEligible`.
- `content_version_restore_to_draft(page, version, user, dry_run)`: turns the version into the page's DRAFT (the only
  write; `restored_from` set by the database, base = the page as published now) and reports what it adjusted. `dry_run`
  runs every check and returns the report and the payload without writing (the preview frame's confirmation uses it).
  Refusals (returned, never raised): `NOT_ELIGIBLE`, `DRAFT_EXISTS` (publish or discard the draft first),
  `NO_VERSION`, `SAME_AS_PUBLISHED`, `VERSION_NOT_RESTORABLE` (the version's metadata would put the page on the AudioCards /
  Flashcards track, on the arquivo or a retirados slug, or change lessons ↔ questions), `NOTHING_RESTORABLE`.

**Edge cases decided** (publication stays `content_draft_publish`, so ids and study records are updated in place):
- a lesson of the version now on the page's `retirados-*` page comes back with the SAME id (completions, progress, Meu Plano
  links keep pointing at it); a lesson whose row no longer exists, or lives on another page, is restored as a NEW lesson with
  the old text (reported by title) — publication would otherwise fail with "does not belong to page";
- a question of the version that is no longer on this page (archived with its answers, deleted, moved) is NEVER brought back
  and no copy is invented: it is left out of the draft and listed ("não voltam"); an archived answered question is not
  resurrected. If none of the version's questions is on the page, the restore is refused (it would empty the page);
- questions on the page now that the version did not have leave like any removal (answered → arquivo with its answers);
- the answer key and the "Anulada pelo Inep" mark are NOT decided by the restore: the draft goes through the publication
  dialog's confirmation (reason, kind; an official question never becomes a new question) and the copy propagation. The
  confirmation of the restore only counts them ("Questões em que o gabarito muda: N");
- a version of a page that is no longer draft-eligible: the history tab and the actions are for eligible pages only
  (`NOT_ELIGIBLE`); a version whose own metadata would make the page ineligible is `VERSION_NOT_RESTORABLE`.

**Screens** — "Editar | Histórico de versões" tabs in the Editor completo of draft pages (the editor saves what is on screen
before leaving); `/admin/pages/[id]/historico` lists versions newest first (number, Brasília date and time, author, kind:
Edição / Restauração da versão N / Restauração do original / Correção de gabarito em cópia; "Publicada agora" on the newest
when it is the page as published; "Original" last; empty state "O histórico começa na primeira publicação feita com o
novo editor"). "Ver esta versão" opens the SAME preview frame with `?versao=N` (0 = original): the frame's banner says it is
a past version, that nothing is recorded and that the published page is unchanged, and offers "Restaurar esta versão" and
"Voltar". The student-side route `/app/previa-conteudo/[pageId]?versao=N` only reads (same view, same isolation, same
tests). "Restaurar esta versão" opens a confirmation (what changes, what is adjusted) and creates the draft, then sends the
editor to the Editor completo, which shows "Este rascunho restaura a versão N…" until it is published or discarded;
publishing is the normal "Salvar e publicar" (version recorded with `source 'restore'` and `restored_from`).

**Tests** — `tests/previa-conteudo-etapa6.test.ts` (25), `scripts/previa-etapa6-cenarios.js` (95 checks, rolled back).

## Content preview Etapa 5 — Edição rápida into the page's draft — built in the TEST ENVIRONMENT ONLY (Karina 2026-12-10 plan, authorized 2026-12-12)

Her approved plan: "A Edição rápida passa a gravar no rascunho da página, com os três botões na barra de administrador.
Validação: aluno continua vendo o publicado; rascunho compartilhado com o Editor completo." Branch `wt/previa-etapa5` (from
402dbc5, not pushed). Production, Etapas 4, 6 and 7 are NOT authorized. No schema change (the Etapa 1–3 tables and
`content_draft_publish` are used as they are).

**What goes to the draft** — on a page that takes a draft (Resumos, Fórmula, Revalida Up, MedVoice and other text lessons,
Questões, Pegada INEP, Mini Simulados, Simulados 100Q): the page title (`pages.title`), a lesson's title and text
(`lessons.title`, `lessons.body_html`), a question's statement and comment (`quiz_questions.question`,
`quiz_questions.explanation_html`) and an alternative's text or individual comment. **Direct save, as before**: navigation
names, specialties, menus, study types, section labels, site texts, legal pages, Flashcards, and the same fields on pages that take
no draft (hubs, AudioCards). The set is `DRAFT_FIELDS` in `lib/content-drafts/quick-edit.ts`; the allow-list of
`actions/inline-edit.ts` is unchanged.

**How a quick edit saves** — `actions/inline-edit.ts` → `lib/content-drafts/quick-edit-save.ts`: read the page's draft (or, with
none, the published page through `content_page_snapshot`, in the Editor completo's own normalised shape), apply ONE field by id,
write through `lib/content-drafts/draft-store.ts` — the same two functions as the editor's autosave (INSERT for the first save,
never overwriting; UPDATE … WHERE revision = n afterwards). The screen sends the value it started from (`expectedBefore`):
if the draft holds another value for THAT field (the Editor completo or another tab changed it) nothing is written and the editor
is told (toast "Este texto foi alterado no rascunho da página…", the editor stays open, "Recarregar"); a change of ANOTHER field
made meanwhile is kept and the quick edit lands on top; a race on the revision re-reads and repeats (5 rounds). A stale tab
that sends no starting value is refused. Saving the same text spends no revision and creates no draft. A single-body page's
body title follows the page title (the editor's rule), so opening the draft in the Editor completo never looks like a change.
The audit log keeps one `inline_edit` entry per change, now with `draft: true`, `page_id`, `revision`, `before`, `after`.

**What is seen** — a student, and anyone not in Edição rápida mode, keeps seeing the published page: the student route never
reads a draft. A content administrator (super_admin, content_admin; "Ver como" = administrador) in Edição rápida mode sees the
draft's values in the editable fields (values only, laid over the published rows by id — structure, order and the key stay the
published ones). `lib/content-drafts/quick-edit-view.ts` decides, on the server. Questions that a Meu Plano topic view takes from
another page are read-only there (their draft would not show in that view).

**The three buttons** — while the page has a draft the administrator bar shows an amber strip "Alterações não publicadas" (also
when the draft came from the Editor completo, and with Edição rápida off): Cancelar alterações (confirm dialog, discards the draft),
Pré-visualizar (`/admin/pages/[id]/previa`) and Salvar e publicar (the SAME `publish-dialog.tsx`: reason, kind, copies of an
official question, the answer-key rules, KEY_COPIES_BLOCKED). Edição rápida itself stays desktop-only; on a phone the strip
stacks with the three buttons in a row. Strings are hard-coded pt-BR like the rest of that staff-only bar (the dialog keeps its
admin i18n keys).

**Official Revalida questions** — the editor's locks hold: a quick edit never adds, removes or moves an alternative nor touches the
key or the annulment mark (there is no control for it), a letter written in an alternative's text must stay the letter shown
(`LETTER_MISMATCH`, same rule as the publication), and the publication still enforces OFFICIAL_ALTERNATIVES, the key-change
confirmation and the copies.

**Tests** — `tests/previa-conteudo-etapa5.test.ts` (44: the rules of one edit, the read-modify-write loop against an in-memory
draft table, the REAL Server Actions against the stand-in database, the draft store, source checks of the bar and the student
route); two older source tests updated (`previa-conteudo-etapas-1-2`, `previa-conteudo-etapa3`, `revisao-ajustes-finais`).
`scripts/previa-etapa5-cenarios.js` 70/70 on the local database (one rolled-back transaction: quick edit creates then updates the
draft, published rows byte-identical until publication, the Editor completo sees and extends the same row, conflicts, publication
in place with `lesson_completions`, `quiz_attempts`, `review_schedule` and ids untouched, discard, official-question locks,
single-body title rule).


## Content preview Etapa 7 — MemoreCards (import as a draft), preview and version history (Karina 2026-12-12) — TEST ENVIRONMENT ONLY

Authorized by Karina 2026-12-12 in the TEST ENVIRONMENT ONLY, with her 10/12 condition: "MemoreCards preview-in-import
approved; existing draft/preview features keep working; no scope creep", and her file rule: an image replaced while
editing is a NEW file tied to the draft; the original stays live; cancelling keeps the originals; the version history
recovers the previous files. Branch `wt/previa-etapa7` (from `wt/previa-etapa4`, not pushed). NOT on production: no
patch has been run there and nothing is published; the sidebar link and every route are admin-only.

**What it does** — a MemoreCards theme (a Revalida Up page with `memorecard_items` rows) can be replaced through a
draft. `/admin/memorecards` lists the specialties and themes (card count, "Rascunho" badge); `/admin/memorecards/[topicId]`
shows the published cards and, once "Criar rascunho" is pressed (from the published cards or from an empty list), the
editor: multi-image upload, per-card move up/down, "Substituir" and "Remover", "Remover todos" (confirmed), autosave with
a revision compare-and-set (a second tab or person is never overwritten silently), "Pré-visualizar", "Publicar e
substituir" (confirmation that names how many cards are replaced and added) and "Descartar rascunho" (confirmed).
`/admin/memorecards/[topicId]/previa` frames `/app/previa-conteudo/memorecards/[topicId]` (Computador 1280, Tablet 820,
Celular 390; Claro/Escuro; "Visível apenas ao administrador"; "O conteúdo original continua publicado. Nenhuma alteração
está visível aos alunos."). The frame shows the student page of the whole specialty, built by the SAME `MemorecardsViewer`,
with this theme's cards swapped for the draft's.

**Protected files** — a new image is uploaded to the PRIVATE bucket `memorecards-rascunho` (10 MB, WebP/PNG/JPEG, checked
by its first bytes, not its declared type); only content administrators get signed addresses (1 h). At publication every
new image is copied to the CDN under a NEW unguessable name (`images/memorecards/rascunho/<theme>/<time>-<uuid32>-<n>.<ext>`):
a published file is never overwritten, so the original and every earlier set stay live and recoverable. If the database
publication fails the copies are deleted; the private files are removed only after it succeeded. A local test database
refuses a remote storage zone (`cdnTargetAllowed`): the work copy's `.env` files still carry the production Bunny zone, so
the test environment points `BUNNY_STORAGE_ENDPOINT`/`BUNNY_CDN_BASE`/`BUNNY_STORAGE_PASSWORD` at
`scripts/armazenamento-teste-audio.js` (port 5480).

**Publication** — `memorecard_draft_publish` replaces the theme's rows IN PLACE by position (existing rows are updated,
extra positions inserted, positions beyond the new count deleted; nothing keys on a `memorecard_items` row id — Revisão
tracks a theme by its topic page id). It refuses (returned, never thrown): no draft, draft changed meanwhile, not a theme,
invalid entry (count/size mismatch with the draft, an address the theme already had presented as a new image, a kept
address the theme never had), and nothing changed. It writes one `memorecard_versions` row.

**Version history** (mirrors the Etapa 6 page history) — version N is the set as published by publication N; version 0 is
the ORIGINAL (what the first recorded publication replaced). Newest first, with thumbnails, author and date; the newest
entry equal to the published set is marked current. "Restaurar" (confirmed) first wrote that set back at once
(`memorecard_version_restore`); **that was replaced on 2026-12-13 by Karina's decision, see the sub-entry at the end of
this section: restoring now creates a DRAFT.** The history is never deleted.

**Nothing is recorded by the preview** — the route is under `/app/previa-conteudo`, so the proxy marks every request and
the Server Actions that record a student's study (`enrollMemorecardReread`, `concludeMemorecardReview`) refuse; the viewer
is never given a `review`, skips its re-read enrolment and its `?tema=` address rewrite inside `PreviewModeProvider`
(the one change to the viewer), and `PreviewGuard` blocks `/api` posts and links that leave the page. A student, or a
support or billing administrator, opening the address gets a 404.

**Schema** — `schema-patch-previa-conteudo-etapa7.sql` (LOCAL only; additive and idempotent: one private bucket, tables
`memorecard_drafts` and `memorecard_versions`, seven functions; both tables with RLS on and no policy, service role
only — the history is read-only even for it, the functions write it; the two public functions are SECURITY DEFINER with
`search_path = public`, executable by `service_role` only; the five helpers by nobody). Rollback
`schema-patch-previa-conteudo-etapa7-rollback.sql` refuses while a draft exists, drops the drafts table and the functions,
KEEPS `memorecard_versions` and the bucket, and never touches `memorecard_items`. Applied twice, rolled back twice and
re-applied on the local database.

**Tests** — `tests/previa-conteudo-etapa7.test.ts` (39: helpers, history semantics, the remote-zone guard, the role gate of
every action run against stand-ins, nonsense arguments, source and patch assertions, the preview-records-nothing proof,
admin pages, 44 px targets, every string in pt-BR and en); `tests/medhelp60-independente-etapa2.test.ts` now classifies the
new route as `content-staff`. Scenarios `scripts/previa-etapa7-cenarios.js` 40/40 (one rolled-back transaction, local
hosts only); `previa-etapa4-cenarios.js` still 32/32. Suite 1764: 1763 pass, 0 fail, 1 skip; `tsc` clean except the two
known test files. Admin strings: top-level `memorecardsAdmin` + `nav.memorecards` in both locales.

**Not yet exercised end to end** — the upload, the signed addresses and the publication from the browser need `next dev`
with the test storage stand-in; they are for the coordinator's screenshots.

### Etapa 7, sub-entry 2026-12-13 — "Restaurar" creates a DRAFT (Karina, content owner; binding) — TEST ENVIRONMENT ONLY

**Decision (Karina 2026-12-13)** — restoring an older version follows the same principle as every other editor: it never
replaces what students see. The earlier behaviour (restore wrote the old set into the published rows at once and recorded
itself as a version) is gone. Branch `wt/previa-e7-restauracao` (from `wt/previa-integracao`, not pushed, nothing on
production: the Etapa 7 patch has never run there, so it was changed in place).

**What it does now**
1. "Restaurar" on a history entry (confirmed, "Restaurar como rascunho") calls `memorecard_version_restore_to_draft`: the
   version's cards become the theme's DRAFT (`memorecard_drafts`, revision 1, `restored_from` = the version; 0 = the
   original). **Nothing published changes and no version is recorded.** Students keep seeing the current cards.
2. The editor opens that draft with a banner ("Este rascunho restaura a versão N…"). She can "Pré-visualizar" it (same
   frame), adjust it (reorder, replace, remove, add: every card of the restored version is an ordinary kept image) and
   "Descartar rascunho" (the published cards never changed). Cards that are not in the published set carry the badge
   "Versão anterior" instead of "Publicado".
3. Only "Publicar e substituir" (`memorecard_draft_publish`, unchanged flow) replaces the published rows — in place by
   position, as always — and records the new version. It is recorded as `source = 'restauracao'`, `restored_from = N` only
   when the set published is exactly that version's set; a restored draft the editor changed is an ordinary publication
   (`importacao`). A new version exists only after a publication, never after a restore.
4. **An open draft is never overwritten.** While the theme has a draft the history buttons are disabled with "Há um
   rascunho ainda não publicado neste tema. Publique ou descarte o rascunho antes de restaurar uma versão.", and the
   database refuses with `DRAFT_EXISTS` (also when a draft appears between the page load and the click: the insert is
   `ON CONFLICT DO NOTHING`). This is exactly what Etapa 6 does for page history (`content_version_restore_to_draft`
   refuses with `DRAFT_EXISTS`; it asks for no confirmation), so there is no compare-and-set to mirror: the refusal is
   the whole rule. Other refusals: not a theme, unknown version, `SAME_AS_PUBLISHED` (no draft is created).
5. **Images.** A past version's files are already on the CDN, so the restored draft holds them as KEPT entries
   `{image_url, width, height}` (their public addresses); no copy, no signed address and no private-bucket path is
   needed. The admin preview route and the editor show kept entries straight from their public address (they already
   did), and the publication accepts them because `memorecard_known_urls` includes every address the theme ever had,
   in its rows and in every version's before/after set. So publishing the restored draft brings back those exact files.
6. **Earlier-version files are never deleted or overwritten** (verified in the code, asserted by tests): the only CDN
   write is a `PUT` to a NEW name (`images/memorecards/rascunho/<theme>/<time>-<uuid32>-<n>.<ext>`); the only CDN `DELETE`
   is of the copies made by the very publication that then failed (never linked from any card); the private-bucket
   removals name only the draft's own `{path}` files (a restored draft has none); a kept image is never promoted, copied
   or removed; the version rows are never updated or deleted (the service role has `SELECT` only). Nothing needed fixing.
7. **Identity and study data preserved.** No new page, no change of topic ids; the rows are still updated in place by
   position by the publication, so students' study history, Revisão schedules (keyed by the topic page id), Meu Plano
   links and MedHelp 60D access are untouched (the scenarios fingerprint other themes, `review_schedule` and `pages`).
8. **A restored empty set.** A theme that had no cards has the empty set as its original. An empty list is still refused
   for an ordinary draft ("Adicione ao menos um card"), but a draft restored from an EMPTY version may be published empty
   (the theme goes back to "Em breve"); a restored draft of a non-empty version that the editor emptied cannot.

**Database** (`schema-patch-previa-conteudo-etapa7.sql`, edited in place, idempotent, applied twice on the local
database only) — `memorecard_drafts.restored_from integer CHECK (>= 0)` (`ADD COLUMN IF NOT EXISTS` for a database that
has the first version of the patch); new internal helper `memorecard_version_cards(topic, version)`; new
`memorecard_version_restore_to_draft(topic, version, user)` (SECURITY DEFINER, `search_path = public`, `service_role`
only); `memorecard_draft_publish` now records `restauracao`/`restored_from` only for an exact restoration and allows the
empty list only for the exact restoration of an empty version; the first version's `memorecard_version_restore` is
`DROP`ped where a test database has it (and the rollback drops both). Eight functions in all. Rollback unchanged in
behaviour (refuses while a draft exists, keeps `memorecard_versions` and the bucket).

**Code** — `actions/memorecard-drafts.ts` (`restoreMemorecardVersion` returns `{ ok, revision, count }`, audit action
`memorecard_version_restored_to_draft`), `lib/memorecards-drafts-shared.ts` (`restoredSetOf`, `emptyRestoreAllowed`),
`lib/memorecards-drafts-server.ts` (`loadDraft` returns `restoredFrom`), the editor, the history section, the preview
frame and its page, the publish dialog; admin strings in `pt-BR.json` and `en.json` (`memorecardsAdmin.*`: the restore
dialog and notice reworded, `restoredBanner`, `restoredBannerOriginal`, `restoredEmptyNote`, `badgeVersion`,
`publishBodyEmpty`). The member site is untouched.

**Tests** — `tests/previa-conteudo-etapa7.test.ts` 46 (was 39); scenarios `scripts/previa-etapa7-cenarios.js` 56/56 (one
rolled-back transaction, local hosts only): restore creates a draft and leaves the published rows, the history,
Revisão schedules and other themes untouched; refused (with the open draft untouched) while a draft exists; discarding
the restored draft leaves everything intact; publishing it brings the images back in place and records the new version;
a changed restored draft is an ordinary version; the original and an empty original; earlier versions' rows and every
address stay; the patch is idempotent with a restored draft open. `tsc` clean except the two known test files.

## Annulled questions — Karina's 13/12 answers and PRODUCTION publication (Karina 2026-12-13)

Karina's message 1a26d465fa8913c6 (thread 1a2610761e9f7009, 2026-12-13 02:40Z) answered the counting report:
1 SIM — publish the counting rule together with the annulled presentation (backup, rehearsal on the production copy,
rollback ready); 2 SIM — publish the joint key correction of copies, independently, after confirming that copies match
in the ORDER and CONTENT of the alternatives, not only their number, and with the admin reminder also asking to check
the comments of every affected copy; no automatic change to medical content; 3 SIM + 4 NÃO — replace 2024.2 Q37 and
2022.2 Q61 by her attached revised versions ("questoes ajustadas.docx"), word for word, in the same records.

**Copy matching** (d37a377): `quiz_answer_texts(answers)` returns the alternatives' text with presentation removed (HTML
tags, `&nbsp;`, Unicode NFKC so O₂ = O2, case, spaces, a written letter label "(B) ", final punctuation). The editor's
list and the publication trigger compare it (`IS DISTINCT FROM`) instead of the count: a copy that differs in number,
order or text is blocked and the whole publication is refused. Production data: 80 official questions have copies; 4 of
them (exam ids 77, 117, 447, 766) have copies with a genuinely different transcription and would block a key
correction until the transcription is checked; 2 differing only in a final period or O₂/O2 pass. Scenarios K8 (word
changed, order swapped, alternative missing → blocked; presentation only → corrected) — 28/28. Publish dialog: reminder
item "Os comentários de todas as cópias afetadas…" when the question has copies; blocked text names number, order or
text.

**Q37 / Q61** (`scripts/apply-anuladas-q37-q61-karina-2026-12-13.js`, input `parsed/previa-etapa3-ajustes/karina-13-12/
delivery.json` from `build_delivery.py`): explanation_html = her four blocks word for word, bold runs as `<strong>`;
PEGA REVALIDA's two error lines → `ul.pega`, the conduct line → `ul.certo` (the platform pattern); her line "Questão
anulada pelo Inep." is the app's own notice and is not written into the comment; Q37's title gets the platform's
" · Anulada" mark (76 of the 78 annulled questions have it; 2020 Q86 is the other one without it, not touched).
Statement and alternatives proven equal to her file and unchanged; 54 checks; single copy each. Supersedes the
heading-only script of 11/12, which never ran on production.

**Production** — backup: read-only `pg_dump` of the public schema 2026-12-13 03:05Z
(`parsed/previa-etapa3-ajustes/backup-prod-2026-12-13T0305Z/`). Rehearsal on the production copy restored from it
(`parsed/previa-etapa3-ajustes/ensaio-2026-12-13/`): both patches 0.22–0.25 s, re-applied without change; scenarios
anuladas 27/27, copies 28/28, Etapa 3 59/59; Q37/Q61 54/54, re-run harmless, its rollback restores the published rows
byte for byte; patch rollbacks restore every public function and `review_schedule` byte for byte and now run twice
(the counting rollback gained a re-runnable guard, 159bfc8); content tables identical before and after. Patches (LF
copies) applied to production 2026-12-13 03:09:57Z and 03:09:59Z (00:09 BRT), ~1.9 s each, + schema reload: functions
and `review_schedule` fingerprints equal the rehearsal's, 9 Revisão schedules of annulled questions held (5 → 14
suspended), questions, answers, exam registrations, pages and topic links identical.

## Content preview Etapas 4–7 — Karina's 13/12 answers and PRODUCTION publication (Karina 2026-12-13)

Karina's e-mail of 12/12/2026 23:40 BRT (preview thread, Parte 2): Etapas 4–7 approved; production authorized once two
adjustments and the final checks pass, with no new OK unless a new decision or blocker appears.

- **Adjustment 1 (answer 2, SIM): MemoreCards "Restaurar" creates a DRAFT.** `memorecard_version_restore_to_draft`
  replaces the old direct restore (dropped). The published cards stay; the draft can be previewed, edited and discarded;
  publishing is explicit ("Publicar e substituir"); a restore never overwrites an open draft (`DRAFT_EXISTS`; the
  buttons are disabled while one is open). `memorecard_drafts.restored_from` records the version. Commit 0d2a874.
- **Adjustment 2 (answer 3, NÃO): a Flashcards quick edit with no draft starts one.** `inline-edit.ts` sends a card
  text/answer edit of an eligible deck to `saveToDraft`, which creates the deck draft from its snapshot; the retirados
  decks keep the direct save. Nothing is published without explicit publication — her principle for every editor.
  Commit fe63def; test "a Flashcards card of a deck with NO draft starts a draft".
- **Checks:** suite 1,844 (1,843 pass, 0 fail, 1 skip). Scenarios on local and on the production copy: e3 59/59,
  e4 34/34, e5 70/70, e6 96/96, e7 56/56. Browser (local): restore→draft, buttons disabled with a draft open, quick
  edit created the deck draft with the published card unchanged, draft survives reload, "Descartar" removes it; 375 px
  without overflow. Prints 10–14 in `parsed/previa-etapa3-ajustes/karina-13-12/prints/`.
- **Storage (production, read-only before the patches):** `storage.buckets` was empty. Etapa 4 creates the private
  `audio-rascunho`, Etapa 7 the private `memorecards-rascunho` (images only, 10 MB); no `storage.objects` policy, so a
  draft file opens only through a short-lived signed URL made on the server. Published files stay on Bunny as before.
- **Rehearsal (copy 56322, `parsed/previa-etapa3-ajustes/ensaio-e4-e7-2026-12-13/`):** copy fingerprint = production
  (functions, tables, public triggers and policies, buckets, questions, cards, lesson audio). Copy-only stand-ins: a
  `storage.buckets` table (the copy has no storage service) and the test users `dev@` / `joao@local.test`. Patches
  applied twice without change; rollbacks 7→6→4 run twice: functions, triggers and content back exactly; version
  history (`memorecard_versions`, `lesson_audio_history`, `content_versions` columns) and the private buckets are kept
  on purpose — a rollback never deletes drafts, versions or protected files.
- **Production, 13/12/2026 (UTC):** backup `backup-prod-2026-12-13T0353Z` (35.9 MB); patches etapa4 03:55:10Z,
  etapa6 03:55:23Z, etapa7 03:55:24Z, NOTIFY pgrst; production fingerprint = rehearsed copy. Code pushed
  b17625e..fe63def, Vercel ready 03:57Z. Patch files: `schema-patch-previa-conteudo-etapa4.sql`, `-etapa6.sql`,
  `-etapa7.sql` (+ `-rollback.sql`).
- **Complement — a retired card leaves Revisão (Karina 13/12, Parte 3 item 1), found during the checks:** a card a
  deck publication moves to `retirados-<deck>` kept active `review_schedule` rows, so it would stay due in Revisão.
  `schema-patch-previa-conteudo-etapa4-revisao-retirados.sql` adds the trigger `flashcard_items_retire_review` (AFTER
  UPDATE when `page_id` changes): into a retirados-* page → the card's flashcard rows are suspended (interval, date,
  lapses and answers kept, nothing reset); out of it (a restore, same id) → active again — the rule the hand
  retirements already followed. Production had 0 Revisão rows on retired cards, so nothing to backfill. Scenario
  previa-etapa4 now 35/35 (F4 suspended-not-reset, F5 restore active again, F8 a restored version re-retires).
  Rehearsed on the copy (applied twice, rollback twice back exactly); production 04:00:30Z, fingerprint = copy.

## Content preview — PROJECT CLOSED; 2020 Q86 "· Anulada"; copy-divergence survey (Karina 2026-12-13)

Karina's e-mail of 13/12/2026 01:22 BRT (preview thread): she read both production reports and doc B v38 and
**considers Etapas 1–7 of the editor preview concluded** — full editor, quick edit, drafts and preview, Questões and
Simulados, Flashcards and AudioCards, protected storage for images and audio, version history and restore, the
MemoreCards admin editor, the annulled-question complements and the joint key correction — and the replacement of
2024.2 Q37 and 2022.2 Q61 by her revised versions.

- **Definitive rules (all binding):** nothing an editor changes is published without an explicit publication (drafts
  for pages, decks, MemoreCards, audio); a restore creates a draft and never overwrites an open draft; publishing is
  blocked while a draft or edit conflict is open; draft files stay in private buckets, opened only through server-side
  signed URLs; a retired card keeps its records but leaves Revisão, and returns when restored; a restore never undoes an
  annulment or an official key correction; a key correction reaches the other copies of an official question only when
  their alternatives match in number, ORDER and TEXT (`quiz_answer_texts`) — a divergent copy blocks it; annulled
  questions count as studied, are left out of the percentage and get no new Revisão schedule (older answers kept).
- **Published versions (production):** annulled package b17625e + patches `schema-patch-anuladas-contabilizacao.sql`
  and `schema-patch-gabarito-copias.sql` (13/12 03:09Z); Q37/Q61 03:38Z (P69); Etapas 4/6/7 patches 03:55Z + code
  fe63def; retired-card Revisão trigger 04:00Z (424aa7b). Earlier: Etapas 1 and 3 (see their entries above).
- **Tests at closure:** suite 1,844 (0 fail, 1 skip); scenarios e3 59, e4 35, e5 70, e6 96, e7 56, gabarito-copias 28,
  anuladas 27 — all passing on local and on the production copy.
- **Rollback procedures:** every patch has a `-rollback.sql` (rehearsed twice on the copy; drafts, versions and private
  files are kept on purpose); content scripts write `rollback-<db>.sql` from the rows before the change; backups
  `parsed/previa-etapa3-ajustes/backup-prod-2026-12-13T0305Z` and `-T0353Z`.
- **2020 Q86 (item 1, SIM):** " · Anulada" added to the title line only of record 2978 (Puerpério), found by natural
  key; `scripts/apply-titulo-anulada-2020-q86-2026-12-13.js` — local, then production 13/12 15:42:11Z (12h42 BRT),
  19/19 checks, rerun no-op; rollback `parsed/previa-etapa3-ajustes/karina-13-12b/rollback-titulo-q86-prod.sql`; ledger
  P70, doc B v39. Note: a worktree's `app/.env.local` points at the LOCAL database — `--prod` in a worktree script must
  read the main checkout's env file (this script does, and refuses a local URL under `--prod`).
- **Annulled-title audit (item 1):** 78 annulled exam questions / 79 records, all titled "· Anulada" with the right
  number and edition; no non-annulled question carries the mark. The registered annulments equal Inep's definitive keys
  for 2021, 2022.1, 2022.2, 2023.1, 2023.2, 2024.1, 2024.2, 2025.1, 2025.2 (Inep publishes only the preliminary key for
  2020). Inep files in `parsed/previa-etapa3-ajustes/karina-13-12b/inep/`.
- **Copy-divergence survey (item 2, read-only; she decides later — NO content, copy, link or classification change
  until she does; the propagation guard stays):** 2020 Q77 (copy 3285 alt B rewritten), 2021 Q17 (2636 alt B without
  the FAST gloss), 2023.1 Q47 (published 2578 has all four alternatives abridged; draft copy 2668 has a wrong D marked
  correct), 2024.2 Q66 (2688 alt D without "(cotransportador sódio-glicose 2)"), 2025.1 Q1 (draft copy 3400 has "✅"
  after the wrong alt D). Every copy's key equals Inep's. Data: `karina-13-12b/divergencias-copias-prod.json`.
- **Import project (her item 4)** continues as a separate project (import session), with its own reports and rollback.

## Sales-page indicators without redundant copies + automatic Flashcards sentence — PRODUCTION (Karina 2026-12-14)

- **Decision (Karina 14/12, msg 1a275ad6dbb5d43d, after the 13:53Z question about the five numbers on `/revalida`):**
  the commercial indicators count DISTINCT published content. Counting only — no question or card is moved,
  archived or unpublished; the official questions a pedagogical decision placed on two topic pages stay on both.
  - Questões comentadas: an official question counts once per `exam_questions` row (UNIQUE edition + number; a
    question Inep reused in another edition counts in each edition); questions without an official key count one by
    one. 5,338 → 5,275 (1,200 official + 4,075 others; the 63 extra rows were official questions on two topic pages).
  - Flashcards: a card counts once per identical (text, answer, image). 5,286 → 5,277. The 9 repeated cards were
    checked in full (7 Pediatria teste do coraçãozinho / transposição among Cardiopatia Congênita, Malformações
    Congênitas, Triagem Neonatal; 1 sífilis teste rápido Sífilis × Úlceras Genitais e IST; 1 adrenalina IM
    Farmacodermias × Anafilaxia); a whitespace/case-insensitive comparison finds the same 9.
  - `sys.flashcards.tagline` "5.385 flashcards que voltam no momento certo." → "{flashcards} flashcards …": her
    wording kept, the typed number replaced by the same live value the numbers band shows (SiteText `vars`).
  - MedVoice (170), AudioCards (190), especialidades (17) unchanged; ISR window (1 h) kept.
- **Code:** `landing_content_counts()` (service_role only) read by `lib/landing/stats.ts` via rpc, with the per-stat
  fallback (fallback values refreshed). Patch `schema-patch-landing-contagens-2026-12-14.sql` (+ rollback), commit
  d8548ec. Test `app/tests/landing-contagens-sem-copias.test.ts`. Rehearsed on the production copy (apply / rollback
  / re-apply), applied on production 18:10Z and local, deployed ~18:15Z; live check desktop + mobile
  (`parsed/indicadores-2026-12-14/prints`).
- **Her item 3 (survey of other hand-typed material counts on the sales page, report only):** the only one is
  `sixtyd.item3.desc` "7 simulados completos, totalizando 700 questões para treinamento de desempenho." — the 7
  Simulado 100Q pages are published with 0 questions today. Reported to her for evaluation; NOT changed.
