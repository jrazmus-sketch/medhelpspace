/**
 * MedHelp 60D independente — ETAPA 7, arquitetura do upgrade (Karina 2026-12-08, test environment only).
 *
 * A super_admin turns a student's MedHelp 60D independente enrollment into the full preparation of the SAME edition:
 * same account, same enrollment row, every record kept, no financial rule. The database side (the upgrade, the undo,
 * refunds and chargebacks per order, the reversal guards) is proven on a rolled-back transaction by
 * scripts/60d-etapa7-cenarios.js and, end to end, by scripts/60d-integracao.ts (section M). This file pins the app side:
 * the pure rules, the two server actions (run for real against a stand-in Supabase), the patch / rollback structure,
 * the admin screen, the navigation and the admin locale keys.
 */
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  MEDHELP60_UPGRADE_ROLES,
  REASON_MAX,
  REASON_MIN,
  UNDO_ERRORS,
  UPGRADE_ERRORS,
  enrollmentPhase,
  isUuid,
  normalizeReason,
  undoErrorIn,
  upgradeBlocker,
  upgradeErrorIn,
} from "@/lib/medhelp60/upgrade";

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const root = (p: string) => readFileSync(path.join(process.cwd(), "..", p), "utf8").replace(/\r\n/g, "\n");
const file = (...p: string[]) => pathToFileURL(path.join(process.cwd(), ...p)).href;

// ── stand-in Supabase for the two server actions ────────────────────────────────────────────────────────────────

const SA = "00000000-0000-0000-0000-00000000000a"; // super_admin
const BILL = "00000000-0000-0000-0000-00000000000b"; // billing_admin
const SUP = "00000000-0000-0000-0000-00000000000c"; // support_admin
const CONT = "00000000-0000-0000-0000-00000000000d"; // content_admin
const MEM = "00000000-0000-0000-0000-00000000000e"; // member
const STUDENT = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";
const roles: Record<string, string> = { [SA]: "super_admin", [BILL]: "billing_admin", [SUP]: "support_admin", [CONT]: "content_admin", [MEM]: "member" };

let signedIn: string | null = SA;
let rpcError: { message: string; code?: string } | null = null;
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
const revalidated: string[] = [];

const serverClient = () => ({
  auth: { getUser: async () => ({ data: { user: signedIn ? { id: signedIn } : null }, error: null }) },
});
const adminClient = () => ({
  from: (table: string) => {
    assert.equal(table, "profiles", "the actions read only the actor's profile");
    let id = "";
    const q = {
      select: () => q,
      eq: (_c: string, v: string) => ((id = v), q),
      single: async () => (roles[id] ? { data: { role: roles[id] }, error: null } : { data: null, error: { message: "not found" } }),
    };
    return q;
  },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    return rpcError ? { data: null, error: rpcError } : { data: { upgrade_id: 7 }, error: null };
  },
});

mock.module(file("src", "lib", "supabase", "server.ts"), { namedExports: { createClient: async () => serverClient() } });
mock.module(file("src", "lib", "supabase", "admin.ts"), { namedExports: { createAdminClient: () => adminClient() } });
mock.module(file("node_modules", "next", "cache.js"), {
  namedExports: { revalidatePath: (p: string) => void revalidated.push(p) },
});

const { upgradeMedhelp60ToCompleto, undoMedhelp60Upgrade } = await import("@/actions/medhelp60-upgrade");

beforeEach(() => {
  signedIn = SA;
  rpcError = null;
  rpcCalls.length = 0;
  revalidated.length = 0;
});

// ── pure rules ──────────────────────────────────────────────────────────────────────────────────────────────────

test("who may run it: super_admin only (billing_admin is NOT included — Karina's default)", () => {
  assert.deepEqual([...MEDHELP60_UPGRADE_ROLES], ["super_admin"]);
});

