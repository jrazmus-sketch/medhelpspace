"use client";

// Importação I4 — Pegada INEP, Mini Simulados and Simulados 100Q (Karina 2026-12-13). Same flow as the official
// questions: the Word file is read HERE, in the browser; the server rebuilds and checks everything again before it
// writes page drafts. Nothing on this screen publishes: publication, cancel and restore happen on the import's page
// (/admin/importar/[id]), with the preview's rules.

import { useContext, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, FileText, Info, Loader2, TriangleAlert, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { DocxReadError, readDocx, type DocxImage } from "@/lib/import/docx-reader";
import { parseSimulados, SIM_BLOCKS, SIM_TEMPLATE_VERSION, ALL_SIM_BLOCKS, type SimBlock, type SimParsedFile, type SimResource } from "@/lib/import/simulados";
import { isSimWritable, simSelectedByDefault, type SimContent, type SimItemAnalysis } from "@/lib/import/analise-simulados";
import type { ImportImageInput } from "@/lib/import/tipos-importacao";
import type { ImportMode, SimAnalyzeResult, SimImportFileInput, SimItemChoice, SimWriteResult } from "@/lib/import/tipos-recursos";
import { analyzeSimulados, writeSimuladoDrafts } from "@/actions/importacao-simulados";
import {
  DownloadsBox,
  FiguresContext,
  Html,
  IssueLines,
  ResourceSelect,
  STATUS_CLASS,
  STATUS_ORDER,
  StatusBadge,
  base64Of,
  btn,
  btnGhost,
  btnPrimary,
  figureDataUrl,
  fmtDate,
  imagesOf,
  sha256Hex,
  useIssueText,
  warnText,
  withFigures,
  type HistoryRow,
  type ItemStatus,
  type ResourceKey,
} from "./recursos-ui";
import { IMPORT_IMAGE_SCHEME } from "@/lib/import/questoes-oficiais";

type Analysis = Extract<SimAnalyzeResult, { ok: true }>;
const DOWNLOAD_PREFIX: Record<SimResource, string> = { pegada_inep: "pegada", mini_simulados: "mini", simulados_100q: "sim100" };
const downloadsOf = (r: SimResource) => (["modelo-individual", "modelo-lote", "exemplo-individual", "exemplo-lote", "guia"] as const).map((kind) => ({ name: `${DOWNLOAD_PREFIX[r]}-${kind}`, kind }));

function itemTitle(t: (k: string, o?: Record<string, unknown>) => string, a: SimItemAnalysis): string {
  if (a.number == null || a.simulado == null) return t("importacao.simulados.item.untitled", { seq: a.seq });
  return t(`importacao.simulados.item.title.${a.resource}`, { simulado: a.simulado, number: a.number, specialty: a.specialty ?? "" });
}

export function SimuladosPanel({ resource, onResource, imports }: { resource: SimResource; onResource: (r: ResourceKey) => void; imports: HistoryRow[] }) {
  const { t } = useTranslation();
  const issueText = useIssueText("simulados");
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ImportMode>("lote");
  const [file, setFile] = useState<{ name: string; size: number; sha: string } | null>(null);
  const [parsed, setParsed] = useState<SimParsedFile | null>(null);
  const imagesRef = useRef<Map<string, DocxImage>>(new Map());
  const [figures, setFigures] = useState<Map<string, DocxImage>>(() => new Map());
  const [readError, setReadError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<number, SimItemChoice>>({});
  const [filter, setFilter] = useState<ItemStatus | "todos">("todos");
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<SimWriteResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [reading, setReading] = useState(false);

  const input = (p: SimParsedFile, f: { name: string; size: number; sha: string }, m: ImportMode): SimImportFileInput => ({
    resource,
    fileName: f.name,
    fileSha256: f.sha,
    fileSize: f.size,
    templateVersion: p.templateVersion,
    mode: m,
    questions: p.questions,
  });

  function runAnalysis(p: SimParsedFile, f: { name: string; size: number; sha: string }, m: ImportMode, ch: Record<number, SimItemChoice>) {
    startTransition(async () => {
      setAnalysisError(null);
      const res = await analyzeSimulados(input(p, f, m), Object.values(ch));
      if (!res.ok) {
        setAnalysis(null);
        setAnalysisError(t(`importacao.simulados.errors.${res.error}`, { count: res.count ?? 0, defaultValue: t(`importacao.errors.${res.error}`, { count: res.count ?? 0 }) }));
        return;
      }
      setAnalysis(res);
      setChoices((prev) => {
        const next: Record<number, SimItemChoice> = {};
        for (const a of res.items) {
          const old = prev[a.seq];
          next[a.seq] = old
            ? { ...old, include: old.include && isSimWritable(a, { ...ALL_SIM_BLOCKS, ...(old.blocks ?? {}) }) }
            : { seq: a.seq, include: simSelectedByDefault(a), blocks: { ...ALL_SIM_BLOCKS } };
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
      const p = parseSimulados(doc, resource);
      const meta = { name: f.name, size: f.size, sha };
      setFile(meta);
      setParsed(p);
      if (p.fileErrors.length === 0 && p.questions.length > 0) runAnalysis(p, meta, mode, {});
    } catch (e) {
      setReadError(e instanceof DocxReadError ? t(`importacao.docxErrors.${e.code}`, { defaultValue: t("importacao.read.failed") }) : t("importacao.read.failed"));
    } finally {
      setReading(false);
    }
  }

  function changeResource(r: ResourceKey) {
    onResource(r);
  }

  function updateChoice(seq: number, patch: Partial<SimItemChoice>, reanalyze: boolean) {
    const next = { ...choices, [seq]: { ...choices[seq], ...patch } };
    setChoices(next);
    if (reanalyze && parsed && file) runAnalysis(parsed, file, mode, next);
  }

  const items = analysis?.items ?? [];
  const counts = useMemo(() => {
    const c: Record<ItemStatus, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 };
    for (const a of items) c[a.status] += 1;
    return c;
  }, [items]);
  const blocksOf = (seq: number) => ({ ...ALL_SIM_BLOCKS, ...(choices[seq]?.blocks ?? {}) });
  const selected = items.filter((a) => choices[a.seq]?.include && isSimWritable(a, blocksOf(a.seq)));
  const shown = filter === "todos" ? items : items.filter((a) => a.status === filter);

  function doWrite() {
    if (!parsed || !file) return;
    setConfirming(false);
    startTransition(async () => {
      const res = await writeSimuladoDrafts(input(parsed, file, mode), Object.values(choices), imagesToSend(parsed, choices, imagesRef.current));
      setResult(res);
      if (!res.ok) toast.error(t(`importacao.simulados.errors.${res.error}`, { count: 0, defaultValue: t(`importacao.errors.${res.error}`, { count: 0 }) }));
      else toast.success(t("importacao.write.done"));
    });
  }

  const pageTitle = (id: number) => analysis?.items.find((a) => a.page?.id === id)?.page?.title ?? `#${id}`;
  const history = imports.filter((r) => r.resource === resource);

  return (
    <FiguresContext.Provider value={figures}>
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold">{t("importacao.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("importacao.subtitle")}</p>
        </header>

        <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <ResourceSelect value={resource} onChange={changeResource} />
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
                        if (parsed && file && parsed.fileErrors.length === 0) runAnalysis(parsed, file, m, choices);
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
                    ? t("importacao.simulados.read.template", { version: parsed.templateVersion, current: SIM_TEMPLATE_VERSION })
                    : t("importacao.simulados.read.noTemplate")}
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

          <DownloadsBox ns="simulados" files={downloadsOf(resource)} version={SIM_TEMPLATE_VERSION} templateId="MHS-SQ" />
        </section>

        {pending && !analysis && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("importacao.analyzing")}</p>
        )}
        {analysisError && <p className="flex gap-1.5 text-sm text-destructive"><CircleAlert className="h-4 w-4 shrink-0" />{analysisError}</p>}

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
              <summary className="cursor-pointer font-medium">{t("importacao.simulados.distribution.title")}</summary>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-2">{t("importacao.simulados.distribution.page")}</th>
                      <th className="py-1 pr-2 text-right">{t("importacao.simulados.distribution.questions")}</th>
                      <th className="py-1 pr-2 text-right">{t("importacao.simulados.distribution.changes")}</th>
                      <th className="py-1 pr-2 text-right">{t("importacao.simulados.distribution.attention")}</th>
                      <th className="py-1 text-right">{t("importacao.simulados.distribution.is60d")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.distribution.map((r) => {
                      const total = STATUS_ORDER.reduce((n, s) => n + r.counts[s], 0);
                      return (
                        <tr key={r.key} className="border-t border-border">
                          <td className="py-1 pr-2">{r.title}</td>
                          <td className="py-1 pr-2 text-right">{total}</td>
                          <td className="py-1 pr-2 text-right">{r.counts.novo + r.counts.alterado}</td>
                          <td className={cn("py-1 pr-2 text-right", r.counts.conferencia + r.counts.erro > 0 && warnText)}>{r.counts.conferencia + r.counts.erro}</td>
                          <td className="py-1 text-right">{r.inModule60d ? t("importacao.simulados.distribution.yes") : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>

            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], include: isSimWritable(a, blocksOf(a.seq)) && a.status !== "conferencia" }])))}>
                {t("importacao.selectValid")}
              </button>
              <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], include: false }])))}>
                {t("importacao.selectNone")}
              </button>
            </div>

            <ul className="space-y-3">
              {shown.map((a) => (
                <SimItemCard
                  key={a.seq}
                  a={a}
                  choice={choices[a.seq]}
                  blocks={blocksOf(a.seq)}
                  open={!!open[a.seq]}
                  onToggleOpen={() => setOpen((o) => ({ ...o, [a.seq]: !o[a.seq] }))}
                  onInclude={(v) => updateChoice(a.seq, { include: v }, false)}
                  onBlock={(b, v) => updateChoice(a.seq, { blocks: { ...blocksOf(a.seq), [b]: v } }, true)}
                  issueText={issueText}
                  busy={pending}
                />
              ))}
            </ul>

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
              <p className="text-sm">{t("importacao.write.confirmBody", { count: selected.length, pages: new Set(selected.map((a) => a.page?.id)).size })}</p>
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

        <HistoryList rows={history} />
      </div>
    </FiguresContext.Provider>
  );
}

