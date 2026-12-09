import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

// Karina 2026-12-09 §8: an order kept after the administrator deleted the member's account (orders.user_id → NULL)
// stays manageable in Financeiro. A NULL id in the profiles lookup (`in`) makes PostgREST reject the whole batch of 200
// ("invalid input syntax for type uuid"), which blanked the e-mail of every other buyer in that batch.

const page = readFileSync(path.join(process.cwd(), "src", "app", "admin", "billing", "page.tsx"), "utf8");

test("Financeiro: deleted accounts (user_id NULL) are left out of the profiles lookup", () => {
  assert.match(page, /const userIds = \[\.\.\.new Set\(orders\.map\(\(o\) => o\.user_id\)\.filter\(\(u\): u is string => !!u\)\)\];/);
  assert.match(page, /const account = o\.user_id \? profileMap\.get\(o\.user_id\) : undefined;/);
});

test("Financeiro: a deleted account's order shows the e-mail copied onto it when the account was deleted", () => {
  assert.match(page, /tomador_document, customer_email"/);
  assert.match(page, /email: account\?\.email \?\? o\.customer_email \?\? "—",/);
});
