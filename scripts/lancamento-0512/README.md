# Launch of 05/12/2026 00h00 Brasília (2026-12-05T03:00:00Z) — runbook

> **RESCHEDULED (Karina 2026-12-03, msg 1a23cb388737a40d): 04/12/2026 13h00 Brasília = 2026-12-04T16:00:00Z.**
> The instant lives ONLY in `config.js` (`LAUNCH_AT`); `3-agendar.js` derives its cron defaults from it
> (attempts `* 16 4 12 *`, follow-up `0-10 17 4 12 *`). Moving an armed launch = `3-reprogramar.js`
> (one transaction: launch row + page announcement + both jobs replaced + audit row; self-checked), then
> `GET /api/cron/storefront-refresh` so cached pages carry the new instant. Rehearsed on LOCAL 2026-12-03:
> applied by pg_cron at 16:00:00.042Z, 59/59, page refresh 200. Times below still say 00h00 — read them as 13h00.

Karina's item 12: prices, instalments, the four products, commercial texts, benefit lists, coupon
deactivation, e-mail texts and funnel settings become public **together**, nothing earlier, no
temporary inconsistency.

## Design in one paragraph

Nothing is left to the clock. Every product field that could fire by itself (`next_price_at`,
`sale_starts_at`) stays NULL. The whole launch is **one database call**, `launch_0512_apply()`, run
at the instant: it applies everything in one transaction, checks 59 post-conditions and raises —
undoing all of it — if one fails. Before the instant it refuses; a second call is a no-op. If it
runs late, the public keeps seeing the complete OLD offer (never a mix) until it commits.
The cached pages (`/`, `/revalida`, `/loja`) are told twice: before, the instant is announced
(`site_settings.storefront_change_expected_at`, written by step 1) so every cached or open page
comes back at 00h00 and keeps asking every 15 s while the launch is late (for at most 62 min — the whole attempt window);
after, the function rewrites a token (`storefront_refresh_request`) that the next page call honours
by rebuilding the pages (`lib/catalog/price-sync.ts`). `GET /api/cron/storefront-refresh`
(Bearer `CRON_SECRET`, already in production, also scheduled 03:01 UTC daily) rebuilds them at once.

## Rules of this folder

- `--db <url>` is always required. No script reads `app/.env.local`.
- A database that is not on this machine is refused without `--i-have-authorization` (Justin passes it).
- `--verificar` = read-only transaction, any database. No flag = dry run (apply + roll back),
  **LOCAL / rehearsal copy only** (permanent rule: no rolled-back rehearsal on production).
  `--apply` commits.
- Do NOT run `schema-patch-cupons-lancamento-2026-12-05.sql` by hand on a database that will be
  launched by the function: it is embedded in it (the launch refuses if its backup tables exist).

## Before anything on production

1. **Deploy the app code of this session first** (instalment headline, unreleased-turma guard
   `lib/cohorts/released*.ts`, funnel changes, `price-sync.ts`). Step 1 creates an ACTIVE turma;
   it is invisible only where the guard is deployed (free simulado picker, funnels, lead forms).
2. Black Friday over (after 01/12 00h00 Brasília) — step 2 refuses while a turma promotion is ahead.

## Steps (P = production URL through the pooler; quiet hour for every write)

