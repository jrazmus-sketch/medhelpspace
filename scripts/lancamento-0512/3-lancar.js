#!/usr/bin/env node
// STEP 3 of the launch of 05/12/2026 — THE LAUNCH: one database call, launch_0512_apply(), which
// applies everything together or nothing (coupons, funnel settings, e-mail texts, the four
// products and prices, turma 2028.1 on sale, benefit lists, section texts, page-rebuild request)
// and raises — undoing all of it — when a post-condition fails. Nothing is left to the clock.
//
//   --verificar            read-only pre-flight, any time: time left, preconditions, coupon guards,
//                          the post-condition list as it stands, scheduler state.
//   (nothing)              dry run, LOCAL only: applies inside a transaction, prints the checklist,
//                          rolls back. Before the instant it needs --force.
//   --apply                THE REAL THING: a single statement (its own transaction). Then a read-only
//                          verification block.
//   --aguardar             with --apply: waits for the launch instant BY THE DATABASE'S CLOCK and
//                          fires right after it. Start it a few minutes before 00h00 Brasília.
//   --force                p_force = true (ignore the instant). LOCAL only — a rehearsal switch.
//   --actor <text>         who is recorded (default "manual").
//   --revalidar <site>     after a committed launch: GET <site>/api/cron/storefront-refresh with
//                          Authorization: Bearer $CRON_SECRET (environment variable) — rebuilds the
//                          cached pages at once. Without it the pages rebuild by themselves (the
//                          request token + the 03:01 UTC cron).
//   --snapshot <file>      save the state fingerprint and the public offer after the run.
//   production: --i-have-authorization (Justin).
//
// Idempotent: a second call answers "already_applied" and changes nothing.

"use strict";
const fs = require("fs");
const L = require("./lib");
const C = require("./config");

