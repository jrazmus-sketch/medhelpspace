#!/usr/bin/env node
// Moves the launch instant (Karina 2026-12-03, msg 1a23bfe6a1cf4a9c: 05/12 00h00 → 04/12 13h00 Brasília).
// ONE transaction, nothing else touched:
//   1. commercial_launches.launch_at                       → the new instant (refused once the launch is applied)
//   2. site_settings.storefront_change_expected_at         → the new instant (cached pages come back at it)
//   3. the two pg_cron jobs REPLACED (old ones unscheduled in the same transaction — never two schedules):
//        "lancamento-0512"                 every minute of the hour that starts at the instant (attempts)
//        "lancamento-0512-acompanhamento"  minutes 0–10 of the next hour (follow-up only)
//   4. one admin_audit_log row (commercial_launch_reschedule, before → after)
// Everything else (the 59 checks, the refusal before the instant, the attempt window, the alert, the page
// refresh) is computed from launch_at by launch_0512_apply / launch_0512_scheduled_tick — unchanged.
//
// The instant comes from config.js (C.LAUNCH_AT) — the single source 1-preparar.js also writes —
// and must be a whole hour in UTC, at least 30 minutes ahead, and not at 23:00 UTC (the follow-up hour
// would fall on the next day).
//
//   node scripts/lancamento-0512/3-reprogramar.js --db <url> --verificar            what it would change
//   node scripts/lancamento-0512/3-reprogramar.js --db <local>                      dry run (LOCAL only)
//   node scripts/lancamento-0512/3-reprogramar.js --db <url> --apply [--i-have-authorization]

"use strict";
const L = require("./lib");
const C = require("./config");
const args = L.parseArgs();
const { url, mode } = L.resolveMode(args, { name: "3-reprogramar" });
const JOB = "lancamento-0512";
const JOB_FOLLOW = "lancamento-0512-acompanhamento";
const COMMAND = "SELECT public.launch_0512_scheduled_tick()";

const brasilia = (d) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });

