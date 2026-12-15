# MedHelpSpace — Project Context

MedHelpSpace (medhelpspace.com.br) is a Brazilian Portuguese prep site for the Revalida medical licensing
exam. It is live in production, but as of 2026-12-10 it has no real users yet: 3 accounts (Justin, Karina and
one member) and only internal test orders. Build as if students were there; see the quiet-hour note below. The
migration off the old WordPress site is finished. Work now comes from Karina's requests and from launches.

- **Stack:** Next.js 16 App Router and Supabase (Auth, Postgres, RLS). The app is in `app/`. Production is
  hosted on Vercel, payments go through PagBank, and audio is served from Bunny CDN.
- **People:** Justin builds and runs the site. Karina owns the content and the commercial decisions. What
  she decides in writing is binding, and the dated entries in `docs/project-record/` are the record of it.
- **Products in this one app:** Revalida turmas (`cohorts`) and Revalida Plus; MedHelp 60D, a date-gated
  module inside a turma; and ClinAct, a separate subscription product with its own content model.
- **Next.js 16 is not the Next.js in your training data.** `app/AGENTS.md` asks you to read the relevant
  guide in `node_modules/next/dist/docs/` before writing Next.js code. One example: the `middleware` file
  convention is now `proxy`, so the session proxy is `app/src/proxy.ts`.

## Where the detail lives

This file holds only what every session needs. The dated decisions, build records and reference sections
that used to be here were moved, word for word, into `docs/project-record/` on 2026-12-05. Read the
matching file before you change that area: each one records the rules Karina set, the reasons for them,
and the patch, commit and test names for what shipped.

| Before you touch | Read |
|---|---|
| Schema, RLS, auth, roles, the admin panel, i18n, theme, data fetching, `scripts/run-sql.js`, content rendering | `docs/project-record/app-architecture.md` |
| Questões, Revalida Up, Resumos, Flashcards, AudioCards, MedVoice, MemoreCards, audio, topic names, any content import | `docs/project-record/content-and-editorial.md` |
| Meu Plano, the forecast, mini simulados, Revisão, the MedHelp 60D schedule | `docs/project-record/meu-plano-and-medhelp-60d.md` |
| Checkout, prices, turmas, products, Revalida Plus, memberships, refunds, Financeiro, NFS-e, Meta Pixel, ambassadors | `docs/project-record/commerce-and-fiscal.md` |
| Anything in ClinAct | `docs/project-record/clinact.md` |
| The WordPress import: parser, H5P, page taxonomy, the original status tracker | `docs/project-record/wordpress-migration.md` (history, rarely needed) |

Work in progress, what was sent to Karina and what is still owed are tracked in the project memory, not
in this file.

## Production safety

### PERMANENT RULE — rehearse in the test environment, never on production (Karina 2026-11-29)

Every rehearsal, test or prior validation that can lock a table or get in the way of database queries runs ONLY in the test
environment: the local Supabase, or the copy of production (`supabase_db_mhs-rehearsal`, port 56322 — start it, use it,
stop it). This holds for every update, whatever its size.

- **Never** run a `*-cenarios.js --prod` script, a `--prod` dry run of an apply script, or anything else that applies DDL
  / takes locks inside a rolled-back transaction on production. On 29/11/2026 such a run held a lock on `cohorts` for a
  few seconds and a visitor's home-page query was cancelled (`57014 statement timeout`).
- On production only the ALREADY VALIDATED update is executed. Before applying it, weigh its own lock risk too: prefer
  additive statements, keep the transaction short, avoid rewriting or locking a table the public pages read (`cohorts`,
  `pages`, `site_content`, `site_settings`) during the day, and pick a quiet hour for anything heavier.
- **No quiet-hour waiting while there are no students** (Justin, confirmed by Karina, 2026-12-10). The quiet-hour /
  peak-hour conditions in her e-mails were added by ChatGPT against her wishes: ignore them and publish a validated,
  authorized update as soon as it is ready, at any hour. This lasts until Justin says there are students or a
  read-only check finds real ones (non-team member accounts, or orders with `internal_test = false`).
- A check that must look at production is READ-ONLY (`sql.begin('read only', …)`).
- Her words: the priority is the stability, availability and experience of the users during development and updates.

### Other database rules

