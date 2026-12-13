"use client";

// Importação I2 + I3 — Resumos, Revalida Up, Fórmula MedHelp, the text pages of the MedHelp 60D and MedVoice, one
// lesson or a batch (Karina 2026-12-13; TEST ENVIRONMENT until she approves). Admin › Conteúdo › Importar.
// The Word file (or the MedVoice .zip) is read HERE, in the browser: nothing is sent until the analysis, and then
// only the parsed lessons (a model, never HTML) and their pictures. The server rebuilds and checks everything again.
// A changed audio is uploaded one at a time to the existing protected draft-audio storage and only becomes the
// published audio at publication. Nothing on this screen publishes: "Importar para os rascunhos" only fills page
// drafts; publication happens on the import's page (/admin/importar/[id]) or in the page editor.

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, Download, FileText, Info, Loader2, TriangleAlert, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { analyzeLessons, writeLessonDrafts } from "@/actions/importacao-licoes";
import { uploadDraftAudio } from "@/actions/draft-audio";
import { audioStem } from "@/lib/import/licoes/analise-licoes";
import { extractZipEntry, readLessonsFile, type ReadLessonsResult } from "@/lib/import/licoes/arquivo-licoes";
import { figuresOf } from "@/lib/import/licoes/modelo";
import { LESSON_RESOURCES, LESSON_TEMPLATE_VERSION, isLessonResource, type LessonResource } from "@/lib/import/licoes/recursos";
import { LESSON_TEMPLATE_KINDS, lessonTemplateName } from "@/lib/import/licoes/modelos-arquivos";
import { severityOf } from "@/lib/import/licoes/tipos";
import type {
  AnalyzeResult,
  Candidate,
  ImportIssue,
  ImportMode,
  ItemAnalysis,
  ItemStatus,
  LessonChoice,
  LessonFileInput,
  LessonImageInput,
  UploadedAudio,
  WriteResult,
} from "@/lib/import/licoes/tipos";
import type { ImportListRow } from "./importar-client";

type Analysis = Extract<AnalyzeResult, { ok: true }>;
type ReadOk = Extract<ReadLessonsResult, { ok: true }>;

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const btnGhost = `${btn} border border-border hover:bg-accent`;
const warnText = "text-amber-700 dark:text-amber-300";
const fieldClass = "min-h-11 w-full rounded-lg border border-input bg-background px-3";
const PAGE_SIZE = 40;
const MAX_IMAGES_TOTAL = 40 * 1024 * 1024;

const STATUS_ORDER: ItemStatus[] = ["novo", "alterado", "sem_alteracoes", "conferencia", "erro"];
const STATUS_CLASS: Record<ItemStatus, string> = {
  novo: "border-brand text-brand-text",
  alterado: "border-foreground/40 text-foreground",
  sem_alteracoes: "border-border text-muted-foreground",
  conferencia: `border-amber-600 ${warnText}`,
  erro: "border-destructive text-destructive",
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

function baseName(name: string): string {
  return name.split(/[\\/]/).pop() ?? name;
}

function megabytes(bytes: number | null): string {
  return bytes == null ? "" : (bytes / 1048576).toFixed(1).replace(".", ",");
}

function base64Of(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

/** The pictures of the lessons in `seqs` (all lessons when null), as the server action takes them. null: too big. */
function imagesFor(read: ReadOk, seqs: Set<number> | null): LessonImageInput[] | null {
  const wanted = new Set<string>();
  for (const l of read.input.lessons) {
    if (seqs && !seqs.has(l.seq)) continue;
    for (const f of figuresOf(l.blocks)) if (f.src.startsWith("docx:")) wanted.add(f.src.slice(5));
  }
  const out: LessonImageInput[] = [];
  let total = 0;
  for (const sha of wanted) {
    const bytes = read.imageBytes.get(sha);
    const meta = read.input.images.find((m) => m.sha256 === sha);
    if (!bytes || !meta) continue;
    total += bytes.length;
    if (total > MAX_IMAGES_TOTAL) return null;
    out.push({ sha256: sha, contentType: meta.contentType, name: meta.name, data: base64Of(bytes) });
  }
  return out;
}

// ───────────────────────────── the resource field (shared with the I1 screen) ─────────────────────────────

/** The "Recurso" field of the import screen: the questions of I1 and the five lesson resources of I2 + I3. */
export function ResourceField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <label className="space-y-1 text-sm">
      <span className="font-medium">{t("importacao.resource")}</span>
      <select className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="questoes_oficiais">{t("importacao.resourceQuestoes")}</option>
        {LESSON_RESOURCES.map((r) => (
          <option key={r} value={r}>{t(`importacaoLicoes.resources.${r}`)}</option>
        ))}
      </select>
      <span className="block text-xs text-muted-foreground">{isLessonResource(value) ? t(`importacaoLicoes.resourceHint.${value}`) : t("importacaoLicoes.questoesHint")}</span>
    </label>
  );
}