async function main() {
  // --para <iso>: another instant, for a rehearsal on a LOCAL database only (production always takes config.js).
  if (args.values.para && !L.isLocal(url)) { console.error("REFUSED: --para is for a local rehearsal; production takes config.js LAUNCH_AT"); process.exit(2); }
  const target = new Date(args.values.para ?? C.LAUNCH_AT).toISOString();
  const expr = L.cronForLaunch(target);
  const sql = L.connect(url);
  try {
    const out = await L.runTx(sql, mode, async (tx) => {
      const [now] = await tx`SELECT clock_timestamp() AS now, current_setting('cron.timezone', true) AS tz`;
      if (now.tz && !/^(GMT|UTC|Etc\/UTC|Etc\/GMT)$/i.test(now.tz)) throw new Error(`cron.timezone is "${now.tz}" — the schedules assume UTC/GMT`);
      const [l] = mode === "verificar"
        ? await tx`SELECT slug, launch_at, applied_at, undone_at FROM commercial_launches WHERE slug = ${C.SLUG}`
        : await tx`SELECT slug, launch_at, applied_at, undone_at FROM commercial_launches WHERE slug = ${C.SLUG} FOR UPDATE`; // queues behind a running attempt
      if (!l) throw new Error(`no launch row "${C.SLUG}" — run 1-preparar.js first`);
      if (l.applied_at && !l.undone_at) throw new Error(`the launch was already applied at ${l.applied_at.toISOString()} — nothing to reschedule`);
      if (new Date(target).getTime() - now.now.getTime() < 30 * 60 * 1000) throw new Error(`the new instant ${target} is less than 30 minutes ahead of the database clock (${now.now.toISOString()})`);
      const [site] = await tx`SELECT value FROM site_settings WHERE key = 'launch_0512_site_url'`;
      if (!site?.value) throw new Error("site_settings.launch_0512_site_url is not set — arm the schedule with 3-agendar.js first");
      const [exp] = await tx`SELECT value FROM site_settings WHERE key = 'storefront_change_expected_at'`;
      const jobsBefore = await tx.unsafe(`SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname IN ('${JOB}', '${JOB_FOLLOW}') ORDER BY jobname`);
      const before = { launch_at: l.launch_at.toISOString(), expected_at: exp?.value ?? null, jobs: jobsBefore.map((j) => `${j.jobname}: ${j.schedule}`) };

      if (mode !== "verificar") {
        await tx`UPDATE commercial_launches SET launch_at = ${target} WHERE slug = ${C.SLUG}`;
        await tx`INSERT INTO site_settings (key, value) VALUES ('storefront_change_expected_at', ${target})
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
        await tx.unsafe(`SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('${JOB}', '${JOB_FOLLOW}')`);
        await tx`SELECT cron.schedule(${JOB}, ${expr.attempts}, ${COMMAND})`;
        await tx`SELECT cron.schedule(${JOB_FOLLOW}, ${expr.follow}, ${COMMAND})`;
        await tx`INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
                 VALUES (NULL, 'commercial_launch_reschedule', NULL, ${tx.json({ launch: C.SLUG, before, after: { launch_at: target, jobs: [`${JOB}: ${expr.attempts}`, `${JOB_FOLLOW}: ${expr.follow}`] } })})`;
      }
      const [la] = await tx`SELECT launch_at FROM commercial_launches WHERE slug = ${C.SLUG}`;
      const [ea] = await tx`SELECT value FROM site_settings WHERE key = 'storefront_change_expected_at'`;
      const jobsAfter = await tx.unsafe(`SELECT jobid, jobname, schedule, command, active FROM cron.job WHERE jobname IN ('${JOB}', '${JOB_FOLLOW}') ORDER BY jobname`);
      // Self-check: exactly the two jobs, both active, both on the tick, at the new expressions; row + announcement at the instant.
      const problems = [];
      if (mode !== "verificar") {
        if (la.launch_at.toISOString() !== target) problems.push(`launch_at is ${la.launch_at.toISOString()}`);
        if (ea?.value !== target) problems.push(`storefront_change_expected_at is ${ea?.value}`);
        if (jobsAfter.length !== 2) problems.push(`${jobsAfter.length} launch job(s) scheduled, 2 expected`);
        const want = { [JOB]: expr.attempts, [JOB_FOLLOW]: expr.follow };
        for (const j of jobsAfter) {
          if (j.schedule !== want[j.jobname]) problems.push(`${j.jobname} schedule ${j.schedule}, expected ${want[j.jobname]}`);
          if (!j.active) problems.push(`${j.jobname} inactive`);
          if (j.command !== COMMAND) problems.push(`${j.jobname} command ${j.command}`);
        }
        const [{ n }] = await tx.unsafe(`SELECT count(*)::int AS n FROM cron.job WHERE command ILIKE '%launch_0512%'`);
        if (n !== 2) problems.push(`${n} pg_cron job(s) call a launch function, 2 expected`);
        if (problems.length) throw new Error(`self-check failed, nothing kept: ${problems.join("; ")}`);
      }
      return { before, after: { launch_at: la.launch_at.toISOString(), expected_at: ea?.value ?? null, jobs: jobsAfter.map((j) => `${j.jobname}: ${j.schedule} (${j.active ? "active" : "inactive"})`) }, now: now.now };
    });
    console.log(`3-reprogramar — ${L.MODE_LABEL[mode]}`);
    console.log(`  database clock: ${out.now.toISOString()}`);
    console.log(`  BEFORE: launch ${out.before.launch_at} (${brasilia(out.before.launch_at)} Brasília) · announced ${out.before.expected_at} · ${out.before.jobs.join(" | ") || "no jobs"}`);
    if (mode === "verificar") console.log(`  WOULD SET: launch ${target} (${brasilia(target)} Brasília) · attempts "${expr.attempts}" · follow-up "${expr.follow}"`);
    else console.log(`  AFTER:  launch ${out.after.launch_at} (${brasilia(out.after.launch_at)} Brasília) · announced ${out.after.expected_at} · ${out.after.jobs.join(" | ")}`);
    if (mode === "apply") console.log("  next: rebuild the cached pages (GET /api/cron/storefront-refresh with CRON_SECRET) so they carry the new instant; then 3-agendar.js --verificar.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error("FAILED —", e.message); process.exit(1); });