test("enrollment phase mirrors medhelp60_enrollment_phase(): before opening, during access, ended", () => {
  const base = { todayKey: "2027-03-01", examDate: "2027-04-25", examConfirmed: true, extendedUntil: null, unlockDate: "2027-02-24", released: false };
  assert.equal(enrollmentPhase(base), "during_access");
  assert.equal(enrollmentPhase({ ...base, unlockDate: "2027-03-02" }), "before_opening");
  assert.equal(enrollmentPhase({ ...base, unlockDate: "2027-03-02", released: true }), "during_access", "an early release counts as open");
  assert.equal(enrollmentPhase({ ...base, unlockDate: null }), "before_opening");
  assert.equal(enrollmentPhase({ ...base, todayKey: "2027-04-25" }), "during_access", "the exam day itself is still open");
  assert.equal(enrollmentPhase({ ...base, todayKey: "2027-04-26" }), "ended");
  assert.equal(enrollmentPhase({ ...base, todayKey: "2027-04-26", extendedUntil: "2027-05-10" }), "during_access", "the extension moves the end");
  assert.equal(enrollmentPhase({ ...base, extendedUntil: "2027-01-01" }), "during_access", "an earlier extension never shortens");
  assert.equal(enrollmentPhase({ ...base, examDate: null, extendedUntil: null }), "ended", "no end known = not open (GREATEST of NULLs)");
  assert.equal(enrollmentPhase({ ...base, examDate: "2027-04-25T00:00:00Z" }), "during_access", "timestamps are cut to the day");
  // Etapa 8, decision 1 (Karina 2026-12-09): no official exam date
  const tbc = { ...base, examConfirmed: false };
  assert.equal(enrollmentPhase(tbc), "before_opening", "a forecast opening day never opens it");
  assert.equal(enrollmentPhase({ ...tbc, released: true }), "during_access", "released before the date stopped being official");
  assert.equal(enrollmentPhase({ ...tbc, released: true, todayKey: "2027-06-01" }), "during_access", "no official date: no end on the old day");
  assert.equal(enrollmentPhase({ ...tbc, todayKey: "2027-06-01" }), "before_opening", "a waiting student keeps waiting, the purchase stands");
});

test("screen blocker: the same refusals the database gives, in its order", () => {
  const ok = { phase: "during_access" as const, originOrderPaid: true, hasPassage: false, editionEnded: false, otherEnrollmentInForce: false };
  assert.equal(upgradeBlocker(ok), null);
  assert.equal(upgradeBlocker({ ...ok, phase: "before_opening" }), null, "an upgrade before the opening is allowed");
  assert.equal(upgradeBlocker({ ...ok, hasPassage: true, originOrderPaid: false }), "HAS_PASSAGE");
  assert.equal(upgradeBlocker({ ...ok, originOrderPaid: false }), "ORIGIN_ORDER_NOT_PAID");
  assert.equal(upgradeBlocker({ ...ok, phase: "ended", editionEnded: true }), "MEDHELP60_ENROLLMENT_ENDED");
  assert.equal(upgradeBlocker({ ...ok, editionEnded: true }), "EDITION_ENDED");
  assert.equal(upgradeBlocker({ ...ok, otherEnrollmentInForce: true }), "OTHER_ENROLLMENT_IN_FORCE");
});

test("database errors map by WHOLE code (NOT_FOUND never matches inside NOT_A_MEDHELP60_ENROLLMENT)", () => {
  for (const code of UPGRADE_ERRORS) assert.equal(upgradeErrorIn(`ERROR: ${code}`), code);
  for (const code of UNDO_ERRORS) assert.equal(undoErrorIn(`${code} (detail)`), code);
  assert.equal(upgradeErrorIn("NOT_A_MEDHELP60_ENROLLMENT"), "NOT_A_MEDHELP60_ENROLLMENT");
  assert.equal(upgradeErrorIn("MEDHELP60_ENROLLMENT_ENDED"), "MEDHELP60_ENROLLMENT_ENDED");
  assert.equal(upgradeErrorIn("UPGRADE_ORDER_IN_USE"), "UPGRADE_ORDER_IN_USE");
  assert.equal(upgradeErrorIn("permission denied for table orders"), "GENERIC");
  assert.equal(upgradeErrorIn(null), "GENERIC");
  assert.equal(undoErrorIn("ALREADY_UPGRADED"), "GENERIC", "an upgrade-only code is not an undo answer");
});

test("reason: required, trimmed, 3–500 characters (the database CHECK bounds)", () => {
  assert.equal(REASON_MIN, 3);
  assert.equal(REASON_MAX, 500);
  assert.deepEqual(normalizeReason("  ok!  "), { ok: true, value: "ok!" });
  for (const bad of ["", "  ", "ab", "x".repeat(501), null, 42, undefined]) assert.deepEqual(normalizeReason(bad), { ok: false });
  assert.equal(normalizeReason("x".repeat(500)).ok, true);
  assert.equal(isUuid(STUDENT), true);
  assert.equal(isUuid("not-a-uuid"), false);
});