const args = L.parseArgs();
const { url, local, mode } = L.resolveMode(args, { name: "3-lancar" });
const FORCE = args.flags.has("force");
const ACTOR = args.values.actor ?? "manual";
if (FORCE && !local) {
  console.error("REFUSED: --force ignores the launch instant and exists for rehearsals — LOCAL only.");
  process.exit(2);
}
const SLUGS = C.PRODUCTS.map((p) => p.slug);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The coupon patch's own guards, as read-only questions (the patch raises on the same things at the launch). */
async function couponGuards(tx) {
  const out = [];
  const [f] = await tx`SELECT * FROM coupons WHERE upper(code) = 'FLASH5'`;
  if (!f) out.push("FLASH5 not found");
  else if (!f.active || f.archived_at || f.discount_type !== "percent" || f.discount_value !== 5 || f.applies_to_cohort_slugs != null) out.push("FLASH5 is not as audited (active, 5 %, every turma)");
  const audited = { funnel_welcome_coupon_code: "BEMVINDO10", funnel_recovery_coupon_code: "BEMVINDO10", funnel_undecided_coupon_code: "FLASH5", funnel_flashcards_coupon_code: "FLASH5" };
  for (const s of await tx`SELECT key, value FROM site_settings WHERE key IN ${tx(Object.keys(audited))}`) {
    if (s.value && s.value.toUpperCase() !== audited[s.key]) out.push(`setting ${s.key} = ${s.value} (audited: ${audited[s.key]}) — changed since the audit`);
  }
  // Templates the patch rewrites are named in the patch; any OTHER active template that shows a coupon stops it.
  const patch = fs.readFileSync(require("path").join(L.ROOT, "schema-patch-cupons-lancamento-2026-12-05.sql"), "utf8");
  const covered = [...new Set([...patch.matchAll(/\(\$t\$(lead-[a-z0-9-]+)\$t\$,/g)].map((m) => m[1]))];
  const rx = String.raw`\{\{\s*coupon|cupom|cupons|desconto|[0-9]+ ?% ?(off|de desconto)|com [0-9]+ ?%`;
  const hits = await tx`
    SELECT kind, updated_at FROM email_templates
     WHERE active AND kind NOT LIKE 'lead-fc-%' AND kind NOT LIKE 'clinact-%' AND kind NOT LIKE 'admin-%'
       AND (coalesce(subject,'') || ' ' || coalesce(kicker,'') || ' ' || coalesce(headline,'') || ' ' || coalesce(body_html,'') || ' ' || coalesce(cta_label,'') || ' ' || coalesce(cta_href,'')) ~* ${rx}
     ORDER BY kind`;
  for (const h of hits) {
    if (!covered.includes(h.kind)) out.push(`active e-mail template ${h.kind} mentions a coupon and is not covered by the coupon patch`);
    else if (h.updated_at.toISOString() > "2026-11-30T23:59:59Z") out.push(`e-mail template ${h.kind} was edited at ${h.updated_at.toISOString()} (after the audit) and still mentions a coupon — the patch may refuse it: review by hand`);
  }
  const amb = await tx`SELECT c.code FROM coupons c JOIN ambassadors a ON a.coupon_id = c.id WHERE c.active`;
  return { problems: out, covered, showing: hits.map((h) => h.kind), ambassadorCoupons: amb.map((r) => r.code) };
}

function printChecks(rows) {
  for (const r of rows) console.log(`  ${r.ok ? "✔" : "✘"} ${r.item}${r.ok ? "" : `   ← ${r.detail}`}`);
  const bad = rows.filter((r) => !r.ok).length;
  console.log(`  ${rows.length - bad} of ${rows.length} post-conditions hold`);
  return bad;
}

/** Karina's own lists, answered from the checks and the public offer. */
function herLists(before, after, coupons) {
  const P = (slug) => after.products.find((p) => p.slug === slug);
  const yes = (b) => (b ? "✔" : "✘");
  const four = SLUGS.every((s) => P(s));
  const lines = [];
  lines.push("Her confirmation list (e-mail 1a22ef54…, item 11):");
  lines.push(`  ${yes(coupons.inactive >= 9 && coupons.active.join() === C.ACTIVE_COUPON)} the other coupons are inactive (${coupons.inactive} inactive, 0 archived or deleted by the launch); FLASH5 is the only active coupon (active: ${coupons.active.join(", ") || "none"})`);
  const fl = SLUGS.map((s) => after.coupons.preview[`${C.ACTIVE_COUPON} @ ${s}`]);
  lines.push(`  ${yes(four && fl.every((x) => x && !x.startsWith("refused")))} FLASH5 calculates on the four products: ${SLUGS.map((s, i) => `${s} ${fl[i] ?? "—"}`).join(" · ")}`);
  const onlyFc = Object.keys(after.funnels.welcomeCoupon).length === 0 && Object.keys(after.funnels.recoveryCoupon).length === 0 && Object.values(after.funnels.flashcardsCoupon).every((c) => c.code === C.ACTIVE_COUPON) && Object.keys(after.funnels.flashcardsCoupon).length > 0;
  lines.push(`  ${yes(onlyFc)} offered only by the 50-Flashcards funnel: welcome ${JSON.stringify(after.funnels.welcomeCoupon)}, recovery ${JSON.stringify(after.funnels.recoveryCoupon)}, flashcards → ${Object.keys(after.funnels.flashcardsCoupon).join(", ")}`);
  lines.push("  · no active reference to a deactivated coupon in the stored e-mails / settings: the two e-mail post-conditions above");
  lines.push("  · \"no e-mail held for lack of a coupon\" and \"free materials and flows keep working\": to be read on the published site and the first automatic sends (not a database fact)");
  lines.push("Section 12 of her first e-mail — what the database can show:");
  if (before) {
    lines.push(`  ${yes(before.products.length === 2 && before.products.every((p) => !p.onSale))} until the launch: ${before.products.map((p) => `${p.name} ${p.priceLabel}`).join(", ")}, no promotion`);
    lines.push(`  ${yes(C.PRODUCTS.filter((p) => p.is_new).every((p) => before.checkout[p.slug] == null))} new products refused by the checkout before the launch`);
  }
  for (const p of C.PRODUCTS) {
    const a = P(p.slug);
    const okPrice = a && a.priceCents === p.price_cents && !a.onSale && !a.struckPriceLabel && a.discountPercent == null && !a.discountText && !a.badge;
    const head = `${C.HEADLINE_INSTALLMENTS}x de R$ ${(p.installment_cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
    const okHead = !!a?.installment && a.installment.headline === head && !a.installment.total;
    lines.push(`  ${yes(okPrice && okHead)} ${p.name}: ${a ? `${a.installment?.headline ?? "(no instalment headline!)"} · ${a.installment?.below ?? ""}${a.installment?.total ? ` · THIRD LINE ${a.installment.total}` : ""} — charged ${a.priceCents}, no struck price / percentage / badge` : "NOT ON SALE"}`);
  }
  lines.push(`  ${yes(four && after.products.length === 4)} the four products on sale together, in this order: ${after.products.map((p) => p.name).join(" → ")}`);
  lines.push(`  ${yes(SLUGS.every((s) => after.checkout[s] === C.PRODUCTS.find((p) => p.slug === s).price_cents))} the checkout charges the same price the pages show (one reader): ${SLUGS.map((s) => `${s}=${after.checkout[s]}`).join(" ")}`);
  lines.push(`  ${yes(SLUGS.every((s) => after.coupons.listPrice[s]?.listCents === C.PRODUCTS.find((p) => p.slug === s).price_cents && after.coupons.listPrice[s].offerInForce === false))} coupons calculate on the new regular prices, no offer in force`);
  lines.push("  · no automatic change on 20/12 or in January: the three \"nothing programmed / no campaign\" post-conditions above");
  lines.push("  · purchase, access rights, the two MedHelp 60D cycles of the Plus, desktop and mobile: not database facts here — scripts/catalogo-cenarios.js and revalida-plus-cenarios.js on the rehearsal copy, and the approved preview");
  return lines;
}

async function couponCounts(tx) {
  const rows = await tx`SELECT code, active FROM coupons ORDER BY code`;
  return { active: rows.filter((r) => r.active).map((r) => r.code), inactive: rows.filter((r) => !r.active).length };
}

async function waitForInstant(sql) {
  const [l] = await sql`SELECT launch_at FROM commercial_launches WHERE slug = ${C.SLUG}`;
  if (!l) throw new Error("the launch is not prepared (step 1)");
  const target = l.launch_at.getTime();
  // The database's clock against this machine's: the smallest round trip of a few gives the offset.
  const offset = async () => {
    let best = null;
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const [{ t }] = await sql`SELECT clock_timestamp() AS t`;
      const t1 = Date.now();
      if (!best || t1 - t0 < best.rt) best = { rt: t1 - t0, off: t.getTime() - (t0 + t1) / 2 };
    }
    return best;
  };
  let o = await offset();
  for (;;) {
    const left = target - (Date.now() + o.off);
    if (left <= 0) break;
    console.log(`  waiting: ${(left / 1000).toFixed(1)} s to ${l.launch_at.toISOString()} by the database clock (offset ${o.off.toFixed(0)} ms, round trip ${o.rt} ms)`);
    if (left > 20000) { await sleep(Math.min(left - 15000, 60000)); o = await offset(); continue; }
    if (left > 3000) { await sleep(left - 2500); o = await offset(); continue; } // re-measure with a warm connection
    await sleep(left + 120); // a little after, never before: before the instant the function refuses
    break;
  }
}

async function main() {
  const notices = [];
  const sql = L.connect(url, notices);
  let failed = false;
  try {
    // ── pre-flight ─────────────────────────────────────────────────────────────────────────────
    if (mode === "verificar") {
      const r = await L.runTx(sql, "verificar", async (tx) => {
        const [{ has }] = await tx`SELECT to_regclass('public.commercial_launches') IS NOT NULL AS has`;
        if (!has) return { missing: true };
        const [l] = await tx`SELECT launch_at, applied_at, applied_by, undone_at, result, clock_timestamp() AS now FROM commercial_launches WHERE slug = ${C.SLUG}`;
        const pre = (await tx`SELECT problem FROM launch_0512_preconditions()`).map((x) => x.problem);
        const guards = await couponGuards(tx);
        const checks = await tx`SELECT * FROM launch_0512_check()`;
        const cron = await tx`SELECT extname FROM pg_extension WHERE extname = 'pg_cron'`;
        let jobs = [];
        if (cron.length) jobs = await tx.unsafe("SELECT jobid, schedule, command, active FROM cron.job WHERE (command LIKE '%launch_0512_apply%' OR command LIKE '%launch_0512_scheduled_tick%')");
        return { l, pre, guards, checks, offer: await L.publicOffer(tx), coupons: await couponCounts(tx), cron: cron.length > 0, jobs };
      });
      console.log("STEP 3 — pre-flight (READ-ONLY CHECK — nothing written)");
      if (r.missing || !r.l) { console.log("  ✘ the launch is not prepared (steps 0 and 1)"); process.exitCode = 1; return; }
      const applied = r.l.applied_at && !r.l.undone_at;
      const left = (r.l.launch_at - r.l.now) / 1000;
      console.log(`  launch instant: ${r.l.launch_at.toISOString()} (${L.brasiliaLabel(r.l.launch_at)} Brasília) — ${left > 0 ? `${(left / 3600).toFixed(2)} h ahead` : `${(-left).toFixed(0)} s ago`} by the database clock`);
      console.log(`  state: ${applied ? `APPLIED at ${r.l.applied_at.toISOString()} by ${r.l.applied_by} (${JSON.stringify(r.l.result)})` : r.l.undone_at ? "undone — can be applied again" : "not applied"}`);
      console.log(`  scheduler: pg_cron ${r.cron ? `installed, ${r.jobs.length} job(s) for the launch${r.jobs.map((j) => ` [${j.schedule} ${j.active ? "active" : "inactive"}]`).join("")}` : "not installed"}`);
      L.printOffer(r.offer, "public offer now");
      if (applied) {
        console.log("\nPost-conditions now:");
        failed = printChecks(r.checks) > 0;
        console.log("\n" + herLists(null, r.offer, r.coupons).join("\n"));
      } else {
        console.log("\nPreconditions (launch_0512_preconditions):");
        console.log(r.pre.length ? r.pre.map((p) => `  ✘ ${p}`).join("\n") : "  ✔ all hold");
        console.log("Coupon-patch guards:");
        console.log(r.guards.problems.length ? r.guards.problems.map((p) => `  ✘ ${p}`).join("\n") : `  ✔ all hold (templates showing a coupon today: ${r.guards.showing.join(", ") || "none"} — all rewritten by the patch)`);
        console.log(`Post-conditions still to become true at the launch: ${r.checks.filter((c) => !c.ok).length} of ${r.checks.length} (expected before it).`);
        failed = r.pre.length > 0 || r.guards.problems.length > 0;
        console.log(failed ? "\n✘ THE LAUNCH WOULD BE REFUSED as things are." : "\n✔ the launch would run.");
      }
      if (failed) process.exitCode = 1;
      return;
    }

    // ── dry run (LOCAL): apply, show, roll back ────────────────────────────────────────────────
    if (mode === "dry") {
      const t0 = Date.now();
      const r = await L.runTx(sql, "dry", async (tx) => {
        const before = await L.publicOffer(tx);
        const t1 = Date.now();
        const [{ r: res }] = await tx`SELECT launch_0512_apply(${FORCE}, ${ACTOR}) AS r`;
        const ms = Date.now() - t1;
        const checks = await tx`SELECT * FROM launch_0512_check()`;
        const after = await L.publicOffer(tx);
        const [{ r: again }] = await tx`SELECT launch_0512_apply(${FORCE}, ${ACTOR}) AS r`;
        const snap = args.values.snapshot ? { fingerprint: await L.fingerprint(tx), offer: after } : null;
        return { before, after, res, ms, checks, again, coupons: await couponCounts(tx), snap };
      });
      console.log(`STEP 3 — the launch (DRY RUN — everything rolled back; total ${Date.now() - t0} ms)`);
      report(r, notices);
      return;
    }

    // ── the real thing ─────────────────────────────────────────────────────────────────────────
    let before;
    await sql.begin("read only", async (tx) => { before = await L.publicOffer(tx); });
    if (args.flags.has("aguardar")) await waitForInstant(sql);
    await sql`SELECT 1`;
    let res, ms;
    for (let attempt = 1; ; attempt++) {
      const t1 = Date.now();
      try {
        // ONE statement = one transaction: everything or nothing, in a single round trip.
        [{ r: res }] = await sql`SELECT launch_0512_apply(${FORCE}, ${ACTOR}) AS r`;
        ms = Date.now() - t1;
        break;
      } catch (e) {
        // A few milliseconds early, or a lock not granted in 3 s: nothing was applied — try again.
        const retry = /LAUNCH_TOO_EARLY/.test(e.message) ? args.flags.has("aguardar") && attempt <= 20 : /lock timeout|deadlock/i.test(e.message) && attempt <= 5;
        if (!retry) throw e;
        console.log(`  attempt ${attempt}: ${e.message.split("\n")[0]} — nothing applied, trying again`);
        await sleep(/LAUNCH_TOO_EARLY/.test(e.message) ? 250 : 1000);
      }
    }
    const r = { before, res, ms };
    await sql.begin("read only", async (tx) => {
      r.checks = await tx`SELECT * FROM launch_0512_check()`;
      r.after = await L.publicOffer(tx);
      r.coupons = await couponCounts(tx);
      if (args.values.snapshot) r.snap = { fingerprint: await L.fingerprint(tx), offer: r.after };
    });
    console.log("STEP 3 — the launch (APPLIED)");
    report(r, notices);
    await sql`NOTIFY pgrst, 'reload schema'`;

    if (args.values.revalidar) {
      if (!process.env.CRON_SECRET) console.log("\n! --revalidar: CRON_SECRET is not in the environment — pages will rebuild by themselves (request token + 03:01 UTC cron).");
      else {
        const target = args.values.revalidar.replace(/\/$/, "") + "/api/cron/storefront-refresh";
        const resp = await fetch(target, { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
        console.log(`\npages: GET ${target} → ${resp.status} ${await resp.text()}`);
      }
    }
  } finally {
    await sql.end();
  }

  function report(r, notes) {
    L.printOffer(r.before, "public offer BEFORE the launch");
    L.printOffer(r.after, "public offer AFTER the launch");
    console.log(`\nlaunch_0512_apply → ${JSON.stringify(r.res)}`);
    console.log(`  round trip ${r.ms} ms; inside the database ${r.res.duration_ms ?? "-"} ms`);
    if (r.again) console.log(`  called a second time → ${JSON.stringify(r.again)}  (idempotent)`);
    for (const n of notes.filter((x) => !/already exists, skipping/.test(x))) console.log(`  NOTICE: ${n}`);
    console.log("\nPost-conditions (launch_0512_check):");
    failed = printChecks(r.checks) > 0;
    console.log("\n" + herLists(r.before, r.after, r.coupons).join("\n"));
    if (r.snap) { fs.writeFileSync(args.values.snapshot, JSON.stringify(L.stable(r.snap), null, 1)); console.log(`snapshot → ${args.values.snapshot}`); }
    if (failed) process.exitCode = 1;
  }
}

main().catch((e) => { console.error("STEP 3 FAILED — the launch was NOT applied (the call is one transaction).\n" + e.message); process.exit(1); });
