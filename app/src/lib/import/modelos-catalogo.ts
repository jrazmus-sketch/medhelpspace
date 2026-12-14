// Importação — the catalogue behind the page "Modelos e instruções de importação" (Karina 2026-12-14, item 6): every
// resource the importer handles, the downloads each one has, the template version it reads and the limits the code
// enforces. The words are in the admin locale files (importacao.modelos.*); the numbers and the file names are read
// from the importers' own constants, so the page can never say something the importer does not do. Pure: no I/O.

import { MAX_STEM_IMAGES, TEMPLATE_ID, TEMPLATE_VERSION } from "./questoes-oficiais";
import { MAX_SIM_QUESTIONS, SIM_TEMPLATE_ID, SIM_TEMPLATE_VERSION } from "./simulados";
import { FC_TEMPLATE_ID, FC_TEMPLATE_VERSION, MAX_FC_CARDS } from "./flashcards";
import { LESSON_TEMPLATE_ID, LESSON_TEMPLATE_VERSION, type LessonResource } from "./licoes/recursos";
import { lessonTemplateName } from "./licoes/modelos-arquivos";
import { MAX_LESSONS } from "./licoes/sanear";
import { MAX_AUDIO_BYTES as MEDVOICE_AUDIO_BYTES, MAX_ZIP_BYTES as MEDVOICE_ZIP_BYTES } from "./licoes/arquivo-licoes";
import { AUDIO_TEMPLATE_ID, AUDIO_TEMPLATE_VERSION, MAX_AUDIO_FILE_BYTES, MAX_AUDIO_FILES } from "./audiocards";
import { MAX_ZIP_BYTES as MEMORECARDS_ZIP_BYTES, MAX_ZIP_IMAGES } from "./memorecards-zip";
import { MAX_DRAFT_CARDS, MAX_IMAGE_BYTES as MEMORECARDS_IMAGE_BYTES } from "@/lib/memorecards-drafts-shared";

/** The resources of the importer, in the order of its resource select (components/recursos-ui.tsx RESOURCE_KEYS). */
export const MODELOS_RESOURCE_KEYS = [
  "questoes_oficiais", "pegada_inep", "mini_simulados", "simulados_100q",
  "resumos", "revalida_up", "formula", "paginas_60d", "medvoice",
  "flashcards", "audiocards", "memorecards",
] as const;
export type ModelosResourceKey = (typeof MODELOS_RESOURCE_KEYS)[number];

/** The five Word downloads a resource may have, in the order the page shows them. */
export const DOWNLOAD_KINDS = ["modelo-individual", "modelo-lote", "exemplo-individual", "exemplo-lote", "guia"] as const;
export type DownloadKind = (typeof DOWNLOAD_KINDS)[number];

/** How the resource is delivered: a Word file, a Word file or a .zip with Word + audio, a .zip of audio, a .zip of images. */
export type ModelosFormat = "word" | "word_zip" | "zip_audio" | "zip_images";

export type ModelosResource = {
  key: ModelosResourceKey;
  format: ModelosFormat;
  /** The template the Word files follow ("MHS-QO" version 2), or null when the delivery is a .zip with no template. */
  template: { id: string; version: number } | null;
  /** download kind → the name in /admin/importar/modelos/<name>. A kind the resource does not have is absent. */
  files: Partial<Record<DownloadKind, string>>;
  /** The importer's screen. */
  href: string;
  /** Numbers the page prints for the resource (the keys are the interpolation names of its locale strings). */
  limits: Record<string, number>;
};

const MB = 1024 * 1024;
const mb = (bytes: number) => Math.round(bytes / MB);
// The size limit of an image of a question or a lesson (10 MB) lives in the protected-images layer of the content drafts,
// which only a short list of files may reference (tests/questoes-imagens-rascunho.test.ts). It is repeated here and
// tests/import-modelos-instrucoes.test.ts fails if the two ever differ.
const IMAGE_BYTES = 10 * MB;