// ── the server actions ──────────────────────────────────────────────────────────────────────────────────────────

test("upgrade: every non-super_admin role (and no session) is refused BEFORE the database is called", async () => {
  for (const who of [null, BILL, SUP, CONT, MEM]) {
    signedIn = who;
    const r = await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "Motivo válido" });
    assert.deepEqual(r, { ok: false, error: "FORBIDDEN" }, `role ${who ? roles[who] : "none"}`);
    const u = await undoMedhelp60Upgrade({ userId: STUDENT, cohortId: 5, reason: "Motivo válido" });
    assert.deepEqual(u, { ok: false, error: "FORBIDDEN" });
  }
  assert.equal(rpcCalls.length, 0);
  assert.equal(revalidated.length, 0);
});

test("upgrade by super_admin: one rpc with the session user as actor, the trimmed reason and NO order by default", async () => {
  const r = await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "  Decisão registrada  " });
  assert.deepEqual(r, { ok: true, upgradeId: 7 });
  assert.deepEqual(rpcCalls, [{
    fn: "admin_upgrade_medhelp60_to_completo",
    args: { p_user_id: STUDENT, p_cohort_id: 5, p_actor: SA, p_reason: "Decisão registrada", p_upgrade_order_id: null },
  }]);
  assert.deepEqual(revalidated, ["/admin/upgrade-60d", "/admin/members"]);
  rpcCalls.length = 0;
  await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "Com pedido", upgradeOrderId: ORDER });
  assert.equal(rpcCalls[0].args.p_upgrade_order_id, ORDER, "an existing paid order is only LINKED");
});

test("upgrade: invalid input never reaches the database", async () => {
  assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "ab" }), { ok: false, error: "REASON_REQUIRED" });
  assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: "x", cohortId: 5, reason: "Motivo" }), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 0, reason: "Motivo" }), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "Motivo", upgradeOrderId: "R$ 100" }), { ok: false, error: "UPGRADE_ORDER_INVALID" });
  assert.deepEqual(await undoMedhelp60Upgrade({ userId: STUDENT, cohortId: 5, reason: "" }), { ok: false, error: "REASON_REQUIRED" });
  assert.equal(rpcCalls.length, 0);
});

test("upgrade / undo: the database refusal is RETURNED as its code (never thrown); unknown → GENERIC, nothing revalidated", async () => {
  rpcError = { message: "ALREADY_UPGRADED", code: "P0001" };
  assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "Motivo" }), { ok: false, error: "ALREADY_UPGRADED" });
  rpcError = { message: "OTHER_ENROLLMENT_IN_FORCE", code: "23514" };
  assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "Motivo" }), { ok: false, error: "OTHER_ENROLLMENT_IN_FORCE" });
  rpcError = { message: "NO_ACTIVE_UPGRADE" };
  assert.deepEqual(await undoMedhelp60Upgrade({ userId: STUDENT, cohortId: 5, reason: "Motivo" }), { ok: false, error: "NO_ACTIVE_UPGRADE" });
  const errors: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    rpcError = { message: "connection reset", code: "08006" };
    assert.deepEqual(await upgradeMedhelp60ToCompleto({ userId: STUDENT, cohortId: 5, reason: "Motivo" }), { ok: false, error: "GENERIC" });
  } finally {
    console.error = orig;
  }
  assert.equal(revalidated.length, 0);
  assert.ok(!JSON.stringify(errors).includes(STUDENT), "the log carries the turma and the error code only, no student id");
});

test("undo by super_admin: one rpc with the session user as actor", async () => {
  assert.deepEqual(await undoMedhelp60Upgrade({ userId: STUDENT, cohortId: 5, reason: " Pedido da Karina " }), { ok: true });
  assert.deepEqual(rpcCalls, [{
    fn: "admin_undo_medhelp60_upgrade",
    args: { p_user_id: STUDENT, p_cohort_id: 5, p_actor: SA, p_reason: "Pedido da Karina" },
  }]);
});

test("the action module exports only async functions ('use server')", async () => {
  const mod = await import("@/actions/medhelp60-upgrade");
  for (const [k, v] of Object.entries(mod)) assert.equal(typeof v, "function", k);
  assert.match(src("actions/medhelp60-upgrade.ts"), /^"use server";/);
});

