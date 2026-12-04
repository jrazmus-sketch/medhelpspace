// Karina 2026-12-04 ("Ajuste na nomenclatura das etapas do checkout"): the second checkout step and the
// tomador block are presented as "Dados da compra" — presentation only, the fields/validation/fiscal rules
// are unchanged. Her wording, verbatim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
const checkout = read("src/app/checkout/checkout-client.tsx");
const block = read("src/components/checkout/nota-fiscal-fields.tsx");

test("checkout steps: Conta → Dados da compra → Pagamento", () => {
  assert.equal((checkout.match(/\{ key: "billing", label: "Dados da compra" \}/g) ?? []).length, 2);
  assert.doesNotMatch(checkout, /label: "Nota fiscal"/);
  assert.match(checkout, /\{ key: "account", label: "Conta" \},\s*\{ key: "billing", label: "Dados da compra" \},\s*\{ key: "payment", label: "Pagamento" \}/);
});

test("the shared block: title Dados da compra + her sentence", () => {
  assert.match(block, /<h2 id="nota-title"[^>]*>\s*Dados da compra\s*<\/h2>/);
  assert.ok(block.includes("Informe os dados necessários para a emissão da sua nota fiscal."));
  assert.ok(!block.includes("A nota fiscal é emitida em nome de quem você indicar aqui."));
  // The fields themselves are untouched.
  assert.ok(block.includes("Emitir a nota para"));
  assert.ok(block.includes("Tomador da nota fiscal"));
});
