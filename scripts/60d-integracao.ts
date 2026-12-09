/**
 * MedHelp 60D independente — integrated validation of Etapas 1 + 2 + 3 (Karina 2026-12-08 19:10Z: "verificando se o
 * catálogo, o checkout, as matrículas e as permissões funcionam corretamente em conjunto"), extended to Etapas 4 + 5
 * and the post-sale reversal (Karina 2026-12-08 20:44Z: the reversal must preserve Etapa 1 AND Etapa 2, the rights,
 * orders, enrollments, history and progress — "incluir esta verificação nos testes integrados finais"). LOCAL database ONLY:
 * it reads app/.env.development.local alone and refuses any Supabase URL that is not this machine.
 * Etapa 7 (Karina 2026-12-08): section M upgrades the opened student to the full preparation and section I then refunds
 * the 60D order of an upgraded enrollment.
 *
 *   node --import ./app/tests/helpers/alias-hook.mjs scripts/60d-integracao.ts
 *
 * The real code paths: the store/checkout loaders (loadProductBySlug, loadMedhelp60ForSale, loadProductsForSale),
 * the purchase block the checkout page and the charge route ask, the order the charge route writes, the REAL
 * finalizePaidOrder with a PagBank "PAID" charge (what the webhook, the Pix poll and the card branch call), the
 * refund function, and the database access functions read AS each student (JWT claims). The PagBank HTTP call is the
 * only part not exercised. The general switch is turned on ONLY inside this run, on the local database, and put back
 * to 'false' at the end; everything created is deleted at the end.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(
  'export async function resolve(s, c, n) { return s === "server-only" ? { url: "data:text/javascript,", shortCircuit: true } : n(s, c); }',
));

const HERE = path.dirname(fileURLToPath(import.meta.url));
for (const line of readFileSync(path.join(HERE, "..", "app", ".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}
delete process.env.RESEND_API_KEY; // never send an e-mail from a validation
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/;
if (!LOCAL.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error(`REFUSED: NEXT_PUBLIC_SUPABASE_URL is not local — test environment only`);
  process.exit(2);
}
const DB_URL = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";

const { default: postgres } = await import("postgres");
const { createAdminClient } = await import("@/lib/supabase/admin");
const { loadProductBySlug, loadMedhelp60ForSale, loadProductsForSale } = await import("@/lib/catalog/storefront");
const { productSnapshot } = await import("@/lib/product-snapshot");
const { finalizePaidOrder } = await import("@/lib/pagbank/finalize");
const { medhelp60PurchaseBlock, medhelp60ReasonIn } = await import("@/lib/catalog/medhelp60-purchase");
const { syncCompletionTick } = await import("@/lib/medhelp60/cronograma-sync");
const { getDerivedPlanForUser } = await import("@/lib/study-plan/fetch");

const admin = createAdminClient();
const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
const results: { ok: boolean; what: string }[] = [];
const check = (ok: boolean, what: string, detail = "") => {
  results.push({ ok, what });
  console.log(`${ok ? "✔" : "✘"} ${what}${!ok && detail ? `  — ${detail}` : ""}`);
};

const stamp = Date.now();
const users: string[] = [];
const orders: string[] = [];
const products: number[] = [];
const campaigns: number[] = [];
const cohortsMade: number[] = [];
let switchBefore: string | null = null;
let preDateRestore: { id: number; was: boolean } | null = null;

async function student(tag: string) {
  const { data, error } = await admin.auth.admin.createUser({ email: `zz-60d-int-${tag}-${stamp}@local.test`, password: `Int-${stamp}-x!`, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser ${tag}: ${error?.message}`);
  users.push(data.user.id);
  return data.user.id;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function order(userId: string, p: any, amount: number, method: "pix" | "credit_card" = "pix"): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await admin.from("orders").insert({
    user_id: userId, cohort_id: p.id, product_id: p.productId ?? null, product_snapshot: productSnapshot(p),
    amount_cents: amount, base_amount_cents: amount, discount_cents: 0, interest_cents: 0, currency: "BRL",
    payment_method: method, status: "pending", internal_test: true, billing_person_type: "pf",
    billing_first_name: "Teste", billing_last_name: "Integração", billing_cpf: "00000000191",
  }).select("id").single();
  if (error) return { id: null, error: error.message };
  orders.push(data.id as string);
  return { id: data.id as string, error: null };
}
const paid = (amount: number, orderId: string) => ({ id: `CHAR_60D_INT_${stamp}_${orderId.slice(0, 8)}`, status: "PAID", amount: { value: amount } });

// Etapa 2 page gate: one published page of the MedHelp 60D module and one ordinary page (Questões / Resumos…).
const [pages] = await sql`select
    (select id from pages where status = 'publish' and content_module_id = public.medhelp60_module_id() order by id limit 1) p60,
    (select id from pages where status = 'publish' and content_module_id is null
       and track_id is distinct from (select id from tracks where slug = 'audiocards') order by id limit 1) pother`;
const PAGE_60D = Number(pages.p60);
const PAGE_OTHER = Number(pages.pother);

/** The database's own answers AS this student (the same functions the RLS policies and the app read). */
async function accessOf(userId: string) {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true),
                    set_config('request.jwt.claim.sub', ${userId}, true)`;
    await tx`set local role authenticated`;
    const [r] = await tx`select public.user_has_active_membership() full_prep,
                                public.user_has_module_access(public.medhelp60_module_id()) m60,
                                public.viewer_medhelp60_can_open_page(${PAGE_60D}::bigint) page60,
                                public.viewer_medhelp60_can_open_page(${PAGE_OTHER}::bigint) pageother`;
    return { full: r.full_prep as boolean, m60: r.m60 as boolean, page60: r.page60 as boolean, pageOther: r.pageother as boolean };
  });
}
async function membershipsOf(userId: string) {
  const { data } = await admin.from("user_cohort_memberships")
    .select("cohort_id, product_id, access_level, source_order_id").eq("user_id", userId);
  return data ?? [];
}
/** Runs fn AS this student (JWT claims + role authenticated: the RLS policies apply), in its own transaction. */
async function asStudent<T>(userId: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true),
                    set_config('request.jwt.claim.sub', ${userId}, true)`;
    await tx`set local role authenticated`;
    return fn(tx);
  }) as Promise<T>;
}
/** The Etapa 5 sync decision with ports on the real database: the scope is the database's own answer as the student,
 *  the allow-list is medhelp60_review_item_allowed() as the student, the tick is the student's own insert (RLS). */
