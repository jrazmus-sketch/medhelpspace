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

import { SOFT_UNSUPPORTED_KINDS, type DocxBlock, type DocxDocument, type DocxParagraph, type DocxRun, type DocxTable } from "./docx-reader";

export const TEMPLATE_ID = "MHS-QO";
export const TEMPLATE_VERSION = 1;

// ───────────────────────────── types ─────────────────────────────

export type ImportIssue = { code: string; params?: Record<string, string | number> };

export type StemBlock =
  | { k: "p"; lines: string[] }
  | { k: "table"; rows: string[][] } // cell text = the non-empty stripped paragraph texts joined with "\n"
  | { k: "image"; name: string; sha256: string; contentType: string; size: number };

export type CommentPara = { runs: { t: string; b?: true; br?: true }[] };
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
  options: { letter: string; text: string }[];
  answerLine: string | null;
  letter: string | null;
  annulled: boolean;
  sections: CommentSection[];
  ignored: { what: string; text: string }[]; // e.g. the Histórico line: never published, shown as information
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
  image: { sha256: string; name: string; contentType: string } | null;
};

// ───────────────────────────── issue catalogue ─────────────────────────────

/** Severity of every code. "file*" ones live in ParsedFile, the others on the question. */
export const ISSUE_SEVERITY = {
  // file
  TRACKED_CHANGES: "fileError",
  NO_QUESTIONS: "fileError",
  TEMPLATE_MISMATCH: "fileError",
  TEMPLATE_VERSION_DIFFERENT: "fileWarning",
  COMMENTS_IGNORED: "fileWarning",
  // question: identification
  EDITION_MISSING: "error",
  EDITION_INVALID: "error",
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
  // question: needs conferência
  EDITION_CONFLICT: "warning",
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
  // question: information
  CLASSIFICATION_MISSING: "notice",
  EDITION_FROM_IDENTIFICATION: "notice",
  LETTER_FROM_HISTORICO: "notice",
  QUESTION_ANNULLED: "notice",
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
} as const;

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
const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// ───────────────────────────── text helpers ─────────────────────────────

/** Python html.escape(s, quote=False): only & < >. */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function snip(s: string, max = 80): string {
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
  const cleaned = text.replace(/^\s*🟪\s*/, "").replace(/\s+/g, " ").trim().replace(/:$/, "");
  if (!cleaned) return null;
  return SECTION_BY_KEY.get(norm(cleaned)) ?? null;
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
const OPTION_TEXT = /^\(?([A-E])\)\s*\S/;
const OPTION_PARSE = /^\(?([A-Za-z])\)\s*([\s\S]*)$/;
const ANSWER_TEXT = /^\s*(?:✔\s*)?(?:Gabarito|Resposta|Alternativa correta)\b/i;
const ANSWER_TEXT_NO_OPTIONS = /^\s*(?:✔\s*)?(?:Gabarito|Alternativa correta)\b/i;
const HISTORICO_TEXT = /^\s*Hist[oó]rico\s*[:·\-–—]/i;
const LIST_MARK = /^\s*(?:❌|✔|✅|•|●|🟣|✕|✓)/;
const OPTION_LETTERS = "ABCDE";

const IDENT_EDITION = /(?:^|[^0-9.])(20\d{2}(?:\.[0-9]+)?)(?![0-9])/;
const HEADING_EDITION = /Revalida\s+([0-9][0-9.]*)/i;

type Fmt = "bold" | "italic" | "underline" | "superscript" | "subscript";

/** Which formats a paragraph uses on real text (not on whitespace), optionally from a character offset. */
function formatsOf(runs: DocxRun[], from = 0): { fmts: Set<Fmt>; boldChars: number; chars: number } {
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
};

function tableText(t: DocxTable): string {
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

  let cur: Cur | null = null;
  let ident: Ident | null = null;
  let seenQuestion = false;
  let templateFound = false;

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
      cur = startQuestion(file, p, ident);
      if (ident) (ident as Ident).used = true;
      continue;
    }

    // ── a heading that is not a question: ends the question; what follows is not content ──
    if (role === "heading") {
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
            if (file.templateVersion !== TEMPLATE_VERSION) file.fileWarnings.push(issue("TEMPLATE_VERSION_DIFFERENT", { found: file.templateVersion, expected: TEMPLATE_VERSION }));
          }
          continue;
        }
      }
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

