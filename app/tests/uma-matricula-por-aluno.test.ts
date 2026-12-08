import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  enrollmentBlockingPurchase,
  enrollmentInForce,
  ENROLLED_ELSEWHERE_MESSAGE,
} from "@/lib/enrollment/purchase-block";

// Karina 2026-11-26 (answer to the etapa 2 report): a student with an enrollment in force cannot
// contract another turma through the checkout (page, charge route AND payment finalizer), and the
// ordinary turma change on Membros can never strip a Revalida Plus / programmed passage.

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const NOW = "2027-03-10T12:00:00.000Z";
const open = { name: "Revalida 2027.1", membership_ends_at: "2027-06-30T23:59:59.000Z" };
const ended = { name: "Revalida 2026.2", membership_ends_at: "2026-10-01T00:00:00.000Z" };

test("an enrollment in force in another turma blocks the purchase", () => {
  const rows = [{ cohort_id: 1, rollover_to_cohort_id: null, cohort: open }];
  assert.equal(enrollmentBlockingPurchase(rows, 2, NOW), rows[0]);
});

test("a student whose access ended, with no passage programmed, buys again", () => {
  const rows = [{ cohort_id: 9, rollover_to_cohort_id: null, cohort: ended }];
  assert.equal(enrollmentBlockingPurchase(rows, 2, NOW), null);
  assert.equal(enrollmentBlockingPurchase([], 2, NOW), null);
  assert.equal(enrollmentBlockingPurchase(null, 2, NOW), null);
});

test("a programmed passage blocks even after the first turma's access ended", () => {
  // Revalida Plus waiting for the passage, or the launch condition
  const rows = [{ cohort_id: 9, rollover_to_cohort_id: 5, cohort: ended }];
  assert.equal(enrollmentBlockingPurchase(rows, 2, NOW), rows[0]);
});

test("the turma itself and the turma the student passes to are the older 'já tem acesso' case", () => {
  assert.equal(enrollmentBlockingPurchase([{ cohort_id: 2, rollover_to_cohort_id: null, cohort: open }], 2, NOW), null);
  assert.equal(enrollmentBlockingPurchase([{ cohort_id: 1, rollover_to_cohort_id: 2, cohort: open }], 2, NOW), null);
});

test("an unreadable turma never opens the door", () => {
  assert.equal(enrollmentInForce({ cohort_id: 1, rollover_to_cohort_id: null, cohort: null }, NOW), true);
  assert.equal(enrollmentInForce({ cohort_id: 1, rollover_to_cohort_id: null, cohort: { membership_ends_at: null } }, NOW), true);
});

test("the last instant of the access period still counts as in force", () => {
  const row = { cohort_id: 1, rollover_to_cohort_id: null, cohort: { membership_ends_at: NOW } };
  assert.equal(enrollmentInForce(row, NOW), true);
  assert.equal(enrollmentInForce(row, "2027-03-10T12:00:00.001Z"), false);
});

test("the message sends the student to the support", () => {
  assert.match(ENROLLED_ELSEWHERE_MESSAGE, /matrícula vigente/);
  assert.match(ENROLLED_ELSEWHERE_MESSAGE, /suporte/);
});

test("the three places that can sell use the ONE rule", () => {
  const charge = read("src/app/api/pagbank/charge/route.ts");
  // refused before a coupon is redeemed, an order is created or a charge is sent
  const gate = charge.indexOf("enrollmentBlockingPurchase(");
  assert.ok(gate > 0);
  assert.ok(gate < charge.indexOf('if (paymentMethod === "pix")'), "the gate comes before the Pix order handling");
  assert.match(charge, /enrollmentErr\)[\s\S]{0,300}status: 503/, "a failed read never charges");
  assert.match(charge, /ENROLLED_ELSEWHERE_MESSAGE, enrolledElsewhere: true \}, \{ status: 409 \}/);

  const finalize = read("src/lib/pagbank/finalize.ts");
  const held = finalize.indexOf("enrollmentBlockingPurchase(");
  const grant = finalize.indexOf('.upsert(membershipRow');
  assert.ok(held > 0 && grant > held, "the hold comes before the membership grant");
  assert.match(finalize, /if \(heldBy\) \{[\s\S]{0,2600}return \{ wonRace: false \}/);
  assert.match(finalize, /stage: "enrolled_elsewhere"/);

  const page = read("src/app/checkout/page.tsx");
  assert.match(page, /enrollmentBlockingPurchase\(/);
  // (MedHelp 60D Etapa 3 adds its own same-edition block to the same condition.)
  assert.match(page, /if \(!alreadyMember && !enrolledElsewhere(?: && !purchaseBlocked)?\)/, "no Pix order is resumed for a blocked student");
  const client = read("src/app/checkout/checkout-client.tsx");
  assert.match(client, /if \(enrolledElsewhere\) \{[\s\S]{0,1500}href="\/suporte"/);
});

test("Membros: the ordinary turma change refuses a Plus or programmed-passage enrollment", () => {
  const src = read("src/actions/admin.ts");
  const fn = src.slice(src.indexOf("export async function assignMemberToCohort"));
  const body = fn.slice(0, fn.indexOf("\nasync function createCohortImpl"));
  // refused before anything is deleted
  const refuse = body.indexOf('error: "PROTECTED"', body.indexOf("isProtected && !opts?.confirmProtected"));
  const del = body.indexOf('.from("user_cohort_memberships").delete()');
  assert.ok(refuse > 0 && del > refuse, "the refusal comes before the delete");
  assert.match(body, /p\.kind === "revalida_plus"/);
  assert.match(body, /r\.rollover_to_cohort_id != null/);
  // the exception is always audited, with what the membership was
  assert.match(body, /writeAuditLog\(user\.id, "membership_protected_override", userId, \{[\s\S]{0,200}before: rows/);
  // choosing the same turma never wipes the membership
  assert.match(body, /rows\[0\]\.cohort_id === cohortId\) return \{ ok: true \}/);

  const ui = read("src/app/admin/members/members-client.tsx");
  assert.match(ui, /confirmProtected: true/);
  assert.equal((ui.match(/confirmProtected: true/g) ?? []).length, 1, "only the confirmed modal sends the exception");
  assert.match(ui, /type: "protected-cohort"/);
  for (const loc of ["pt-BR", "en"]) {
    const d = JSON.parse(read(`src/locales/admin/${loc}.json`));
    for (const k of ["title", "descPlus", "descPassage", "consequence", "consequenceRemove", "audit", "confirm", "done"]) {
      assert.ok(d.members.protected[k], `${loc} members.protected.${k}`);
    }
    for (const k of ["membership_protected_override", "cohort_archive", "cohort_restore"]) {
      assert.ok(d.auditLog.actions[k], `${loc} auditLog.actions.${k}`);
    }
  }
});
