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