export function HistoryList({ rows }: { rows: HistoryRow[] }) {
  const { t } = useTranslation();
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{t("importacao.history.title")}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("importacao.history.empty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {rows.map((r) => (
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
  );
}

function SimItemCard(props: {
  a: SimItemAnalysis;
  choice: SimItemChoice | undefined;
  blocks: Record<SimBlock, boolean>;
  open: boolean;
  onToggleOpen: () => void;
  onInclude: (v: boolean) => void;
  onBlock: (b: SimBlock, v: boolean) => void;
  issueText: (code: string, params?: Record<string, string | number>) => string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { a, choice, blocks } = props;
  const writable = isSimWritable(a, blocks);
  const blockedSet = new Set(a.blockedBlocks.map((x) => x.block));
  const blockedTicked = SIM_BLOCKS.filter((b) => blockedSet.has(b) && blocks[b]);
  const tg = a.target;
  const isNew = !!tg && tg.questionId == null;
  const showBlocks = a.status !== "erro";
  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-start gap-2">
        <label className="flex min-h-11 min-w-11 items-center justify-center">
          <input type="checkbox" className="h-5 w-5" checked={!!choice?.include && writable} disabled={!writable || props.busy} onChange={(e) => props.onInclude(e.target.checked)} aria-label={t("importacao.item.include")} />
        </label>
        <div className="min-w-[12rem] flex-1 space-y-1">
          <p className="font-medium">{itemTitle(t, a)}</p>
          {a.page && <p className="text-xs text-muted-foreground">{a.page.title} · {a.page.slug}</p>}
        </div>
        <StatusBadge status={a.status} />
      </div>

      <IssueLines issues={a.issues} text={props.issueText} />

      {tg && (
        <p className="flex flex-wrap gap-x-2 text-sm">
          <span className="text-muted-foreground">
            {tg.skipped
              ? t(`importacao.skipped.${tg.skipped}`)
              : isNew
                ? t("importacao.simulados.item.newQuestion", { position: tg.position })
                : tg.changed.length === 0
                  ? t("importacao.item.noChange")
                  : tg.changed.map((b) => t(`importacao.blocks.${b}`)).join(", ")}
            {tg.keyChange && ` · ${t("importacao.item.keyChange", { count: tg.answersRecorded })}`}
          </span>
        </p>
      )}

      {showBlocks && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("importacao.item.blocks")}:</span>
          {SIM_BLOCKS.map((b) => (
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

      {tg && !tg.skipped && (tg.changed.length > 0 || isNew) && (
        <button type="button" className={btnGhost} onClick={props.onToggleOpen} aria-expanded={props.open}>
          {props.open ? t("importacao.item.hideCompare") : t("importacao.item.compare")}
        </button>
      )}
      {props.open && tg && <SimCompare before={tg.before} after={tg.after} />}
    </li>
  );
}

function SimQuestionView({ q }: { q: SimContent }) {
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
            {x.feedback && <p className="mt-0.5 break-words text-xs text-muted-foreground">{x.feedback}</p>}
          </li>
        ))}
      </ol>
      {q.explanation_html && <Html className="prose-content quiz-explanation text-sm" html={withFigures(q.explanation_html, figures)} />}
    </div>
  );
}

function SimCompare({ before, after }: { before: SimContent | null; after: SimContent }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="min-w-0 space-y-1 rounded-lg border border-border p-3">
        <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.compare.published")}</p>
        {before ? <SimQuestionView q={before} /> : <p className="text-sm text-muted-foreground">{t("importacao.compare.none")}</p>}
      </div>
      <div className="min-w-0 space-y-1 rounded-lg border border-brand p-3">
        <p className="text-xs font-semibold uppercase text-brand-text">{t("importacao.compare.imported")}</p>
        <SimQuestionView q={after} />
      </div>
    </div>
  );
}

/** The figures of the selected questions (statement), once each. */
function imagesToSend(p: SimParsedFile, choices: Record<number, SimItemChoice>, all: Map<string, DocxImage>): ImportImageInput[] {
  const shas = new Set<string>();
  for (const q of p.questions) {
    if (!choices[q.seq]?.include) continue;
    for (const s of q.stem) if (s.k === "image") shas.add(s.sha256);
  }
  const out: ImportImageInput[] = [];
  for (const sha of shas) {
    const im = all.get(sha);
    if (im?.bytes) out.push({ sha256: sha, contentType: im.contentType, name: im.name, data: base64Of(im.bytes) });
  }
  return out;
}
