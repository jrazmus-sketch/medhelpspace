"use client";

// Importação I1 — Admin › Conteúdo › Importar (Karina 2026-12-11). The Word file is read HERE, in the browser
// (nothing is sent until the analysis); the server rebuilds and checks everything again before writing drafts.
// Nothing on this screen publishes: "Importar para os rascunhos" only fills page drafts; publication happens on the
// import's page (/admin/importar/[id]) or in the page editor, with the preview's rules.

import { createContext, useContext, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, Download, FileText, Info, Loader2, TriangleAlert, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { safe } from "@/lib/sanitize";
import { DocxReadError, readDocx, type DocxDocument, type DocxImage, type DocxParagraph } from "@/lib/import/docx-reader";
import { IMPORT_IMAGE_SCHEME, parseOfficialQuestions, TEMPLATE_VERSION, type ParsedFile } from "@/lib/import/questoes-oficiais";
import { analyzeImport, writeImportDrafts } from "@/actions/importacao";
import {
  ALL_BLOCKS,
  BLOCKS,
  isWritable,
  selectedByDefault,
  type BlockName,
  type ImportOption,
  type ItemAnalysis,
  type ItemStatus,
  type QuestionContent,
} from "@/lib/import/analise-questoes";
import type { AnalyzeResult, ImportFileInput, ImportImageInput, ImportMode, ItemChoice, WriteResult } from "@/lib/import/tipos-importacao";
import { isLessonResource } from "@/lib/import/licoes/recursos"; // I2 + I3
import { LicoesImport } from "./licoes-import"; // I2 + I3
import { ResourceSelect, type ResourceKey } from "./recursos-ui"; // I4 / I5
import { RecursosPanel } from "./importar-recursos";
import { MemorecardsHistoryList } from "./memorecards-historico";

export type ImportListRow = {
  id: number;
  createdAt: string;
  fileName: string;
  mode: ImportMode;
  status: string;
  pages: number;
  published: number;
  drafts: number;
  /** content_imports.resource (I4/I5: the history of a resource lists only its own imports). */
  resource: string;
  /** MemoreCards imports only (I6): how many themes the import gave a draft. */
  themes?: number;
};

type Analysis = Extract<AnalyzeResult, { ok: true }>;

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const btnGhost = `${btn} border border-border hover:bg-accent`;
const warnText = "text-amber-700 dark:text-amber-300";

const STATUS_ORDER: ItemStatus[] = ["novo", "alterado", "sem_alteracoes", "conferencia", "erro"];
const STATUS_CLASS: Record<ItemStatus, string> = {
  novo: "border-brand text-brand-text",
  alterado: "border-foreground/40 text-foreground",
  sem_alteracoes: "border-border text-muted-foreground",
  conferencia: `border-amber-600 ${warnText}`,
  erro: "border-destructive text-destructive",
};

/** Sanitized HTML, rendered with the student page's own classes (quiz-stem, quiz-explanation). */
/** The figures of the file being imported (sha256 → bytes), so the comparison shows a new figure before it is stored. */
const FiguresContext = createContext<Map<string, DocxImage>>(new Map());
const PLACEHOLDER_SRC_RE = new RegExp(`${IMPORT_IMAGE_SCHEME}([0-9a-zA-Z]+)`, "g");

function figureDataUrl(all: Map<string, DocxImage>, sha: string): string {
  const im = all.get(sha);
  return im?.bytes ? `data:${im.contentType};base64,${base64Of(im.bytes)}` : "";
}

/** A placeholder of the file's figure becomes the figure itself (comparison only; never sent anywhere). */
function withFigures(html: string, all: Map<string, DocxImage>): string {
  return html.replace(PLACEHOLDER_SRC_RE, (_m, sha: string) => figureDataUrl(all, sha));
}

function Html({ html, className }: { html: string; className?: string }) {
  const props = { ["dangerously" + "SetInnerHTML"]: { __html: safe(html) } } as React.HTMLAttributes<HTMLDivElement>;
  return <div className={className} {...props} />;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

export function ImportarClient({ imports }: { imports: ImportListRow[] }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [resource, setResource] = useState<ResourceKey>("questoes_oficiais"); // every other resource has its own screen
  const [mode, setMode] = useState<ImportMode>("lote");
  const [option, setOption] = useState<ImportOption>("ambos");
  const [file, setFile] = useState<{ name: string; size: number; sha: string } | null>(null);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  // the figures of the file (sha256 → bytes): sent with the write, checked again on the server
  const imagesRef = useRef<Map<string, DocxImage>>(new Map());
  const [figures, setFigures] = useState<Map<string, DocxImage>>(() => new Map());
  const [readError, setReadError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<number, ItemChoice>>({});
  const [filter, setFilter] = useState<ItemStatus | "todos">("todos");
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [reading, setReading] = useState(false);

  const input = (p: ParsedFile, f: { name: string; size: number; sha: string }, m: ImportMode): ImportFileInput => ({
    fileName: f.name,
    fileSha256: f.sha,
    fileSize: f.size,
    templateVersion: p.templateVersion,
    mode: m,
    questions: p.questions,
  });

  function runAnalysis(p: ParsedFile, f: { name: string; size: number; sha: string }, m: ImportMode, ch: Record<number, ItemChoice>, opt: ImportOption) {
    startTransition(async () => {
      setAnalysisError(null);
      const res = await analyzeImport(input(p, f, m), Object.values(ch));
      if (!res.ok) {
        setAnalysis(null);
        setAnalysisError(t(`importacao.errors.${res.error}`, { count: res.count ?? 0 }));
        return;
      }
      setAnalysis(res);
      setChoices((prev) => {
        const next: Record<number, ItemChoice> = {};
        for (const a of res.items) {
          const old = prev[a.seq];
          next[a.seq] = old
            ? { ...old, include: old.include && isWritable(a, opt, old.blocks ?? ALL_BLOCKS) }
            : { seq: a.seq, include: selectedByDefault(a, opt), blocks: { ...ALL_BLOCKS }, topicOverride: null };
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
    setParsed(null);
    setChoices({});
    setReadError(null);
    setAnalysisError(null);
    if (!/\.docx$/i.test(f.name)) {
      setReadError(t("importacao.read.onlyDocx"));
      return;
    }
    setReading(true);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const sha = await sha256Hex(bytes);
      const doc = await readDocx(bytes);
      imagesRef.current = imagesOf(doc);
      setFigures(imagesRef.current);
      const p = parseOfficialQuestions(doc);
      const meta = { name: f.name, size: f.size, sha };
      setFile(meta);
      setParsed(p);
      if (p.fileErrors.length === 0 && p.questions.length > 0) {
        runAnalysis(p, meta, mode, {}, option);
      }
    } catch (e) {
      setReadError(e instanceof DocxReadError ? t(`importacao.docxErrors.${e.code}`, { defaultValue: t("importacao.read.failed") }) : t("importacao.read.failed"));
    } finally {
      setReading(false);
    }
  }

  function updateChoice(seq: number, patch: Partial<ItemChoice>, reanalyze: boolean) {
    const next = { ...choices, [seq]: { ...choices[seq], ...patch } };
    setChoices(next);
    if (reanalyze && parsed && file) runAnalysis(parsed, file, mode, next, option);
  }

  const items = analysis?.items ?? [];
  const counts = useMemo(() => {
    const c: Record<ItemStatus, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 };
    for (const a of items) c[a.status] += 1;
    return c;
  }, [items]);
  const selected = items.filter((a) => choices[a.seq]?.include && isWritable(a, option, choices[a.seq]?.blocks ?? ALL_BLOCKS));
  const shown = filter === "todos" ? items : items.filter((a) => a.status === filter);
  const pageTitle = (id: number) => analysis?.pages[id]?.title ?? `#${id}`;

  function doWrite() {
    if (!parsed || !file) return;
    setConfirming(false);
    startTransition(async () => {
      const res = await writeImportDrafts(input(parsed, file, mode), Object.values(choices), option, imagesToSend(parsed, choices, imagesRef.current));
      setResult(res);
      if (!res.ok) toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
      else toast.success(t("importacao.write.done"));
    });
  }

  // params named format / where / role / what carry a token (e.g. "stem"), translated before interpolation
  const TOKEN_PARAMS = ["format", "where", "role", "what", "block"];
  const issueText = (code: string, params?: Record<string, string | number>) => {
    const p: Record<string, string | number> = { ...(params ?? {}) };
    for (const k of TOKEN_PARAMS) {
      const v = p[k];
      if (typeof v === "string") p[k] = t(`importacao.tokens.${k}.${v}`, { defaultValue: v });
    }
    if (typeof p.text === "string" && (p.text === "[table]" || p.text === "[image]")) p.text = t(`importacao.tokens.where.${p.text}`, { defaultValue: p.text });
    return t(`importacao.issues.${code}`, { ...p, defaultValue: code });
  };

  // I2 + I3: Resumos, Revalida Up, Fórmula MedHelp, 60D text pages and MedVoice are read by their own screen
  if (isLessonResource(resource)) return <LicoesImport resource={resource} resourceField={<ResourceSelect value={resource} onChange={setResource} />} imports={imports} />;
  // I6: the MemoreCards .zip import lives on the MemoreCards page
  if (resource === "memorecards") {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <h1 className="text-2xl font-bold">{t("importacao.title")}</h1>
        <div className="space-y-3 rounded-xl border border-border bg-surface-1 p-4">
          <ResourceSelect value={resource} onChange={setResource} />
          <Link href="/admin/memorecards/importar" className={btnPrimary}>{t("importacao.recursos.memorecardsOpen")}</Link>
        </div>
        <MemorecardsHistoryList rows={imports.filter((r) => r.resource === "memorecards").map((r) => ({ id: r.id, createdAt: r.createdAt, fileName: r.fileName, themes: r.themes ?? 0 }))} />
      </div>
    );
  }
  // I4/I5: the other resources have their own panels (Pegada INEP, Mini Simulados, Simulados 100Q, Flashcards, AudioCards)
  if (resource !== "questoes_oficiais") return <RecursosPanel resource={resource} onResource={setResource} imports={imports} />;

  return (
    <FiguresContext.Provider value={figures}>
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">{t("importacao.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("importacao.subtitle")}</p>
      </header>

      {/* ── 1. file ── */}
      <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <ResourceSelect value={resource} onChange={setResource} />
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium">{t("importacao.mode")}</legend>
            <div className="flex flex-wrap gap-2">
              {(["individual", "lote"] as const).map((m) => (
                <label key={m} className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3", mode === m ? "border-brand" : "border-border")}>
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === m}
                    onChange={() => {
                      setMode(m);
                      if (parsed && file && parsed.fileErrors.length === 0) runAnalysis(parsed, file, m, choices, option);
                    }}
                  />
                  {t(`importacao.modes.${m}`)}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden" onChange={(e) => onFile(e.target.files)} />
          <button type="button" className={btnPrimary} onClick={() => fileRef.current?.click()} disabled={reading || pending}>
            {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t("importacao.chooseFile")}
          </button>
          {file && (
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              <FileText className="h-4 w-4 shrink-0" />
              <span className="truncate">{file.name}</span>
            </span>
          )}
        </div>
        {readError && <p className="flex gap-1.5 text-sm text-destructive"><CircleAlert className="h-4 w-4 shrink-0" />{readError}</p>}
        {parsed && (
          <div className="space-y-1 text-sm">
            <p>
              {t("importacao.read.found", { count: parsed.questions.length })}{" "}
              <span className="text-muted-foreground">
                {parsed.templateVersion != null
                  ? t("importacao.read.template", { version: parsed.templateVersion, current: TEMPLATE_VERSION })
                  : t("importacao.read.noTemplate")}
              </span>
            </p>
            {parsed.fileErrors.map((e, i) => (
              <p key={i} className="flex gap-1.5 text-destructive"><CircleAlert className="h-4 w-4 shrink-0" />{issueText(e.code, e.params)}</p>
            ))}
            {parsed.fileWarnings.map((e, i) => (
              <p key={i} className={cn("flex gap-1.5", warnText)}><TriangleAlert className="h-4 w-4 shrink-0" />{issueText(e.code, e.params)}</p>
            ))}
            {parsed.ignoredBlocks.length > 0 && (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer">{t("importacao.read.ignored", { count: parsed.ignoredBlocks.length })}</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                  {parsed.ignoredBlocks.slice(0, 50).map((b, i) => (
                    <li key={i} className="break-words">{b.text.slice(0, 140)}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        <Downloads />
      </section>

      {pending && !analysis && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("importacao.analyzing")}</p>
      )}
      {analysisError && <p className="flex gap-1.5 text-sm text-destructive"><CircleAlert className="h-4 w-4 shrink-0" />{analysisError}</p>}

      {/* ── 2. analysis ── */}
      {analysis && (
        <section className="space-y-4">
          {analysis.previousImports.length > 0 && (
            <p className={cn("flex gap-1.5 rounded-lg border border-border p-3 text-sm", warnText)}>
              <Info className="h-4 w-4 shrink-0" />
              <span>
                {t("importacao.previous", { date: fmtDate(analysis.previousImports[0].createdAt), count: analysis.previousImports.length })}{" "}
                <Link className="underline" href={`/admin/importar/${analysis.previousImports[0].id}`}>{t("importacao.openImport")}</Link>
              </span>
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="button" className={cn(btnGhost, filter === "todos" && "border-brand")} onClick={() => setFilter("todos")}>
              {t("importacao.all")} · {items.length}
            </button>
            {STATUS_ORDER.map((s) => (
              <button key={s} type="button" className={cn(btn, "border", STATUS_CLASS[s], filter === s && "bg-accent")} onClick={() => setFilter(s)}>
                {t(`importacao.status.${s}`)} · {counts[s]}
              </button>
            ))}
          </div>

          <details className="rounded-xl border border-border bg-card p-4" open>
            <summary className="cursor-pointer font-medium">{t("importacao.distribution.title")}</summary>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-2">{t("importacao.distribution.area")}</th>
                    <th className="py-1 pr-2">{t("importacao.distribution.specialty")}</th>
                    <th className="py-1 pr-2">{t("importacao.distribution.topic")}</th>
                    <th className="py-1 pr-2 text-right">{t("importacao.distribution.questions")}</th>
                    <th className="py-1 pr-2 text-right">{t("importacao.distribution.changes")}</th>
                    <th className="py-1 pr-2 text-right">{t("importacao.distribution.divergences")}</th>
                    <th className="py-1 text-right">{t("importacao.distribution.pages")}</th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.distribution.map((r, i) => {
                    const total = STATUS_ORDER.reduce((n, s) => n + r.counts[s], 0);
                    return (
                      <tr key={i} className="border-t border-border">
                        <td className="py-1 pr-2">{r.area ?? "—"}</td>
                        <td className="py-1 pr-2">{r.specialty ?? "—"}</td>
                        <td className="py-1 pr-2">{r.topic ?? t("importacao.distribution.noTopic")}</td>
                        <td className="py-1 pr-2 text-right">{total}</td>
                        <td className="py-1 pr-2 text-right">{r.counts.novo + r.counts.alterado}</td>
                        <td className={cn("py-1 pr-2 text-right", r.divergences > 0 && warnText)}>{r.divergences}</td>
                        <td className="py-1 text-right">{r.pages}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>

          <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
            <label className="space-y-1 text-sm">
              <span className="font-medium">{t("importacao.option")}</span>
              <select
                className="min-h-11 w-full rounded-lg border border-input bg-background px-3"
                value={option}
                onChange={(e) => {
                  const o = e.target.value as ImportOption;
                  setOption(o);
                  setChoices((prev) => {
                    const next = { ...prev };
                    for (const a of items) next[a.seq] = { ...next[a.seq], include: selectedByDefault(a, o) };
                    return next;
                  });
                }}
              >
                {(["ambos", "somente_novos", "somente_existentes"] as const).map((o) => (
                  <option key={o} value={o}>{t(`importacao.options.${o}`)}</option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], include: isWritable(a, option, p[a.seq]?.blocks ?? ALL_BLOCKS) && a.status !== "conferencia" }])))}>
                {t("importacao.selectValid")}
              </button>
              <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], include: false }])))}>
                {t("importacao.selectNone")}
              </button>
            </div>
          </div>

          <ul className="space-y-3">
            {shown.map((a) => (
              <ItemCard
                key={a.seq}
                a={a}
                choice={choices[a.seq]}
                option={option}
                open={!!open[a.seq]}
                onToggleOpen={() => setOpen((o) => ({ ...o, [a.seq]: !o[a.seq] }))}
                onInclude={(v) => updateChoice(a.seq, { include: v }, false)}
                onBlock={(b, v) => updateChoice(a.seq, { blocks: { ...(choices[a.seq]?.blocks ?? ALL_BLOCKS), [b]: v } }, true)}
                onTopic={(id) => updateChoice(a.seq, { topicOverride: id }, true)}
                onInternalLetter={(l) => updateChoice(a.seq, { internalLetter: l }, true)}
                onDistinct={(key) => updateChoice(a.seq, { distinctFrom: key }, true)}
                annulledLetters={annulledLetters(parsed?.questions.find((q) => q.seq === a.seq))}
                topics={analysis.topics}
                pageTitle={pageTitle}
                issueText={issueText}
                busy={pending}
              />
            ))}
          </ul>

          {/* ── 3. drafts ── */}
          <div className="sticky bottom-0 z-10 -mx-2 flex flex-wrap items-center gap-3 border-t border-border bg-background/95 px-2 py-3 backdrop-blur">
            <button type="button" className={btnPrimary} disabled={pending || selected.length === 0} onClick={() => setConfirming(true)}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {t("importacao.write.button", { count: selected.length })}
            </button>
            <span className="text-xs text-muted-foreground">{t("importacao.write.hint")}</span>
          </div>
        </section>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">{t("importacao.write.confirmTitle")}</h2>
            <p className="text-sm">{t("importacao.write.confirmBody", { count: selected.length, pages: new Set(selected.flatMap((a) => a.targets.filter((x) => !x.skipped && x.changed.length > 0).map((x) => x.pageId))).size })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
              <button type="button" className={btnPrimary} onClick={doWrite}>{t("importacao.write.confirm")}</button>
            </div>
          </div>
        </div>
      )}

      {result?.ok && (
        <section className="space-y-2 rounded-xl border border-brand bg-card p-4 text-sm">
          <p className="font-medium">{t("importacao.write.result", { ok: result.pages.filter((p) => p.result === "ok").length, total: result.pages.length })}</p>
          <ul className="space-y-1">
            {result.pages.map((p) => (
              <li key={p.pageId} className={cn("flex gap-1.5", p.result === "ok" ? "" : warnText)}>
                {p.result === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <TriangleAlert className="h-4 w-4 shrink-0" />}
                <span>
                  {pageTitle(p.pageId)} · {t("importacao.write.items", { count: p.items })}
                  {p.result !== "ok" && ` — ${t(`importacao.writeResult.${p.result}`)}`}
                </span>
              </li>
            ))}
          </ul>
          {result.skippedItems.length > 0 && <p className={warnText}>{t("importacao.write.skipped", { count: result.skippedItems.length })}</p>}
          <Link className={btnPrimary} href={`/admin/importar/${result.importId}`}>{t("importacao.write.open")}</Link>
        </section>
      )}

      {/* ── history ── */}
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{t("importacao.history.title")}</h2>
        {imports.filter((r) => r.resource === "questoes_oficiais").length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("importacao.history.empty")}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {imports.filter((r) => r.resource === "questoes_oficiais").map((r) => (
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
    </FiguresContext.Provider>
  );
}

function Downloads() {
  const { t } = useTranslation();
  const files = ["modelo-individual", "modelo-lote", "exemplo-individual", "exemplo-lote", "guia", "temas"] as const;
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-sm font-medium">{t("importacao.downloads.title")}</p>
      <div className="flex flex-wrap gap-2">
        {files.map((f) => (
          <a key={f} className={btnGhost} href={`/admin/importar/modelos/${f}`} download>
            <Download className="h-4 w-4" />
            {t(`importacao.downloads.${f}`)}
          </a>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("importacao.downloads.version", { version: TEMPLATE_VERSION })}</p>
    </div>
  );
}

function ItemCard(props: {
  a: ItemAnalysis;
  choice: ItemChoice | undefined;
  option: ImportOption;
  open: boolean;
  onToggleOpen: () => void;
  onInclude: (v: boolean) => void;
  onBlock: (b: BlockName, v: boolean) => void;
  onTopic: (id: number | null) => void;
  onInternalLetter: (letter: string | null) => void;
  onDistinct: (key: string | null) => void;
  /** An annulled question with no letter in the file: the letters she can choose from (else null). */
  annulledLetters: string[] | null;
  topics: Analysis["topics"];
  pageTitle: (id: number) => string;
  issueText: (code: string, params?: Record<string, string | number>) => string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { a, choice } = props;
  const blocks = choice?.blocks ?? ALL_BLOCKS;
  const writable = isWritable(a, props.option, blocks);
  // blocks that cannot be imported until the Word file is corrected; one still ticked stops the item (point 4)
  const blockedSet = new Set(a.blockedBlocks.map((x) => x.block));
  const blockedTicked = BLOCKS.filter((b) => blockedSet.has(b) && blocks[b]);
  const changedTargets = a.targets.filter((x) => x.changed.length > 0);
  const isNew = a.targets.some((x) => x.questionId == null);
  const cls = a.classification;
  const needsTopic = isNew || a.candidates.length > 0 || a.issues.some((i) => ["TOPIC_AMBIGUOUS", "TOPIC_NOT_FOUND", "NEW_WITHOUT_CLASSIFICATION"].includes(i.issue.code));
  const firstChange = changedTargets[0] ?? null;
  // Content errors are "precisa de conferência" (a "preliminar" in a block is lifted by unticking that block);
  // only an identification error hides the blocks.
  const showBlocks = a.status !== "erro";
  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-start gap-2">
        <label className="flex min-h-11 min-w-11 items-center justify-center">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={!!choice?.include && writable}
            disabled={!writable || props.busy}
            onChange={(e) => props.onInclude(e.target.checked)}
            aria-label={t("importacao.item.include")}
          />
        </label>
        <div className="min-w-[12rem] flex-1 space-y-1">
          <p className="font-medium">
            {a.edition && a.number ? t("importacao.item.title", { edition: a.edition, number: a.number }) : t("importacao.item.untitled", { seq: a.seq })}
            {a.booklet && <span className="font-normal text-muted-foreground"> · {a.booklet}</span>}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("importacao.item.docClass")}: {[cls.document.area, cls.document.specialty, cls.document.topic].filter(Boolean).join(" · ") || "—"}
            {cls.registered && (
              <>
                {" · "}
                {isNew ? t("importacao.item.destination") : t("importacao.item.registered")}:{" "}
                {[cls.registered.area, cls.registered.specialty, cls.registered.topic].filter(Boolean).join(" · ")}
              </>
            )}
          </p>
        </div>
        <span className={cn("rounded-full border px-2.5 py-1 text-xs font-medium", STATUS_CLASS[a.status])}>{t(`importacao.status.${a.status}`)}</span>
      </div>

      {a.issues.length > 0 && (
        <ul className="space-y-0.5 text-sm">
          {a.issues.map((i, k) => (
            <li key={k} className={cn("flex gap-1.5", i.severity === "erro" ? "text-destructive" : i.severity === "conferencia" ? warnText : "text-muted-foreground")}>
              {i.severity === "erro" ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : i.severity === "conferencia" ? <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
              <span className="break-words">{props.issueText(i.issue.code, i.issue.params)}</span>
            </li>
          ))}
        </ul>
      )}

      {a.targets.length > 0 && (
        <ul className="space-y-0.5 text-sm">
          {a.targets.map((x, k) => (
            <li key={k} className="flex flex-wrap gap-x-2">
              <span className="font-medium">{props.pageTitle(x.pageId)}</span>
              <span className="text-muted-foreground">
                {x.skipped
                  ? t(`importacao.skipped.${x.skipped}`)
                  : x.changed.length === 0
                    ? t("importacao.item.noChange")
                    : x.changed.map((b) => t(`importacao.blocks.${b}`)).join(", ")}
                {x.keyChange && ` · ${t("importacao.item.keyChange", { count: x.answersRecorded })}`}
                {x.annulChange && ` · ${t(x.after.annulled ? "importacao.item.annulled" : "importacao.item.unannulled")}`}
              </span>
            </li>
          ))}
        </ul>
      )}

      {showBlocks && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("importacao.item.blocks")}:</span>
          {BLOCKS.map((b) => (
            <label key={b} className={cn("flex min-h-11 items-center gap-1.5 rounded-lg border px-2.5", blockedSet.has(b) ? cn("border-amber-600 dark:border-amber-400", warnText) : "border-border")}>
              <input type="checkbox" checked={blocks[b]} disabled={props.busy || isNew} onChange={(e) => props.onBlock(b, e.target.checked)} />
              {blockedSet.has(b) && <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />}
              {t(`importacao.blocks.${b}`)}
            </label>
          ))}
        </div>
      )}
      {showBlocks && blockedTicked.length > 0 && (
        <p className={cn("flex gap-1.5 text-sm", warnText)}>
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{props.issueText("BLOCK_SELECTED_BLOCKED", { block: blockedTicked.map((b) => t(`importacao.blocks.${b}`)).join(", ") })}</span>
        </p>
      )}

      {needsTopic && a.status !== "erro" && (
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">{t("importacao.item.chooseTopic")}</span>
          <select
            className="min-h-11 w-full rounded-lg border border-input bg-background px-3"
            value={choice?.topicOverride ?? a.newTopicId ?? ""}
            disabled={props.busy}
            onChange={(e) => props.onTopic(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">{t("importacao.item.noTopic")}</option>
            {(a.candidates.length > 0 ? props.topics.filter((x) => a.candidates.includes(x.id)) : props.topics).map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </label>
      )}

      {(() => {
        const sim = a.issues.find((i) => i.issue.code === "STEM_ALREADY_REGISTERED" || i.issue.code === "STEM_SIMILAR_CONFIRMED")?.issue.params;
        if (!sim) return null;
        const key = `${sim.edition}#${sim.number}`;
        return (
          <label className="flex min-h-11 items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 h-5 w-5" checked={choice?.distinctFrom === key} disabled={props.busy} onChange={(e) => props.onDistinct(e.target.checked ? key : null)} />
            <span>{t("importacao.item.distinctFrom", { edition: sim.edition, number: sim.number })}</span>
          </label>
        );
      })()}

      {props.annulledLetters && (
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">{t("importacao.item.internalLetter")}</span>
          <select
            className="min-h-11 w-full rounded-lg border border-input bg-background px-3 sm:w-48"
            value={choice?.internalLetter ?? ""}
            disabled={props.busy}
            onChange={(e) => props.onInternalLetter(e.target.value || null)}
          >
            <option value="">{t("importacao.item.noInternalLetter")}</option>
            {props.annulledLetters.map((l) => (
              <option key={l} value={l}>({l})</option>
            ))}
          </select>
        </label>
      )}

      {firstChange && (
        <button type="button" className={btnGhost} onClick={props.onToggleOpen} aria-expanded={props.open}>
          {props.open ? t("importacao.item.hideCompare") : t("importacao.item.compare")}
        </button>
      )}
      {props.open && firstChange && <Compare before={firstChange.before} after={firstChange.after} />}
    </li>
  );
}

function QuestionView({ q }: { q: QuestionContent }) {
  const { t } = useTranslation();
  const figures = useContext(FiguresContext);
  const isNew = !!q.media_url?.startsWith(IMPORT_IMAGE_SCHEME);
  const mediaSrc = q.media_url ? (isNew ? figureDataUrl(figures, q.media_url.slice(IMPORT_IMAGE_SCHEME.length)) : q.media_url) : "";
  return (
    <div className="space-y-2">
      {q.media_url && (
        <figure className="space-y-1">
          {mediaSrc && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={mediaSrc} alt="" className="max-h-56 w-full rounded-lg border border-border bg-white object-contain" />
          )}
          <figcaption className="text-xs text-muted-foreground">{t(isNew ? "importacao.compare.imageNew" : "importacao.compare.image")}</figcaption>
        </figure>
      )}
      <Html className="prose-content quiz-stem" html={withFigures(q.question, figures)} />
      <ol className="space-y-1">
        {q.answers.map((x, i) => (
          <li key={i} className={cn("rounded-lg border px-2 py-1", x.correct ? "border-brand" : "border-border")}>
            <Html html={x.text} />
            {x.correct && <span className="text-xs text-brand-text">{t("importacao.compare.correct")}</span>}
          </li>
        ))}
      </ol>
      {q.annulled && <p className="text-xs font-medium">{t("importacao.compare.annulled")}</p>}
      {q.explanation_html && <Html className="prose-content quiz-explanation text-sm" html={withFigures(q.explanation_html, figures)} />}
    </div>
  );
}

function Compare({ before, after }: { before: QuestionContent | null; after: QuestionContent }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="min-w-0 space-y-1 rounded-lg border border-border p-3">
        <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.compare.published")}</p>
        {before ? <QuestionView q={before} /> : <p className="text-sm text-muted-foreground">{t("importacao.compare.none")}</p>}
      </div>
      <div className="min-w-0 space-y-1 rounded-lg border border-brand p-3">
        <p className="text-xs font-semibold uppercase text-brand-text">{t("importacao.compare.imported")}</p>
        <QuestionView q={after} />
      </div>
    </div>
  );
}

/** The options of an annulled question that names no letter: its internal letter is chosen in the review. */
function annulledLetters(q: ParsedFile["questions"][number] | undefined): string[] | null {
  if (!q || !q.annulled || q.letter !== null) return null;
  return q.options.map((o) => o.letter);
}

/** Every image of the document, by hash (paragraphs and table cells). */
function imagesOf(doc: DocxDocument): Map<string, DocxImage> {
  const out = new Map<string, DocxImage>();
  const para = (p: DocxParagraph) => { for (const im of p.images) out.set(im.sha256, im); };
  for (const b of doc.blocks) {
    if (b.kind === "p") para(b);
    else for (const r of b.rows) for (const c of r.cells) for (const p of c.paragraphs) para(p);
  }
  return out;
}

function base64Of(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The figures of the selected questions (stem and comment), once each. */
function imagesToSend(p: ParsedFile, choices: Record<number, ItemChoice>, all: Map<string, DocxImage>): ImportImageInput[] {
  const shas = new Set<string>();
  for (const q of p.questions) {
    if (!choices[q.seq]?.include) continue;
    for (const s of q.stem) if (s.k === "image") shas.add(s.sha256);
    for (const sec of q.sections) for (const para of sec.paras) if (para.image) shas.add(para.image.sha256);
  }
  const out: ImportImageInput[] = [];
  for (const sha of shas) {
    const im = all.get(sha);
    if (im?.bytes) out.push({ sha256: sha, contentType: im.contentType, name: im.name, data: base64Of(im.bytes) });
  }
  return out;
}