// ── the patch and its rollback ──────────────────────────────────────────────────────────────────────────────────

const PATCH = root("schema-patch-60d-etapa7-upgrade.sql");
const ROLLBACK = root("schema-patch-60d-etapa7-upgrade-rollback.sql");
/** The text of one CREATE OR REPLACE FUNCTION … $$; block. */
const fnBlock = (sqlText: string, name: string) => {
  const start = sqlText.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const end = sqlText.indexOf("$$;", start);
  return sqlText.slice(start, end + 3);
};

test("patch: one transaction, the upgrade record table, one ACTIVE upgrade per enrollment, closed records immutable", () => {
  assert.match(PATCH, /^BEGIN;/m);
  assert.match(PATCH, /^COMMIT;/m);
  assert.match(PATCH, /CREATE TABLE IF NOT EXISTS public\.medhelp60_upgrades/);
  assert.match(PATCH, /CREATE UNIQUE INDEX IF NOT EXISTS \w+\s+ON public\.medhelp60_upgrades \(user_id, cohort_id\) WHERE status = 'active'/);
  assert.match(PATCH, /MEDHELP60_UPGRADE_CLOSED/);
  assert.match(PATCH, /MEDHELP60_UPGRADE_IMMUTABLE/);
  // no FK to cohorts from the record (memberships keep their ONE FK to cohorts: PGRST201)
  const table = PATCH.slice(PATCH.indexOf("CREATE TABLE IF NOT EXISTS public.medhelp60_upgrades"), PATCH.indexOf(");", PATCH.indexOf("CREATE TABLE IF NOT EXISTS public.medhelp60_upgrades")));
  assert.doesNotMatch(table, /REFERENCES public\.cohorts/);
  assert.doesNotMatch(PATCH, /ALTER TABLE public\.user_cohort_memberships\s+ADD/);
});

test("patch: the record is server-only and read-only for the service role (written by the functions alone)", () => {
  assert.match(PATCH, /ALTER TABLE public\.medhelp60_upgrades ENABLE ROW LEVEL SECURITY/);
  assert.match(PATCH, /REVOKE ALL ON TABLE public\.medhelp60_upgrades FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(PATCH, /GRANT SELECT ON TABLE public\.medhelp60_upgrades TO service_role/);
  assert.doesNotMatch(PATCH, /GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*medhelp60_upgrades/);
  for (const fn of ["admin_upgrade_medhelp60_to_completo(uuid, smallint, uuid, text, uuid)", "admin_undo_medhelp60_upgrade(uuid, smallint, uuid, text)"]) {
    assert.ok(PATCH.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`), fn);
    assert.ok(PATCH.includes(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`), fn);
  }
  assert.doesNotMatch(PATCH, /GRANT EXECUTE ON FUNCTION public\.medhelp60_upgrade_back_to_60d/);
});

test("patch: the upgrade checks the actor is super_admin, requires a reason and writes the admin history", () => {
  // The body in force is the Etapa 8 one (decision 4 added UPGRADE_ORDER_PLUS / UPGRADE_ORDER_UNIDENTIFIED); the Etapa 7
  // body keeps every other code.
  for (const code of UPGRADE_ERRORS.filter((c) => c !== "UPGRADE_ORDER_PLUS" && c !== "UPGRADE_ORDER_UNIDENTIFIED")) {
    assert.ok(fnBlock(PATCH, "admin_upgrade_medhelp60_to_completo").includes(code), `etapa 7: ${code}`);
  }
  const up = fnBlock(root("schema-patch-60d-etapa8-decisoes.sql"), "admin_upgrade_medhelp60_to_completo");
  assert.match(up, /role = 'super_admin'/);
  assert.doesNotMatch(up, /billing_admin/);
  for (const code of UPGRADE_ERRORS) assert.ok(up.includes(code), code);
  assert.match(up, /'membership_upgrade_medhelp60'/);
  const undo = fnBlock(PATCH, "admin_undo_medhelp60_upgrade");
  assert.match(undo, /role = 'super_admin'/);
  for (const code of UNDO_ERRORS) assert.ok(undo.includes(code), code);
  assert.match(undo, /'membership_upgrade_medhelp60_undone'/);
});

