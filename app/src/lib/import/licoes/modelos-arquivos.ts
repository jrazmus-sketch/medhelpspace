// Importação I2 + I3: the downloadable Word templates, filled examples and filling guides of the lesson resources
// (Resumos, Revalida Up, Fórmula MedHelp, 60D text pages, MedVoice). Names of the downloads on /admin/importar
// ("licoes-<recurso>-<tipo>") and the files they map to in src/content/importacao. Pure: no I/O.

import { LESSON_RESOURCES, LESSON_TEMPLATE_VERSION, RESOURCES, isLessonResource, type LessonResource } from "./recursos";

export const LESSON_TEMPLATE_KINDS = ["modelo-individual", "modelo-lote", "exemplo-individual", "exemplo-lote", "guia"] as const;
export type LessonTemplateKind = (typeof LESSON_TEMPLATE_KINDS)[number];

/** The name used in the download address: "licoes-medvoice-modelo-lote". */
export function lessonTemplateName(resource: LessonResource, kind: LessonTemplateKind): string {
  return `licoes-${resource}-${kind}`;
}

/** The file of a download name, or null when the name is not one of the lesson downloads. */
export function lessonTemplateFile(name: string): string | null {
  const m = /^licoes-([a-z0-9_]+)-(modelo-individual|modelo-lote|exemplo-individual|exemplo-lote|guia)$/.exec(name);
  if (!m || !isLessonResource(m[1])) return null;
  const stem = RESOURCES[m[1]].fileStem;
  const kind = m[2] as LessonTemplateKind;
  if (kind === "guia") return `guia-${stem}-v${LESSON_TEMPLATE_VERSION}.docx`;
  const [prefix, mode] = kind.split("-");
  return `${prefix}-${stem}-${mode}-v${LESSON_TEMPLATE_VERSION}.docx`;
}

/** Every download of every resource (used by the tests to check the files exist). */
export function allLessonTemplateFiles(): string[] {
  return LESSON_RESOURCES.flatMap((r) => LESSON_TEMPLATE_KINDS.map((k) => lessonTemplateFile(lessonTemplateName(r, k))!));
}
