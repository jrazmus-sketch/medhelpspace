// Financeiro v3 — Etapa 1 (Documentos e despesas), Karina 2026-12-16 (msg 1a280b8ed535ca44).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import {
  addMonths,
  detectContentType,
  dueDateFor,
  isFinanceRole,
  monthsBetween,
  parseBRLToCents,
  possibleDuplicates,
  recurrenceMonths,
  safeOriginalFilename,
} from "@/lib/financeiro/rules";

const APP = path.resolve(import.meta.dirname, "..");
const SRC = path.join(APP, "src");
const ROOT = path.resolve(APP, "..");

describe("access: only super_admin and billing_admin", () => {
  test("roles", () => {
    assert.equal(isFinanceRole("super_admin"), true);
    assert.equal(isFinanceRole("billing_admin"), true);
    for (const r of ["content_admin", "support_admin", "member", "", null, undefined]) assert.equal(isFinanceRole(r as string), false);
  });

  test("every server action re-checks the role before anything else", () => {
    const src = readFileSync(path.join(SRC, "actions", "financeiro.ts"), "utf8").replace(/\r\n/g, "\n");
    const parts = src.split(/(?=export async function )/).filter((p) => p.startsWith("export async function "));
    assert.ok(parts.length >= 15, `found ${parts.length} actions`);
    for (const part of parts) {
      const name = /export async function (\w+)/.exec(part)![1];
      const firstAwait = /await [\w.]+\(/.exec(part)?.[0];
      assert.equal(firstAwait, "await ctxOrFail(", `${name} must check the role before anything else`);
    }
  });

  test("Etapas 2–5 actions also check the role before anything else", () => {
    for (const file of ["financeiro-tributos.ts", "financeiro-receitas.ts", "financeiro-exportacao.ts"]) {
      const src = readFileSync(path.join(SRC, "actions", file), "utf8").replace(/\r\n/g, "\n");
      assert.ok(src.startsWith('"use server";'), `${file} is a server-actions file`);
      const parts = src.split(/(?=export async function )/).filter((p) => p.startsWith("export async function "));
      assert.ok(parts.length >= 4, `${file}: found ${parts.length} actions`);
      for (const part of parts) {
        const name = /export async function (\w+)/.exec(part)![1];
        const firstAwait = /await [\w.]+\(/.exec(part)?.[0];
        assert.equal(firstAwait, "await getFinanceCtx(", `${file} ${name} must check the role before anything else`);
        assert.match(part, /if \(!ctx\) return fail\("unauthorized"\)/, `${file} ${name} refuses without the role`);
      }
    }
  });

  test("every Financeiro page checks the role on the server", () => {
    const dir = path.join(SRC, "app", "admin", "financeiro");
    if (!existsSync(dir)) return; // screens arrive in the same stage
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
    for (const f of walk(dir).filter((f) => /[\\/]page\.tsx$/.test(f))) {
      const src = readFileSync(f, "utf8");
      assert.match(src, /getFinanceCtx\(\)/, `${path.relative(SRC, f)} must call getFinanceCtx()`);
      assert.match(src, /redirect\(/, `${path.relative(SRC, f)} must redirect when not allowed`);
    }
  });

  test("no browser code reads Financeiro tables", () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
    for (const f of walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f))) {
      const src = readFileSync(f, "utf8");
      if (!/["']fin_[a-z_]+["']/.test(src)) continue;
      assert.doesNotMatch(src, /^["']use client["']/m, `${path.relative(SRC, f)} is client code and names a fin_ table`);
      assert.doesNotMatch(src, /lib\/supabase\/client/, `${path.relative(SRC, f)} uses the browser client`);
    }
  });

  test("the schema gives anon / authenticated nothing and refuses deletes", () => {
    const sql = readFileSync(path.join(ROOT, "schema-patch-financeiro-etapa1-2026-12-16.sql"), "utf8");
    assert.match(sql, /REVOKE ALL ON %I FROM PUBLIC, anon, authenticated/);
    assert.match(sql, /GRANT SELECT, INSERT, UPDATE ON %I TO service_role/);
    assert.doesNotMatch(sql, /GRANT[^;]*DELETE[^;]*fin_/);
    assert.match(sql, /BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_refuse_delete\(\)/);
    assert.match(sql, /'financeiro-documentos', 'financeiro-documentos', false/);
    assert.doesNotMatch(sql, /CREATE POLICY/);
  });
});

describe("file checks by real content (plan v3 item 18)", () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  const ascii = (s: string) => new TextEncoder().encode(s);
  test("accepted types", () => {
    assert.equal(detectContentType(ascii("%PDF-1.7\n...")), "application/pdf");
    assert.equal(detectContentType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), "image/png");
    assert.equal(detectContentType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10)), "image/jpeg");
    assert.equal(detectContentType(ascii('<?xml version="1.0"?><NFSe/>')), "application/xml");
    assert.equal(detectContentType(new Uint8Array([0xef, 0xbb, 0xbf, ...ascii('\n <?xml version="1.0"?>')])), "application/xml");
    assert.equal(detectContentType(ascii("<CompNfse xmlns='x'>")), "application/xml");
  });
  test("a renamed file is refused (fake extension)", () => {
    assert.equal(detectContentType(ascii("MZ\x90\x00 executable")), null); // .exe renamed to .pdf
    assert.equal(detectContentType(bytes(0x50, 0x4b, 0x03, 0x04)), null); // zip / docx
    assert.equal(detectContentType(ascii("hello world")), null);
    assert.equal(detectContentType(new Uint8Array([0x3c, 0x61, 0x00, 0x00])), null); // "<a" then binary
    assert.equal(detectContentType(new Uint8Array()), null);
  });
  test("names keep no CPF", () => {
    assert.equal(safeOriginalFilename("recibo 123.456.789-09 maio.pdf"), "recibo [cpf] maio.pdf");
    assert.equal(safeOriginalFilename("12345678909.pdf"), "[cpf].pdf");
    assert.equal(safeOriginalFilename("C:\\fakepath\\nota fiscal.pdf"), "nota fiscal.pdf");
    assert.equal(safeOriginalFilename(""), "arquivo");
  });
});