test("patch: no financial rule — no price, discount, amount or order written anywhere", () => {
  const body = PATCH.replace(/--.*$/gm, "");
  assert.doesNotMatch(body, /price_cents|amount_cents|discount|INSERT INTO public\.orders|UPDATE public\.orders/i);
});

test("patch: an upgraded row stays 'completo' through the level trigger; the generic refund branch is the Etapa 3 one", () => {
  assert.match(fnBlock(PATCH, "ucm_derive_access_level"), /medhelp60_upgrades[\s\S]*status = 'active'[\s\S]*'completo'/);
  const generic = (t: string) => {
    const b = fnBlock(t, "revoke_membership_for_order");
    return b.slice(b.indexOf("  -- Another paid order of the same turma"));
  };
  assert.equal(generic(PATCH), generic(root("schema-patch-60d-etapa3-catalogo.sql")), "every non-60D order: refunds unchanged");
  const rev = fnBlock(PATCH, "revoke_membership_for_order");
  assert.match(rev, /'upgrade_order_revoked'/);
  assert.match(rev, /'origin_order_revoked'/);
  assert.match(rev, /'membership_upgrade_medhelp60_closed'/);
  assert.match(fnBlock(PATCH, "admin_upgrade_membership_to_plus"), /MEDHELP60_ENROLLMENT/);
  assert.match(PATCH, /CREATE TRIGGER ucm_close_medhelp60_upgrade_trg\s+AFTER DELETE OR UPDATE OF cohort_id, user_id/);
});

test("rollback: refuses while any upgrade was recorded; restores the three functions WORD FOR WORD", () => {
  assert.match(ROLLBACK, /ROLLBACK_REFUSED: MedHelp 60D upgrades were recorded/);
  const etapa3 = root("schema-patch-60d-etapa3-catalogo.sql");
  const plus = root("schema-patch-revalida-plus-passage.sql");
  assert.equal(fnBlock(ROLLBACK, "ucm_derive_access_level"), fnBlock(etapa3, "ucm_derive_access_level"));
  assert.equal(fnBlock(ROLLBACK, "revoke_membership_for_order"), fnBlock(etapa3, "revoke_membership_for_order"));
  assert.equal(fnBlock(ROLLBACK, "admin_upgrade_membership_to_plus"), fnBlock(plus, "admin_upgrade_membership_to_plus"));
  assert.match(ROLLBACK, /DROP TABLE IF EXISTS public\.medhelp60_upgrades/);
  assert.match(ROLLBACK, /DROP TRIGGER IF EXISTS ucm_close_medhelp60_upgrade_trg/);
});

test("Etapa 1 and Etapa 2 rollbacks: still refused after 60D sales, now also for an UPGRADED enrollment and any upgrade record", () => {
  for (const f of ["schema-patch-60d-etapa1-acesso-rollback.sql", "schema-patch-60d-etapa2-permissoes-rollback.sql"]) {
    const t = root(f);
    assert.match(t, /JOIN public\.revalida_products p ON p\.id = m\.product_id\s+WHERE p\.kind = 'medhelp_60d'/, f);
    assert.match(t, /to_regclass\('public\.medhelp60_upgrades'\)/, f);
    assert.match(t, /ROLLBACK_REFUSED: MedHelp 60D upgrades were recorded/, f);
  }
});

// ── the admin screen, the navigation and other admin paths ──────────────────────────────────────────────────────

test("navigation: the Upgrade entry is shown to super_admin only", () => {
  const h = src("components/layout/admin-header.tsx");
  assert.match(h, /\{ href: "\/admin\/upgrade-60d", label: t\("nav\.medhelp60Upgrade"\), show: isSuperAdmin\(\) \}/);
});

test("page: server-side super_admin gate, no amounts read or sent to the browser", () => {
  const page = src("app/admin/upgrade-60d/page.tsx");
  assert.match(page, /\(MEDHELP60_UPGRADE_ROLES as readonly string\[\]\)\.includes\(profile\.role as string\)\) redirect\("\/admin"\)/);
  assert.match(page, /force-dynamic/);
  for (const f of ["app/admin/upgrade-60d/page.tsx", "app/admin/upgrade-60d/upgrade-client.tsx", "actions/medhelp60-upgrade.ts", "lib/medhelp60/upgrade.ts"]) {
    assert.doesNotMatch(src(f), /amount_cents|price_cents|discount_cents|billing_cpf|cpf/i, f);
  }
});

