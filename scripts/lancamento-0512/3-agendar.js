#!/usr/bin/env node
// The scheduled form of step 3 (Karina 2026-12-01: approved, with two conditions — msg 1a233abd5c1c4b2a).
// Two pg_cron jobs call public.launch_0512_scheduled_tick() (schema-patch-lancamento-0512-agendamento.sql):
//   (instant from config.js LAUNCH_AT — 04/12 16:00 UTC = 13h00 Brasília since Karina 2026-12-03)
//   "lancamento-0512"                 every minute of the launch hour (e.g. 16:00–16:59 UTC = 13h00–13h59 Brasília):
//                                     attempts launch_0512_apply; the first call at/after the instant applies
//                                     the launch, a failed one applies nothing and the next minute retries.
//   "lancamento-0512-acompanhamento"  minutes 0–10 of the next hour: follow-up only (NEVER an attempt after hh:59):
//                                     confirms the page rebuild, or delivers the alert if 03:59 asked for it.
// Right after the launch commits (any attempt, or a manual 3-lancar run), the tick asks the site to rebuild
// the price pages (GET <site>/api/storefront-sync, via pg_net) until a 200 is seen. If nothing went in by
// 00h59 it asks the site to alert the super_admins (POST <site>/api/launch-alert) until a 200 is seen.
// It can be armed TOGETHER with the manual run (3-lancar.js --apply --aguardar): both queue on one row.
//
// Needs pg_cron and pg_net (the patch creates pg_net). pg_cron fires at second 0 by the database clock.
//
//   node scripts/lancamento-0512/3-agendar.js --db <url> --verificar                     jobs, ticks, requests
//   node scripts/lancamento-0512/3-agendar.js --db <url> --apply --site <url>            schedule (replaces the jobs)
//   node scripts/lancamento-0512/3-agendar.js --db <url> --apply --remover               unschedule (after the launch)
//   --cron "<expr>" / --cron-acompanhamento "<expr>"   other schedules (rehearsal).
//   production: --i-have-authorization and --site https://www.medhelpspace.com.br (https only).

"use strict";
const L = require("./lib");
const C = require("./config");
const args = L.parseArgs();
const { url, local, mode } = L.resolveMode(args, { name: "3-agendar" });
const JOB = "lancamento-0512";
const JOB_FOLLOW = "lancamento-0512-acompanhamento";
const DEFAULT_EXPR = L.cronForLaunch(C.LAUNCH_AT); // derived from config.js — never a second copy of the instant
const EXPR = args.values.cron ?? DEFAULT_EXPR.attempts;
const EXPR_FOLLOW = args.values["cron-acompanhamento"] ?? DEFAULT_EXPR.follow;
const COMMAND = "SELECT public.launch_0512_scheduled_tick()";
const REMOVE = args.flags.has("remover");
const LOCAL_SITE_HOSTS = new Set(["localhost", "127.0.0.1", "host.docker.internal"]);

/** The site the database will call. Production: https only, no local host. Local DB: may be a local server. */
function checkSite(raw) {
  if (!raw) return "--site <url> is required with --apply (production: https://www.medhelpspace.com.br)";
  let u;
  try { u = new URL(raw); } catch { return `--site "${raw}" is not a URL`; }
  if (u.pathname !== "/" || u.search || u.hash) return `--site must be the bare origin (got "${raw}")`;
  if (LOCAL_SITE_HOSTS.has(u.hostname)) return local ? null : `--site ${u.hostname} is a local server — refused for a production database`;
  if (u.protocol !== "https:") return `--site must be https (got "${raw}")`;
  return null;
}

/** Both routes answer before the database is told to call them (from this machine, host.docker.internal = localhost). */
async function preflight(site) {
  const base = site.replace("//host.docker.internal", "//localhost");
  const out = [];
  const a = await fetch(`${base}/api/storefront-sync`, { headers: { "User-Agent": "medhelpspace-launch-scheduler" } });
  const body = await a.text();
  out.push(`GET  /api/storefront-sync → ${a.status} ${body.slice(0, 120)}`);
  if (a.status !== 200 || !/"refreshed"/.test(body)) throw new Error(`pre-flight: /api/storefront-sync answered ${a.status} — is the release deployed?\n  ${out.join("\n  ")}`);
  // GET on a POST-only route: 405 proves the route is deployed WITHOUT calling it (a POST after the window would alert).
  const b = await fetch(`${base}/api/launch-alert`, { headers: { "User-Agent": "medhelpspace-launch-scheduler" } });
  out.push(`GET  /api/launch-alert → ${b.status} (405 expected: the route exists, nothing was asked of it)`);
  if (b.status !== 405) throw new Error(`pre-flight: /api/launch-alert answered ${b.status} to a GET (405 expected) — is the release deployed?\n  ${out.join("\n  ")}`);
  return out;
}

