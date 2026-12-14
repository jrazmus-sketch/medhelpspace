/**
 * Official Revalida questions from a Word file (template MHS-QO, version 1): recognition + HTML builder.
 *
 * Pure TypeScript. `parseOfficialQuestions` turns what docx-reader.ts read into questions (it recognises blocks and
 * reports what it cannot recognise; it never rewrites text). `buildOfficialQuestion` turns one parsed question into the
 * exact HTML shape the question pages already read, byte for byte what `parsed/questoes-186-2026-11-28/tools/build_import.py`
 * produced for the 186 questions published on 28/11/2026, EXCEPT the three one-off editorial decisions that script
 * applied by hand (the English-term replacements, the removal of the "preliminar" sentences, the 2024.2 Q3 letter),
 * which are not part of a builder and are not reproduced here.
 *
 * `buildOfficialQuestion` also runs on the SERVER, on JSON sent by the browser: it validates its input defensively
 * (types, lengths, letters, sections) and escapes every text it writes. Text is the author's, verbatim.
 *
 * Every problem is an `ImportIssue` with a SCREAMING_SNAKE_CASE code (see ISSUE_CODES / ISSUE_SEVERITY) and flat
 * params; the admin UI translates them (importacao.issues.<code>). Params that are tokens (`format`, `where`, `what`)
 * are also keys the UI translates: see ISSUE_PARAM_TOKENS.
 */

import { SOFT_UNSUPPORTED_KINDS, withoutStyleBold, type DocxBlock, type DocxDocument, type DocxParagraph, type DocxRun, type DocxTable } from "./docx-reader";

export const TEMPLATE_ID = "MHS-QO";
export const TEMPLATE_VERSION = 2;
/**
 * Versions of the template the importer still reads (Karina 2026-12-11, point 2: "os modelos antigos continuassem
 * sendo reconhecidos quando houver uma atualização da versão do formato"). Version 2 only added the optional
 * "Referências" section, which version 1 files simply do not have; documents without the version line (the format
 * the team already used) are read as before.
 */
export const SUPPORTED_TEMPLATE_VERSIONS: readonly number[] = [1, 2];

// ───────────────────────────── types ─────────────────────────────

export type ImportIssue = { code: string; params?: Record<string, string | number> };

/**
 * A piece of text with the formats the platform reproduces (Karina 2026-12-11, point 4): bold, italic, underline,
 * superscript, subscript. `t` is the author's text, verbatim; the pieces of a line joined give the line exactly.
 */
export type Seg = { t: string; b?: true; i?: true; u?: true; sup?: true; sub?: true };

export type StemBlock =
  | { k: "p"; lines: string[]; rich?: Seg[][] } // rich: the same lines with their formats (absent = plain text)
  | { k: "table"; rows: string[][]; rich?: Seg[][][] } // cell text = the non-empty stripped paragraph texts joined with "\n"
  | { k: "image"; name: string; sha256: string; contentType: string; size: number };

export type CommentPara = {
  runs: { t: string; b?: true; i?: true; u?: true; sup?: true; sub?: true; br?: true }[];
  /** A figure of the comment, in its own paragraph (2026.2 Q27, Q37): published as <img>, stored protected until then. */
  image?: { name: string; sha256: string; contentType: string; size: number };
};
export type CommentSection = { title: string; paras: CommentPara[] }; // title = canonical, e.g. "Comentário:"

export type ParsedQuestion = {
  seq: number;
  blockIndex: number;
  heading: string;
  edition: string | null;
  number: number | null;
  booklet: string | null; // normalized "Caderno 1"
  classification: { area: string | null; specialty: string | null; topic: string | null; secondary: string[]; raw: string | null };
  stem: StemBlock[];
  options: { letter: string; text: string; rich?: Seg[] }[];
  answerLine: string | null;
  letter: string | null;
  annulled: boolean;
  /** "(A*)" in the answer line: the question was disregarded in the calculation of the results by Inep ("desajuste
   *  ao modelo estatístico"), its official letter KEPT (2026.2, Karina 2026-12-12). Not an annulment. */
  disregarded?: boolean;
  sections: CommentSection[];
  /** Never published, shown as information: the Histórico line, and the references / internal sections (point 3). */
  ignored: { what: string; text: string }[];
  errors: ImportIssue[]; // the item cannot be imported
  warnings: ImportIssue[]; // needs conferência
  notices: ImportIssue[];
};

export type ParsedFile = {
  templateVersion: number | null;
  questions: ParsedQuestion[];
  fileErrors: ImportIssue[];
  fileWarnings: ImportIssue[];
  ignoredBlocks: { index: number; text: string; reason: string }[]; // reason: "front_matter" | "appendix"
};

export type BuiltQuestion = {
  question: string;
  answers: { text: string; correct: boolean; feedback: string }[];
  explanation_html: string;
  /** The figure of the stem when it has exactly one: published as the question's `media_url`, as every question
   *  registered so far. With two or more, null: each figure is an <img> inside `question`, where the document puts it. */
  image: { sha256: string; name: string; contentType: string } | null;
  /** Every figure of the stem, in document order (one or several). */
  stemImages: { sha256: string; name: string; contentType: string }[];
  /** The figures of the comment, in order; their <img> in explanation_html points to importImagePlaceholder(sha256). */
  commentImages: { sha256: string; name: string; contentType: string }[];
};

/** What an image of the document is called in the built HTML until the server stores it for one page. */
export const IMPORT_IMAGE_SCHEME = "import-imagem:";
/** Figures one stem may carry (Karina 2026-12-13, item 4: questions with more than one image). */
export const MAX_STEM_IMAGES = 10;
export const importImagePlaceholder = (sha256: string) => `${IMPORT_IMAGE_SCHEME}${sha256}`;

// ───────────────────────────── issue catalogue ─────────────────────────────

/** Severity of every code. "file*" ones live in ParsedFile, the others on the question. */
export const ISSUE_SEVERITY = {
  // file
  TRACKED_CHANGES: "fileError",
  NO_QUESTIONS: "fileError",
  TEMPLATE_MISMATCH: "fileError",
  TEMPLATE_VERSION_DIFFERENT: "fileWarning",
  TEMPLATE_VERSION_PREVIOUS: "fileWarning",
  COMMENTS_IGNORED: "fileWarning",
  TABLE_LAYOUT_REVISIONS: "fileWarning",
  // question: identification (her "erro de identificação", Karina 2026-12-11: edition, original number, booklet /
  // correspondence, duplicate in the file)
  EDITION_MISSING: "error",
  EDITION_INVALID: "error",
  EDITION_CONFLICT: "error",
  NUMBER_MISSING: "error",
  NUMBER_OUT_OF_RANGE: "error",
  DUPLICATE_IN_FILE: "error",
  // question: structure
  STEM_EMPTY: "error",
  STEM_IMAGES_TOO_MANY: "error",
  STEM_AFTER_OPTIONS: "error",
  OPTIONS_TOO_FEW: "error",
  OPTIONS_TOO_MANY: "error",
  OPTION_ORDER: "error",
  OPTION_NO_LETTER: "error",
  OPTION_EMPTY: "error",
  ANSWER_MISSING: "error",
  ANSWER_DUPLICATE: "error",
  ANSWER_LETTER_MISSING: "error",
  ANSWER_LETTER_NOT_IN_OPTIONS: "error",
  OUT_OF_PLACE: "error",
  TEXT_BEFORE_SECTION: "error",
  SECTION_UNKNOWN: "error",
  TABLE_NOT_ALLOWED: "error",
  TABLE_NESTED: "error",
  IMAGE_NOT_ALLOWED: "error",
  IMAGE_FORMAT_UNSUPPORTED: "error",
  UNSUPPORTED_OBJECT: "error",
  // builder input (server side)
  INPUT_INVALID: "error",
  INPUT_TOO_LARGE: "error",
  // question: needs conferência. Those that would lose information (RISK_CODES) carry a `block` param: that block
  // cannot be imported while it is selected (Karina 2026-12-11, point 4).
  CLASSIFICATION_PARTS: "warning",
  CLASSIFICATION_DUPLICATE: "warning",
  AUTO_LIST: "warning",
  FORMAT_NOT_REPRODUCED: "warning",
  LINK_OR_FIELD_AS_TEXT: "warning",
  TABLE_MERGED_CELLS: "warning",
  TABLE_EMPTY: "warning",
  IMAGE_WITH_TEXT: "warning",
  NO_COMMENT: "warning",
  SECTION_EMPTY: "warning",
  // a PEGA REVALIDA line without ❌/✅ (or ✘/✔, ✕/✓) is never given a symbol by position: the PEGA block waits for an
  // editorial decision (Karina 2026-12-13, message 1a2717409f6ad37b, item 4)
  PEGA_UNMARKED: "warning",
  // question: information
  CLASSIFICATION_MISSING: "notice",
  EDITION_FROM_IDENTIFICATION: "notice",
  EDITION_FROM_DOCUMENT: "notice",
  EQUATION_AS_TEXT: "notice",
  QUESTION_DISREGARDED: "notice",
  STEM_IMAGES_IN_PLACE: "notice",
  HEADING_STYLE_AS_TEXT: "notice",
  LETTER_FROM_HISTORICO: "notice",
  QUESTION_ANNULLED: "notice",
  IMAGE_IN_COMMENT: "notice",
  ANNULLED_LETTER_CHOSEN: "notice",
} as const;

export type IssueCode = keyof typeof ISSUE_SEVERITY;
export type IssueSeverity = (typeof ISSUE_SEVERITY)[IssueCode];

/** Every code this module can emit, so the UI can be checked against its locale files. */
export const ISSUE_CODES: readonly IssueCode[] = Object.keys(ISSUE_SEVERITY) as IssueCode[];

/** Values of the token params (`format`, `where`) the UI translates. `what` is a docx-reader unsupported kind. */
export const ISSUE_PARAM_TOKENS = {
  format: ["bold", "italic", "underline", "superscript", "subscript"],
  where: ["header", "stem", "options", "comment", "table"],
  role: ["option", "classification"],
  block: ["enunciado", "alternativas", "comentario", "analise", "pega", "resumo"],
} as const;

/** The blocks of an official question the import updates separately (Karina 2026-12-11, point 9). */
export type QuestionBlock = (typeof ISSUE_PARAM_TOKENS.block)[number];
export type CommentBlock = "comentario" | "analise" | "pega" | "resumo";

/**
 * Warnings that mean information would be lost or changed if the block were imported (Karina 2026-12-11, point 4:
 * "Se houver risco de perda de informação ou alteração do significado …, a questão deverá permanecer em ‘Precisa de
 * conferência’, sem permitir sua publicação até a correção"). Each carries the `block` it affects; the analysis
 * refuses to write an item while that block is selected.
 */
export const RISK_CODES: readonly string[] = [
  "FORMAT_NOT_REPRODUCED",
  "LINK_OR_FIELD_AS_TEXT",
  "TABLE_MERGED_CELLS",
  "AUTO_LIST",
  "SECTION_EMPTY",
  "IMAGE_WITH_TEXT",
  "PEGA_UNMARKED",
];

/**
 * The comment block a section title belongs to. The four titles of the platform's structure open their block; the
 * other titles found in published comments ("Raciocínio do caso:", "Importante:", …) are sub-headings of the block
 * they appear in (the Comentário when they come first).
 */
