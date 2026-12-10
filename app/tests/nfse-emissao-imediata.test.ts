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
  type BacklogSale,
} from "@/lib/admin/nfse-rule";

// Karina 2026-12-10 — NFS-e adjustments A–E (test environment only):
// A pending right after the payment is confirmed (screen, bell, digest, dashboard);
// B "Em garantia até DD/MM/AAAA" kept, administrative only, her explanatory text;
// C Revalida guarantee from the payment confirmation AND the access release;
// D a full refund with an active nota → "NFS-e a cancelar"; partial refund /
//   chargeback → "NFS-e a conferir", never a presumed full cancellation;
// E alerts by the payment month, not the order's creation.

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

test("D: refunded BEFORE the nota stays in the history, flagged on the screen, not pending", () => {
  const now = at("2026-12-10T15:00:00Z");
  const b = computeNfseBacklog([sale({ refunded: true, refundKind: "full", nfseStatus: null })], now);
  assert.equal(b.ready, 0);
  assert.equal(b.toCancel, 0);
  const client = read("src/app/admin/notas-fiscais/notas-fiscais-client.tsx");
  assert.match(client, /isSale\(r\) && state === "pending" && r\.refunded && \(/);
  assert.match(client, /notasFiscais\.refundedBeforeNota/);
});

test("D: the screen filters are the same predicates the alerts count", () => {
  const client = read("src/app/admin/notas-fiscais/notas-fiscais-client.tsx");
  assert.match(client, /toCancel: \(r\) => isSale\(r\) && r\.refunded && notaState\(r\) === "issued" && r\.refundKind === "full"/);
  assert.match(client, /toReview: \(r\) => isSale\(r\) && r\.refunded && notaState\(r\) === "issued" && r\.refundKind !== "full"/);
  assert.match(client, /pending: \(r\) => isSale\(r\) && notaState\(r\) === "pending" && !r\.refunded/);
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
  ]) {
    assert.ok(pt.notasFiscais[k] && en.notasFiscais[k], k);
  }
  for (const k of ["notasToCancel", "notasToReview"]) assert.ok(pt.dashboard[k] && en.dashboard[k], k);
  const digest = read("src/app/api/cron/admin-digest/route.ts");
  assert.doesNotMatch(digest, /vencendo a competência/);
  assert.match(digest, /de mês anterior/);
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