function syncPorts(userId: string, cycle: number) {
  return {
    scope: async () => {
      const a = await accessOf(userId);
      return (a.full ? "full" : a.m60 ? "medhelp60" : "none") as "full" | "medhelp60" | "none";
    },
    userId: async () => userId,
    page: async (id: number) => {
      const [p] = await sql`select id::int id, "view"::text "view", type, slug, status from pages where id = ${id}`;
      return (p as never) ?? null;
    },
    // reviewItemAllowedForViewer(): the 60D open (the student's own answer) AND the allow-list by origin, which the app
    // asks with the service-role client (the function is server-only: no EXECUTE for authenticated)
    allowed: async (k: "formula" | "memore", id: number) =>
      (await accessOf(userId)).m60 &&
      (await sql`select public.medhelp60_review_item_allowed(${k === "formula" ? "formula" : "memorecard"}, ${id}::bigint) v`)[0].v === true,
    cycleCohortId: async () => cycle,
    tick: async (u: string, c: number, key: string) =>
      asStudent(u, async (tx) => {
        await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${u}, ${c}, ${key})
                 on conflict (user_id, cycle_cohort_id, item_key) do nothing`;
        return true;
      }),
  };
}
/** Everything a reversal must keep for a student: rights, orders, enrollments, history, progress, availability. */
async function keptOf(userId: string) {
  const q = async (t: string, cols: string) => JSON.stringify(await sql.unsafe(`select ${cols} from ${t} where user_id = $1 order by 1, 2`, [userId]));
  return [
    await q("user_cohort_memberships", "cohort_id, product_id, access_level, source_order_id::text, access_extended_until::text"),
    await q("orders", "id::text, status, amount_cents, product_id"),
    await q("medhelp60_checks", "cycle_cohort_id, item_key"),
    await q("lesson_completions", "lesson_id, page_id"),
    await q("review_schedule", "item_type, item_id, repetitions, interval_days, due_date::text, suspended"),
    await q("study_plans", "daily_minutes, available_days, recurring_off_days"),
    JSON.stringify(await accessOf(userId)),
  ].join("\n");
}
async function setSwitch(on: boolean) {
  await admin.from("site_settings").upsert({ key: "medhelp60_independente_ativo", value: on ? "true" : "false", updated_at: new Date().toISOString() }, { onConflict: "key" });
}

try {
  const { data: sw } = await admin.from("site_settings").select("value").eq("key", "medhelp60_independente_ativo").maybeSingle();
  switchBefore = (sw?.value as string | null) ?? null;
  check(switchBefore === "false", "the general switch starts OFF on the test database");

  // Two editions of the local test database: one before its 60D opening (pre-sale), one already open (launch).
  const { data: coh } = await admin.from("cohorts").select("id, slug, name").in("slug", ["revalida-2027-1", "teste-60d-local"]);
  const pre = coh?.find((c) => c.slug === "revalida-2027-1");
  const open = coh?.find((c) => c.slug === "teste-60d-local");
  if (!pre || !open) throw new Error("local cohorts revalida-2027-1 / teste-60d-local not found");
  // A MedHelp 60D is sold only with an OFFICIAL exam date (Etapa 8 §4, Karina 2026-12-09): the pre-sale edition is marked
  // official for this run and put back as it was at the end.
  const [preWas] = await sql`select date_confirmed from cohorts where id = ${pre.id as number}`;
  preDateRestore = { id: pre.id as number, was: preWas.date_confirmed === true };
  await sql`update cohorts set date_confirmed = true where id = ${pre.id as number}`;

  // ── A. created by the admin: hidden and not purchasable ───────────────────────────────────────────
  const mk = async (cohortId: number, tag: string) => {
    const { data, error } = await admin.from("revalida_products")
      .insert({ slug: `zz-60d-int-${tag}-${stamp}`, kind: "medhelp_60d", name: `MedHelp 60D — teste ${tag}`, first_cohort_id: cohortId, status: "draft", sales_authorized: true })
      .select("id, sales_authorized").single();
    if (error) throw new Error(`product ${tag}: ${error.message}`);
    products.push(data.id as number);
    return data as { id: number; sales_authorized: boolean };
  };
  const pPre = await mk(pre.id as number, "pre");
  const pOpen = await mk(open.id as number, "open");
  check(pPre.sales_authorized === false && pOpen.sales_authorized === false, "a new 60D product is born NOT authorized (even when the insert asks for it)");
  await admin.from("revalida_products").update({ price_cents: 109700, status: "published" }).in("id", products);
  const slugPre = `zz-60d-int-pre-${stamp}`;
  const slugOpen = `zz-60d-int-open-${stamp}`;
  check(await loadProductBySlug(slugPre) == null, "published but not authorized → the checkout cannot load it");
  await admin.from("revalida_products").update({ sales_authorized: true }).in("id", products);
  check(await loadProductBySlug(slugPre) == null, "authorized but general switch OFF → still hidden from checkout");
  check((await loadMedhelp60ForSale()).length === 0, "general switch OFF → nothing on the store");
  const buyerEarly = await student("cedo");
  const earlyFake = { id: pre.id, productId: pPre.id, productKind: "medhelp_60d", name: "x", slug: slugPre, priceCents: 109700, regularPriceCents: 109700 };
  const early = await order(buyerEarly, earlyFake, 109700);
  check(early.id == null && medhelp60ReasonIn(early.error) === "MEDHELP60_NOT_FOR_SALE", "a direct order for it is refused by the database (MEDHELP60_NOT_FOR_SALE)", early.error ?? "accepted");

  // ── B. activated (test environment only) — store, sales list, checkout ─────────────────────────────
  // One launch campaign per product: start now, minimum 7 days, special price R$ 897.
  for (const pid of products) {
    const { data: c, error } = await admin.from("revalida_campaigns").insert({
      name: `zz-60d-int-${pid}-${stamp}`, discount_label: "-", starts_at: new Date(Date.now() - 60_000).toISOString(),
      ends_at: new Date(Date.now() + 86_400_000).toISOString(), status: "published", end_rule: "medhelp60_launch", min_duration_days: 7,
    }).select("id").single();
    if (error) throw new Error(`campaign: ${error.message}`);
    campaigns.push(c.id as number);
    const { error: le } = await admin.from("revalida_campaign_products").insert({ campaign_id: c.id, product_id: pid, promo_price_cents: 89700 });
    if (le) throw new Error(`campaign link: ${le.message}`);
  }
  const { data: camps } = await admin.from("revalida_campaigns").select("id, starts_at, ends_at, derived_opening_at").in("id", campaigns);
  const cPre = camps?.find((c) => c.id === campaigns[0]);
  const cOpen = camps?.find((c) => c.id === campaigns[1]);
  check(!!cPre && Date.parse(cPre.ends_at as string) === Date.parse(cPre.derived_opening_at as string),
    "scenario 1 (pre-sale ≥ 7 days): the campaign ends AT the opening", `${cPre?.ends_at} vs ${cPre?.derived_opening_at}`);
  check(!!cOpen && Math.abs(Date.parse(cOpen.ends_at as string) - (Date.parse(cOpen.starts_at as string) + 7 * 86_400_000)) < 1000,
    "scenario 3 (no pre-sale): the campaign runs the 7-day minimum from its start");

  await setSwitch(true);
  const sPre = await loadProductBySlug(slugPre);
  const sOpen = await loadProductBySlug(slugOpen);
  check(sPre?.priceCents === 89700 && sPre?.compareAtPriceCents == null && sPre?.discountPercent == null,
    "pre-sale: checkout price R$ 897,00, no struck price, no percentage");
  check(sPre?.saleBadgeLabel === "Preço exclusivo de pré-venda" && sPre?.accessText === "Acesso programado."
    // Karina 2026-12-09 §4: no complementary sentence; the end of the condition (last valid day) only once the exam date is official.
    && /^(Condição especial até \d{2}\/\d{2}\/\d{4}\. )?Após a campanha: R\$ 1\.097,00\.$/.test(sPre?.priceNote ?? ""),
    "pre-sale wording: 'Preço exclusivo de pré-venda' · 'Acesso programado.' · 'Após a campanha: R$ 1.097,00.'",
    JSON.stringify({ b: sPre?.saleBadgeLabel, a: sPre?.accessText, n: sPre?.priceNote }));
  check(sOpen?.priceCents === 89700 && sOpen?.saleBadgeLabel === "Preço especial de lançamento"
    && sOpen?.accessText === "Acesso imediato após a confirmação do pagamento.",
    "after the opening: 'Preço especial de lançamento' · immediate access, same R$ 897,00");
  const store = (await loadMedhelp60ForSale()).map((p) => p.productId);
  check(store.includes(pPre.id) && store.includes(pOpen.id), "store (/loja): both 60D products listed once authorized + switch on");
  const general = (await loadProductsForSale()).map((p) => p.productId);
  check(!general.includes(pPre.id) && !general.includes(pOpen.id), "never in the general list (sales page, home, funnels, coupons, ambassadors)");

  // ── C. a pre-sale purchase → enrollment → permissions ──────────────────────────────────────────────
  const buyerPre = await student("prevenda");
  check((await medhelp60PurchaseBlock(admin, buyerPre, pPre.id)).reason == null, "pre-sale buyer: may buy");
  const oPre = await order(buyerPre, sPre, 89700);
  const fPre = await finalizePaidOrder(admin, { orderId: oPre.id!, userId: buyerPre, cohortId: pre.id as number, charge: paid(89700, oPre.id!) as never });
  const mPre = await membershipsOf(buyerPre);
  check(fPre.wonRace && mPre.length === 1 && mPre[0].access_level === "medhelp_60d" && mPre[0].product_id === pPre.id && mPre[0].source_order_id === oPre.id,
    "payment confirmed → ONE enrollment, level medhelp_60d, product and order recorded", JSON.stringify(mPre));
  const aPre = await accessOf(buyerPre);
  check(!aPre.full && !aPre.m60 && !aPre.page60 && !aPre.pageOther, "pre-sale student: no full preparation, MedHelp 60D pages still closed until the opening (Acesso programado)", JSON.stringify(aPre));
  const again = await finalizePaidOrder(admin, { orderId: oPre.id!, userId: buyerPre, cohortId: pre.id as number, charge: paid(89700, oPre.id!) as never });
  check(!again.wonRace && (await membershipsOf(buyerPre)).length === 1, "a repeated confirmation (webhook + poll) changes nothing");

  // ── D. a launch purchase (opened edition) → immediate access to the 60D only ──────────────────────
  const buyerOpen = await student("lancamento");
  const oOpen = await order(buyerOpen, sOpen, 89700);
  await finalizePaidOrder(admin, { orderId: oOpen.id!, userId: buyerOpen, cohortId: open.id as number, charge: paid(89700, oOpen.id!) as never });
  const aOpen = await accessOf(buyerOpen);
  check(aOpen.m60 && !aOpen.full, "launch student: MedHelp 60D open immediately, full preparation closed", JSON.stringify(aOpen));
  check(aOpen.page60 && !aOpen.pageOther, "launch student (Etapa 2 gate): a MedHelp 60D page opens, an ordinary page (Questões/Resumos) does not", JSON.stringify(aOpen));

  // ── K. Etapas 4 + 5 on top of a real purchase: progress, review, availability, the cronograma sync ─────
  const [items] = await sql`select
      (select p.id from pages p where p.status = 'publish' and p."view" = 'formula' and p.type = 'plain-content'
         and p.slug <> 'formula-medhelp' and exists (select 1 from lessons l where l.page_id = p.id) order by p.id limit 1) formula,
      (select p.id from pages p where p.status = 'publish' and p."view" = 'revalida-up' order by p.id limit 1) memore`;
  const F = Number(items.formula), RU = Number(items.memore);
  const [{ lid }] = await sql`select id lid from lessons where page_id = ${F} order by position, id limit 1`;
  const r1 = await syncCompletionTick(syncPorts(buyerOpen, open.id as number), "formula", F);
  const r2 = await syncCompletionTick(syncPorts(buyerOpen, open.id as number), "memore", RU);
  const r3 = await syncCompletionTick(syncPorts(buyerOpen, open.id as number), "formula", F); // a second completion / tab
  const [{ nt }] = await sql`select count(*)::int nt from medhelp60_checks where user_id = ${buyerOpen}`;
  check(r1.ticked && r2.ticked && r1.key === `formula:${F}` && r2.key === `memore:${RU}` && nt === 2,
    "Etapa 5: a 60D-only student's first Fórmula and MemoreCards completions tick the cronograma once each (no duplicate)", JSON.stringify({ r1, r2, r3, nt }));
  // the student's progress and Etapa 4 availability, written as the app writes them (own session, RLS)
  await asStudent(buyerOpen, async (tx) => {
    await tx`insert into lesson_completions (user_id, lesson_id, page_id) values (${buyerOpen}, ${lid}, ${F}) on conflict do nothing`;
  });
  await admin.from("review_schedule").insert([
    { user_id: buyerOpen, item_type: "memorecard", item_id: RU, repetitions: 1, interval_days: 3, due_date: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) },
    { user_id: buyerOpen, item_type: "formula", item_id: F, repetitions: 1, interval_days: 3, due_date: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) },
  ]);
  await admin.from("study_plans").upsert({ user_id: buyerOpen, daily_minutes: 120, available_days: 62, recurring_off_days: 0 }, { onConflict: "user_id" });
  const keptBefore = await keptOf(buyerOpen);
  const keptPreBefore = await keptOf(buyerPre);

  // ── E. purchase blocks for the same edition ────────────────────────────────────────────────────────
  check((await medhelp60PurchaseBlock(admin, buyerOpen, pOpen.id)).reason === "MEDHELP60_ALREADY_ENROLLED", "same student again → blocked (already has the 60D of this edition)");
  const dup = await order(buyerOpen, sOpen, 89700);
  check(dup.id == null && medhelp60ReasonIn(dup.error) === "MEDHELP60_ALREADY_ENROLLED", "…and the database refuses the order itself", dup.error ?? "accepted");
  const regular = await student("regular");
  await admin.from("user_cohort_memberships").insert({ user_id: regular, cohort_id: open.id, access_level: "completo" });
  check((await medhelp60PurchaseBlock(admin, regular, pOpen.id)).reason === "MEDHELP60_HAS_FULL_PREPARATION", "regular student of the edition → blocked (the preparation includes the 60D)");
  const aReg = await accessOf(regular);
  check(aReg.full && aReg.m60, "regular student keeps full preparation + MedHelp 60D, unchanged", JSON.stringify(aReg));
  const rReg = await syncCompletionTick(syncPorts(regular, open.id as number), "formula", F);
  const [{ nr }] = await sql`select count(*)::int nr from medhelp60_checks where user_id = ${regular}`;
  check(!rReg.ticked && rReg.reason === "not-60d-only" && nr === 0, "Etapa 5: a regular student's completion ticks nothing (regular 60D unchanged)", JSON.stringify(rReg));
  const plusStudent = await student("plus");
  const { data: prevCoh } = await admin.from("cohorts").select("id").eq("slug", "revalida-2026-2").maybeSingle();
  if (prevCoh) {
    await admin.from("user_cohort_memberships").insert({ user_id: plusStudent, cohort_id: prevCoh.id, rollover_to_cohort_id: pre.id, access_level: "completo" });
    check((await medhelp60PurchaseBlock(admin, plusStudent, pPre.id)).reason === "MEDHELP60_COVERED_BY_PLUS", "Revalida Plus / passage covering the edition → blocked, also before the opening");
  }

  // ── F. simultaneous payments: two pending orders, both paid ────────────────────────────────────────
  const twice = await student("simultaneo");
  const o1 = await order(twice, sOpen, 89700, "credit_card");
  const o2 = await order(twice, sOpen, 89700);
  check(!!o1.id && !!o2.id, "two pending orders can exist (a card attempt and a Pix QR)");
  await finalizePaidOrder(admin, { orderId: o1.id!, userId: twice, cohortId: open.id as number, charge: paid(89700, o1.id!) as never });
  const f2 = await finalizePaidOrder(admin, { orderId: o2.id!, userId: twice, cohortId: open.id as number, charge: paid(89700, o2.id!) as never });
  const { data: o2row } = await admin.from("orders").select("status").eq("id", o2.id!).single();
  const { data: alert } = await admin.from("admin_alerts").select("metadata").contains("metadata", { order_id: o2.id!, stage: "medhelp60_blocked" });
  check(!f2.wonRace && (await membershipsOf(twice)).length === 1 && o2row?.status === "paid" && (alert ?? []).length === 1,
    "the second payment grants nothing: order recorded as paid (refundable from Financeiro), admin alerted once to refund it",
    JSON.stringify({ won: f2.wonRace, st: o2row?.status, alerts: alert?.length }));
  await finalizePaidOrder(admin, { orderId: o2.id!, userId: twice, cohortId: open.id as number, charge: paid(89700, o2.id!) as never });
  const { data: alert2 } = await admin.from("admin_alerts").select("id").contains("metadata", { order_id: o2.id!, stage: "medhelp60_blocked" });
  check((alert2 ?? []).length === 1, "…a replayed confirmation of that second payment changes nothing and raises no second alert");
  const { error: dupRefErr } = await admin.rpc("revoke_membership_for_order", { p_order_id: o2.id! });
  const [{ src: twiceSrc }] = await sql`select source_order_id::text src from user_cohort_memberships where user_id = ${twice}`;
  check(!dupRefErr && (await membershipsOf(twice)).length === 1 && twiceSrc === o1.id,
    "…refunding the second payment keeps the enrollment paid by the first", dupRefErr?.message ?? String(twiceSrc));

  // A status flip that failed after the enrollment was written (finalize grants first, then flips): the retry
  // must finish the flip, not treat the order's own enrollment as "already enrolled".
  const retry = await student("reenvio");
  const oR = await order(retry, sOpen, 89700);
  await finalizePaidOrder(admin, { orderId: oR.id!, userId: retry, cohortId: open.id as number, charge: paid(89700, oR.id!) as never });
  await admin.from("orders").update({ status: "pending" }).eq("id", oR.id!);
  await finalizePaidOrder(admin, { orderId: oR.id!, userId: retry, cohortId: open.id as number, charge: paid(89700, oR.id!) as never });
  const { data: oRrow } = await admin.from("orders").select("status").eq("id", oR.id!).single();
  const { data: alertR } = await admin.from("admin_alerts").select("id").contains("metadata", { order_id: oR.id!, stage: "medhelp60_blocked" });
  check(oRrow?.status === "paid" && (alertR ?? []).length === 0 && (await membershipsOf(retry)).length === 1,
    "a retry after a failed status flip completes the order (paid), no refund alert, one enrollment",
    JSON.stringify({ st: oRrow?.status, alerts: alertR?.length }));
  check((await medhelp60PurchaseBlock(admin, retry, pOpen.id, oR.id!)).reason == null
    && (await medhelp60PurchaseBlock(admin, retry, pOpen.id)).reason === "MEDHELP60_ALREADY_ENROLLED",
    "the block ignores only the confirming order's own enrollment; a new purchase is still blocked");

  // ── G. a 60D purchase whose product is not identified never becomes the full preparation ──────────
  const lost = await student("semproduto");
  const noProd = await order(lost, { ...sOpen, productId: null }, 89700);
  check(noProd.id == null && medhelp60ReasonIn(noProd.error) === "MEDHELP60_ORDER_WITHOUT_PRODUCT", "a 60D order without its product is refused (never 'completo')", noProd.error ?? "accepted");

  // ── H. commercial suspension and the switch never touch rights ─────────────────────────────────────
  const late = await student("pendente");
  const oLate = await order(late, sOpen, 89700); // created while on sale
  await admin.from("revalida_products").update({ sales_authorized: false }).eq("id", pOpen.id);
  await setSwitch(false);
  check(await loadProductBySlug(slugOpen) == null && (await loadMedhelp60ForSale()).length === 0, "switch OFF + sale suspended → gone from store and checkout");
  const aOpen2 = await accessOf(buyerOpen);
  const aPre2 = await accessOf(buyerPre);
  check(aOpen2.m60 && aOpen2.page60 && !aOpen2.pageOther && !aOpen2.full && !aPre2.full && !aPre2.page60,
    "…and every 60D student keeps exactly the same access (no full preparation, no ordinary page granted)", JSON.stringify({ aOpen2, aPre2 }));
  const fLate = await finalizePaidOrder(admin, { orderId: oLate.id!, userId: late, cohortId: open.id as number, charge: paid(89700, oLate.id!) as never });
  const mLate = await membershipsOf(late);
  check(fLate.wonRace && mLate[0]?.access_level === "medhelp_60d", "a payment of an order made while on sale is still honoured after the suspension (level medhelp_60d)");

  // ── L. post-sale technical reversal: step 1 (above: switch off + sale suspended) and the rollback files ──
  const refusedBy: Record<string, string | null> = {};
  for (const f of ["schema-patch-60d-etapa3-catalogo-rollback.sql", "schema-patch-60d-etapa2-permissoes-rollback.sql", "schema-patch-60d-etapa1-acesso-rollback.sql"]) {
    const body = readFileSync(path.join(HERE, "..", f), "utf8")
      .replace(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;\s*$/gim, "").replace(/^\s*NOTIFY\b.*$/gim, "");
    refusedBy[f] = await sql.begin(async (tx) => {
      try {
        await tx.unsafe(body);
        throw new Error("RAN");
      } catch (e) {
        return String((e as Error).message);
      }
    }).catch((e) => String((e as Error).message));
  }
  check(Object.values(refusedBy).every((m) => /ROLLBACK_REFUSED/.test(m ?? "")),
    "reversal: with 60D enrollments, the Etapa 1, 2 and 3 rollback files are ALL refused (nothing is dropped)", JSON.stringify(refusedBy));
  const [gates] = await sql`select
      to_regprocedure('public.viewer_access()') is not null e1,
      to_regprocedure('public.viewer_medhelp60_can_open_page(bigint)') is not null
        and to_regprocedure('public.medhelp60_review_item_allowed(text,bigint)') is not null
        and to_regprocedure('public.medhelp60_review_schedule_rows(uuid)') is not null
        and to_regprocedure('public.medhelp60_page_in_scope(bigint)') is not null e2,
      (select count(*)::int from information_schema.columns where table_name = 'user_cohort_memberships' and column_name in ('access_level','access_extended_until')) cols`;
  check(gates.e1 && gates.e2 && gates.cols === 2, "reversal: Etapa 1 (access level, viewer_access) and Etapa 2 (page scope, review allow-list) are intact", JSON.stringify(gates));
  const keptAfter = await keptOf(buyerOpen);
  const keptPreAfter = await keptOf(buyerPre);
  check(keptAfter === keptBefore && keptPreAfter === keptPreBefore,
    "reversal: rights, orders, enrollments, cronograma ticks, completions, review schedule and availability identical (pre-sale and opened students)",
    keptAfter === keptBefore ? keptPreAfter : keptAfter);
  const aRev = await accessOf(buyerOpen);
  check(aRev.m60 && aRev.page60 && !aRev.pageOther && !aRev.full, "reversal: no non-contracted content released, no purchased resource removed", JSON.stringify(aRev));

  // ── N. Etapa 6: the e-mail each real enrollment gets (the sender is captured — nothing is sent) ─────
  const { sendMedhelp60Confirmation } = await import("@/lib/medhelp60/emails-server");
  const sentMail: { kind: string }[] = [];
  const capture = async (o: { kind: string; to: string; vars: Record<string, string> }) => { sentMail.push({ kind: o.kind }); return { ok: true }; };
  const mailOf = (userId: string, cohortId: number) => sendMedhelp60Confirmation(admin, {
    userId, cohortId, to: "zz-60d-integracao@local.test", name: "Aluno Teste", recordOpening: false, send: capture,
  });
  const e6Pre = await mailOf(buyerPre, pre.id as number);
  check(e6Pre.ok && /^60d-ind-presale/.test(e6Pre.kind ?? ""), "e-mail (Etapa 6): the pre-sale buyer's confirmation is the 'acesso programado' model", JSON.stringify(e6Pre));
  const e6Open = await mailOf(buyerOpen, open.id as number);
  check(e6Open.ok && e6Open.kind === "60d-ind-open", "e-mail (Etapa 6): the launch buyer's confirmation is the 'acesso imediato' model", JSON.stringify(e6Open));
  const e6Reg = await mailOf(regular, open.id as number);
  check(!e6Reg.ok && e6Reg.reason === "not_a_60d_enrollment" && sentMail.length === 2, "e-mail (Etapa 6): a regular student of the edition gets no 60D-only e-mail", JSON.stringify(e6Reg));

  // ── M. Etapa 7: upgrade of the opened student to the full preparation (admin, no financial rule) ──────
  const [sa] = await sql`select id::text id from profiles where role = 'super_admin' order by created_at limit 1`;
  const planBefore = await getDerivedPlanForUser(buyerOpen);
  const up = (actor: string) => admin.rpc("admin_upgrade_medhelp60_to_completo", {
    p_user_id: buyerOpen, p_cohort_id: open.id, p_actor: actor, p_reason: "Validação integrada da Etapa 7 (ambiente de teste)",
  });
  const refusedUp = await up(buyerPre); // a member, not a super admin
  check(!!refusedUp.error && /FORBIDDEN/.test(refusedUp.error.message) && (await membershipsOf(buyerOpen))[0]?.access_level === "medhelp_60d",
    "upgrade: refused to anyone who is not super_admin (enrollment unchanged)", refusedUp.error?.message ?? "accepted");
  const upRes = await up(sa.id as string);
  const mUp = await membershipsOf(buyerOpen);
  check(!upRes.error && mUp.length === 1 && mUp[0].access_level === "completo" && mUp[0].product_id === pOpen.id && mUp[0].source_order_id === oOpen.id,
    "upgrade (during access): SAME enrollment row becomes 'completo'; 60D product and original order kept", upRes.error?.message ?? JSON.stringify(mUp));
  const aUp = await accessOf(buyerOpen);
  // viewer_medhelp60_can_open_page() is the 60D-ONLY page gate: a full-preparation student opens every page through
  // user_has_active_membership() instead, exactly like the regular student of the edition (aReg).
  check(aUp.full && aUp.m60 && JSON.stringify(aUp) === JSON.stringify(aReg),
    "upgrade: full preparation released and MedHelp 60D still open — the same answers as a regular student of the edition", JSON.stringify({ aUp, aReg }));
  const keptUp = (await keptOf(buyerOpen)).split("\n");
  const keptRef = keptBefore.split("\n");
  check(keptUp[0] === keptRef[0].replace('"access_level":"medhelp_60d"', '"access_level":"completo"') && keptUp.slice(1, 6).join() === keptRef.slice(1, 6).join(),
    "upgrade: orders, cronograma ticks, completions, review schedule and availability identical (only the level changed)", `${keptUp.slice(0, 6).join(" | ")}`);
  const [{ au }] = await sql`select count(*)::int au from admin_audit_log where target_user_id = ${buyerOpen} and action = 'membership_upgrade_medhelp60'`;
  check(au === 1, "upgrade: written once to the admin history (admin_audit_log)");
  const planUp = await getDerivedPlanForUser(buyerOpen);
  const rr = planUp?.regularRecord;
  check(!!planUp && !!rr && rr.topicsConcluded === 0 && rr.revalidaUpConcluded === 0 && rr.medvoiceConcluded === 0 && rr.questionsAnswered === 0,
    "Meu Plano after the upgrade: a plan is built and NOTHING from the intensive (ticks, Fórmula, MemoreCards) counts as regular completion",
    JSON.stringify({ before: planBefore ? "plan" : null, rr }));
  check(planUp?.d60Record?.done === 2, "Meu Plano after the upgrade: the MedHelp 60D record keeps the 2 cronograma ticks", JSON.stringify(planUp?.d60Record));
  const rUp = await syncCompletionTick(syncPorts(buyerOpen, open.id as number), "memore", RU);
  check(!rUp.ticked, "after the upgrade the student follows the regular 60D rule (no automatic tick)", JSON.stringify(rUp));
  check((await medhelp60PurchaseBlock(admin, buyerOpen, pOpen.id)).reason != null, "after the upgrade: buying the 60D of this edition again is still blocked");
  const dupUp = await order(buyerOpen, { ...sOpen }, 89700);
  check(dupUp.id == null, "…and the database refuses that order", dupUp.error ?? "accepted");
  const body7 = readFileSync(path.join(HERE, "..", "schema-patch-60d-etapa7-upgrade-rollback.sql"), "utf8")
    .replace(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;\s*$/gim, "").replace(/^\s*NOTIFY\b.*$/gim, "");
  const refused7 = await sql.begin(async (tx) => {
    try { await tx.unsafe(body7); throw new Error("RAN"); } catch (e) { return String((e as Error).message); }
  }).catch((e) => String((e as Error).message));
  check(/ROLLBACK_REFUSED/.test(refused7), "reversal: with an upgrade recorded, the Etapa 7 rollback is refused", refused7);

  const e6Up = await mailOf(buyerOpen, open.id as number);
  check(!e6Up.ok && e6Up.reason === "not_a_60d_enrollment", "e-mail (Etapas 6 + 7): after the upgrade the student is no longer sent 60D-only e-mails", JSON.stringify(e6Up));

  // ── P. final audit (Karina 2026-12-09): flows exercised for real, not read from source ──────────────
  // P1. true concurrency: two different paid orders of one student confirmed AT THE SAME TIME, and one order confirmed
  //     twice at the same time (webhook + poll racing) → one enrollment, the loser recorded as paid with ONE alert.
  await setSwitch(true);
  await admin.from("revalida_products").update({ sales_authorized: true }).eq("id", pOpen.id);
  const race = await student("corrida");
  const q1 = await order(race, sOpen, 89700, "credit_card");
  const q2 = await order(race, sOpen, 89700);
  const [fq1, fq2] = await Promise.all([
    finalizePaidOrder(admin, { orderId: q1.id!, userId: race, cohortId: open.id as number, charge: paid(89700, q1.id!) as never }),
    finalizePaidOrder(admin, { orderId: q2.id!, userId: race, cohortId: open.id as number, charge: paid(89700, q2.id!) as never }),
  ]);
  const { data: raceOrders } = await admin.from("orders").select("id, status").in("id", [q1.id!, q2.id!]);
  const { data: raceAlerts } = await admin.from("admin_alerts").select("metadata").in("metadata->>order_id", [q1.id!, q2.id!]);
  const mRace = await membershipsOf(race);
  const raceDup = (raceAlerts ?? []).filter((a) => (a.metadata as { stage?: string }).stage === "duplicate_payment");
  const raceProblems = (raceAlerts ?? []).filter((a) => (a.metadata as { stage?: string }).stage != null);
  check(mRace.length === 1 && (raceOrders ?? []).every((o) => o.status === "paid") && raceProblems.length === 1 && raceDup.length === 1
    && (raceDup[0].metadata as { order_id?: string }).order_id !== mRace[0].source_order_id,
    "P1. two payments of the same student confirmed at the same instant: ONE enrollment, both orders paid, ONE refund alert naming the order that does not pay for the enrollment",
    JSON.stringify({ won: [fq1.wonRace, fq2.wonRace], st: raceOrders, alerts: raceAlerts, src: mRace[0]?.source_order_id }));
  const race2 = await student("corrida-mesmo");
  const q3 = await order(race2, sOpen, 89700);
  const [fq3a, fq3b] = await Promise.all([
    finalizePaidOrder(admin, { orderId: q3.id!, userId: race2, cohortId: open.id as number, charge: paid(89700, q3.id!) as never }),
    finalizePaidOrder(admin, { orderId: q3.id!, userId: race2, cohortId: open.id as number, charge: paid(89700, q3.id!) as never }),
  ]);
  const { data: race2Alerts } = await admin.from("admin_alerts").select("id").contains("metadata", { order_id: q3.id!, stage: "medhelp60_blocked" });
  check([fq3a.wonRace, fq3b.wonRace].filter(Boolean).length === 1 && (await membershipsOf(race2)).length === 1 && (race2Alerts ?? []).length === 0,
    "P1. the same payment confirmed twice at the same instant (webhook + poll): ONE enrollment, no refund alert",
    JSON.stringify({ won: [fq3a.wonRace, fq3b.wonRace], alerts: race2Alerts?.length }));

  // P2. a second 60D payment confirmed AFTER the student was upgraded (the Pix QR paid late) → nothing changes in the
  //     enrollment or the upgrade; the order is recorded as paid with one alert; refunding it leaves the upgrade intact.
  const late2 = await student("upgrade-pix-tardio");
  const r1o = await order(late2, sOpen, 89700, "credit_card");
  const r2o = await order(late2, sOpen, 89700); // the Pix QR generated before the card was approved
  await finalizePaidOrder(admin, { orderId: r1o.id!, userId: late2, cohortId: open.id as number, charge: paid(89700, r1o.id!) as never });
  const upLate = await admin.rpc("admin_upgrade_medhelp60_to_completo", {
    p_user_id: late2, p_cohort_id: open.id, p_actor: sa.id, p_reason: "Auditoria final — pagamento tardio após upgrade (ambiente de teste)",
  });
  const fr2 = await finalizePaidOrder(admin, { orderId: r2o.id!, userId: late2, cohortId: open.id as number, charge: paid(89700, r2o.id!) as never });
  const replayR1 = await finalizePaidOrder(admin, { orderId: r1o.id!, userId: late2, cohortId: open.id as number, charge: paid(89700, r1o.id!) as never });
  const mLate2 = await membershipsOf(late2);
  const { data: r2row } = await admin.from("orders").select("status").eq("id", r2o.id!).single();
  const { data: r2alerts } = await admin.from("admin_alerts").select("id").contains("metadata", { order_id: r2o.id!, stage: "medhelp60_blocked" });
  const [upL] = await sql`select status from medhelp60_upgrades where user_id = ${late2}`;
  check(!upLate.error && !fr2.wonRace && !replayR1.wonRace && mLate2.length === 1 && mLate2[0].access_level === "completo" && mLate2[0].source_order_id === r1o.id
    && r2row?.status === "paid" && (r2alerts ?? []).length === 1 && upL?.status === "active",
    "P2. a 60D payment confirmed after the upgrade (and a replay of the original): enrollment and upgrade unchanged, late order paid with ONE refund alert",
    JSON.stringify({ e: upLate.error?.message, m: mLate2, st: r2row?.status, alerts: r2alerts?.length, up: upL?.status }));
  await admin.from("orders").update({ status: "refunded" }).eq("id", r2o.id!);
  const { error: r2RefErr } = await admin.rpc("revoke_membership_for_order", { p_order_id: r2o.id! });
  const [upL2] = await sql`select status from medhelp60_upgrades where user_id = ${late2}`;
  const aLate2 = await accessOf(late2);
  check(!r2RefErr && (await membershipsOf(late2))[0]?.access_level === "completo" && upL2?.status === "active" && aLate2.full && aLate2.m60,
    "P2. refunding that late duplicate leaves the upgraded enrollment, the upgrade and the access intact", r2RefErr?.message ?? JSON.stringify({ upL2, aLate2 }));

  // P3. the conditions recorded in an order never move: the pre-sale order (R$ 897) after its campaign ends and the
  //     product's price is changed.
  const snapOf = async (id: string) => JSON.stringify(await sql`select amount_cents, base_amount_cents, discount_cents, interest_cents, md5(product_snapshot::text) h from orders where id = ${id}`);
  const snapBefore = await snapOf(oPre.id!);
  await admin.from("revalida_campaigns").update({ status: "closed" }).eq("id", campaigns[0]);
  await admin.from("revalida_products").update({ price_cents: 119700 }).eq("id", pPre.id);
  check((await snapOf(oPre.id!)) === snapBefore && JSON.parse(snapBefore)[0]?.amount_cents === 89700,
    "P3. the pre-sale order keeps R$ 897,00 and its recorded conditions after the campaign is closed and the product price changes", snapBefore);
  await admin.from("revalida_products").update({ price_cents: 109700 }).eq("id", pPre.id);

  // P4. scenario 2 through the REAL loaders (pre-sale of 3 days): before the opening "pré-venda / acesso programado",
  //     after the opening the SAME campaign reads "lançamento / acesso imediato" at the same price, and when it is over
  //     the regular R$ 1.097,00 with no badge.
  const mod60 = Number((await sql`select public.medhelp60_module_id() m`)[0].m);
  const [x2] = await sql`insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
    values (${"zz-60d-int-coh-x2-" + stamp}, ${"zz 60D int coh x2 " + stamp}, br_today() + 63, true, now() - interval '30 days', now() + interval '70 days', true)
    returning id::int id`;
  cohortsMade.push(x2.id);
  await sql`insert into cohort_module_access (cohort_id, content_module_id, unlock_date) values (${x2.id}, ${mod60}, br_today() + 3)
            on conflict (cohort_id, content_module_id) do update set unlock_date = excluded.unlock_date`;
  const pX2 = await mk(x2.id, "x2");
  await admin.from("revalida_products").update({ price_cents: 109700, status: "published", sales_authorized: true }).eq("id", pX2.id);
  const { data: cX2, error: cX2e } = await admin.from("revalida_campaigns").insert({
    name: `zz-60d-int-x2-${stamp}`, discount_label: "-", starts_at: new Date(Date.now() - 60_000).toISOString(),
    ends_at: new Date(Date.now() + 86_400_000).toISOString(), status: "published", end_rule: "medhelp60_launch", min_duration_days: 7,
  }).select("id").single();
  if (cX2e) throw new Error(`campaign x2: ${cX2e.message}`);
  campaigns.push(cX2.id as number);
  await admin.from("revalida_campaign_products").insert({ campaign_id: cX2.id, product_id: pX2.id, promo_price_cents: 89700 });
  const slugX2 = `zz-60d-int-x2-${stamp}`;
  const s2a = await loadProductBySlug(slugX2);
  check(s2a?.priceCents === 89700 && s2a?.saleBadgeLabel === "Preço exclusivo de pré-venda" && s2a?.accessText === "Acesso programado.",
    "P4. scenario 2, 3 days before the opening (real loader): R$ 897,00 · 'Preço exclusivo de pré-venda' · 'Acesso programado.'",
    JSON.stringify({ p: s2a?.priceCents, b: s2a?.saleBadgeLabel, a: s2a?.accessText }));
  // the opening arrives (the edition's dates move as the admin would: exam in 59 days, opened yesterday)
  await sql`update cohorts set test_date = br_today() + 59 where id = ${x2.id}`;
  await sql`update cohort_module_access set unlock_date = br_today() - 1 where cohort_id = ${x2.id} and content_module_id = ${mod60}`;
  const s2b = await loadProductBySlug(slugX2);
  check(s2b?.priceCents === 89700 && s2b?.saleBadgeLabel === "Preço especial de lançamento" && s2b?.accessText === "Acesso imediato após a confirmação do pagamento."
    && s2b?.compareAtPriceCents == null && s2b?.discountPercent == null,
    "P4. scenario 2 after the opening, same campaign (not restarted): R$ 897,00 · 'Preço especial de lançamento' · immediate access · no struck price",
    JSON.stringify({ p: s2b?.priceCents, b: s2b?.saleBadgeLabel, a: s2b?.accessText }));
  // the 7 days of sales are over
  await admin.from("revalida_campaigns").update({ starts_at: new Date(Date.now() - 8 * 86_400_000).toISOString() }).eq("id", cX2.id);
  const { data: cX2row } = await admin.from("revalida_campaigns").select("ends_at").eq("id", cX2.id).single();
  const s2c = await loadProductBySlug(slugX2);
  check(Date.parse(cX2row?.ends_at as string) < Date.now() && s2c?.priceCents === 109700 && s2c?.saleBadgeLabel === "Investimento" && s2c?.compareAtPriceCents == null,
    "P4. scenario 2, campaign over (7 days of sales reached): regular R$ 1.097,00 automatically, labelled 'Investimento' (Karina 2026-12-09 §4), no struck price",
    JSON.stringify({ end: cX2row?.ends_at, p: s2c?.priceCents, b: s2c?.saleBadgeLabel }));

  // P5. (Karina 2026-12-09, section 4) the edition's exam date goes back to "not confirmed": NO new sale. The checkout and
  //     charge-route loader answers nothing, the store and the sales page list nothing, the product's authorization is
  //     withdrawn automatically, and the official date alone does not resume the sale (a super_admin authorizes it again).
  await sql`update cohorts set test_date = br_today() + 63, date_confirmed = false where id = ${x2.id}`;
  await sql`update cohort_module_access set unlock_date = br_today() + 3 where cohort_id = ${x2.id} and content_module_id = ${mod60}`;
  const s2d = await loadProductBySlug(slugX2);
  const store2d = (await loadMedhelp60ForSale()).filter((p) => p.slug === slugX2);
  const [pr2d] = await sql`select sales_authorized, sales_suspended_reason from revalida_products where id = ${pX2.id}`;
  check(s2d === null && store2d.length === 0 && pr2d.sales_authorized === false && pr2d.sales_suspended_reason === "exam_date_unconfirmed",
    "P5. exam date no longer official: checkout / charge route (loadProductBySlug) and store / sales page (loadMedhelp60ForSale) sell nothing; authorization withdrawn",
    JSON.stringify({ s2d: !!s2d, store: store2d.length, pr2d }));
  await sql`update cohorts set test_date = br_today() + 63, date_confirmed = true where id = ${x2.id}`;
  check((await loadProductBySlug(slugX2)) === null && (await loadMedhelp60ForSale()).every((p) => p.slug !== slugX2),
    "P5. the new official date alone does not resume the sale");
  await admin.from("revalida_products").update({ sales_authorized: true }).eq("id", pX2.id);
  check(!!(await loadProductBySlug(slugX2)) && (await loadMedhelp60ForSale()).some((p) => p.slug === slugX2),
    "P5. official date + the super_admin's new authorization → on sale again");

  // P6. direct attempts AS a 60D-only student (RLS and grants, the database's own answers): ordinary content, own level,
  //     a direct order, the upgrade records.
  const rls = await asStudent(buyerPre, async (tx) => {
    const r: Record<string, unknown> = {};
    r.pageOther = (await tx`select count(*)::int n from pages where id = ${PAGE_OTHER}`)[0].n;
    r.lessonsOther = (await tx`select count(*)::int n from lessons where page_id = ${PAGE_OTHER}`)[0].n;
    r.questionsOther = (await tx`select count(*)::int n from quiz_questions where page_id = ${PAGE_OTHER}`)[0].n;
    r.page60BeforeOpening = (await tx`select count(*)::int n from pages where id = ${PAGE_60D}`)[0].n;
    const attempt = async (fn: (sp: postgres.TransactionSql) => Promise<unknown>) => {
      try { return await tx.savepoint(async (sp) => { const v = await fn(sp as unknown as postgres.TransactionSql); throw Object.assign(new Error("UNDO"), { v }); }); }
      catch (e) { const err = e as { message?: string; code?: string; v?: unknown }; return err.message === "UNDO" ? { ok: err.v } : { err: err.code ?? err.message }; }
    };
    r.updOwnLevel = await attempt(async (sp) => (await sp`update user_cohort_memberships set access_level = 'completo' where user_id = ${buyerPre} returning 1`).length);
    r.insOrder = await attempt(async (sp) => sp`insert into orders (user_id, cohort_id, product_id, amount_cents, base_amount_cents, discount_cents, interest_cents, currency, payment_method, status)
               values (${buyerPre}, ${pre.id}, ${pPre.id}, 1, 1, 0, 0, 'BRL', 'pix', 'paid') returning id`);
    r.upgrades = await attempt(async (sp) => (await sp`select count(*)::int n from medhelp60_upgrades`)[0].n);
    r.releases = await attempt(async (sp) => (await sp`select count(*)::int n from module_access_releases`)[0].n);
    return r;
  });
  check(rls.pageOther === 0 && rls.lessonsOther === 0 && rls.questionsOther === 0 && rls.page60BeforeOpening === 0,
    "P6. as a 60D-only student (direct query, RLS): an ordinary page, its lessons and its questions return nothing; a 60D page returns nothing before the opening",
    JSON.stringify(rls));
  const okv = (x: unknown) => (x as { ok?: unknown })?.ok;
  const errv = (x: unknown) => (x as { err?: unknown })?.err;
  check(okv(rls.updOwnLevel) === 0 && errv(rls.insOrder) != null && (okv(rls.upgrades) === 0 || errv(rls.upgrades) === "42501") && (okv(rls.releases) === 0 || errv(rls.releases) === "42501"),
    "P6. …cannot raise their own level, cannot write an order directly, cannot read upgrade or release records", JSON.stringify(rls));
  // a signed-in visitor with no enrollment cannot write an order straight into the database either (only the server does)
  const fresh = await student("rls-direto");
  const freshIns = await asStudent(fresh, async (tx) => {
    try {
      await tx.savepoint(async (sp) => {
        await sp`insert into orders (user_id, cohort_id, product_id, amount_cents, base_amount_cents, discount_cents, interest_cents, currency, payment_method, status)
                 values (${fresh}, ${open.id}, ${pOpen.id}, 1, 1, 0, 0, 'BRL', 'pix', 'paid')`;
        throw new Error("UNDO_ACCEPTED");
      });
      return "none";
    } catch (e) { const err = e as { message?: string; code?: string }; return err.message === "UNDO_ACCEPTED" ? "ACCEPTED" : (err.code ?? err.message ?? "error"); }
  });
  check(freshIns !== "ACCEPTED" && freshIns === "42501",
    "P6. a signed-in visitor cannot write a paid 60D order directly (refused by the database's row security, R$ 0,01 attempt)", String(freshIns));
  const rlsOpen = await asStudent(late2, async (tx) => (await tx`select count(*)::int n from pages where id = ${PAGE_60D}`)[0].n);
  const rlsLaunch = await asStudent(race2, async (tx) => ({
    p60: (await tx`select count(*)::int n from pages where id = ${PAGE_60D}`)[0].n,
    other: (await tx`select count(*)::int n from pages where id = ${PAGE_OTHER}`)[0].n,
  }));
  check(rlsLaunch.p60 === 1 && rlsLaunch.other === 0 && rlsOpen === 1,
    "P6. a 60D-only student after the opening reads the 60D page and still not the ordinary one; an upgraded student reads the 60D page", JSON.stringify({ rlsLaunch, rlsOpen }));

  // ── I. refund / chargeback ─────────────────────────────────────────────────────────────────────────
  // (buyerOpen now has an ACTIVE upgrade with no upgrade order of its own: refunding the 60D order closes it)
  await admin.from("orders").update({ status: "refunded" }).eq("id", oOpen.id!);
  const { error: rErr } = await admin.rpc("revoke_membership_for_order", { p_order_id: oOpen.id! });
  const aRef = await accessOf(buyerOpen);
  check(!rErr && (await membershipsOf(buyerOpen)).length === 0 && !aRef.m60 && !aRef.full && !aRef.page60, "refund → enrollment removed, no page left open", rErr?.message ?? JSON.stringify(aRef));
  const [upRow] = await sql`select status, closed_reason, closed_by_order_id::text o from medhelp60_upgrades where user_id = ${buyerOpen}`;
  check(upRow?.status === "revoked" && upRow?.closed_reason === "origin_order_revoked" && upRow?.o === oOpen.id,
    "refund after the upgrade: the upgrade record is closed (origin_order_revoked), kept in history", JSON.stringify(upRow));
  const [{ pg }] = await sql`select count(*)::int pg from medhelp60_checks where user_id = ${buyerOpen}`;
  check(pg === 2, "refund after the upgrade: the student's own progress rows are not deleted");
  const replay = await finalizePaidOrder(admin, { orderId: oOpen.id!, userId: buyerOpen, cohortId: open.id as number, charge: paid(89700, oOpen.id!) as never });
  check(!replay.wonRace && (await membershipsOf(buyerOpen)).length === 0, "a replayed PAID after the refund does not re-grant");

  // ── J. admin alert: no enrollment of this run is left without a level ──────────────────────────────
  const [{ n }] = await sql`select count(*)::int n from public.memberships_without_access_level() m where m.user_id = any(${users}::uuid[])`;
  check(n === 0, "no enrollment of this run without an access level (admin alert list empty for them)");
} catch (e) {
  check(false, `harness error: ${(e as Error).message}`);
} finally {
  // ── cleanup (local test database): everything this run created; the switch back to what it was ─────
  if (users.length) {
    await sql`delete from medhelp60_upgrades where user_id = any(${users}::uuid[])`; // Etapa 7 records reference the orders
    await sql`delete from admin_audit_log where target_user_id = any(${users}::uuid[]) and action like 'membership_upgrade_medhelp60%'`;
    await sql`delete from medhelp60_checks where user_id = any(${users}::uuid[])`;
    await sql`delete from lesson_completions where user_id = any(${users}::uuid[])`;
    await sql`delete from review_schedule where user_id = any(${users}::uuid[])`;
    await sql`delete from study_plans where user_id = any(${users}::uuid[])`;
  }
  for (const id of orders) await admin.from("user_cohort_memberships").delete().eq("source_order_id", id);
  if (users.length) await admin.from("user_cohort_memberships").delete().in("user_id", users);
  for (const id of orders) await admin.from("admin_alerts").delete().contains("metadata", { order_id: id });
  if (orders.length) await admin.from("orders").delete().in("id", orders);
  if (campaigns.length) await admin.from("revalida_campaigns").delete().in("id", campaigns);
  if (products.length) await admin.from("revalida_products").delete().in("id", products);
  // P5's automatic suspension wrote one audit row for this run's product (Etapa 8 §4).
  await sql`delete from admin_audit_log where action = 'medhelp60_sales_auto_suspend' and details ->> 'slug' like 'zz-60d-int-%'`;
  if (cohortsMade.length) {
    // the turma mirror creates a regular product for a new cohort: it goes before the cohort
    await sql`delete from revalida_products where first_cohort_id = any(${cohortsMade}::int[]) and slug like 'zz-60d-int-%'`;
    await sql`delete from cohort_module_access where cohort_id = any(${cohortsMade}::int[])`;
    await sql`delete from cohorts where id = any(${cohortsMade}::int[])`;
  }
  for (const id of users) await admin.auth.admin.deleteUser(id);
  if (preDateRestore && !preDateRestore.was) await sql`update cohorts set date_confirmed = false where id = ${preDateRestore.id}`;
  await setSwitch(switchBefore === "true");
  const { data: sw } = await admin.from("site_settings").select("value").eq("key", "medhelp60_independente_ativo").maybeSingle();
  const { count: left } = await admin.from("revalida_products").select("id", { count: "exact", head: true }).like("slug", `zz-60d-int-%`);
  console.log(`cleanup: switch = ${sw?.value}, test products left = ${left ?? "?"}`);
  await sql.end();
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} passed`);
  process.exit(ok === results.length ? 0 : 1);
}
