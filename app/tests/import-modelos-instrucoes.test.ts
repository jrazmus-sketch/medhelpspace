// Modelos e instruções de importação (Karina 2026-12-14, item 6): the page /admin/importar/modelos-e-instrucoes, its
// catalogue, the general guide and the links from the importers. Static checks, in the pattern of import-reversao.test.ts:
// the page can only say what the importers do (numbers and file names come from their own constants), every file it
// links exists, and the words exist in both admin languages.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import {
  DOWNLOAD_KINDS,
  GENERAL_GUIDE_DOWNLOAD,
  MAX_OFFICIAL_QUESTIONS_PER_FILE,
  MAX_SIM_QUESTIONS_PER_FILE,
  MODELOS_KEYS,
  MODELOS_PAGE_PATH,
  MODELOS_RESOURCES,
  MODELOS_RESOURCE_KEYS,
  THEMES_DOWNLOAD,
  ZIP_IMPORTS,
  ZIP_TREES,
  allModelosDownloadNames,
} from "@/lib/import/modelos-catalogo";
import { STATIC_DOWNLOAD_NAMES, importFileOf } from "@/lib/import/modelos-arquivos";
import { MAX_SIM_QUESTIONS } from "@/lib/import/simulados";
import { MAX_STEM_IMAGES } from "@/lib/import/questoes-oficiais";
import { MAX_LESSONS } from "@/lib/import/licoes/sanear";
import { MAX_AUDIO_BYTES, MAX_ZIP_BYTES } from "@/lib/import/licoes/arquivo-licoes";
import { audioStem } from "@/lib/import/licoes/analise-licoes";
import { titleFromFileName } from "@/lib/import/licoes/word-licoes";
import { MAX_FC_CARDS } from "@/lib/import/flashcards";
import { MAX_AUDIO_FILES, MAX_AUDIO_FILE_BYTES, parseAudioName } from "@/lib/import/audiocards";
import { MAX_ZIP_BYTES as MEMORECARDS_ZIP_BYTES, MAX_ZIP_IMAGES, layoutOfZip } from "@/lib/import/memorecards-zip";
import { MAX_DRAFT_CARDS } from "@/lib/memorecards-drafts-shared";
import { MAX_QUESTION_IMAGE_BYTES } from "@/lib/content-drafts/draft-question-images-shared";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const CONTENT_DIR = new URL("../src/content/importacao/", import.meta.url);
const PAGE_DIR = "src/app/admin/importar/modelos-e-instrucoes";

type Json = { [k: string]: Json } | string;
const ptRoot = JSON.parse(read("src/locales/admin/pt-BR.json"));
const enRoot = JSON.parse(read("src/locales/admin/en.json"));