export function commentBlockOf(title: string, previous: CommentBlock | null): CommentBlock {
  const k = norm(title);
  if (k === norm("Comentário:") || k === norm("Comentário — atualização importante:")) return "comentario";
  if (/^(analise das|alternativas incorretas)/.test(k)) return "analise";
  if (k === norm("PEGA REVALIDA:")) return "pega";
  if (k === norm("Resumo-chave:")) return "resumo";
  return previous ?? "comentario";
}

function issue(code: IssueCode, params?: Record<string, string | number>): ImportIssue {
  return params ? { code, params } : { code };
}

// ───────────────────────────── limits (builder input) ─────────────────────────────

const MAX_STEM_BLOCKS = 300;
const MAX_LINES = 400;
const MAX_TEXT = 30_000; // one line / one run / one option
const MAX_TABLE_ROWS = 300;
const MAX_TABLE_COLS = 40;
const MAX_OPTIONS = 5;
const MAX_SECTIONS = 40;
const MAX_PARAS = 600;
const MAX_RUNS = 2_000;
const MAX_TOTAL_CHARS = 400_000;
export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// ───────────────────────────── text helpers ─────────────────────────────

/** Python html.escape(s, quote=False): only & < >. */
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function snip(s: string, max = 80): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

const EDITION_RE = /^20\d{2}(?:\.[12])?$/;
export function isValidEdition(v: unknown): v is string {
  return typeof v === "string" && EDITION_RE.test(v);
}

// ───────────────────────────── section titles ─────────────────────────────

/**
 * The titles the question pages carry as `<h4>`: the six of build_import.py (SEC) plus every other distinct title
 * present in the production comments on 10/12/2026 (parsed/importacao-2026-12-10/fidelidade/prod-oficiais.json),
 * 128 sentence-like sub-headings the WordPress import left. Two prod variants are not listed on purpose:
 * "RESUMO-CHAVE:" (a case variant of "Resumo-chave:", matched case-insensitively) and "PEGA REVALIDIDA:" (a typo of
 * "PEGA REVALIDA:", 10 comments).
 */
const CORE_TITLES = [
  "Comentário:",
  "Análise das alternativas incorretas:",
  "Análise das demais alternativas:",
  "Análise das alternativas:",
  "PEGA REVALIDA:",
  "Resumo-chave:",
] as const;

const LEGACY_TITLES: readonly string[] = [
  "Raciocínio do caso:",
  "Conduta adequada:",
  "Seguimento adequado:",
  "Neste caso:",
  "Raciocínio diagnóstico:",
  "Alternativas incorretas:",
  "Classificação das apresentações cefálicas:",
  "Quadro clínico fortemente sugestivo de melanoma:",
  "Critérios do ABCDE aplicados ao caso:",
  "Logo:",
  "Como a criança pesa 9 kg:",
  "Na questão:",
  "O IMC é calculado por peso/estatura²:",
  "Para crianças e adolescentes de 5 a 20 anos incompletos, a classificação do IMC/idade adotada pelo Ministério da Saúde é:",
  "Atualmente, a vacina HPV é recomendada de rotina para meninas e meninos de 9 a 14 anos, em dose única. Assim:",
  "Não apresenta critérios de maior risco, como:",
  "Quadro clínico clássico de esporotricose linfocutânea:",
  "Quadro sugestivo de asma relacionada ao trabalho:",
  "Conduta adequada na ESF:",
  "Quadro clínico clássico de estenose aórtica grave sintomática:",
  "Ecocardiograma compatível com estenose aórtica grave:",
  "Horas depois ocorre deterioração neurológica:",
  "Na lógica do calendário vigente quando a questão foi elaborada, aos 6 meses eram cobradas:",
  "Quadro clínico clássico de hepatite viral aguda:",
  "Situação clínica:",
  "Quadro clínico clássico de estenose mitral reumática crônica:",
  "Achados que reforçam o diagnóstico:",
  "Pela regra dos nove no adulto:",
  "O volume apresentado pela alternativa B resulta de:",
  "O caso traz vários sinais de gravidade:",
  "A gasometria mostra:",
  "Assim, a criança deve manter o esquema habitual:",
  "O TOTG com 75 g foi realizado no período indicado, entre 24 e 28 semanas. Os pontos de corte para DMG são:",
  "A questão cobra diretamente a interpretação do índice peso para idade. Pela classificação da Caderneta da Criança:",
  "A paciente apresenta pré-natal de risco habitual. O calendário recomendado pelo Ministério da Saúde permanece:",
  "O quadro clínico é compatível com asma persistente moderada não controlada:",
  "A questão traz pistas clássicas:",
  "A criança recebeu todas as vacinas anteriores e apresenta atraso apenas das doses dos 15 meses. Atualmente, aos 15 meses estão previstas, entre outras:",
  "Em áreas endêmicas, a estratégia de tratamento da esquistossomose considera a positividade encontrada no inquérito coprooscópico:",
  "Conduta inicial:",
  "O Glasgow é:",
  "A questão cobra os conceitos de estática fetal:",
  "O quadro é típico de baixa estatura familiar, uma variante da normalidade:",
  "Quadro clínico clássico de neuroblastoma:",
  "Características importantes para diferenciar de outros tumores abdominais da infância:",
  "Quadro clínico clássico de esporotricose cutâneo-linfática:",
  "Quadro clínico sugestivo de derrame pleural à esquerda, provavelmente parapneumônico:",
  "Esses achados formam uma síndrome pleural:",
  "Achado esperado na radiografia:",
  "Quadro clínico clássico de bulimia nervosa:",
  "Tratamento adequado:",
  "Importante:",
  "Análise das alternativas para estudo:",
  "O padrão sorológico é compatível com imunidade vacinal:",
  "Na acidose metabólica, deveria ocorrer hiperventilação compensatória com redução da PaCO₂. Pela fórmula de Winter:",
  "O quadro sugere neoplasia colorretal perfurada, com peritonite difusa e instabilidade hemodinâmica:",
  "A Resolução CNS nº 453/2012 detalha a distribuição:",
  "Os pontos de corte são:",
  "Mesmo sem sintomas clínicos, a paratireoidectomia está indicada quando existe pelo menos um critério de comprometimento de órgão-alvo ou maior risco de progressão, como:",
  "Nos critérios de elegibilidade da OMS:",
  "A alternativa A reúne causas clássicas de mortalidade infantil passíveis de redução por intervenções do SUS:",
  "Quadro clínico de declínio funcional leve no idoso associado à sobrecarga da cuidadora:",
  "Conduta adequada na lógica da prova:",
  "Na imagem, observam-se características de suspeição pelo ABCDE:",
  "Segundo o Ministério da Saúde, a partir de 1 ano, a primeira etapa da expansão é feita com SF 0,9% ou Ringer lactato, 30 mL/kg em 30 minutos. Para o peso atual de 10 kg:",
  "Quadro clínico clássico de vasculite por IgA, antiga púrpura de Henoch-Schönlein:",
  "A vasculite por IgA é a vasculite mais comum da infância. O quadro típico envolve:",
  "Conduta geral:",
  "Quadro sugestivo de doença pleural relacionada ao amianto/asbesto:",
  "Relação com amianto:",
  "Atenção ao termo:",
  "Para um adolescente de 11 anos sem comprovação vacinal, o calendário atual prevê atualização conforme a situação encontrada, incluindo:",
  "Achado esperado:",
  "Os dois fatores de risco mais claros do enunciado são anemia e infecção urinária:",
  "O fenótipo é altamente sugestivo de síndrome do X frágil, especialmente pela associação de:",
  "Considerando 100 pessoas:",
  "Agora há necessidade de abreviar o nascimento por bradicardia fetal, e as condições para parto vaginal operatório são favoráveis:",
  "Quadro clínico clássico de vasculite por IgA com acometimento gastrointestinal importante:",
  "O diagnóstico é clínico e, neste caso, é sustentado por:",
  "A letra B corresponde ao calendário vigente na época da prova:",
  "Quadro clínico compatível com crupe viral moderado a grave:",
  "Interpretação do caso:",
  "O principal dado para a questão é o nível sensitivo na cicatriz umbilical. Na correlação dermatomérica clássica utilizada na avaliação do trauma raquimedular:",
  "Isso corresponde diretamente a:",
  "A tríade de Cushing é formada por:",
  "Entre as alternativas, o achado que mais caracteriza a hipertensão intracraniana grave é a tríade de Cushing:",
  "Pela regra dos nove:",
  "Para adulto, o esquema de reposição inicial utilizado pelo ATLS é:",
  "O gabarito permanece atualizado. O PCDT de PEP do Ministério da Saúde mantém, para vítimas de violência sexual, profilaxia preemptiva com:",
  "Embora a paciente apresente sintomas depressivos, existem sinais sistêmicos objetivos que sugerem causa clínica, especialmente hipotireoidismo:",
  "Quadro clínico:",
  "Interpretação dos exames:",
  "A paciente está assintomática, tem história prévia de prematuridade e apresenta colo uterino curto com 20 mm em 22 semanas:",
  "Atualização importante:",
  "O quadro caracteriza abdome agudo perfurativo por úlcera péptica:",
  "O cálculo é direto:",
  "VEF1 pós-BD = 1,73 L e VEF1 previsto = 3,65 L. Assim:",
  "O quadro é fortemente sugestivo de melanoma. A lesão apresenta características clássicas de suspeição pelo ABCDE:",
  "A fórmula é:",
  "No enunciado:",
  "A investigação deve contemplar:",
  "O enunciado traz várias pistas:",
  "O quadro típico envolve contrações musculares involuntárias, sustentadas e dolorosas, podendo causar:",
  "Comentário — atualização importante:",
  "Dois achados são especialmente característicos:",
  "Considerando o histórico descrito, a adolescente de 12 anos apresenta indicação das vacinas destacadas na alternativa C:",
  "O RR compara o risco do desfecho entre expostos e não expostos:",
  "O enunciado traz:",
  "O ponto mais importante é que não se trata apenas de desidratação grave “simples”. A criança apresenta sinais de má perfusão periférica, como:",
  "Porém, a questão foi anulada porque havia ambiguidade entre duas formas possíveis de raciocínio:",
  "O quadro indica intoxicação por lítio, caracterizada por:",
  "O paciente apresenta choque hemorrágico persistente associado a FAST positivo:",
  "Como a paciente está estável e sem peritonite, deve-se solicitar tomografia computadorizada do abdome, preferencialmente com contraste, para pesquisar:",
  "A letalidade representa a proporção de pessoas com determinada doença que evoluem para óbito:",
  "Os principais sinais radiográficos sugestivos são:",
  "A unidade deve:",
  "A presença de telarca aos 7 anos, especialmente associada a outros sinais puberais, sugere ativação precoce do eixo:",
  "A lidocaína apresenta início rápido e duração adequada. O vasoconstritor:",
  "A paciente possui risco cardiovascular e trombótico muito elevado:",
  "Após estabilização das vias aéreas e circulação, deve-se:",
  "A paciente apresenta a tríade clássica da intoxicação por opioides:",
  "O quadro representa doença inflamatória pélvica grave com abscesso tubo-ovariano. São indicações de internação:",
  "O quadro é característico de íleo paralítico pós-operatório:",
  "Os protocolos ACERTO e ERAS recomendam abreviar o jejum em pacientes submetidos a cirurgias eletivas:",
  "O diagnóstico é pólipo endometrial, caracterizado por:",
  "Características anatômicas:",
  "O paciente apresenta alto risco de intolerância ou inadequação da nutrição enteral na fase inicial:",
  "O quadro é típico de tricomoníase:",
];