describe("amounts, months, recurrences", () => {
  test("BRL parsing", () => {
    assert.equal(parseBRLToCents("1.234,56"), 123456);
    assert.equal(parseBRLToCents("R$ 89,90"), 8990);
    assert.equal(parseBRLToCents("1234.5"), 123450);
    assert.equal(parseBRLToCents("1.000"), 100000);
    assert.equal(parseBRLToCents("0"), null);
    assert.equal(parseBRLToCents("-5"), null);
    assert.equal(parseBRLToCents("abc"), null);
  });
  test("months", () => {
    assert.equal(addMonths("2026-12", 1), "2027-01");
    assert.equal(addMonths("2027-01", -1), "2026-12");
    assert.deepEqual(monthsBetween("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
    assert.equal(dueDateFor("2027-02", 31), "2027-02-28");
    assert.equal(dueDateFor("2028-02", 30), "2028-02-29");
    assert.equal(dueDateFor("2027-03", null), null);
  });
  test("recurrence occurrences up to the next month; annual; ended; inactive", () => {
    const base = { frequency: "mensal" as const, start_month: "2026-10-01", end_month: null, active: true };
    assert.deepEqual(recurrenceMonths(base, "2027-01"), ["2026-10", "2026-11", "2026-12", "2027-01"]);
    assert.deepEqual(recurrenceMonths({ ...base, end_month: "2026-11-01" }, "2027-01"), ["2026-10", "2026-11"]);
    assert.deepEqual(recurrenceMonths({ ...base, frequency: "anual", start_month: "2025-03-01" }, "2027-01"), ["2025-03", "2026-03"]);
    assert.deepEqual(recurrenceMonths({ ...base, active: false }, "2027-01"), []);
    assert.deepEqual(recurrenceMonths({ ...base, start_month: "2027-05-01" }, "2027-01"), []);
    assert.equal(recurrenceMonths({ ...base, start_month: "2020-01-01" }, "2027-01").length, 36);
  });
  test("duplicate warning: same supplier, amount, date within 7 days, not cancelled", () => {
    const existing = [
      { id: 1, code: "DES-2027-0001", supplier_id: 5, amount_cents: 1000, expense_date: "2027-01-10", status: "confirmada" },
      { id: 2, code: "DES-2027-0002", supplier_id: 5, amount_cents: 1000, expense_date: "2027-01-30", status: "confirmada" },
      { id: 3, code: "DES-2027-0003", supplier_id: 5, amount_cents: 1000, expense_date: "2027-01-12", status: "cancelada" },
      { id: 4, code: "DES-2027-0004", supplier_id: 6, amount_cents: 1000, expense_date: "2027-01-10", status: "confirmada" },
    ];
    const hits = possibleDuplicates({ supplier_id: 5, amount_cents: 1000, expense_date: "2027-01-14" }, existing);
    assert.deepEqual(hits.map((h) => h.code), ["DES-2027-0001"]);
    assert.deepEqual(possibleDuplicates({ id: 1, supplier_id: 5, amount_cents: 1000, expense_date: "2027-01-10" }, existing), []);
    assert.deepEqual(possibleDuplicates({ supplier_id: null, amount_cents: 1000, expense_date: "2027-01-10" }, existing), []);
  });
});
