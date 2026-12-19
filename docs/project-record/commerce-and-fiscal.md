# Commerce, checkout and fiscal record

> Moved here word for word from `CLAUDE.md` on 2026-12-05, so that the always-loaded file stays short. Nothing below was reworded. The only new lines are this note, the headings marked "(heading added)", and any other blockquote that starts with "Note added".
>
> **What is here:** turmas and products, Revalida Plus, prices and the commercial plan in force, checkout, memberships and refunds, Financeiro, NFS-e, Meta Pixel and Conversions API, and the ambassador program.
>
> **When to read it:** before changing anything on the money path: checkout, prices, products, turmas, memberships, refunds, billing screens, invoices or tracking. An entry marked SUPERSEDED is kept as history; the entry that replaces it says so.
>
> **Adding to it:** put a new dated entry in the same style as the ones here (what changed, who decided it and when, commit, patch file, tests). `CLAUDE.md` gets a line only for a rule every session must follow.

## Decisions locked in: commerce, checkout and fiscal (heading added)

- **Cohort 2026.2 retired from sale (2026-07-11)**: `cohorts.is_for_sale = false` for
  `revalida-2026-2` — the row stays `active = true`, so existing members keep full access
  (membership gating checks only the membership window, never sale flags). Sales focus is
  `revalida-2027-1` (+ `revalida-20272`): all funnel pickers/defaults/fallbacks now lead
  with 2027-1, `leads.target_cohort` default flipped, coupons REVALIDA5/VOLTA5 deactivated,
  and the 15 active 2026-2 leads were reassigned to 2027-1 (the 1 converted buyer kept
  2026-2). `leads_target_cohort_check` still allows the old slug for historical rows.
  Soft delete (`active = false`) is reserved for after the 13/09/2026 exam.
  Patch: `schema-patch-retire-cohort-2026-2.sql`. Reassigned leads keep their original
  pick in `leads.previous_target_cohort` (backfilled; `bulkAssignCohort` records it on
  first change), and /admin/leads renders "2026.2 → 2027.1" so history is never
  misreported. Patch: `schema-patch-leads-previous-cohort.sql`.