test("screen: Base UI conventions, semantic tokens only, 44px tap targets, every label through i18n", () => {
  const c = src("app/admin/upgrade-60d/upgrade-client.tsx");
  assert.match(c, /^"use client";/);
  assert.doesNotMatch(c, /asChild/);
  assert.doesNotMatch(c, /#[0-9a-fA-F]{3,8}\b|\b(?:bg|text|border)-(?:red|green|blue|purple|gray|slate|zinc|neutral|yellow|amber)-\d/);
  assert.match(c, /min-h-11/);
  // no visible English/Portuguese literal between tags: everything is a t() call
  // (arrow-function bodies such as `onChange={(e) => …}` are not text)
  assert.doesNotMatch(c.replace(/=>[^<]*</g, "<"), />\s*[A-Za-zÀ-ú]{4,}[^<{]*</);
});

test("i18n: every key the screen uses exists in pt-BR and en; both locales have the same Etapa 7 keys", () => {
  const pt = JSON.parse(src("locales/admin/pt-BR.json"));
  const en = JSON.parse(src("locales/admin/en.json"));
  const flat = (o: Record<string, unknown>, pre = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${pre}${k}.`) : [`${pre}${k}`]));
  assert.deepEqual(flat(pt.medhelp60Upgrade).sort(), flat(en.medhelp60Upgrade).sort());
  const get = (o: Record<string, unknown>, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o);
  const used = [...src("app/admin/upgrade-60d/upgrade-client.tsx").matchAll(/t\("(medhelp60Upgrade\.[\w.]+)"/g)].map((m) => m[1]);
  assert.ok(used.length > 20);
  for (const k of used) {
    assert.equal(typeof get(pt, k), "string", `pt-BR ${k}`);
    assert.equal(typeof get(en, k), "string", `en ${k}`);
  }
  for (const code of [...UPGRADE_ERRORS, ...UNDO_ERRORS, "GENERIC"]) {
    assert.equal(typeof pt.medhelp60Upgrade.errors[code], "string", `pt error ${code}`);
    assert.equal(typeof en.medhelp60Upgrade.errors[code], "string", `en error ${code}`);
  }
  for (const k of ["before_opening", "during_access", "ended"]) assert.ok(pt.medhelp60Upgrade.phase[k] && en.medhelp60Upgrade.phase[k]);
  for (const k of ["active", "undone", "revoked"]) assert.ok(pt.medhelp60Upgrade.status[k] && en.medhelp60Upgrade.status[k]);
  for (const k of ["admin_undo", "origin_order_revoked", "upgrade_order_revoked", "membership_removed"]) {
    assert.ok(pt.medhelp60Upgrade.closedReason[k] && en.medhelp60Upgrade.closedReason[k], k);
  }
  for (const a of ["membership_upgrade_medhelp60", "membership_upgrade_medhelp60_undone", "membership_upgrade_medhelp60_closed"]) {
    assert.ok(pt.auditLog.actions[a] && en.auditLog.actions[a], a);
  }
  assert.ok(pt.nav.medhelp60Upgrade && en.nav.medhelp60Upgrade);
  assert.ok(pt.members.plus.errors.MEDHELP60_ENROLLMENT && en.members.plus.errors.MEDHELP60_ENROLLMENT);
  // the keys that existed before are still there (no top-level key was reassigned)
  for (const k of ["NOT_A_PLUS_PRODUCT", "GENERIC"]) assert.ok(pt.members.plus.errors[k] && en.members.plus.errors[k]);
  assert.ok(pt.auditLog.actions.membership_access_extended && en.auditLog.actions.membership_access_extended);
});

test("other admin paths: the ordinary turma change refuses an upgraded 60D enrollment; Plus maps MEDHELP60_ENROLLMENT", () => {
  const a = src("actions/admin.ts");
  assert.match(a, /if \(rows\.some\(\(r\) => r\.access_level === "medhelp_60d"\)\) return \{ ok: false, error: "HAS_60D" \};/);
  assert.match(a, /if \(\(products \?\? \[\]\)\.some\(\(p\) => p\.kind === "medhelp_60d"\)\) return \{ ok: false, error: "HAS_60D" \};/);
  const c = src("actions/cohort-admin.ts");
  assert.match(c, /"ALREADY_IN_SECOND_EDITION", "MEDHELP60_ENROLLMENT"\] as const\)/);
});
