import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compareTopicNames, isAlphabeticalHubView, nextTopic, sortTopics, sortTopicsByArea } from "@/lib/topic-order";

// Karina 2026-11-29: the lists of topics inside each area and specialty are shown in alphabetical
// order — Questões, Resumos Narrativos, Fórmula MedHelp, Flashcards, AudioCards and MedVoice, and
// the areas inside Outros. Automatic and permanent, in the presentation layer ONLY: nothing stored
// changes. The mini simulados and every list with a set sequence keep their order.

test("accents and capitals do not move a topic; numbers sort as numbers", () => {
  const names = ["Úlcera Péptica", "asma", "Zika", "Ética Médica", "Anemias", "Icterícia Neonatal", "Íleo", "DPOC", "Câncer de Mama", "Cancer Gástrico"];
  assert.deepEqual(sortTopics(names, (n) => n), [
    "Anemias", "asma", "Câncer de Mama", "Cancer Gástrico", "DPOC", "Ética Médica", "Icterícia Neonatal", "Íleo", "Úlcera Péptica", "Zika",
  ]);
  assert.equal(compareTopicNames("Úlcera", "ulcera"), 0);
  assert.deepEqual(sortTopics(["Tema 10", "Tema 2", "Tema 1"], (n) => n), ["Tema 1", "Tema 2", "Tema 10"]);
  assert.deepEqual(sortTopics(["  Bronquiolite", "Asma"], (n) => n), ["Asma", "  Bronquiolite"], "leading spaces do not count");
});

test("her example — Pediatria Questões — comes out in alphabetical order", () => {
  const cards = ["Aleitamento Materno", "Sepse Neonatal", "Cardiopatia Congenita", "Cirurgia Pediatrica", "Doença de Kawasaki", "Constipação Intestinal na Infância", "Infecções Congênitas", "Sepse na Infância", "Bronquiolite", "Síndrome Inflamatória Multissistêmica Pediátrica", "Sífilis Congênita"];
  assert.deepEqual(sortTopics(cards, (n) => n), [
    "Aleitamento Materno", "Bronquiolite", "Cardiopatia Congenita", "Cirurgia Pediatrica", "Constipação Intestinal na Infância", "Doença de Kawasaki",
    "Infecções Congênitas", "Sepse na Infância", "Sepse Neonatal", "Sífilis Congênita", "Síndrome Inflamatória Multissistêmica Pediátrica",
  ]);
});

test("the order is stable and never changes the rows themselves", () => {
  const rows = [{ id: 3, label: "Hérnia" }, { id: 1, label: "Asma" }, { id: 2, label: "hernia" }];
  const sorted = sortTopics(rows, (r) => r.label);
  assert.deepEqual(sorted.map((r) => r.id), [1, 3, 2], "equal names keep the order they came in");
  assert.deepEqual(rows.map((r) => r.id), [3, 1, 2], "the input list is not reordered");
  assert.equal(sorted[1], rows[0], "same objects: ids, links and positions untouched");
});

test("which hubs are lists of topics: the specialty's hub, Questões, Resumos and Fórmula — never the simulados", () => {
  for (const v of ["hub", "quiz", "resumos", "formula"]) assert.equal(isAlphabeticalHubView(v), true, v);
  for (const v of ["simulados", "revalida-up", "medvoice", null, undefined, ""]) assert.equal(isAlphabeticalHubView(v), false, String(v));
});

test("the areas inside Outros are alphabetical, and so are the topics of each area", () => {
  assert.deepEqual(sortTopics(["Urologia", "Oftalmologia", "Otorrinolaringologia", "Ortopedia"], (n) => n), ["Oftalmologia", "Ortopedia", "Otorrinolaringologia", "Urologia"]);
  // Outros: "Ortopedia" is an area with its topics; the others are topics with no area. One alphabetical list.
  const rows = [
    { area: null, t: "Urologia" }, { area: "Ortopedia", t: "Tumores Ósseos" }, { area: null, t: "Otorrinolaringologia" },
    { area: "Ortopedia", t: "Fraturas" }, { area: null, t: "Oftalmologia" },
  ];
  assert.deepEqual(sortTopicsByArea(rows, (r) => r.area, (r) => r.t).map((r) => r.t), ["Oftalmologia", "Fraturas", "Tumores Ósseos", "Otorrinolaringologia", "Urologia"]);
  // without areas it is the plain alphabetical order
  assert.deepEqual(sortTopicsByArea(["b", "A", "c"], () => null, (n) => n), ["A", "b", "c"]);
});