// ───────────────────────────── small pieces ─────────────────────────────

function FileFigure({ bytes, type, alt }: { bytes: Uint8Array | undefined; type: string; alt: string }) {
  const url = useMemo(() => (bytes ? `data:${type};base64,${base64Of(bytes)}` : null), [bytes, type]);
  if (!url) return null;
  // eslint-disable-next-line @next/next/no-img-element -- admin comparison of a picture of the Word file (data address, never stored)
  return <img src={url} alt={alt} className="max-h-40 max-w-full rounded border border-border object-contain" />;
}

function FileAudio({ read, name }: { read: ReadOk; name: string }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const entry = read.zip?.audioNames.find((n) => baseName(n) === name);
  if (!entry || !read.zip) return null;
  if (url) return <audio controls preload="none" src={url} className="w-full max-w-sm" />;
  return (
    <button
      type="button"
      className={cn(btnGhost, "px-2.5 text-xs")}
      onClick={() => {
        const data = extractZipEntry(read.zip!.bytes, entry);
        if (data) setUrl(URL.createObjectURL(new Blob([data as BlobPart], { type: "audio/mpeg" })));
      }}
    >
      {t("importacaoLicoes.item.listenFile")}
    </button>
  );
}

/** Lines that exist only before (removed) or only after (added); the others are the same in both. */
function diffRows(before: string[], after: string[]) {
  const count = (xs: string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const inAfter = count(after);
  const inBefore = count(before);
  const use = (m: Map<string, number>, line: string) => {
    const n = m.get(line) ?? 0;
    if (n > 0) m.set(line, n - 1);
    return n > 0;
  };
  return {
    before: before.map((text) => ({ text, changed: !use(inAfter, text) })),
    after: after.map((text) => ({ text, changed: !use(inBefore, text) })),
  };
}

const MAX_LINES = 400;

function Lines({ rows, kind }: { rows: { text: string; changed: boolean }[]; kind: "removed" | "added" }) {
  const { t } = useTranslation();
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">—</p>;
  return (
    <ol className="max-h-80 space-y-0.5 overflow-y-auto rounded-lg border border-border bg-background p-2 text-xs">
      {rows.slice(0, MAX_LINES).map((r, i) => (
        <li key={i} className={cn("break-words rounded px-1", r.changed && (kind === "removed" ? "bg-destructive/10 text-destructive" : "bg-accent font-medium text-brand-text"))}>
          {r.text || " "}
        </li>
      ))}
      {rows.length > MAX_LINES && <li className="text-muted-foreground">{t("importacaoLicoes.item.moreLines", { count: rows.length - MAX_LINES })}</li>}
    </ol>
  );
}

type IssueText = (code: string, params?: Record<string, string | number>) => string;

function IssueRows({ issues, issueText, only }: { issues: ImportIssue[]; issueText: IssueText; only?: "important" | "notices" }) {
  const ordered = [...issues].sort((a, b) => rank(a.code) - rank(b.code));
  const list = ordered.filter((i) => {
    const sev = severityOf(i.code);
    const important = sev === "error" || sev === "warning" || i.code === "IN_60D";
    return only === "important" ? important : only === "notices" ? !important : true;
  });
  if (list.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm">
      {list.map((i, k) => {
        const sev = severityOf(i.code);
        return (
          <li key={`${i.code}-${k}`} className={cn("flex gap-1.5", sev === "error" ? "text-destructive" : sev === "warning" || i.code === "IN_60D" ? warnText : "text-muted-foreground")}>
            {sev === "error" ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : sev === "warning" || i.code === "IN_60D" ? <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
            <span className="break-words">{issueText(i.code, i.params)}</span>
          </li>
        );
      })}
    </ul>
  );
}

function rank(code: string): number {
  const s = severityOf(code);
  return s === "error" || s === "fileError" ? 0 : s === "warning" || s === "fileWarning" ? 1 : code === "IN_60D" ? 2 : 3;
}

// ───────────────────────────── the screen ─────────────────────────────

export function LicoesImport({
  resource,
  resourceField,
  imports,
}: {
  resource: LessonResource;
  /** The "Recurso" field, owned by the parent screen so a single select lists every resource. */
  resourceField: React.ReactNode;
  imports: ImportListRow[];
}) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ImportMode>("lote");
  const [read, setRead] = useState<ReadOk | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<number, LessonChoice>>({});
  // the candidates the analysis offered for an item, kept so the choice can be changed later
  const [candidates, setCandidates] = useState<Record<number, Candidate[]>>({});
  const [filter, setFilter] = useState<ItemStatus | "todos">("todos");
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = pending || reading || progress !== null;
  const isMedvoice = resource === "medvoice";

  // another resource: everything of the previous file is dropped (state adjusted while rendering, not in an effect)
  const [shownResource, setShownResource] = useState(resource);
  if (shownResource !== resource) {
    setShownResource(resource);
    setRead(null);
    setAnalysis(null);
    setChoices({});
    setCandidates({});
    setResult(null);
    setReadError(null);
    setAnalysisError(null);
    setFilter("todos");
    setOpen({});
  }

  function runAnalysis(r: ReadOk, ch: Record<number, LessonChoice>, m: ImportMode) {
    startTransition(async () => {
      setAnalysisError(null);
      const images = imagesFor(r, null);
      if (!images) {
        setAnalysis(null);
        setAnalysisError(t("importacaoLicoes.errors.IMAGES_TOO_LARGE"));
        return;
      }
      const res = await analyzeLessons({ ...r.input, mode: m }, Object.values(ch), images);
      if (!res.ok) {
        setAnalysis(null);
        setAnalysisError(t(`importacaoLicoes.errors.${res.error}`, { count: res.count ?? 0, defaultValue: t("importacaoLicoes.errors.FAILED") }));
        return;
      }
      setAnalysis(res);
      setCandidates((prev) => {
        const next = { ...prev };
        for (const a of res.items) if (a.candidates.length > 0) next[a.seq] = a.candidates;
        return next;
      });
      setChoices((prev) => {
        const next: Record<number, LessonChoice> = {};
        for (const a of res.items) {
          const old = prev[a.seq];
          next[a.seq] = {
            seq: a.seq,
            include: old ? old.include && a.writable : a.writable && a.status !== "conferencia",
            pageId: old?.pageId ?? null,
            lessonId: old?.lessonId ?? null,
          };
        }
        return next;
      });
    });
  }

  async function onFile(list: FileList | null) {
    const f = list?.[0];
    if (fileRef.current) fileRef.current.value = "";
    if (!f) return;
    setResult(null);
    setAnalysis(null);
    setRead(null);
    setChoices({});
    setCandidates({});
    setReadError(null);
    setAnalysisError(null);
    setVisible(PAGE_SIZE);
    setOpen({});
    if (!(isMedvoice ? /\.(docx|zip)$/i.test(f.name) : /\.docx$/i.test(f.name))) {
      setReadError(t(isMedvoice ? "importacaoLicoes.read.onlyAcceptedZip" : "importacaoLicoes.read.onlyAccepted"));
      return;
    }
    setReading(true);
    try {
      const res = await readLessonsFile(resource, mode, f.name, new Uint8Array(await f.arrayBuffer()));
      if (!res.ok) {
        setReadError(t(`importacaoLicoes.readErrors.${res.error}`, { defaultValue: t(`importacao.docxErrors.${res.error}`, { defaultValue: t("importacaoLicoes.read.failed") }) }));
        return;
      }
      setRead(res);
      const blocked = res.input.fileIssues.some((i) => severityOf(i.code) === "fileError");
      if (!blocked && res.input.lessons.length > 0) runAnalysis(res, {}, mode);
    } catch {
      setReadError(t("importacaoLicoes.read.failed"));
    } finally {
      setReading(false);
    }
  }

  function updateChoice(seq: number, patch: Partial<LessonChoice>, reanalyze: boolean) {
    const next = { ...choices, [seq]: { ...(choices[seq] ?? { seq, include: false, pageId: null, lessonId: null }), ...patch } };
    setChoices(next);
    if (reanalyze && read) runAnalysis(read, next, mode);
  }

  function changeMode(m: ImportMode) {
    setMode(m);
    if (read && !read.input.fileIssues.some((i) => severityOf(i.code) === "fileError") && read.input.lessons.length > 0) runAnalysis(read, choices, m);
  }

  const items = useMemo(() => analysis?.items ?? [], [analysis]);
  const counts = useMemo(() => {
    const c: Record<ItemStatus, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 };
    for (const a of items) c[a.status] += 1;
    return c;
  }, [items]);
  const selected = items.filter((a) => choices[a.seq]?.include && a.writable);
  const shown = filter === "todos" ? items : items.filter((a) => a.status === filter);
  const pageOf = (id: number) => items.find((a) => a.page?.id === id)?.page?.title ?? `#${id}`;

  // params named what / where carry a token (e.g. "textbox"), translated before interpolation
  const issueText: IssueText = (code, params) => {
    const p: Record<string, string | number> = { ...(params ?? {}) };
    if (typeof p.what === "string") p.what = t(`importacaoLicoes.tokens.what.${p.what}`, { defaultValue: p.what });
    const text = t(`importacaoLicoes.issues.${code}`, { ...p, defaultValue: code });
    return typeof params?.file === "string" ? `${text} (${params.file})` : text;
  };

  async function doWrite() {
    if (!read || !analysis) return;
    setConfirming(false);
    setResult(null);
    const picked = selected;
    const uploaded: UploadedAudio[] = [];
    const discardUploads = async () => {
      // nothing is selected: the server drops the audio this import already uploaded
      if (uploaded.length) await writeLessonDrafts(read.input, [], [], uploaded).catch(() => undefined);
    };
    try {
      const wanted = picked.filter((a) => a.audioChanged && a.page && a.audio.fileName);
      for (let i = 0; i < wanted.length; i++) {
        const a = wanted[i];
        setProgress(t("importacaoLicoes.write.uploading", { current: i + 1, total: wanted.length }));
        const entry = read.zip?.audioNames.find((n) => baseName(n) === a.audio.fileName);
        const data = entry && read.zip ? extractZipEntry(read.zip.bytes, entry) : null;
        if (!data) {
          toast.error(t("importacaoLicoes.errors.AUDIO_UPLOAD", { name: a.audio.fileName ?? "", reason: t("importacaoLicoes.errors.uploadReason.not_in_file") }));
          await discardUploads();
          return;
        }
        const fd = new FormData();
        fd.set("pageId", String(a.page!.id));
        fd.set("file", new File([data as BlobPart], a.audio.fileName!, { type: "audio/mpeg" }));
        const up = await uploadDraftAudio(fd);
        if (!up.ok) {
          toast.error(t("importacaoLicoes.errors.AUDIO_UPLOAD", { name: a.audio.fileName ?? "", reason: t(`importacaoLicoes.errors.uploadReason.${up.error}`, { defaultValue: up.error }) }));
          await discardUploads();
          return;
        }
        uploaded.push({ seq: a.seq, ref: up.ref, filename: up.filename });
      }
      const images = imagesFor(read, new Set(picked.map((a) => a.seq)));
      if (!images) {
        toast.error(t("importacaoLicoes.errors.IMAGES_TOO_LARGE"));
        await discardUploads();
        return;
      }
      setProgress(t("importacaoLicoes.write.writing"));
      const res = await writeLessonDrafts(read.input, Object.values(choices), images, uploaded);
      setResult(res);
      if (!res.ok) toast.error(t(`importacaoLicoes.errors.${res.error}`, { count: 0, defaultValue: t("importacaoLicoes.errors.FAILED") }));
      else toast.success(t("importacaoLicoes.write.done"));
    } catch {
      toast.error(t("importacaoLicoes.errors.FAILED"));
      await discardUploads();
    } finally {
      setProgress(null);
    }
  }

  const input: LessonFileInput | null = read?.input ?? null;
  const used = new Set((input?.lessons ?? []).map((l) => (l.audioFile ? audioStem(l.audioFile) : "")).filter(Boolean));
  const unusedAudios = (input?.audios ?? []).filter((a) => !used.has(audioStem(a.name))).map((a) => a.name);
  const fileBlocked = !!input?.fileIssues.some((i) => severityOf(i.code) === "fileError");
  const history = imports.filter((r) => r.resource === resource);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">{t("importacao.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("importacao.subtitle")}</p>
      </header>

      {/* ── 1. file ── */}
      <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {resourceField}
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium">{t("importacao.mode")}</legend>
            <div className="flex flex-wrap gap-2">
              {(["individual", "lote"] as const).map((m) => (
                <label key={m} className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3", mode === m ? "border-brand" : "border-border")}>
                  <input type="radio" name="mode-licoes" checked={mode === m} disabled={busy} onChange={() => changeMode(m)} />
                  {t(`importacao.modes.${m}`)}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept={isMedvoice ? ".docx,.zip,application/zip,application/x-zip-compressed,application/vnd.openxmlformats-officedocument.wordprocessingml.document" : ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
            className="hidden"
            onChange={(e) => onFile(e.target.files)}
          />
          <button type="button" className={btnPrimary} onClick={() => fileRef.current?.click()} disabled={busy}>
            {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t("importacao.chooseFile")}
          </button>
          <span className="text-xs text-muted-foreground">{t(isMedvoice ? "importacaoLicoes.fileHint.zip" : "importacaoLicoes.fileHint.docx")}</span>
        </div>
        {reading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("importacaoLicoes.read.reading")}</p>}
        {read && (
          <p className="flex min-w-0 items-center gap-1.5 text-sm">
            <FileText className="h-4 w-4 shrink-0" />
            <span className="truncate">{read.input.fileName}</span>
            <span className="shrink-0 text-muted-foreground">· {megabytes(read.input.fileSize)} MB</span>
          </p>
        )}
        {readError && <p className="flex gap-1.5 text-sm text-destructive"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />{readError}</p>}
        {input && (
          <div className="space-y-1 text-sm">
            <p>
              {t("importacaoLicoes.read.found", { count: input.lessons.length })}{" "}
              <span className="text-muted-foreground">
                {input.templateVersion != null
                  ? t("importacaoLicoes.read.template", { version: input.templateVersion, current: LESSON_TEMPLATE_VERSION })
                  : t("importacaoLicoes.read.noTemplate")}
              </span>
              {input.audios.length > 0 && <span className="text-muted-foreground"> · {t("importacaoLicoes.read.audios", { count: input.audios.length })}</span>}
            </p>
            {input.fileIssues.map((e, i) => (
              <p key={i} className={cn("flex gap-1.5", severityOf(e.code) === "fileError" ? "text-destructive" : warnText)}>
                {severityOf(e.code) === "fileError" ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
                <span className="break-words">{issueText(e.code, e.params)}</span>
              </p>
            ))}
            {unusedAudios.length > 0 && (
              <p className={cn("flex gap-1.5", warnText)}>
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="break-words">{t("importacaoLicoes.read.audiosUnused", { names: unusedAudios.join(", ") })}</span>
              </p>
            )}
            {input.ignored.length > 0 && (
              <details className="text-muted-foreground">
                <summary className="min-h-11 cursor-pointer py-2">{t("importacaoLicoes.read.ignored", { count: input.ignored.length })}</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                  {input.ignored.slice(0, 50).map((g, i) => (
                    <li key={i} className="break-words">
                      {t(g.kind === "references" ? "importacaoLicoes.read.kindReferences" : "importacaoLicoes.read.kindInternal")}: {g.title.slice(0, 140)}
                      {g.lesson != null && ` (${input.lessons.find((l) => l.seq === g.lesson)?.title ?? `#${g.lesson}`})`}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        <LessonDownloads resource={resource} />
      </section>

      {pending && !analysis && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("importacaoLicoes.analyzing")}</p>
      )}
      {analysisError && <p className="flex gap-1.5 text-sm text-destructive"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />{analysisError}</p>}

      {/* ── 2. analysis ── */}
      {analysis && !fileBlocked && (
        <section className="space-y-4">
          {analysis.previousImports.length > 0 && (
            <p className={cn("flex gap-1.5 rounded-lg border border-border p-3 text-sm", warnText)}>
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t("importacaoLicoes.previous", { date: fmtDate(analysis.previousImports[0].createdAt), count: analysis.previousImports.length })}{" "}
                <Link className="underline" href={`/admin/importar/${analysis.previousImports[0].id}`}>{t("importacaoLicoes.openImport")}</Link>
              </span>
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="button" className={cn(btnGhost, filter === "todos" && "border-brand")} onClick={() => { setFilter("todos"); setVisible(PAGE_SIZE); }}>
              {t("importacao.all")} · {items.length}
            </button>
            {STATUS_ORDER.map((s) => (
              <button key={s} type="button" className={cn(btn, "border", STATUS_CLASS[s], filter === s && "bg-accent")} onClick={() => { setFilter(s); setVisible(PAGE_SIZE); }}>
                {t(`importacao.status.${s}`)} · {counts[s]}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnGhost} disabled={busy} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...(p[a.seq] ?? { seq: a.seq, pageId: null, lessonId: null }), include: a.writable && a.status !== "conferencia" }])))}>
              {t("importacaoLicoes.select.valid")}
            </button>
            <button type="button" className={btnGhost} disabled={busy} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...(p[a.seq] ?? { seq: a.seq, pageId: null, lessonId: null }), include: false }])))}>
              {t("importacaoLicoes.select.none")}
            </button>
          </div>

          <ul className="space-y-3">
            {shown.slice(0, visible).map((a) => (
              <ItemCard
                key={a.seq}
                a={a}
                read={read!}
                choice={choices[a.seq]}
                candidates={candidates[a.seq] ?? []}
                isMedvoice={isMedvoice}
                open={!!open[a.seq]}
                onToggleOpen={() => setOpen((o) => ({ ...o, [a.seq]: !o[a.seq] }))}
                onInclude={(v) => updateChoice(a.seq, { include: v }, false)}
                onPick={(pageId, lessonId) => updateChoice(a.seq, { pageId, lessonId }, true)}
                issueText={issueText}
                busy={busy}
              />
            ))}
          </ul>
          {shown.length > visible && (
            <button type="button" className={btnGhost} onClick={() => setVisible((v) => v + PAGE_SIZE)}>
              {t("importacaoLicoes.item.showMore", { count: Math.min(PAGE_SIZE, shown.length - visible) })}
            </button>
          )}

          {/* ── 3. drafts ── */}
          <div className="sticky bottom-0 z-10 -mx-2 flex flex-wrap items-center gap-3 border-t border-border bg-background/95 px-2 py-3 backdrop-blur">
            <button type="button" className={btnPrimary} disabled={busy || selected.length === 0} onClick={() => setConfirming(true)}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {t("importacaoLicoes.write.button", { count: selected.length })}
            </button>
            <span className="text-xs text-muted-foreground">{progress ?? t("importacaoLicoes.write.hint")}</span>
          </div>
        </section>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">{t("importacaoLicoes.write.confirmTitle")}</h2>
            <p className="text-sm">
              {t("importacaoLicoes.write.confirmBody", { count: selected.length, pages: new Set(selected.map((a) => a.page?.id)).size })}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirming(false)}>{t("importacaoLicoes.write.dismiss")}</button>
              <button type="button" className={btnPrimary} onClick={doWrite}>{t("importacaoLicoes.write.confirm")}</button>
            </div>
          </div>
        </div>
      )}

      {result?.ok && (
        <section className="space-y-2 rounded-xl border border-brand bg-card p-4 text-sm">
          <p className="font-medium">{t("importacaoLicoes.write.result", { ok: result.pages.filter((p) => p.result === "ok").length, total: result.pages.length })}</p>
          <ul className="space-y-1">
            {result.pages.map((p) => (
              <li key={p.pageId} className={cn("flex gap-1.5", p.result === "ok" ? "" : warnText)}>
                {p.result === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
                <span className="break-words">
                  {pageOf(p.pageId)} · {t("importacaoLicoes.write.items", { count: p.items })}
                  {p.result !== "ok" && ` — ${t(`importacaoLicoes.write.pageResult.${p.result}`)}`}
                </span>
              </li>
            ))}
          </ul>
          {result.skippedItems.length > 0 && <p className={warnText}>{t("importacaoLicoes.write.skipped", { count: result.skippedItems.length })}</p>}
          <Link className={btnPrimary} href={`/admin/importar/${result.importId}`}>{t("importacaoLicoes.write.open")}</Link>
        </section>
      )}

      {/* ── history ── */}
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{t("importacao.history.title")}</h2>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("importacao.history.empty")}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {history.map((r) => (
              <li key={r.id}>
                <Link href={`/admin/importar/${r.id}`} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm hover:bg-accent">
                  <span className="font-medium">#{r.id}</span>
                  <span className="min-w-0 flex-1 truncate">{r.fileName}</span>
                  <span className="text-muted-foreground">{fmtDate(r.createdAt)}</span>
                  <span className="text-muted-foreground">{t(`importacao.modes.${r.mode}`)}</span>
                  <span>{t(`importacao.importStatus.${r.status}`)}</span>
                  <span className="text-muted-foreground">{t("importacao.history.pages", { pages: r.pages, published: r.published, drafts: r.drafts })}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function LessonDownloads({ resource }: { resource: LessonResource }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-sm font-medium">{t("importacaoLicoes.downloads.title")}</p>
      <div className="flex flex-wrap gap-2">
        {LESSON_TEMPLATE_KINDS.map((k) => (
          <a key={k} className={btnGhost} href={`/admin/importar/modelos/${lessonTemplateName(resource, k)}`} download>
            <Download className="h-4 w-4" />
            {t(`importacaoLicoes.downloads.files.${k}`)}
          </a>
        ))}
        <a className={btnGhost} href="/admin/importar/modelos/temas" download>
          <Download className="h-4 w-4" />
          {t("importacaoLicoes.downloads.files.temas")}
        </a>
      </div>
      <p className="text-xs text-muted-foreground">{t("importacaoLicoes.downloads.version", { version: LESSON_TEMPLATE_VERSION })}</p>
    </div>
  );
}

function ItemCard(props: {
  a: ItemAnalysis;
  read: ReadOk;
  choice: LessonChoice | undefined;
  candidates: Candidate[];
  isMedvoice: boolean;
  open: boolean;
  onToggleOpen: () => void;
  onInclude: (v: boolean) => void;
  onPick: (pageId: number | null, lessonId: number | null) => void;
  issueText: IssueText;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { a, choice, read } = props;
  const rows = useMemo(() => diffRows(a.before, a.after), [a.before, a.after]);
  const pickedKey = choice?.pageId ? `${choice.pageId}:${choice.lessonId ?? "new"}` : "";
  const identical = a.page && a.lesson && !a.bodyChanged && !a.titleChanged && !a.audioChanged;

  const candidateLabel = (c: Candidate) => {
    const lesson = c.lessonTitle ? ` · ${c.lessonTitle}` : props.isMedvoice && c.lessonId === null ? ` · ${t("importacaoLicoes.item.lessonNew")}` : "";
    const where = c.where ? ` (${c.where})` : "";
    return `${c.pageTitle}${lesson}${where} — ${t(`importacaoLicoes.item.reason.${c.reason}`, { defaultValue: c.reason })}`;
  };

  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-start gap-2">
        <label className="flex min-h-11 min-w-11 items-center justify-center">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={!!choice?.include && a.writable}
            disabled={!a.writable || props.busy}
            onChange={(e) => props.onInclude(e.target.checked)}
            aria-label={t("importacaoLicoes.item.include")}
          />
        </label>
        <div className="min-w-[12rem] flex-1 space-y-1">
          <p className="break-words font-medium">{a.title || `#${a.seq}`}</p>
          <p className="break-words text-xs text-muted-foreground">
            {a.page ? (
              <>
                {t("importacaoLicoes.item.destination")}: {a.page.title}
                {a.page.where ? ` (${a.page.where})` : ""}
                {a.lesson ? ` · ${t("importacaoLicoes.item.lesson")}: ${a.lesson.title}` : a.page ? ` · ${t("importacaoLicoes.item.lessonNew")}` : ""}
                {" · "}
                {t(`importacaoLicoes.item.matchedBy.${a.matchedBy}`, { defaultValue: a.matchedBy })}
              </>
            ) : (
              t("importacaoLicoes.item.noDestination")
            )}
          </p>
        </div>
        <span className={cn("rounded-full border px-2.5 py-1 text-xs font-medium", STATUS_CLASS[a.status])}>{t(`importacao.status.${a.status}`)}</span>
      </div>

      <IssueRows issues={a.issues} issueText={props.issueText} only="important" />

      {props.candidates.length > 0 && (
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("importacaoLicoes.item.choosePage")}</span>
          <select
            className={fieldClass}
            value={pickedKey}
            disabled={props.busy}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return props.onPick(null, null);
              const [p, l] = v.split(":");
              props.onPick(Number(p), l === "new" ? null : Number(l));
            }}
          >
            <option value="">{t("importacaoLicoes.item.choosePagePlaceholder")}</option>
            {props.candidates.map((c, i) => (
              <option key={i} value={`${c.pageId}:${c.lessonId ?? "new"}`}>{candidateLabel(c)}</option>
            ))}
          </select>
        </label>
      )}

      <button type="button" className="inline-flex min-h-11 items-center text-sm underline" onClick={props.onToggleOpen} aria-expanded={props.open}>
        {t(props.open ? "importacaoLicoes.item.collapse" : "importacaoLicoes.item.expand")}
      </button>

      {props.open && (
        <div className="space-y-3 border-t border-border pt-3">
          <IssueRows issues={a.issues} issueText={props.issueText} only="notices" />
          {a.titleChanged && a.lesson && <p className="text-sm">{t("importacaoLicoes.item.titleChanged", { from: a.lesson.title, to: a.title })}</p>}
          {identical ? (
            <p className="text-sm text-muted-foreground">{t("importacaoLicoes.item.same")}</p>
          ) : (
            <div className="space-y-2">
              <p className="text-sm font-medium">{t("importacaoLicoes.item.compare")}</p>
              {a.bodyChanged && a.before.join("\n") === a.after.join("\n") && <p className="text-xs text-muted-foreground">{t("importacaoLicoes.item.noTextDiff")}</p>}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">{t("importacaoLicoes.item.before")}</p>
                  <Lines rows={rows.before} kind="removed" />
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">{t("importacaoLicoes.item.after")}</p>
                  <Lines rows={rows.after} kind="added" />
                </div>
              </div>
            </div>
          )}

          {a.figures.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">{t("importacaoLicoes.item.figures")}</p>
              <ul className="grid gap-3 sm:grid-cols-2">
                {a.figures.map((f, i) => {
                  const meta = f.sha256 ? read.input.images.find((m) => m.sha256 === f.sha256) : undefined;
                  return (
                    <li key={i} className="min-w-0 space-y-1 rounded-lg border border-border p-2 text-xs">
                      <p className={cn("font-medium", f.state === "changed" || f.state === "unreadable" ? warnText : "")}>
                        {f.alt || `#${i + 1}`} · {t(`importacaoLicoes.item.figure.${f.state}`)}
                      </p>
                      <FileFigure bytes={f.sha256 ? read.imageBytes.get(f.sha256) : undefined} type={meta?.contentType ?? "image/png"} alt={f.alt} />
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {props.isMedvoice && (
            <div className="space-y-1 text-sm">
              <p className="font-medium">{t("importacaoLicoes.item.audio")}</p>
              <p>
                {t(`importacaoLicoes.item.audioState.${a.audio.state}`)}
                {a.audio.fileName && <span className="text-muted-foreground"> · {a.audio.fileName}{a.audio.size ? ` (${megabytes(a.audio.size)} MB)` : ""}</span>}
              </p>
              {a.audio.fileName && a.audio.state !== "missing_file" && <FileAudio read={read} name={a.audio.fileName} />}
              {a.audio.publishedUrl && /^https?:/.test(a.audio.publishedUrl) && (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">{t("importacaoLicoes.item.audioPublished")}</p>
                  <audio controls preload="none" src={a.audio.publishedUrl} className="w-full max-w-sm" />
                </div>
              )}
            </div>
          )}

        </div>
      )}
    </li>
  );
}
