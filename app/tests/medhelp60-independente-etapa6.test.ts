/**
 * MedHelp 60D independente — ETAPA 6 (Karina 2026-12-08): the automatic e-mails of a 60D-ONLY student.
 *
 *   · bought in the pre-sale     → "acesso programado" (official date, or "60 dias antes da prova" while unconfirmed);
 *   · the opening arrives        → ONE "conteúdos disponíveis" per release, never twice, never again after a postponement;
 *   · bought after the opening   → confirmation with immediate access;
 *   · the date changes           → a student still WAITING is told; a student who already has access is told NOTHING;
 *   · the end of access          → follows the official date in force, the exam day inclusive, an extension, the real validity;
 *   · regular and Revalida Plus  → no e-mail, notification, recipient, text or rule changes (golden hashes of the base commit).
 *
 * The decision code is the REAL one (lib/medhelp60/emails.ts, emails-server.ts, email-render.ts); the cron's runner is
 * executed against an in-memory stand-in for Supabase (helpers/fake-supabase.ts) with a stand-in for the cron's own sender.
 * No e-mail is ever sent: no sender here reaches Resend.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { FakeDb, type Row } from "./helpers/fake-supabase";
import {
  EMAIL_TEMPLATE_DEFAULTS,
  DEFAULT_EMAIL_SETTINGS,
  SAMPLE_VARS,
  extractTags,
  isKnownTag,
  renderEmail,
  sampleVarsFor,
  type EmailTemplateRow,
} from "@/lib/email-render";
import { defaultsToVisualEditor } from "@/lib/email-template-editing";
import { INTENSIVO_RESOURCES, INTENSIVO_NAME } from "@/lib/access/intensivo";
import {
  ACCESS_ENDED_CATCH_UP_DAYS,
  ACCESS_WARNING_DAYS,
  MEDHELP60_EMAIL_KINDS,
  MEDHELP60_EMAIL_KIND_LIST,
  OPENING_BASELINE_KIND,
  OPENING_NOTICE_KINDS,
  accessEnd,
  accessEndContext,
  accessEndedDue,
  accessWarningDue,
  enrollmentOpen,
  latestOpeningNotice,
  openingNoticeContext,
  openingNoticeDecision,
  openingState,
  parseOpeningNoticeContext,
  purchaseEmail,
  releaseDue,
  type Medhelp60Enrollment,
} from "@/lib/medhelp60/emails";
import {
  loadMedhelp60Enrollments,
  otherOpenEnrollmentChecker,
  runMedhelp60Lifecycle,
  sendMedhelp60Confirmation,
  type LifecycleDeps,
} from "@/lib/medhelp60/emails-server";

const src = (...p: string[]) => readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");
const root = (...p: string[]) => readFileSync(path.join(process.cwd(), "..", ...p), "utf8").replace(/\r\n/g, "\n");
const sha = (o: unknown) => createHash("sha256").update(JSON.stringify(o)).digest("hex");

const KINDS = MEDHELP60_EMAIL_KINDS;
const NEW_SAMPLE_KEYS = ["productName", "openingDate", "accessEndLine"];

// ── fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────────

const COHORT = 11; // Revalida 2027.1: exam 25/04/2027 (official), the 60D opens 24/02/2027
const OPEN_DAY = "2027-02-24";
const EXAM_DAY = "2027-04-25";
const PRODUCT = 7;

const U = (n: number) => `00000000-0000-0000-0000-00000000${String(n).padStart(4, "0")}`;

type Student = {
  n: number;
  level?: string | null;
  joined?: string;
  cohort?: number;
  extended?: string | null;
  released?: boolean;
  product?: number | null;
  name?: string | null;
};

function world(opts: {
  examDay?: string;
  confirmed?: boolean;
  unlock?: string | null;
  students: Student[];
  extraCohorts?: Row[];
}): FakeDb {
  const db = new FakeDb();
  db.unique("email_log", ["user_id", "kind", "context_id"]);
  db.seed("cohorts", [
    { id: COHORT, name: "Revalida 2027.1", test_date: opts.examDay ?? EXAM_DAY, date_confirmed: opts.confirmed ?? true },
    ...(opts.extraCohorts ?? []),
  ]);
  if (opts.unlock !== null) db.seed("cohort_module_access", [{ cohort_id: COHORT, content_module_id: 1, unlock_date: opts.unlock ?? OPEN_DAY }]);
  db.seed("revalida_products", [{ id: PRODUCT, name: INTENSIVO_NAME }]);
  for (const s of opts.students) {
    db.seed("profiles", [{ id: U(s.n), email: `zz-60d-et6-${s.n}@local.test`, display_name: s.name === undefined ? `Aluno ${s.n} Sobrenome` : s.name }]);
    db.seed("user_cohort_memberships", [
      {
        user_id: U(s.n),
        cohort_id: s.cohort ?? COHORT,
        access_level: s.level === undefined ? "medhelp_60d" : s.level,
        joined_at: s.joined ?? "2026-12-10T15:00:00Z",
        access_extended_until: s.extended ?? null,
        product_id: s.product === undefined ? PRODUCT : s.product,
      },
    ]);
    if (s.released) db.seed("module_access_releases", [{ user_id: U(s.n), cohort_id: s.cohort ?? COHORT, content_module_id: 1 }]);
  }
  return db;
}

type Sent = { to: string; subject: string; html: string; userId: string; kind: string; contextId: string };
type Bell = { userId: string; kind: string; contextId: string; title: string; href: string | null };

/** What the cron's own sendOne does, minus Resend: reserve the email_log slot (UNIQUE), skip on a duplicate. */
function harness(db: FakeDb, over: Partial<LifecycleDeps> = {}) {
  const sent: Sent[] = [];
  const bells: Bell[] = [];
  const lines: string[] = [];
  const templates: Record<string, EmailTemplateRow> = {};
  for (const k of MEDHELP60_EMAIL_KIND_LIST) templates[k] = EMAIL_TEMPLATE_DEFAULTS[k];
  const reserve = async (userId: string, kind: string, contextId: string) => {
    const { error } = (await db.client().from("email_log").insert({ user_id: userId, kind, context_id: contextId })) as { error: { code?: string } | null };
    return !error;
  };
  const send: LifecycleDeps["send"] = async (o) => {
    if (!(await reserve(o.userId, o.kind, o.contextId))) return;
    sent.push(o);
  };
  const deps = (todayKey: string): LifecycleDeps => ({
    db: db.client(),
    todayKey,
    settings: DEFAULT_EMAIL_SETTINGS,
    templates,
    send,
    notify: async (o) => {
      if (!(await reserve(o.userId, `bell-${o.kind}`, o.contextId))) return;
      bells.push(o);
    },
    log: (l) => lines.push(l),
    hasOtherOpenEnrollment: async () => false,
    ...over,
  });
  return {
    send,
    sent,
    bells,
    lines,
    run: (todayKey: string, o: Partial<LifecycleDeps> = {}) => runMedhelp60Lifecycle({ ...deps(todayKey), ...o }),
    kinds: () => sent.map((s) => `${s.userId.slice(-4)}:${s.kind}`),
  };
}

const logRows = (db: FakeDb, n?: number) =>
  db.rows("email_log").filter((r) => n == null || r.user_id === U(n)).map((r) => `${String(r.kind)}|${String(r.context_id)}`);

const enrollment = (over: Partial<Medhelp60Enrollment> = {}): Medhelp60Enrollment => ({
  userId: U(1),
  cohortId: COHORT,
  cohortName: "Revalida 2027.1",
  productName: INTENSIVO_NAME,
  joinedAt: "2026-12-10T15:00:00Z",
  testDate: EXAM_DAY,
  examConfirmed: true,
  extendedUntil: null,
  unlockDate: OPEN_DAY,
  released: false,
  ...over,
});