function get(root: Json, path: string): Json | undefined {
  let cur: Json | undefined = root;
  for (const part of path.split(".")) {
    if (cur === undefined || typeof cur === "string") return undefined;
    cur = cur[part];
  }
  return cur;
}
function leaves(node: Json, prefix = ""): Record<string, string> {
  if (typeof node === "string") return { [prefix]: node };
  return Object.assign({}, ...Object.entries(node).map(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k)));
}
const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe("Modelos e instruções de importação: the page and who may open it", () => {
  it("the page exists at the linked path, as a server component gated like /admin/importar", () => {
    assert.equal(MODELOS_PAGE_PATH, "/admin/importar/modelos-e-instrucoes");
    assert.ok(existsSync(new URL(`../${PAGE_DIR}/page.tsx`, import.meta.url)));
    const page = read(`${PAGE_DIR}/page.tsx`);
    assert.doesNotMatch(page, /["']use client["']/);
    assert.match(page, /await requireContentAdminPage\(\)/);
    assert.match(page, /from "@\/lib\/clinact\/admin-gate"/);
    assert.match(page, /export const dynamic = "force-dynamic"/);
    // the gate is evaluated before anything is rendered, and it is the same one the importer uses
    assert.ok(page.indexOf("requireContentAdminPage()") < page.indexOf("<ModelosEInstrucoes"));
    assert.match(read("src/app/admin/importar/page.tsx"), /await requireContentAdminPage\(\)/);
    // the gate admits content editors only (the importer's own roles)
    const gate = read("src/lib/clinact/admin-gate.ts");
    assert.match(gate, /CONTENT_ROLES = \["super_admin", "content_admin"\]/);
  });

  it("is linked from the top of the importer and from the MemoreCards importer", () => {
    const importer = read("src/app/admin/importar/page.tsx");
    assert.match(importer, /import \{ ModelosLink \} from "\.\/modelos-link"/);
    assert.ok(importer.indexOf("<ModelosLink />") < importer.indexOf("<ImportarClient"), "the link comes before the importer");
    const memo = read("src/app/admin/memorecards/importar/import-client.tsx");
    assert.match(memo, /import \{ ModelosLink \} from "@\/app\/admin\/importar\/modelos-link"/);
    assert.match(memo, /<ModelosLink \/>/);
    const link = read("src/app/admin/importar/modelos-link.tsx");
    assert.match(link, /MODELOS_PAGE_PATH/);
    assert.match(link, /importacao\.modelos\.link\./);
  });
});

describe("Modelos e instruções de importação: the catalogue covers every resource", () => {
  it("lists exactly the resources of the importer's resource select, in its order", () => {
    const ui = read("src/app/admin/importar/recursos-ui.tsx");
    const m = /export const RESOURCE_KEYS = \[([\s\S]*?)\] as const;/.exec(ui);
    assert.ok(m, "RESOURCE_KEYS found");
    const keys = [...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1]);
    assert.deepEqual([...MODELOS_RESOURCE_KEYS], keys);
    assert.deepEqual(MODELOS_RESOURCES.map((r) => r.key), keys);
  });

  it("each resource opens the right importer", () => {
    for (const r of MODELOS_RESOURCES) {
      assert.equal(r.href, r.key === "memorecards" ? "/admin/memorecards/importar" : "/admin/importar", r.key);
    }
  });

  it("every download the page links resolves to a file that exists, or to the themes list", () => {
    const names = allModelosDownloadNames();
    assert.ok(names.includes(GENERAL_GUIDE_DOWNLOAD) && names.includes(THEMES_DOWNLOAD));
    for (const name of names) {
      if (name === THEMES_DOWNLOAD) continue; // generated on the spot from the topics (CSV), no file
      const file = importFileOf(name);
      assert.ok(file, `${name} has a file`);
      assert.ok(existsSync(new URL(file, CONTENT_DIR)), `${name} → ${file} exists in src/content/importacao`);
    }
  });

  it("every Word file in src/content/importacao is linked by the page (nothing hidden, nothing missing)", () => {
    const linked = new Set(allModelosDownloadNames().filter((n) => n !== THEMES_DOWNLOAD).map((n) => importFileOf(n)));
    const onDisk = readdirSync(CONTENT_DIR).filter((f) => f.endsWith(".docx"));
    assert.ok(onDisk.length >= 52, "the importer's templates are there");
    assert.deepEqual([...linked].sort(), onDisk.sort());
  });

  it("resources with a Word template list all five files; AudioCards only a guide; MemoreCards none", () => {
    for (const r of MODELOS_RESOURCES) {
      const kinds = DOWNLOAD_KINDS.filter((k) => r.files[k]);
      if (r.key === "audiocards") assert.deepEqual(kinds, ["guia"]);
      else if (r.key === "memorecards") assert.deepEqual(kinds, []);
      else assert.deepEqual(kinds, [...DOWNLOAD_KINDS], r.key);
    }
  });

  it("the download route serves the general guide and the themes list through the shared name table", () => {
    assert.equal(importFileOf(GENERAL_GUIDE_DOWNLOAD), "guia-geral-importacao-v1.docx");
    assert.ok(STATIC_DOWNLOAD_NAMES.includes(GENERAL_GUIDE_DOWNLOAD));
    assert.equal(importFileOf("constructor"), null, "a name that is not a download is not a file");
    assert.equal(importFileOf("../../etc/passwd"), null);
    const route = read("src/app/admin/importar/modelos/[name]/route.ts");
    assert.match(route, /importFileOf\(name\)/);
    assert.match(route, /name === "temas"/);
    assert.match(route, /super_admin/);
    assert.match(route, /content_admin/);
    assert.match(route, /Content-Disposition/);
  });
});

describe("Modelos e instruções de importação: the numbers are the importers' own", () => {
  it("the question limits mirror the server actions, which cannot export a constant", () => {
    assert.match(read("src/actions/importacao.ts"), new RegExp(`const MAX_QUESTIONS = ${MAX_OFFICIAL_QUESTIONS_PER_FILE};`));
    assert.match(read("src/actions/importacao-simulados.ts"), /MAX_SIM_QUESTIONS \* 4/);
    assert.equal(MAX_SIM_QUESTIONS_PER_FILE, MAX_SIM_QUESTIONS * 4);
  });

  it("each resource prints the limits read from the importer's constants", () => {
    const by = Object.fromEntries(MODELOS_RESOURCES.map((r) => [r.key, r.limits]));
    assert.equal(by.questoes_oficiais.questions, 300);
    assert.equal(by.questoes_oficiais.images, MAX_STEM_IMAGES);
    assert.equal(by.questoes_oficiais.mb, MAX_QUESTION_IMAGE_BYTES / 1048576);
    assert.equal(by.resumos.mb, MAX_QUESTION_IMAGE_BYTES / 1048576, "lesson figures use the same limit");
    for (const k of ["pegada_inep", "mini_simulados", "simulados_100q"]) assert.equal(by[k].questions, MAX_SIM_QUESTIONS * 4, k);
    for (const k of ["resumos", "revalida_up", "formula", "paginas_60d", "medvoice"]) assert.equal(by[k].lessons, MAX_LESSONS, k);
    assert.equal(by.medvoice.zipMb, MAX_ZIP_BYTES / 1048576);
    assert.equal(by.medvoice.audioMb, MAX_AUDIO_BYTES / 1048576);
    assert.equal(by.flashcards.cards, MAX_FC_CARDS);
    assert.equal(by.audiocards.files, MAX_AUDIO_FILES);
    assert.equal(by.audiocards.audioMb, MAX_AUDIO_FILE_BYTES / 1048576);
    assert.equal(by.memorecards.zipMb, MEMORECARDS_ZIP_BYTES / 1048576);
    assert.equal(by.memorecards.images, MAX_ZIP_IMAGES);
    assert.equal(by.memorecards.perTheme, MAX_DRAFT_CARDS);
  });

  it("the .zip examples drawn on the page are read as described by the importers' own parsers", () => {
    // AudioCards: tema_A.mp3, especialidade__tema_A.mp3, a folder only disambiguates
    const tree = ZIP_TREES.audiocards;
    for (const n of ["bradiarritmias_A.mp3", "obstetricia__puerperio_A.mp3", "apendicite-A.mp3"]) assert.ok(tree.includes(n), n);
    const a = parseAudioName("bradiarritmias_A.mp3");
    assert.deepEqual([a.letter, a.prefix, a.slugs[0]], ["A", null, "bradiarritmias"]); // the topic is looked up without the audio letter first
    const b = parseAudioName("obstetricia__puerperio_A.mp3");
    assert.deepEqual([b.prefix, b.slugs[0]], ["obstetricia", "puerperio"]);
    const c = parseAudioName("cirurgia-geral/apendicite-A.mp3");
    assert.deepEqual([c.folder, c.slugs[0]], ["cirurgia-geral", "apendicite"]);
    const d = parseAudioName("cirurgia-geral__apendicite-A.mp3"); // the example of the guide text
    assert.deepEqual([d.prefix, d.slugs[0]], ["cirurgia-geral", "apendicite"]);
    assert.equal(parseAudioName("avc-isquemico_M.mp3").letter, "M", "_M is a MedVoice recording");

    // MedVoice: the script's name pairs with the audio's name
    for (const n of ["avc-isquemico-medvoice.md.docx", "avc-isquemico_M.mp3", "meningites.docx", "meningites_M.mp3"]) assert.ok(ZIP_TREES.medvoice.includes(n), n);
    assert.equal(titleFromFileName("avc-isquemico-medvoice.md.docx"), "avc isquemico");
    assert.equal(audioStem("avc-isquemico_M.mp3"), audioStem("avc isquemico"));
    assert.equal(audioStem("meningites_M.mp3"), audioStem("meningites"));

    // MemoreCards: folder = theme, file name starts with the order number
    assert.ok(ZIP_TREES.memorecards.includes("Cirrose/") && ZIP_TREES.memorecards.includes("01.webp"));
    const layout = layoutOfZip(["01.webp", "02.webp", "03.webp"].map((f) => ({ path: `Cirrose/${f}`, size: 10 })), MAX_DRAFT_CARDS);
    assert.equal(layout.folders.length, 1);
    assert.equal(layout.folders[0].name, "Cirrose");
    assert.deepEqual(layout.folders[0].images.map((i) => i.order), [1, 2, 3]);
    assert.deepEqual(layout.folders[0].issues, []);
    assert.deepEqual(layout.looseFiles, []);
  });
});

describe("Modelos e instruções de importação: words in both admin languages", () => {
  const ptTree = get(ptRoot, "importacao.modelos") as Json;
  const enTree = get(enRoot, "importacao.modelos") as Json;
  const pt = leaves(ptTree);
  const en = leaves(enTree);

  it("pt-BR and en carry exactly the same keys, none empty, with the same {{variables}}", () => {
    assert.ok(Object.keys(pt).length > 150, "the page has its words");
    assert.deepEqual(Object.keys(en).sort(), Object.keys(pt).sort());
    for (const [k, v] of Object.entries(pt)) {
      assert.ok(v.trim() && en[k].trim(), `${k} is not empty`);
      assert.deepEqual(vars(en[k]), vars(v), `${k}: same variables in both languages`);
    }
  });

  it("every key the page reads exists", () => {
    const need: string[] = [];
    const M = "importacao.modelos";
    for (const k of MODELOS_KEYS.jump) need.push(`${M}.quick.jump.${k}`);
    for (const k of MODELOS_KEYS.steps) need.push(`${M}.flow.steps.${k}`);
    for (const k of MODELOS_KEYS.identify) need.push(`${M}.identify.points.${k}`);
    for (const z of ZIP_IMPORTS) {
      need.push(`${M}.zip.${z}.title`);
      for (const k of MODELOS_KEYS.zipRules[z]) need.push(`${M}.zip.${z}.rules.${k}`);
    }
    for (const k of MODELOS_KEYS.naming) need.push(`${M}.naming.rows.${k}.label`, `${M}.naming.rows.${k}.text`);
    for (const k of MODELOS_KEYS.modes) need.push(`${M}.modes.points.${k}`);
    for (const k of MODELOS_KEYS.statuses) need.push(`${M}.divergences.status.${k}`, `importacao.status.${k}`);
    for (const k of MODELOS_KEYS.divergences) need.push(`${M}.divergences.points.${k}`);
    for (const k of MODELOS_KEYS.publish) need.push(`${M}.publish.points.${k}`);
    for (const k of MODELOS_KEYS.revert) need.push(`${M}.publish.revert.${k}`);
    for (const f of MODELOS_KEYS.fields) need.push(`${M}.resources.labels.${f}`);
    need.push(`${M}.resources.labels.files`);
    for (const r of MODELOS_RESOURCES) {
      need.push(`${M}.resources.format.${r.format}`);
      for (const f of MODELOS_KEYS.fields) need.push(`${M}.resources.items.${r.key}.${f}`);
      for (const k of DOWNLOAD_KINDS) if (r.files[k]) need.push(`importacao.downloads.${k}`);
    }
    // plain t("importacao.modelos…") calls written in the three components
    for (const src of [read(`${PAGE_DIR}/modelos-e-instrucoes.tsx`), read("src/app/admin/importar/modelos-link.tsx")]) {
      for (const m of src.matchAll(/t\("(importacao\.[\w.]+)"/g)) need.push(m[1]);
    }
    for (const key of new Set(need)) {
      assert.equal(typeof get(ptRoot, key), "string", `pt-BR: ${key}`);
      assert.equal(typeof get(enRoot, key), "string", `en: ${key}`);
    }
    // the names of the resources come from keys that already exist
    for (const r of MODELOS_RESOURCES) {
      const lesson = ["resumos", "revalida_up", "formula", "paginas_60d", "medvoice"].includes(r.key);
      const key = lesson ? `importacaoLicoes.resources.${r.key}` : `importacao.recursos.${r.key}`;
      assert.equal(typeof get(ptRoot, key), "string", key);
      assert.equal(typeof get(enRoot, key), "string", key);
    }
  });

  it("no placeholder is left without a number: each {{variable}} is one of the resource's limits", () => {
    for (const lang of [pt, en]) {
      for (const r of MODELOS_RESOURCES) {
        for (const f of MODELOS_KEYS.fields) {
          const text = lang[`resources.items.${r.key}.${f}`];
          for (const v of vars(text)) assert.ok(v in r.limits, `${r.key}.${f}: {{${v}}} has a value`);
        }
      }
      for (const z of ZIP_IMPORTS) {
        const limits = MODELOS_RESOURCES.find((r) => r.key === z)!.limits;
        for (const k of MODELOS_KEYS.zipRules[z]) for (const v of vars(lang[`zip.${z}.rules.${k}`])) assert.ok(v in limits, `${z}.${k}: {{${v}}}`);
      }
      for (const k of MODELOS_KEYS.naming) for (const v of vars(lang[`naming.rows.${k}.text`])) assert.equal(v, "mb");
    }
  });

  it("states the safeguards in words: drafts only, nothing created, nothing deleted, explicit publication", () => {
    const all = Object.values(pt).join("\n");
    assert.match(all, /só cria rascunhos/i);
    assert.match(all, /Nada é criado|Nenhuma área, especialidade, tema ou classificação é criada/);
    assert.match(all, /nunca remove|não é apagado nem alterado|Nada é apagado/);
    assert.match(all, /sempre explícita/);
    assert.match(all, /inclusive o de parágrafo inteiro|inclusive o de um parágrafo inteiro/);
    assert.match(pt["flow.steps.s5"], /Nenhuma página publicada muda/);
  });
});

describe("Modelos e instruções de importação: the page's markup follows the project conventions", () => {
  const sources = [
    read(`${PAGE_DIR}/modelos-e-instrucoes.tsx`),
    read(`${PAGE_DIR}/page.tsx`),
    read("src/app/admin/importar/modelos-link.tsx"),
  ];

  it("no asChild (shadcn v4 is built on Base UI), no literal colours, no hard-coded Portuguese in the components", () => {
    for (const src of sources) {
      assert.doesNotMatch(src, /asChild/);
      assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b/);
      assert.doesNotMatch(src, /\b(?:text|bg|border)-(?:red|green|blue|amber|yellow|orange|emerald|slate|gray|zinc|neutral|stone|white|black)(?:-\d{2,3})?\b/);
    }
    // user-visible words come from t(); the only literals in the component are class names, paths and test ids
    const ui = sources[0];
    assert.doesNotMatch(ui, />\s*[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]{3,}[^<{]*</, "no text literal between tags");
  });

  it("link buttons use buttonVariants with a 44 px minimum height, and long labels may wrap", () => {
    const ui = sources[0];
    assert.match(ui, /buttonVariants\(\{ variant \}\)/);
    assert.match(ui, /min-h-11/);
    assert.match(ui, /whitespace-normal/);
    assert.match(sources[2], /min-h-11/);
    // the tree is the only thing that may scroll sideways, and only inside its own box
    assert.match(ui, /<pre className="[^"]*overflow-x-auto/);
    assert.doesNotMatch(ui, /<table/);
  });

  it("downloads use the download route; navigation uses Link", () => {
    const ui = sources[0];
    assert.match(ui, /\/admin\/importar\/modelos\//);
    assert.match(ui, /download/);
    assert.match(ui, /from "next\/link"/);
  });
});

describe("Guia geral de importação (Word)", () => {
  const file = new URL("guia-geral-importacao-v1.docx", CONTENT_DIR);
  const xml = strFromU8(unzipSync(new Uint8Array(readFileSync(file)))["word/document.xml"]);
  const text = [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)]
    .map((m) => m[1])
    .join("")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

  it("is served by the download route and is a valid Word file", () => {
    assert.equal(importFileOf(GENERAL_GUIDE_DOWNLOAD), "guia-geral-importacao-v1.docx");
    assert.ok(xml.startsWith("<?xml"));
    assert.ok(text.length > 8000);
  });

  it("has one section for each item of Karina's list, in her order", () => {
    const titles = [
      "1. Modelos Word",
      "2. Estrutura dos arquivos ZIP",
      "3. Nomenclatura dos documentos, imagens e áudios",
      "4. Identificação de especialidades, temas e conteúdos existentes",
      "5. Importação individual e em lote",
      "6. Acrescentar ou atualizar conteúdos",
      "7. Tratamento de divergências",
      "8. Rascunhos, pré-visualização, publicação e reversão",
    ];
    let at = -1;
    for (const t of titles) {
      const i = text.indexOf(t);
      assert.ok(i > at, `section "${t}" in order`);
      at = i;
    }
  });

  it("names every Word file of every resource, so the list matches what the page offers", () => {
    for (const name of allModelosDownloadNames()) {
      if (name === THEMES_DOWNLOAD || name === GENERAL_GUIDE_DOWNLOAD) continue;
      assert.ok(text.includes(importFileOf(name)!), importFileOf(name)!);
    }
  });

  it("prints the importers' own limits", () => {
    for (const n of [MAX_OFFICIAL_QUESTIONS_PER_FILE, MAX_SIM_QUESTIONS_PER_FILE, MAX_LESSONS, MAX_FC_CARDS, MAX_AUDIO_FILES, MAX_ZIP_IMAGES, MAX_DRAFT_CARDS, MAX_STEM_IMAGES]) {
      assert.ok(new RegExp(`\\b${n}\\b`).test(text), `the guide says ${n}`);
    }
    assert.ok(text.includes(`${MAX_ZIP_BYTES / 1048576} MB`));
    assert.ok(text.includes(`${MAX_AUDIO_BYTES / 1048576} MB`));
    assert.ok(text.includes(`${MEMORECARDS_ZIP_BYTES / 1048576} MB`));
  });

  it("draws the same .zip examples as the page and says what bold and unrecognised formatting do", () => {
    for (const tree of Object.values(ZIP_TREES)) for (const ln of tree.split("\n")) assert.ok(text.includes(ln.trim()), ln);
    assert.match(text, /O negrito, inclusive o de um parágrafo inteiro, é reproduzido/);
    assert.match(text, /Formatação que o importador não reproduz[^.]*é sinalizada antes da publicação/);
    assert.match(text, /nada é descartado em silêncio/);
    assert.match(text, /A importação só cria rascunhos\. Nada é publicado sem a sua confirmação explícita/);
    assert.match(text, /Restaurar esta questão/);
    assert.match(text, /Publicar e substituir/);
  });
});