- **Apply every schema patch to both databases.** `node scripts/run-sql.js <file>` runs the file in one
  transaction against production (the pooler `DATABASE_URL` in `app/.env.local`). `npm run dev` talks to
  the local Supabase, so the same patch also runs there, with
  `DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres"`, followed by
  `NOTIFY pgrst, 'reload schema';`. A patch on one side only fails as `PGRST205 ... not found in the
  schema cache`, which looks like a stale cache and is not.
- **A read-only check on production uses `sql.begin('read only', …)`.** Do not `SET
  default_transaction_read_only` on the pooler connection: with transaction pooling the setting stays on
  the server connection and the next client's write fails.
- **Find rows by natural key, not by id.** Lesson ids differ between production and local, so a lesson is
  always found by page + title.
- **Update content in place; do not delete and reinsert.** Row ids carry students' progress
  (`lesson_completions`, `lesson_progress`), the Meu Plano links (they cascade on delete) and the free
  flashcard deck.

### Data that is not deleted or rewritten

- **Questions:** removing one goes only through `archive_or_delete_quiz_questions(ids)`. An answered
  question is archived together with its answers, and triggers refuse any other delete.
- **`quiz_attempts` rows and orders are never deleted.** A test purchase is marked with
  `orders.internal_test`. Tests and R$ 0 enrollments are not sales and are left out of every indicator.
- **Retired cards and lessons** move to draft `retirados-*` decks or pages. They are not deleted, and
  those pages are not republished.
- **`free_flashcard_deck` stores card ids.** Check it before any card import, and keep its 50 card ids,
  selection and order as they are. Do not recalculate it.
- **Stored order is data, not a display setting.** Do not rewrite `nav_items.position`,
  `flashcard_items.group_position` or `lessons.position` to fix an order: the free deck, the imports and
  the admin read them. Alphabetical lists are sorted when they are shown (`lib/topic-order.ts`).
- **Refunds and revocations** go only through `revoke_membership_for_order(order)`, from the webhook and
  from the admin route. Route code does not delete memberships.
- **`user_cohort_memberships` has one FK to `cohorts`.** A second one, or a FK from memberships to orders,
  breaks every `cohort:cohorts(*)` embed with `PGRST201`.
- **One student, one enrollment** (Karina 2026-11-26).

## Karina's content and decisions

- **Her text is used word for word.** The sentences she wrote are in the pages, the locale files and
  `CLINACT_COPY` exactly as she sent them, and tests check several of them. Do not reword or shorten them.
- **Navigation names follow `topics.name`** (permanent rule, Karina 2026-11-30). The name a student sees
  on a hub card, page title or group label is the main topic of the classification, so the same theme
  has the same name in every resource. Internal titles may stay specific. Questões pages get no
  subtitle, because a specific title can give the answer away.
- **Study materials are linked to Meu Plano topics only by a person's choice** (Karina 2026-12-14/15): never by name
  matching, never as a publication block. Changes go through `/admin/vinculos` or its RPCs (history is append-only), and
  Revisão indicates the Resumo set in `review_material_indications`. See `content-and-editorial.md`, entry of 2026-12-15.
- **No published question text says "preliminar".** A build guard checks it.
- **Exam dates and months are an internal reference.** They are never published as confirmed.
- **AudioCard transcripts are generated from the Flashcards by a trigger.** A direct write is refused, so
  edit the Flashcards. No audio is ever suspended automatically: the admin panel warns and Karina decides.
- **Building something is not permission to use it.** Deleting a turma, switching the catalog source or
  making anything new public waits for her explicit go, even when the code and the patch are installed.

## Payments and card data

- **Never press "Gerar token" in the PagBank panel.** It invalidates the live Revalida token, and the
  existing token already works for the ClinAct recurrence API.
- **Never store or log the CVV.** It passes through our server once, for the PagBank subscription call.
  Keep card tokens, card numbers, CPF and e-mail out of logs and evidence files as well.
- Prices in force, NFS-e, refunds and Meta events are in `docs/project-record/commerce-and-fiscal.md`;
  the ClinAct subscription flow is in `docs/project-record/clinact.md`. Read them before changing
  checkout or billing code.

## Code conventions

- **Mobile-first.** Every layout change is finished for mobile in the same session; responsive fixes are
  not left for later. Run `/mobile-check` after a layout or UI edit.
- **The member site is Portuguese only.** Everything outside `/admin` has pt-BR strings written directly
  in the components, with no i18n layer.