const render = (kind: string, vars: Record<string, string>) => renderEmail(EMAIL_TEMPLATE_DEFAULTS[kind], DEFAULT_EMAIL_SETTINGS, vars);
/** A printed day, "24 de fevereiro" (a cohort name such as "Revalida 2027.1" is not one). */
const DATE_RE = /\d{1,2} de (janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)/i;
const text = (html: string) =>
  html
    .replace(/<\/?(strong|em|b|i|a|span)\b[^>]*>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** The source of a file without its comments (a comment may talk about what the code must not do). */
const code = (...p: string[]) =>
  src(...p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 1. The templates: kinds, seed, variables, editor, locale
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("kinds: eight distinct 60d-ind-* templates, each with a code default (the DB row falls back to it)", () => {
  assert.equal(MEDHELP60_EMAIL_KIND_LIST.length, 8);
  assert.equal(new Set(MEDHELP60_EMAIL_KIND_LIST).size, 8);
  for (const k of MEDHELP60_EMAIL_KIND_LIST) {
    assert.ok(k.startsWith("60d-ind-"), k);
    const t = EMAIL_TEMPLATE_DEFAULTS[k];
    assert.ok(t, `default for ${k}`);
    assert.equal(t.kind, k);
    assert.equal(t.active, true);
    assert.ok(t.name && t.description && t.subject && t.headline && t.body_html, k);
  }
  // the silent baseline is a log marker, not a template: nothing is rendered or sent for it
  assert.equal(EMAIL_TEMPLATE_DEFAULTS[OPENING_BASELINE_KIND], undefined);
  const orders = MEDHELP60_EMAIL_KIND_LIST.map((k) => EMAIL_TEMPLATE_DEFAULTS[k].sort_order);
  assert.deepEqual([...orders].sort((a, b) => a - b), [70, 71, 72, 73, 74, 75, 76, 77]);
  const others = Object.values(EMAIL_TEMPLATE_DEFAULTS).filter((t) => !t.kind.startsWith("60d-ind-")).map((t) => t.sort_order);
  assert.ok(!orders.some((o) => others.includes(o)), "no sort_order collides with an existing template");
});

test("variables: every {{tag}} a template uses is declared (or a settings global), every declared tag has a sample value", () => {
  for (const k of MEDHELP60_EMAIL_KIND_LIST) {
    const t = EMAIL_TEMPLATE_DEFAULTS[k];
    for (const tag of extractTags(t)) assert.ok(isKnownTag(tag, t), `${k}: {{${tag}}} is declared`);
    const used = new Set(extractTags(t));
    for (const v of t.variables) {
      assert.ok(used.has(v.tag), `${k}: declared {{${v.tag}}} is used`);
      assert.ok(v.tag in SAMPLE_VARS, `${k}: {{${v.tag}}} has a sample value (preview === test send)`);
      assert.ok(v.description.length > 10, `${k}: {{${v.tag}}} is described`);
    }
  }
});

test("editor: the eight templates open in the visual editor (stacks of <p> only, which round-trips)", () => {
  for (const k of MEDHELP60_EMAIL_KIND_LIST) {
    assert.equal(defaultsToVisualEditor(k), true, k);
    const body = EMAIL_TEMPLATE_DEFAULTS[k].body_html;
    assert.doesNotMatch(body, /<table|<ul|<ol|<li|<div/i, `${k}: no structure the visual editor would break`);
  }
});

test("admin: the member drawer names every 60D e-mail kind (pt-BR and en), none shows as a raw kind", () => {
  const drawer = src("components", "admin", "member-detail-drawer.tsx");
  const map = drawer.slice(drawer.indexOf("const EMAIL_KIND_KEYS"), drawer.indexOf("function fmtMoney"));
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json"));
  const en = JSON.parse(src("locales", "admin", "en.json"));
  for (const kind of [...MEDHELP60_EMAIL_KIND_LIST, OPENING_BASELINE_KIND]) {
    const m = new RegExp(`"${kind}": "(members\\.emailKinds\\.(\\w+))"`).exec(map);
    assert.ok(m, `${kind} is in EMAIL_KIND_KEYS`);
    assert.ok(typeof pt.members.emailKinds[m![2]] === "string" && pt.members.emailKinds[m![2]].length > 3, `pt-BR ${m![2]}`);
    assert.ok(typeof en.members.emailKinds[m![2]] === "string" && en.members.emailKinds[m![2]].length > 3, `en ${m![2]}`);
  }
  // the older keys of that block are still there (no top-level key was reassigned)
  for (const k of ["purchase", "welcomeResend", "weeklySummary"]) assert.ok(k in pt.members.emailKinds && k in en.members.emailKinds, k);
});

test("seed patch: the SQL carries every template exactly as the code default says (DB row === code default)", () => {
  const sql = root("schema-patch-60d-etapa6-emails.sql");
  assert.match(sql, /ON CONFLICT \(kind\) DO NOTHING/, "an admin's edited row is never overwritten");
  assert.doesNotMatch(sql, /ON CONFLICT[^;]*DO UPDATE/i);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE|CREATE\s+TABLE)\b/i, "data only: no DDL, no delete");
  assert.match(sql, /NOTIFY pgrst, 'reload schema'/);
  const q = (s: string) => s.replace(/'/g, "''");
  for (const k of MEDHELP60_EMAIL_KIND_LIST) {
    const t = EMAIL_TEMPLATE_DEFAULTS[k];
    assert.ok(sql.includes(`'${k}'`), `${k} kind`);
    for (const f of [t.name, t.description, t.subject, t.kicker, t.headline, t.body_html, t.cta_label, t.cta_href]) {
      if (f) assert.ok(sql.includes(q(f)), `${k}: field "${f.slice(0, 40)}…" is in the seed verbatim`);
    }
    for (const v of t.variables) assert.ok(sql.includes(q(v.tag)) && sql.includes(q(v.description)), `${k}: variable ${v.tag}`);
    assert.ok(sql.includes(String(t.sort_order)), `${k}: sort_order`);
  }
  // 8 inserts, no other kind
  assert.equal((sql.match(/'60d-ind-[a-z-]+'/g) ?? []).length >= 8, true);
  assert.equal(new Set(sql.match(/'60d-ind-[a-z-]+'/g)).size, 8, "exactly the eight kinds");
});

test("rollback patch: removes only the untouched 60d-ind-* rows; an admin-edited template and the e-mail history stay", () => {
  const sql = root("schema-patch-60d-etapa6-emails-rollback.sql");
  assert.match(sql, /DELETE FROM email_templates/i);
  assert.match(sql, /kind LIKE '60d-ind-%'/);
  assert.match(sql, /updated_by IS NULL/i, "a template an admin edited is kept");
  assert.doesNotMatch(sql, /DELETE\s+FROM\s+email_log|UPDATE\s+email_log/i, "the e-mail history is not touched");
  assert.doesNotMatch(sql, /\bDROP\b|\bTRUNCATE\b/i);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 2. The words: what each e-mail says, and what it must never say
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("render: every variant renders with its sample data — no {{tag}}, no [tag], no 'undefined', subject and CTA filled", () => {
  for (const k of MEDHELP60_EMAIL_KIND_LIST) {
    const t = EMAIL_TEMPLATE_DEFAULTS[k];
    const { subject, html } = renderEmail(t, DEFAULT_EMAIL_SETTINGS, sampleVarsFor(t));
    for (const part of [subject, html]) {
      assert.doesNotMatch(part, /\{\{|\}\}/, `${k}: leftover tag`);
      assert.doesNotMatch(part, /\[[a-zA-Z]+\]/, `${k}: leftover placeholder`);
      assert.doesNotMatch(part, /undefined|null|NaN/, `${k}: undefined value`);
    }
    assert.match(html, /<html lang="pt-BR">/);
    assert.ok(subject.length > 10);
    if (t.cta_label) assert.match(html, /href="https?:\/\/[^"]+\/app[^"]*"/, `${k}: CTA goes to the member area`);
  }
});

test("pre-sale wording: 'acesso programado' with the official date; never says the content is available", () => {
  const { html, subject } = render(KINDS.presale, { displayName: "Maria", productName: INTENSIVO_NAME, cohortName: "Revalida 2027.1", openingDate: "24 de fevereiro de 2027" });
  const t = text(html);
  assert.match(t, /Acesso programado\./);
  assert.match(t, /liberados automaticamente em 24 de fevereiro de 2027/);
  assert.match(t, /ainda não estão disponíveis/);
  assert.doesNotMatch(t, /já estão disponíveis|acesso liberado|acesso imediato|agora você pode/i);
  assert.match(subject, /Matrícula confirmada/);
  assert.match(t, /Olá, Maria/);
});

test("pre-sale wording while the exam date is NOT official: '60 dias antes da prova', no date at all", () => {
  for (const k of [KINDS.presaleTbc, KINDS.openingTbc]) {
    const { html, subject } = render(k, { displayName: "Maria", productName: INTENSIVO_NAME, cohortName: "Revalida 2027.1" });
    const t = text(html) + " " + subject;
    assert.match(t, /60 dias antes da prova/, k);
    assert.match(t, /ainda não (foi|está) confirmada/, k);
    assert.doesNotMatch(t, DATE_RE, `${k}: no date`);
    assert.doesNotMatch(t, /já estão disponíveis|acesso liberado/i, k);
  }
  assert.deepEqual(EMAIL_TEMPLATE_DEFAULTS[KINDS.presaleTbc].variables.map((v) => v.tag), ["displayName", "productName", "cohortName"]);
  assert.deepEqual(EMAIL_TEMPLATE_DEFAULTS[KINDS.openingTbc].variables.map((v) => v.tag), ["displayName", "productName", "cohortName"]);
});

test("a waiting student's update e-mails keep the enrollment and the schedule; they never say 'bloqueado', 'cancelado' or 'liberado'", () => {
  for (const k of [KINDS.openingUpdate, KINDS.openingTbc]) {
    const { html } = render(k, { displayName: "Maria", productName: INTENSIVO_NAME, cohortName: "Revalida 2027.1", openingDate: "20 de abril de 2027" });
    const t = text(html);
    assert.match(t, /Sua matrícula está mantida/, k);
    assert.match(t, /acesso continua programado/, k);
    assert.doesNotMatch(t, /bloquead|cancelad|suspens|perdeu|adiad[oa] sem|nova liberação|conteúdos já estão/i, k);
  }
});

test("release / open wording: the six resources of the intensivo, named as the app names them", () => {
  const names = INTENSIVO_RESOURCES.map((r) => r.title);
  assert.deepEqual(names, ["Fórmula MedHelp", "MemoreCards", "Simulados 100Q", "AudioCards", "Revisão", "Cronograma estratégico"]);
  const list = `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`;
  for (const k of [KINDS.open, KINDS.release]) {
    const { html } = render(k, { displayName: "Maria", productName: INTENSIVO_NAME, cohortName: "Revalida 2027.1", accessEndLine: "Seu acesso vai até a data da prova." });
    const t = text(html);
    assert.ok(t.includes(list), `${k} lists the resources`);
    assert.match(t, /já estão disponíveis|acaba de abrir/, k);
    assert.match(t, /Seu acesso vai até a data da prova\./, k);
  }
  assert.match(render(KINDS.release, { displayName: "M", productName: "P", cohortName: "C", accessEndLine: "x" }).subject, /já estão disponíveis/);
});

test("no 60D e-mail promises anything of the full preparation or prints a price", () => {
  const forbidden =
    /Questões|Questoes|Resumos?\b|MedVoice|Flashcards|Meu Plano|Revalida Up|Revalida Plus|preparação completa|acesso completo|todos os recursos de reta final|R\$|%|desconto|cupom|parcel|\bpromo/i;
  for (const k of MEDHELP60_EMAIL_KIND_LIST) {
    const t = EMAIL_TEMPLATE_DEFAULTS[k];
    const all = [t.name, t.description.replace(/\(sem a preparação completa\)/g, ""), t.subject, t.kicker, t.headline, t.body_html, t.cta_label].join(" ");
    assert.doesNotMatch(text(all), forbidden, `${k}: ${text(all).match(forbidden)?.[0]}`);
  }
});

test("access end: the e-mails name the day only when it is official or extended; the warning always states 'inclusive'", () => {
  const w = text(render(KINDS.accessWarning, { displayName: "Maria", productName: INTENSIVO_NAME, cohortName: "R", endsAt: "25 de abril de 2027" }).html);
  assert.match(w, /vai até 25 de abril de 2027, inclusive/);
  assert.match(w, /termina em 7 dias/);
  const e = render(KINDS.accessEnded, { displayName: "Maria", productName: INTENSIVO_NAME, cohortName: "R" });
  assert.match(text(e.html), /foi encerrado/);
  assert.doesNotMatch(e.html, /<a [^>]*style="display:inline-block;padding:14px/, "no call-to-action button on an ended access");
  assert.doesNotMatch(text(e.html), /renove|compre|oferta|desconto/i);
  // the ended e-mail carries no date (the exam date may never have been confirmed)
  assert.doesNotMatch(text(e.html), DATE_RE);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 3. The decisions (pure)
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("opening state: an unconfirmed exam is always 'tbc' (a forecast is never printed and its change is not news)", () => {
  assert.deepEqual(openingState("2027-02-24", true), { official: true, unlockDate: "2027-02-24", key: "2027-02-24|official" });
  assert.deepEqual(openingState("2027-02-24", false), { official: false, unlockDate: null, key: "tbc" });
  assert.deepEqual(openingState("2027-03-30", false), { official: false, unlockDate: null, key: "tbc" });
  assert.deepEqual(openingState(null, true), { official: false, unlockDate: null, key: "tbc" });
  assert.equal(openingState("2027-02-24T00:00:00+00:00", true).key, "2027-02-24|official", "a timestamp column is reduced to its day");
});

test("opening notice context round-trips and the latest notice of an edition is the highest sequence", () => {
  assert.equal(openingNoticeContext(11, 2, "2027-02-24|official"), "11:2:2027-02-24|official");
  assert.deepEqual(parseOpeningNoticeContext("11:2:2027-02-24|official"), { cohortId: 11, seq: 2, stateKey: "2027-02-24|official" });
  assert.deepEqual(parseOpeningNoticeContext("11:3:tbc"), { cohortId: 11, seq: 3, stateKey: "tbc" });
  assert.equal(parseOpeningNoticeContext("whatever"), null);
  const rows = [
    { kind: KINDS.presale, context_id: "11:1:2027-02-24|official" },
    { kind: KINDS.openingUpdate, context_id: "11:2:2027-03-30|official" },
    { kind: KINDS.openingTbc, context_id: "11:3:tbc" },
    { kind: KINDS.release, context_id: "11" }, // not a notice
    { kind: OPENING_BASELINE_KIND, context_id: "12:1:tbc" }, // another edition
  ];
  assert.deepEqual(latestOpeningNotice(rows, 11), { seq: 3, stateKey: "tbc" });
  assert.deepEqual(latestOpeningNotice(rows, 12), { seq: 1, stateKey: "tbc" });
  assert.equal(latestOpeningNotice(rows, 13), null);
  assert.ok(OPENING_NOTICE_KINDS.includes(OPENING_BASELINE_KIND) && !OPENING_NOTICE_KINDS.includes(KINDS.release));
});

test("purchase, pre-sale: the official date → 'presale' with the date; an unconfirmed exam → 'presale-tbc' without one", () => {
  const official = purchaseEmail(enrollment(), "Maria", "2026-12-10");
  assert.equal(official.kind, KINDS.presale);
  assert.equal(official.vars.openingDate, "24 de fevereiro de 2027");
  assert.equal(official.waiting, true);
  assert.equal(official.vars.productName, INTENSIVO_NAME);
  assert.equal(official.vars.displayName, "Maria");

  const tbc = purchaseEmail(enrollment({ examConfirmed: false }), "Maria", "2026-12-10");
  assert.equal(tbc.kind, KINDS.presaleTbc);
  assert.ok(!("openingDate" in tbc.vars), "no date variable at all");
  assert.equal(tbc.waiting, true);
  assert.equal(tbc.state.key, "tbc");

  const noOpening = purchaseEmail(enrollment({ unlockDate: null }), "Maria", "2026-12-10");
  assert.equal(noOpening.kind, KINDS.presaleTbc, "no opening configured → wait, never 'available now'");
});

test("purchase, after the opening: 'open' with the access-end sentence; a released student too", () => {
  const open = purchaseEmail(enrollment({ joinedAt: "2027-03-01T12:00:00Z" }), "Maria", "2027-03-01");
  assert.equal(open.kind, KINDS.open);
  assert.equal(open.waiting, false);
  assert.equal(open.vars.accessEndLine, "Seu acesso vai até 25 de abril de 2027.");
  // Decision 1 (Karina 2026-12-09): with no official exam date a forecast opening never opens the MedHelp 60D…
  assert.equal(purchaseEmail(enrollment({ examConfirmed: false }), "Maria", "2027-03-01").kind, KINDS.presaleTbc,
    "a forecast opening day is not an opening");
  // …and a student released before the date stopped being official keeps the access, with no end day printed
  const open2 = purchaseEmail(enrollment({ examConfirmed: false, released: true }), "Maria", "2027-03-01");
  assert.equal(open2.kind, KINDS.open);
  assert.equal(open2.vars.accessEndLine, "Seu acesso vai até a data da prova.", "an unconfirmed exam date is never printed");
  // the opening day itself is already open (unlock_date <= br_today())
  assert.equal(purchaseEmail(enrollment(), "M", OPEN_DAY).kind, KINDS.open);
  assert.equal(purchaseEmail(enrollment(), "M", "2027-02-23").kind, KINDS.presale);
  // postponed after a release: the student's access never closed, so a late confirmation still says "available"
  assert.equal(purchaseEmail(enrollment({ unlockDate: "2027-04-21", released: true }), "M", "2027-03-01").kind, KINDS.open);
  // …but a NEW buyer after a postponement is waiting again
  assert.equal(purchaseEmail(enrollment({ unlockDate: "2027-04-21", released: false }), "M", "2027-03-01").kind, KINDS.presale);
  // an administrative extension is printed with an official exam date…
  assert.equal(purchaseEmail(enrollment({ extendedUntil: "2027-06-01", joinedAt: "2027-03-01T12:00:00Z" }), "M", "2027-03-01").vars.accessEndLine, "Seu acesso vai até 1 de junho de 2027.");
  // …but without one there is no end yet (decision 1): no day is printed, the extension included
  assert.equal(purchaseEmail(enrollment({ examConfirmed: false, released: true, extendedUntil: "2027-06-01" }), "M", "2027-03-01").vars.accessEndLine, "Seu acesso vai até a data da prova.");
});

test("release: due once, on or after the opening, only for a student who was waiting", () => {
  const f = (over: Partial<Parameters<typeof releaseDue>[1]> = {}) => ({ todayKey: OPEN_DAY, alreadySent: false, hasOpeningNotice: true, ...over });
  assert.equal(releaseDue(enrollment(), f()), true, "the opening day");
  assert.equal(releaseDue(enrollment(), f({ todayKey: "2027-02-23" })), false, "the day before");
  assert.equal(releaseDue(enrollment(), f({ todayKey: "2027-03-10" })), true, "a missed cron day is caught up");
  assert.equal(releaseDue(enrollment(), f({ alreadySent: true })), false, "never twice");
  assert.equal(releaseDue(enrollment({ released: true }), f()), false, "a recorded release is not a new release");
  assert.equal(releaseDue(enrollment({ unlockDate: null }), f()), false, "no opening configured");
  assert.equal(releaseDue(enrollment({ testDate: "2027-02-20" }), f()), false, "the access already ended");
  // bought after the opening: the confirmation already said 'disponível'
  assert.equal(releaseDue(enrollment({ joinedAt: "2027-03-01T12:00:00Z" }), f({ todayKey: "2027-03-02", hasOpeningNotice: false })), false);
  // bought before the opening but no notice recorded (legacy / failed record): still waiting, still released
  assert.equal(releaseDue(enrollment({ joinedAt: "2027-01-15T12:00:00Z" }), f({ hasOpeningNotice: false })), true);
  // bought the evening before the opening (Brasília) is still before it
  assert.equal(releaseDue(enrollment({ joinedAt: "2027-02-24T02:30:00Z" }), f({ hasOpeningNotice: false })), true, "23:30 BRT on the 23rd");
  assert.equal(releaseDue(enrollment({ joinedAt: "2027-02-24T03:00:00Z" }), f({ hasOpeningNotice: false })), false, "00:00 BRT on the 24th is the opening");
});

test("date change: a waiting student is told the OFFICIAL change; nobody who has access is told anything", () => {
  const f = (last: { seq: number; stateKey: string } | null, todayKey = "2027-01-10") => ({ todayKey, last });
  const was = { seq: 1, stateKey: "2027-02-24|official" };

  assert.deepEqual(openingNoticeDecision(enrollment(), "M", f(was)), { action: "none" }, "same state: nothing");
  const moved = openingNoticeDecision(enrollment({ unlockDate: "2027-04-21", testDate: "2027-06-20" }), "Maria", f(was));
  assert.equal(moved.action, "send");
  if (moved.action === "send") {
    assert.equal(moved.kind, KINDS.openingUpdate);
    assert.equal(moved.seq, 2);
    assert.equal(moved.vars.openingDate, "21 de abril de 2027");
  }
  const toTbc = openingNoticeDecision(enrollment({ examConfirmed: false }), "Maria", f(was));
  assert.equal(toTbc.action, "send");
  if (toTbc.action === "send") {
    assert.equal(toTbc.kind, KINDS.openingTbc);
    assert.ok(!("openingDate" in toTbc.vars));
  }
  // a change of an unconfirmed forecast is not news
  assert.deepEqual(openingNoticeDecision(enrollment({ examConfirmed: false, unlockDate: "2027-05-01" }), "M", f({ seq: 1, stateKey: "tbc" })), { action: "none" });
  // tbc → official
  const confirmed = openingNoticeDecision(enrollment(), "Maria", f({ seq: 1, stateKey: "tbc" }));
  assert.equal(confirmed.action === "send" && confirmed.kind, KINDS.openingUpdate);
  // nothing recorded yet: remember the state, tell nothing
  const first = openingNoticeDecision(enrollment(), "M", f(null));
  assert.equal(first.action, "baseline");
  assert.equal(first.action === "baseline" && first.seq, 1);

  // the student already has access: never anything, whatever the date does
  assert.deepEqual(openingNoticeDecision(enrollment({ unlockDate: "2027-04-21" , released: true }), "M", f(was)), { action: "none" }, "released, then postponed");
  assert.deepEqual(openingNoticeDecision(enrollment(), "M", f(was, "2027-03-01")), { action: "none" }, "the module is open");
  // the access itself ended
  assert.deepEqual(openingNoticeDecision(enrollment({ testDate: "2027-01-01" }), "M", f(was)), { action: "none" });
});

test("access end: the later of the official exam day and the extension; no official date = no end yet (decision 1)", () => {
  const NO_END = { endsOn: null, firm: false, extended: false, noOfficialDate: true };
  assert.deepEqual(accessEnd({ testDate: EXAM_DAY, examConfirmed: true, extendedUntil: null }), { endsOn: EXAM_DAY, firm: true, extended: false, noOfficialDate: false });
  assert.deepEqual(accessEnd({ testDate: EXAM_DAY, examConfirmed: false, extendedUntil: null }), NO_END, "the old day is no longer valid");
  assert.deepEqual(accessEnd({ testDate: EXAM_DAY, examConfirmed: false, extendedUntil: "2027-05-10" }), NO_END, "no end, the extension included");
  assert.deepEqual(accessEnd({ testDate: EXAM_DAY, examConfirmed: true, extendedUntil: "2027-05-10" }), { endsOn: "2027-05-10", firm: true, extended: true, noOfficialDate: false });
  assert.deepEqual(accessEnd({ testDate: EXAM_DAY, examConfirmed: true, extendedUntil: "2027-04-01" }), { endsOn: EXAM_DAY, firm: true, extended: false, noOfficialDate: false }, "an extension before the exam day changes nothing");
  assert.deepEqual(accessEnd({ testDate: null, examConfirmed: false, extendedUntil: null }), NO_END);
  assert.equal(enrollmentOpen(accessEnd({ testDate: "2026-01-01", examConfirmed: false, extendedUntil: null }), "2027-12-31"), true,
    "postponed with no new date: still open long after the old day");
  // the exam day is INCLUSIVE (br_today() <= end)
  const e = accessEnd({ testDate: EXAM_DAY, examConfirmed: true, extendedUntil: null });
  assert.equal(enrollmentOpen(e, EXAM_DAY), true);
  assert.equal(enrollmentOpen(e, "2027-04-26"), false);
});

test("warning (7 days) and ended: exact days, firm dates only for the warning, once per end day, never with another valid enrollment", () => {
  const f = (over = {}) => ({ todayKey: "2027-04-18", alreadySent: false, hasOtherOpenEnrollment: false, ...over });
  assert.equal(ACCESS_WARNING_DAYS, 7);
  assert.deepEqual(accessWarningDue(enrollment(), f()), { endsOn: EXAM_DAY });
  assert.equal(accessWarningDue(enrollment(), f({ todayKey: "2027-04-17" })), null, "8 days before");
  assert.equal(accessWarningDue(enrollment(), f({ todayKey: "2027-04-19" })), null, "6 days before");
  assert.equal(accessWarningDue(enrollment(), f({ alreadySent: true })), null);
  assert.equal(accessWarningDue(enrollment(), f({ hasOtherOpenEnrollment: true })), null);
  assert.equal(accessWarningDue(enrollment({ examConfirmed: false, released: true }), f()), null, "a day that stopped being valid is never announced");
  assert.deepEqual(accessWarningDue(enrollment({ examConfirmed: false, released: true, extendedUntil: "2027-04-25" }), f()), null, "no official date: no end");
  assert.deepEqual(accessWarningDue(enrollment({ examConfirmed: false, released: true, extendedUntil: "2027-05-10" }), f({ todayKey: "2027-05-03" })), null, "no official date: no end, the extension included");
  assert.deepEqual(accessWarningDue(enrollment({ extendedUntil: "2027-05-10" }), f({ todayKey: "2027-05-03" })), { endsOn: "2027-05-10" }, "official date + later extension: the extension is the end");
  assert.equal(accessWarningDue(enrollment({ unlockDate: "2027-04-21" }), f()), null, "module not open yet: nothing to run out of");
  assert.deepEqual(accessWarningDue(enrollment({ unlockDate: "2027-04-21", released: true }), f()), { endsOn: EXAM_DAY });

  const g = (over = {}) => ({ todayKey: "2027-04-26", alreadySent: false, hasOtherOpenEnrollment: false, ...over });
  assert.equal(accessEndedDue(enrollment(), g({ todayKey: EXAM_DAY })), null, "the exam day itself is still access");
  assert.deepEqual(accessEndedDue(enrollment(), g()), { endsOn: EXAM_DAY });
  assert.ok(accessEndedDue(enrollment(), g({ todayKey: "2027-04-28" })), `within ${ACCESS_ENDED_CATCH_UP_DAYS} days`);
  assert.equal(accessEndedDue(enrollment(), g({ todayKey: "2027-04-29" })), null, "too late to announce");
  assert.equal(accessEndedDue(enrollment(), g({ alreadySent: true })), null);
  assert.equal(accessEndedDue(enrollment(), g({ hasOtherOpenEnrollment: true })), null);
  assert.equal(accessEndedDue(enrollment({ extendedUntil: "2027-05-10" }), g()), null, "an extension keeps the access: never 'ended'");
  assert.equal(accessEndedDue(enrollment({ testDate: null }), g()), null);
  assert.equal(accessEndedDue(enrollment({ examConfirmed: false, released: true }), g()), null, "postponed with no new date: the access did not end");
  assert.equal(accessEndContext(11, "2027-04-25"), "11:2027-04-25");
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 4. The readers
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("loader: only 'medhelp_60d' enrollments, with their edition, opening, release, product and profile", async () => {
  const db = world({
    students: [
      { n: 1 },
      { n: 2, released: true, extended: "2027-05-10" },
      { n: 3, level: "completo" },
      { n: 4, level: "completo", cohort: COHORT },
      { n: 5, level: null },
    ],
  });
  const rows = await loadMedhelp60Enrollments(db.client());
  assert.deepEqual(rows.map((r) => r.userId), [U(1), U(2)]);
  const [a, b] = rows;
  assert.equal(a.cohortName, "Revalida 2027.1");
  assert.equal(a.testDate, EXAM_DAY);
  assert.equal(a.examConfirmed, true);
  assert.equal(a.unlockDate, OPEN_DAY);
  assert.equal(a.released, false);
  assert.equal(a.productName, INTENSIVO_NAME);
  assert.equal(a.email, "zz-60d-et6-1@local.test");
  assert.equal(b.released, true);
  assert.equal(b.extendedUntil, "2027-05-10");
  assert.deepEqual((await loadMedhelp60Enrollments(db.client(), { userId: U(2) })).map((r) => r.userId), [U(2)]);
  assert.deepEqual(await loadMedhelp60Enrollments(db.client(), { userId: U(3) }), [], "a 'completo' student is not a 60D enrollment");
  assert.deepEqual(db.log, [], "the loader only reads");
});

test("loader: reads past PostgREST's 1000-row cap and chunks the id lists", async () => {
  const students: Student[] = Array.from({ length: 1205 }, (_, i) => ({ n: i + 1 }));
  const db = world({ students });
  const rows = await loadMedhelp60Enrollments(db.client());
  assert.equal(rows.length, 1205);
  assert.equal(new Set(rows.map((r) => r.userId)).size, 1205);
  assert.ok(rows.every((r) => r.email && r.unlockDate === OPEN_DAY));
});

test("another-enrollment check (decision 3): only an open enrollment of the SAME edition counts; any doubt answers true", async () => {
  const db = new FakeDb();
  db.seed("user_cohort_memberships", [
    { user_id: U(1), cohort_id: 11, access_level: "medhelp_60d" },
    { user_id: U(2), cohort_id: 11, access_level: "medhelp_60d" },
    { user_id: U(2), cohort_id: 12, access_level: "completo" }, // another edition, open
    { user_id: U(3), cohort_id: 11, access_level: "medhelp_60d" },
    { user_id: U(3), cohort_id: 13, access_level: "completo" },
    // theoretical (the primary key user_id + cohort_id forbids it in the database): a full enrollment of the SAME edition
    { user_id: U(4), cohort_id: 11, access_level: "medhelp_60d" },
    { user_id: U(4), cohort_id: 11, access_level: "completo" },
  ]);
  db.rpcHandlers["membership_level_is_open"] = (a) => a.p_cohort_id === 12 || (a.p_cohort_id === 11 && a.p_access_level === "completo");
  const check = otherOpenEnrollmentChecker(db.client());
  assert.equal(await check(U(1), 11), false, "no other enrollment");
  assert.equal(await check(U(2), 11), false, "an open enrollment of ANOTHER edition does not keep this edition's MedHelp 60D: the warnings go out");
  assert.equal(await check(U(3), 11), false, "the other one is closed");
  assert.equal(await check(U(4), 11), true, "an open enrollment of the same edition keeps its MedHelp 60D");
  const noRpc = new FakeDb().seed("user_cohort_memberships", [
    { user_id: U(4), cohort_id: 11, access_level: "medhelp_60d" },
    { user_id: U(4), cohort_id: 11, access_level: "completo" },
  ]);
  assert.equal(await otherOpenEnrollmentChecker(noRpc.client())(U(4), 11), true, "the rule cannot be read → never say 'ended'");
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 5. The daily run, end to end (real runner, in-memory database, the cron's sender stand-in)
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

const presaleRow = (n: number, key = `${OPEN_DAY}|official`, kind: string = KINDS.presale, seq = 1): Row => ({
  user_id: U(n),
  kind,
  context_id: openingNoticeContext(COHORT, seq, key),
});

test("release: ONE e-mail on the opening day, none the day before, none on a re-run, none the day after", async () => {
  const db = world({ students: [{ n: 1 }] });
  db.rows("email_log").push(presaleRow(1));
  const h = harness(db);
  await h.run("2027-02-23");
  assert.deepEqual(h.kinds(), [], "before the opening");
  const r = await h.run(OPEN_DAY);
  assert.deepEqual(h.kinds(), ["0001:60d-ind-release"]);
  assert.equal(r.sent, 1);
  assert.equal(h.sent[0].contextId, String(COHORT));
  assert.match(h.sent[0].subject, /já estão disponíveis/);
  assert.match(text(h.sent[0].html), /Olá, Aluno/);
  assert.match(text(h.sent[0].html), /Seu acesso vai até 25 de abril de 2027\./);
  assert.equal(h.sent[0].to, "zz-60d-et6-1@local.test");
  assert.deepEqual(h.bells.map((b) => `${b.kind}|${b.href}`), ["60d-ind-release|/app/medhelp-60d"]);
  await h.run(OPEN_DAY); // the cron ran twice the same day
  await h.run("2027-02-25");
  await h.run("2027-03-20");
  assert.equal(h.sent.length, 1, "never a second release e-mail");
  assert.equal(h.bells.length, 1);
  assert.equal(db.rows("email_log").filter((r) => r.kind === KINDS.release).length, 1);
});

test("release: a missed cron day is caught up; a student who bought before the opening without a recorded notice still gets it", async () => {
  const db = world({ students: [{ n: 1, joined: "2027-01-15T12:00:00Z" }] }); // no notice row at all
  const h = harness(db);
  await h.run("2027-02-23");
  assert.equal(db.rows("email_log").length, 1, "a silent baseline was recorded (no e-mail)");
  assert.equal(h.sent.length, 0);
  await h.run("2027-02-26"); // the cron missed the 24th and the 25th
  assert.deepEqual(h.kinds(), ["0001:60d-ind-release"]);
});

test("a repeated payment confirmation / webhook adds nothing: the second confirmation is deduplicated on the e-mail log", async () => {
  const db = world({ students: [{ n: 1 }] });
  const sent: string[] = [];
  const send = async (o: { kind: string }) => {
    sent.push(o.kind);
    return { ok: true };
  };
  const a = await sendMedhelp60Confirmation(db.client(), { userId: U(1), cohortId: COHORT, to: "zz-60d-et6-1@local.test", name: "Maria Silva", recordOpening: true, todayKey: "2026-12-10", send });
  const b = await sendMedhelp60Confirmation(db.client(), { userId: U(1), cohortId: COHORT, to: "zz-60d-et6-1@local.test", name: "Maria Silva", recordOpening: true, todayKey: "2026-12-10", send });
  assert.equal(a.ok && b.ok, true);
  assert.equal(db.rows("email_log").length, 1, "the opening notice is recorded once (23505 ignored)");
  // the finalizer's own claim (kind 'purchase', context = order id) is what stops the second send in production: pinned below
  assert.deepEqual(sent, [KINDS.presale, KINDS.presale]);
});

test("post-opening purchase: no release e-mail, no baseline row, no bell — the confirmation was the notice", async () => {
  const db = world({ students: [{ n: 1, joined: "2027-03-01T12:00:00Z" }, { n: 2, joined: "2027-03-02T12:00:00Z" }] });
  const h = harness(db);
  for (const day of ["2027-03-01", "2027-03-02", "2027-03-15", "2027-04-01"]) await h.run(day);
  assert.deepEqual(h.kinds(), []);
  assert.deepEqual(h.bells, []);
  assert.equal(db.rows("email_log").length, 0, "nothing written for a student whose module is open");
});

test("postponement, step by step: a waiting student is told, a released student is told NOTHING, a new buyer waits for the new date", async () => {
  // S1 and S2 bought in the pre-sale and are released on the opening day; S3 buys AFTER the opening (01/03).
  const db = world({ students: [{ n: 1 }, { n: 2, joined: "2026-12-12T15:00:00Z" }] });
  db.rows("email_log").push(presaleRow(1), presaleRow(2));
  const h = harness(db);
  await h.run("2027-02-10");
  assert.deepEqual(h.kinds(), [], "nothing changed yet");
  await h.run(OPEN_DAY);
  assert.deepEqual(h.kinds().sort(), ["0001:60d-ind-release", "0002:60d-ind-release"]);
  db.seed("profiles", [{ id: U(3), email: "zz-60d-et6-3@local.test", display_name: "Terceiro Aluno" }]);
  db.seed("user_cohort_memberships", [{ user_id: U(3), cohort_id: COHORT, access_level: "medhelp_60d", joined_at: "2027-03-01T12:00:00Z", access_extended_until: null, product_id: PRODUCT }]);
  await h.run("2027-03-02");
  assert.equal(h.sent.length, 2, "the post-opening buyer gets no release e-mail (their confirmation was the notice)");

  // Karina's board postpones the exam: the opening moves to 21/04 (a future day). The database records a release for everyone
  // who already had access (module_access_releases): S1, S2 and S3 all had it.
  db.seed("module_access_releases", [
    { user_id: U(1), cohort_id: COHORT, content_module_id: 1 },
    { user_id: U(2), cohort_id: COHORT, content_module_id: 1 },
    { user_id: U(3), cohort_id: COHORT, content_module_id: 1 },
  ]);
  const cohort = db.find("cohorts", { id: COHORT })[0];
  cohort.test_date = "2027-06-20";
  db.find("cohort_module_access", { cohort_id: COHORT })[0].unlock_date = "2027-04-21";
  const before = h.sent.length;
  await h.run("2027-03-05");
  await h.run("2027-03-06");
  await h.run("2027-04-21");
  assert.equal(h.sent.length, before, "released students: no 'postponed', no 'blocked', no second 'available'");

  // A NEW buyer after the postponement waits for the new date, then is released once.
  db.seed("profiles", [{ id: U(9), email: "zz-60d-et6-9@local.test", display_name: "Nova Aluna" }]);
  db.seed("user_cohort_memberships", [{ user_id: U(9), cohort_id: COHORT, access_level: "medhelp_60d", joined_at: "2027-03-08T12:00:00Z", access_extended_until: null, product_id: PRODUCT }]);
  const p = purchaseEmail((await loadMedhelp60Enrollments(db.client(), { userId: U(9) }))[0], "Nova", "2027-03-08");
  assert.equal(p.kind, KINDS.presale);
  assert.equal(p.vars.openingDate, "21 de abril de 2027");
  db.rows("email_log").push(presaleRow(9, "2027-04-21|official"));
  await h.run("2027-04-20");
  assert.equal(h.sent.length, before, "still waiting");
  await h.run("2027-04-21");
  await h.run("2027-04-21");
  await h.run("2027-04-22");
  assert.deepEqual(h.kinds().slice(before), ["0009:60d-ind-release"], "released once, at the new date");
});

test("postponement for a WAITING student: told once per real change (official → official → to be confirmed → official)", async () => {
  const db = world({ students: [{ n: 1 }] });
  db.rows("email_log").push(presaleRow(1));
  const h = harness(db);
  const cohort = db.find("cohorts", { id: COHORT })[0];
  const access = db.find("cohort_module_access", { cohort_id: COHORT })[0];

  await h.run("2027-01-10");
  assert.equal(h.sent.length, 0);

  cohort.test_date = "2027-06-20";
  access.unlock_date = "2027-04-21"; // postponed, still official
  await h.run("2027-01-11");
  await h.run("2027-01-11");
  await h.run("2027-01-12");
  assert.deepEqual(h.kinds(), ["0001:60d-ind-opening-update"], "told once");
  assert.match(text(h.sent[0].html), /liberados automaticamente em 21 de abril de 2027/);
  assert.match(h.sent[0].contextId, /^11:2:2027-04-21\|official$/);

  cohort.date_confirmed = false; // the board withdraws the date
  access.unlock_date = "2027-05-01";
  await h.run("2027-01-13");
  assert.deepEqual(h.kinds(), ["0001:60d-ind-opening-update", "0001:60d-ind-opening-tbc"]);
  assert.doesNotMatch(text(h.sent[1].html), DATE_RE, "no date while unconfirmed");

  access.unlock_date = "2027-05-03"; // the forecast moves: not news
  await h.run("2027-01-14");
  assert.equal(h.sent.length, 2);

  cohort.date_confirmed = true; // confirmed again
  cohort.test_date = "2027-07-02";
  access.unlock_date = "2027-05-03";
  await h.run("2027-01-15");
  await h.run("2027-01-15");
  assert.deepEqual(h.kinds().slice(2), ["0001:60d-ind-opening-update"]);
  assert.match(text(h.sent[2].html), /3 de maio de 2027/);
  assert.deepEqual(h.bells.map((b) => b.kind), ["60d-ind-opening", "60d-ind-opening", "60d-ind-opening"]);
  // and the opening arrives: still ONE release
  await h.run("2027-05-03");
  await h.run("2027-05-03");
  assert.equal(h.sent.filter((s) => s.kind === KINDS.release).length, 1);
});

test("a student with no record of what they were told gets a SILENT baseline, never a spurious e-mail", async () => {
  const db = world({ students: [{ n: 1 }, { n: 2 }] });
  const h = harness(db);
  const r = await h.run("2027-01-10");
  assert.equal(r.baselines, 2);
  assert.equal(r.sent, 0);
  assert.deepEqual(logRows(db).sort(), [`${OPENING_BASELINE_KIND}|11:1:${OPEN_DAY}|official`, `${OPENING_BASELINE_KIND}|11:1:${OPEN_DAY}|official`]);
  await h.run("2027-01-11");
  assert.equal(db.rows("email_log").length, 2, "the baseline is written once");
  // a later change IS told
  db.find("cohort_module_access", { cohort_id: COHORT })[0].unlock_date = "2027-03-01";
  await h.run("2027-01-12");
  assert.deepEqual(h.kinds().sort(), ["0001:60d-ind-opening-update", "0002:60d-ind-opening-update"]);
});

test("end of access: warning 7 days before, nothing on the exam day, 'ended' the day after — each once", async () => {
  const db = world({ students: [{ n: 1, joined: "2026-12-10T15:00:00Z" }] });
  db.rows("email_log").push(presaleRow(1), { user_id: U(1), kind: KINDS.release, context_id: String(COHORT) });
  const h = harness(db);
  await h.run("2027-04-17");
  assert.equal(h.sent.length, 0, "8 days before");
  await h.run("2027-04-18");
  await h.run("2027-04-18");
  assert.deepEqual(h.kinds(), ["0001:60d-ind-access-warning"]);
  assert.match(text(h.sent[0].html), /vai até 25 de abril de 2027, inclusive/);
  assert.equal(h.sent[0].contextId, `${COHORT}:${EXAM_DAY}`);
  await h.run("2027-04-24");
  await h.run(EXAM_DAY);
  assert.equal(h.sent.length, 1, "the exam day itself is still access: no 'ended'");
  await h.run("2027-04-26");
  await h.run("2027-04-26");
  await h.run("2027-04-27");
  assert.deepEqual(h.kinds(), ["0001:60d-ind-access-warning", "0001:60d-ind-access-ended"]);
  assert.deepEqual(h.bells.map((b) => `${b.kind}|${b.href}`), ["60d-ind-access-warning|/app/medhelp-60d", "60d-ind-access-ended|/app/acesso-encerrado"]);
  await h.run("2027-08-01");
  assert.equal(h.sent.length, 2);
});

test("end of access with an extension: the warning and the 'ended' follow the new last day, never the old one", async () => {
  const db = world({ students: [{ n: 1, extended: "2027-05-10" }] });
  db.rows("email_log").push(presaleRow(1), { user_id: U(1), kind: KINDS.release, context_id: String(COHORT) });
  const h = harness(db);
  await h.run("2027-04-18"); // 7 days before the OLD end: the extension is in force, so nothing
  await h.run("2027-04-26"); // the day after the exam: the access is still valid
  assert.equal(h.sent.length, 0);
  await h.run("2027-05-03");
  assert.deepEqual(h.kinds(), ["0001:60d-ind-access-warning"]);
  assert.match(text(h.sent[0].html), /vai até 10 de maio de 2027, inclusive/);
  await h.run("2027-05-10");
  assert.equal(h.sent.length, 1);
  await h.run("2027-05-11");
  assert.deepEqual(h.kinds().slice(1), ["0001:60d-ind-access-ended"]);

  // the administrator extends AGAIN after the warning: a new last day, a new warning
  db.find("user_cohort_memberships", { user_id: U(1) })[0].access_extended_until = "2027-06-10";
  await h.run("2027-06-03");
  assert.equal(h.sent.filter((s) => s.kind === KINDS.accessWarning).length, 2);
  assert.match(text(h.sent[h.sent.length - 1].html), /10 de junho de 2027/);
});

test("end of access, no official exam date (decision 1): no warning and no 'ended' — the old day is not an end", async () => {
  const db = world({ confirmed: false, students: [{ n: 1, released: true }] });
  db.rows("email_log").push(presaleRow(1, "tbc"), { user_id: U(1), kind: KINDS.release, context_id: String(COHORT) });
  const h = harness(db);
  await h.run("2027-04-18");
  await h.run("2027-04-26");
  await h.run("2027-05-30");
  assert.equal(h.sent.length, 0, "nothing announced on a day that stopped being valid");
  assert.deepEqual(h.bells, []);
});

test("end of access: another enrollment keeping this edition's MedHelp 60D open → nothing is said (what they use is not ending)", async () => {
  const db = world({ students: [{ n: 1 }] });
  db.rows("email_log").push(presaleRow(1), { user_id: U(1), kind: KINDS.release, context_id: String(COHORT) });
  const h = harness(db, { hasOtherOpenEnrollment: async () => true });
  await h.run("2027-04-18");
  await h.run("2027-04-26");
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.bells, []);
});

test("regular, Revalida Plus and no-level students are never read, e-mailed, logged or notified", async () => {
  const db = world({
    students: [
      { n: 1 },
      { n: 2, level: "completo", joined: "2026-12-10T15:00:00Z" }, // regular, same edition
      { n: 3, level: "completo", product: 9 }, // Revalida Plus first edition
      { n: 4, level: "completo", cohort: 12 }, // Plus passed to the next edition
      { n: 5, level: null }, // no access level: no enrollment
    ],
    extraCohorts: [{ id: 12, name: "Revalida 2027.2", test_date: "2027-10-10", date_confirmed: true }],
  });
  db.rows("email_log").push(presaleRow(1));
  const h = harness(db);
  for (const day of ["2027-02-10", OPEN_DAY, "2027-04-18", "2027-04-26", "2027-10-03", "2027-10-11"]) await h.run(day);
  assert.ok(h.sent.every((s) => s.userId === U(1)), "only the 60D-only student received anything");
  for (const n of [2, 3, 4, 5]) {
    assert.deepEqual(logRows(db, n), [], `student ${n}: no email_log row`);
    assert.ok(!h.bells.some((b) => b.userId === U(n)), `student ${n}: no bell`);
  }
  // the runner writes nothing outside the e-mail log, for anyone
  assert.deepEqual(db.log.filter((w) => w.table !== "email_log"), [], "no write outside the e-mail log");
});

test("one student's failure never stops the others; an unreadable log sends nothing at all", async () => {
  const db = world({ students: [{ n: 1 }, { n: 2 }, { n: 3 }] });
  db.rows("email_log").push(presaleRow(1), presaleRow(2), presaleRow(3));
  const h = harness(db);
  const r = await h.run(OPEN_DAY, {
    send: async (o) => {
      if (o.userId === U(2)) throw new Error("simulated send failure");
      await h.send(o);
    },
  });
  assert.equal(r.errors, 1);
  assert.deepEqual(h.kinds().sort(), ["0001:60d-ind-release", "0003:60d-ind-release"]);
  assert.ok(h.lines.some((l) => /ERROR \[60d-independente → zz-60d-et6-2@local\.test\] — simulated send failure/.test(l)));
  // the failed student keeps NO release row, so the next run tries again
  assert.ok(!logRows(db, 2).some((l) => l.startsWith(KINDS.release)));
  await h.run(OPEN_DAY);
  assert.deepEqual(h.kinds().sort(), ["0001:60d-ind-release", "0002:60d-ind-release", "0003:60d-ind-release"]);

  // an e-mail log that cannot be read: "not told yet" is never assumed
  const db2 = world({ students: [{ n: 1 }] });
  const sent: string[] = [];
  const client = db2.client();
  const broken = {
    ...client,
    from: (t: string) => (t === "email_log" ? { select: () => ({ in: () => ({ in: () => ({ range: async () => ({ data: null, error: { message: "boom" } }) }) }) }) } : client.from(t)),
  };
  const lines: string[] = [];
  const out = await runMedhelp60Lifecycle({
    db: broken,
    todayKey: OPEN_DAY,
    settings: DEFAULT_EMAIL_SETTINGS,
    templates: EMAIL_TEMPLATE_DEFAULTS,
    send: async (o) => void sent.push(o.kind),
    notify: async () => {},
    log: (l) => lines.push(l),
    hasOtherOpenEnrollment: async () => false,
  });
  assert.equal(out.errors, 1);
  assert.deepEqual(sent, []);
  assert.ok(lines.some((l) => /email_log read failed/.test(l)));
});

test("a failed enrollment read sends nothing and reports the error", async () => {
  const db = world({ students: [{ n: 1 }] });
  const client = db.client();
  const lines: string[] = [];
  const sent: string[] = [];
  const out = await runMedhelp60Lifecycle({
    db: { ...client, from: (t: string) => (t === "user_cohort_memberships" ? { select: () => ({ eq: () => ({ order: () => ({ order: () => ({ range: async () => ({ data: null, error: { message: "down" } }) }) }) }) }) } : client.from(t)) },
    todayKey: OPEN_DAY,
    settings: DEFAULT_EMAIL_SETTINGS,
    templates: EMAIL_TEMPLATE_DEFAULTS,
    send: async (o) => void sent.push(o.kind),
    notify: async () => {},
    log: (l) => lines.push(l),
    hasOtherOpenEnrollment: async () => false,
  });
  assert.equal(out.errors, 1);
  assert.deepEqual(sent, []);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 6. The purchase confirmation and the admin resend
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("confirmation: pre-sale records the opening told; immediate access records nothing; a failed send records nothing", async () => {
  const mk = () => world({ students: [{ n: 1 }] });
  const ok = async () => ({ ok: true });
  const called: { kind: string; vars: Record<string, string> }[] = [];
  const rec = async (o: { kind: string; vars: Record<string, string> }) => {
    called.push(o);
    return { ok: true };
  };

  let db = mk();
  const pre = await sendMedhelp60Confirmation(db.client(), { userId: U(1), cohortId: COHORT, to: "a@local.test", name: "Maria Souza", recordOpening: true, todayKey: "2026-12-10", send: rec });
  assert.equal(pre.kind, KINDS.presale);
  assert.equal(called[0].vars.displayName, "Maria", "first name");
  assert.equal(called[0].vars.openingDate, "24 de fevereiro de 2027");
  assert.deepEqual(logRows(db), [`${KINDS.presale}|11:1:${OPEN_DAY}|official`]);

  db = mk();
  const post = await sendMedhelp60Confirmation(db.client(), { userId: U(1), cohortId: COHORT, to: "a@local.test", name: "", recordOpening: true, todayKey: "2027-03-01", send: ok });
  assert.equal(post.kind, KINDS.open);
  assert.deepEqual(logRows(db), []);

  db = mk();
  const failed = await sendMedhelp60Confirmation(db.client(), { userId: U(1), cohortId: COHORT, to: "a@local.test", name: "M", recordOpening: true, todayKey: "2026-12-10", send: async () => ({ ok: false, reason: "no_api_key" }) });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "no_api_key");
  assert.deepEqual(logRows(db), [], "nothing recorded for an e-mail that did not go");

  db = mk();
  await sendMedhelp60Confirmation(db.client(), { userId: U(1), cohortId: COHORT, to: "a@local.test", name: "M", recordOpening: false, todayKey: "2026-12-10", send: ok });
  assert.deepEqual(logRows(db), [], "the admin resend records nothing");

  db = mk();
  const tbc = await sendMedhelp60Confirmation(world({ confirmed: false, students: [{ n: 1 }] }).client(), { userId: U(1), cohortId: COHORT, to: "a@local.test", name: "M", recordOpening: true, todayKey: "2026-12-10", send: ok });
  assert.equal(tbc.kind, KINDS.presaleTbc);

  const noSuch = await sendMedhelp60Confirmation(world({ students: [{ n: 1, level: "completo" }] }).client(), { userId: U(1), cohortId: COHORT, to: "a@local.test", name: "M", recordOpening: true, send: ok });
  assert.deepEqual(noSuch, { ok: false, reason: "not_a_60d_enrollment" }, "a regular student's purchase never reaches the 60D path");
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 7. Regular and Revalida Plus: nothing changed (golden masters of the base commit + source pins)
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("regular / Plus e-mail texts: the 44 existing templates and the 52 sample values are byte-identical to the base commit (0a80b04)", () => {
  const defaults = Object.entries(EMAIL_TEMPLATE_DEFAULTS)
    .filter(([k]) => !k.startsWith("60d-ind-"))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  assert.equal(defaults.length, 44);
  assert.equal(sha(defaults), "38a4e5ce9fab133533d9e7633cca46c674ed7d93df70bceb8757b1dbb6ee8f70");
  const samples = Object.entries(SAMPLE_VARS).filter(([k]) => !NEW_SAMPLE_KEYS.includes(k));
  assert.equal(samples.length, 52);
  assert.equal(sha(samples), "d7fbca30e29cc185c99735898a72a4a708c910c2cac12df88f8c1b154ec5fc32");
  // the only additions to the shared sample values are the three the 60D templates need
  assert.deepEqual(Object.keys(SAMPLE_VARS).filter((k) => NEW_SAMPLE_KEYS.includes(k)).sort(), [...NEW_SAMPLE_KEYS].sort());
});

test("regular / Plus purchase e-mail: finalizePaidOrder keeps the SAME call for every order that is not a MedHelp 60D", () => {
  const f = src("lib", "pagbank", "finalize.ts");
  const branch = f.slice(f.indexOf("const sendPromise ="), f.indexOf("const sendResult = await sendPromise"));
  // the 60D path is reached ONLY by the product kind
  assert.match(branch, /orderKind === "medhelp_60d"\s*\?\s*import\("@\/lib\/medhelp60\/emails-server"\)/);
  // everything else: the very call it always made, with the same arguments
  assert.match(
    branch,
    /:\s*sendPurchaseConfirmation\(\{\s*to: profile\.email as string,\s*name: \(profile\.display_name as string \| null\) \?\? "",\s*cohortName: boughtName,\s*\}\);/,
  );
  // the claim, the failure release and the order of the steps are untouched
  assert.match(f, /\.insert\(\{ user_id: userId, kind: "purchase", context_id: orderId \}\)/);
  assert.match(f, /\.eq\("kind", "purchase"\)\s*\.eq\("context_id", orderId\)/);
  assert.ok(f.indexOf('kind: "purchase", context_id: orderId') < f.indexOf("const sendPromise ="), "claim first, send second");
  assert.ok(f.indexOf("const sendPromise =") < f.indexOf("Purchase email not sent:"), "a failed 60D send releases the claim too");
  // the 60D module is loaded lazily (never for a regular order)
  assert.doesNotMatch(f.slice(0, f.indexOf("export function plusEditions")), /emails-server/);
});

test("admin 'resend welcome': a 60D-only enrollment gets its own confirmation; every other student gets exactly the old call", () => {
  const a = src("actions", "admin.ts");
  const fn = a.slice(a.indexOf("export async function resendWelcomeEmail"), a.indexOf("\nexport async function ", a.indexOf("export async function resendWelcomeEmail") + 10));
  assert.match(fn, /level === "medhelp_60d" && cohortId != null/);
  assert.match(fn, /recordOpening: false/);
  assert.match(
    fn,
    /:\s*await sendPurchaseConfirmation\(\{\s*to: profile\.email as string,\s*name: \(profile\.display_name as string \| null\) \?\? "",\s*cohortName,\s*\}\);/,
  );
  assert.match(fn, /\.eq\("access_level"|select\("access_level"\)/);
});

test("lifecycle cron: the regular steps keep their recipients; the 60D-only step is separate and reads only 'medhelp_60d'", () => {
  const c = src("app", "api", "cron", "lifecycle-notifications", "route.ts");
  // the five existing templates are still loaded first, in the same order
  assert.match(c, /"60d-unlock",\s*"expiry-warning-7d",\s*"expiry-notice",\s*"weekly-summary",\s*"daily-plan",\s*\/\/[^\n]*\n\s*\.\.\.MEDHELP60_EMAIL_KIND_LIST,/);
  // step 1 (the regular "60d-unlock"): every member EXCEPT the 60D-only ones — a NULL level stays, as before
  assert.match(c, /if \(opts\.exclude60dOnly\) query = query\.or\("access_level\.is\.null,access_level\.neq\.medhelp_60d"\);/);
  const unlock = c.slice(c.indexOf("[1/8] 60D unlock"), c.indexOf("[2/8]"));
  assert.match(unlock, /getCohortMembers\(cohort\.id, \{ exclude60dOnly: true \}\)/);
  // steps 2–3 (expiry) keep their filters; steps 4–8 still read only 'completo' students
  assert.equal((c.match(/excludeRollingOver: true, completoOnly: true/g) ?? []).length, 2);
  assert.match(c.slice(c.indexOf("async function getActiveStudents")), /\.eq\("access_level", "completo"\)/);
  // the 60D step sits between step 3 and step 4 and gets the cron's OWN sender and bell
  const i3b = c.indexOf("push(`\\n[3b/8]");
  assert.ok(c.indexOf("push(`\\n[3/8]") < i3b && i3b < c.indexOf("push(`\\n[4/8]"), "between step 3 and step 4");
  const step = c.slice(i3b, c.indexOf("push(`\\n[4/8]"));
  assert.match(step, /send: sendOne,\s*notify: insertNotification,/);
  assert.match(step, /hasOtherOpenEnrollment: otherOpenEnrollmentChecker\(supabase\)/);
  // the runner and its readers address ONLY the 60D-only level
  const srv = code("lib", "medhelp60", "emails-server.ts");
  assert.match(srv, /\.eq\("access_level", "medhelp_60d"\)/);
  assert.doesNotMatch(srv, /"completo"/);
  // the cron's own mechanics (reserve → send → release on failure) were not touched
  for (const keep of [
    "async function reserveEmailLog(",
    "async function rollbackAndFail(",
    'await supabase.from("email_log").delete().eq("id", logId);',
    "if (error?.code === \"23505\") return null;",
    "const bellKind = `bell-${opts.kind}`;",
  ]) assert.ok(c.includes(keep), keep);
});

test("the pure module has no server imports; the server module takes the client as an argument and never imports the cron", () => {
  const pure = src("lib", "medhelp60", "emails.ts");
  const imports = [...pure.matchAll(/^import .* from "([^"]+)";/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["@/lib/access/intensivo", "@/lib/br-date", "@/lib/catalog/medhelp60-moment"]);
  const server = code("lib", "medhelp60", "emails-server.ts");
  assert.doesNotMatch(server, /server-only|createAdminClient|createClient|process\.env|RESEND/);
  assert.doesNotMatch(server, /from "@\/lib\/email"/, "the sender is loaded lazily, only for the confirmation");
});

test("this suite sends nothing: it never imports the real sender, and every sender in it is a stand-in", () => {
  const me = readFileSync(path.join(process.cwd(), "tests", "medhelp60-independente-etapa6.test.ts"), "utf8");
  const imports = [...me.matchAll(/^import [\s\S]*? from "([^"]+)";/gm)].map((m) => m[1]);
  assert.ok(!imports.includes("@/lib/email"), "lib/email (Resend) is never imported");
  assert.ok(!imports.includes("resend"));
});