async function main() {
  const sql = L.connect(url);
  try {
    const [ext] = await sql`SELECT extversion FROM pg_extension WHERE extname = 'pg_cron'`;
    if (!ext) { console.log("pg_cron is NOT installed on this database — the scheduled form is unavailable (use 3-lancar.js --apply --aguardar)."); process.exitCode = 1; return; }
    const [net] = await sql`SELECT extversion FROM pg_extension WHERE extname = 'pg_net'`;
    const [fn] = await sql`SELECT to_regprocedure('public.launch_0512_scheduled_tick()') IS NOT NULL AS ok`;
    const [tz] = await sql`SELECT current_setting('cron.timezone', true) AS tz, current_setting('cron.database_name', true) AS db`;
    if (tz.tz && !/^(GMT|UTC|Etc\/UTC|Etc\/GMT)$/i.test(tz.tz)) {
      console.log(`cron.timezone is "${tz.tz}" — the schedules "${EXPR}" / "${EXPR_FOLLOW}" assume UTC/GMT. Refusing.`);
      process.exitCode = 1;
      return;
    }
    const site = args.values.site ? args.values.site.replace(/\/+$/, "") : null;
    let pre = [];
    if (mode !== "verificar" && !REMOVE) {
      const bad = checkSite(args.values.site);
      if (bad) { console.log(`REFUSED: ${bad}`); process.exitCode = 2; return; }
      if (!net || !fn.ok) {
        console.log(`REFUSED: ${!net ? "pg_net is not installed" : "launch_0512_scheduled_tick() is missing"} — apply schema-patch-lancamento-0512-agendamento.sql first.`);
        process.exitCode = 1;
        return;
      }
      pre = await preflight(site);
    }
    const out = await L.runTx(sql, mode, async (tx) => {
      if (mode !== "verificar") {
        await tx.unsafe(`SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('${JOB}', '${JOB_FOLLOW}')`);
        if (!REMOVE) {
          await tx`INSERT INTO site_settings (key, value) VALUES ('launch_0512_site_url', ${site})
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
          await tx`SELECT cron.schedule(${JOB}, ${EXPR}, ${COMMAND})`;
          await tx`SELECT cron.schedule(${JOB_FOLLOW}, ${EXPR_FOLLOW}, ${COMMAND})`;
        }
      }
      const jobs = await tx.unsafe(`SELECT jobid, jobname, schedule, command, active, username FROM cron.job WHERE jobname IN ('${JOB}', '${JOB_FOLLOW}') ORDER BY jobname`);
      const ids = jobs.map((j) => Number(j.jobid));
      const hasTicks = (await tx`SELECT to_regclass('public.commercial_launch_ticks') IS NOT NULL AS ok`)[0].ok;
      const ticks = hasTicks
        ? await tx`SELECT id, at, attempted, outcome, left(error, 160) AS error, refresh_state, refresh_request_id, alert_state, alert_request_id
                     FROM commercial_launch_ticks WHERE launch_slug = 'lancamento-0512' ORDER BY at DESC LIMIT 25`
        : null;
      const reqIds = (ticks ?? []).flatMap((t) => [t.refresh_request_id, t.alert_request_id]).filter((x) => x != null).map(Number);
      return {
        jobs,
        site: (await tx`SELECT value FROM site_settings WHERE key = 'launch_0512_site_url'`)[0]?.value ?? null,
        launch: await tx`SELECT slug, launch_at, applied_at, applied_by, undone_at FROM commercial_launches ORDER BY launch_at DESC LIMIT 1`,
        // Runs of the CURRENT jobs only, newest 20 so the run that applied the launch is still listed after the no-op minutes.
        runs: ids.length
          ? await tx`SELECT d.jobid, d.start_time, d.end_time, d.status, left(d.return_message, 200) AS message FROM cron.job_run_details d WHERE d.jobid IN ${tx(ids)} ORDER BY d.start_time DESC LIMIT 20`
          : [],
        ticks,
        responses: net && reqIds.length
          ? await tx`SELECT id, status_code, timed_out, left(error_msg, 120) AS error, left(content, 160) AS content, created FROM net._http_response WHERE id IN ${tx(reqIds)} ORDER BY id`
          : [],
      };
    });
    console.log(`pg_cron ${ext.extversion} · pg_net ${net ? net.extversion : "NOT INSTALLED"} · tick function ${fn.ok ? "present" : "MISSING"} — ${L.MODE_LABEL[mode]} — cron.timezone ${tz.tz ?? "(unset)"}, cron.database_name ${tz.db ?? "(unset)"}`);
    for (const p of pre) console.log(`  pre-flight ${p}`);
    console.log(`  site the database calls: ${out.site ?? "(not set)"}`);
    console.log(out.jobs.length ? out.jobs.map((j) => `  job ${j.jobid} "${j.jobname}": ${j.schedule}  →  ${j.command}  (${j.active ? "active" : "inactive"}, runs as ${j.username})`).join("\n") : "  no job scheduled for the launch");
    const l = out.launch[0];
    if (l) console.log(`  launch row ${l.slug}: instant ${L.iso(l.launch_at)}, applied ${l.applied_at ? `${L.iso(l.applied_at)} by ${l.applied_by}` : "no"}${l.undone_at ? `, undone ${L.iso(l.undone_at)}` : ""}`);
    for (const r of out.runs) console.log(`  run job ${r.jobid} ${L.iso(r.start_time)} → ${r.status}: ${r.message ?? ""}`);
    if (out.ticks === null) console.log("  ticks: table commercial_launch_ticks missing (patch not applied)");
    else if (!out.ticks.length) console.log("  ticks: none yet");
    for (const t of out.ticks ?? []) {
      console.log(`  tick ${t.id} ${L.iso(t.at)} ${t.attempted ? "ATTEMPT " : ""}${t.outcome}${t.error ? ` — ${t.error}` : ""}` +
        `${t.refresh_state ? ` · refresh ${t.refresh_state}${t.refresh_request_id ? ` #${t.refresh_request_id}` : ""}` : ""}` +
        `${t.alert_state ? ` · alert ${t.alert_state}${t.alert_request_id ? ` #${t.alert_request_id}` : ""}` : ""}`);
    }
    for (const r of out.responses) console.log(`  request #${r.id}: ${r.status_code ?? "-"}${r.timed_out ? " TIMED OUT" : ""}${r.error ? ` ${r.error}` : ""} ${r.content ?? ""}`);
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error("FAILED —", e.message); process.exit(1); });
