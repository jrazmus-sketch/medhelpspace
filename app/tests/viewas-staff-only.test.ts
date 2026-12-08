import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// The "Ver como" cookie (mhs-viewas) is set only by an admin action, but any member can write a cookie by hand.
// Before 2026-12-08 get60dAccess() honoured it for everyone, so a member who set mhs-viewas=unlocked opened the
// MedHelp 60D (MemoreCards, Simulados 100Q) before the turma's unlock date. Every reader must gate it on staff.
const SRC = path.join(process.cwd(), "src");
const read = (p: string) => readFileSync(p, "utf8").split("\r\n").join("\n");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

test("get60dAccess honours the view-as cookie only for staff", () => {
  const s = read(path.join(SRC, "lib", "medhelp-60d.ts"));
  assert.match(s, /\(await isViewerStaff\(\)\)\s*\?\s*parseViewAs\(/);
});

test("every member-facing reader of the view-as cookie gates it on staff", () => {
  const offenders = walk(SRC)
    .filter((p) => !p.endsWith(path.join("lib", "viewas.ts")))
    .filter((p) => !p.endsWith(path.join("components", "layout", "admin-bar-server.tsx"))) // rendered for staff only
    .filter((p) => /parseViewAs\(/.test(read(p)))
    .filter((p) => !/isViewerStaff\(\)\)\s*\?\s*parseViewAs\(/.test(read(p)))
    .map((p) => path.relative(SRC, p));
  assert.deepEqual(offenders, []);
});