function startQuestion(file: ParsedFile, p: DocxParagraph, ident: Ident | null): Cur {
  const heading = p.text.trim();
  const q: ParsedQuestion = {
    seq: file.questions.length + 1,
    blockIndex: p.index,
    heading,
    edition: null,
    number: null,
    booklet: ident?.booklet ?? null,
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
    if (!Number.isInteger(n) || n < 1 || n > 150) q.errors.push(issue("NUMBER_OUT_OF_RANGE", { number: nm[1].length > 8 ? nm[1].slice(0, 8) : n }));
    else q.number = n;
  }

  // edition: the heading first, else the last Identificação line
  const he = HEADING_EDITION.exec(heading);
  if (he) {
    const token = he[1].replace(/\.+$/, "");
    if (!isValidEdition(token)) q.errors.push(issue("EDITION_INVALID", { value: token }));
    else {
      q.edition = token;
      if (ident?.edition && ident.edition !== token) q.warnings.push(issue("EDITION_CONFLICT", { heading: token, identification: ident.edition }));
    }
  } else if (ident) {
    if (ident.edition) {
      q.edition = ident.edition;
      q.notices.push(issue("EDITION_FROM_IDENTIFICATION", { edition: ident.edition }));
    } else if (ident.editionRaw) q.errors.push(issue("EDITION_INVALID", { value: ident.editionRaw }));
    else q.errors.push(issue("EDITION_MISSING"));
  } else q.errors.push(issue("EDITION_MISSING"));

  return { q, phase: "head", section: null, seen: new Set(), historico: null, classified: false, optionOrderReported: false };
}

/** Reports a warning/error once per question. */
function once(cur: Cur, list: ImportIssue[], key: string, i: ImportIssue) {
  if (cur.seen.has(key)) return;
  cur.seen.add(key);
  list.push(i);
}

function reportFormats(cur: Cur, where: "stem" | "options" | "comment" | "table", fmts: Set<Fmt>) {
  for (const f of fmts) once(cur, cur.q.warnings, `fmt|${where}|${f}`, issue("FORMAT_NOT_REPRODUCED", { format: f, where }));
}

function reportUnsupported(cur: Cur, p: DocxParagraph, where: "header" | "stem" | "options" | "comment" | "table") {
  for (const what of p.unsupported) {
    if (SOFT_UNSUPPORTED_KINDS.includes(what)) {
      if (what === "merged_cells") continue; // reported per table
      once(cur, cur.q.warnings, `soft|${where}|${what}`, issue("LINK_OR_FIELD_AS_TEXT", { what, where }));
    } else once(cur, cur.q.errors, `uns|${where}|${what}`, issue("UNSUPPORTED_OBJECT", { what, where }));
  }
}

function reportAutoList(cur: Cur, p: DocxParagraph, where: "stem" | "options" | "comment") {
  if (p.numbered && !LIST_MARK.test(p.text)) cur.q.warnings.push(issue("AUTO_LIST", { where, text: snip(p.text, 60) }));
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

function answerInfo(line: string): { annulled: boolean; letter: string | null } {
  const annulled = /anulad/i.test(line);
  const paren = /\(([A-E])\)/.exec(line);
  const prelim = /Letra\s+preliminar\s*:\s*\(?([A-E])\b/i.exec(line);
  return { annulled, letter: paren ? paren[1] : prelim ? prelim[1].toUpperCase() : null };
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
  }

  // ── Histórico: never published ──
  if (role === "historico" || (cur.phase === "comment" && !cur.section && role === null && HISTORICO_TEXT.test(text))) {
    cur.historico = (cur.historico ? cur.historico + " " : "") + flat;
    q.ignored.push({ what: "historico", text: flat });
    return;
  }

  // ── a section title (style) starts the comment even if the answer line is missing ──
  if (role === "section") {
    cur.phase = "comment";
    const title = canonicalSectionTitle(text);
    if (!title) {
      q.errors.push(issue("SECTION_UNKNOWN", { title: snip(text, 80) }));
      cur.section = { title: text, paras: [] };
      return;
    }
    cur.section = { title, paras: [] };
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
    q.options.push({ letter, text: body });
    // formatting on the option text (the label is not part of it)
    const labelLen = p.text.length - p.text.replace(/^\s*\(?[A-Za-z]\)\s*/, "").length;
    const f = formatsOf(p.runs, labelLen);
    if (f.fmts.has("bold") && f.boldChars === f.chars) f.fmts.delete("bold"); // options are always shown in bold
    reportFormats(cur, "options", f.fmts);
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
      q.sections.push(cur.section);
      return;
    }
    if (p.images.length) {
      once(cur, q.errors, "img|comment", issue("IMAGE_NOT_ALLOWED", { where: "comment" }));
      if (!text) return;
    }
    reportUnsupported(cur, p, "comment");
    reportAutoList(cur, p, "comment");
    if (!cur.section) {
      if (text) q.errors.push(issue("TEXT_BEFORE_SECTION", { text: snip(text, 80) }));
      return;
    }
    const f = formatsOf(p.runs);
    f.fmts.delete("bold"); // bold is reproduced in the comment
    reportFormats(cur, "comment", f.fmts);
    const para = commentPara(p.runs);
    if (para.runs.length) cur.section.paras.push(para);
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
    if (text) q.warnings.push(issue("IMAGE_WITH_TEXT"));
  }
  if (text) {
    const f = formatsOf(p.runs);
    reportFormats(cur, "stem", f.fmts);
    q.stem.push({ k: "p", lines: text.split("\n") });
  }
}