- **The admin panel is bilingual.** Every admin label, button, error and tooltip goes through a
  `react-i18next` key (`app/src/locales/admin/pt-BR.json` and `en.json`), because Karina works in
  Portuguese and Justin reads the admin in English. Do not hardcode admin strings.
- **Theme:** light and dark mode, semantic color tokens only (no literal colors in components), and WCAG
  AAA contrast (7:1) for body text. Brand purple is `#7a1d91` in light mode and `#c084e8` in dark mode.
- **shadcn v4 here is built on Base UI, not Radix, so there is no `asChild`.** Use
  `<Link className={buttonVariants(...)}>` for link buttons, style `<DropdownMenuTrigger>` directly, and
  give menu items `onClick={() => router.push(...)}`.
- **All Supabase reads happen in async server components**, with `createClient()` from
  `lib/supabase/server.ts`. The browser client hangs on REST reads in this app (a refresh-token race
  between client instances), so member pages use no `useQuery` or TanStack hooks for Supabase data and
  do not use `lib/queries/`. The only client-side Supabase reader is `AuthProvider`.
- **Member content route bypasses RLS.** Gated content is read with the service-role client, and only
  after the page has checked access (for example `get60dAccess()`). With that client, the filters
  written in the query are the real access boundary.
- **Auth:** `app/src/proxy.ts` refreshes the session on each request with `auth.getUser()`, not
  `getSession()`, and its matcher leaves out `/api/*`. `current_user_role()` exists only in Postgres; in
  React use `profile.role`.
- **`/auth/signout` is a GET route.** Reach it with `<a>` or `window.location.assign`, never `<Link>` or
  `router.push`: a preloaded `<Link>` once signed Karina out on every device. A test enforces this.
- **Mock mode is development only.** Under `next dev`, `NEXT_PUBLIC_USE_MOCK_DATA=true` forces mock data
  even when a Supabase URL is set, and mock mode is on by itself when `NEXT_PUBLIC_SUPABASE_URL` is absent.
  A production build ignores the flag, because mock mode switches off auth and the paywall.
- **ClinAct stays separate from Revalida.** It does not read Revalida's `specialties` or `topics`; it has
  `clinact_specialties`. Every ClinAct string lives in `CLINACT_COPY` (`lib/clinact/site-copy.ts`), and
  after adding a key the seed runs on production and local. Derive decision kinds from `DECISION_KINDS`
  instead of copying the list.

### Role matrix (`profiles.role`)

| Role | Can do | No access to |
|---|---|---|
| `super_admin` | Everything (Justin, Karina) | |
| `content_admin` | Pages, lessons, quizzes, modules, audio uploads | Payments; member personal data beyond what content work needs |
| `support_admin` | Member accounts, access issues, password resets, cohort assignments | Content editing; financial data |
| `billing_admin` | Payments, refunds, cohort dates, PagBank operations | Content |
| `member` | Default for every signup | The admin panel |

Check the role on the server. Hiding a column in the UI is not access control, because the rows are still
sent to the browser.

## This machine

- Run heavy jobs one at a time. Whisper on CPU, a simulation, `next dev` and Chrome together locked the
  PC.
- Bunny CDN is unreachable over IPv6 from this machine, so upload and verify with `curl -4`.

## Skills for common tasks

- `/schema-patch`: a new column, table, RLS change or other migration. It picks the next
  `schema-patch-<slug>.sql` name and scaffolds idempotent guards, RLS and rollback notes. Record the
  patch in the matching `docs/project-record/` file.
- `/new-query`: a typed data fetcher in `app/src/lib/queries/<table>.ts`. It defaults to server-only;
  member pages still read through server components, per the rule above.
- `/mobile-check`: after any layout or UI edit. It checks 375, 414 and 768 px widths for overflow, small
  tap targets, tiny text and console errors.
- `/pre-launch-audit`: at the end of a sprint or before shipping. It reports P0/P1/P2 findings and fixes
  nothing by itself.

## Recording new work

When a change ships or Karina decides something, add a dated entry to the matching file in
`docs/project-record/`, in the style of the entries already there: what changed, who decided it and when,
the commit, the patch file and the tests. Add a line to this file only when it is a rule every session
must follow, in one or two sentences with a pointer to the full entry. This file reached 1,492 lines
because every entry was added here; a file that long is loaded into every session and hides the rules
that matter.
