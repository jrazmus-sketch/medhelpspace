// MedHelp 60D independente — ETAPA 6 (e-mails automáticos): proof on a TEST database, inside ONE transaction that is ALWAYS
// rolled back.
//
//   node scripts/60d-etapa6-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa6-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29). The script refuses any host that is not
// 127.0.0.1 / localhost. It needs the Etapa 1 patch and schema-patch-60d-etapa6-emails.sql already applied (it applies none).
//
// NO E-MAIL IS EVER SENT. RESEND_API_KEY is deleted from the environment before anything loads, every recipient is
// zz-60d-et6-*@cenario.test, and the senders handed to the code are stand-ins that only record. The e-mail HTML is rendered
// for real, from the templates in the DATABASE (email_templates), exactly as the cron does.
//
// What runs for real: the pure rules (app/src/lib/medhelp60/emails.ts), the runner and the readers
// (emails-server.ts: loadMedhelp60Enrollments, runMedhelp60Lifecycle, sendMedhelp60Confirmation, otherOpenEnrollmentChecker),
// the renderer (email-render.ts), and the database: its tables and keys (email_log UNIQUE (user_id, kind, context_id),
// user_notifications), its triggers (the exam date moves the unlock date; an arrived unlock date moved into the future records
// a release), its own access answer viewer_access() as the student, and membership_level_is_open(). The Supabase client the
// code expects is a thin adapter over this transaction (PostgREST only sees committed rows, and nothing here is committed).
//
// A. The eight templates in the database equal the code defaults; every one renders.
// B. Purchase: pre-sale with the official date, pre-sale with the date to be confirmed, after the opening; a repeated payment
//    confirmation does not duplicate anything; a regular student never reaches the 60D path.
// C. The release: once, on the opening day; never on a re-run; never for a post-opening buyer.
// D. Date change: a waiting student is told (official → official → to be confirmed → official); after a postponement a student
//    who already had access is told NOTHING (the database's release record holds his access) and a new buyer waits.
// E. End of access: the 7-day warning, the exam day inclusive, "ended" the day after, an administrative extension, another valid
//    enrollment. Every decision is compared with the database's own answer.
// F. Preservation: regular, Revalida Plus and no-level students get nothing and change nothing; the regular "60d-unlock" step
//    keeps every one of its recipients.
// Everything is rolled back at the end.

delete process.env.RESEND_API_KEY;

const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
// `postgres` lives in the main checkout's node_modules; a sibling worktree (…/mhs-wt/<name>) reaches it from there.
const postgres = require(require.resolve("postgres", { paths: [__dirname, root, path.join(root, "..", "..", "medhelpspace")] }));

const args = process.argv.slice(2);
const i = args.indexOf("--db");
const DEFAULT_URL = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const url = i >= 0 ? args[i + 1] : DEFAULT_URL;
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) {
  console.error(`Refused: ${host} is not a local test database. This script never runs on production.`);
  process.exit(2);
}

class Rollback extends Error {}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

