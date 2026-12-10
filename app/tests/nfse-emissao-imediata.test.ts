import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  GUARANTEE_DAYS,
  computeNfseBacklog,
  guaranteeEndMs,
  guaranteeStartMs,
  monthIndexBR,
  paidAtMs,
  revalidaRefundKind,
  reviewConcluded,
  reviewNotaState,
  REVIEW_CONCLUDED_ACTION,
  REVIEW_REOPENED_ACTION,
  type BacklogSale,
  refundedAmount,
} from "@/lib/admin/nfse-rule";

// Karina 2026-12-10 — NFS-e adjustments A–E (test environment only):
// A pending right after the payment is confirmed (screen, bell, digest, dashboard);
// B "Em garantia até DD/MM/AAAA" kept, administrative only, her explanatory text;
// C Revalida guarantee from the payment confirmation AND the access release;
// D a full refund with an active nota → "NFS-e a cancelar"; partial refund /
//   chargeback → "NFS-e a conferir", never a presumed full cancellation;
// E alerts by the payment month, not the order's creation.
// Before publication (her 2nd e-mail, points 1 and 2): a sale refunded BEFORE its
// nota also goes to "NFS-e a conferir"; a fiscal check ends when it is recorded as
// concluded (audit log, history kept) or the situation changes on its own.

const read = (p: string) => readFileSync(path.resolve(p), "utf8");
const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso).getTime();

const sale = (over: Partial<BacklogSale>): BacklogSale => ({
  paidMs: at("2026-12-10T15:00:00Z"),
  real: true,
  nfseStatus: null,
  refunded: false,
  refundKind: null,
  ...over,
});

// ── A: pending immediately ────────────────────────────────────────────────────
test("A: a sale paid a minute ago is already pending to issue", () => {
  const now = at("2026-12-10T15:01:00Z");
  const b = computeNfseBacklog([sale({ paidMs: at("2026-12-10T15:00:00Z") })], now);
  assert.equal(b.ready, 1);
  assert.equal(b.atRisk, 0);
  assert.equal(b.oldestDays, 0);
});

test("A: a recorded nota (issued / cancelled / skipped) is no longer pending", () => {
  const now = at("2026-12-10T15:01:00Z");
  for (const s of ["issued", "cancelled", "skipped"]) {
    assert.equal(computeNfseBacklog([sale({ nfseStatus: s })], now).ready, 0, s);
  }
});

test("internal tests and R$ 0 enrollments never count", () => {
  const now = at("2026-12-10T15:01:00Z");
  const b = computeNfseBacklog(
    [sale({ real: false }), sale({ real: false, refunded: true, refundKind: "full", nfseStatus: "issued" })],
    now,
  );
  assert.deepEqual(b, { ready: 0, atRisk: 0, oldestDays: null, toCancel: 0, toReview: 0 });
  const src = read("src/lib/admin/nfse.ts");
  assert.match(src, /\.eq\("internal_test", false\)[\s\S]*\.gt\("amount_cents", 0\)/);
  assert.equal((src.match(/\.eq\("internal_test", false\)/g) ?? []).length, 2);
  assert.equal((src.match(/\.gt\("amount_cents", 0\)/g) ?? []).length, 2);
});

// ── E: by the payment month (Brasília), not the order's creation ───────────────
test("E: last day of the month — paid 31/12 23:30 BRT is December, flagged in January", () => {
  const paid = at("2027-01-01T02:30:00Z"); // 31/12/2026 23:30 in Brasília
  assert.equal(monthIndexBR(paid), 2026 * 12 + 11);
  // Still 31/12 in Brasília: not a previous month yet.
  assert.equal(computeNfseBacklog([sale({ paidMs: paid })], at("2027-01-01T02:59:00Z")).atRisk, 0);
  // 01/01 in Brasília: pending from a previous month.
  const jan = computeNfseBacklog([sale({ paidMs: paid })], at("2027-01-01T03:01:00Z"));
  assert.equal(jan.ready, 1);
  assert.equal(jan.atRisk, 1);
});

test("E: an order created in November but paid in December is December's", () => {
  const created = "2026-11-29T12:00:00Z";
  const paidAt = "2026-12-02T12:00:00Z";
  const paidMs = paidAtMs(paidAt, created);
  assert.equal(paidMs, at(paidAt));
  assert.equal(computeNfseBacklog([sale({ paidMs })], at("2026-12-20T12:00:00Z")).atRisk, 0);
  // Without a stored paid_at the creation is the fallback.
  assert.equal(paidAtMs(null, created), at(created));
});