| # | Command | Writes | Locks / duration (LOCAL) |
|---|---|---|---|
| 0 | `DATABASE_URL=P node scripts/run-sql.js schema-patch-catalogo-parcelamento.sql` then `… schema-patch-lancamento-0512.sql` then `… schema-patch-lancamento-0512-agendamento.sql` (pg_net + `launch_0512_scheduled_tick()` + `commercial_launch_ticks`) | 6 columns with defaults on `revalida_products` (brief ACCESS EXCLUSIVE, `lock_timeout 3s`; nothing public reads that table while the store is on `turmas`), 2 new tables, 6 functions | < 0.3 s |
| 1 | `node scripts/lancamento-0512/1-preparar.js --db P --verificar --i-have-authorization` then `--apply` | turma 2028.1 (active, not for sale), two DRAFT products, benefit DRAFTS, 4 instalment cache rows, launch row, announcement | row inserts only; ~0.3 s |
| 2 | `node scripts/lancamento-0512/2-trocar-para-catalogo.js --db P --verificar --i-have-authorization` then `--apply` (`--alinhar-beneficios` only if it asks) | `catalog_source = produtos` (+ audit) | one `site_settings` row; ~0.3 s |
| 3 | pre-flight on 04/12: `node scripts/lancamento-0512/3-lancar.js --db P --verificar --i-have-authorization`. At 23h55 Brasília: `CRON_SECRET=… node scripts/lancamento-0512/3-lancar.js --db P --apply --aguardar --i-have-authorization --revalidar https://www.medhelpspace.com.br` | everything else | row locks on 4 products, 3 turmas, ~10 coupons, 4–6 templates, ~8 texts, 34 benefit rows; 3 small backup tables created; **23–27 ms** in the database; `lock_timeout 3s`, retried by the script |
| 3b (Karina's choice, 01/12) | after the deploy: `node scripts/lancamento-0512/3-agendar.js --db P --apply --site https://www.medhelpspace.com.br --i-have-authorization` (needs pg_cron + the agendamento patch; pre-flights both routes); after the launch `… --apply --remover` | two pg_cron jobs calling `launch_0512_scheduled_tick()`: every minute of 03:00–03:59 UTC on 05/12 (attempts) and 04:00–04:10 (follow-up only) | one `site_settings` row + 2 cron rows |

Each step's `--verificar` IS the read-only production query to run before it. After step 3,
`3-lancar.js --verificar` prints the post-conditions and Karina's confirmation list from the live data.

## The scheduled form (Karina 2026-12-01, msg 1a233abd5c1c4b2a)

`launch_0512_scheduled_tick()` (schema-patch-lancamento-0512-agendamento.sql), called by pg_cron each minute:
- **Attempt** only while the launch was never applied and only in `[launch_at, launch_at + 60 min)` = 00h00–00h59
  Brasília, through `launch_0512_apply(false, 'pg_cron')` in its own sub-transaction (a failure applies nothing).
- **Refresh at once**: as soon as the launch is in (any attempt, or a manual `3-lancar`), `GET <site>/api/storefront-sync`
  through pg_net — sent after the COMMIT — and again each minute until a 200 is seen. That public, input-free route
  runs the same claim as the pages' own refresh, so the home page, `/revalida` and `/loja` are rebuilt without waiting
  for a visitor or for the 03:01 UTC cron.
- **Alert**: still not in at `launch_at + 59 min` (after that minute's attempt) → `POST <site>/api/launch-alert`, again
  each minute (through 04:10 UTC) until it answers 200. The route decides from the launch row alone, records one
  `admin_alerts` row (`cron_failure`, `lancamento-0512:nao-concluido`) and e-mails every super_admin: no attempt went in,
  the previous offer stays fully available, nothing else is tried. No attempt after 00h59.
- Every call is one row in `commercial_launch_ticks` (outcome, error, pg_net ids); `3-agendar --verificar` prints them
  with the answers pg_net recorded.

## What a visitor sees

- Until step 3 commits: two products, R$ 2.997 / R$ 3.997 à vista, today's texts, lists and coupons.
  New slugs refused by `/checkout` and `/api/pagbank/charge`; turma 2028.1 in no picker.
- From the commit: four products, instalment headline, new texts and lists, FLASH5 only.
- A page open across the instant hides its price block ("Atualizando o valor…") for the moment it
  refetches. A checkout open across it shows "O valor desta compra mudou" before paying.

## Undo

| Step | Command | Limits |
|---|---|---|
| 3 | `3-desfazer.js --db … --apply` | Exact return of everything the launch changed. Never touches orders / enrollments: refused when a NEW product was ordered since the launch (`--force` overrides; those orders stay valid while the product leaves the store). A coupon or template Karina changed afterwards keeps her state. With real sales, prefer editing the product in Produtos e campanhas. |
| 2 | `2-desfazer.js --db … --apply` | Only while the launch is not applied. A benefit list rewritten by `--alinhar-beneficios` is not put back. |
| 1 | `1-desfazer.js --db … --apply` | Refused once the turma / new products have orders, enrollments, leads, tickets or notices. |
| 0 | `schema-patch-lancamento-0512-rollback.sql`, `schema-patch-catalogo-parcelamento-rollback.sql` | Code rolled back first for the second one. |

If the launch is postponed after step 1: `DELETE FROM site_settings WHERE key = 'storefront_change_expected_at'`
(or 1-desfazer) — otherwise open pages poll for 62 minutes after the announced instant.

## Rehearsal (LOCAL only)

```
node scripts/lancamento-0512/0-local-estado-producao.js      # LOCAL := production before the launch
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres node scripts/run-sql.js schema-patch-catalogo-parcelamento.sql
DATABASE_URL=… node scripts/run-sql.js schema-patch-lancamento-0512.sql
node scripts/lancamento-0512/1-preparar.js --db <local> --apply
node scripts/lancamento-0512/2-trocar-para-catalogo.js --db <local> --apply
node scripts/lancamento-0512/3-lancar.js --db <local> --apply --force      # the launch, ignoring the instant
node scripts/lancamento-0512/ensaio-falhas.js                             # 18 failure scenarios
node scripts/lancamento-0512/snapshot.js --db <local> --out a.json ; … --comparar a.json b.json
```

`gerar-patch.js` rebuilds `schema-patch-lancamento-0512.sql` from `lancamento-0512.template.sql` and
the two coupon files (a test fails when it is out of date). `config.js` is the approved
configuration (a test compares it with the approved preview).