function setAnswer(cur: Cur, p: DocxParagraph, text: string, flat: string) {
  const q = cur.q;
  q.answerLine = flat;
  const info = answerInfo(text);
  q.annulled = info.annulled;
  q.letter = info.letter;
  cur.phase = "comment";
  reportUnsupported(cur, p, "header");
}

function hasStemText(q: ParsedQuestion): boolean {
  return q.stem.some((s) => s.k === "p" || s.k === "table");
}

/** Runs of a comment paragraph: bold kept, line breaks kept, adjacent runs of the same kind merged. */
function commentPara(runs: DocxRun[]): CommentPara {
  const out: CommentPara["runs"] = [];
  for (const r of runs) {
    if (r.br) {
      out.push({ t: "", br: true });
      continue;
    }
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && !last.br && !!last.b === !!r.bold) last.t += r.text;
    else out.push(r.bold ? { t: r.text, b: true } : { t: r.text });
  }
  // a paragraph with no text at all (only breaks / spaces) is not a paragraph
  const any = out.some((x) => !x.br && x.t.trim() !== "");
  return { runs: any ? out : [] };
}

function handleTable(cur: Cur, t: DocxTable, doc: DocxDocument) {
  const q = cur.q;
  if (cur.phase === "comment") {
    once(cur, q.errors, "table|comment", issue("TABLE_NOT_ALLOWED", { where: "comment" }));
    return;
  }
  if (cur.phase === "options") {
    q.errors.push(issue("STEM_AFTER_OPTIONS", { text: "[table]" }));
    return;
  }
  cur.phase = "stem";
  const rows: string[][] = [];
  for (const r of t.rows) {
    const cells: string[] = [];
    for (const c of r.cells) {
      if (c.tables.length) once(cur, q.errors, "table-nested", issue("TABLE_NESTED"));
      const parts: string[] = [];
      for (const p of c.paragraphs) {
        if (p.images.length) once(cur, q.errors, "img|table", issue("IMAGE_NOT_ALLOWED", { where: "table" }));
        reportUnsupported(cur, p, "table");
        const f = formatsOf(p.runs);
        f.fmts.delete("bold"); // the first row is a header, bold is not information here
        reportFormats(cur, "table", f.fmts);
        const s = p.text.trim();
        if (s) parts.push(s);
      }
      cells.push(parts.join("\n"));
    }
    if (cells.some((c) => c !== "")) rows.push(cells);
  }
  if (doc.unsupported.some((u) => u.index === t.index && u.what === "merged_cells")) once(cur, q.warnings, "merged", issue("TABLE_MERGED_CELLS"));
  if (rows.length === 0) {
    q.warnings.push(issue("TABLE_EMPTY"));
    return;
  }
  q.stem.push({ k: "table", rows });
}