test("month change during the guarantee does not delay the nota", () => {
  const paid = at("2026-12-29T15:00:00Z");
  const now = at("2027-01-02T15:00:00Z"); // still inside the 7 days
  const b = computeNfseBacklog([sale({ paidMs: paid })], now);
  assert.equal(b.ready, 1);
  assert.equal(b.atRisk, 1);
  assert.equal(b.oldestDays, 4);
});

// ── C: guarantee from payment confirmation AND access release ─────────────────
test("C: the guarantee starts at the later of payment and access release", () => {
  const created = "2026-12-01T10:00:00Z";
  const paid = "2026-12-03T10:00:00Z";
  const access = "2026-12-04T09:00:00Z"; // e.g. released by the daily reconcile
  assert.equal(guaranteeStartMs(paid, created, access), at(access));
  assert.equal(guaranteeStartMs(paid, created, "2026-12-03T09:59:00Z"), at(paid));
  assert.equal(guaranteeStartMs(paid, created, null), at(paid));
  assert.equal(guaranteeStartMs(null, created), at(created));
  assert.equal(guaranteeEndMs(at(access)), at(access) + GUARANTEE_DAYS * DAY);
  assert.equal(GUARANTEE_DAYS, 7);
});

test("C: the fiscal screen uses it for Revalida; ClinAct keeps first charge vs renewal", () => {
  const page = read("src/app/admin/notas-fiscais/page.tsx");
  assert.match(page, /guaranteeEndMs\(guaranteeStartMs\(paidAt, o\.created_at, accessAt\.get\(o\.id\)\)\)/);
  assert.match(page, /\.from\("user_cohort_memberships"\)\s*\.select\("source_order_id, joined_at"\)/);
  assert.doesNotMatch(page, /new Date\(o\.created_at\)\.getTime\(\) \+/);
  assert.match(page, /const firstCharge = i\.occurrence <= 1;/);
  assert.match(page, /inGuarantee: firstCharge && now < eligibleMs/);
});

// ── D: refunds ────────────────────────────────────────────────────────────────
test("D: refund kind from the stored PagBank charge", () => {
  assert.equal(revalidaRefundKind("REFUNDED", 199850, 199850), "full");
  assert.equal(revalidaRefundKind("CANCELED", "199850", "199850"), "full");
  // Admin "Estornar" leaves the PAID snapshot: always a full refund.
  assert.equal(revalidaRefundKind("PAID", 199850, 0), "full");
  assert.equal(revalidaRefundKind(null, null, null), "full");
  assert.equal(revalidaRefundKind("CHARGEBACK", 199850, 199850), "chargeback");
  assert.equal(revalidaRefundKind("PAID", 199850, 50000), "partial");
});

test("D: refunded after the nota — full → to cancel; partial / chargeback → to check", () => {
  const now = at("2026-12-10T15:00:00Z");
  const b = computeNfseBacklog(
    [
      sale({ refunded: true, refundKind: "full", nfseStatus: "issued" }),
      sale({ refunded: true, refundKind: "partial", nfseStatus: "issued" }),
      sale({ refunded: true, refundKind: "chargeback", nfseStatus: "issued" }),
      sale({ refunded: true, refundKind: "full", nfseStatus: "cancelled" }), // already cancelled
    ],
    now,
  );
  assert.equal(b.toCancel, 1);
  assert.equal(b.toReview, 2);
  assert.equal(b.ready, 0);
});

test("point 1: refunded BEFORE the nota stays in the history AND in 'NFS-e a conferir'", () => {
  const now = at("2026-12-10T15:00:00Z");
  for (const refundKind of ["full", "partial", "chargeback"] as const) {
    const b = computeNfseBacklog([sale({ refunded: true, refundKind, nfseStatus: null })], now);
    assert.equal(b.ready, 0, refundKind);
    assert.equal(b.toCancel, 0, refundKind);
    assert.equal(b.toReview, 1, refundKind);
  }
  // A nota recorded later takes it out of this check (to cancel / to check by the nota).
  assert.equal(reviewNotaState(true, null, "full"), "none");
  assert.equal(reviewNotaState(true, "issued", "full"), null);
  assert.equal(reviewNotaState(true, "cancelled", "partial"), null);
  assert.equal(reviewNotaState(true, "skipped", "full"), null);
  assert.equal(reviewNotaState(false, null, null), null);
  // Both loaders read the refunded rows without a nota.
  const nfse = read("src/lib/admin/nfse.ts");
  assert.match(nfse, /and\(status\.in\.\(paid,refunded\),nfse_status\.is\.null\)/);
  assert.match(nfse, /\.or\("nfse_status\.is\.null,and\(refunded_at\.not\.is\.null,nfse_status\.eq\.issued\)"\)/);
  const client = read("src/app/admin/notas-fiscais/notas-fiscais-client.tsx");
  assert.match(client, /notasFiscais\.refundedBeforeNota/);
});