- **Condição especial de lançamento (Karina, live 2026-09-22 → 11/10/2026, extended from 05/10 before
  ads started — `schema-patch-promo-extend-2026-10-11.sql`)**: buying Turma
  2027.1 in the window (normal R$ 2.997, normal checkout) also moves the buyer onto 2027.2
  when 2027.1 closes. Stored as `cohort_promotions`; frozen on `orders.promotion_id` at charge
  time; copied onto the membership (`rollover_to_cohort_id`) in finalize's grant upsert.
  The membership row is MOVED (never a second concurrent membership — the app assumes one)
  by `apply_promotion_rollovers()`: daily cron `/api/cron/promotion-rollovers` (23:00 UTC) +
  a per-user fallback in `requireActiveMembership`. No coupons on the promo turma while open
  (enforced inside `preview_coupon`/`redeem_coupon`), and drip emails/reward pages that SHOW a
  coupon pause for it (`lib/cohort-promotions*`). **Never add a second FK from
  `user_cohort_memberships` to `cohorts`** — every `cohort:cohorts(*)` embed goes PGRST201.
  End early: `UPDATE cohort_promotions SET active = false`. Patch: `schema-patch-cohort-promotions.sql`.
  Public promo copy (Karina's v2): NO struck-through price, and NEVER an exam month ("prova de
  maio/setembro") — INEP hasn't announced 2027; `cohorts.test_date` is an internal reference.

- **NFS-e = national Emissor, MANUAL, one fiscal screen for all products (Karina 2026-10-27).**
  `/admin/notas-fiscais` lists Revalida `orders` (paid + refunded) AND `clinact_invoices` (one row
  per PAID PagBank invoice — first charge and every renewal), filters Produto × Situação. It only
  RECORDS what she did on https://www.nfse.gov.br/EmissorNacional (número + data de emissão,
  cancelada, ClinAct reembolsada) — never stores a certificate/credential, never issues anything.
  **Cancelada (the nota) ≠ Reembolsada (the money)**; no ISS rate on screen (paid inside the
  Simples/DAS); service code 080201; the installment surcharge is NEVER part of the service value.
  Checkout has PF (default) / PJ: a PJ order keeps the student (`billing_first/last_name`, `cpf`)
  separate from the tomador (`billing_company_name`, `billing_cnpj`); PagBank customer = the company.
  `clinact_invoices` is written best-effort by `lib/clinact/invoices.ts` from checkout + the renewal
  reconcile (cron/webhook), keyed by INVO_ id, DO NOTHING on conflict — never the access authority.
  Patch: `schema-patch-nfse-national-v2.sql`; backfill: `scripts/clinact-backfill-invoices.ts`.
  **v3 (Karina's third reply):** (a) **the ClinAct tomador is NEVER the cardholder** — the checkout's
  "Dados para a nota fiscal" block picks o próprio aluno / outra PF / PJ with the full address
  (`tomador_*` on `clinact_subscriptions`, copied onto each invoice; `billing_*` = cardholder =
  payment only); shared validator `validateNfseTomador` in `lib/br.ts`. (b) **`internal_test`** on
  orders + clinact_invoices: every record before 28/10/2026 is an internal test (no real sale yet) —
  listed only under "Testes internos", never a sale or a pending nota (screen, bell, dashboard); later
  test purchases are marked by hand in the modal. Her WebISS sentences are verbatim locale keys
  (`webissTestNota` / `webissTestRefunded`); a WebISS nota is NEVER auto-cancelled. ClinAct
  description is her text verbatim. Patch: `schema-patch-nfse-national-v3.sql` (also marks the
  25/09 R$ 29,90 invoice refunded).
  **v4 (Karina 2026-10-28):** the Revalida checkout has the SAME block — ONE component
  `components/checkout/nota-fiscal-fields.tsx` renders it for both checkouts (never fork it). Revalida
  orders snapshot `tomador_*` (patch `schema-patch-nfse-revalida-tomador.sql`); `billing_first/last_name`
  + `billing_cpf` are ALWAYS the student (`billingFromTomador`), the student block appears only for
  outra PF / PJ. Card holder CPF is sent apart ("O titular do cartão tem o mesmo CPF…" checkbox) and is
  the PagBank holder `tax_id`; the PagBank customer is the tomador. Orders without `tomador_type` are
  legacy: the fiscal screen derives them from `billing_person_type` as before.
  **v5 (Karina 2026-10-28, approval round):** a paid order with `amount_cents = 0` (100% coupon) is a
  **"Matrícula gratuita — sem cobrança", never a sale**: own filter on the fiscal screen (no nota form;
  the issue route refuses it), out of the NFS-e backlog (bell/digest/dashboard), dashboard sales totals,
  billing "Pagos", Google Ads OCI purchases (order AND lead path) and GA4 `purchase`; never attributed to
  an ambassador. Derived from the amount, no column. Still markable "Teste interno"; "Estornar" on it
  only revokes access (refund route `couponOnly`).

- **Meta Pixel + Conversions API (Karina 2026-11-04/09) — LIVE (`META_PIXEL_LIVE = true` in
  `lib/meta/config.ts`).** One Pixel/dataset `1642376477393533` ("MedHelpSpace | Web") for both products.
  Pixel only on an ALLOWLIST (`META_PIXEL_PATHS`: /, /revalida, /loja, /checkout, /signup, /clinact,
  /clinact/gratis, /clinact/assinar — never /app, /admin, member areas, /clinact/caso) and only after an
  EXPLICIT "Aceitar" (`mhs_ads_consent`, separate from GA's opt-out cookie). PageView + InitiateCheckout in the
  browser (`disablePushState` + `allowDuplicatePageViews` + autoConfig off — fbevents drops every PageView
  after the first without it). Each browser event is ALSO re-sent by the server via `POST /api/meta/event`
  with the SAME event_id (`3cad04f`) — the Pixel's own request can carry no Test Events code, so in test mode
  only server events show in Events Manager (Karina's TEST35482 run saw no PageView before this). The route
  allowlists PageView/InitiateCheckout + META_PIXEL_PATHS, re-checks consent. **Audit fixes (Karina 2026-11-09):**
  (A) the browser Pixel fires ONLY on an address whose query is nothing but `fbclid` and has no #fragment
  (`browserUrlSafeForMeta`) — any other address (`/signup?next=…`, `?cohort/cupom/plano`, utm links) goes
  SERVER-ONLY; the browser hands the server origin+path only, and an fbclid is kept as `_fbc` client-side;
  (B) site-wide `Referrer-Policy: strict-origin` (next.config) — never read the Referer for a page URL, the
  checkout routes name their page in `captureMetaContext(request, userId, pageUrl)`; (C) Purchase custom_data
  is an allowlist (`PURCHASE_CUSTOM_FIELDS`): no order id, no payment method. **Purchase is server-only** (CAPI): Revalida from `finalizePaidOrder`'s race
  winner, ClinAct from `recordPaidInvoices` for occurrence 1 only (never renewals); context (fbp/fbc/IP/UA)
  frozen at checkout on `orders.meta_capi` / `clinact_subscriptions.meta_capi` ONLY with ads consent;
  `meta_capi_events` (event_id PK = `revalida_<order>` / `clinact_<SUBS_id>`) is the dedupe claim. Skips R$ 0,
  `internal_test`, admins / `mhs_internal` browsers. Test mode: `?meta_test=TESTxxxx` on any public URL makes
  that browser a Test Events browser (Pixel loads; CAPI events carry the code). Token
  `META_CAPI_ACCESS_TOKEN` (system user, no expiry) in Vercel prod + `app/.env.local`. Went live together
  with Karina's approved /privacidade text (item 3 Meta paragraph, item 6 GA + Meta Pixel) via
  `schema-patch-privacidade-meta.sql` (rollback file restores the 2026-11-02 text; turn the constant off in the
  same deploy). `?meta_test=` still works after go-live for Test Events checks. Patches:
  `schema-patch-meta-capi.sql`, `schema-patch-privacidade-meta.sql` (prod + local).
  **Withdrawal (Karina 2026-11-10, item 4):** footer "Preferências de cookies" (`CookiePreferencesLink`, shown only
  where Meta is active) reopens the SAME banner; "Recusar" after a "granted"
  runs `withdrawMetaConsent()`: fbq consent revoke, `_fbp`/`_fbc` deleted (host-only + .medhelpspace.com.br), and
  `POST /api/meta/revoke` nulls `meta_capi` on ALL the signed-in user's orders + `clinact_subscriptions` row — so a Pix
  paid later sends no Purchase (capi.ts reads the context at send time). Signed out → cookie `mhs_meta_revoke=1`,
  finished by MetaPixel at the next sign-in. `track()` re-reads consent at send time (fbq outlives a withdrawal).
  Meta domain verification tag is in the root layout `verification.other` — keep it (Meta re-checks).

- **Financeiro (Administração → Comercial) — period, CSV, internal tests (Karina 2026-11-19).** `/admin/billing` reads EVERY
  order (paged past the 1000-row cap) and filters in the browser by the ORDER date in Brasília (`lib/admin/billing-period.ts`,
  pure): todo o período / mês e ano / data / intervalo, combined with status, search and "Pedidos reais | Testes internos".
  Indicators follow the period only and never count a test or a R$ 0 enrollment. "Exportar CSV" = exactly the listed rows
  (`;`, decimal comma, UTF-8 BOM — Excel pt-BR). **A test is `orders.internal_test` — the SAME flag as the Notas Fiscais
  screen** (one meaning everywhere: not a sale); marked/unmarked in bulk with a confirmation by `/api/admin/billing/test`
  (billing roles, writes only that flag, audited `nfse_test_marked/unmarked` with `source: financeiro`). Never delete an order.

- **Deleting a member who paid ClinAct (2026-11-20).** `clinact_invoices.user_id` is nullable + ON DELETE SET NULL (was
  RESTRICT → "Database error deleting user"): the invoice is a fiscal record and stays, like orders. `deleteMember` REFUSES
  (returned `{ok:false, reason:"clinact_subscription_active"}`, never thrown) while a ClinAct subscription is not
  CANCELED/EXPIRED — the cascade would drop our row while PagBank kept charging. An invoice without an account cannot be
  refunded from the screen (refund at PagBank). Patch: `schema-patch-clinact-invoices-keep-on-delete.sql` (+ rollback).
  The 10 never-paid June test orders were permanently deleted at Karina's request (`scripts/delete-test-orders-2026-11-20.js`,
  backup `parsed/financeiro/`).

- **Revalida Plus, etapa 1 — product catalog + no turma written in code — LIVE prod + local (Karina 25/11, published 2026-11-26).**
  `revalida_products` (kind `revalida` | `revalida_plus`, `first_cohort_id`, `second_cohort_id`) is WHAT is contracted; `cohorts`
  stays the edition. Every turma has its own individual product with the same slug (trigger on cohorts), so `/checkout?cohort=`
  is unchanged; `orders.product_id` + `product_snapshot` (lib/product-snapshot.ts) freeze the purchase; memberships carry
  `product_id` + `source_order_id` (plain uuid — never a FK from memberships to orders or a 2nd one to cohorts: PGRST201; embeds
  from revalida_products must NAME the constraint). Price/promo/"à venda" stay on `cohorts` until etapa 4. **No turma slug and
  no coupon table in code** (a test refuses them): `lib/cohorts/funnel-config.ts getFunnelConfig()` (+ pure
  `funnel-config-shared.ts`) gives the default turma (`site_settings.default_cohort_slug`), the pickable turmas, each turma's
  "quando" text (`cohorts.funnel_when_label`; empty = full date when confirmed, else semester + year, NEVER a month) and the
  coupon the funnels offer (`funnel_{welcome,recovery,undecided}_coupon_code`) — offered ONLY for the turmas that coupon is
  valid for, so a new turma must be added to the coupon in /admin/coupons. Sales-page FAQ `faq.4.a` uses the `{turmas}` token.
  Turmas screen: settings card, per-turma funnel text, "Excluir" (super_admin) — `admin_delete_cohort()` deletes only when
  `cohort_delete_blockers()` is empty and lists every reason otherwise; **building it was not permission to delete any turma**.
  Nothing new is public before January 2027 (her order); no Plus product exists yet. Apply/rehearse:
  `scripts/apply-revalida-plus-etapa1.js` (21 checks, backup, rollback proven). Patches: `schema-patch-revalida-products.sql`,
  `schema-patch-cohort-admin-autonomy.sql` (+ rollbacks; roll back in reverse order, code first).

- **Revalida Plus, etapa 2 — one membership for two editions — LIVE prod + local (rule approved by Karina 26/11, published 2026-11-26).**
  A Plus membership is the ordinary `user_cohort_memberships` row with `product_id` → a `revalida_plus` product, `cohort_id` = the
  FIRST edition and `rollover_to_cohort_id` = the second. `apply_promotion_rollovers()` moves a Plus row only when the first
  turma's ACCESS PERIOD ended AND its date is confirmed AND the exam was held (launch-condition rows keep their own rule: one
  day before the turma closes). While a Plus passage waits, `membership_is_open()` keeps the row open (access + first 60D) until
  the SECOND turma's access ends — `user_has_active_membership` / `user_has_module_access` call it. **Refunds go through ONE
  function, `revoke_membership_for_order(order)`** (webhook AND admin route; never delete memberships in route code): it follows
  `source_order_id`, keeps the access when another paid order of the same turma stands, and never keeps more than that order
  paid for. `admin_upgrade_membership_to_plus` (Membros → "Fazer upgrade para …", billing roles, audited);
  `plus_passages_waiting()` feeds the Turmas warning. finalize grants Plus via `plusEditions()` (mismatch = order stays
  pending). Meu Plano: `DerivedPlan.examHeld` (CONFIRMED date passed → no items, no forecast; an estimated past date changes
  nothing); sentences in `lib/revalida-plus/notices.ts`. `assignMemberToCohort` (manual turma change) wipes product + passage.
  Proof: `node scripts/revalida-plus-cenarios.js [--prod]` (25 scenarios, always rolled back). Patch:
  `schema-patch-revalida-plus-passage.sql` (+ rollback, proven on local).

- **Revalida Plus, etapa 3 — the MedHelp 60D per cycle — LIVE prod + local (2026-11-27, `0341d99`).** The cycle is the turma
  the membership is on; the boundary is `user_cohort_memberships.rolled_over_at`. `medhelp60_checks.cycle_cohort_id` (PK
  `user_id, cycle_cohort_id, item_key`): the checklist of the second cycle starts blank, the first cycle's ticks stay. The
  Simulados 100Q cards count only answers since the passage (`loadQuizStats(ids, {since})`) — **`quiz_attempts` is never
  deleted**. `lib/medhelp60/cycle.ts` (`getD60Cycle`, `d60RereadsPaused`, `loadPreviousD60Cycle`) + pure `cycle-shared.ts`;
  the 60D page shows "Registro do MedHelp 60D anterior"; Fórmula/MemoreCards re-reads wait while the 60D is closed between
  the cycles. Scenarios 26–28 in `scripts/revalida-plus-cenarios.js`. Patch: `schema-patch-medhelp60-ciclos.sql` (+ rollback).
  Next: etapa 4 (catalog/prices/campaigns/sales-page editing/checkout by product) after the 19/12 campaign.

- **Turmas — "Excluir" with blocking vs historical links (Karina 2026-11-26) — LIVE prod + local (2026-11-27, `337c7d3`, patch `schema-patch-cohort-archive.sql`).** `cohort_delete_blockers()` returns `kind`: *blocking* (open access, passage into it, pending order,
  paid real order without nota, unpaid commission, Plus product, active launch condition, active ambassador, on sale,
  default turma, history on an edition not ended) or *historical* (settled orders, leads, coupons, notices, tickets, ended
  memberships). `admin_delete_cohort()`: blocking → refused; nothing → deleted; only history → **archived for good**
  (`archived_at`, inactive, not for sale, listed only under "Turmas arquivadas", `admin_restore_cohort()` brings it back
  inactive). **Archiving never touches a historical record** (a test refuses it). Building it is still NOT permission to
  delete or archive any turma — she does it herself. Proof: `node scripts/turma-exclusao-cenarios.js [--prod]` (20
  scenarios, rolled back; prints what Excluir would do to each real turma).

- **One student, one enrollment + Plus protection on Membros (Karina 2026-11-26) — LIVE (2026-11-27, `f8c5431`, code only).**
  A student with an enrollment IN FORCE (turma access not ended, OR a passage programmed) cannot buy another turma: rule in
  `lib/enrollment/purchase-block.ts` (pure), enforced on the checkout page (screen "Você já tem uma matrícula vigente"), in
  `/api/pagbank/charge` (409 before coupon/order/charge) and in `finalizePaidOrder` (a late payment grants NOTHING: order kept,
  admin alert `payment_problem` stage `enrolled_elsewhere`). Ended access with no passage buys normally. `assignMemberToCohort`
  RETURNS `{ok:false,error:"PROTECTED"}` for a Plus product or any programmed passage; the exception needs
  `confirmProtected: true` (own modal) and is audited `membership_protected_override`. Tests: `app/tests/uma-matricula-por-aluno.test.ts`.

- **Revalida Plus, etapa 4 — IN PROGRESS (Karina authorized the start 2026-11-27; NOTHING public before her January 2027 go).**
  Part 1 LIVE prod + local (2026-11-27, patch `schema-patch-catalogo-comercial.sql`, `558fdf6`; `catalog_source` = `turmas`):
  `revalida_products` gains `price_cents`, `status` (draft/published/closed), `sale_starts_at/ends_at`, `display_order`,
  `next_price_cents/next_price_at` (a programmed PERMANENT regular-price change — never a promotion), `show_struck_price`,
  `show_discount_percent`, `tagline`; `revalida_campaigns` + `revalida_campaign_products` (the promo PRICE in cents is the
  truth, the percentage is always computed — `advertisedPercent` never rounds up). Rules in `lib/catalog/pricing.ts` (pure),
  database twins `product_regular_price_cents` / `product_offer` / `product_on_sale` — keep identical.
  **THE SWITCH: `site_settings.catalog_source` = `turmas` (now) | `produtos`.** While `turmas`, the storefront, checkout and
  coupons read `cohorts` exactly as before (Black Friday and the 5–19/12 campaign run from the Turmas form) and trigger
  `cohorts_z_mirror_commerce_to_product_trg` keeps each individual product = its turma (the `z_` is needed: it must fire
  after `cohorts_sync_individual_product_trg`). Cutover (after 19/12) = migrate + flip; rollback = flip back.
  Part 2 LIVE (same push): `/admin/produtos` (billing roles; nav Comercial → "Produtos e campanhas"), actions
  `actions/catalog-admin.ts` (create Plus as draft, edit product, programmed price, campaigns with the two-way calculator,
  publish refused on window/no product/price not below regular/overlap, end now, delete; all audited). While the source is
  `turmas`, an individual product's name/price/status/sale end/order are read-only there (set in Turmas). Locale namespace
  `catalog`. Tests: `app/tests/catalogo-admin.test.ts`.
  Part 3 LIVE prod + local (2026-11-28, `98f3a41`, patches `schema-patch-catalogo-cupons.sql` + `schema-patch-medhelp60-totais-ciclo.sql`; switch still `turmas`): under `produtos`,
  `getCohortsForSale` / `getCohortProduct` (the ONLY two readers — every page, the checkout, the charge, coupons and
  installments go through them) hand back catalog products in the same `CohortProduct` shape
  (`lib/catalog/storefront.ts` + pure `storefront-shared.ts`): `id` = the FIRST turma's id, `slug`/`name` = the product's,
  `firstEdition` / `secondEdition` = the turmas, `regularPriceCents` always set (the struck price may be hidden). So
  `/checkout?cohort=<product slug>` sells a Revalida Plus with no second code path; the order snapshot keeps both
  editions. Coupons: `sale_terms_for_slug()` gives preview/redeem the list price + "offer in force" from the turma
  (`turmas`) or the product + campaign (`produtos`); scoping is by the slug the checkout sends, so a coupon limited to a
  turma reaches a Plus only when the Plus is ticked (`getCouponTargets`). A pending Pix of another product of the same
  first turma is superseded, never reused/resumed. **Two products can share `CohortProduct.id`** (a Plus and the single
  edition of its first turma): storefront code must key by `slug`/`productId`, never by `id` — to fix in part 4, with the
  hardcoded "-50%" Black Friday copy on /revalida. Proof: `scripts/catalogo-cenarios.js` (30), `app/tests/catalogo-loja.test.ts`.
  Also built: the previous-cycle 60D record shows "X de Y itens" (`schema-patch-medhelp60-totais-ciclo.sql`: today's
  tickable keys in `medhelp60_edition_items`, written by the app; `medhelp60_cycle_totals` written ONLY by a trigger at the
  passage, never recalculated).
  Part 4 BUILT (2026-11-29, local commits; prod patches `schema-patch-sales-benefits.sql` + `schema-patch-seed-sales-texts.sql`
  NOT applied yet): **benefit lists are data** — `sales_benefits` (surface `sales` | `store` | `store_60d` × stage
  `published` | `draft` × scope all / kind / product), written ONLY by `sales_benefits_save_draft` / `_publish` /
  `_discard_draft`, edited at `/admin/produtos/beneficios` (add, delete, hide, reorder, per product; billing + content roles).
  The public pages read them only under `produtos` (`getStorefrontBenefits` → null under `turmas` or on any error → the page's
  own hardcoded list). **/loja and /revalida are thin pages over `components/landing/loja-view.tsx` and `revalida-view.tsx`**,
  shared with the STAFF PREVIEW `/previa/loja` + `/previa/revalida` (`lib/catalog/preview.ts`): the real pages fed with the
  product catalog whatever the switch says, at a chosen Brasília instant (`?em=`), counting drafts only when asked
  (`?rascunhos=1`); never cached, never indexed, writes nothing. Cards: campaign wording (`discountText`), campaign note,
  tagline, Plus editions line; the struck price is optional. **Launch condition** (`cohort_promotions`) is managed at
  `/admin/produtos/condicoes` (`lib/catalog/launch-conditions.ts` rules: one per turma at a time, destination exam later,
  the two turmas locked and no delete once an order/membership carries it — end it instead). A Plus purchase is named as
  the product in the purchase e-mail and admin alert (`purchasedName`). Proof: `scripts/catalogo-cenarios.js` (38),
  `app/tests/catalogo-beneficios.test.ts`, `catalogo-condicao-lancamento.test.ts`.
  Part 4 is LIVE prod + local (2026-11-29, `a641424`).
  Part 5 LIVE prod + local (2026-11-29, `927d6c6`, patch `schema-patch-catalogo-cutover.sql`; store still on `turmas`): **the switch is
  two guarded database functions.** `catalog_switch_to_products(actor)` refuses on blockers (`catalog_cutover_report()`: a
  promotion of a turma on sale with no end, a product out of step with its turma, an empty benefit list), turns the turmas'
  promotions in force or programmed into published campaigns (`migrated_from_turmas`), flips `catalog_source` and then CHECKS
  that every turma on sale is on sale as a product at the same price — any difference raises and the whole call is undone.
  `catalog_switch_to_turmas(actor)` flips back, ends the migrated campaigns and re-syncs each turma's product. Called only
  by `actions/catalog-switch-admin.ts` (super_admin; card "De onde a loja lê produtos e preços" on /admin/produtos), which
  also revalidates the public pages. After the switch the Turmas screen locks its commercial fields and points to Produtos.
  Rehearsed on local: visible text of /loja identical before and after. **The switch itself happens only on Karina's
  authorization, after the 19/12 campaign — installing the patch switches nothing.** Proof: `scripts/catalogo-cenarios.js`
  (49 — run it on local or the rehearsal copy, NEVER with `--prod`: it holds locks), `app/tests/catalogo-troca.test.ts`.
  The price card of the sales page asks "Qual é a sua prova?" above a list that will include the Plus — a text she edits
  inline (`pricing.cohortPrompt`). Unnamed turma promotions show "50% OFF" instead of "−50%" after the switch (campaign wording).
  Proof: `node scripts/catalogo-cenarios.js [--prod]` (21 scenarios, rolled back). Tests: `app/tests/catalogo-precos.test.ts`.

- **Revalida Plus, etapa 5 (Karina 2026-11-29) — price sync LIVE (`e1e169b`); per-product texts + January scenario LIVE prod + local (2026-11-29, `5fd9f1d` + `93226f8`, patch `schema-patch-product-texts.sql`).**
  **Price sync:** the cached pages (/, /revalida, /loja) carry `validUntil` = the next instant a shown price can change by the clock
  (`lib/catalog/price-boundaries.ts` pure, `price-sync.ts` loads the instants for the source in force); the client (`components/landing/price-sync.tsx`:
  `PriceSync` + `LivePrice`) calls the server action `syncStorefrontPrices()` at that instant, which revalidates the pages once per boundary
  (`site_settings.storefront_synced_at`). Checkout: `priceValidUntil` → refresh at the boundary; a changed amount shows the blocking notice "O valor desta
  compra mudou" (buyer must accept; coupon cleared); the charge route's 409 `priceChanged` stays as the backstop. Tests `sincronia-de-precos.test.ts`.
  **Per-product texts:** nullable `revalida_products.description / access_text / d60_text / price_note / cta_text` (length CHECK), edited on EVERY product in
  Produtos e campanhas whatever the switch says; `CohortProduct.description / accessText / sixtyDayLines / priceNote / ctaText`. A card uses the product's
  text when set, else the shared `SiteText` / the 60D line computed from the turma (`d60_text` = one line per cycle, so a Plus lists two). Read only under
  `produtos` and in `/previa/*` — nothing public changes while the store reads `turmas`. Tests `catalogo-textos-por-produto.test.ts`.
  **January scenario** (regular prices change + new products open + campaign starts at ONE instant): `scripts/catalogo-cenarios.js` scenarios 50–56
  (56 total, LOCAL / rehearsal copy only) and `app/tests/catalogo-cenario-janeiro.test.ts`.

- **COMMERCIAL PLAN IN FORCE — Karina 2026-11-30 15h54 BRT (msg 1a22dcf2894c2a05; verbatim in gitignored `parsed/karina-2026-11-29/resposta-1a22dcf2894c2a05.txt`). It REPLACES every earlier December/January calendar, price and campaign, including the bullet right below.**
  Launch **05/12/2026** (all ready 04/12). 01–04/12: regular prices stay R$ 2.997 (2027.1) / R$ 3.997 (2027.2). The 40% campaign of 5–19/12 and
  the launch conditions on 2028.1 / Plus are CANCELLED. From 05/12, PERMANENT regular prices, no struck price / percentage / badge:
  2027.1 **R$ 1.897**, 2027.2 **R$ 2.097**, 2028.1 **R$ 2.497** (new turma), Revalida Plus 2027.2 + 2028.1 **R$ 2.997**. No automatic price
  change on 20/12 or in January. Headline price on the sales page and store = "12x de R$ X", "ou R$ Y à vista" below (never implying
  interest-free; her simulator values must match what OUR checkout charges). Section copy: "NOVAS TURMAS, NOVAS OPORTUNIDADES" /
  "Escolha sua preparação." / "O sistema é o mesmo — você escolhe a opção que melhor se encaixa no seu momento de preparação para o
  Revalida." / "Qual é a sua preparação?" — never "Uma nova fase da MedHelpSpace". This time CLAUDE does the whole configuration, the
  switch to the catalog and the launch — but only AFTER she approves the feasibility opinion + a preview (desktop + mobile); until her
  final go nothing new is public (not by direct link, not by a checkout request). Second-phase prices (after the 2027.1 exam): to be
  revised by her — programme nothing from the old tables. Exam dates stay an internal reference, never published as confirmed.

- **Launch 05/12 — PREPARED + ARMED on prod (2026-12-01 night, `07e4353`, Justin's go + Karina's authorization; MOVED to 04/12 13h00 BRT, `b4186e4`).** Runbook `scripts/lancamento-0512/`
  (README). Done: step 0 patches (`schema-patch-catalogo-parcelamento.sql`, `schema-patch-lancamento-0512.sql`, `schema-patch-lancamento-0512-agendamento.sql`
  — creates pg_cron + pg_net), step 1 (turma `revalida-2028-1` id 104 active NOT for sale, DRAFT products 146 + 147, launch row), step 2
  (**`catalog_source = produtos` since 01/12** — offer identical). Two pg_cron jobs call `launch_0512_scheduled_tick()`: every minute 03:00–03:59 UTC on
  05/12 (attempts) + 04:00–04:10 (follow-up only); after any successful attempt the DB calls `GET /api/storefront-sync` (pages rebuilt at once); if nothing
  went in by 00h59 BRT it calls `POST /api/launch-alert` (one e-mail to every super_admin, old offer stays). Evidence: `commercial_launch_ticks`.
  `3-agendar.js --verificar` shows jobs/ticks/answers; after the launch `--apply --remover`. The `3-lancar.js` manual run can still be used alongside.

- **SUPERSEDED by the bullet "COMMERCIAL PLAN IN FORCE" above (kept as history) — Karina's "Resumo dos novos preços — 2026/2027", UPDATED version (2026-11-30; etapa 5 APPROVED by her).**
  Verbatim e-mails + both documents in gitignored `parsed/karina-2026-11-29/` (`revalida-plus-email-0022.txt`, `precos-atualizado.txt`).
  **December 2026:** regular prices stay (2027.1 R$ 2.997, 2027.2 R$ 3.997); ONLY 2027.1 has the 40% campaign, 5–19/12
  (R$ 1.798,20) — SHE configures it herself in Comercial → Turmas. **January 2027 (on her go):** permanent regular prices with NO
  struck price / percentage / badge — 2027.1 R$ 1.997, 2027.2 R$ 2.297; new products 2028.1 R$ 2.997 and Plus 2027.2 + 2028.1
  R$ 3.497; a 10-day launch condition ONLY on the two new ones (2028.1 R$ 2.497, Plus R$ 2.997; dates hers, e.g. 11–20/01); the
  old 30% campaign is CANCELLED. **After the 2027.1 exam:** 2027.1 leaves the store; 2027.2 R$ 1.997; 2028.1 R$ 2.497; 2028.2
  R$ 2.997; Plus 2027.2 + 2028.1 R$ 3.297; Plus 2028.1 + 2028.2 R$ 3.997; no campaign. She will configure everything herself
  in the admin panel. Scenarios 50–59 of `scripts/catalogo-cenarios.js` and `app/tests/catalogo-cenario-janeiro.test.ts` follow
  THIS plan (the first version of scenario 50 wrongly used R$ 2.997 as today's 2027.2 price — a test fixture only, never
  production). Still binding: no change to the prices in force, no early switch to the catalog (her express go, after 19/12),
  nothing new public; the switch is NOT the commercial launch.

- **Checkout step 2 = "Dados da compra" (Karina 2026-12-04, presentation only).** Steps "Conta → Dados da compra → Pagamento"; the shared
  `nota-fiscal-fields.tsx` block is titled "Dados da compra" with her sentence "Informe os dados necessários para a emissão da sua nota fiscal."
  (both checkouts). On phones the step labels sit under their numbers. Fields, validation and fiscal rules unchanged. Test `checkout-dados-da-compra.test.ts`.

## Programa de Embaixadores, from the Status tracker (heading added)

### Programa de Embaixadores (pilot)

Contract terms are enforced in the DB, not in route code — see the commission trigger
in `schema-patch-ambassadors.sql`. Commission base is `base_amount_cents - discount_cents`
(installment interest excluded, PagBank fees NOT deducted); release is BR-today + 30 days.
The trigger is wrapped in an exception handler on purpose: it runs in the same transaction
as `finalizePaidOrder`'s status flip, so a commission bug must never be able to roll back a
payment that has already granted membership.

- [x] Schema — ambassadors, clicks, commissions ledger, payouts, order attribution (applied to prod AND local; trigger verified with 15 checks in a rolled-back transaction)
- [x] Attribution capture — `/r/<CODE>` records the click, sets a 30-day HttpOnly cookie, and redirects; the charge route freezes the attribution onto the order. Coupon outranks link; last click wins.
- [x] Release cron — `/api/cron/ambassador-commissions`, daily 08:00 UTC (05:00 BRT). Flips pendente → liberada at `release_on` using `todayKeyBR()`, re-checks the order is still `paid`, and re-asserts `status='pendente'` in the UPDATE so a concurrent run can't double-release.
- [x] Ambassador panel — `/embaixador`, read-only (cl. 8.1). Deliberately NOT under `/app`: that layout requires an active cohort membership and most ambassadors hold none, so the route does its own auth check and gates on having an `ambassadors` row. Dark-only (outside the `/app`+`/admin` theme-unlocked zone). Mobile-checked at 375/414/768.
- [x] Admin — `/admin/embaixadores` (billing tier only): create/edit ambassadors, per-ambassador totals, and the full cl. 7.5 cycle — close the month, record the NFS-e, mark paid, reopen. Closing takes commissions *released* up to the end of the reference month (later ones wait for the next cycle) and includes negative adjustments, so a chargeback reduces the payout. Reopen is refused once paid.
- [x] Cohort price/date changes are audited (`cohort_create` / `cohort_update` in `admin_audit_log`, before → after, money rendered as BRL)

- **Store text drafts — PUBLISHED 2026-12-07 ~02:10Z (Karina 2026-12-06 17h24 BRT, thread 1a243d62aac187bd, "após as 23h").**
  Parts 1 (product-card texts: Rascunho / Salvar rascunho / Abrir pré-visualização / Publicar / Descartar rascunho; price,
  installments, status and dates never drafted) and 2 (sales-page and store texts edited inside the preview save to
  `site_content_drafts`; direct public inline edit still saves at once; conflict panel with the three versions, default
  "Manter a versão publicada atual"; payment texts only by geral + financeiro, also in a joint publication). Commits
  360c07a, 49a80d8, f2805df; patch `schema-patch-catalogo-rascunho-textos.sql` (+ rollback) applied on production
  (new tables `revalida_product_text_drafts`, `site_content_drafts` + their functions; no public table rewritten).
  Read-only snapshots `parsed/karina-2026-12-06-publicacao-textos/antes.json` / `depois.json`: site_content 553 rows
  (hash identical), products 6 (prices identical), benefits 37 (hash identical), cohorts 5 identical; only the draft
  tables (0 rows) and functions differ. The "4 Issues" badge she saw in the test prints is the Next.js development
  overlay (PagBank installment-quote 403 with the local test key) — dev-only, not in production. Benefits "Flashcards"
  / "AudioCards" are the same text on production; spaced review is its own line. Guide v06/12
  (`parsed/reorganizacao/entregas/build_guia_produtos_2026_12_06.py`, section 12). Separate procedure from the Revisão
  publication of the same night.

### MedHelp 60D independente — Etapa 3, catálogo, campanhas e checkout — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 08/12 19:10Z (msg 1a25710c96f935f3, thread 1a255abbf4a6c233) approved Etapa 1 and authorized Etapas 2 and 3 in
parallel, test environment only. NOT authorized: production, production DB, real enrollments, public product, real
charges, commercial activation, sales, Etapas 4–5. Branch `wt/60d-etapa3` (worktree `mhs-wt/60d-etapa3`, from Etapa 1
`1ccf73b`), NOT merged, NOT on production. Patch `schema-patch-60d-etapa3-catalogo.sql` + `-rollback.sql`, LOCAL only.

Prices (hers): regular R$ 1.097,00 (12x R$ 113,46, total R$ 1.361,49); special R$ 897,00 (12x R$ 92,77, total
R$ 1.113,27). Instalments come from the PagBank fee simulation like every product (the factor reproduces her numbers).

- Product kind `medhelp_60d` in `revalida_products`: one per edition (`revalida_products_one_medhelp60_per_cohort`),
  no second edition, kind never changes. Born DRAFT, no price and `sales_authorized = false` (forced by trigger on
  insert). Changing `sales_authorized` = super_admin only (DB trigger + `setMedhelp60SalesAuthorized`).
  `show_struck_price` / `show_discount_percent` forced false (no struck price, no percentage — hers).
- THREE separate conditions to sell, none automatic (a confirmed exam date or a published edital changes none):
  published, `sales_authorized`, and the general switch `site_settings.medhelp60_independente_ativo` (super_admin,
  `setMedhelp60CommercialSwitch`). The switch is COMMERCIAL ONLY: no access rule reads it.
  `medhelp60_product_sellable()` / `medhelp60_commercial_switch_on()`.
- Hidden: `loadProductsForSale` excludes the kind (store cards, sales page, home, funnels, coupons, ambassadors never
  see it); only `/loja` adds it through `getMedhelp60ForSale` once sellable. Members cannot read 60D rows through the
  API (policy `revalida_products_read`). Checkout and charge reach it only by `loadProductBySlug` (sellable or null).
- Moment (`lib/catalog/medhelp60-moment.ts`): campaign in force before the opening = "pré-venda", after = "lançamento"
  (the SAME campaign; the wording turns at 00:00 BRT of `cohort_module_access.unlock_date`, never restarts it); no
  campaign = regular. Access text follows the same opening the gate uses: before it "Acesso programado." (also after a
  postponement and when the opening is unknown). Her illustrative texts are the defaults; six draftable columns per
  product (`presale_*`, `launch_*`) replace them. The opening and the 60D launch campaign's derived opening are price
  refresh instants (`price-sync.ts`), so the pages turn at the opening.
- Launch campaign (`revalida_campaigns.end_rule = 'medhelp60_launch'`, `min_duration_days` 1–60, admin-configurable,
  default 7): end = LEAST(sale end, GREATEST(opening, start + minimum)) — scenario 1 (pre-sale ≥ minimum → ends at the
  opening), 2 (shorter pre-sale → continues after the opening until the minimum), 3 (no pre-sale → minimum from the
  start, or no campaign = regular price). Recalculated on admin edits, product link, exam-date change and sale-end
  change; once ended never reactivated; after the opening a date change no longer moves it. A 60D product is ONLY in
  a launch campaign and a launch campaign has exactly one 60D product (`MEDHELP60_CAMPAIGN_RULE` / `_ONE_PRODUCT`).
- Purchase blocks, same edition, also before the opening (`medhelp60_purchase_block`): existing 60D enrollment, any
  other enrollment of the edition (regular preparation), a Plus / passage covering it (`rollover_to_cohort_id`), a paid
  order of it. Asked by the checkout page (blocked screen), the charge route (409) and `finalizePaidOrder` (hold +
  alert `medhelp60_blocked`, no grant — covers simultaneous payments and repeated confirmations); the orders trigger
  `orders_medhelp60_guard` refuses the same plus an order without product but 60D snapshot, a rewrite into a 60D order,
  a wrong edition and a product not for sale. No coupon, launch promotion or ambassador attribution on 60D orders.
- Enrollment: a 60D order ALWAYS yields `medhelp_60d` (`ucm_derive_access_level` reads the order's product); a 60D
  order with an unreadable product yields NULL (no access + admin alert), never `completo`. Admin Plus upgrade
  unaffected. Refund/chargeback (`revoke_membership_for_order`): another paid order of the same 60D product keeps the
  row (re-pointed), else only that order's row is deleted.
- Rollback refuses once a 60D order or enrollment exists (`ROLLBACK_REFUSED`); the Etapa 1 rollback got the same guard.
- Admin: Comercial → Produtos e campanhas — new 60D product per edition, authorize / suspend (super_admin), general
  switch (super_admin), launch campaign with minimum duration, moment texts in the text drafts.

Proof: `scripts/60d-etapa3-cenarios.js` (local hosts only, one rolled-back transaction) 78/78 on local and on the copy
of production (refreshed by read-only dump 08/12; patches 1+2+3 applied, ~0.15 s each; rollback 3 → 2 → re-apply clean,
the 2 real enrollments still `completo`); `scripts/60d-etapa1-cenarios.js` 40/40 (new: rollback refused while 60D
enrollments exist); integrated 1+2+3 `scripts/60d-integracao.ts` (local only, real loaders + `finalizePaidOrder` with a
simulated PAID, access read as each student) 33/33. Tests `medhelp60-independente-etapa3.test.ts` (23); suite on
`wt/60d-integracao` 1423 tests, 1422 pass, 0 fail, 1 skip (the 04/12 launch config file). Karina asked (2026-12-08 20:44Z) for that test to run before the final validation: with `parsed/karina-2026-11-29/lancamento-0512/local-preview-data.js` copied into the worktree (gitignored) `tests/lancamento-0512.test.ts` ran 21/21, 0 skipped. The final integrated run of Stages 1–5 includes it.
Browser check (local, 08/12): store and checkout at 375/414/768 px. Fixed there (01d36eb): no "Acesso imediato" in the
store trust line or the top bar while a 60D card is in scheduled access; the 60D card is labelled "Intensivo" without
the per-turma 60D line; the checkout summary of a 60D drops "Acesso ao sistema completo" / "MedHelp 60D incluso"; a
regular student of the same edition reads "Você já tem a preparação completa desta edição…" (the 60D database block
now runs before the same-turma check, as in the charge route). Known, left for Etapa 4: the 60D cronograma's
"Ajustar no Meu Plano" link loops a 60D-only student back to /app/medhelp-60d (her decision: "Ajustar disponibilidade
de estudo" inside the 60D page).

### MedHelp 60D independente — own sales page — TEST ENVIRONMENT ONLY (2026-12-08, Etapa 4 §4)

Karina 2026-12-08 20:44Z (Etapas 4+5 authorized, test env only) asked for a commercial page of its own for the intensive,
the destination of paid ads later; hidden and unavailable before the edital + her commercial OK; texts and layout to be
approved by her. Branch `wt/60d-vendas` (from `wt/60d-integracao`), NOT merged, NOT on production.
- `/medhelp-60d` (`app/medhelp-60d/page.tsx`): exists only while a MedHelp 60D product is on sale — the store's own loader
  `getMedhelp60ForSale()` (published + `sales_authorized` + general switch + product catalog, never in mock mode); else
  `notFound()`. Hourly ISR, in `PRICE_PAGES` (regenerated at the opening and the campaign end), refreshed by catalog edits
  and site-text edits. Not in the sitemap, menus, home, `/revalida` or funnels. Meta Pixel paths unchanged (the Pixel
  list is explicit; adding the page is a separate decision). Dark-only like every public page.
- View `components/landing/medhelp60-sales-view.tsx`, shared with the staff preview `/previa/medhelp-60d` (requirePreviewAccess,
  noindex, force-dynamic; instant and drafts chosen in the preview bar, new tab "Página do MedHelp 60D"). Her concept:
  "Edital publicado" / "Intensivo liberado" (by `accessScheduled`), "MedHelp 60D", "A contagem regressiva começou.",
  "Preparação estratégica para a reta final do Revalida INEP."; one price card per edition on sale with the product's
  moment texts (badge, price, "ou 12x de …" from the PagBank ladder, access text, note + "Após a campanha: …") — the same
  values as the store and the checkout; the opening date only when the exam date is confirmed (`dateConfirmed`), else
  "60 dias antes da prova"; six included resources, three access steps, closing CTA → `/checkout?cohort=<slug>` (the
  checkout and charge route keep refusing it unless on sale). No struck price, no percentage, no full-preparation pitch.
  Every text outside the price block is a site text `m60v.*` (inline edit + drafts); top bar without "Acesso imediato"
  while access is scheduled.
- Tests `medhelp60-pagina-vendas.test.ts` (11).

### MedHelp 60D independente — Etapa 7, arquitetura do upgrade — TEST ENVIRONMENT ONLY (2026-12-08)

Karina 2026-12-08 authorized ONLY the architecture for a future upgrade of a MedHelp 60D independente student to the full
preparation (`completo`) of the SAME edition, with NO financial rule (no price, discount, credit of the amount paid, public
upgrade option or automatic charge). Branch `wt/60d-etapa7` (from `wt/60d-integracao` 0a80b04), NOT merged, NOT on
production; patch applied to the LOCAL database only.
- Patch `schema-patch-60d-etapa7-upgrade.sql` (rollback `schema-patch-60d-etapa7-upgrade-rollback.sql`). Table
  `medhelp60_upgrades` (one record per upgrade: student, edition, origin 60D order + product, optional paid upgrade order,
  phase at upgrade `before_opening` / `during_access`, reason, who/when, the enrollment and its module releases as they
  were, status `active` / `undone` / `revoked` with closed_at/by/reason/note/order). One ACTIVE upgrade per enrollment;
  a closed record is immutable; never deleted. RLS on, no grant to anon/authenticated, service_role SELECT only: written
  only by the functions. No FK to `cohorts` (memberships keep their one FK).
- The upgrade is the SAME `user_cohort_memberships` row: only `access_level` goes `medhelp_60d` → `completo`; the 60D
  product and the 60D order stay on the row; no order is written or changed. So every record keyed to the student
  (cronograma ticks, lesson completions/progress, quiz attempts, Fórmula, MemoreCards, review schedule, study_plans) is
  kept. `ucm_derive_access_level`: an active upgrade is the only thing that makes a row born of a 60D order `completo`.
- `admin_upgrade_medhelp60_to_completo(user, cohort, actor, reason, upgrade_order?)` and
  `admin_undo_medhelp60_upgrade(user, cohort, actor, reason)`: the actor must be `super_admin` in `profiles` (billing_admin
  NOT allowed — default, Karina decides); reason 3–500 characters; refusals FORBIDDEN, REASON_REQUIRED, NOT_FOUND,
  ALREADY_UPGRADED, NOT_A_MEDHELP60_ENROLLMENT, HAS_PASSAGE, ORIGIN_ORDER_NOT_PAID, MEDHELP60_ENROLLMENT_ENDED, EDITION_ENDED,
  OTHER_ENROLLMENT_IN_FORCE (one student, one enrollment), UPGRADE_ORDER_INVALID, UPGRADE_ORDER_IN_USE / NO_ACTIVE_UPGRADE.
  Allowed before the opening and during the 60D access, while the turma is open. The undo puts the row back to the 60D
  (module releases restored from the snapshot). Each writes `admin_audit_log` in the same transaction
  (`membership_upgrade_medhelp60`, `_undone`, `_closed`).
- Refunds/chargebacks per order (`revoke_membership_for_order`, still the only path): the upgrade's own order →
  back to the 60D while a paid 60D order of the edition stands, else the row is removed; the 60D order → another paid
  order of the same 60D product keeps everything (Etapa 3 rule), else a paid upgrade order keeps the full preparation,
  else the row is removed and the upgrade closed `origin_order_revoked`. Every other order: the Etapa 3 body unchanged
  (test compares it). Another edition, an administrative grant or another order is never touched.
- `admin_upgrade_membership_to_plus` refuses a 60D-origin enrollment (MEDHELP60_ENROLLMENT; otherwise a passage could move
  it to another edition). Deleting an enrollment closes its active upgrade (`membership_removed`). `assignMemberToCohort`
  also refuses (HAS_60D) a row whose product is a 60D product (an upgraded one).
- Reversal: the Etapa 7 rollback refuses once any upgrade was recorded; the Etapa 1 and Etapa 2 rollbacks now also refuse
  with any enrollment of a 60D product (upgraded or not) and with any upgrade record.
- Admin screen `/admin/upgrade-60d` (Pessoas → "Upgrade do MedHelp 60D", super_admin only, page-level role check):
  60D enrollments with phase, exam date, opening, origin order status and the blocker; upgrade form (reason required,
  optional existing paid order to link); history with status, who/when/why, closure, undo form. No amounts shown.
  Labels `medhelp60Upgrade.*` (pt-BR + en), `nav.medhelp60Upgrade`, `auditLog.actions.membership_upgrade_medhelp60*`,
  `members.plus.errors.MEDHELP60_ENROLLMENT`. Code: `lib/medhelp60/upgrade.ts`, `actions/medhelp60-upgrade.ts`,
  `app/admin/upgrade-60d/`.
- Meu Plano: after the upgrade the plan is built for the student; intensive ticks / Fórmula / MemoreCards do not count in
  the regular record (`regularRecord` 0), the 60D record keeps the ticks; Etapa 5 auto-ticks stop (regular rule).
- Known limit (future financial stage): no code path creates an upgrade order today; a second paid order of the same
  turma is still treated by `finalizePaidOrder` as a duplicate payment (alert to refund). Open for Karina: an upgrade
  with its own paid order survives the refund of the 60D order (default chosen).
- Validation (local only): `scripts/60d-etapa7-cenarios.js` 85/85 (one rolled-back transaction; existing students
  identical before/after; rollback restores the three functions); `scripts/60d-integracao.ts` 52/52 (section M added);
  tests `medhelp60-independente-etapa7.test.ts` (23); full suite 1523 pass, 0 fail, 0 skip. Screen data:
  `scripts/60d-etapa7-dados-locais.js` (`--remover` removes it; required before the scenario script).
- **Financeiro: a deleted account's order no longer blanks the buyers' e-mails (isolated publication, Karina 2026-12-09
  15h10 BRT, 60D thread 1a255abbf4a6c233, message 1a25bfffecf10dd2).** She authorized publishing ONLY
  `app/src/app/admin/billing/page.tsx` + `app/tests/financeiro-conta-apagada.test.ts`, separate from the MedHelp 60D
  package (still not authorized). Cause: an order kept after `deleteMember()` has `user_id` NULL; the NULL went into the
  profiles `in` lookup, PostgREST rejected the whole batch of 200, and every buyer in it showed "—". Fix: NULL ids left
  out of the lookup; such an order shows `orders.customer_email` (copied by `deleteMember()`). No migration, no write.
  Commit 30963ed (rebased onto 3ac307e), pushed alone as a fast-forward at 19:17:52Z (16h17 BRT, 0 student events and 0
  orders in the previous hour; 16h BRT had 0 events in 21 days); Vercel Ready 19:19:30Z. Previous production version
  3ac307e (rollback: Vercel instant rollback or `git revert 30963ed`; no data to restore). Read-only snapshots
  `parsed/60d-avulso-2026-12-08/financeiro-publicacao/pre-check-{1,2}.json` / `post-check-1.json`: 9 orders (all
  refunded internal tests from deleted accounts, e-mail kept), 2 memberships, order and membership fingerprints
  identical before and after. Tests: specific 2/2; suite 1330 + 1 skipped (`lancamento-0512.test.ts`, its preview file
  is in the gitignored `parsed/`); 60D candidate `wt/60d-integracao` merged with production (9a6364c), 1606/1606, the
  fix byte-identical there. Evidence print (local test env, same batch with active and deleted accounts):
  `financeiro-publicacao/02-financeiro-mesmo-lote-desktop.png`.

### NFS-e adjustments A–E + fiscal review — PUBLISHED on production (Karina 2026-12-10)

- **Decided by Karina** (Financeiro thread, 2026-12-10): A–E approved 17:19Z; production authorized (message
  1a26187ff538df67) once the refund-after-review condition was met (ade9b43). No schema change.
- **Rule** — one pure module `lib/admin/nfse-rule.ts` feeds Notas Fiscais, the bell (`/api/admin/alerts-summary`), the
  daily digest (`/api/cron/admin-digest`) and the dashboard: a nota is ready right after payment; "Em garantia até"
  (admin only) = max(charge `paid_at`, membership `joined_at`) + 7 days for Revalida, ClinAct unchanged; refund kind from
  the PagBank response (chargeback / partial / full); full refund + issued nota → "NFS-e a cancelar", any other refunded
  case → "NFS-e a conferir"; "Conferência fiscal" in the detail (note 5–500 chars) writes only `admin_audit_log`
  (`nfse_review_concluded` / `nfse_review_reopened`) and holds only for the same refund kind + nota state, so a new refund
  returns the order to "a conferir". Issuing and cancelling stay manual; no automatic cancellation deadline.
- **Shipped** in version 74138b7, 2026-12-10 18h54 BRT. Read-only check after: no real order exists (9 refunded, all
  `internal_test`), so no new alert appeared; routes refuse anonymous access.
- **Tests:** NFS-e 44 (19 in `tests/nfse-emissao-imediata.test.ts` + 25 in the four older NFS-e files); integrated
  `scripts/nfse-emissao-imediata-validacao.ts` (local only). Prints: `parsed/financeiro/nfse-ajuste-2026-12-10/prints`.
- **Still pending:** the Feira de Santana cancellation deadline (accountant); the new Financeiro module is NOT authorized.
- **Closed by Karina** 2026-12-10 23:46Z (message 1a26259c21efc4ae): final report approved, including the 43/19/44 test
  explanation; the NFS-e adjustment demand is concluded with 74138b7. Nothing related to the Feira de Santana pending item
  is implemented without her specific authorization; Financeiro plan v3 stays approved, each stage authorized separately.

### Financeiro v3 — Etapas 1, 2 and 3 PUBLISHED on production (Karina 2026-12-16)

- **Decided by Karina** (Financeiro thread, message 1a280b8ed535ca44, 2026-12-16 21:18Z): development, validation and
  production publication of all 5 stages of "Planejamento Financeiro — versão 3, de 10/12/2026" authorized, with no
  intermediate authorizations; every v3 rule kept; no presumed fiscal information and no definitive tax rule without
  confirmation. Reply 1a280ca83d802582 (21:37Z): CNPJ opening date 04/06/2025; PagBank reports only after real sales
  (structure built from the official docs and simulated data in the test environment).
- **Etapa 1 (documents, expenses, partner-paid expenses, backup):** `fin_*` tables with RLS and no policies, all grants
  revoked from anon/authenticated, service_role without DELETE/TRUNCATE, delete triggers refuse (`fin_refuse_delete`),
  every write audited in `fin_audit_log`; access only `super_admin` / `billing_admin` checked on the server. Documents in
  the private bucket `financeiro-documentos` (signed upload with ticket, magic bytes, ≤25 MB, SHA-256; download by a
  5-minute signed URL, audited). Daily backup cron `/api/cron/financeiro-backup` (06:00 UTC) copies each new version to
  the Bunny storage zone `mhs-financeiro-backup` (DE, no pull zone; Vercel env `FIN_BACKUP_STORAGE_ENDPOINT` /
  `FIN_BACKUP_STORAGE_PASSWORD`).
- **Etapa 2 (taxes and NFS-e):** Simples Nacional months `fin_tax_periods` (TRB-YYYY-MM; official values typed from
  PGDAS-D/DAS, nothing calculated; 2026 flagged as cash-regime history), annual DEFIS `fin_tax_years`, NFS-e
  substitutions, NFS-e list export (xlsx/csv, audited). Opening date 04/06/2025 and the 19 months 06/2025–12/2026
  recorded on production (`scripts/financeiro-prod-abertura-2026-12-16.sql`).
- **Etapa 3 (revenue, competence, refunds, partner movements):** sales read from `orders` / `clinact_invoices` (never
  altered; tests and R$ 0 excluded); fiscal competence per sale typed with a reason (`fin_revenue_meta`); the competence
  rule stays "aguardando confirmação do contador" and suggests nothing until recorded; refund/chargeback events
  `fin_refund_events` with fiscal treatment "a definir"; partner movements `fin_partner_movements` (SOC-YYYY-NNNN) and
  reimbursement allocations with DB guards (reimbursed expense / allocated movement cannot be changed; atomic
  cancellation `fin_cancel_partner_movement`). ClinAct sale keys use the text invoice id (`clinact:INVO_…`).
- **Shipped:** patches `schema-patch-financeiro-etapa{1,2,3}-2026-12-16.sql` (+ `-rollback`) on production 2026-12-16
  ~23:25Z; code a832f8a (fast-forward of `wt/financeiro-v3`), Vercel Ready. Backup before:
  `parsed/financeiro/v3-implementacao/prod-antes-etapas1-3-2026-12-16.dump` (public + storage, read-only pg_dump).
- **Validation:** local scenarios Etapa 1 54/54 and Etapas 2–3 68/68 on the fresh production copy (56322), including
  rollback on an empty module, rollback refused while data exists, re-apply, and orders / invoices / memberships /
  coupons / ambassadors / profiles / buckets unchanged; suite 2400 tests green; `next build --webpack` OK; browser check
  of all screens at 375/414/768 px. After publication (read-only): anon REST refused on every `fin_` table, view and
  function (42501), bucket private, admin routes redirect to login, API routes 401; orders 9 / memberships 2 / invoices 1
  unchanged.
- **Rehearsal stack note:** with Docker 29.9.2 the copy's Kong container cannot be created ("failed to copy secret
  file"); start the copy with `supabase start -x kong --ignore-health-check` (SQL-only rehearsals do not need Kong).
- **Still to build:** Etapa 4 (export UI) and Etapa 5 (PagBank import/reconciliation on simulated data, indicators,
  monthly/annual closing); their patches exist and are validated locally, not yet on production.

### Financeiro v3 — Etapa 4 (exportação para a contabilidade) PUBLISHED on production (Karina 2026-12-16)

- **Decided by Karina:** covered by the full authorization of 2026-12-16 (1a280b8ed535ca44); on 2026-12-17 00:19Z
  (1a2815ee61e31932) she confirmed: continue Etapas 4 and 5, confirm the automatic document backup in the next report,
  and include usage instructions for every feature in the final consolidated report.
- **What it does (plan v3 items 12 and 12.1):** Admin › Gestão financeira › Exportar. Selection by one month, a range of
  competences, a date range or a full year; folders 01–07 (all or some); Excel or CSV. "Preparar o pacote" records a
  new version in `fin_export_packages` (name `MedHelpSpace_Contabilidade_<período>_v<N>.zip`, manifest, changes since
  the previous version, pending items). "Gerar e salvar o pacote" assembles the ZIP in the browser
  (`lib/financeiro/export-zip.ts`): written straight to a folder the administrator picks (File System Access API, Chrome
  / Edge), or in memory in 1 GB parts elsewhere; volumes of 1 / 2 / 3.5 GB (fflate writes no ZIP64, so a volume stays
  under 4 GiB and 60 000 entries); each original gets its own 5-minute link through `exportFileUrl` (only files in that
  package's manifest), is retried 4 times with a new link each time, and is checked against its SHA-256 before it
  enters; originals stored byte for byte. A file that still fails is listed and the package finished anyway; it can be
  downloaded individually through the audited document route. `Lista de conferência.csv` (UTF-8 BOM, `;`) lists every
  file with volume, identification, SHA-256, size and status. History lists every package with status, files
  included, pending items and changes. "Baixar só as planilhas" gives the reports only, with no new version.
- **Shipped:** patch `schema-patch-financeiro-etapa4-2026-12-16.sql` (+ `-rollback`) on production 2026-12-17 ~01:05Z;
  code 938694d, Vercel Ready. Backup before: `parsed/financeiro/v3-implementacao/prod-antes-etapa4-2026-12-17.dump`
  (public + storage, read-only pg_dump, 328 table-data entries).
- **Validation:** tests `tests/financeiro-etapa4-exportacao.test.ts` (13: volume planning, no-ZIP64 cap, streamed ZIP
  opens byte for byte with accented names, write error, 403 link renewal, hash mismatch refused, 4 retries with
  back-off, stop); suite 2412 green. Browser (local): year 2026 package, 8 items, first storage request forced to 403 and
  renewed, ZIP verified in Python (testzip OK, UTF-8 name flag set, original's SHA-256 equal), record `concluido`, every
  download audited; mobile 375 px without overflow or console errors. Fresh production copy (56322): scenarios Etapas
  4–5 32/32 (rollback refused once packages exist, rollback on empty module, re-apply, existing data unchanged); the
  patch applied, re-applied, rolled back and re-applied. After publication (read-only): anon REST 42501, RLS on, 4
  triggers, no DELETE for service_role, admin route redirects to login, public pages 200, orders 9 / memberships 2.
- **Not yet covered:** folder 04 PagBank and the closing items of folder 07 are completed by Etapa 5; the full export is
  validated again at the end of that stage (plan v3 item 12). The multi-gigabyte and Safari/Edge validation in plan item
  12.1 is still owed. *(2026-12-17: folders 04/07 and the multi-gigabyte check done, see the Etapa 5 entry below.)*

### Financeiro v3 — Etapa 5 (indicadores, fluxo de caixa, fechamento, PagBank) PUBLISHED on production (Karina 2026-12-16)

- **Decided by Karina:** covered by the full authorization of 2026-12-16 (1a280b8ed535ca44) and the 2026-12-17 00:19Z
  confirmation (1a2815ee61e31932). PagBank (1a280ca83d802582): build the import and reconciliation from the official
  documentation and simulated data in the test environment; the real files are validated later. CNPJ opened 04/06/2025.
- **What it does:** Admin › Gestão financeira. *Visão geral*: indicator panel (14 indicators, each with a state —
  calculado / incompleto / pendente — and the reason), by month or year; cash flow (realised by PagBank release date)
  and projection. *PagBank*: import of the EDI v3.01 extracts (Transacional = sales/events, Financeiro = releases) in
  JSON or CSV, preview before importing, period chosen by the administrator, months table (covered / sales / open
  divergences), divergences with "Marcar como conferida" (note ≥ 3 characters, audited), import history. *Fechamento*:
  12-step monthly checklist per month and annual closing (refused while months are open or the DEFIS is missing).
  Export folders 04 `PagBank.xlsx` (Movimentos, Importações, Conciliação) and 07 `Fechamento financeiro.xlsx`
  (Indicadores, Fluxo de caixa, Checklist, Fechamentos) plus pending items.
- **Rules kept:** no presumed fiscal information and no definitive tax rule (indicators that need one stay "pendente"
  with the reason); tests and R$ 0 enrollments are left out; existing orders, memberships, refunds, NFS-e and commissions
  untouched. The import file itself is not stored (it can carry card fragments); only the parsed movements, with no
  card data. A repeated file (SHA-256) is refused; an overlapping file updates only rows whose values changed (identity:
  extract + transaction + event + installment + date/time). Simulated files are refused on production (VERCEL_ENV).
  The current month counts as covered through yesterday (the EDI arrives on D+1).
- **Limits (stated to Karina):** the PagBank panel's own export headers are not documented; the parser reads the EDI
  layout. ClinAct matching by `codigo_venda` is unconfirmed until a real file arrives. The EDI API needs a separate EDI
  token (PagBank ticket); never "Gerar token" in the panel.
- **Shipped:** patches `schema-patch-financeiro-etapa5-fechamento-2026-12-16.sql` and
  `schema-patch-financeiro-etapa5-pagbank-2026-12-17.sql` (+ `-rollback`, which refuses once real imports exist) on
  production 2026-12-17 ~01:30Z; code 7c0a947 + fc7e4de + f185a06 (export folders 04/07, current-month coverage,
  checked divergences release step 3), Vercel Ready by SHA. Backup before:
  `parsed/financeiro/v3-implementacao/prod-antes-etapa5-2026-12-17.dump` (329 table-data entries).
- **Validation:** `tests/financeiro-etapa5-indicadores.test.ts` + `tests/financeiro-etapa5-pagbank.test.ts`;
  financeiro tests 59/59, suite 2436 (0 fail). Scenarios `scripts/financeiro-etapa45-cenarios.js` 32/32 and
  `scripts/financeiro-etapa5-pagbank-cenarios.js` 25/25 on local and on a fresh production copy (56322); both patches
  applied, re-applied, rolled back and re-applied on the copy (< 0.25 s each). Browser (local, billing_admin): simulated
  Transacional + Financeiro import, overlapping re-import with no duplicates, divergence checked, dashboard and closing
  steps updated, export package for 11/2026 prepared with folders 01–07; mobile 375/414/768 clean. Plan item 12.1:
  5 GiB of synthetic originals streamed through `VolumeWriter` into 3.5 GiB volumes (2 parts, 3.375 + 1.625 GiB, peak
  memory 326 MiB), every entry verified in Python (testzip, UTF-8 flag, SHA-256 40/40). Safari is not available on
  this machine; Edge uses the same Chromium path as Chrome. After publication (read-only): anon REST 42501 on the new
  tables, RLS on, no anon grants, no DELETE for service_role, `fin_pagbank_import` not executable by anon/authenticated,
  public pages 200, admin routes redirect to login, orders 9 / memberships 2 / invoices 1.
- **Owed:** the first real PagBank files (Karina); the automatic document backup's first run is confirmed in the
  report. *(Confirmed: runs #1 2026-12-17 and #2 2026-12-18 06:00Z ok, 0 copied / 0 failed / 0 pending, no documents
  yet; see the closing entry below.)*

### Financeiro v3 — module CLOSED by Karina; usage guide kept in the repo (Karina 2026-12-19)

- **Decided by Karina (1a28bfb884f3fbac, 2026-12-19 01:47Z):** she confirmed receipt of the reports for all five
  stages and asks for no new implementation for now; she will review the module before entering the company's data
  herself in the admin panel. The real PagBank files stay owed until the first real sales. After the first real
  documents are uploaded, the backup is checked together: that the run copied them, the integrity of the copies and
  that a restore works. She asked that the technical documentation and the usage guide be kept up to date.
- **Usage guide:** `docs/financeiro-guia-de-uso.md` holds the pt-BR guide exactly as sent to her on 2026-12-17 (the
  final consolidated report, part 2). **Every change to the Financeiro module updates that file and this record in the
  same commit**, and the change report to Karina repeats the changed guide section.
- **Owed:** the backup copy/integrity/restore check after the first real documents; the first real PagBank files.