function finalize(cur: Cur) {
  const q = cur.q;
  // stem
  if (!q.stem.some((s) => s.k === "p" || s.k === "table")) q.errors.push(issue("STEM_EMPTY"));
  const images = q.stem.filter((s) => s.k === "image").length;
  if (images > 1) q.errors.push(issue("STEM_IMAGES_TOO_MANY", { count: images }));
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
  // comment
  if (q.sections.length === 0 && !q.errors.some((e) => e.code === "SECTION_UNKNOWN" || e.code === "TEXT_BEFORE_SECTION")) q.warnings.push(issue("NO_COMMENT"));
  for (const s of q.sections) if (s.paras.length === 0) q.warnings.push(issue("SECTION_EMPTY", { title: s.title }));
  // classification
  if (!cur.classified) q.notices.push(issue("CLASSIFICATION_MISSING"));
}

// ───────────────────────────── the builder ─────────────────────────────

/** `<h3><strong>Questão 5 · Revalida 2020 · Anulada</strong></h3>` — the first line of every question. */
export function officialHeader(edition: string, number: number, annulled: boolean): string {
  const n = Number.isFinite(number) ? Math.trunc(number) : 0;
  return `<h3><strong>Questão ${n} · Revalida ${esc(String(edition))}${annulled ? " · Anulada" : ""}</strong></h3>`;
}

type Run = { t: string; b?: boolean; br?: boolean };

// Same marks as build_import.py (MARK), extended with the two marks of the DPOC document: ✕ (pega) and ✓ (certo).
// build_import.py matched the mark on the paragraph's HTML; here it is matched on the runs, which gives the same
// result for every paragraph of the published questions and also handles a mark that sits alone in a bold run
// (the DPOC document writes "✕" and "•  " in bold: the HTML way would leave an empty <strong></strong> in the item).
const MARK = /^\s*(❌|✔|✅|•|●|🟣|✕|✓)️?\s*/;

/** The html of one comment paragraph: bold merged into <strong>, line breaks as <br />, stripped (parse2.py runs()). */
function paraHtml(runs: Run[]): string {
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
      while (j < runs.length && runs[j].b && !runs[j].br) {
        buf += runs[j].t;
        j++;
      }
      h += buf.trim() ? `<strong>${esc(buf)}</strong>` : esc(buf);
      i = j;
    } else {
      h += esc(r.t);
      i++;
    }
  }
  return h.trim();
}

/** Leading and trailing runs that are only spaces do not count (the old html was stripped). */
function trimRuns(runs: Run[]): Run[] {
  let from = 0;
  let to = runs.length;
  while (from < to && !runs[from].br && runs[from].t.trim() === "") from++;
  while (to > from && !runs[to - 1].br && runs[to - 1].t.trim() === "") to--;
  return runs.slice(from, to);
}

/** If the paragraph starts with a list mark: the mark and the runs that remain. */
function splitMark(runs: Run[]): { mark: string; rest: Run[] } | null {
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
      const runs = trimRuns(para.runs);
      if (runs.length === 0) continue;
      const sm = splitMark(runs);
      if (sm) {
        const mk = sm.mark;
        const k = mk === "❌" || mk === "✕" ? "pega" : mk === "✔" || mk === "✅" || mk === "✓" ? "certo" : mk === "🟣" ? "resumo" : mk === "•" && s.title === "Resumo-chave:" ? "resumo" : "plain";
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
  for (const s of stem) {
    if (s.k === "p") parts.push("<p>" + s.lines.map(esc).join("<br />") + "</p>");
    else if (s.k === "table") {
      const body = s.rows
        .map((cells, i) => "<tr>" + cells.map((c) => { const inner = c.split("\n").map(esc).join("<br>"); return i === 0 ? `<th>${inner}</th>` : `<td>${inner}</td>`; }).join("") + "</tr>")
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
  if (images.length > 1) bag.errors.push(issue("STEM_IMAGES_TOO_MANY", { count: images.length }));
  if (!stem.some((s) => s.k === "p" || s.k === "table")) bag.errors.push(issue("STEM_EMPTY"));

  // options
  const options: { letter: string; text: string }[] = [];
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
          else if (rr.b === true) runs.push({ t, b: true });
          else runs.push({ t });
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
  const image = x.stem.find((s): s is Extract<StemBlock, { k: "image" }> => s.k === "image");
  return {
    ok: true,
    built: {
      question: parts.join("\n"),
      answers: x.options.map((o) => ({ text: `<div><strong>(${o.letter}) ${esc(o.text)}</strong></div>`, correct: o.letter === x.letter, feedback: "" })),
      explanation_html: explanationHtml(x.sections),
      image: image ? { sha256: image.sha256, name: image.name, contentType: image.contentType } : null,
    },
  };
}