/** "<prefix>-modelo-individual", … ("modelo-individual" for the official questions, which have no prefix). */
function five(prefix: string): Partial<Record<DownloadKind, string>> {
  return Object.fromEntries(DOWNLOAD_KINDS.map((k) => [k, prefix ? `${prefix}-${k}` : k]));
}
function lessonFiles(resource: LessonResource): Partial<Record<DownloadKind, string>> {
  return Object.fromEntries(DOWNLOAD_KINDS.map((k) => [k, lessonTemplateName(resource, k)]));
}

const IMPORTAR = "/admin/importar";
const lessons = { id: LESSON_TEMPLATE_ID, version: LESSON_TEMPLATE_VERSION };
const sims = { id: SIM_TEMPLATE_ID, version: SIM_TEMPLATE_VERSION };

// The question limits live in "use server" files (they cannot export a constant): 300 official questions per file
// (actions/importacao.ts MAX_QUESTIONS) and MAX_SIM_QUESTIONS × 4 simulados questions per file
// (actions/importacao-simulados.ts). tests/import-modelos-instrucoes.test.ts reads both and fails if they move.
export const MAX_OFFICIAL_QUESTIONS_PER_FILE = 300;
export const MAX_SIM_QUESTIONS_PER_FILE = MAX_SIM_QUESTIONS * 4;

export const MODELOS_RESOURCES: readonly ModelosResource[] = [
  { key: "questoes_oficiais", format: "word", template: { id: TEMPLATE_ID, version: TEMPLATE_VERSION }, files: five(""), href: IMPORTAR, limits: { questions: MAX_OFFICIAL_QUESTIONS_PER_FILE, images: MAX_STEM_IMAGES, mb: mb(IMAGE_BYTES) } },
  { key: "pegada_inep", format: "word", template: sims, files: five("pegada"), href: IMPORTAR, limits: { questions: MAX_SIM_QUESTIONS_PER_FILE, images: MAX_STEM_IMAGES, mb: mb(IMAGE_BYTES) } },
  { key: "mini_simulados", format: "word", template: sims, files: five("mini"), href: IMPORTAR, limits: { questions: MAX_SIM_QUESTIONS_PER_FILE, images: MAX_STEM_IMAGES, mb: mb(IMAGE_BYTES) } },
  { key: "simulados_100q", format: "word", template: sims, files: five("sim100"), href: IMPORTAR, limits: { questions: MAX_SIM_QUESTIONS_PER_FILE, images: MAX_STEM_IMAGES, mb: mb(IMAGE_BYTES) } },
  { key: "resumos", format: "word", template: lessons, files: lessonFiles("resumos"), href: IMPORTAR, limits: { lessons: MAX_LESSONS, mb: mb(IMAGE_BYTES) } },
  { key: "revalida_up", format: "word", template: lessons, files: lessonFiles("revalida_up"), href: IMPORTAR, limits: { lessons: MAX_LESSONS } },
  { key: "formula", format: "word", template: lessons, files: lessonFiles("formula"), href: IMPORTAR, limits: { lessons: MAX_LESSONS } },
  { key: "paginas_60d", format: "word", template: lessons, files: lessonFiles("paginas_60d"), href: IMPORTAR, limits: { lessons: MAX_LESSONS } },
  { key: "medvoice", format: "word_zip", template: lessons, files: lessonFiles("medvoice"), href: IMPORTAR, limits: { lessons: MAX_LESSONS, zipMb: mb(MEDVOICE_ZIP_BYTES), audioMb: mb(MEDVOICE_AUDIO_BYTES) } },
  { key: "flashcards", format: "word", template: { id: FC_TEMPLATE_ID, version: FC_TEMPLATE_VERSION }, files: five("fc"), href: IMPORTAR, limits: { cards: MAX_FC_CARDS } },
  // AudioCards: no Word model (a .zip of MP3 files); the guide is the only download
  { key: "audiocards", format: "zip_audio", template: { id: AUDIO_TEMPLATE_ID, version: AUDIO_TEMPLATE_VERSION }, files: { guia: "audio-guia" }, href: IMPORTAR, limits: { files: MAX_AUDIO_FILES, audioMb: mb(MAX_AUDIO_FILE_BYTES) } },
  // MemoreCards: no Word model and no guide file (a .zip of images; the structure is on the page and in the general guide)
  { key: "memorecards", format: "zip_images", template: null, files: {}, href: "/admin/memorecards/importar", limits: { zipMb: mb(MEMORECARDS_ZIP_BYTES), images: MAX_ZIP_IMAGES, perTheme: MAX_DRAFT_CARDS, imageMb: mb(MEMORECARDS_IMAGE_BYTES) } },
];