test("point 2: a recorded conclusion ends the check, only for the situation it was made for", () => {
  const now = at("2026-12-10T15:00:00Z");
  const partial = sale({ refunded: true, refundKind: "partial", nfseStatus: "issued" });
  assert.equal(computeNfseBacklog([{ ...partial, reviewDone: true }], now).toReview, 0);
  assert.equal(computeNfseBacklog([{ ...partial, reviewDone: false }], now).toReview, 1);
  // A conclusion never hides a full refund with an active nota ("a cancelar").
  const full = sale({ refunded: true, refundKind: "full", nfseStatus: "issued", reviewDone: true });
  assert.equal(computeNfseBacklog([full], now).toCancel, 1);
  // Same refund kind and nota state → concluded; anything changed → back to "a conferir".
  const c = { refundKind: "partial" as const, notaState: "issued" as const, refundedAmount: 5000 };
  assert.equal(reviewConcluded(c, "partial", "issued", 5000), true);
  assert.equal(reviewConcluded(c, "chargeback", "issued", 5000), false);
  assert.equal(reviewConcluded({ refundKind: "full", notaState: "none", refundedAmount: null }, "full", null, null), false);
  assert.equal(reviewConcluded(null, "partial", "issued", 5000), false);
});

test("publication condition: a further refund is never hidden by an earlier conclusion", () => {
  // Concluded at R$ 50,00 refunded; a second partial refund takes it to R$ 80,00.
  const c = { refundKind: "partial" as const, notaState: "issued" as const, refundedAmount: 5000 };
  assert.equal(reviewConcluded(c, "partial", "issued", 8000), false);
  // A conclusion recorded without an amount never matches a sale that reports one.
  assert.equal(reviewConcluded({ ...c, refundedAmount: null }, "partial", "issued", 5000), false);
  assert.equal(refundedAmount("5000"), 5000);
  assert.equal(refundedAmount(null), null);
  assert.equal(refundedAmount(""), null);
  // The amount is recorded with the conclusion and passed wherever the rule is applied.
  const route = read("src/app/api/admin/nfse/issue/route.ts");
  assert.match(route, /refunded_amount: review\.amount/);
  const nfse = read("src/lib/admin/nfse.ts");
  assert.match(nfse, /refundedAmount\(o\.pb_refunded\)/);
  const page = read("src/app/admin/notas-fiscais/page.tsx");
  assert.match(page, /refundedAmount\(o\.pb_refunded\)/);
});