/** A thin stand-in for the supabase-js client over ONE transaction: the few query shapes the Etapa 6 code uses. */
function makeDb(tx) {
  const q = (id) => '"' + String(id).replace(/"/g, '""') + '"';
  class Builder {
    constructor(table) {
      this.table = table;
      this.op = "select";
      this.where = [];
      this.params = [];
      this.orderBy = [];
      this.span = null;
      this.row = null;
    }
    select() { return this; }
    eq(c, v) { this.params.push(String(v)); this.where.push(`${q(c)}::text = $${this.params.length}`); return this; }
    neq(c, v) { this.params.push(String(v)); this.where.push(`${q(c)}::text <> $${this.params.length}`); return this; }
    in(c, vs) {
      if (vs.length === 0) { this.where.push("false"); return this; }
      const ph = vs.map((v) => { this.params.push(String(v)); return `$${this.params.length}`; });
      this.where.push(`${q(c)}::text in (${ph.join(",")})`);
      return this;
    }
    order(c) { this.orderBy.push(q(c)); return this; }
    range(a, b) { this.span = [a, b]; return this; }
    insert(row) { this.op = "insert"; this.row = row; return this; }
    then(res, rej) { return this.run().then(res, rej); }
    async run() {
      try {
        if (this.op === "insert") {
          const cols = Object.keys(this.row);
          const r = await tx.unsafe(
            `insert into ${q(this.table)} (${cols.map(q).join(",")}) values (${cols.map((_, k) => "$" + (k + 1)).join(",")}) on conflict do nothing returning 1 as x`,
            cols.map((c) => this.row[c]),
          );
          // a UNIQUE conflict = PostgREST's 23505 (the "already sent" answer every e-mail guard looks for)
          return r.length ? { data: null, error: null } : { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        }
        let sql = `select to_jsonb(t) j from ${q(this.table)} t`;
        if (this.where.length) sql += ` where ${this.where.join(" and ")}`;
        if (this.orderBy.length) sql += ` order by ${this.orderBy.join(", ")}`;
        if (this.span) sql += ` limit ${this.span[1] - this.span[0] + 1} offset ${this.span[0]}`;
        const rows = await tx.unsafe(sql, this.params);
        return { data: rows.map((r) => r.j), error: null };
      } catch (e) {
        return { data: null, error: { code: e.code, message: e.message } };
      }
    }
  }
  return {
    from: (t) => new Builder(t),
    rpc: async (name, a) => {
      const keys = Object.keys(a);
      const r = await tx.unsafe(`select public.${q(name)}(${keys.map((k, n) => `${k} => $${n + 1}`).join(", ")}) v`, keys.map((k) => a[k]));
      return { data: r[0].v, error: null };
    },
  };
}

(async () => {
  // The app's own TypeScript, loaded as it ships (the alias hook resolves "@/…" and extensionless imports).
  await import(pathToFileURL(path.join(root, "app", "tests", "helpers", "alias-hook.mjs")).href);
  const load = (rel) => import(pathToFileURL(path.join(root, "app", "src", rel)).href);
  const E = await load("lib/medhelp60/emails.ts");
  const S = await load("lib/medhelp60/emails-server.ts");
  const R = await load("lib/email-render.ts");
  const I = await load("lib/access/intensivo.ts");

  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const db = makeDb(tx);
      const [{ today }] = await tx`select br_today()::text today`;
      const addDays = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
      const K = E.MEDHELP60_EMAIL_KINDS;
      const text = (html) => html.replace(/<\/?(strong|em|b|i|a|span)\b[^>]*>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const DATE_RE = /\d{1,2} de (janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)/i;

      // ── prerequisites ───────────────────────────────────────────────────
      const hasEtapa1 = (await tx`select to_regprocedure('public.membership_level_is_open(text,smallint,smallint,smallint,date)') is not null v`)[0].v;
      const rowsDb = await tx`select * from email_templates where kind like '60d-ind-%' order by sort_order`;
      if (!hasEtapa1) throw new Error("Etapa 1 patch is not applied on this database (membership_level_is_open missing)");
      check("prerequisites: Etapa 1 is in the database and the Etapa 6 seed is applied (8 templates); this script applies nothing", rowsDb.length === 8, `${rowsDb.length} rows`);

      // ── A. the templates in the database ────────────────────────────────
      const templates = {};
      for (const r of rowsDb) {
        templates[r.kind] = {
          kind: r.kind, name: r.name, description: r.description, subject: r.subject, kicker: r.kicker, headline: r.headline,
          body_html: r.body_html, cta_label: r.cta_label, cta_href: r.cta_href,
          variables: Array.isArray(r.variables) ? r.variables : [], active: r.active !== false, sort_order: r.sort_order,
        };
      }
      const diff = [];
      for (const k of E.MEDHELP60_EMAIL_KIND_LIST) {
        const d = R.EMAIL_TEMPLATE_DEFAULTS[k];
        const t = templates[k];
        if (!t) { diff.push(`${k}: missing`); continue; }
        for (const f of ["name", "description", "subject", "kicker", "headline", "body_html", "cta_label", "cta_href", "active", "sort_order"]) {
          if (d[f] !== t[f]) diff.push(`${k}.${f}`);
        }
        if (JSON.stringify(d.variables) !== JSON.stringify(t.variables)) diff.push(`${k}.variables`);
      }
      check("A. the eight templates in the DATABASE are field-for-field the code defaults (the seed generated from them)", diff.length === 0, diff.join(", "));
      check("A. the seed holds no edited row: every template is untouched (updated_by empty) and active",
        (await tx`select count(*)::int n from email_templates where kind like '60d-ind-%' and (updated_by is not null or active is not true)`)[0].n === 0);
      const settingsRow = (await tx`select from_address, app_url, company_name, cnpj, contact_email, address, footer_note from email_settings where id = 1`)[0];
      const settings = settingsRow ?? R.DEFAULT_EMAIL_SETTINGS;
      const sample = {};
      let bad = [];
      for (const k of E.MEDHELP60_EMAIL_KIND_LIST) {
        const out = R.renderEmail(templates[k], settings, R.sampleVarsFor(templates[k]));
        sample[k] = out;
        if (/\{\{|\}\}|\[[a-zA-Z]+\]|undefined/.test(out.subject + out.html)) bad.push(k);
      }
      check("A. every template renders with its sample data from the database row (no {{tag}}, no placeholder, no 'undefined')", bad.length === 0, bad.join(", "));

      // ── fixtures ────────────────────────────────────────────────────────
      const cohort = async (slug, exam, { confirmed = true, ends = exam + 3 } = {}) => {
        const [c] = await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
          values (${"zz6-" + slug}, ${"Revalida zz6 " + slug}, (br_today() + ${exam}::int), ${confirmed},
                  now() - interval '400 days', now() + (${ends} || ' days')::interval, true)
          returning id::int id`;
        await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
                 values (${c.id}, 1, (br_today() + ${exam}::int - 60))
                 on conflict (cohort_id, content_module_id) do update set unlock_date = excluded.unlock_date, is_manual_override = false`;
        return c.id;
      };
      const PRE = await cohort("pre", 90); // exam in 90 days, official → opens in 30
      // the product the 60D-only students bought (a draft: not for sale, never public)
      const [product] = await tx`insert into revalida_products (slug, kind, name, first_cohort_id, status, sales_authorized)
                                 values ('zz6-produto-60d', 'medhelp_60d', 'MedHelp 60D — Intensivo de Reta Final', ${PRE}, 'draft', false)
                                 returning id::int id`;
      const user = async (name) =>
        (await tx`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
                  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                          ${"zz-60d-et6-" + name + "@cenario.test"}, now(), now()) returning id`)[0].id;
      const member = (uid, cohortId, extra = {}) => tx`insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, ...extra })}`;
      const stu = async (name, cohortId, extra = {}) => {
        const uid = await user(name);
        await tx`update profiles set display_name = ${"Aluno " + name} where id = ${uid}`;
        await member(uid, cohortId, { access_level: "medhelp_60d", product_id: product.id, ...extra });
        return uid;
      };
      const emailOf = (name) => `zz-60d-et6-${name}@cenario.test`;

      // a snapshot of what already exists: nothing here may move it
      const realUsers = (await tx`select u.id from auth.users u where u.email not like 'zz-%' order by 1`).map((r) => r.id);
      const snap = async () =>
        JSON.stringify([
          realUsers.length ? await tx`select user_id, cohort_id::int c, access_level, access_extended_until::text x from user_cohort_memberships where user_id in ${tx(realUsers)} order by 1, 2` : [],
          realUsers.length ? await tx`select user_id, kind, context_id from email_log where user_id in ${tx(realUsers)} order by 1, 2, 3` : [],
          realUsers.length ? await tx`select user_id, kind, title from user_notifications where user_id in ${tx(realUsers)} order by 1, 2, 3` : [],
          await tx`select kind, md5(body_html || subject || headline) h from email_templates where kind not like '60d-ind-%' order by kind`,
        ]);
      const before = await snap();

      // ── the senders: stand-ins that only record (the cron's own sendOne minus Resend) ────────────
      const sent = [];
      const bells = [];
      const lines = [];
      const reserve = async (userId, kind, contextId) => !(await db.from("email_log").insert({ user_id: userId, kind, context_id: contextId })).error;
      const send = async (o) => {
        if (!(await reserve(o.userId, o.kind, o.contextId))) return; // 23505: already sent
        sent.push(o);
      };
      const notify = async (o) => {
        if (!(await reserve(o.userId, `bell-${o.kind}`, o.contextId))) return;
        await tx`insert into user_notifications (user_id, kind, title, body, href, icon) values (${o.userId}, ${o.kind}, ${o.title}, ${o.body}, ${o.href}, ${o.icon})`;
        bells.push(o);
      };
      const hasOther = S.otherOpenEnrollmentChecker(db);
      const run = (todayKey = today) =>
        S.runMedhelp60Lifecycle({ db, todayKey, settings, templates, send, notify, log: (l) => lines.push(l), hasOtherOpenEnrollment: hasOther });
      const sentTo = (name, kind) => sent.filter((s) => s.to === emailOf(name) && (!kind || s.kind === kind));
      const mine = () => sent.filter((s) => s.to.startsWith("zz-60d-et6-"));
      const confirm = async (uid, cohortId, name, { record = true, d = today } = {}) => {
        const calls = [];
        const res = await S.sendMedhelp60Confirmation(db, {
          userId: uid, cohortId, to: emailOf(name), name: "Aluno " + name, recordOpening: record, todayKey: d,
          send: async (o) => {
            calls.push(o);
            const out = R.renderEmail(templates[o.kind], settings, o.vars);
            sent.push({ to: emailOf(name), subject: out.subject, html: out.html, userId: uid, kind: o.kind, contextId: "purchase" });
            return { ok: true };
          },
        });
        return { res, calls };
      };
      const logOf = async (uid) => (await tx`select kind, context_id from email_log where user_id = ${uid} order by 1, 2`).map((r) => `${r.kind}|${r.context_id}`);
      const asUser = async (uid, fn) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                        set_config('request.jwt.claim.sub', ${uid}, true)`;
        await tx`set local role authenticated`;
        try { return await fn(); } finally { await tx`reset role`; }
      };
      const gate = (uid, cohortId) =>
        asUser(uid, async () => {
          const r = (await tx`select is_open, medhelp60_open, access_level from viewer_access() where cohort_id = ${cohortId}`)[0];
          return r ? { open: r.is_open === true, module: r.medhelp60_open === true, level: r.access_level } : null;
        });
      /** The enrollment as the code reads it, and the database's own answer for the same day: they must agree. */
      const agree = async (uid, cohortId) => {
        const e = (await S.loadMedhelp60Enrollments(db, { userId: uid, cohortId }))[0];
        const g = await gate(uid, cohortId);
        // the database answers the two questions separately (is_open = the enrollment, medhelp60_open = the module's unlock);
        // the app opens the 60D when BOTH are true, and so does the e-mail rule
        const ours = { open: E.enrollmentOpen(E.enrollmentAccessEnd(e), today), module: E.moduleOpen(e, today) };
        return { same: !!g && g.open === ours.open && g.module === ours.module, g, ours };
      };

      // ═══ B. purchase ═══════════════════════════════════════════════════════
      const TBC =await cohort("tbc", 90, { confirmed: false }); // exam date not confirmed
      const LANC = await cohort("lancamento", 30); // opened 30 days ago

      const aPre = await stu("pre-oficial", PRE);
      const b1 = await confirm(aPre, PRE, "pre-oficial");
      const pre = sentTo("pre-oficial")[0];
      const opening = E.openingState(addDays(today, 30), true);
      check("B1. pre-sale, official date → 'presale' with the opening date, 'acesso programado', never 'disponível'",
        b1.res.kind === K.presale && b1.calls[0].vars.openingDate === I.longDateBR(addDays(today, 30)) &&
          /Acesso programado\./.test(text(pre.html)) && text(pre.html).includes(I.longDateBR(addDays(today, 30))) &&
          !/já estão disponíveis|acesso liberado/i.test(text(pre.html)),
        `${b1.res.kind}, ${b1.calls[0].vars.openingDate}`);
      check("B1. …and it records WHAT the buyer was told (the opening-notice baseline: 1:<date>|official)",
        JSON.stringify(await logOf(aPre)) === JSON.stringify([`${K.presale}|${PRE}:1:${opening.key}`]), JSON.stringify(await logOf(aPre)));
      check("B1. the e-mail follows the database: pre-sale student's gate is closed (module not open, enrollment open)",
        JSON.stringify(await gate(aPre, PRE)) === JSON.stringify({ open: true, module: false, level: "medhelp_60d" }), JSON.stringify(await gate(aPre, PRE)));

      const bTbc = await stu("pre-tbc", TBC);
      const b2 = await confirm(bTbc, TBC, "pre-tbc");
      const tbc = sentTo("pre-tbc")[0];
      check("B2. pre-sale, exam date not confirmed → 'presale-tbc': '60 dias antes da prova', NO date, no year",
        b2.res.kind === K.presaleTbc && !("openingDate" in b2.calls[0].vars) && /60 dias antes da prova/.test(text(tbc.html)) &&
          !DATE_RE.test(text(tbc.html)) && !DATE_RE.test(tbc.subject),
        b2.res.kind);

      const cLanc = await stu("depois-abertura", LANC);
      const b3 = await confirm(cLanc, LANC, "depois-abertura");
      const open = sentTo("depois-abertura")[0];
      check("B3. bought after the opening → 'open': immediate access, the six resources, the access-end line; records no opening notice",
        b3.res.kind === K.open && /já estão disponíveis/.test(text(open.html)) && text(open.html).includes("Cronograma estratégico") &&
          text(open.html).includes(`Seu acesso vai até ${I.longDateBR(addDays(today, 30))}.`) && (await logOf(cLanc)).length === 0,
        `${b3.res.kind}; log=${JSON.stringify(await logOf(cLanc))}`);
      check("B3. …and the database agrees: the module is open for that student", (await gate(cLanc, LANC))?.module === true);

      const logBefore = (await logOf(aPre)).length;
      const nSent = sent.length;
      await confirm(aPre, PRE, "pre-oficial");
      check("B4. the confirmation called a second time (webhook + poll) records the opening notice ONCE: still one row (23505 ignored; the finalizer's own 'purchase' claim is what stops the second send)", (await logOf(aPre)).length === logBefore);
      check("B4. the admin 'resend' records nothing (recordOpening false)", await (async () => {
        const x = await stu("reenvio", PRE);
        await confirm(x, PRE, "reenvio", { record: false });
        return (await logOf(x)).length === 0;
      })());
      const regCohort = await cohort("regular", 30);
      const regular = await user("regular");
      await member(regular, regCohort, { access_level: "completo" });
      const calls0 = sent.length;
      const bReg = await confirm(regular, regCohort, "regular");
      check("B5. a regular student's purchase never takes the 60D path: 'not_a_60d_enrollment', nothing sent", bReg.res.reason === "not_a_60d_enrollment" && bReg.calls.length === 0 && sent.length === calls0);

      // ═══ C. the release ════════════════════════════════════════════════════
      const ABR = await cohort("abre-amanha", 61); // exam in 61 days → the 60D opens TOMORROW
      const w1 = await stu("espera-1", ABR);
      const w2 = await stu("espera-2", ABR);
      await confirm(w1, ABR, "espera-1");
      await confirm(w2, ABR, "espera-2");
      const noticeRows = (await logOf(w1)).length;
      sent.length = 0;
      bells.length = 0;
      await run();
      check("C1. the day before the opening: no release e-mail, nothing new in the log", mine().length === 0 && (await logOf(w1)).length === noticeRows, `${mine().length} sent`);
      await tx`update cohorts set test_date = br_today() + 60 where id = ${ABR}`; // the opening arrives today (the real trigger moves the unlock date)
      const [{ unlock }] = await tx`select unlock_date::text unlock from cohort_module_access where cohort_id = ${ABR} and content_module_id = 1`;
      check("C2. the exam date moves the unlock date (the real trigger): the opening is TODAY", unlock === today, unlock);
      await run();
      const rel = sentTo("espera-1", K.release);
      check("C2. opening day: each waiting student gets exactly ONE 'conteúdos disponíveis' e-mail",
        sentTo("espera-1", K.release).length === 1 && sentTo("espera-2", K.release).length === 1 && /já estão disponíveis/.test(text(rel[0].html)), `${mine().length} sent`);
      check("C2. …with its bell notification, once", bells.filter((b) => b.userId === w1 && b.kind === "60d-ind-release").length === 1 &&
        (await tx`select count(*)::int n from user_notifications where user_id = ${w1} and kind = '60d-ind-release'`)[0].n === 1);
      check("C2. …and the database agrees: the module is open now", (await gate(w1, ABR))?.module === true);
      await run();
      await run();
      await confirm(w1, ABR, "espera-1"); // the confirmation called again after the release
      check("C3. re-running the cron (and calling the confirmation again) sends no second release, no second bell",
        sentTo("espera-1", K.release).length === 1 && bells.filter((b) => b.userId === w1 && b.kind === "60d-ind-release").length === 1);
      check("C3. the log keeps exactly one release row per student", (await logOf(w1)).filter((l) => l.startsWith(K.release)).length === 1);
      const wDepois = sent.length;
      await run(addDays(today, 5));
      check("C4. later days send nothing more to them", sent.length === wDepois);
      check("C5. a post-opening buyer is never sent a release e-mail (their confirmation was the notice)",
        sentTo("depois-abertura", K.release).length === 0 && (await logOf(cLanc)).length === 0);

      // ═══ D. the date changes ═══════════════════════════════════════════════
      const WAIT = await cohort("espera-data", 120); // official, opens in 60 days
      const d1 = await stu("data-1", WAIT);
      await confirm(d1, WAIT, "data-1");
      const dBase = sent.length;
      await tx`update cohorts set test_date = br_today() + 150 where id = ${WAIT}`; // postponed, still official
      await run();
      await run();
      const upd = sentTo("data-1", K.openingUpdate);
      check("D1. a WAITING student is told the new official date — once, with the date, keeping the enrollment",
        upd.length === 1 && text(upd[0].html).includes(I.longDateBR(addDays(today, 90))) && /Sua matrícula está mantida/.test(text(upd[0].html)),
        `${upd.length} e-mail(s)`);
      await tx`update cohorts set date_confirmed = false where id = ${WAIT}`; // the board withdraws the date
      await run();
      const tbc2 = sentTo("data-1", K.openingTbc);
      check("D2. when the date goes back to 'to be confirmed' the waiting student is told — no date in the text",
        tbc2.length === 1 && !DATE_RE.test(text(tbc2[0].html)) && /60 dias antes da prova/.test(text(tbc2[0].html)));
      await tx`update cohorts set test_date = br_today() + 170 where id = ${WAIT}`; // a forecast moves: not news
      await run();
      check("D3. a change of an UNCONFIRMED forecast is not news: nothing sent", sent.length === dBase + 2);
      await tx`update cohorts set date_confirmed = true, test_date = br_today() + 180 where id = ${WAIT}`;
      await run();
      await run();
      const upd2 = sentTo("data-1", K.openingUpdate);
      check("D4. confirmed again: told once more, with the new date; the sequence of notices is 1, 2, 3, 4",
        upd2.length === 2 && text(upd2[1].html).includes(I.longDateBR(addDays(today, 120))) &&
          (await logOf(d1)).filter((l) => /^60d-ind-(presale|opening)/.test(l)).length === 4, JSON.stringify(await logOf(d1)));
      check("D5. each change has its own bell, once", (await tx`select count(*)::int n from user_notifications where user_id = ${d1} and kind = '60d-ind-opening'`)[0].n === 3);
      // a waiting student with no record of what they were told: a silent baseline
      const dNo = await stu("sem-registro", WAIT);
      sent.length = 0;
      const r0 = await run();
      check("D6. a student with no record gets a SILENT baseline (a row, no e-mail); a later real change is told",
        r0.baselines >= 1 && sentTo("sem-registro").length === 0 && (await logOf(dNo)).some((l) => l.startsWith(E.OPENING_BASELINE_KIND)));
      await tx`update cohorts set test_date = br_today() + 200 where id = ${WAIT}`;
      await run();
      check("D6. …after which the change IS told, once", sentTo("sem-registro", K.openingUpdate).length === 1);

      // postponement AFTER the release: released students are told nothing, a new buyer waits
      const ADI = await cohort("adiada", 60); // opens TODAY
      const r1 = await stu("liberado-1", ADI);
      const r2 = await stu("liberado-2", ADI);
      await tx`update user_cohort_memberships set joined_at = now() - interval '30 days' where user_id in (${r1}, ${r2})`;
      await confirm(r1, ADI, "liberado-1", { d: addDays(today, -30) });
      await confirm(r2, ADI, "liberado-2", { d: addDays(today, -30) });
      sent.length = 0;
      await run();
      check("D7. the opening day: both are released (one e-mail each)", sentTo("liberado-1", K.release).length === 1 && sentTo("liberado-2", K.release).length === 1);
      await tx`update cohorts set test_date = br_today() + 100 where id = ${ADI}`; // postponed: the opening goes to +40
      const [{ unlock: unlock2 }] = await tx`select unlock_date::text unlock from cohort_module_access where cohort_id = ${ADI} and content_module_id = 1`;
      const recorded = (await tx`select count(*)::int n from module_access_releases where cohort_id = ${ADI}`)[0].n;
      check("D8. the postponement is recorded by the database for both (the real trigger), and their gate STAYS open",
        unlock2 === addDays(today, 40) && recorded === 2 && (await gate(r1, ADI))?.module === true && (await gate(r2, ADI))?.module === true,
        `unlock ${unlock2}, ${recorded} releases`);
      const nAdi = sent.length;
      await run();
      await run();
      check("D9. after the postponement the released students are told NOTHING (no 'bloqueado', no 'new release', no update)",
        sent.length === nAdi, `${sent.length - nAdi} extra e-mail(s)`);
      const nova = await stu("compra-apos-adiamento", ADI);
      const bN = await confirm(nova, ADI, "compra-apos-adiamento");
      check("D10. a NEW buyer after the postponement gets the pre-sale confirmation with the NEW date; their gate is closed",
        bN.res.kind === K.presale && bN.calls[0].vars.openingDate === I.longDateBR(addDays(today, 40)) && (await gate(nova, ADI))?.module === false);
      await tx`update cohorts set test_date = br_today() + 60 where id = ${ADI}`; // the new opening arrives today
      await run();
      await run();
      check("D11. at the new opening the new buyer is released ONCE; the already-released students still get nothing",
        sentTo("compra-apos-adiamento", K.release).length === 1 && sentTo("liberado-1", K.release).length === 1 && sentTo("liberado-2", K.release).length === 1);
      check("D11. …the e-mail follows the database for all three", (await agree(nova, ADI)).same && (await agree(r1, ADI)).same && (await agree(r2, ADI)).same);

      // ═══ E. end of access ══════════════════════════════════════════════════
      const E7 = await cohort("fim-7", 7); // the exam is in 7 days
      const EEND = await cohort("fim-ontem", -1, { ends: -1 }); // the exam was yesterday
      const EDAY = await cohort("fim-hoje", 0, { ends: 0 }); // the exam is today
      const e1 = await stu("aviso", E7);
      const e2 = await stu("aviso-prorrogado", E7, { access_extended_until: addDays(today, 20) });
      const e3 = await stu("encerrado", EEND);
      const e4 = await stu("encerrado-prorrogado", EEND, { access_extended_until: addDays(today, 5) });
      const e5 = await stu("dia-da-prova", EDAY);
      const e6 = await stu("outra-matricula", EEND);
      await member(e6, regCohort, { access_level: "completo" }); // …and a valid full enrollment elsewhere
      // they were all released before (their e-mails are not what this block tests)
      for (const [uid, c, n] of [[e1, E7, "aviso"], [e2, E7, "aviso-prorrogado"], [e3, EEND, "encerrado"], [e4, EEND, "encerrado-prorrogado"], [e5, EDAY, "dia-da-prova"], [e6, EEND, "outra-matricula"]]) {
        await tx`insert into email_log (user_id, kind, context_id) values (${uid}, ${K.release}, ${String(c)}) on conflict do nothing`;
      }
      sent.length = 0;
      bells.length = 0;
      await run();
      check("E1. 7 days before the (official) last day: ONE 'termina em 7 dias' e-mail, with the date, 'inclusive'",
        sentTo("aviso", K.accessWarning).length === 1 && text(sentTo("aviso")[0].html).includes(`${I.longDateBR(addDays(today, 7))}, inclusive`), `${sentTo("aviso").length}`);
      check("E2. with an administrative extension the warning follows the NEW last day: nothing today",
        sentTo("aviso-prorrogado").length === 0);
      check("E3. the day after the exam → ONE 'acesso encerrado' e-mail, no button, no date; the database says the enrollment is closed",
        sentTo("encerrado", K.accessEnded).length === 1 && !/padding:14px 28px/.test(sentTo("encerrado")[0].html) && !DATE_RE.test(text(sentTo("encerrado")[0].html)) &&
          (await gate(e3, EEND))?.open === false);
      check("E4. an extension keeps the access: NEVER 'ended' while the database says it is open", sentTo("encerrado-prorrogado").length === 0 && (await gate(e4, EEND))?.open === true);
      check("E5. the exam day itself is still access (inclusive): nothing sent; the database says open", sentTo("dia-da-prova").length === 0 && (await gate(e5, EDAY))?.open === true);
      // Decision 3 (Karina 2026-12-09): an open enrollment of ANOTHER edition does not keep this edition's MedHelp 60D, so it no
      // longer suppresses the notices (before: nothing was sent to this student).
      check("E6. decision 3: a valid enrollment of ANOTHER edition does not hold this edition's MedHelp 60D → 'ended' IS sent, once",
        sentTo("outra-matricula", K.accessEnded).length === 1);
      const nE = sent.length;
      await run();
      await run();
      check("E7. re-running sends nothing more (one per student and per last day)", sent.length === nE);
      check("E8. one bell per e-mail: 1 warning ('aviso'), 2 'ended' ('encerrado' and, since decision 3, 'outra-matricula')",
        bells.filter((b) => b.kind === "60d-ind-access-warning").length === 1 && bells.filter((b) => b.kind === "60d-ind-access-ended").length === 2);
      // an extension that does not move the last day changes nothing; one that does gives a NEW last day and a new warning
      await tx`update user_cohort_memberships set access_extended_until = ${addDays(today, 7)}::date where user_id = ${e1} and cohort_id = ${E7}`;
      await run();
      check("E9. an extension to the same last day: no second warning for that day (one per end day)", sentTo("aviso", K.accessWarning).length === 1);
      await tx`update user_cohort_memberships set access_extended_until = ${addDays(today, 14)}::date where user_id = ${e1} and cohort_id = ${E7}`;
      await run(addDays(today, 7)); // seven days later the new last day is 7 days away
      const warn2 = sentTo("aviso", K.accessWarning);
      check("E9. extended AFTER the warning to a later day: a NEW warning, seven days before the NEW last day, naming it",
        warn2.length === 2 && text(warn2[1].html).includes(`${I.longDateBR(addDays(today, 14))}, inclusive`));
      // agreement with the database for every student of this block
      const agreeAll = []; // one at a time: the "as this student" session of a transaction is a single connection
      for (const [u, c] of [[e1, E7], [e2, E7], [e3, EEND], [e4, EEND], [e5, EDAY]]) agreeAll.push(await agree(u, c));
      check("E10. for every end-of-access student the code's 'open / closed' equals the database's own answer", agreeAll.every((a) => a.same), JSON.stringify(agreeAll.map((a) => [a.g, a.ours])));

      // E11 (final audit, Karina 2026-12-09 point C): an access that ended by an ADMINISTRATIVE EXTENSION is told "ended" once,
      // and the text never claims the access "went until the exam day" (the extension, not the exam, set the end).
      const EEXT = await cohort("fim-prorrogado", -10, { ends: -10 });
      const e7 = await stu("encerrado-apos-prorrogacao", EEXT, { access_extended_until: addDays(today, -1) });
      await tx`insert into email_log (user_id, kind, context_id) values (${e7}, ${K.release}, ${String(EEXT)}) on conflict do nothing`;
      await run();
      const endedExt = sentTo("encerrado-apos-prorrogacao", K.accessEnded);
      check("E11. ended after an administrative extension: ONE 'acesso encerrado', no claim that it went until the exam day; the database agrees",
        endedExt.length === 1 && !text(endedExt[0].html).includes("dia da prova") && (await gate(e7, EEXT))?.open === false, `${endedExt.length}`);

      // E12 (decision 1 / point A, Karina 2026-12-09 SIM — schema-patch-60d-etapa8-decisoes.sql): an announced exam is
      // postponed with no new date; the administrator unticks "data confirmada" and leaves the old day. The student who
      // already had the MedHelp 60D keeps it (a release is recorded), the access does not end on the old day and nothing
      // is announced; once the new official date is set, the end follows it.
      const APOST = await cohort("adiada-sem-data", 3, { ends: 30 });
      const a1 = await stu("adiada-sem-data", APOST);
      await tx`insert into email_log (user_id, kind, context_id) values (${a1}, ${K.release}, ${String(APOST)}) on conflict do nothing`;
      await tx`update cohorts set date_confirmed = false where id = ${APOST}`;
      await tx`update cohorts set test_date = br_today() - 1 where id = ${APOST}`; // the old day goes by
      await run();
      check("E12. decision 1: postponed with no new date, old day gone by → access kept open, no warning, no 'ended'",
        (await gate(a1, APOST))?.open === true && sentTo("adiada-sem-data").length === 0);
      await tx`update cohorts set date_confirmed = true, test_date = br_today() + 7 where id = ${APOST}`; // the new official date
      await run();
      check("E12b. the new official date is set: the end follows it (the 7-day warning names the new day); access still open",
        (await gate(a1, APOST))?.open === true && sentTo("adiada-sem-data", K.accessWarning).length === 1 &&
          text(sentTo("adiada-sem-data", K.accessWarning)[0].html).includes(I.longDateBR(addDays(today, 7))));

      // ═══ F. preservation ═══════════════════════════════════════════════════
      const plusCohort = await cohort("plus-2", 120);
      const plus = await user("plus-passou");
      await member(plus, plusCohort, { access_level: "completo", rolled_over_at: new Date(Date.now() - 86400000).toISOString(), rolled_over_from_cohort_id: regCohort });
      const nolevel = await user("sem-nivel");
      await member(nolevel, regCohort, { access_level: null }); // an enrollment with no level: no access, no e-mail
      const lvl = (await tx`select access_level from user_cohort_memberships where user_id = ${nolevel} and cohort_id = ${regCohort}`)[0].access_level;
      const guard = [regular, plus, nolevel];
      const membBefore = JSON.stringify(await tx`select user_id, cohort_id::int c, access_level, access_extended_until::text x, rolled_over_at is not null r from user_cohort_memberships where user_id in ${tx(guard)} order by 1, 2`);
      sent.length = 0;
      for (const d of [0, 1, 7, 30, 60, 90, 130]) await run(addDays(today, d));
      check("F1. regular, Revalida Plus (passed to the next edition) and no-level students: no e-mail, no log row, no bell, across 130 days of cron runs",
        guard.every((u) => !mine().some((s) => s.userId === u)) &&
          (await tx`select count(*)::int n from email_log where user_id in ${tx(guard)}`)[0].n === 0 &&
          (await tx`select count(*)::int n from user_notifications where user_id in ${tx(guard)}`)[0].n === 0);
      check("F2. their enrollments are byte-identical after all the runs",
        membBefore === JSON.stringify(await tx`select user_id, cohort_id::int c, access_level, access_extended_until::text x, rolled_over_at is not null r from user_cohort_memberships where user_id in ${tx(guard)} order by 1, 2`));
      check("F3. the no-level row stays no-level (the e-mails never create or grant an enrollment)", lvl === null);

      // the regular 60d-unlock step: its recipients (every member of the turma EXCEPT the 60D-only ones)
      const mixed = await cohort("mista", 30);
      const mReg = await user("mista-regular");
      await member(mReg, mixed, { access_level: "completo" });
      const mNull = await user("mista-sem-nivel");
      await member(mNull, mixed, {});
      const m60 = await stu("mista-60d", mixed);
      const allM = (await tx`select user_id::text u from user_cohort_memberships where cohort_id = ${mixed} order by 1`).map((r) => r.u);
      const newM = (await tx`select user_id::text u from user_cohort_memberships where cohort_id = ${mixed} and (access_level is null or access_level <> 'medhelp_60d') order by 1`).map((r) => r.u);
      check("F4. mixed turma: the step reaches the regular and the no-level student exactly as before, and skips only the 60D-only one",
        newM.includes(mReg) && newM.includes(mNull) && !newM.includes(m60) && newM.length === allM.length - 1);
      // the PostgREST syntax of that filter, against the local API (read-only; nothing is written). Only on the default local stack.
      if (url === DEFAULT_URL) {
        const key = process.env.LOCAL_SERVICE_ROLE_KEY ||
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
        try {
          const resp = await fetch("http://127.0.0.1:55321/rest/v1/user_cohort_memberships?select=user_id&cohort_id=eq.2&or=(access_level.is.null,access_level.neq.medhelp_60d)&limit=1", { headers: { apikey: key, Authorization: `Bearer ${key}` } });
          check("F4. the filter the cron sends — .or('access_level.is.null,access_level.neq.medhelp_60d') — is valid PostgREST syntax (local API, read-only)", resp.status === 200, `HTTP ${resp.status}`);
        } catch (e) {
          console.log(`skip  PostgREST filter syntax check — the local API is not reachable (${e.message})`);
        }
      }

      // nothing but the new e-mails was touched, and no real student received anything
      // The runner reads EVERY 'medhelp_60d' enrollment of the database, so the 60D-only test students that earlier stages left
      // on this local database (zz-60d-et4-*, zz-60d-et7-*, …) are reached too — through the stand-in senders, inside this
      // rolled-back transaction. What matters: nobody who is NOT a 60D-only student was reached.
      const others = [...new Set(sent.filter((s) => !s.to.startsWith("zz-60d-et6-")).map((s) => s.to))];
      const levels = others.length
        ? await tx`select distinct m.access_level from user_cohort_memberships m join auth.users u on u.id = m.user_id where u.email in ${tx(others)}`
        : [];
      check("F5. every e-mail the runner produced for someone outside this scenario went to a 60D-only student (nobody else is ever reached)",
        levels.every((l) => l.access_level === "medhelp_60d"), `${others.length} other 60D-only student(s) on this database, levels: ${levels.map((l) => l.access_level).join(",") || "-"}`);
      const after = await snap();
      check(`F6. existing students (${realUsers.length}): every enrollment, e-mail-log row and notification identical before and after; every other template untouched`, before === after);
      check("F7. every e-mail the code produced went through a stand-in sender: RESEND_API_KEY was never set", process.env.RESEND_API_KEY === undefined);
      check("F8. the cron runner reported no errors across all runs", !lines.some((l) => /ERROR/.test(l)), lines.filter((l) => /ERROR/.test(l)).slice(0, 2).join(" | "));

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error(e);
      results.push(false);
    }
  }
  const left = await sql`select (select count(*) from auth.users where email like 'zz-60d-et6-%')::int u,
                                (select count(*) from cohorts where slug like 'zz6-%')::int c,
                                (select count(*) from revalida_products where slug like 'zz6-%')::int p,
                                (select count(*) from email_log l where l.kind like '60d-ind-%')::int l`;
  check("after the rollback the database holds no trace of the scenarios (0 test users, 0 test turmas, 0 test products, 0 60D e-mail-log rows)",
    left[0].u === 0 && left[0].c === 0 && left[0].p === 0 && left[0].l === 0, JSON.stringify(left[0]));
  await sql.end();
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} ok — everything rolled back`);
  process.exitCode = failed ? 1 : 0; // let the event loop drain (a hard exit with an open HTTP socket trips a libuv assertion on Windows)
})();