/** The downloads that are not tied to one resource. */
export const GENERAL_GUIDE_DOWNLOAD = "guia-geral";
export const THEMES_DOWNLOAD = "temas";

/** The three imports that take a .zip, with the tree the page draws (file names are not translated). */
export const ZIP_IMPORTS = ["medvoice", "audiocards", "memorecards"] as const;
export type ZipImportKey = (typeof ZIP_IMPORTS)[number];

export const ZIP_TREES: Record<ZipImportKey, string> = {
  // lib/import/licoes/arquivo-licoes.ts: the script's name pairs with the audio's name ("avc-isquemico-medvoice.md.docx" ↔ "avc-isquemico_M.mp3")
  medvoice: [
    "roteiros-medvoice.zip",
    "├─ avc-isquemico-medvoice.md.docx",
    "├─ avc-isquemico_M.mp3",
    "├─ meningites.docx",
    "└─ meningites_M.mp3",
  ].join("\n"),
  // lib/import/audiocards.ts parseAudioName: topic[_A].mp3, "<specialty>__<topic>_A.mp3", folders optional
  audiocards: [
    "audios-audiocards.zip",
    "├─ bradiarritmias_A.mp3",
    "├─ obstetricia__puerperio_A.mp3",
    "└─ cirurgia-geral/",
    "   └─ apendicite-A.mp3",
  ].join("\n"),
  // lib/import/memorecards-zip.ts layoutOfZip: folder = theme, file name starts with the order number
  memorecards: [
    "memorecards.zip",
    "└─ Cirrose/",
    "   ├─ 01.webp",
    "   ├─ 02.webp",
    "   └─ 03.webp",
  ].join("\n"),
};

/** Every download name the page links (resources, general guide, themes list). */
export function allModelosDownloadNames(): string[] {
  const names = new Set<string>([GENERAL_GUIDE_DOWNLOAD, THEMES_DOWNLOAD]);
  for (const r of MODELOS_RESOURCES) for (const n of Object.values(r.files)) if (n) names.add(n);
  return [...names];
}

/** Where the page lives (linked from the importer, the MemoreCards importer and the footer of the page itself). */
export const MODELOS_PAGE_PATH = "/admin/importar/modelos-e-instrucoes";

/**
 * The keyed lists of the page, in the order they are shown. The words are importacao.modelos.<section>.<key> in the admin
 * locale files; tests/import-modelos-instrucoes.test.ts checks that every key here exists in both languages.
 */
export const MODELOS_KEYS = {
  jump: ["flow", "identify", "resources", "zip", "naming", "modes", "divergences", "publish"],
  steps: ["s1", "s2", "s3", "s4", "s5", "s6"],
  identify: ["p1", "p2", "p3", "p4"],
  fields: ["imports", "identity", "rules", "revert"],
  zipRules: {
    medvoice: ["m1", "m2", "m3", "m4"],
    audiocards: ["a1", "a2", "a3", "a4", "a5", "a6"],
    memorecards: ["r1", "r2", "r3", "r4", "r5", "r6"],
  },
  naming: ["word", "questions", "lessons", "flashcards", "images", "memorecards", "audio"],
  modes: ["individual", "lote", "add", "update", "absent", "nocreate", "options"],
  statuses: ["novo", "alterado", "sem_alteracoes", "conferencia", "erro"],
  divergences: ["formats", "notfound", "ambiguous", "key", "draft", "repeat", "tracked", "ignored"],
  publish: ["drafts", "preview", "publish"],
  revert: ["pages", "protect", "audio", "memorecards"],
} as const;