test("point 2: recorded only in the audit log, with the treatment required; reopen kept as history", () => {
  const route = read("src/app/api/admin/nfse/issue/route.ts");
  assert.equal(REVIEW_CONCLUDED_ACTION, "nfse_review_concluded");
  assert.equal(REVIEW_REOPENED_ACTION, "nfse_review_reopened");
  assert.match(route, /case "review":\s*case "unreview": \{/);
  // No column of the sale is touched by review / unreview: `update` stays null.
  const block = route.slice(route.indexOf('case "review":'), route.indexOf("if (update)"));
  assert.doesNotMatch(block, /update =/);
  assert.match(route, /note\.length < REVIEW_NOTE_MIN/);
  assert.match(route, /if \(reviewErr\)[\s\S]*status: 500/);
  // Never deleted: the loader replays concluded / reopened in order.
  const nfse = read("src/lib/admin/nfse.ts");
  assert.match(nfse, /\.in\("action", \[REVIEW_CONCLUDED_ACTION, REVIEW_REOPENED_ACTION\]\)/);
  assert.match(nfse, /\.order\("id", \{ ascending: true \}\)/);
  assert.doesNotMatch(nfse + route, /\.delete\(\)/); // no database delete
  // Same permission as every other NFS-e record.
  assert.match(route, /\["super_admin", "billing_admin"\]/);
});

test("D: the screen filters are the same predicates the alerts count", () => {
  const client = read("src/app/admin/notas-fiscais/notas-fiscais-client.tsx");
  assert.match(client, /toCancel: \(r\) => isSale\(r\) && r\.refunded && notaState\(r\) === "issued" && r\.refundKind === "full"/);
  assert.match(client, /const needsReview = \(r: FiscalRow\) => isSale\(r\) && reviewNotaState\(r\.refunded, r\.nfseStatus, r\.refundKind\) != null;/);
  assert.match(client, /toReview: \(r\) => needsReview\(r\) && !r\.review/);
  assert.match(client, /pending: \(r\) => isSale\(r\) && notaState\(r\) === "pending" && !r\.refunded/);
  // The screen and the alerts apply the same conclusion rule.
  const page = read("src/app/admin/notas-fiscais/page.tsx");
  assert.match(page, /reviewConcluded\(c, refundKind, reviewNotaState\(refunded, nfseStatus, refundKind\), amount\)/);
  assert.match(read("src/lib/admin/nfse.ts"), /reviewConcluded\(conclusions\.get\(key\), kind, reviewNotaState\(refunded, nfseStatus, kind\), amount\)/);
});

// ── One source for the bell, the digest and the dashboard ─────────────────────
test("bell, digest and dashboard read the same backlog", () => {
  assert.match(read("src/app/api/admin/alerts-summary/route.ts"), /getNfseBacklog\(\)/);
  assert.match(read("src/app/api/cron/admin-digest/route.ts"), /getNfseBacklog\(\)/);
  const dash = read("src/lib/admin/dashboard-stats.ts");
  assert.match(dash, /getNfseBacklog\(\)/);
  assert.doesNotMatch(dash, /GUARANTEE_DAYS/);
  const nfse = read("src/lib/admin/nfse.ts");
  assert.doesNotMatch(nfse, /GUARANTEE_DAYS/);
  // Paged past PostgREST's 1000-row cap.
  assert.match(nfse, /\.range\(from, from \+ PAGE - 1\)/);
});

test("bell and dashboard link straight to the matching filter", () => {
  const page = read("src/app/admin/notas-fiscais/page.tsx");
  assert.match(page, /"a-cancelar": "toCancel"/);
  assert.match(page, /"a-conferir": "toReview"/);
  for (const f of ["src/components/layout/admin-bell.tsx", "src/app/admin/dashboard-client.tsx"]) {
    const src = read(f);
    assert.match(src, /\/admin\/notas-fiscais\?situacao=a-cancelar/);
    assert.match(src, /\/admin\/notas-fiscais\?situacao=a-conferir/);
  }
});

// ── B: her wording ────────────────────────────────────────────────────────────
test("B: her texts, verbatim; the indicator is not called a deadline", () => {
  const pt = JSON.parse(read("src/locales/admin/pt-BR.json"));
  const en = JSON.parse(read("src/locales/admin/en.json"));
  assert.equal(pt.notasFiscais.guaranteeUntil, "Em garantia até {{date}}");
  assert.equal(
    pt.notasFiscais.guaranteeNote,
    "Emita a NFS-e após a confirmação do pagamento, independentemente do prazo de garantia.",
  );
  assert.equal(pt.dashboard.notasAtRisk, "{{count}} de mês anterior");
  for (const k of [
    "statusToCancel", "statusToReview", "refundPartialWithActiveNota",
    "chargebackWithActiveNota", "refundedBeforeNota", "previousMonthBadge",
    "reviewTitle", "reviewHint", "reviewNoteLabel", "reviewConclude", "reviewConcludedOn",
    "reviewReopen", "reviewReopenConfirm",
  ]) {
    assert.ok(pt.notasFiscais[k] && en.notasFiscais[k], k);
  }
  for (const k of ["notasToCancel", "notasToReview"]) assert.ok(pt.dashboard[k] && en.dashboard[k], k);
  const digest = read("src/app/api/cron/admin-digest/route.ts");
  assert.doesNotMatch(digest, /vencendo a competência/);
  assert.match(digest, /de mês anterior/);
  assert.match(digest, /NFS-e a conferir<\/strong> — reembolso parcial, chargeback ou reembolso antes da emissão/);
});

test("issuing and cancelling stay manual; checkout, payments and refunds untouched by the rule", () => {
  const rule = read("src/lib/admin/nfse-rule.ts");
  assert.doesNotMatch(rule, /from\(|fetch\(|supabase/i);
  for (const f of [
    "src/app/api/pagbank/webhook/route.ts",
    "src/app/api/pagbank/charge/route.ts",
    "src/lib/pagbank/finalize.ts",
    "src/app/api/admin/billing/refund/route.ts",
    "src/lib/clinact/refund.ts",
  ]) {
    assert.doesNotMatch(read(f), /nfse-rule|getNfseBacklog/, f);
  }
});
