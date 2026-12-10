import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TIPS, tipBody } from "@/lib/onboarding/tips";

// Karina 2026-12-09 ("Possível falha de permissões na Revisão", reply of 22h17):
//  item 1 — "Visualizando como membro" respects the chosen turma's permissions in full, including a direct address
//           to a MedHelp 60D page; leaving view-as gives the admin everything back at once.
//  item 2 — while the 60D is closed the Revisão "Dica rápida" leaves out "Reler memorecards"; after the opening the
//           usual text shows again. Presentation only.
const SRC = path.join(process.cwd(), "src");
const read = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf8").split("\r\n").join("\n");

test("item 1: the staff bypass of the module gate stops while previewing a turma whose 60D is closed", () => {
  const s = read("lib", "membership-gate.ts");
  const staff = s.slice(s.indexOf("if (await isViewerStaff())"));
  assert.match(
    staff,
    /contentModuleId === MEDHELP_60D_MODULE_ID\s*&&\s*\(await staffPreviewingCohort\(\)\)\s*&&\s*!\(await get60dAccess\(\)\)\.unlocked/,
  );
  assert.match(staff, /redirect\("\/app\/acesso-encerrado\?motivo=modulo-bloqueado"\)/);
});

test("item 1: the view-as reader is gated on staff (a member's hand-written cookie does nothing)", () => {
  const s = read("lib", "viewas-server.ts");
  assert.match(s, /\(await isViewerStaff\(\)\)\s*\?\s*parseViewAs\(/);
  assert.match(s, /\?\.type === "cohort"/);
});

test("item 1: drafts are not shown to an admin who is previewing a turma", () => {
  assert.match(read("lib", "membership-gate.ts"), /export async function mayPreviewDrafts\(\)/);
  for (const f of [
    ["app", "app", "[specialty]", "[slug]", "page.tsx"],
    ["app", "app", "revisao", "sessao", "page.tsx"],
  ]) {
    const s = read(...f);
    assert.match(s, /mayPreviewDrafts\(\)/, f.join("/"));
    assert.doesNotMatch(s, /isViewerAdmin\(\)/, f.join("/"));
  }
});

test("item 2: closed 60D → the Revisão tip without 'Reler memorecards'; open → Karina's usual text", () => {
  const t = TIPS.revisao;
  assert.match(t.body, /Reler memorecards/);
  assert.ok(t.bodyWhen60dClosed);
  assert.doesNotMatch(t.bodyWhen60dClosed!, /memorecard/i);
  assert.equal(
    t.bodyWhen60dClosed,
    "Aqui voltam, na hora certa, as questões e flashcards que você já estudou. **Revisar hoje** traz o que está no ponto; **Só as que errei** recupera os erros; e **Pontos fracos** foca nas especialidades mais frágeis.",
  );
  assert.deepEqual(tipBody(t, "onboarding", true), { k: "onboarding.revisao.body_60d_bloqueado", fallback: t.bodyWhen60dClosed });
  assert.deepEqual(tipBody(t, "onboarding", false), { k: "onboarding.revisao.body", fallback: t.body });
  // A tip without a variant is the same whether the 60D is open or closed.
  assert.deepEqual(tipBody(TIPS.welcome, "onboarding", true), tipBody(TIPS.welcome, "onboarding", false));
});

test("item 2: both surfaces of the tip (the box on /app/revisao and the guide /app/comecar) pick the variant", () => {
  assert.match(read("components", "onboarding", "coachmark.tsx"), /tipBody\(tip, prefix, d60Closed\)/);
  assert.match(read("app", "app", "revisao", "page.tsx"), /coachKey="revisao" d60Closed=\{d60Closed\}/);
  assert.match(read("app", "app", "comecar", "page.tsx"), /tipBody\(/);
});
