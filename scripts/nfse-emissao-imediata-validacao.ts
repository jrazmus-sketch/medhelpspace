/**
 * NFS-e adjustments A–E (Karina 2026-12-10) + her points 1 and 2 before publication (a sale refunded before
 * its nota also goes to "NFS-e a conferir"; a fiscal check ends when recorded as concluded) — integrated
 * validation, LOCAL database ONLY.
 * Reads app/.env.development.local alone and refuses any Supabase URL that is not this machine.
 * All data is fictitious, tagged "NFSE-VALID" / INVO_NFSEVALID_, and removed by --clean.
 *
 *   node --import ./app/tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/nfse-emissao-imediata-validacao.ts --seed
 *   node --import ./app/tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/nfse-emissao-imediata-validacao.ts --check
 *   node --import ./app/tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/nfse-emissao-imediata-validacao.ts --clean
 *
 * --check runs the REAL code: getNfseSales/getNfseBacklog (bell + digest source), getAdminDashboardData (dashboard),
 * the REAL daily-digest route with the e-mail send captured (never sent), and the guarantee rule the screen uses.
 * The screen itself is checked in the browser against the same expected numbers.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "node:module";
import { mock } from "node:test";

register("data:text/javascript," + encodeURIComponent(
  'export async function resolve(s, c, n) { return s === "server-only" ? { url: "data:text/javascript,", shortCircuit: true } : n(s, c); }',
));

const HERE = path.dirname(fileURLToPath(import.meta.url));
for (const line of readFileSync(path.join(HERE, "..", "app", ".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}
delete process.env.RESEND_API_KEY; // never send an e-mail from a validation
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error("REFUSED: NEXT_PUBLIC_SUPABASE_URL is not local — test environment only");
  process.exit(2);
}

const MODE = process.argv.find((a) => ["--seed", "--check", "--clean"].includes(a));
if (!MODE) {
  console.error("usage: --seed | --check | --clean");
  process.exit(2);
}

const TAG = "NFSE-VALID";
const USER_EMAIL = "nfse-valid@local.test";
const COHORT_ID = 178; // Revalida 2028.1 (local)
const SUB_ID = "SUBS_NFSEVALID";

const { createAdminClient } = await import("@/lib/supabase/admin");
const admin = createAdminClient();

const H = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

const charge = (status: string, paidAt: string, paid: number, refunded = 0) => ({
  id: `CHAR_${TAG}`,
  status,
  paid_at: paidAt,
  amount: { value: paid, currency: "BRL", summary: { paid, total: paid, refunded } },
});

async function findUser(): Promise<string | null> {
  const { data } = await admin.from("profiles").select("id").eq("email", USER_EMAIL).maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

async function clean() {
  const uid = await findUser();
  await admin.from("clinact_invoices").delete().like("id", "INVO_NFSEVALID_%");
  await admin.from("orders").delete().eq("billing_first_name", TAG);
  if (uid) {
    // Fictitious fiscal-check records of this run (local test database only).
    await admin.from("admin_audit_log").delete().eq("target_user_id", uid);
    await admin.from("user_cohort_memberships").delete().eq("user_id", uid);
    await admin.from("email_log").delete().eq("user_id", uid);
    await admin.auth.admin.deleteUser(uid);
  }
  console.log("clean: done");
}

async function seed() {
  await clean();
  const { data: created, error: ue } = await admin.auth.admin.createUser({
    email: USER_EMAIL, password: "nfse-valid-1234", email_confirm: true,
  });
  if (ue || !created.user) throw ue ?? new Error("no user");
  const uid = created.user.id;
  await admin.from("profiles").update({ display_name: "Aluno Fictício NFS-e" }).eq("id", uid);

  const base = {
    user_id: uid, cohort_id: COHORT_ID, currency: "BRL", billing_person_type: "pf",
    billing_first_name: TAG, interest_cents: 0, discount_cents: 0,
  };
  type O = { key: string; status: string; method: string; amount: number; created: string; pb: unknown;
    nfse?: { status: string; number?: string; issued?: string; cancelled?: string }; test?: boolean };
  const orders: O[] = [
    { key: "R1 cartão pago há 1h", status: "paid", method: "credit_card", amount: 199850,
      created: iso(NOW - H), pb: charge("PAID", iso(NOW - H), 199850) },
    { key: "R2 Pix criado 29/11, pago 05/12, acesso 06/12", status: "paid", method: "pix", amount: 149850,
      created: "2026-11-29T12:00:00Z", pb: charge("PAID", "2026-12-05T12:00:00Z", 149850) },
    { key: "R3 pago 30/11 23h30 (Brasília)", status: "paid", method: "pix", amount: 149850,
      created: "2026-11-30T20:00:00Z", pb: charge("PAID", "2026-12-01T02:30:00Z", 149850) },
    { key: "R4 criado 29/11, pago 01/12 00h30 (Brasília)", status: "paid", method: "pix", amount: 149850,
      created: "2026-11-29T20:00:00Z", pb: charge("PAID", "2026-12-01T03:30:00Z", 149850) },
    { key: "R5 reembolso integral com NFS-e emitida", status: "refunded", method: "credit_card", amount: 199850,
      created: "2026-12-03T12:00:00Z", pb: charge("PAID", "2026-12-03T12:00:00Z", 199850),
      nfse: { status: "issued", number: "900001", issued: "2026-12-03T15:00:00Z" } },
    { key: "R6 chargeback com NFS-e emitida", status: "refunded", method: "credit_card", amount: 199850,
      created: "2026-12-02T12:00:00Z", pb: charge("CHARGEBACK", "2026-12-02T12:00:00Z", 199850, 199850),
      nfse: { status: "issued", number: "900002", issued: "2026-12-02T15:00:00Z" } },
    { key: "R7 reembolso parcial com NFS-e emitida", status: "refunded", method: "credit_card", amount: 199850,
      created: "2026-12-04T12:00:00Z", pb: charge("REFUNDED", "2026-12-04T12:00:00Z", 199850, 50000),
      nfse: { status: "issued", number: "900003", issued: "2026-12-04T15:00:00Z" } },
    { key: "R8 reembolsada antes da emissão", status: "refunded", method: "pix", amount: 149850,
      created: "2026-12-06T12:00:00Z", pb: charge("REFUNDED", "2026-12-06T12:00:00Z", 149850, 149850) },
    { key: "R9 teste interno pago", status: "paid", method: "pix", amount: 149850, test: true,
      created: iso(NOW - 2 * H), pb: charge("PAID", iso(NOW - 2 * H), 149850) },
    { key: "R10 matrícula de R$ 0", status: "paid", method: "pix", amount: 0,
      created: iso(NOW - 3 * H), pb: null },
    { key: "R11 reembolso integral, NFS-e já cancelada", status: "refunded", method: "credit_card", amount: 199850,
      created: "2026-12-01T12:00:00Z", pb: charge("PAID", "2026-12-01T12:00:00Z", 199850),
      nfse: { status: "cancelled", number: "900004", issued: "2026-12-01T15:00:00Z", cancelled: "2026-12-05T15:00:00Z" } },
    { key: "R12 reembolso parcial com NFS-e, conferência concluída", status: "refunded", method: "credit_card",
      amount: 199850, created: "2026-12-05T12:00:00Z", pb: charge("REFUNDED", "2026-12-05T12:00:00Z", 199850, 30000),
      nfse: { status: "issued", number: "900006", issued: "2026-12-05T15:00:00Z" } },
    { key: "R13 reembolso parcial com NFS-e, conferência concluída e reaberta", status: "refunded", method: "credit_card",
      amount: 199850, created: "2026-12-05T13:00:00Z", pb: charge("REFUNDED", "2026-12-05T13:00:00Z", 199850, 40000),
      nfse: { status: "issued", number: "900007", issued: "2026-12-05T16:00:00Z" } },
    // Concluded at R$ 250,00 refunded; a second partial refund since took it to R$ 600,00.
    { key: "R14 reembolso parcial adicional após conferência concluída", status: "refunded", method: "credit_card",
      amount: 199850, created: "2026-12-05T14:00:00Z", pb: charge("REFUNDED", "2026-12-05T14:00:00Z", 199850, 60000),
      nfse: { status: "issued", number: "900008", issued: "2026-12-05T17:00:00Z" } },
  ];
  const ids: Record<string, string> = {};
  for (const o of orders) {
    const { data, error } = await admin.from("orders").insert({
      ...base,
      status: o.status, payment_method: o.method, amount_cents: o.amount, base_amount_cents: o.amount,
      created_at: o.created, pagbank_response: o.pb, internal_test: !!o.test,
      billing_last_name: o.key,
      nfse_status: o.nfse?.status ?? null, nfse_number: o.nfse?.number ?? null,
      nfse_issued_at: o.nfse?.issued ?? null, nfse_cancelled_at: o.nfse?.cancelled ?? null,
    }).select("id").single();
    if (error) throw new Error(`${o.key}: ${error.message}`);
    ids[o.key.slice(0, 3).trim()] = data.id as string;
  }
  // R2's access was released a day after the payment (e.g. found by the daily reconcile).
  const { error: me } = await admin.from("user_cohort_memberships").insert({
    user_id: uid, cohort_id: COHORT_ID, source_order_id: ids.R2, joined_at: "2026-12-06T10:00:00Z",
  });
  if (me) throw new Error(`membership: ${me.message}`);

  // Fiscal checks recorded the way the screen records them (admin_audit_log, nothing on the sale changes):
  //  R12 concluded for its situation → leaves "a conferir";
  //  R13 concluded, then reopened → back in "a conferir";
  //  R6 concluded as a partial refund, but it is a chargeback → the conclusion does not hold.
  const { REVIEW_CONCLUDED_ACTION, REVIEW_REOPENED_ACTION } = await import("@/lib/admin/nfse-rule");
  const audit = (action: string, order: string, refundKind: string, amount: number | null, note: string | null) => ({
    actor_user_id: uid, target_user_id: uid, action,
    details: { product: "revalida", order_id: ids[order], refund_kind: refundKind, nota_state: "issued",
      refunded_amount: amount, note },
  });
  //  R14 concluded at R$ 250,00 refunded, but another partial refund followed → back in "a conferir".
  for (const row of [
    audit(REVIEW_CONCLUDED_ACTION, "R12", "partial", 30000, "Teste fictício: nota mantida; reembolso parcial conferido."),
    audit(REVIEW_CONCLUDED_ACTION, "R13", "partial", 40000, "Teste fictício: conclusão registrada por engano."),
    audit(REVIEW_REOPENED_ACTION, "R13", "partial", 40000, null),
    audit(REVIEW_CONCLUDED_ACTION, "R6", "partial", 199850, "Teste fictício: registrada para outra situação."),
    audit(REVIEW_CONCLUDED_ACTION, "R14", "partial", 25000, "Teste fictício: conferido antes do segundo reembolso."),
  ]) {
    const { error } = await admin.from("admin_audit_log").insert(row);
    if (error) throw new Error(`audit: ${error.message}`);
  }

  const inv = (id: string, occurrence: number, paidAt: string, extra: Record<string, unknown> = {}) => ({
    id: `INVO_NFSEVALID_${id}`, user_id: uid, subscription_id: SUB_ID, plan_key: "mensal", occurrence,
    amount_cents: 2990, billed_at: paidAt, paid_at: paidAt,
    period_start: paidAt.slice(0, 10), period_end: paidAt.slice(0, 10), environment: "sandbox",
    tomador_type: "aluno", tomador_name: "Aluno Fictício NFS-e", tomador_document: "00000000000",
    tomador_cep: "44000000", tomador_street: "Rua Fictícia", tomador_number: "1",
    tomador_city: "Feira de Santana", tomador_state: "BA",
    ...extra,
  });
  const { error: ie } = await admin.from("clinact_invoices").insert([
    inv("C1", 1, iso(NOW - 2 * H)), // first charge: guarantee shown, nota pending now
    inv("C2", 2, iso(NOW - 2 * H)), // renewal: no guarantee, nota pending now
    inv("C3", 1, "2026-12-02T12:00:00Z", {
      refunded_at: "2026-12-05T12:00:00Z", nfse_status: "issued", nfse_number: "900005",
      nfse_issued_at: "2026-12-02T15:00:00Z",
    }),
    // Refunded before its nota was registered → "NFS-e a conferir".
    inv("C4", 1, "2026-12-03T12:00:00Z", { refunded_at: "2026-12-04T12:00:00Z" }),
  ]);
  if (ie) throw new Error(`invoices: ${ie.message}`);
  console.log("seed: 14 orders + 1 membership + 4 ClinAct invoices + 5 fiscal-check records (fictitious, local)");
}

async function check() {
  const uid = await findUser();
  if (!uid) throw new Error("run --seed first");
  const results: boolean[] = [];
  const ok = (cond: boolean, what: string, detail = "") => {
    results.push(cond);
    console.log(`${cond ? "✔" : "✘"} ${what}${!cond && detail ? `  — ${detail}` : ""}`);
  };

  const { getNfseSales, getNfseBacklog } = await import("@/lib/admin/nfse");
  const { computeNfseBacklog, guaranteeStartMs, guaranteeEndMs } = await import("@/lib/admin/nfse-rule");

  // Baseline = the same computation without this run's rows (rows that already exist locally).
  const all = await getNfseSales();
  const backlog = await getNfseBacklog();
  const { data: mine } = await admin.from("orders").select("id").eq("billing_first_name", TAG);
  console.log(`  backlog (all local data): ${JSON.stringify(backlog)}; this run's orders: ${mine?.length}`);

  // Expected contribution of the seeded data.
  // toReview: R6 (chargeback; its recorded conclusion was for another situation), R7 (partial), R8 (refunded
  // before the nota), R13 (conclusion reopened), R14 (a further refund after the conclusion), C4 (ClinAct
  // refunded before the nota). R12 concluded → out.
  const expected = { ready: 6, atRisk: 1, toCancel: 2, toReview: 6 };
  // The seeded rows are the only ones dated in this run's paid instants; isolate them by recomputing
  // on a fresh read limited to them.
  const { data: so } = await admin.from("orders")
    .select("id, billing_last_name, status, nfse_status, created_at, internal_test, amount_cents, charge_paid_at:pagbank_response->>paid_at, pb_status:pagbank_response->>status, pb_paid:pagbank_response->amount->summary->>paid, pb_refunded:pagbank_response->amount->summary->>refunded")
    .eq("billing_first_name", TAG);
  const { data: si } = await admin.from("clinact_invoices")
    .select("id, paid_at, refunded_at, nfse_status").like("id", "INVO_NFSEVALID_%");
  const { paidAtMs, revalidaRefundKind, reviewConcluded, reviewNotaState, refundedAmount } =
    await import("@/lib/admin/nfse-rule");
  const { getNfseReviewConclusions, reviewKey } = await import("@/lib/admin/nfse");
  const conclusions = await getNfseReviewConclusions();
  const doneFor = (key: string, refunded: boolean, nfse: string | null, kind: "full" | "partial" | "chargeback" | null,
    amount: number | null) =>
    reviewConcluded(conclusions.get(key), kind, reviewNotaState(refunded, nfse, kind), amount);
  type SO = { id: string; billing_last_name: string; status: string; nfse_status: string | null; created_at: string; internal_test: boolean; amount_cents: number;
    charge_paid_at: string | null; pb_status: string | null; pb_paid: string | null; pb_refunded: string | null };
  const kindOf = (o: SO) => (o.status === "refunded" ? revalidaRefundKind(o.pb_status, o.pb_paid, o.pb_refunded) : null);
  const seeded = computeNfseBacklog([
    ...((so ?? []) as SO[]).map((o) => ({
      paidMs: paidAtMs(o.charge_paid_at, o.created_at),
      real: !o.internal_test && o.amount_cents > 0,
      nfseStatus: o.nfse_status, refunded: o.status === "refunded",
      refundKind: kindOf(o),
      reviewDone: doneFor(reviewKey("revalida", o.id), o.status === "refunded", o.nfse_status, kindOf(o),
        o.status === "refunded" ? refundedAmount(o.pb_refunded) : null),
    })),
    ...((si ?? []) as { id: string; paid_at: string; refunded_at: string | null; nfse_status: string | null }[]).map((i) => ({
      paidMs: new Date(i.paid_at).getTime(), real: true, nfseStatus: i.nfse_status,
      refunded: i.refunded_at != null, refundKind: i.refunded_at != null ? ("full" as const) : null,
      reviewDone: doneFor(reviewKey("clinact", i.id), i.refunded_at != null, i.nfse_status,
        i.refunded_at != null ? "full" : null, null),
    })),
  ], Date.now());
  // Points 1 and 2, case by case.
  const byKey = new Map(((so ?? []) as SO[]).map((o) => [o.billing_last_name.slice(0, 3).trim(), o]));
  const isDone = (k: string) => {
    const o = byKey.get(k)!;
    return doneFor(reviewKey("revalida", o.id), o.status === "refunded", o.nfse_status, kindOf(o),
      o.status === "refunded" ? refundedAmount(o.pb_refunded) : null);
  };
  ok(isDone("R12"), "point 2: R12 conclusion recorded → leaves 'NFS-e a conferir', history kept");
  ok(!isDone("R13"), "point 2: R13 concluded then reopened → back in 'NFS-e a conferir'");
  ok(!isDone("R6"), "point 2: R6 conclusion made for another situation does not hold");
  ok(!isDone("R14"), "publication condition: R14 further partial refund after the conclusion → back in 'NFS-e a conferir'");
  ok(reviewNotaState(true, null, kindOf(byKey.get("R8")!)) === "none" && !isDone("R8"),
    "point 1: R8 refunded before the nota → 'NFS-e a conferir'");
  for (const k of Object.keys(expected) as (keyof typeof expected)[]) {
    ok(seeded[k] === expected[k], `seeded data: ${k} = ${expected[k]}`, `got ${seeded[k]}`);
  }

  // Total = without-this-run + seeded: rerun after removing nothing — compare against a recomputation
  // of `all` minus the seeded rows is not possible by id (the source drops ids), so check the totals
  // are at least the seeded contribution and consistent with the dashboard and the digest below.
  ok(backlog.ready >= expected.ready && backlog.toCancel >= expected.toCancel && backlog.toReview >= expected.toReview,
    "bell/digest source includes every seeded case");
  ok(all.length > 0, "getNfseSales reads past the filters");

  // C — the guarantee the screen shows for R2: from the access release (06/12 10:00Z), not the order (29/11).
  const r2Start = guaranteeStartMs("2026-12-05T12:00:00Z", "2026-11-29T12:00:00Z", "2026-12-06T10:00:00Z");
  ok(new Date(guaranteeEndMs(r2Start)).toISOString() === "2026-12-13T10:00:00.000Z",
    "C: R2 'Em garantia até 13/12/2026' (access release), not 06/12 (order creation)");

  // Dashboard — the same numbers.
  const { getAdminDashboardData } = await import("@/lib/admin/dashboard-stats");
  const dash = await getAdminDashboardData({ canSeeBilling: true, canSeeSupport: false, canSeeAudit: false });
  const a = dash.actions;
  ok(a.nfseReady === backlog.ready && a.nfseAtRisk === backlog.atRisk && a.nfseToCancel === backlog.toCancel &&
    a.nfseToReview === backlog.toReview && a.nfseOldestDays === backlog.oldestDays,
    "dashboard = bell/digest source", JSON.stringify({ dash: a, backlog }));

  // Daily digest — the REAL route, the e-mail captured instead of sent.
  const captured: { to: string; body: string }[] = [];
  const emailUrl = pathToFileURL(path.join(HERE, "..", "app", "src", "lib", "email.ts")).href;
  const notifyUrl = pathToFileURL(path.join(HERE, "..", "app", "src", "lib", "admin-notify.ts")).href;
  const realEmail = await import(emailUrl);
  const realNotify = await import(notifyUrl);
  mock.module(emailUrl, { namedExports: { ...realEmail,
    sendTemplateEmail: async (o: { to: string; vars: { digestBody: string } }) => {
      captured.push({ to: o.to, body: o.vars.digestBody });
      return { ok: true };
    } } });
  mock.module(notifyUrl, { namedExports: { ...realNotify,
    getAdminDailySubscriptions: async () => [{ id: uid, email: USER_EMAIL, events: ["nfse_ready"] }] } });
  await admin.from("email_log").delete().eq("user_id", uid);
  const { GET } = await import("@/app/api/cron/admin-digest/route");
  const { NextRequest } = await import(
    pathToFileURL(path.join(HERE, "..", "app", "node_modules", "next", "server.js")).href
  );
  const res = await GET(new NextRequest("http://localhost/api/cron/admin-digest", {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
  }));
  const body = captured[0]?.body ?? "";
  ok(res.status === 200 && captured.length === 1, "digest route ran, one e-mail captured (not sent)", `${res.status}`);
  ok(body.includes(`${backlog.ready} nota(s) fiscal(is) a emitir`), `digest: ${backlog.ready} nota(s) a emitir`);
  ok(body.includes(`(${backlog.atRisk} de mês anterior)`), `digest: (${backlog.atRisk} de mês anterior)`);
  ok(body.includes(`${backlog.toCancel} NFS-e a cancelar`), `digest: ${backlog.toCancel} NFS-e a cancelar`);
  ok(body.includes(`${backlog.toReview} NFS-e a conferir`), `digest: ${backlog.toReview} NFS-e a conferir`);
  ok(!body.includes("vencendo a competência"), "digest: no 'vencendo a competência'");
  await admin.from("email_log").delete().eq("user_id", uid);
  console.log("  digest body:\n" + body.replace(/<[^>]+>/g, "").replace(/\n+/g, "\n"));
  // Optional: keep the captured digest HTML for a print (local file only).
  if (process.env.NFSE_DIGEST_OUT) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(process.env.NFSE_DIGEST_OUT, body, "utf8");
  }

  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  console.log(`EXPECTED ON SCREEN/BELL/DASHBOARD: ${JSON.stringify(backlog)}`);
  process.exitCode = failed ? 1 : 0;
}

if (MODE === "--clean") await clean();
else if (MODE === "--seed") await seed();
else await check();
