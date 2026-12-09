// MedHelp 60D independente — ETAPA 3 (catálogo, campanhas e checkout): proof on a TEST database, inside ONE
// transaction that is ALWAYS rolled back.
//
//   node scripts/60d-etapa3-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa3-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: the patch takes locks, and rehearsals never run on production (Karina 2026-11-29).
// Requires the Etapa 1 patch in the database.
//
// 1. Snapshot, for EVERY existing product, enrollment and replaced function: offer, on-sale, level, definition.
// 2. Apply schema-patch-60d-etapa3-catalogo.sql, snapshot again: identical (existing catalog and students untouched).
// 3. Scenarios with its own turmas, students and products (zz-60d-et3-).
// 4. Remove the scenario data, apply the rollback, snapshot again: identical to step 1.
// Everything is rolled back at the end.

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");

const args = process.argv.slice(2);
const root = path.join(__dirname, "..");
const i = args.indexOf("--db");
const url = i >= 0 ? args[i + 1] : "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) {
  console.error(`Refused: ${host} is not a local test database. This script never runs on production.`);
  process.exit(2);
}

const strip = (file) =>
  fs
    .readFileSync(path.join(root, file), "utf8")
    .replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "")
    .replace(/^\s*NOTIFY .*$/gim, "");

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};
const PREFIX = "zz-60d-et3-";
const REPLACED = [
  "public.ucm_derive_access_level()",
  "public.revoke_membership_for_order(uuid)",
  "public.revalida_product_text_columns()",
  "public.revalida_product_public_texts(smallint)",
  "public.revalida_product_text_draft_publish(smallint,uuid,jsonb)",
];

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      // ── identity helpers ────────────────────────────────────────────────
      const as = (uid) =>
        tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                  set_config('request.jwt.claim.sub', ${uid}, true)`;
      const asServer = () =>
        tx`select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true)`;
      // Runs fn in a savepoint; returns the error message (or null when it succeeded).
      const fails = async (fn) => {
        try {
          await tx.savepoint(async (sp) => fn(sp));
          return null;
        } catch (e) {
          return String(e.message);
        }
      };

      const snapshot = async () => {
        const products = await tx`
          select p.id, p.kind, p.status, product_on_sale(p.id) on_sale,
                 (select row(o.regular_cents, o.price_cents, o.campaign_id)::text from product_offer(p.id) o) offer
            from revalida_products p where p.slug not like ${PREFIX + "%"} order by p.id`;
        const members = await tx`
          select user_id::text || ':' || cohort_id k, coalesce(access_level, '-') || '/' || coalesce(product_id::text, '-') v
            from user_cohort_memberships order by 1`;
        const defs = {};
        // Compared with line endings normalized (a function stores the CR/LF of the file it was applied from).
        for (const f of REPLACED) defs[f] = (await tx`select pg_get_functiondef(${f}::regprocedure) d`)[0].d.replace(/\r/g, "");
        const [pol] = await tx`select pg_get_expr(polqual, polrelid) e from pg_policy
                                 where polrelid = 'public.revalida_products'::regclass and polname = 'revalida_products_read'`;
        const [con] = await tx`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'revalida_products_kind_check'`;
        return {
          products: Object.fromEntries(products.map((p) => [p.id, `${p.kind}|${p.status}|${p.on_sale}|${p.offer}`])),
          members: Object.fromEntries(members.map((m) => [m.k, m.v])),
          defs, policy: pol?.e, kind: con?.d,
        };
      };
      const diffKeys = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

      const hasEt1 = (await tx`select 1 from information_schema.columns
        where table_name = 'user_cohort_memberships' and column_name = 'access_level'`).length > 0;
      if (!hasEt1) throw new Error("the Etapa 1 patch is not in this database");
      const hasPatch = (await tx`select 1 from information_schema.columns
        where table_name = 'revalida_products' and column_name = 'sales_authorized'`).length > 0;
      if (hasPatch) {
        console.log("(the database already has the Etapa 3 patch: removing it inside the transaction to measure 'before')");
        await tx.unsafe(strip("schema-patch-60d-etapa3-catalogo-rollback.sql"));
      }

      // ── 1–2. before / after ─────────────────────────────────────────────
      const before = await snapshot();
      await tx.unsafe(strip("schema-patch-60d-etapa3-catalogo.sql"));
      const after = await snapshot();
      const dp = diffKeys(before.products, after.products);
      check(`existing products (${Object.keys(before.products).length}): offer, price and on-sale identical after the patch`,
        dp.length === 0, dp.map((k) => `${k}: ${before.products[k]} → ${after.products[k]}`).join("; "));
      const dm = diffKeys(before.members, after.members);
      check(`existing enrollments (${Object.keys(before.members).length}): level and product identical after the patch`,
        dm.length === 0, dm.slice(0, 5).join("; "));
      const [authz] = await tx`select count(*) filter (where not sales_authorized)::int n from revalida_products`;
      check("existing products keep their sales authorization", authz.n === 0);
      check("general switch still OFF", (await tx`select medhelp60_commercial_switch_on() v`)[0].v === false);

      // ── 3. fixtures ─────────────────────────────────────────────────────
      await asServer();
      // A turma whose exam is `exam` days away (the 60D opens at exam - 60), sale open.
      const cohort = async (name, exam) => {
        const [c] = await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
          values (${PREFIX + name}, ${PREFIX + name}, (br_today() + ${exam}::int), true,
                  now() - interval '300 days', now() + ((${exam} + 2) || ' days')::interval, true)
          returning id`;
        await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
                 select ${c.id}, 1, (br_today() + ${exam}::int - 60) on conflict do nothing`;
        return c.id;
      };
      const user = async (name, role = null) => {
        const [u] = await tx`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
                  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                          ${PREFIX + name + "@cenario.test"}, now(), now()) returning id`;
        // The copy of production has no auth.users trigger (only the public schema is copied): create the profile here.
        await tx`insert into profiles (id, email) values (${u.id}, ${PREFIX + name + "@cenario.test"}) on conflict (id) do nothing`;
        if (role) await tx`update profiles set role = ${role} where id = ${u.id}`;
        return u.id;
      };
      const product60 = async (cohortId, extra = {}) =>
        (await tx`insert into revalida_products ${tx({
          slug: `${PREFIX}60d-${cohortId}`, kind: "medhelp_60d", name: "MedHelp 60D", first_cohort_id: cohortId,
          price_cents: 109700, status: "draft", ...extra,
        })} returning id`)[0].id;
      const setSwitch = (on) => tx`update site_settings set value = ${on ? "true" : "false"} where key = 'medhelp60_independente_ativo'`;
      const sellable = async (pid) => (await tx`select medhelp60_product_sellable(${pid}::smallint) v`)[0].v;
      const block = async (uid, pid) => (await tx`select medhelp60_purchase_block(${uid}::uuid, ${pid}::smallint) v`)[0].v;
      const order = (uid, cohortId, pid, extra = {}, q = tx) =>
        q`insert into orders ${q({
          user_id: uid, cohort_id: cohortId, amount_cents: 89700, base_amount_cents: 89700, payment_method: "pix",
          status: "pending", product_id: pid, internal_test: true,
          product_snapshot: pid ? { v: 1, product: { id: null, kind: "medhelp_60d" } } : null, ...extra,
        })} returning id`;
      const level = async (uid, c) =>
        (await tx`select access_level, product_id from user_cohort_memberships where user_id = ${uid} and cohort_id = ${c}`)[0] ?? null;

      const X = await cohort("x-abre-30", 90);   // 60D opens in 30 days
      const Y = await cohort("y-outra", 200);
      const regularX = (await tx`select id from revalida_products where kind = 'revalida' and first_cohort_id = ${X}`)[0].id;

      // ── product rules ───────────────────────────────────────────────────
      const P = await product60(X, { sales_authorized: true, show_struck_price: true, show_discount_percent: true });
      const [pr] = await tx`select sales_authorized, show_struck_price, show_discount_percent, sales_authorized_at from revalida_products where id = ${P}`;
      check("new 60D product is born WITHOUT sales authorization (even if the writer sends true)", pr.sales_authorized === false);
      check("60D product: struck price and percentage forced off", !pr.show_struck_price && !pr.show_discount_percent);
      await tx`update revalida_products set show_struck_price = true where id = ${P}`;
      check("…and cannot be switched back on by an update",
        (await tx`select show_struck_price v from revalida_products where id = ${P}`)[0].v === false);
      check("a second 60D product for the same edition is refused",
        (await fails((sp) => sp`insert into revalida_products ${sp({ slug: PREFIX + "dup", kind: "medhelp_60d", name: "x", first_cohort_id: X })}`)) != null);
      check("a 60D product with two editions is refused",
        (await fails((sp) => sp`insert into revalida_products ${sp({ slug: PREFIX + "two", kind: "medhelp_60d", name: "x", first_cohort_id: Y, second_cohort_id: X })}`)) != null);
      check("a product cannot change into / out of MedHelp 60D",
        /MEDHELP60_KIND_CHANGE/.test((await fails((sp) => sp`update revalida_products set kind = 'revalida' where id = ${P}`)) ?? "")
        && /MEDHELP60_KIND_CHANGE|kind/.test((await fails((sp) => sp`update revalida_products set kind = 'medhelp_60d' where id = ${regularX}`)) ?? ""));

      // ── visibility, commercial availability, general switch ─────────────
      check("draft 60D product: not sellable", (await sellable(P)) === false);
      await tx`update revalida_products set status = 'published' where id = ${P}`;
      check("published but not authorized: not sellable", (await sellable(P)) === false);
      const uBilling = await user("billing", "billing_admin");
      const uSuper = await user("super", "super_admin");
      await as(uBilling);
      check("a billing_admin cannot authorize 60D sales (database refuses)",
        /MEDHELP60_SALES_AUTH_ROLE/.test((await fails((sp) => sp`update revalida_products set sales_authorized = true where id = ${P}`)) ?? ""));
      await as(uSuper);
      check("a super_admin can authorize 60D sales",
        (await fails((sp) => sp`update revalida_products set sales_authorized = true where id = ${P}`)) === null);
      await asServer();
      await tx`update revalida_products set sales_authorized = true where id = ${P}`;
      check("authorization time recorded",
        (await tx`select sales_authorized_at is not null v from revalida_products where id = ${P}`)[0].v === true);
      check("published + authorized, general switch OFF: not sellable", (await sellable(P)) === false);
      await setSwitch(true);
      check("published + authorized + switch ON: sellable", (await sellable(P)) === true);
      await tx`update revalida_products set sale_starts_at = now() + interval '1 day' where id = ${P}`;
      check("before its sale window: not sellable", (await sellable(P)) === false);
      await tx`update revalida_products set sale_starts_at = null, sale_ends_at = now() - interval '1 minute' where id = ${P}`;
      check("after its end of sales: not sellable", (await sellable(P)) === false);
      await tx`update revalida_products set sale_ends_at = null where id = ${P}`;
      await tx`update revalida_products set sales_authorized = false where id = ${P}`;
      check("sales suspended (authorization off): not sellable", (await sellable(P)) === false);
      await tx`update revalida_products set sales_authorized = true where id = ${P}`;
      check("exam date confirmed / edital does not authorize anything by itself",
        (await tx`select count(*)::int n from revalida_products where kind = 'medhelp_60d' and slug like ${PREFIX + "%"} and sales_authorized`)[0].n === 1);

      // ── orders guard (direct checkout / charge routes) ──────────────────
      const uBuyer = await user("comprador");
      await setSwitch(false);
      check("switch OFF: a 60D order cannot be written (direct route / tampered request)",
        /MEDHELP60_NOT_FOR_SALE/.test((await fails((sp) => order(uBuyer, X, P, {}, sp))) ?? ""));
      await setSwitch(true);
      await tx`update revalida_products set status = 'draft' where id = ${P}`;
      check("draft product: a 60D order cannot be written",
        /MEDHELP60_NOT_FOR_SALE/.test((await fails((sp) => order(uBuyer, X, P, {}, sp))) ?? ""));
      await tx`update revalida_products set status = 'published' where id = ${P}`;
      check("60D order on another edition is refused",
        /MEDHELP60_ORDER_EDITION/.test((await fails((sp) => order(uBuyer, Y, P, {}, sp))) ?? ""));
      check("order without product but a 60D snapshot is refused",
        /MEDHELP60_ORDER_WITHOUT_PRODUCT/.test((await fails((sp) => order(uBuyer, X, null, { product_snapshot: { v: 1, product: { id: null, kind: "medhelp_60d" } } }, sp))) ?? ""));
      const [okOrder] = await order(uBuyer, X, P);
      check("sellable product, buyer not blocked: the 60D order is written", !!okOrder?.id);
      const [regOrder] = await order(uBuyer, Y, null, { product_snapshot: null });
      check("an existing order cannot be rewritten into a 60D order",
        /MEDHELP60_ORDER_REWRITE|MEDHELP60/.test((await fails((sp) => sp`update orders set product_id = ${P}, cohort_id = ${X} where id = ${regOrder.id}`)) ?? ""));

      // ── purchase blocks (same edition), before the opening too ──────────
      const u60 = await user("ja-60d");
      await tx`insert into user_cohort_memberships ${tx({ user_id: u60, cohort_id: X, access_level: "medhelp_60d" })}`;
      check("block: existing MedHelp 60D enrollment of the edition (before the opening)", (await block(u60, P)) === "MEDHELP60_ALREADY_ENROLLED");
      check("…and the database refuses the order", /MEDHELP60_ALREADY_ENROLLED/.test((await fails((sp) => order(u60, X, P, {}, sp))) ?? ""));
      const uReg = await user("ja-regular");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uReg, cohort_id: X, product_id: regularX })}`;
      check("block: regular enrollment of the same edition", (await block(uReg, P)) === "MEDHELP60_HAS_FULL_PREPARATION");
      check("…and the database refuses the order", /MEDHELP60_HAS_FULL_PREPARATION/.test((await fails((sp) => order(uReg, X, P, {}, sp))) ?? ""));
      const uPlus = await user("plus");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uPlus, cohort_id: Y, access_level: "completo", rollover_to_cohort_id: X })}`;
      check("block: a Revalida Plus (or launch passage) covering the edition", (await block(uPlus, P)) === "MEDHELP60_COVERED_BY_PLUS");
      const uPaid = await user("pedido-pago");
      await tx`insert into orders ${tx({ user_id: uPaid, cohort_id: X, amount_cents: 109700, base_amount_cents: 109700, payment_method: "pix", status: "paid", product_id: regularX, internal_test: true })}`;
      check("block: a paid order of the edition not yet an enrollment (simultaneous / repeated payment)",
        (await block(uPaid, P)) === "MEDHELP60_PAID_ORDER");
      const uOther = await user("outra-edicao");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uOther, cohort_id: Y, access_level: "completo" })}`;
      check("no block from an enrollment of ANOTHER edition (the one-enrollment rule is the app's, unchanged)",
        (await block(uOther, P)) === null);
      check("no block for a new buyer", (await block(await user("novo"), P)) === null);

      // ── the enrollment follows the 60D order ────────────────────────────
      await tx`insert into user_cohort_memberships ${tx({ user_id: uBuyer, cohort_id: X, source_order_id: okOrder.id, access_level: "completo" })}`;
      let lv = await level(uBuyer, X);
      check("membership from a 60D order written as 'completo' with no product → MEDHELP 60D (product set)",
        lv?.access_level === "medhelp_60d" && lv?.product_id === P, JSON.stringify(lv));
      await tx`update user_cohort_memberships set product_id = ${regularX}, access_level = 'completo' where user_id = ${uBuyer} and cohort_id = ${X}`;
      lv = await level(uBuyer, X);
      check("…a later write of a regular product / 'completo' cannot turn it into the full preparation",
        lv?.access_level === "medhelp_60d" && lv?.product_id === P, JSON.stringify(lv));
      await tx`alter table orders disable trigger orders_medhelp60_guard_trg`;
      const uSnap = await user("snapshot-60d");
      const [snapOrder] = await tx`insert into orders ${tx({ user_id: uSnap, cohort_id: X, amount_cents: 89700, base_amount_cents: 89700, payment_method: "pix", status: "paid", product_id: null, internal_test: true, product_snapshot: { v: 1, product: { id: null, kind: "medhelp_60d" } } })} returning id`;
      await tx`alter table orders enable trigger orders_medhelp60_guard_trg`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uSnap, cohort_id: X, source_order_id: snapOrder.id, access_level: "completo" })}`;
      check("product identification error (order without product, 60D snapshot) → NO access, never 'completo'",
        (await level(uSnap, X))?.access_level === null);
      check("…and it is listed for the admin alert",
        (await tx`select 1 from memberships_without_access_level() where user_id = ${uSnap}`).length === 1);
      const uAdm = await user("admin-grant");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uAdm, cohort_id: Y, access_level: "completo" })}`;
      check("administrative grant (no order, no product) stays 'completo'", (await level(uAdm, Y))?.access_level === "completo");
      const uLegacy = await user("legado");
      const [legOrder] = await tx`insert into orders ${tx({ user_id: uLegacy, cohort_id: Y, amount_cents: 1, base_amount_cents: 1, payment_method: "pix", status: "paid", product_id: null, internal_test: true })} returning id`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uLegacy, cohort_id: Y, source_order_id: legOrder.id, access_level: "completo" })}`;
      check("legacy turma order without product stays 'completo'", (await level(uLegacy, Y))?.access_level === "completo");
      const plusP = (await tx`select id from revalida_products where kind = 'revalida_plus' limit 1`)[0]?.id;
      if (plusP) {
        await tx`update user_cohort_memberships set product_id = ${plusP} where user_id = ${uLegacy} and cohort_id = ${Y}`;
        check("an admin product change on a regular-order row is kept (upgrade to Plus unaffected)",
          (await level(uLegacy, Y))?.product_id === plusP);
      }

      // ── refunds / chargebacks ───────────────────────────────────────────
      const [r1] = await tx`select revoke_membership_for_order(${okOrder.id}::uuid) r`;
      check("refund of a 60D order removes its enrollment", r1.r.result === "revoked" && (await level(uBuyer, X)) === null, JSON.stringify(r1.r));
      const uHeld = await user("retido");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uHeld, cohort_id: X, access_level: "completo" })}`;
      await tx`alter table orders disable trigger orders_medhelp60_guard_trg`;
      const [heldOrder] = await tx`insert into orders ${tx({ user_id: uHeld, cohort_id: X, amount_cents: 89700, base_amount_cents: 89700, payment_method: "pix", status: "paid", product_id: P, internal_test: true })} returning id`;
      await tx`alter table orders enable trigger orders_medhelp60_guard_trg`;
      const [r2] = await tx`select revoke_membership_for_order(${heldOrder.id}::uuid) r`;
      check("refund of a HELD 60D order never removes the student's other enrollment (administrative 'completo')",
        (await level(uHeld, X))?.access_level === "completo", JSON.stringify(r2.r));
      const uDup = await user("duplicado");
      const [d1] = await order(uDup, X, P);
      await tx`update orders set status = 'paid' where id = ${d1.id}`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uDup, cohort_id: X, source_order_id: d1.id })}`;
      await tx`alter table orders disable trigger orders_medhelp60_guard_trg`;
      const [d2] = await tx`insert into orders ${tx({ user_id: uDup, cohort_id: X, amount_cents: 89700, base_amount_cents: 89700, payment_method: "credit_card", status: "paid", product_id: P, internal_test: true })} returning id`;
      await tx`alter table orders enable trigger orders_medhelp60_guard_trg`;
      const [r3] = await tx`select revoke_membership_for_order(${d1.id}::uuid) r`;
      check("refund of one of two paid 60D orders keeps the enrollment under the other",
        r3.r.result === "kept" && (await tx`select source_order_id::text s from user_cohort_memberships where user_id = ${uDup}`)[0]?.s === d2.id);

      // Final audit (2026-12-09): deleting a member who bought the 60D works as for every other member — the order stays
      // (never deleted), its buyer is blanked by the ON DELETE SET NULL foreign key, product, edition and values unchanged.
      // The rehearsal copy has no foreign keys to auth.users (public-only dump), so there the cascade cannot be exercised.
      const [{ fk }] = await tx`select count(*)::int fk from pg_constraint where conrelid = 'public.orders'::regclass and contype = 'f'
                                  and confrelid = 'auth.users'::regclass`;
      if (fk > 0) {
        const uDel = await user("excluido");
        const [od] = await order(uDel, X, P);
        await tx`update orders set status = 'paid' where id = ${od.id}`;
        await tx`insert into user_cohort_memberships ${tx({ user_id: uDel, cohort_id: X, source_order_id: od.id })}`;
        const before = (await tx`select product_id, cohort_id::int c, amount_cents, status from orders where id = ${od.id}`)[0];
        await tx`savepoint del_member`;
        let delErr = null;
        try { await tx`delete from auth.users where id = ${uDel}`; } catch (e) { delErr = e.message; await tx`rollback to savepoint del_member`; }
        const after = (await tx`select user_id, product_id, cohort_id::int c, amount_cents, status from orders where id = ${od.id}`)[0];
        check("deleting a member who bought the 60D: allowed; the order stays with the same product, edition and values, buyer blanked",
          !delErr && after && after.user_id === null && after.product_id === before.product_id && after.c === before.c
            && after.amount_cents === before.amount_cents && after.status === before.status, delErr ?? JSON.stringify(after));
        // the end of this script removes its orders by buyer e-mail; this one no longer has a buyer
        await tx`delete from orders where id = ${od.id}`;
        await tx`delete from user_cohort_memberships where user_id = ${uDel}`; // the copy has no cascade from auth.users
      } else {
        console.log("skip deleting a member: this database has no foreign key from orders to auth.users (rehearsal copy)");
      }

      // ── campaigns: the three scenarios ──────────────────────────────────
      const campaign = async (pid, startOffsetHours, minDays = 7, extra = {}) => {
        const [c] = await tx`insert into revalida_campaigns (name, starts_at, ends_at, status, end_rule, min_duration_days)
          values (${PREFIX + "lancamento"}, now() + (${startOffsetHours} || ' hours')::interval,
                  now() + interval '1 hour' + (${startOffsetHours} || ' hours')::interval,
                  'published', 'medhelp60_launch', ${minDays}) returning id`;
        if (pid) await tx`insert into revalida_campaign_products ${tx({ campaign_id: c.id, product_id: pid, promo_price_cents: 89700 })}`;
        return c.id;
      };
      const camp = async (id) =>
        (await tx`select starts_at, ends_at, derived_opening_at, (ends_at - starts_at) dur,
                         extract(epoch from ends_at)::bigint e, extract(epoch from starts_at)::bigint s,
                         extract(epoch from derived_opening_at)::bigint o from revalida_campaigns where id = ${id}`)[0];
      const openingEpoch = async (pid) => Number((await tx`select extract(epoch from medhelp60_opening_at(${pid}::smallint))::bigint e`)[0].e);
      const DAY = 86400;

      // Scenario 1: pre-sale of 7 days or more → special price until the opening.
      let c = await camp(await campaign(P, 0));
      const oP = await openingEpoch(P);
      check("opening instant = 00:00 in Brasília (03:00 UTC) of the unlock date",
        (await tx`select to_char(medhelp60_opening_at(${P}::smallint) at time zone 'UTC', 'HH24:MI') v`)[0].v === "03:00");
      check("scenario 1 (pre-sale ≥ 7 days): campaign ends AT THE OPENING", Number(c.e) === oP, `${c.ends_at.toISOString()}`);
      const [off] = await tx`select price_cents, campaign_id from product_offer(${P}::smallint)`;
      check("…special price R$ 897,00 in force during the pre-sale", off.price_cents === 89700 && off.campaign_id != null);
      const [offAfter] = await tx`select price_cents, campaign_id from product_offer(${P}::smallint, medhelp60_opening_at(${P}::smallint) + interval '1 second')`;
      check("…regular price R$ 1.097,00 right after the opening", offAfter.price_cents === 109700 && offAfter.campaign_id == null);
      // Exam postponed BEFORE the opening → the opening and the pre-sale end move with it.
      await tx`update cohorts set test_date = test_date + 14 where id = ${X}`;
      c = await camp((await tx`select id from revalida_campaigns where name = ${PREFIX + "lancamento"} order by id desc limit 1`)[0].id);
      check("exam postponed before the opening: the campaign end follows the new opening", Number(c.e) === oP + 14 * DAY);
      await tx`update cohorts set test_date = test_date - 14 where id = ${X}`;
      await tx`delete from revalida_campaigns where name = ${PREFIX + "lancamento"}`;

      // Scenario 2: pre-sale of 1–6 days → special price until 7 days of selling, even after the opening.
      const X2 = await cohort("x2-abre-3", 63);
      const P2 = await product60(X2, { status: "published" });
      await tx`update revalida_products set sales_authorized = true where id = ${P2}`;
      const c2id = await campaign(P2, 0);
      c = await camp(c2id);
      check("scenario 2 (pre-sale of 3 days): campaign ends after 7 days of sales, AFTER the opening",
        Number(c.e) - Number(c.s) === 7 * DAY && Number(c.e) > (await openingEpoch(P2)));
      await tx`update revalida_campaigns set min_duration_days = 10 where id = ${c2id}`;
      c = await camp(c2id);
      check("minimum duration is configurable (10 days → ends 10 days after the start)", Number(c.e) - Number(c.s) === 10 * DAY);
      await tx`update revalida_campaigns set ends_at = now() + interval '90 days' where id = ${c2id}`;
      c = await camp(c2id);
      check("the end of a launch campaign cannot be typed (recalculated)", Number(c.e) - Number(c.s) === 10 * DAY);
      await tx`update revalida_products set sale_ends_at = now() + interval '5 days' where id = ${P2}`;
      c = await camp(c2id);
      check("never after the authorized end of sales (sale ends in 5 days → campaign ends then)",
        Math.abs(Number(c.e) - (Math.floor(Date.now() / 1000) + 5 * DAY)) < 120);
      await tx`update revalida_products set sale_ends_at = null where id = ${P2}`;
      await tx`delete from revalida_campaigns where id = ${c2id}`;

      // Scenario 2, campaign running and the opening already happened → a date change never moves it.
      const X3 = await cohort("x3-aberto-ontem", 59);           // opened yesterday
      const P3 = await product60(X3, { status: "published" });
      const c3id = await campaign(P3, -48);                     // started 2 days ago (pre-sale of 1 day)
      const c3 = await camp(c3id);
      check("scenario 2 bis: started 1 day before the opening → ends 7 days after its start", Number(c3.e) - Number(c3.s) === 7 * DAY);
      await tx`update cohorts set test_date = test_date + 30 where id = ${X3}`;
      const c3b = await camp(c3id);
      check("exam postponed AFTER the opening: the running campaign is NOT moved or restarted", Number(c3b.e) === Number(c3.e));
      await tx`update cohorts set test_date = test_date - 30 where id = ${X3}`;

      // Scenario 3: no pre-sale (sales start after the opening) → optional 7-day launch campaign.
      const X4 = await cohort("x4-aberto-10", 50);              // opened 10 days ago
      const P4 = await product60(X4, { status: "published" });
      const c4id = await campaign(P4, 0);
      const c4 = await camp(c4id);
      check("scenario 3 (no pre-sale): optional launch campaign of 7 days from the start of sales", Number(c4.e) - Number(c4.s) === 7 * DAY);
      const X5 = await cohort("x5-sem-campanha", 50);
      const P5 = await product60(X5, { status: "published" });
      const [o5] = await tx`select price_cents, campaign_id from product_offer(${P5}::smallint)`;
      check("scenario 3 without campaign: regular price directly", o5.price_cents === 109700 && o5.campaign_id == null);

      // Ended campaign: never reactivated by a date change nor by an edit.
      const X6 = await cohort("x6-encerrada", 30);              // opened 30 days ago
      const P6 = await product60(X6, { status: "published" });
      const c6id = await campaign(P6, -24 * 20);                // started 20 days ago → ended 13 days ago
      const c6 = await camp(c6id);
      check("a campaign started 20 days ago (after the opening) ended 13 days ago", Number(c6.e) < Date.now() / 1000);
      await tx`update cohorts set test_date = test_date + 60 where id = ${X6}`;
      check("ended campaign: a later exam date does NOT reactivate it", Number((await camp(c6id)).e) === Number(c6.e));
      await tx`update revalida_campaigns set starts_at = now(), min_duration_days = 30 where id = ${c6id}`;
      check("ended campaign: an edit does not reactivate it either", Number((await camp(c6id)).e) === Number(c6.e));

      check("a launch campaign is only for a MedHelp 60D product",
        /MEDHELP60_CAMPAIGN_PRODUCT/.test((await fails(async (sp) => {
          const [cc] = await sp`insert into revalida_campaigns (name, starts_at, ends_at, status, end_rule, min_duration_days)
            values (${PREFIX + "bad"}, now(), now() + interval '1 day', 'draft', 'medhelp60_launch', 7) returning id`;
          await sp`insert into revalida_campaign_products ${sp({ campaign_id: cc.id, product_id: regularX, promo_price_cents: 1 })}`;
        })) ?? ""));
      check("a launch campaign covers ONE product",
        /MEDHELP60_CAMPAIGN_ONE_PRODUCT/.test((await fails(async (sp) => {
          await sp`insert into revalida_campaign_products ${sp({ campaign_id: c4id, product_id: P5, promo_price_cents: 89700 })}`;
        })) ?? ""));
      check("a MedHelp 60D product is never in a fixed-date campaign",
        /MEDHELP60_CAMPAIGN_RULE/.test((await fails(async (sp) => {
          const [cc] = await sp`insert into revalida_campaigns (name, starts_at, ends_at, status)
            values (${PREFIX + "fixa"}, now(), now() + interval '30 days', 'draft') returning id`;
          await sp`insert into revalida_campaign_products ${sp({ campaign_id: cc.id, product_id: P5, promo_price_cents: 89700 })}`;
        })) ?? ""));
      check("a launch campaign of a 60D product does not turn into a fixed-date one",
        /MEDHELP60_CAMPAIGN_RULE/.test((await fails(async (sp) => {
          await sp`update revalida_campaigns set end_rule = 'fixed', min_duration_days = null where id = ${c4id}`;
        })) ?? ""));
      check("the existing (fixed-date) campaigns are untouched by the new rule",
        (await tx`select count(*)::int n from revalida_campaigns where name not like ${PREFIX + "%"} and end_rule <> 'fixed'`)[0].n === 0);

      // ── texts of each moment go through the drafts ──────────────────────
      const n = (await tx`select revalida_product_text_draft_save(${P}::smallint, ${tx.json({ presale_price_label: "Preço exclusivo de pré-venda" })}, null) n`)[0].n;
      const pub = (await tx`select revalida_product_text_draft_publish(${P}::smallint, null) r`)[0].r;
      check("moment texts are drafted and published with the existing mechanism",
        n === 1 && pub.status === "published"
        && (await tx`select presale_price_label v from revalida_products where id = ${P}`)[0].v === "Preço exclusivo de pré-venda");

      // ── members cannot read 60D products through the API ────────────────
      await as(uBuyer);
      await tx`set local role authenticated`;
      const seenMember = await tx`select kind from revalida_products where id in (${P}, ${regularX})`;
      await tx`reset role`;
      await as(uSuper);
      await tx`set local role authenticated`;
      const seenStaff = await tx`select kind from revalida_products where id = ${P}`;
      await tx`reset role`;
      await asServer();
      check("a signed-in member reads the regular product but NOT the 60D product (API)",
        seenMember.length === 1 && seenMember[0].kind === "revalida");
      check("staff read the 60D product", seenStaff.length === 1);

      // ── the switch is never a right ─────────────────────────────────────
      const g = await user("aluno-60d");
      await tx`insert into user_cohort_memberships ${tx({ user_id: g, cohort_id: X4, access_level: "medhelp_60d" })}`;
      const rights = async () => {
        const out = [];
        for (const u of [g, uReg, uAdm]) {
          await as(u);
          const [r] = await tx`select user_has_active_membership() a, user_has_module_access(1::smallint) m`;
          out.push(`${r.a}/${r.m}`);
        }
        await asServer();
        return out.join(" ");
      };
      await setSwitch(true);
      const on = await rights();
      await setSwitch(false);
      const offR = await rights();
      check("switching the general switch OFF changes NO right (60D-only never gets the full preparation)",
        on === offR && offR.startsWith("false/true"), `${on} | ${offR}`);
      await tx`update revalida_products set sales_authorized = false where id = ${P4}`;
      check("suspending sales changes NO right", (await rights()) === offR);

      // ── 4. rollback ─────────────────────────────────────────────────────
      check("the rollback REFUSES while 60D orders / enrollments exist (sales started)",
        /ROLLBACK_REFUSED/.test((await fails((sp) => sp.unsafe(strip("schema-patch-60d-etapa3-catalogo-rollback.sql")))) ?? ""));
      // Remove the scenario data (test transaction only), then roll back.
      await tx`delete from user_cohort_memberships where user_id in (select id from auth.users where email like ${PREFIX + "%"})`;
      await tx`alter table orders disable trigger user`;
      await tx`delete from orders where user_id in (select id from auth.users where email like ${PREFIX + "%"})`;
      await tx`alter table orders enable trigger user`;
      // A 60D-only enrollment with no 60D PRODUCT (Etapa 1's, e.g. the local test student) does not depend on this
      // patch: it does not block the rollback and comes out of it untouched.
      const etapa1Rows = await tx`select user_id, cohort_id, access_level, product_id from user_cohort_memberships
                                   where access_level = 'medhelp_60d' order by 1, 2`;
      await tx.unsafe(strip("schema-patch-60d-etapa3-catalogo-rollback.sql"));
      const etapa1After = await tx`select user_id, cohort_id, access_level, product_id from user_cohort_memberships
                                    where access_level = 'medhelp_60d' order by 1, 2`;
      check(`Etapa 1 enrollments (${etapa1Rows.length}) do not block the rollback and stay identical`,
        JSON.stringify(etapa1Rows) === JSON.stringify(etapa1After));
      await tx`delete from revalida_campaigns where name like ${PREFIX + "%"}`;
      await tx`delete from revalida_products where slug like ${PREFIX + "%"}`;
      await tx`delete from cohort_module_access where cohort_id in (select id from cohorts where slug like ${PREFIX + "%"})`;
      await tx`delete from cohorts where slug like ${PREFIX + "%"}`;
      await tx`update site_settings set value = 'false' where key = 'medhelp60_independente_ativo'`;
      const back = await snapshot();
      const bp = diffKeys(before.products, back.products);
      const bm = diffKeys(before.members, back.members);
      const bd = REPLACED.filter((f) => before.defs[f] !== back.defs[f]);
      check("after the rollback: every product identical to before", bp.length === 0, bp.join("; "));
      check("after the rollback: every enrollment identical to before", bm.length === 0, bm.slice(0, 5).join("; "));
      check("after the rollback: the 5 replaced functions are identical to before (text, line endings normalized)", bd.length === 0, bd.join(", "));
      check("after the rollback: read policy and kind constraint identical to before",
        back.policy === before.policy && back.kind === before.kind);
      check("after the rollback: no column, function or trigger of the patch remains",
        (await tx`select 1 from information_schema.columns where table_name in ('revalida_products','revalida_campaigns')
                    and column_name in ('sales_authorized','end_rule','presale_price_label')`).length === 0
        && (await tx`select 1 from pg_proc where proname like 'medhelp60_%' and proname in
                    ('medhelp60_purchase_block','medhelp60_product_sellable','medhelp60_campaign_recompute')`).length === 0);

      throw new RollbackSignal();
    });
  } catch (e) {
    if (!(e instanceof RollbackSignal)) {
      console.error("ERROR", e.message);
      results.push(false);
    }
  } finally {
    await sql.end();
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed${results.length === passed ? "" : " — FAILURES ABOVE"} (everything rolled back)`);
  process.exit(passed === results.length ? 0 : 1);
})();

class RollbackSignal extends Error {}
