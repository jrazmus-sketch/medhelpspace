import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Karina 2026-11-26: the checkout's "Sair" was a <Link>; Next.js loaded it in advance and the
// account was signed out on every device without a click. Her open admin tab then refused every
// coupon save with a fixed Portuguese sentence, in an English panel.

const SRC = join(process.cwd(), "src");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(p);
  }
  return out;
}

test("no <Link> and no router.push ever points at /auth/signout", () => {
  for (const f of files(SRC)) {
    const s = readFileSync(f, "utf8");
    if (!s.includes("/auth/signout")) continue;
    assert.ok(!/<Link\b[^>]*href=["'{`]+\/auth\/signout/.test(s), `${f}: <Link> to the sign-out address`);
    assert.ok(!/router\.(push|replace|prefetch)\(\s*["'`]\/auth\/signout/.test(s), `${f}: router navigation to the sign-out address`);
  }
});

test("the sign-out address ignores a preload and ends only this browser's session", () => {
  const s = readFileSync(join(SRC, "app/auth/signout/route.ts"), "utf8");
  assert.match(s, /isPreload\(request\)\) return/);
  assert.ok(s.indexOf("isPreload(request)) return") < s.indexOf("signOut("), "the preload guard runs before the sign-out");
  for (const h of ["next-router-prefetch", "next-router-segment-prefetch", "sec-purpose"]) assert.ok(s.includes(h), h);
  assert.match(s, /signOut\(\{ scope: "local" \}\)/);
});

test("the coupons API never answers with a fixed sentence, and every key exists in both languages", () => {
  const route = readFileSync(join(SRC, "app/api/admin/coupons/route.ts"), "utf8");
  assert.ok(!/\berror: "/.test(route), "a fixed error sentence is back in the coupons route");
  const keys = new Set([...route.matchAll(/errorKey: "(\w+)"/g)].map((m) => m[1]));
  for (const k of ["errSession", "errForbidden", "errSaveFailed", "errDeleteFailed", "errNotFound", "errInvalidRequest"]) {
    assert.ok(keys.has(k), k);
  }
  for (const loc of ["pt-BR", "en"]) {
    const d = JSON.parse(readFileSync(join(SRC, `locales/admin/${loc}.json`), "utf8"));
    for (const k of [...keys, "signInAgain"]) assert.ok(typeof d.coupons[k] === "string" && d.coupons[k], `${loc}: coupons.${k}`);
  }
});

test("the coupons screen reports a refused activate/deactivate instead of ignoring it", () => {
  const s = readFileSync(join(SRC, "app/admin/coupons/coupons-client.tsx"), "utf8");
  const toggle = s.slice(s.indexOf("function toggleActive"), s.indexOf("function restore"));
  assert.match(toggle, /setRowError\(await refusal\(res\)\)/);
  assert.match(s, /res\.status === 401\) setSessionEnded\(true\)/);
});
