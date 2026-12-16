import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// The free "Simulado Gratuito de 100 Questões" (/simulado-revalida, lead-capture funnel)
// was retired on 2026-12-10 (site owner's decision). It must stay retired without leaving
// dead pages behind: every old address redirects (TEMPORARY, so it can be undone), the
// scheduled e-mail job and the member → funnel mirror are gone, and the other free
// resources (50 Flashcards, 15-question test) keep working untouched.
// (next.config.ts uses __dirname, so like the other config tests it is read as text.)
const APP = process.cwd();
const SRC = path.join(APP, "src");
const read = (...p: string[]) => readFileSync(path.join(APP, ...p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const config = read("next.config.ts");

test("the old addresses redirect to /revalida, TEMPORARY (307), never permanent", () => {
  const list = config.match(/const RETIRED_SIMULADO_PATHS = \[([\s\S]*?)\] as const;/);
  assert.ok(list, "RETIRED_SIMULADO_PATHS is missing from next.config.ts");
  const paths = [...list[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  for (const p of ["/simulado-revalida", "/simulado-revalida/:path*", "/simulado", "/simulado-gratis"]) {
    assert.ok(paths.includes(p), `${p} must redirect`);
  }
  // the one-click turma link of the old e-mails lived on an API route that no longer exists
  assert.ok(paths.includes("/api/leads/turma"));
  assert.match(
    config,
    /\.\.\.RETIRED_SIMULADO_PATHS\.map\(\(source\) => \(\{\s*source,\s*destination: "\/revalida",\s*permanent: false,\s*\}\)\),/,
  );
});

test("no rewrite to the retired funnel remains, and the 15-question funnel redirect is kept", () => {
  assert.doesNotMatch(config, /async rewrites\(\)/);
  assert.doesNotMatch(config, /destination: "\/simulado-revalida/);
  assert.match(
    config,
    /source: "\/simulado-honesto\/:path\*",\s*destination: "\/questoes-revalida\/:path\*",\s*permanent: true,/,
  );
});

test("the sitemap and the cron list no longer carry the retired funnel", () => {
  assert.doesNotMatch(read("src/app/sitemap.ts"), /simulado-revalida/);
  const vercel = JSON.parse(read("vercel.json")) as { crons: { path: string; schedule: string }[] };
  assert.ok(!vercel.crons.some((c) => /simulado-drip/.test(c.path)));
  // the other scheduled jobs are untouched
  const paths = vercel.crons.map((c) => c.path).sort();
  assert.deepEqual(paths, [
    "/api/cron/admin-digest",
    "/api/cron/ambassador-commissions",
    "/api/cron/clinact-subscriptions",
    "/api/cron/financeiro-backup",
    "/api/cron/flashcards-drip",
    "/api/cron/lead-drip",
    "/api/cron/lead-recovery",
    "/api/cron/lifecycle-notifications",
    "/api/cron/promotion-rollovers",
    "/api/cron/reconcile-pix",
    "/api/cron/storefront-refresh",
  ]);
});

test("the routes, the cron handler and the admin review page are gone", () => {
  assert.equal(existsSync(path.join(SRC, "app", "simulado-revalida")), false);
  assert.equal(existsSync(path.join(SRC, "app", "api", "cron", "simulado-drip")), false);
  assert.equal(existsSync(path.join(SRC, "app", "api", "leads", "turma")), false);
  assert.equal(existsSync(path.join(SRC, "app", "admin", "simulado-100")), false);
  assert.equal(existsSync(path.join(SRC, "actions", "simulado.ts")), false);
  assert.equal(existsSync(path.join(SRC, "lib", "magnet", "simulado.ts")), false);
});

test("the member → funnel mirror is gone: no module, no import, no call", () => {
  assert.equal(existsSync(path.join(SRC, "lib", "simulado", "mirror.ts")), false);
  for (const file of walk(SRC)) {
    const text = readFileSync(file, "utf8");
    const rel = path.relative(APP, file).split(path.sep).join("/");
    assert.doesNotMatch(text, /lib\/simulado\/mirror/, `${rel} imports the mirror`);
    assert.doesNotMatch(text, /mirrorQuizPageToFunnel|mirrorQuizQuestionToFunnel/, `${rel} calls the mirror`);
  }
});

test("no public page links to the retired funnel", () => {
  for (const file of walk(SRC)) {
    const text = readFileSync(file, "utf8");
    const rel = path.relative(APP, file).split(path.sep).join("/");
    // lead-sim-* e-mail defaults (dormant data) are the only place the old address may still be named
    if (rel === "src/lib/email-render.ts") continue;
    assert.doesNotMatch(text, /href=\{?["'`]\/simulado(-revalida|-gratis)?["'/?`]/, `${rel} links to the retired funnel`);
    assert.doesNotMatch(text, /(href|url|destination)\s*[:=]\s*["'`]\/simulado-revalida/, `${rel} points at the retired funnel`);
  }
});

test("the free Flashcards and the 15-question test are untouched", () => {
  for (const p of [
    "src/app/flashcards-revalida/page.tsx",
    "src/app/flashcards-gratis/page.tsx",
    "src/app/questoes-revalida/page.tsx",
    "src/app/questoes-revalida/resultado/page.tsx",
  ]) {
    assert.ok(existsSync(path.join(APP, p)), `${p} must still exist`);
  }
  // the home hero button "Fazer o simulado grátis" is the 15-question test, not the retired 100Q one
  assert.match(read("src/components/landing/hero-section.tsx"), /Fazer o simulado grátis/);
  assert.match(read("src/app/sitemap.ts"), /\$\{SITE\}\/questoes-revalida/);
  assert.match(read("src/app/sitemap.ts"), /\$\{SITE\}\/flashcards-revalida/);
});

test("the history of the funnel is kept readable by /admin/leads", () => {
  const links = read("src/lib/magnet/links.ts");
  assert.match(links, /export const SIMULADO_SOURCE = "simulado-100";/);
  assert.match(links, /simulado: "simulado",/);
  assert.equal(existsSync(path.join(SRC, "app", "api", "leads", "unsubscribe", "route.ts")), true);
});