test("'Próximo tópico' follows the same list: the next card of the alphabetical order, none after the last", () => {
  const sorted = sortTopics([{ id: 9, l: "Zika" }, { id: 4, l: "Asma" }, { id: 7, l: "DPOC" }], (r) => r.l);
  assert.equal(nextTopic(sorted, (r) => r.id === 4)?.id, 7);
  assert.equal(nextTopic(sorted, (r) => r.id === 7)?.id, 9);
  assert.equal(nextTopic(sorted, (r) => r.id === 9), null);
  assert.equal(nextTopic(sorted, (r) => r.id === 123), null);
});

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("the hub cards and their 'Próximo tópico' use the same rule on the same published cards", () => {
  const hub = src("components/content/blurb-nav-hub-renderer.tsx");
  assert.match(hub, /isAlphabeticalHubView\(\(hub\?\.view as string \| null \| undefined\) \?\? null\)\s+\? sortTopics\(published, \(r\) => r\.label\)\s+: published;/);
  const sib = src("lib/page-siblings.ts");
  assert.match(sib, /if \(isAlphabeticalHubView\(hub\?\.view\)\) \{/);
  assert.match(sib, /nextTopic\(sortTopics\(published, \(c\) => c\.label\), \(c\) => Number\(c\.target_page_id\) === pageId\)/);
  assert.match(sib, /filter\(\(c\) => c\.target_page\?\.status === "publish"\)/, "never 'next' into an unpublished page");
  // the sequence of the simulados is still the stored one
  assert.match(sib, /\.gt\("position", navLookup\.position\)/);
});

test("Flashcards, AudioCards and MedVoice: alphabetical when shown; a narrative's sections keep their sequence", () => {
  const fc = src("components/content/flashcard-renderer.tsx");
  assert.match(fc, /const groups = sortTopicsByArea\(byPosition, \(g\) => areaOf\(g\.position\), \(g\) => g\.label\);/);
  // the ?grupo= address of a group is assigned from the STORED order, before the list is sorted
  assert.ok(fc.indexOf("for (const g of byPosition)") < fc.indexOf("const groups = sortTopicsByArea("));
  const tl = src("components/content/text-lesson-renderer.tsx");
  assert.match(tl, /const lessons = isTranscript\s+\? sortTopicsByArea\(inStoredOrder, \(l\) => areaByLesson\.get\(l\.id\) \?\? null, \(l\) => l\.title\)\s+: inStoredOrder;/);
});

test("presentation layer only: the ordering code never writes, and nothing rewrites a stored position for it", () => {
  const rule = src("lib/topic-order.ts");
  assert.doesNotMatch(rule, /supabase|createAdminClient|\.update\(|\.insert\(|\.upsert\(|\.delete\(/);
  for (const f of ["components/content/blurb-nav-hub-renderer.tsx", "lib/page-siblings.ts", "components/content/flashcard-renderer.tsx"]) {
    assert.doesNotMatch(src(f), /\.(update|upsert|insert|delete)\(/, `${f} only reads`);
  }
  // the free Flashcards deck still reads the stored order, not the shown one
  assert.doesNotMatch(src("lib/magnet/flashcards.ts"), /topic-order/);
  // Meu Plano, the Revisão and the 60D schedule do not use the list order
  for (const f of ["lib/study-plan/derive.ts", "lib/study-plan/schedule.ts", "lib/medhelp60/cronograma.ts"]) assert.doesNotMatch(src(f), /topic-order|nav_items/, f);
});