const SECTION_BY_KEY = new Map<string, string>();
for (const t of [...CORE_TITLES, ...LEGACY_TITLES]) {
  const key = norm(t);
  if (!SECTION_BY_KEY.has(key)) SECTION_BY_KEY.set(key, t);
}
const CANONICAL_TITLES = new Set<string>([...CORE_TITLES, ...LEGACY_TITLES]);

/** Every canonical section title the importer accepts. */
export const OFFICIAL_SECTION_TITLES: readonly string[] = [...CORE_TITLES, ...LEGACY_TITLES];

/** "🟪  Comentário" / "Comentário:" / "comentario" → "Comentário:"; null when it is not a known title. */
export function canonicalSectionTitle(text: string): string | null {
  const cleaned = stripTitleMarks(text).replace(/:$/, "");
  if (!cleaned) return null;
  return SECTION_BY_KEY.get(norm(cleaned)) ?? null;
}

/** A title as typed, without its decoration: "🟪 ", "■ " and a "Questão 37 | " prefix (the 2026.2 caderno writes
 *  "■  Questão 37 | Comentário"). */
function stripTitleMarks(text: string): string {
  return text
    .replace(/^\s*(?:🟪|■|▪|◼)\s*/u, "")
    .replace(/^\s*Quest[ãa]o\s+\d+\s*[|·–—-]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ───────────────────────────── references and internal information ─────────────────────────────

/**
 * Sections for MedHelpSpace's internal control (Karina 2026-12-11, point 3): bibliographic references, audit
 * reports, administrative notes, correction histories. They may stay in the Word file; the import ignores them, never
 * publishes them and is never blocked by them, PROVIDED they are identified by one of these titles (a paragraph that
 * is only the title, or the title followed by a colon and text). Everything after the title, up to the next title of
 * the comment's structure, the next question, the alternatives or the answer line, is ignored too. A mention of a
 * guideline inside the explanation ("Conforme o GOLD 2027") is ordinary text and is published.
 */
const INTERNAL_TITLES = new Map<string, "referencias" | "interno">([
  ...[
    "Referências",
    "Referência",
    "Referências bibliográficas",
    "Referências brasileiras",
    "Referência bibliográfica",
    "Bibliografia",
    "Fontes consultadas",
    "Fontes bibliográficas",
  ].map((t) => [norm(t), "referencias"] as [string, "referencias"]),
  ...[
    "Relatório de auditoria",
    "Auditoria",
    "Notas de auditoria",
    "Observações administrativas",
    "Observação administrativa",
    "Observações internas",
    "Observação interna",
    "Notas internas",
    "Nota interna",
    "Informações internas",
    "Informação interna",
    "Histórico de correções",
    "Histórico de alterações",
    "Controle interno",
    "Uso interno",
  ].map((t) => [norm(t), "interno"] as [string, "interno"]),
]);

/** The kind of internal section a paragraph opens, or null. `inline` = the title is followed by text on the same line. */
export function internalSectionKind(text: string): { kind: "referencias" | "interno"; inline: boolean } | null {
  const cleaned = stripTitleMarks(text);
  if (!cleaned) return null;
  const whole = INTERNAL_TITLES.get(norm(cleaned.replace(/:$/, "")));
  if (whole) return { kind: whole, inline: false };
  const m = /^([^:]{3,40}):\s*\S/.exec(cleaned);
  const head = m ? INTERNAL_TITLES.get(norm(m[1])) : undefined;
  return head ? { kind: head, inline: true } : null;
}

// ───────────────────────────── rich text (formats the platform reproduces) ─────────────────────────────

export type Flags = Omit<Seg, "t">;

export function flagsOf(r: { bold?: boolean; italic?: boolean; underline?: boolean; sup?: boolean; sub?: boolean }): Flags {
  const f: Flags = {};
  if (r.bold) f.b = true;
  if (r.italic) f.i = true;
  if (r.underline) f.u = true;
  if (r.sup) f.sup = true;
  else if (r.sub) f.sub = true;
  return f;
}

export const sameFlags = (a: Flags, b: Flags) => !!a.b === !!b.b && !!a.i === !!b.i && !!a.u === !!b.u && !!a.sup === !!b.sup && !!a.sub === !!b.sub;
export const hasFlags = (f: Flags) => !!(f.b || f.i || f.u || f.sup || f.sub);

/** Adjacent pieces with the same formats merged; empty pieces dropped. */
export function mergeSegs(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    if (!s.t) continue;
    const last = out[out.length - 1];
    if (last && sameFlags(last, s)) last.t += s.t;
    else out.push({ ...s });
  }
  return out;
}

/**
 * The lines of a paragraph with their formats, from character `from` of the runs' text, trimmed like `text`.
 * Returns undefined when no piece carries a format (the paragraph is plain text, as before) or when the pieces do not
 * give back `text` exactly (never expected: then the plain text is used and nothing is guessed).
 */
export function richLines(runs: DocxRun[], text: string, from = 0): Seg[][] | undefined {
  const segs: Seg[] = [];
  let pos = 0;
  for (const r of runs) {
    const start = pos;
    pos += r.text.length;
    if (pos <= from) continue;
    const t = start >= from ? r.text : r.text.slice(from - start);
    segs.push(r.br ? { t } : { t, ...flagsOf(r) });
  }
  let full = segs.map((s) => s.t).join("");
  // trim like String.trim(): drop leading / trailing whitespace characters from the pieces
  let lead = full.length - full.trimStart().length;
  while (lead > 0 && segs.length) {
    const s = segs[0];
    if (s.t.length <= lead) {
      lead -= s.t.length;
      segs.shift();
    } else {
      segs[0] = { ...s, t: s.t.slice(lead) };
      lead = 0;
    }
  }
  full = segs.map((s) => s.t).join("");
  let trail = full.length - full.trimEnd().length;
  while (trail > 0 && segs.length) {
    const s = segs[segs.length - 1];
    if (s.t.length <= trail) {
      trail -= s.t.length;
      segs.pop();
    } else {
      segs[segs.length - 1] = { ...s, t: s.t.slice(0, s.t.length - trail) };
      trail = 0;
    }
  }
  const lines: Seg[][] = [[]];
  for (const s of segs) {
    const parts = s.t.split("\n");
    parts.forEach((p, i) => {
      if (i > 0) lines.push([]);
      if (p) lines[lines.length - 1].push({ ...s, t: p });
    });
  }
  const merged = lines.map(mergeSegs);
  if (!merged.some((l) => l.some((s) => hasFlags(s) && s.t.trim() !== ""))) return undefined;
  const expected = text.split("\n");
  if (merged.length !== expected.length || merged.some((l, i) => l.map((s) => s.t).join("") !== expected[i])) return undefined;
  return merged;
}

/** HTML of formatted pieces: <strong> outside, then <em>, <u>, <sup>/<sub>. A piece of spaces is never wrapped. */
export function segsHtml(segs: Seg[], nl = "<br />"): string {
  return segs
    .map((s) => {
      let h = s.t.split("\n").map(esc).join(nl);
      if (!s.t.trim()) return h;
      if (s.sup) h = `<sup>${h}</sup>`;
      else if (s.sub) h = `<sub>${h}</sub>`;
      if (s.u) h = `<u>${h}</u>`;
      if (s.i) h = `<em>${h}</em>`;
      if (s.b) h = `<strong>${h}</strong>`;
      return h;
    })
    .join("");
}

// ───────────────────────────── recognition tables ─────────────────────────────

type Role = "heading" | "category" | "option" | "answer" | "section" | "historico" | "ident";

const STYLE_ROLE: Record<string, Role> = {
  "heading 1": "heading",
  heading1: "heading",
  title: "heading",
  "titulo 1": "heading",
  titulo: "heading",
  categoria: "category",
  "area e tema": "category",
  areaetema: "category",
  classificacao: "category",
  opcao: "option",
  alternativa: "option",
  option: "option",
  resposta: "answer",
  situacao: "answer",
  correct: "answer",
  secao: "section",
  intertitulo: "section",
  "heading 2": "section",
  heading2: "section",
  "titulo 2": "section",
  historico: "historico",
  identificacao: "ident",
};

function styleRole(p: DocxParagraph): Role | null {
  return STYLE_ROLE[norm(p.style)] ?? STYLE_ROLE[norm(p.styleId ?? "")] ?? null;
}

const HEADING_WORD = /\bQuest[ãa]o\b/i;
const HEADING_NUMBER = /Quest[ãa]o\s*(?:n[ºo°.]*\s*)?(\d+)/i;
// A heading typed in a plain paragraph: the whole text must be the heading.
const PLAIN_HEADING = /^\s*(?:Revalida\s+\S+\s*[·|/\-–—]\s*)?Quest[ãa]o\s+\d+\s*(?:\(\s*Revalida\s+\S+\s*\))?\s*$/i;
const IDENT_TEXT = /^\s*MEDHELPSPACE\b.*\//i;
const TEMPLATE_LINE = /Modelo\s+(MHS-[A-Z0-9-]+)\s*[·|,\-–—]\s*vers[ãa]o\s+(\d+)/i;
const CLASSIFICATION_TEXT = /^\s*Classifica[çc][ãa]o\s*:\s*/i;
const BOOKLET_LINE = /^\s*Caderno\s*:\s*(\d+)\s*$/i;
const SECONDARY_LINE = /^\s*Temas?\s+secund[aá]rios?\s*:\s*(.*)$/i;
export const OPTION_TEXT = /^\(?([A-E])\)\s*\S/;
export const OPTION_PARSE = /^\(?([A-Za-z])\)\s*([\s\S]*)$/;
const ANSWER_TEXT = /^\s*(?:✔\s*)?(?:Gabarito|Resposta|Alternativa correta)\b/i;
const ANSWER_TEXT_NO_OPTIONS = /^\s*(?:✔\s*)?(?:Gabarito|Alternativa correta)\b/i;
/** The 2026.2 caderno writes the annulment in place of the answer line: "Questão anulada pelo Inep." */
const ANNULLED_LINE = /^\s*Quest[ãa]o\s+anulada\s+pelo\s+Inep\.?\s*$/i;
/** The note that follows "(A*)": "*Questão desconsiderada do cálculo dos resultados por desajuste ao modelo estatístico." */
const DISREGARDED_NOTE = /^\s*\*\s*Quest[ãa]o\s+desconsiderada\b/i;
/** "Neurologia / Síndrome confusional aguda  |  Inep, p. 1" (or "| Prova, p. 12"): the caderno's classification line,
 *  with the booklet page — the page is internal information. */
const PAGE_CLASSIFICATION_LINE = /^(.*\S)\s*\|\s*(?:Inep|Prova|Caderno)\s*,?\s*p(?:[áa]g(?:ina)?)?\.?\s*(\d+)\s*$/i;
/** The document's own title before the first question ("Revalida 2026.2") and its booklet ("Caderno 01"). */
const DOCUMENT_EDITION = /^\s*Revalida\s+(20\d{2}(?:\.[12])?)\s*$/i;
const DOCUMENT_BOOKLET = /\bCaderno\s+0*(\d{1,2})\b/i;
const HISTORICO_TEXT = /^\s*Hist[oó]rico\s*[:·\-–—]/i;
export const LIST_MARK = /^\s*(?:❌|✔|✅|•|●|🟣|✕|✓|✘)/;
export const OPTION_LETTERS = "ABCDE";

const IDENT_EDITION = /(?:^|[^0-9.])(20\d{2}(?:\.[0-9]+)?)(?![0-9])/;
const HEADING_EDITION = /Revalida\s+([0-9][0-9.]*)/i;

export type Fmt = "bold" | "italic" | "underline" | "superscript" | "subscript";

/** Which formats a paragraph uses on real text (not on whitespace), optionally from a character offset. */
export function formatsOf(runs: DocxRun[], from = 0): { fmts: Set<Fmt>; boldChars: number; chars: number } {
  const fmts = new Set<Fmt>();
  let pos = 0;
  let chars = 0;
  let boldChars = 0;
  for (const r of runs) {
    const start = pos;
    pos += r.text.length;
    if (r.br) continue;
    if (pos <= from) continue;
    const text = start >= from ? r.text : r.text.slice(from - start);
    const n = text.replace(/\s/g, "").length;
    if (n === 0) continue;
    chars += n;
    if (r.bold) {
      boldChars += n;
      fmts.add("bold");
    }
    if (r.italic) fmts.add("italic");
    if (r.underline) fmts.add("underline");
    if (r.sup) fmts.add("superscript");
    if (r.sub) fmts.add("subscript");
  }
  return { fmts, boldChars, chars };
}

// ───────────────────────────── the parser ─────────────────────────────

type Phase = "head" | "stem" | "options" | "comment";

type Ident = { text: string; edition: string | null; editionRaw: string | null; booklet: string | null; block: number; used: boolean };

type Cur = {
  q: ParsedQuestion;
  phase: Phase;
  section: CommentSection | null;
  seen: Set<string>; // de-duplication of warnings
  historico: string | null;
  classified: boolean;
  optionOrderReported: boolean;
  /** Inside a references / internal section: what follows is ignored until the structure resumes (point 3). */
  internal: "referencias" | "interno" | null;
  /** The comment block of the current section (point 9). */
  block: CommentBlock | null;
  /** The "*Questão desconsiderada…" note under an "(A*)" answer line: published at the top of the Comentário. */
  disregardedNote: CommentPara | null;
};

type DocId = { editions: Set<string>; booklet: string | null };

export function tableText(t: DocxTable): string {
  const row = t.rows.find((r) => r.cells.some((c) => c.paragraphs.some((p) => p.text.trim())));
  if (!row) return "";
  return snip(row.cells.map((c) => c.paragraphs.map((p) => p.text.trim()).filter(Boolean).join(" ")).join(" | "), 200);
}

function blockText(b: DocxBlock): string {
  return b.kind === "p" ? snip(b.text, 200) : tableText(b);
}

function parseIdent(text: string, block: number): Ident {
  const m = IDENT_EDITION.exec(text);
  const cad = /CADERNO\s+(\d+)/i.exec(text);
  const raw = m ? m[1] : null;
  return { text, edition: raw && isValidEdition(raw) ? raw : null, editionRaw: raw, booklet: cad ? `Caderno ${Number(cad[1])}` : null, block, used: false };
}

function isQuestionHeading(p: DocxParagraph, role: Role | null): boolean {
  if (role === "heading") return HEADING_WORD.test(p.text) && p.text.trim().length <= 160;
  if (role !== null) return false;
  return PLAIN_HEADING.test(p.text);
}

export function parseOfficialQuestions(doc: DocxDocument): ParsedFile {
  const file: ParsedFile = { templateVersion: null, questions: [], fileErrors: [], fileWarnings: [], ignoredBlocks: [] };
  if (doc.trackedChanges > 0) {
    file.fileErrors.push(issue("TRACKED_CHANGES", { count: doc.trackedChanges }));
    return file;
  }
  if (doc.comments > 0) file.fileWarnings.push(issue("COMMENTS_IGNORED", { count: doc.comments }));
  if ((doc.tableLayoutRevisions ?? 0) > 0) file.fileWarnings.push(issue("TABLE_LAYOUT_REVISIONS", { count: doc.tableLayoutRevisions }));

  let cur: Cur | null = null;
  let ident: Ident | null = null;
  let seenQuestion = false;
  let templateFound = false;
  // The document's own identification, before the first question (2026.2 caderno: title "Revalida 2026.2",
  // "… Caderno 01 regular"). Used only when a question names no edition itself and has no Identificação line.
  const docId: DocId = { editions: new Set(), booklet: null };
  const scanFrontMatter = (t: string) => {
    if (seenQuestion) return;
    const e = DOCUMENT_EDITION.exec(t);
    if (e && isValidEdition(e[1])) docId.editions.add(e[1]);
    const c = DOCUMENT_BOOKLET.exec(t);
    if (c && !docId.booklet) docId.booklet = `Caderno ${Number(c[1])}`;
  };

  const ignore = (b: DocxBlock, reason: string) => {
    const text = blockText(b);
    if (text) file.ignoredBlocks.push({ index: b.index, text, reason });
  };
  const flushIdent = () => {
    if (ident && !ident.used) file.ignoredBlocks.push({ index: ident.block, text: snip(ident.text, 200), reason: "appendix" });
    ident = null;
  };
  const finish = () => {
    if (cur) finalize(cur);
    cur = null;
  };

  for (const b of doc.blocks) {
    // ── tables ──
    if (b.kind === "table") {
      if (!cur) {
        ignore(b, seenQuestion ? "appendix" : "front_matter");
        continue;
      }
      handleTable(cur, b, doc);
      continue;
    }

    const p = b;
    const hasContent = p.text.trim() !== "" || p.images.length > 0 || p.unsupported.length > 0;
    if (!hasContent) continue;
    const role = styleRole(p);
    const text = p.text.trim();

    // ── identification line (belongs to the question that follows) ──
    if (role === "ident" || (role === null && IDENT_TEXT.test(p.text))) {
      finish();
      if (ident) flushIdent();
      ident = parseIdent(text, p.index);
      continue;
    }

    // ── a question heading ──
    if (isQuestionHeading(p, role)) {
      finish();
      seenQuestion = true;
      cur = startQuestion(file, p, ident, docId);
      if (ident) (ident as Ident).used = true;
      continue;
    }

    // ── a heading that is not a question: ends the question; what follows is not content ──
    if (role === "heading") {
      scanFrontMatter(text);
      finish();
      ignore(p, seenQuestion ? "appendix" : "front_matter");
      continue;
    }

    if (!cur) {
      if (!seenQuestion && !templateFound) {
        const m = TEMPLATE_LINE.exec(p.text);
        if (m) {
          templateFound = true;
          if (m[1].toUpperCase() !== TEMPLATE_ID) file.fileErrors.push(issue("TEMPLATE_MISMATCH", { found: m[1] }));
          else {
            file.templateVersion = Number(m[2]);
            if (file.templateVersion !== TEMPLATE_VERSION) {
              // an earlier version the importer still reads: information only; an unknown one: read with care
              if (SUPPORTED_TEMPLATE_VERSIONS.includes(file.templateVersion)) file.fileWarnings.push(issue("TEMPLATE_VERSION_PREVIOUS", { found: file.templateVersion, expected: TEMPLATE_VERSION }));
              else file.fileWarnings.push(issue("TEMPLATE_VERSION_DIFFERENT", { found: file.templateVersion, expected: TEMPLATE_VERSION }));
            }
          }
          continue;
        }
      }
      scanFrontMatter(text);
      ignore(p, seenQuestion ? "appendix" : "front_matter");
      continue;
    }

    handleParagraph(cur, p, role, text);
  }
  finish();
  if (ident) flushIdent();

  // duplicates: the same edition and number twice in the same file
  const byKey = new Map<string, ParsedQuestion[]>();
  for (const q of file.questions) {
    if (q.edition && q.number !== null) {
      const k = `${q.edition}|${q.number}`;
      const list = byKey.get(k);
      if (list) list.push(q);
      else byKey.set(k, [q]);
    }
  }
  for (const list of byKey.values()) {
    if (list.length > 1) for (const q of list) q.errors.push(issue("DUPLICATE_IN_FILE", { edition: q.edition as string, number: q.number as number }));
  }

  if (file.questions.length === 0) file.fileErrors.push(issue("NO_QUESTIONS"));
  return file;
}

function startQuestion(file: ParsedFile, p: DocxParagraph, ident: Ident | null, docId: DocId): Cur {
  const docEdition = docId.editions.size === 1 ? [...docId.editions][0] : null;
  const heading = p.text.trim();
  const q: ParsedQuestion = {
    seq: file.questions.length + 1,
    blockIndex: p.index,
    heading,
    edition: null,
    number: null,
    booklet: ident?.booklet ?? (ident ? null : docId.booklet),
    classification: { area: null, specialty: null, topic: null, secondary: [], raw: null },
    stem: [],
    options: [],
    answerLine: null,
    letter: null,
    annulled: false,
    sections: [],
    ignored: [],
    errors: [],
    warnings: [],
    notices: [],
  };
  file.questions.push(q);

  // number
  const nm = HEADING_NUMBER.exec(heading);
  if (!nm) q.errors.push(issue("NUMBER_MISSING"));
  else {
    const n = Number(nm[1]);
    if (!Number.isInteger(n) || n < 1 || n > 100) q.errors.push(issue("NUMBER_OUT_OF_RANGE", { number: nm[1].length > 8 ? nm[1].slice(0, 8) : n }));
    else q.number = n;
  }

  // edition: the heading first, else the last Identificação line
  const he = HEADING_EDITION.exec(heading);
  if (he) {
    const token = he[1].replace(/\.+$/, "");
    if (!isValidEdition(token)) q.errors.push(issue("EDITION_INVALID", { value: token }));
    else {
      q.edition = token;
      // two editions for the same question: an identification error (Karina 2026-12-11, point 6), never a guess
      if (ident?.edition && ident.edition !== token) q.errors.push(issue("EDITION_CONFLICT", { heading: token, identification: ident.edition }));
    }
  } else if (ident) {
    if (ident.edition) {
      q.edition = ident.edition;
      q.notices.push(issue("EDITION_FROM_IDENTIFICATION", { edition: ident.edition }));
    } else if (ident.editionRaw) q.errors.push(issue("EDITION_INVALID", { value: ident.editionRaw }));
    else q.errors.push(issue("EDITION_MISSING"));
  } else if (docEdition) {
    // one edition named by the document's title, none by the question: that edition, said in the review
    q.edition = docEdition;
    q.notices.push(issue("EDITION_FROM_DOCUMENT", { edition: docEdition }));
  } else q.errors.push(issue("EDITION_MISSING"));

  return { q, phase: "head", section: null, seen: new Set(), historico: null, classified: false, optionOrderReported: false, internal: null, block: null, disregardedNote: null };
}

/** Reports a warning/error once per question. */
function once(cur: Cur, list: ImportIssue[], key: string, i: ImportIssue) {
  if (cur.seen.has(key)) return;
  cur.seen.add(key);
  list.push(i);
}

/** The block a paragraph of this part of the question belongs to (risk warnings name it). */
function blockOf(cur: Cur, where: "header" | "stem" | "options" | "comment" | "table"): QuestionBlock | null {
  if (where === "stem" || where === "table") return "enunciado";
  if (where === "options") return "alternativas";
  if (where === "comment") return cur.block ?? "comentario";
  return null; // classification / booklet lines: never published
}

function reportUnsupported(cur: Cur, p: DocxParagraph, where: "header" | "stem" | "options" | "comment" | "table", block: QuestionBlock | null = blockOf(cur, where)) {
  for (const what of p.unsupported) {
    if (what === "equation_text") {
      // read as its exact text; only the math typeface is not reproduced
      if (block !== null) once(cur, cur.q.notices, `eq|${where}`, issue("EQUATION_AS_TEXT", { where, block, text: snip(p.text, 60) }));
      continue;
    }
    if (SOFT_UNSUPPORTED_KINDS.includes(what)) {
      if (what === "merged_cells") continue; // reported per table
      if (block === null) continue; // a link in a line that is never published loses nothing
      once(cur, cur.q.warnings, `soft|${where}|${what}`, issue("LINK_OR_FIELD_AS_TEXT", { what, where, block }));
    } else once(cur, cur.q.errors, `uns|${where}|${what}`, issue("UNSUPPORTED_OBJECT", { what, where }));
  }
}

function reportAutoList(cur: Cur, p: DocxParagraph, where: "stem" | "options" | "comment") {
  if (p.numbered && !LIST_MARK.test(p.text)) cur.q.warnings.push(issue("AUTO_LIST", { where, text: snip(p.text, 60), block: blockOf(cur, where) as string }));
}

/** Ends an internal section when the paragraph resumes the question's structure; true = the paragraph is ignored. */
function inInternalSection(cur: Cur, p: DocxParagraph, role: Role | null, text: string): boolean {
  if (!cur.internal) return false;
  const resumes =
    role === "section" ||
    role === "option" ||
    role === "answer" ||
    role === "category" ||
    role === "historico" ||
    (p.images.length === 0 && !text.includes("\n") && canonicalSectionTitle(text) !== null) ||
    (cur.phase !== "comment" && (OPTION_TEXT.test(text) || ANSWER_TEXT.test(text)));
  const again = internalSectionKind(text);
  if (resumes && !again) {
    cur.internal = null;
    return false;
  }
  if (again && !again.inline) cur.internal = again.kind;
  if (text) cur.q.ignored.push({ what: cur.internal, text: text.replace(/\n/g, " ") });
  return true;
}

function classify(cur: Cur, text: string) {
  const q = cur.q;
  if (cur.classified) {
    q.warnings.push(issue("CLASSIFICATION_DUPLICATE"));
    return;
  }
  cur.classified = true;
  const raw = text.replace(CLASSIFICATION_TEXT, "").trim();
  q.classification.raw = raw;
  const parts = raw
    .split(/\s*[·›]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 3) {
    q.classification.area = parts[0];
    q.classification.specialty = parts[1];
    q.classification.topic = parts[2];
  } else if (parts.length === 2) {
    q.classification.specialty = parts[0];
    q.classification.topic = parts[1];
  } else {
    q.warnings.push(issue("CLASSIFICATION_PARTS", { count: parts.length }));
  }
}

/** "Neurologia / Síndrome confusional aguda" → specialty + topic (a topic may itself contain " / "). */
function classifyBySlash(cur: Cur, raw: string) {
  const q = cur.q;
  cur.classified = true;
  q.classification.raw = raw.trim();
  const parts = raw.split(/\s+\/\s+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 2) {
    q.classification.specialty = parts[0];
    q.classification.topic = parts.slice(1).join(" / ");
  } else q.warnings.push(issue("CLASSIFICATION_PARTS", { count: parts.length }));
}

function answerInfo(line: string): { annulled: boolean; letter: string | null; disregarded: boolean } {
  const annulled = /anulad/i.test(line);
  const paren = /\(([A-E])(\*?)\)/.exec(line);
  const prelim = /Letra\s+preliminar\s*:\s*\(?([A-E])\b/i.exec(line);
  return { annulled, letter: paren ? paren[1] : prelim ? prelim[1].toUpperCase() : null, disregarded: !!(paren && paren[2]) };
}

function handleParagraph(cur: Cur, p: DocxParagraph, role: Role | null, text: string) {
  const q = cur.q;
  const flat = text.replace(/\n/g, " ");

  // ── lines of any phase before the comment ──
  if (cur.phase !== "comment") {
    // "Caderno: 1" and "Temas secundários: A; B" are written in the Categoria style by the MHS-QO template (or as
    // plain lines): checked before the classification line, so they never count as a second classification.
    const bm = BOOKLET_LINE.exec(text);
    if (bm && (role === null || role === "category")) {
      q.booklet = `Caderno ${Number(bm[1])}`;
      return;
    }
    const sm = SECONDARY_LINE.exec(text);
    if (sm && (role === null || role === "category")) {
      q.classification.secondary = sm[1].split(";").map((s) => s.trim()).filter(Boolean);
      return;
    }
    if (role === "category" || CLASSIFICATION_TEXT.test(text)) {
      classify(cur, flat);
      reportUnsupported(cur, p, "header");
      return;
    }
    // the caderno's line "Especialidade / Tema  |  Inep, p. 1", right after the heading: the classification as the
    // document gives it (her matrix decides the platform's topic); the booklet page is internal information
    const pm = cur.phase === "head" && role === null && !cur.classified ? PAGE_CLASSIFICATION_LINE.exec(flat) : null;
    if (pm) {
      classifyBySlash(cur, pm[1]);
      q.ignored.push({ what: "pagina", text: flat });
      reportUnsupported(cur, p, "header");
      return;
    }
  }

  // ── Histórico: never published ──
  if (role === "historico" || (cur.phase === "comment" && !cur.section && role === null && HISTORICO_TEXT.test(text))) {
    cur.historico = (cur.historico ? cur.historico + " " : "") + flat;
    q.ignored.push({ what: "historico", text: flat });
    return;
  }

  // ── references and internal information (point 3): ignored, never published, never blocking. Only after the
  //    answer line: a stem may legitimately say "Referência: 70 a 99 mg/dL". ──
  if (inInternalSection(cur, p, role, text)) return;
  if ((cur.phase === "comment" || (role === "section" && q.answerLine !== null)) && p.images.length === 0 && role !== "option" && role !== "answer" && role !== "category") {
    const ik = internalSectionKind(text);
    if (ik) {
      cur.phase = "comment";
      cur.internal = ik.kind;
      q.ignored.push({ what: ik.kind, text: flat });
      return;
    }
  }

  // ── a section title (style) starts the comment even if the answer line is missing ──
  if (role === "section") {
    cur.phase = "comment";
    const title = canonicalSectionTitle(text);
    if (!title && cur.section && isSentence(text) && p.images.length === 0) {
      // a sentence of the comment written in a heading style by accident (2026.2 Q49): kept as a paragraph of the
      // section it is in, word for word; said in the review
      q.notices.push(issue("HEADING_STYLE_AS_TEXT", { text: snip(text, 80) }));
      reportUnsupported(cur, p, "comment");
      // the bold of the heading style is the style's look, not an emphasis of the author
      const para = commentPara(withoutStyleBold(p.runs));
      if (para.runs.length) cur.section.paras.push(para);
      return;
    }
    if (!title) {
      q.errors.push(issue("SECTION_UNKNOWN", { title: snip(text, 80) }));
      cur.section = { title: text, paras: [] };
      return;
    }
    cur.section = { title, paras: [] };
    cur.block = commentBlockOf(title, cur.block);
    q.sections.push(cur.section);
    return;
  }

  // ── the answer line ──
  if (role === "answer") {
    if (q.answerLine !== null) {
      q.errors.push(issue("ANSWER_DUPLICATE"));
      return;
    }
    setAnswer(cur, p, text, flat);
    return;
  }
  if (role === null && q.answerLine === null && cur.phase === "options" && ANNULLED_LINE.test(text)) {
    setAnswer(cur, p, text, flat);
    return;
  }
  if (
    role === null &&
    q.answerLine === null &&
    ((cur.phase === "options" && ANSWER_TEXT.test(text)) || (cur.phase === "stem" && q.options.length === 0 && ANSWER_TEXT_NO_OPTIONS.test(text)))
  ) {
    setAnswer(cur, p, text, flat);
    return;
  }

  // ── options ──
  const optionByText = role === null && (cur.phase === "options" || (cur.phase === "stem" && hasStemText(q))) && OPTION_TEXT.test(text);
  if (cur.phase !== "comment" && (role === "option" || optionByText)) {
    cur.phase = "options";
    const m = OPTION_PARSE.exec(text);
    if (!m) {
      q.errors.push(issue("OPTION_NO_LETTER", { text: snip(text, 60) }));
      return;
    }
    const letter = m[1].toUpperCase();
    const body = m[2].trim();
    if (q.options.length >= MAX_OPTIONS) {
      once(cur, q.errors, "options-many", issue("OPTIONS_TOO_MANY", { max: MAX_OPTIONS }));
      return;
    }
    const expected = OPTION_LETTERS[q.options.length];
    if (letter !== expected && !cur.optionOrderReported) {
      cur.optionOrderReported = true;
      q.errors.push(issue("OPTION_ORDER", { expected, found: letter }));
    }
    if (!body) q.errors.push(issue("OPTION_EMPTY", { letter }));
    // formats of the option text (the label is not part of it). Options are shown entirely in bold: a bold that
    // covers the whole text is the same thing; a bold on PART of it cannot be shown, so that passage is named and
    // the Alternativas block cannot be imported until the Word file is corrected (point 4).
    const labelLen = p.text.length - p.text.replace(/^\s*\(?[A-Za-z]\)\s*/, "").length;
    const lines = richLines(p.runs, body, labelLen);
    let rich: Seg[] | undefined = lines && lines.length === 1 ? lines[0] : undefined;
    if (rich) {
      const f = formatsOf(p.runs, labelLen);
      if (f.boldChars > 0 && f.boldChars < f.chars) {
        const passage = rich.filter((s) => s.b && s.t.trim()).map((s) => s.t.trim()).join(" … ");
        q.warnings.push(issue("FORMAT_NOT_REPRODUCED", { format: "bold", where: "options", block: "alternativas", text: `(${letter}) ${snip(passage, 80)}` }));
      }
      rich = mergeSegs(rich.map((s) => {
        const { b: _b, ...rest } = s;
        return rest;
      }));
      if (!rich.some((s) => hasFlags(s) && s.t.trim() !== "")) rich = undefined;
    }
    q.options.push(rich ? { letter, text: body, rich } : { letter, text: body });
    reportUnsupported(cur, p, "options");
    if (p.images.length) once(cur, q.errors, "img|options", issue("IMAGE_NOT_ALLOWED", { where: "options" }));
    return;
  }

  // ── what is left depends on the phase ──
  if (cur.phase === "comment") {
    if (role === "option") {
      q.errors.push(issue("OUT_OF_PLACE", { role: "option", text: snip(text, 60) }));
      return;
    }
    if (role === "category") {
      q.errors.push(issue("OUT_OF_PLACE", { role: "classification", text: snip(text, 60) }));
      return;
    }
    // text recognised as a known section title (a document written in plain paragraphs)
    const asTitle = p.images.length === 0 ? canonicalSectionTitle(text) : null;
    if (asTitle && !text.includes("\n")) {
      cur.section = { title: asTitle, paras: [] };
      cur.block = commentBlockOf(asTitle, cur.block);
      q.sections.push(cur.section);
      return;
    }
    if (!cur.section && q.disregarded && !cur.disregardedNote && DISREGARDED_NOTE.test(text)) {
      cur.disregardedNote = commentPara(p.runs);
      return;
    }
    if (p.images.length) {
      // a figure of the comment: allowed in its own paragraph (no text), inside a section (2026.2 Q27, Q37)
      if (text || !cur.section) {
        once(cur, q.errors, "img|comment", issue("IMAGE_NOT_ALLOWED", { where: "comment" }));
        if (!text) return;
      } else {
        for (const img of p.images) {
          if (!ALLOWED_IMAGE_TYPES.includes(img.contentType)) q.errors.push(issue("IMAGE_FORMAT_UNSUPPORTED", { name: img.name, contentType: img.contentType }));
          cur.section.paras.push({ runs: [], image: { name: img.name, sha256: img.sha256, contentType: img.contentType, size: img.size } });
        }
        q.notices.push(issue("IMAGE_IN_COMMENT", { count: p.images.length }));
        return;
      }
    }
    reportUnsupported(cur, p, "comment");
    // an automatic bullet list item ("●" in Word): the bullet is the platform's list mark (2026.2 caderno: Resumo-chave
    // and Comentário lists); numbered lists stay a conferência (their numbers are not reproduced)
    const bullet = p.numbered && p.listFormat === "bullet" && !LIST_MARK.test(p.text);
    if (!bullet) reportAutoList(cur, p, "comment");
    if (!cur.section) {
      if (text) q.errors.push(issue("TEXT_BEFORE_SECTION", { text: snip(text, 80) }));
      return;
    }
    // bold, italic, underline, superscript and subscript are reproduced in the comment (point 4)
    const para = commentPara(p.runs);
    if (para.runs.length) {
      if (bullet) para.runs.unshift({ t: "• " });
      cur.section.paras.push(para);
    }
    return;
  }

  if (cur.phase === "options") {
    if (!text && !p.images.length) reportUnsupported(cur, p, "options");
    else q.errors.push(issue("STEM_AFTER_OPTIONS", { text: snip(text || "[image]", 60) }));
    return;
  }

  // ── the stem (phase head / stem) ──
  cur.phase = "stem";
  reportUnsupported(cur, p, "stem");
  reportAutoList(cur, p, "stem");
  if (p.images.length) {
    for (const img of p.images) {
      if (!ALLOWED_IMAGE_TYPES.includes(img.contentType)) q.errors.push(issue("IMAGE_FORMAT_UNSUPPORTED", { name: img.name, contentType: img.contentType }));
      q.stem.push({ k: "image", name: img.name, sha256: img.sha256, contentType: img.contentType, size: img.size });
    }
    if (text) q.warnings.push(issue("IMAGE_WITH_TEXT", { block: "enunciado" }));
  }
  if (text) {
    // bold, italic, underline, superscript and subscript are reproduced in the stem (point 4)
    const rich = richLines(p.runs, text);
    q.stem.push(rich ? { k: "p", lines: text.split("\n"), rich } : { k: "p", lines: text.split("\n") });
  }
}

function setAnswer(cur: Cur, p: DocxParagraph, text: string, flat: string) {
  const q = cur.q;
  q.answerLine = flat;
  const info = answerInfo(text);
  q.annulled = info.annulled;
  q.letter = info.letter;
  if (info.disregarded && !info.annulled) q.disregarded = true;
  cur.phase = "comment";
  reportUnsupported(cur, p, "header");
}

/** A paragraph that reads as a sentence, not as a title: long, and ending with a full stop. */
function isSentence(text: string): boolean {
  const t = text.trim();
  return t.length >= 60 && /[.!?…]["”»)]?$/.test(t);
}

function hasStemText(q: ParsedQuestion): boolean {
  return q.stem.some((s) => s.k === "p" || s.k === "table");
}

/** Runs of a comment paragraph: formats kept (bold, italic, underline, super/subscript), line breaks kept, adjacent
 *  runs with the same formats merged. */
export function commentPara(runs: DocxRun[]): CommentPara {
  const out: CommentPara["runs"] = [];
  for (const r of runs) {
    if (r.br) {
      out.push({ t: "", br: true });
      continue;
    }
    if (!r.text) continue;
    const last = out[out.length - 1];
    const f = flagsOf(r);
    if (last && !last.br && sameFlags(last, f)) last.t += r.text;
    else out.push({ t: r.text, ...f });
  }
  // a paragraph with no text at all (only breaks / spaces) is not a paragraph
  const any = out.some((x) => !x.br && x.t.trim() !== "");
  return { runs: any ? out : [] };
}

function handleTable(cur: Cur, t: DocxTable, doc: DocxDocument) {
  const q = cur.q;
  if (cur.internal) {
    // a table inside the references / internal section: ignored with it (point 3)
    const s = tableText(t);
    if (s) q.ignored.push({ what: cur.internal, text: s });
    return;
  }
  if (cur.phase === "comment") {
    if (calloutSection(cur, t)) return;
    once(cur, q.errors, "table|comment", issue("TABLE_NOT_ALLOWED", { where: "comment" }));
    return;
  }
  if (cur.phase === "options") {
    q.errors.push(issue("STEM_AFTER_OPTIONS", { text: "[table]" }));
    return;
  }
  cur.phase = "stem";
  const rows: string[][] = [];
  const richRows: Seg[][][] = [];
  let anyRich = false;
  for (const r of t.rows) {
    const cells: string[] = [];
    const richCells: Seg[][] = [];
    const header = rows.length === 0; // the first row with text is the header (shown in bold)
    for (const c of r.cells) {
      if (c.tables.length) once(cur, q.errors, "table-nested", issue("TABLE_NESTED"));
      const parts: string[] = [];
      const richParts: Seg[][] = [];
      for (const p of c.paragraphs) {
        if (p.images.length) once(cur, q.errors, "img|table", issue("IMAGE_NOT_ALLOWED", { where: "table" }));
        reportUnsupported(cur, p, "table");
        const s = p.text.trim();
        if (!s) continue;
        parts.push(s);
        // formats are reproduced in the cells (point 4); the header row is already bold
        const lines = richLines(p.runs, s);
        const segs: Seg[] = lines ? lines.flatMap((l, i) => (i > 0 ? [{ t: "\n" }, ...l] : l)) : [{ t: s }];
        richParts.push(header ? segs.map(({ b: _b, ...rest }) => rest) : segs);
      }
      cells.push(parts.join("\n"));
      const cellSegs = mergeSegs(richParts.flatMap((segs, i) => (i > 0 ? [{ t: "\n" }, ...segs] : segs)));
      if (cellSegs.some((s) => hasFlags(s) && s.t.trim() !== "")) anyRich = true;
      richCells.push(cellSegs);
    }
    if (cells.some((c) => c !== "")) {
      rows.push(cells);
      richRows.push(richCells);
    }
  }
  if (doc.unsupported.some((u) => u.index === t.index && u.what === "merged_cells")) once(cur, q.warnings, "merged", issue("TABLE_MERGED_CELLS", { block: "enunciado" }));
  if (rows.length === 0) {
    q.warnings.push(issue("TABLE_EMPTY"));
    return;
  }
  q.stem.push(anyRich ? { k: "table", rows, rich: richRows } : { k: "table", rows });
}

/**
 * A one-cell table whose first line is a section title (the 2026.2 caderno draws "PEGA REVALIDA" in a box): it is
 * that section, its other lines its paragraphs — the box is only a frame. Anything else in the cell keeps the table
 * refused in the comment.
 */
function calloutSection(cur: Cur, t: DocxTable): boolean {
  if (t.rows.length !== 1 || t.rows[0].cells.length !== 1) return false;
  const cell = t.rows[0].cells[0];
  if (cell.tables.length) return false;
  const paras = cell.paragraphs.filter((p) => p.text.trim() !== "" || p.images.length > 0);
  if (paras.length < 2 || paras.some((p) => p.images.length > 0)) return false;
  const title = canonicalSectionTitle(paras[0].text);
  if (!title || paras[0].text.includes("\n")) return false;
  const q = cur.q;
  cur.section = { title, paras: [] };
  cur.block = commentBlockOf(title, cur.block);
  q.sections.push(cur.section);
  for (const p of paras.slice(1)) {
    reportUnsupported(cur, p, "comment");
    const bullet = p.numbered && p.listFormat === "bullet" && !LIST_MARK.test(p.text);
    if (!bullet) reportAutoList(cur, p, "comment");
    const para = commentPara(p.runs);
    if (para.runs.length) {
      if (bullet) para.runs.unshift({ t: "• " });
      cur.section.paras.push(para);
    }
  }
  return true;
}

function finalize(cur: Cur) {
  const q = cur.q;
  // stem
  if (!q.stem.some((s) => s.k === "p" || s.k === "table")) q.errors.push(issue("STEM_EMPTY"));
  const images = q.stem.filter((s) => s.k === "image").length;
  if (images > MAX_STEM_IMAGES) q.errors.push(issue("STEM_IMAGES_TOO_MANY", { count: images, max: MAX_STEM_IMAGES }));
  else if (images > 1) q.notices.push(issue("STEM_IMAGES_IN_PLACE", { count: images }));
  // options
  if (q.options.length < 2) q.errors.push(issue("OPTIONS_TOO_FEW", { count: q.options.length }));
  // answer
  if (q.answerLine === null) q.errors.push(issue("ANSWER_MISSING"));
  else {
    if (q.letter === null && cur.historico) {
      const h = /\(([A-E])\)/.exec(cur.historico);
      if (h) {
        q.letter = h[1];
        q.notices.push(issue("LETTER_FROM_HISTORICO", { letter: h[1] }));
      }
    }
    if (q.letter === null) q.errors.push(issue("ANSWER_LETTER_MISSING"));
    else if (q.options.length > 0 && !q.options.some((o) => o.letter === q.letter)) q.errors.push(issue("ANSWER_LETTER_NOT_IN_OPTIONS", { letter: q.letter }));
  }
  if (q.annulled) q.notices.push(issue("QUESTION_ANNULLED"));
  if (q.disregarded) {
    q.notices.push(issue("QUESTION_DISREGARDED", { letter: q.letter ?? "?" }));
    if (cur.disregardedNote) {
      const com = q.sections.find((s) => s.title === "Comentário:");
      if (com) com.paras.unshift(cur.disregardedNote);
      else q.errors.push(issue("TEXT_BEFORE_SECTION", { text: "*Questão desconsiderada…" }));
    }
  }
  // comment
  if (q.sections.length === 0 && !q.errors.some((e) => e.code === "SECTION_UNKNOWN" || e.code === "TEXT_BEFORE_SECTION")) q.warnings.push(issue("NO_COMMENT"));
  {
    let b: CommentBlock | null = null;
    for (const s of q.sections) {
      b = commentBlockOf(s.title, b);
      if (s.paras.length === 0) q.warnings.push(issue("SECTION_EMPTY", { title: s.title, block: b }));
      // a PEGA REVALIDA line without a pega/certo symbol is flagged, never given one by its position: the PEGA block
      // cannot be published until the Word document carries the symbols (Karina 2026-12-13, 1a2717409f6ad37b item 4)
      if (s.title === "PEGA REVALIDA:") {
        const plain = s.paras.filter((para) => {
          const t = para.runs.map((r) => r.t).join("").trim();
          return t !== "" && !PEGA_MARK.test(t);
        }).length;
        if (plain > 0) q.warnings.push(issue("PEGA_UNMARKED", { count: plain, block: "pega" }));
      }
    }
  }
  // classification
  if (!cur.classified) q.notices.push(issue("CLASSIFICATION_MISSING"));
}

/**
 * An annulled question whose file names no letter (Inep's definitive key only says "Anulada"): the letter chosen in
 * the review is stored as the technical letter. It is never shown, and answers to an annulled question are not
 * counted. Any other question, or a letter that is not one of the options, is returned unchanged.
 */
export function withInternalLetter(q: ParsedQuestion, letter: string | null | undefined): ParsedQuestion {
  if (!q.annulled || q.letter !== null || typeof letter !== "string") return q;
  if (!q.options.some((o) => o.letter === letter)) return q;
  return {
    ...q,
    letter,
    errors: q.errors.filter((e) => e.code !== "ANSWER_LETTER_MISSING"),
    notices: [...q.notices, issue("ANNULLED_LETTER_CHOSEN", { letter })],
  };
}

// ───────────────────────────── the builder ─────────────────────────────

/** `<h3><strong>Questão 5 · Revalida 2020 · Anulada</strong></h3>` — the first line of every question. */
export function officialHeader(edition: string, number: number, annulled: boolean): string {
  const n = Number.isFinite(number) ? Math.trunc(number) : 0;
  return `<h3><strong>Questão ${n} · Revalida ${esc(String(edition))}${annulled ? " · Anulada" : ""}</strong></h3>`;
}

export type Run = { t: string; b?: boolean; i?: boolean; u?: boolean; sup?: boolean; sub?: boolean; br?: boolean };

/** A run's text with its formats other than bold (bold groups are wrapped by paraHtml, as build_import.py did). */
function inner(r: Run): string {
  let h = esc(r.t);
  if (!r.t.trim()) return h;
  if (r.sup) h = `<sup>${h}</sup>`;
  else if (r.sub) h = `<sub>${h}</sub>`;
  if (r.u) h = `<u>${h}</u>`;
  if (r.i) h = `<em>${h}</em>`;
  return h;
}

// Same marks as build_import.py (MARK), extended with the two marks of the DPOC document: ✕ (pega) and ✓ (certo).
// build_import.py matched the mark on the paragraph's HTML; here it is matched on the runs, which gives the same
// result for every paragraph of the published questions and also handles a mark that sits alone in a bold run
// (the DPOC document writes "✕" and "•  " in bold: the HTML way would leave an empty <strong></strong> in the item).
export const MARK = /^\s*(❌|✔|✅|•|●|🟣|✕|✓|✘)️?\s*/;
/** The symbols of a PEGA REVALIDA line: a trap (❌ ✘ ✕) or the correct guidance (✅ ✔ ✓). Shown as ❌ and a purple ✔. */
export const PEGA_MARK = /^\s*(?:❌|✕|✘|✔|✅|✓)/;

/** The html of one comment paragraph: bold merged into <strong>, line breaks as <br />, stripped (parse2.py runs()). */
export function paraHtml(runs: Run[]): string {
  let h = "";
  let i = 0;
  while (i < runs.length) {
    const r = runs[i];
    if (r.br) {
      h += "<br />";
      i++;
    } else if (r.b) {
      let j = i;
      let buf = "";
      let html = "";
      while (j < runs.length && runs[j].b && !runs[j].br) {
        buf += runs[j].t;
        html += inner(runs[j]);
        j++;
      }
      h += buf.trim() ? `<strong>${html}</strong>` : html;
      i = j;
    } else {
      h += inner(r);
      i++;
    }
  }
  return h.trim();
}

/** Leading and trailing runs that are only spaces do not count (the old html was stripped). */
export function trimRuns(runs: Run[]): Run[] {
  let from = 0;
  let to = runs.length;
  while (from < to && !runs[from].br && runs[from].t.trim() === "") from++;
  while (to > from && !runs[to - 1].br && runs[to - 1].t.trim() === "") to--;
  return runs.slice(from, to);
}

/** If the paragraph starts with a list mark: the mark and the runs that remain. */
export function splitMark(runs: Run[]): { mark: string; rest: Run[] } | null {
  const first = runs[0];
  if (!first || first.br) return null;
  const m = MARK.exec(first.t);
  if (!m) return null;
  const rest = runs.slice();
  const remaining = first.t.slice(m[0].length);
  if (remaining) rest[0] = { ...first, t: remaining };
  else {
    rest.shift();
    // the mark stood alone in its run (a bold "✕" before the text): the spaces after it belong to the mark too
    if (rest[0] && !rest[0].br) {
      const t = rest[0].t.replace(/^\s+/, "");
      if (t) rest[0] = { ...rest[0], t };
      else rest.shift();
    }
  }
  return { mark: m[1], rest };
}

function explanationHtml(sections: CommentSection[]): string {
  const out: string[] = [];
  let buf: string[] = [];
  let kind: string | null = null;
  const flush = () => {
    if (buf.length) {
      const cls = kind === "pega" ? ' class="pega"' : kind === "certo" ? ' class="certo"' : kind === "resumo" ? ' class="resumo"' : "";
      out.push(`<ul${cls}>` + buf.map((x) => `<li>${x}</li>`).join("") + "</ul>");
    }
    buf = [];
    kind = null;
  };
  for (const s of sections) {
    flush();
    out.push(`<h4>${esc(s.title)}</h4>`);
    for (const para of s.paras) {
      if (para.image) {
        flush();
        out.push(`<p><img src="${importImagePlaceholder(para.image.sha256)}" alt="" /></p>`);
        continue;
      }
      const runs = trimRuns(para.runs);
      if (runs.length === 0) continue;
      const sm = splitMark(runs);
      if (sm) {
        const mk = sm.mark;
        const k = mk === "❌" || mk === "✕" || mk === "✘" ? "pega" : mk === "✔" || mk === "✅" || mk === "✓" ? "certo" : mk === "🟣" ? "resumo" : mk === "•" && s.title === "Resumo-chave:" ? "resumo" : "plain";
        if (kind && kind !== k) flush();
        kind = k;
        buf.push(paraHtml(sm.rest));
      } else {
        flush();
        out.push(`<p>${paraHtml(runs)}</p>`);
      }
    }
  }
  flush();
  return out.join("\n");
}

function stemHtml(stem: StemBlock[]): string[] {
  const parts: string[] = [];
  // one figure: the question's media_url (shown above the statement, as every registered question); several: each in
  // its own paragraph, in the order and at the place the document has them
  const inline = stem.filter((s) => s.k === "image").length > 1;
  for (const s of stem) {
    if (s.k === "image") {
      if (inline) parts.push(`<p><img src="${importImagePlaceholder(s.sha256)}" alt="" /></p>`);
      continue;
    }
    if (s.k === "p") parts.push("<p>" + (s.rich ? s.rich.map((l) => segsHtml(l)) : s.lines.map(esc)).join("<br />") + "</p>");
    else if (s.k === "table") {
      const body = s.rows
        .map((cells, i) => "<tr>" + cells.map((c, j) => {
          const cellRich = s.rich?.[i]?.[j];
          const html = cellRich ? segsHtml(cellRich, "<br>") : c.split("\n").map(esc).join("<br>");
          return i === 0 ? `<th>${html}</th>` : `<td>${html}</td>`;
        }).join("") + "</tr>")
        .join("");
      parts.push(`<div class="quiz-table-wrap"><table class="quiz-table">${body}</table></div>`);
    }
  }
  return parts;
}

// ── defensive validation of what comes from the browser ──

type Bag = { errors: ImportIssue[]; chars: number };
const isRec = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function str(bag: Bag, v: unknown, field: string, max = MAX_TEXT): string | null {
  if (typeof v !== "string") {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  if (v.length > max) {
    bag.errors.push(issue("INPUT_TOO_LARGE", { field }));
    return null;
  }
  bag.chars += v.length;
  if (bag.chars > MAX_TOTAL_CHARS) {
    bag.errors.push(issue("INPUT_TOO_LARGE", { field: "total" }));
    bag.chars = Number.MIN_SAFE_INTEGER;
    return null;
  }
  return v;
}

/** Formatted pieces from the browser: only text and the five formats, and they must give back `expected` exactly. */
function segsIn(bag: Bag, raw: unknown, field: string, expected: string, dropBold = false): Seg[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_RUNS) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  const out: Seg[] = [];
  for (const r of raw) {
    if (!isRec(r) || typeof r.t !== "string" || r.t.length > MAX_TEXT) {
      bag.errors.push(issue("INPUT_INVALID", { field }));
      return null;
    }
    const s: Seg = { t: r.t };
    if (r.b === true && !dropBold) s.b = true;
    if (r.i === true) s.i = true;
    if (r.u === true) s.u = true;
    if (r.sup === true) s.sup = true;
    else if (r.sub === true) s.sub = true;
    out.push(s);
  }
  if (out.map((s) => s.t).join("") !== expected) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  return mergeSegs(out);
}

function validate(input: unknown): { errors: ImportIssue[]; value: ParsedQuestion | null } {
  const bag: Bag = { errors: [], chars: 0 };
  const bad = (field: string) => bag.errors.push(issue("INPUT_INVALID", { field }));
  if (!isRec(input)) return { errors: [issue("INPUT_INVALID", { field: "question" })], value: null };

  // identification
  const edition = input.edition;
  if (edition === null || edition === undefined || edition === "") bag.errors.push(issue("EDITION_MISSING"));
  else if (!isValidEdition(edition)) bag.errors.push(issue("EDITION_INVALID", { value: typeof edition === "string" ? snip(edition, 20) : "?" }));
  const number = input.number;
  if (number === null || number === undefined) bag.errors.push(issue("NUMBER_MISSING"));
  else if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 150) bag.errors.push(issue("NUMBER_OUT_OF_RANGE", { number: typeof number === "number" ? number : 0 }));
  if (typeof input.annulled !== "boolean") bad("annulled");

  // stem
  const stem: StemBlock[] = [];
  if (!Array.isArray(input.stem)) bad("stem");
  else if (input.stem.length > MAX_STEM_BLOCKS) bag.errors.push(issue("INPUT_TOO_LARGE", { field: "stem" }));
  else {
    for (const raw of input.stem) {
      if (!isRec(raw)) {
        bad("stem");
        continue;
      }
      if (raw.k === "p") {
        if (!Array.isArray(raw.lines) || raw.lines.length < 1 || raw.lines.length > MAX_LINES) {
          bad("stem.lines");
          continue;
        }
        const lines: string[] = [];
        for (const l of raw.lines) {
          const s = str(bag, l, "stem.lines");
          if (s !== null) lines.push(s);
        }
        if (raw.rich !== undefined) {
          if (!Array.isArray(raw.rich) || raw.rich.length !== lines.length) {
            bad("stem.rich");
            continue;
          }
          const rich: Seg[][] = [];
          for (const [i, l] of raw.rich.entries()) {
            const segs = segsIn(bag, l, "stem.rich", lines[i]);
            if (segs) rich.push(segs);
          }
          if (rich.length === lines.length) stem.push({ k: "p", lines, rich });
          continue;
        }
        stem.push({ k: "p", lines });
      } else if (raw.k === "table") {
        if (!Array.isArray(raw.rows) || raw.rows.length < 1 || raw.rows.length > MAX_TABLE_ROWS) {
          bad("stem.table");
          continue;
        }
        const rows: string[][] = [];
        for (const r of raw.rows) {
          if (!Array.isArray(r) || r.length < 1 || r.length > MAX_TABLE_COLS) {
            bad("stem.table");
            continue;
          }
          const cells: string[] = [];
          for (const c of r) {
            const s = str(bag, c, "stem.table", 5_000);
            if (s !== null) cells.push(s);
          }
          rows.push(cells);
        }
        if (raw.rich !== undefined) {
          if (!Array.isArray(raw.rich) || raw.rich.length !== rows.length) {
            bad("stem.table.rich");
            continue;
          }
          const rich: Seg[][][] = [];
          let okRich = true;
          for (const [i, rr] of raw.rich.entries()) {
            if (!Array.isArray(rr) || rr.length !== rows[i].length) {
              bad("stem.table.rich");
              okRich = false;
              break;
            }
            const cellsRich: Seg[][] = [];
            for (const [j, cr] of rr.entries()) {
              const segs = segsIn(bag, cr, "stem.table.rich", rows[i][j], i === 0);
              if (!segs) okRich = false;
              else cellsRich.push(segs);
            }
            rich.push(cellsRich);
          }
          if (okRich) stem.push({ k: "table", rows, rich });
          continue;
        }
        stem.push({ k: "table", rows });
      } else if (raw.k === "image") {
        const name = str(bag, raw.name, "image.name", 255);
        const sha = typeof raw.sha256 === "string" && /^[0-9a-f]{64}$/.test(raw.sha256) ? raw.sha256 : null;
        const ct = typeof raw.contentType === "string" && ALLOWED_IMAGE_TYPES.includes(raw.contentType) ? raw.contentType : null;
        const size = typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : null;
        if (!sha) bad("image.sha256");
        if (typeof raw.contentType === "string" && !ct) bag.errors.push(issue("IMAGE_FORMAT_UNSUPPORTED", { name: name ?? "?", contentType: snip(raw.contentType, 40) }));
        else if (!ct) bad("image.contentType");
        if (size === null) bad("image.size");
        if (name !== null && sha && ct && size !== null) stem.push({ k: "image", name, sha256: sha, contentType: ct, size });
      } else bad("stem.k");
    }
  }
  const images = stem.filter((s) => s.k === "image");
  if (images.length > MAX_STEM_IMAGES) bag.errors.push(issue("STEM_IMAGES_TOO_MANY", { count: images.length, max: MAX_STEM_IMAGES }));
  if (!stem.some((s) => s.k === "p" || s.k === "table")) bag.errors.push(issue("STEM_EMPTY"));

  // options
  const options: { letter: string; text: string; rich?: Seg[] }[] = [];
  if (!Array.isArray(input.options)) bad("options");
  else {
    if (input.options.length < 2) bag.errors.push(issue("OPTIONS_TOO_FEW", { count: input.options.length }));
    else if (input.options.length > MAX_OPTIONS) bag.errors.push(issue("OPTIONS_TOO_MANY", { max: MAX_OPTIONS }));
    else {
      input.options.forEach((raw: unknown, i: number) => {
        if (!isRec(raw)) return bad("options");
        const letter = raw.letter;
        const expected = OPTION_LETTERS[i];
        if (typeof letter !== "string" || letter !== expected) {
          bag.errors.push(issue("OPTION_ORDER", { expected, found: typeof letter === "string" ? snip(letter, 5) : "?" }));
          return;
        }
        const text = str(bag, raw.text, "options.text");
        if (text === null) return;
        if (text.trim() === "") {
          bag.errors.push(issue("OPTION_EMPTY", { letter }));
          return;
        }
        if (raw.rich !== undefined) {
          // options are shown entirely in bold: a bold piece is never written separately
          const rich = segsIn(bag, raw.rich, "options.rich", text, true);
          if (rich) options.push({ letter, text, rich });
          return;
        }
        options.push({ letter, text });
      });
    }
  }

  // answer
  const letter = input.letter;
  if (typeof letter !== "string" || letter === "") bag.errors.push(issue("ANSWER_LETTER_MISSING"));
  else if (!OPTION_LETTERS.includes(letter) || letter.length !== 1 || (options.length > 0 && !options.some((o) => o.letter === letter))) bag.errors.push(issue("ANSWER_LETTER_NOT_IN_OPTIONS", { letter: snip(letter, 5) }));

  // comment
  const sections: CommentSection[] = [];
  if (!Array.isArray(input.sections)) bad("sections");
  else if (input.sections.length > MAX_SECTIONS) bag.errors.push(issue("INPUT_TOO_LARGE", { field: "sections" }));
  else {
    for (const raw of input.sections) {
      if (!isRec(raw) || typeof raw.title !== "string" || !Array.isArray(raw.paras)) {
        bad("sections");
        continue;
      }
      if (!CANONICAL_TITLES.has(raw.title)) {
        bag.errors.push(issue("SECTION_UNKNOWN", { title: snip(raw.title, 80) }));
        continue;
      }
      if (raw.paras.length > MAX_PARAS) {
        bag.errors.push(issue("INPUT_TOO_LARGE", { field: "paras" }));
        continue;
      }
      const paras: CommentPara[] = [];
      for (const pr of raw.paras) {
        if (!isRec(pr) || !Array.isArray(pr.runs) || pr.runs.length > MAX_RUNS) {
          bad("paras");
          continue;
        }
        const runs: CommentPara["runs"] = [];
        for (const rr of pr.runs) {
          if (!isRec(rr)) {
            bad("runs");
            continue;
          }
          const t = str(bag, rr.t, "runs.t");
          if (t === null) continue;
          if (rr.br === true) runs.push({ t, br: true });
          else {
            const run: CommentPara["runs"][number] = { t };
            if (rr.b === true) run.b = true;
            if (rr.i === true) run.i = true;
            if (rr.u === true) run.u = true;
            if (rr.sup === true) run.sup = true;
            else if (rr.sub === true) run.sub = true;
            runs.push(run);
          }
        }
        if (isRec(pr.image)) {
          const im = pr.image;
          const name = str(bag, im.name, "image.name", 255);
          const sha = typeof im.sha256 === "string" && /^[0-9a-f]{64}$/.test(im.sha256) ? im.sha256 : null;
          const ct = typeof im.contentType === "string" && ALLOWED_IMAGE_TYPES.includes(im.contentType) ? im.contentType : null;
          const size = typeof im.size === "number" && Number.isFinite(im.size) && im.size >= 0 ? im.size : null;
          if (!sha) bad("image.sha256");
          if (typeof im.contentType === "string" && !ct) bag.errors.push(issue("IMAGE_FORMAT_UNSUPPORTED", { name: name ?? "?", contentType: snip(im.contentType, 40) }));
          else if (!ct) bad("image.contentType");
          if (size === null) bad("image.size");
          if (runs.length) bad("paras");
          if (name !== null && sha && ct && size !== null) paras.push({ runs: [], image: { name, sha256: sha, contentType: ct, size } });
          continue;
        }
        paras.push({ runs });
      }
      sections.push({ title: raw.title, paras });
    }
  }

  // issues the parser already attached (identification / structure errors)
  if (Array.isArray(input.errors)) {
    for (const e of input.errors) {
      if (isRec(e) && typeof e.code === "string" && (ISSUE_CODES as readonly string[]).includes(e.code)) {
        const params: Record<string, string | number> = {};
        if (isRec(e.params)) for (const [k, v] of Object.entries(e.params)) if (typeof v === "string" || typeof v === "number") params[k] = typeof v === "string" ? snip(v, 120) : v;
        bag.errors.push(Object.keys(params).length ? { code: e.code, params } : { code: e.code });
      } else bad("errors");
    }
  } else if (input.errors !== undefined) bad("errors");

  if (bag.errors.length) return { errors: dedupe(bag.errors), value: null };
  return {
    errors: [],
    value: {
      seq: 0,
      blockIndex: 0,
      heading: "",
      edition: edition as string,
      number: number as number,
      booklet: null,
      classification: { area: null, specialty: null, topic: null, secondary: [], raw: null },
      stem,
      options,
      answerLine: null,
      letter: letter as string,
      annulled: input.annulled as boolean,
      sections,
      ignored: [],
      errors: [],
      warnings: [],
      notices: [],
    },
  };
}

function dedupe(list: ImportIssue[]): ImportIssue[] {
  const seen = new Set<string>();
  const out: ImportIssue[] = [];
  for (const i of list) {
    const k = JSON.stringify(i);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(i);
    }
  }
  return out;
}

/**
 * Builds the HTML of one parsed question. Runs on the server too, on JSON from the browser, so it re-validates
 * everything it uses; `ok: false` carries the reasons. The result is what the question pages already read:
 * `question` (header + stem), `answers` (every option in `<div><strong>(L) …</strong></div>`), `explanation_html`.
 */
export function buildOfficialQuestion(q: ParsedQuestion): { ok: true; built: BuiltQuestion } | { ok: false; errors: ImportIssue[] } {
  const v = validate(q);
  if (!v.value) return { ok: false, errors: v.errors };
  const x = v.value;
  const edition = x.edition as string;
  const number = x.number as number;

  const parts = [officialHeader(edition, number, x.annulled), ...stemHtml(x.stem)];
  const figures = x.stem.filter((s): s is Extract<StemBlock, { k: "image" }> => s.k === "image");
  const image = figures.length === 1 ? figures[0] : undefined;
  return {
    ok: true,
    built: {
      question: parts.join("\n"),
      answers: x.options.map((o) => ({ text: `<div><strong>(${o.letter}) ${o.rich ? segsHtml(o.rich) : esc(o.text)}</strong></div>`, correct: o.letter === x.letter, feedback: "" })),
      explanation_html: explanationHtml(x.sections),
      image: image ? { sha256: image.sha256, name: image.name, contentType: image.contentType } : null,
      stemImages: figures.map((f) => ({ sha256: f.sha256, name: f.name, contentType: f.contentType })),
      commentImages: x.sections.flatMap((sec) => sec.paras.flatMap((pp) => (pp.image ? [{ sha256: pp.image.sha256, name: pp.image.name, contentType: pp.image.contentType }] : []))),
    },
  };
}
