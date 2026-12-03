import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";

// The scheduled launch of 05/12 (Karina 2026-12-01, msg 1a233abd5c1c4b2a): pg_cron calls
// launch_0512_scheduled_tick() each minute of 00h00–00h59 Brasília (+ a follow-up 01h00–01h10).
// (1) Whatever attempt the launch goes in on, the price pages are rebuilt at once (pg_net → the public
//     /api/storefront-sync). (2) If none goes in by 00h59, the super_admins get ONE alert e-mail
//     (pg_net → the public /api/launch-alert), the old offer stays and nothing else is tried.

const ROOT = path.join(process.cwd(), "..");
const read = (...p: string[]) => readFileSync(path.join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8").replace(/\r\n/g, "\n");
const PATCH = read("schema-patch-lancamento-0512-agendamento.sql");
const ROLLBACK = read("schema-patch-lancamento-0512-agendamento-rollback.sql");
const TICK = PATCH.slice(PATCH.indexOf("CREATE OR REPLACE FUNCTION public.launch_0512_scheduled_tick()"), PATCH.indexOf("END $tick$;"));
const SYNC = src("app/api/storefront-sync/route.ts");
const ALERT = src("app/api/launch-alert/route.ts");
const AGENDAR = read("scripts", "lancamento-0512", "3-agendar.js");

const code = (s: string) => s.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");

// ── the tick ─────────────────────────────────────────────────────────────────────────────────────

test("the tick never raises: no RAISE, and each part has its own exception block", () => {
  assert.doesNotMatch(TICK, /\bRAISE\b/);
  const blocks = TICK.match(/EXCEPTION WHEN others THEN/g) ?? [];
  assert.ok(blocks.length >= 6, `read, attempt, re-read, refresh, alert, log — got ${blocks.length}`);
  // The attempt is a sub-block of its own: a fault in the refresh / alert / log parts can never undo it.
  assert.match(TICK, /BEGIN\n\s+v_res := launch_0512_apply\(false, 'pg_cron'\);[\s\S]*?EXCEPTION WHEN others THEN\n\s+v_outcome := 'failed'; v_error := SQLERRM;\n\s+END;/);
});

test("attempts only while never applied and only inside [launch_at, launch_at + 60 min) — 00h00 to 00h59", () => {
  assert.match(TICK, /c_attempts constant interval := interval '60 minutes'/);
  assert.match(TICK, /IF l\.applied_at IS NOT NULL THEN[\s\S]*?ELSIF clock_timestamp\(\) < l\.launch_at THEN\n\s+v_outcome := 'waiting';\n\s+ELSIF clock_timestamp\(\) >= l\.launch_at \+ c_attempts THEN\n\s+v_outcome := 'window_closed';\n\s+ELSE\n\s+v_attempted := true;/);
  assert.equal((TICK.match(/launch_0512_apply\(/g) ?? []).length, 1, "one call site, behind the window check");
  assert.match(TICK, /launch_0512_apply\(false, 'pg_cron'\)/, "never forced");
  assert.doesNotMatch(TICK, /launch_0512_undo/, "the scheduler never undoes anything");
});

test("the refresh is asked once the launch is in, by whoever applied it, until a 200 is seen", () => {
  assert.match(TICK, /IF v_found AND l\.applied_at IS NOT NULL AND l\.undone_at IS NULL THEN/);
  assert.match(TICK, /net\.http_get\(v_site \|\| '\/api\/storefront-sync'/);
  assert.match(TICK, /IF v_status = 200 THEN\n\s+v_refresh_state := 'confirmed';/);
  assert.match(TICK, /t\.refresh_state = 'confirmed' AND t\.at >= l\.applied_at/, "a confirmation belongs to this application");
});

test("the alert is asked only when the launch is still not in at launch_at + 59 min, and until the route answers 200", () => {
  assert.match(TICK, /c_alert\s+constant interval := interval '59 minutes'/);
  assert.match(TICK, /IF v_found AND l\.applied_at IS NULL AND clock_timestamp\(\) >= l\.launch_at \+ c_alert THEN/);
  assert.match(TICK, /net\.http_post\(v_site \|\| '\/api\/launch-alert'/);
  assert.match(TICK, /IF v_status = 200 THEN\n\s+v_alert_state := 'sent';/, "a 204 (not due yet) is asked again");
  // The alert part runs AFTER the attempt: the 03:59 run alerts only once its own attempt failed.
  assert.ok(TICK.indexOf("launch_0512_apply(") < TICK.indexOf("/api/launch-alert"));
});

test("patch: additive, pg_net, server-only objects; the rollback leaves pg_net installed", () => {
  assert.match(PATCH, /CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;/);
  assert.match(PATCH, /REVOKE EXECUTE ON FUNCTION public\.launch_0512_scheduled_tick\(\) FROM PUBLIC, anon, authenticated, service_role;/);
  assert.match(PATCH, /REVOKE ALL ON public\.commercial_launch_ticks FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(code(PATCH), /\b(DROP|DELETE|TRUNCATE|ALTER TABLE public\.(?!commercial_launch_ticks))\b/);
  assert.doesNotMatch(PATCH, /^\s*(BEGIN|COMMIT);/m, "run-sql.js already wraps the file in one transaction");
  assert.doesNotMatch(code(ROLLBACK), /DROP EXTENSION/);
  assert.match(ROLLBACK, /DROP FUNCTION IF EXISTS public\.launch_0512_scheduled_tick\(\);/);
});

// ── the routes ───────────────────────────────────────────────────────────────────────────────────

test("/api/storefront-sync takes no input and runs the same body as the pages' own refresh", () => {
  assert.match(SYNC, /export async function GET\(\) \{/, "no request parameter");
  assert.doesNotMatch(SYNC, /request|searchParams|headers\(\)|cookies\(\)|params/);
  assert.match(SYNC, /refreshStorefrontIfDue\(\)/);
  assert.match(src("actions/storefront-sync.ts"), /refreshStorefrontIfDue\(\)/);
  assert.match(SYNC, /status: r\.ok \? 200 : 503/, "a failed claim is not a confirmation");
  assert.match(SYNC, /export const dynamic = "force-dynamic"/);
});

test("/api/launch-alert takes no input, decides from the launch row alone, and alerts once", () => {
  assert.match(ALERT, /export async function POST\(\) \{/, "no request parameter");
  assert.doesNotMatch(code(ALERT), /request\.|searchParams|headers\(\)|cookies\(\)|req\./);
  assert.match(ALERT, /if \(!launch \|\| launch\.applied_at\) return new NextResponse\(null, \{ status: 204/);
  assert.match(ALERT, /const WINDOW_MS = 59 \* 60 \* 1000;/);
  assert.match(ALERT, /if \(Date\.now\(\) < Date\.parse\(launchAt\) \+ WINDOW_MS\) return new NextResponse\(null, \{ status: 204/);
  assert.match(ALERT, /context_id: CONTEXT_ID/);
  assert.match(ALERT, /if \(cErr\.code === "23505"\) return NextResponse\.json\(\{ alerted: false, reason: "already_sent" \}/);
  assert.match(ALERT, /\.eq\("role", "super_admin"\)/, "every super_admin, whatever their notification preferences");
  assert.match(ALERT, /await Promise\.all\(recipients\.map\(\(to\) => sendEmailRaw/, "awaited: serverless");
  assert.match(ALERT, /if \(sent === 0\) \{[\s\S]*?\.delete\(\)\.eq\("id", claim\.id\)[\s\S]*?status: 502/, "nobody told → claim released, retried");
  assert.match(ALERT, /lastError: escapeHtml\(lastError\)/, "the database error text is escaped in the e-mail");
  assert.doesNotMatch(code(ALERT), /\.insert\([^)]*email/);
});

test("her wording: the old offer stays and nothing else is tried", () => {
  assert.match(ALERT, /a oferta anterior continua integralmente disponível/);
  assert.match(ALERT, /Nenhuma outra tentativa será feita automaticamente\./);
  assert.match(ALERT, /Nenhuma das tentativas automáticas entre \{\{windowStart\}\} e \{\{windowEnd\}\} \(horário de Brasília\)/);
});

// ── the scheduler script ─────────────────────────────────────────────────────────────────────────

test("3-agendar: the jobs call the tick; the follow-up window never attempts; --site is checked and pre-flighted", () => {
  assert.match(AGENDAR, /const COMMAND = "SELECT public\.launch_0512_scheduled_tick\(\)";/);
  assert.match(AGENDAR, /const DEFAULT_EXPR = L\.cronForLaunch\(C\.LAUNCH_AT\);/, "cron defaults derived from the one instant");
  const L = createRequire(import.meta.url)(path.join(ROOT, "scripts", "lancamento-0512", "lib.js"));
  assert.deepEqual(L.cronForLaunch("2026-12-04T16:00:00.000Z"), { attempts: "* 16 4 12 *", follow: "0-10 17 4 12 *" });
  assert.deepEqual(L.cronForLaunch("2026-12-05T03:00:00.000Z"), { attempts: "* 3 5 12 *", follow: "0-10 4 5 12 *" });
  assert.throws(() => L.cronForLaunch("2026-12-04T16:30:00.000Z"), /whole hour/);
  assert.throws(() => L.cronForLaunch("2026-12-04T23:00:00.000Z"), /23:00/);
  assert.match(AGENDAR, /if \(u\.protocol !== "https:"\) return/);
  assert.match(AGENDAR, /return local \? null : `--site \$\{u\.hostname\} is a local server — refused for a production database`/);
  assert.match(AGENDAR, /pg_net is not installed/);
  assert.match(AGENDAR, /pre = await preflight\(site\);/);
  assert.doesNotMatch(AGENDAR, /method: "POST"/, "the pre-flight never POSTs the alert route");
});

test("3-agendar refuses a production arm without https before connecting anywhere it should not", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "lancamento-0512", "3-agendar.js"), "--db", "postgresql://postgres:x@db.example.invalid:5432/postgres", "--apply"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /REFUSED: db\.example\.invalid is not a local database/);
});
