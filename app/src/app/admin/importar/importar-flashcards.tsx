"use client";

// Importação I5 — Flashcards (Karina 2026-12-13). Same flow as the other resources: the Word file is read HERE, in the
// browser; the server rebuilds and checks everything again before it writes DECK drafts. Nothing on this screen
// publishes: publication and cancel happen on the import's page (/admin/importar/[id]).
// The cards are listed by topic (one `<details>` per topic of the file), because a batch can hold thousands of cards.

import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, FileText, Info, Loader2, TriangleAlert, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { DocxReadError, readDocx } from "@/lib/import/docx-reader";
import { FC_TEMPLATE_ID, FC_TEMPLATE_VERSION, parseFlashcards, type FcParsedFile } from "@/lib/import/flashcards";
import { fcRowKey, fcSelectedByDefault, isFcWritable, normName, type FcChoice, type FcItemAnalysis } from "@/lib/import/analise-flashcards";
import type { ImportMode } from "@/lib/import/tipos-importacao";
import type { FcAnalyzeResult, FcImportFileInput, FcWriteResult } from "@/lib/import/tipos-flashcards";
import { analyzeFlashcards, writeFlashcardDrafts } from "@/actions/importacao-flashcards";
import { HistoryList } from "./importar-simulados";
import {
  DownloadsBox,
  Html,
  IssueLines,
  ResourceSelect,
  STATUS_CLASS,
  STATUS_ORDER,
  StatusBadge,
  btn,
  btnGhost,
  btnPrimary,
  fmtDate,
  selectCls,
  sha256Hex,
  useIssueText,
  warnText,
  type HistoryRow,
  type ItemStatus,
  type ResourceKey,
} from "./recursos-ui";

type Analysis = Extract<FcAnalyzeResult, { ok: true }>;
const DOWNLOADS = (["modelo-individual", "modelo-lote", "exemplo-individual", "exemplo-lote", "guia"] as const).map((kind) => ({ name: `fc-${kind}`, kind }));
const topicKey = (a: { specialty: string; subject: string }) => `${normName(a.specialty)}|${normName(a.subject)}`;
const emptyCounts = (): Record<ItemStatus, number> => ({ novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 });

export function FlashcardsPanel({ onResource, imports }: { onResource: (r: ResourceKey) => void; imports: HistoryRow[] }) {
  const { t } = useTranslation();
  const issueText = useIssueText("flashcards");
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ImportMode>("lote");
  const [file, setFile] = useState<{ name: string; size: number; sha: string } | null>(null);
  const [parsed, setParsed] = useState<FcParsedFile | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<number, FcChoice>>({});
  const [filter, setFilter] = useState<ItemStatus | "todos">("todos");
  const [openTopics, setOpenTopics] = useState<Record<string, boolean>>({});
  const [openCompare, setOpenCompare] = useState<Record<number, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<FcWriteResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [reading, setReading] = useState(false);

  const input = (p: FcParsedFile, f: { name: string; size: number; sha: string }, m: ImportMode, only?: Set<string>): FcImportFileInput => ({
    fileName: f.name,
    fileSha256: f.sha,
    fileSize: f.size,
    templateVersion: p.templateVersion,
    mode: m,
    cards: only ? p.cards.filter((c) => only.has(topicKey(c))) : p.cards,
  });

  /** The first analysis is the whole file; a pick re-analyses only the topic it belongs to (the cards of a topic only depend on each other). */
  function runAnalysis(p: FcParsedFile, f: { name: string; size: number; sha: string }, m: ImportMode, ch: Record<number, FcChoice>, only?: string) {
    startTransition(async () => {
      setAnalysisError(null);
      const res = await analyzeFlashcards(input(p, f, m, only ? new Set([only]) : undefined), Object.values(ch));
      if (!res.ok) {
        if (!only) setAnalysis(null);
        setAnalysisError(t(`importacao.flashcards.errors.${res.error}`, { count: res.count ?? 0, defaultValue: t(`importacao.errors.${res.error}`, { count: res.count ?? 0 }) }));
        return;
      }
      const merged: Analysis =
        only && analysis
          ? {
              ...res,
              items: [...analysis.items.filter((a) => topicKey(a) !== only), ...res.items].sort((x, y) => x.seq - y.seq),
              distribution: [...analysis.distribution.filter((r) => !res.distribution.some((n) => n.key === r.key) && !res.items.some((a) => fcRowKey(a) === r.key)), ...res.distribution],
              decks: [...analysis.decks.filter((d) => !res.decks.some((n) => n.id === d.id)), ...res.decks],
              previousImports: analysis.previousImports,
            }
          : res;
      setAnalysis(merged);
      setChoices((prev) => {
        const next: Record<number, FcChoice> = { ...prev };
        for (const a of res.items) {
          const old = prev[a.seq];
          next[a.seq] = old ? { ...old, include: old.include && isFcWritable(a) } : { seq: a.seq, include: fcSelectedByDefault(a) };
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
    setOpenTopics({});
    if (!/\.docx$/i.test(f.name)) {
      setReadError(t("importacao.read.onlyDocx"));
      return;
    }
    setReading(true);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const sha = await sha256Hex(bytes);
      const doc = await readDocx(bytes);
      const p = parseFlashcards(doc);
      const meta = { name: f.name, size: f.size, sha };
      setFile(meta);
      setParsed(p);
      if (p.fileIssues.every((i) => i.code !== "NO_CARDS" && i.code !== "TRACKED_CHANGES" && i.code !== "TOO_MANY_CARDS") && p.cards.length > 0) runAnalysis(p, meta, mode, {});
    } catch (e) {
      setReadError(e instanceof DocxReadError ? t(`importacao.docxErrors.${e.code}`, { defaultValue: t("importacao.read.failed") }) : t("importacao.read.failed"));
    } finally {
      setReading(false);
    }
  }

  function updateInclude(seq: number, include: boolean) {
    setChoices((c) => ({ ...c, [seq]: { ...c[seq], seq, include } }));
  }
  /** A pick (group of a topic, card of a reworded question): the topic is analysed again with it. */
  function pick(items: FcItemAnalysis[], patch: Partial<FcChoice>) {
    if (!parsed || !file) return;
    const next = { ...choices };
    for (const a of items) next[a.seq] = { ...next[a.seq], seq: a.seq, include: next[a.seq]?.include ?? false, ...patch };
    setChoices(next);
    runAnalysis(parsed, file, mode, next, topicKey(items[0]));
  }

  const items = analysis?.items ?? [];
  const counts = useMemo(() => {
    const c = emptyCounts();
    for (const a of items) c[a.status] += 1;
    return c;
  }, [items]);
  const topics = useMemo(() => {
    const m = new Map<string, FcItemAnalysis[]>();
    for (const a of items) m.set(topicKey(a), [...(m.get(topicKey(a)) ?? []), a]);
    return [...m.entries()];
  }, [items]);
  const selected = items.filter((a) => choices[a.seq]?.include && isFcWritable(a));
  const history = imports.filter((r) => r.resource === "flashcards");
  const deckTitle = (id: number) => analysis?.decks.find((d) => d.id === id)?.title ?? `#${id}`;
  const absentOf = (a: FcItemAnalysis) => analysis?.distribution.find((r) => r.key === fcRowKey(a))?.absent ?? 0;

  function doWrite() {
    if (!parsed || !file) return;
    setConfirming(false);
    startTransition(async () => {
      const res = await writeFlashcardDrafts(input(parsed, file, mode), Object.values(choices));
      setResult(res);
      if (!res.ok) toast.error(t(`importacao.flashcards.errors.${res.error}`, { count: 0, defaultValue: t(`importacao.errors.${res.error}`, { count: 0 }) }));
      else toast.success(t("importacao.write.done"));
    });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">{t("importacao.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("importacao.subtitle")}</p>
      </header>

      <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <ResourceSelect value="flashcards" onChange={onResource} />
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
                      if (parsed && file && parsed.cards.length > 0) runAnalysis(parsed, file, m, choices);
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
              {t("importacao.flashcards.read.found", { count: parsed.cards.length, cards: parsed.cards.length, topics: parsed.topics.length })}{" "}
              <span className="text-muted-foreground">
                {parsed.templateVersion != null ? t("importacao.flashcards.read.template", { version: parsed.templateVersion, current: FC_TEMPLATE_VERSION }) : t("importacao.flashcards.read.noTemplate")}
              </span>
            </p>
            {parsed.fileIssues.map((e, i) => (
              <p key={i} className={cn("flex gap-1.5", e.code === "TEMPLATE_VERSION_UNKNOWN" ? warnText : "text-destructive")}>
                {e.code === "TEMPLATE_VERSION_UNKNOWN" ? <TriangleAlert className="h-4 w-4 shrink-0" /> : <CircleAlert className="h-4 w-4 shrink-0" />}
                {issueText(e.code, e.params)}
              </p>
            ))}
            {parsed.ignored.length > 0 && (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer">{t("importacao.read.ignored", { count: parsed.ignored.length })}</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                  {parsed.ignored.slice(0, 50).map((b, i) => (
                    <li key={i} className="break-words">{b.text.slice(0, 140)}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        <DownloadsBox ns="flashcards" files={DOWNLOADS} version={FC_TEMPLATE_VERSION} templateId={FC_TEMPLATE_ID} />
      </section>

      {pending && !analysis && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("importacao.analyzing")}</p>}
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
          <p className="text-xs text-muted-foreground">{t("importacao.flashcards.rules")}</p>

          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], seq: a.seq, include: fcSelectedByDefault(a) }])))}>
              {t("importacao.selectValid")}
            </button>
            <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], seq: a.seq, include: false }])))}>
              {t("importacao.selectNone")}
            </button>
          </div>

          <ul className="space-y-2">
            {topics.map(([key, list]) => {
              const c = emptyCounts();
              for (const a of list) c[a.status] += 1;
              const shown = filter === "todos" ? list : list.filter((a) => a.status === filter);
              if (shown.length === 0) return null;
              const first = list[0];
              const needsGroup = list.some((a) => a.needs === "group");
              const isOpen = !!openTopics[key];
              const absent = absentOf(first);
              return (
                <li key={key} className="rounded-xl border border-border bg-card">
                  <details open={isOpen} onToggle={(e) => setOpenTopics((o) => (o[key] === (e.target as HTMLDetailsElement).open ? o : { ...o, [key]: (e.target as HTMLDetailsElement).open }))}>
                    <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 sm:px-4">
                      <span className="min-w-[12rem] flex-1 font-medium">
                        {first.deck ? `${first.deck.title} · ${first.group?.label ?? first.subject}` : `${first.specialty} · ${first.subject}`}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {STATUS_ORDER.filter((s) => c[s] > 0).map((s) => `${t(`importacao.status.${s}`)} ${c[s]}`).join(" · ")}
                      </span>
                    </summary>
                    {isOpen && (
                      <div className="space-y-3 border-t border-border p-3 sm:p-4">
                        {absent > 0 && <p className="text-xs text-muted-foreground">{t("importacao.flashcards.topic.absent", { count: absent })}</p>}
                        {needsGroup && first.deck && (
                          <GroupPicker items={list} deckId={first.deck.id} groups={analysis.decks.find((d) => d.id === first.deck!.id)?.groups ?? first.groupCandidates} busy={pending} onPick={(groupId) => pick(list, { groupId })} />
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={btnGhost} onClick={() => setChoices((p) => ({ ...p, ...Object.fromEntries(list.map((a) => [a.seq, { ...p[a.seq], seq: a.seq, include: fcSelectedByDefault(a) }])) }))}>
                            {t("importacao.flashcards.topic.selectValid")}
                          </button>
                        </div>
                        <ul className="space-y-2">
                          {shown.map((a) => (
                            <FcItemCard
                              key={a.seq}
                              a={a}
                              include={!!choices[a.seq]?.include}
                              pickedCard={choices[a.seq]?.cardId ?? null}
                              open={!!openCompare[a.seq]}
                              onToggleOpen={() => setOpenCompare((o) => ({ ...o, [a.seq]: !o[a.seq] }))}
                              onInclude={(v) => updateInclude(a.seq, v)}
                              onPickCard={(cardId) => pick([a], { cardId })}
                              issueText={issueText}
                              busy={pending}
                            />
                          ))}
                        </ul>
                      </div>
                    )}
                  </details>
                </li>
              );
            })}
          </ul>

          <div className="sticky bottom-0 z-10 -mx-2 flex flex-wrap items-center gap-3 border-t border-border bg-background/95 px-2 py-3 backdrop-blur">
            <button type="button" className={btnPrimary} disabled={pending || selected.length === 0} onClick={() => setConfirming(true)}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {t("importacao.flashcards.write.button", { count: selected.length })}
            </button>
            <span className="text-xs text-muted-foreground">{t("importacao.flashcards.write.hint")}</span>
          </div>
        </section>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">{t("importacao.write.confirmTitle")}</h2>
            <p className="text-sm">{t("importacao.flashcards.write.confirmBody", { count: selected.length, decks: new Set(selected.map((a) => a.target?.pageId)).size })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
              <button type="button" className={btnPrimary} onClick={doWrite}>{t("importacao.write.confirm")}</button>
            </div>
          </div>
        </div>
      )}

      {result?.ok && (
        <section className="space-y-2 rounded-xl border border-brand bg-card p-4 text-sm">
          <p className="font-medium">{t("importacao.flashcards.write.result", { ok: result.pages.filter((p) => p.result === "ok").length, total: result.pages.length })}</p>
          <ul className="space-y-1">
            {result.pages.map((p) => (
              <li key={p.pageId} className={cn("flex gap-1.5", p.result === "ok" ? "" : warnText)}>
                {p.result === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <TriangleAlert className="h-4 w-4 shrink-0" />}
                <span>
                  {deckTitle(p.pageId)} · {t("importacao.flashcards.write.items", { count: p.items })}
                  {p.result !== "ok" && ` — ${t(`importacao.writeResult.${p.result}`)}`}
                </span>
              </li>
            ))}
          </ul>
          {result.skippedItems.length > 0 && <p className={warnText}>{t("importacao.flashcards.write.skipped", { count: result.skippedItems.length })}</p>}
          <Link className={btnPrimary} href={`/admin/importar/${result.importId}`}>{t("importacao.write.open")}</Link>
        </section>
      )}

      <HistoryList rows={history} />
    </div>
  );
}

function GroupPicker({ items, deckId, groups, busy, onPick }: { items: FcItemAnalysis[]; deckId: number; groups: { id: number; label: string }[]; busy: boolean; onPick: (groupId: number) => void }) {
  const { t } = useTranslation();
  const subject = items[0].subject;
  return (
    <label className="block space-y-1 rounded-lg border border-amber-600 p-3 text-sm dark:border-amber-400" data-deck={deckId}>
      <span className={cn("flex gap-1.5 font-medium", warnText)}>
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        {t("importacao.flashcards.pick.groupTitle", { subject })}
      </span>
      <span className="block text-xs text-muted-foreground">{t("importacao.flashcards.pick.groupHint")}</span>
      <select className={selectCls} disabled={busy} defaultValue="" onChange={(e) => e.target.value && onPick(Number(e.target.value))}>
        <option value="">{t("importacao.flashcards.pick.groupPlaceholder")}</option>
        {groups.map((g) => (
          <option key={g.id} value={g.id}>{g.label}</option>
        ))}
      </select>
    </label>
  );
}

function FcItemCard(props: {
  a: FcItemAnalysis;
  include: boolean;
  pickedCard: number | "new" | null;
  open: boolean;
  onToggleOpen: () => void;
  onInclude: (v: boolean) => void;
  onPickCard: (cardId: number | "new") => void;
  issueText: (code: string, params?: Record<string, string | number>) => string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { a } = props;
  const writable = isFcWritable(a);
  const tg = a.target;
  const isNew = !!tg && tg.cardId == null;
  const visible = a.issues.filter((i) => !(a.needs === "group" && i.issue.code === "GROUP_NOT_FOUND"));
  return (
    <li className="space-y-2 rounded-xl border border-border bg-background p-3">
      <div className="flex flex-wrap items-start gap-2">
        <label className="flex min-h-11 min-w-11 items-center justify-center">
          <input type="checkbox" className="h-5 w-5" checked={props.include && writable} disabled={!writable || props.busy} onChange={(e) => props.onInclude(e.target.checked)} aria-label={t("importacao.flashcards.item.include")} />
        </label>
        <div className="min-w-[12rem] flex-1 space-y-1">
          <p className="text-xs text-muted-foreground">{a.number != null ? t("importacao.flashcards.item.card", { number: a.number }) : t("importacao.flashcards.item.untitled", { seq: a.seq })}</p>
          <p className="break-words font-medium">{a.front}</p>
        </div>
        <StatusBadge status={a.status} />
      </div>

      <IssueLines issues={visible} text={props.issueText} />

      {tg && (
        <p className="text-sm text-muted-foreground">
          {tg.skipped
            ? t(`importacao.skipped.${tg.skipped}`)
            : isNew
              ? t("importacao.flashcards.item.newCard", { group: tg.groupLabel })
              : tg.changed.length === 0
                ? t("importacao.item.noChange")
                : tg.changed.map((b) => t(`importacao.flashcards.parts.${b}`)).join(", ")}
        </p>
      )}

      {a.needs === "card" && (
        <fieldset className="space-y-1 rounded-lg border border-amber-600 p-3 text-sm dark:border-amber-400">
          <legend className={cn("px-1 font-medium", warnText)}>{t("importacao.flashcards.pick.cardTitle")}</legend>
          <p className="text-xs text-muted-foreground">{t("importacao.flashcards.pick.cardHint")}</p>
          {a.candidates.map((c) => (
            <label key={c.cardId} className={cn("flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2", props.pickedCard === c.cardId ? "border-brand" : "border-border")}>
              <input type="radio" name={`pick-${a.seq}`} className="mt-1" checked={props.pickedCard === c.cardId} disabled={props.busy} onChange={() => props.onPickCard(c.cardId)} />
              <span className="min-w-0 space-y-0.5">
                <span className="block break-words">{c.text}</span>
                <span className="block break-words text-xs text-muted-foreground">{c.answer}</span>
                <span className="block text-xs text-muted-foreground">{t("importacao.flashcards.pick.similar", { value: c.similarity, position: c.position })}</span>
              </span>
            </label>
          ))}
          <label className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3", props.pickedCard === "new" ? "border-brand" : "border-border")}>
            <input type="radio" name={`pick-${a.seq}`} checked={props.pickedCard === "new"} disabled={props.busy} onChange={() => props.onPickCard("new")} />
            {t("importacao.flashcards.pick.new")}
          </label>
        </fieldset>
      )}

      {tg && !tg.skipped && (tg.changed.length > 0 || isNew) && (
        <button type="button" className={btnGhost} onClick={props.onToggleOpen} aria-expanded={props.open}>
          {props.open ? t("importacao.item.hideCompare") : t("importacao.item.compare")}
        </button>
      )}
      {props.open && tg && <FcCompare before={tg.before} after={tg.after} />}
    </li>
  );
}

function CardView({ c }: { c: { text: string; answer: string; tip: string | null } }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 text-sm">
      <div>
        <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.flashcards.parts.pergunta")}</p>
        <Html html={c.text} />
      </div>
      <div>
        <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.flashcards.parts.resposta")}</p>
        <Html html={c.answer} />
      </div>
      {c.tip && (
        <div>
          <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.flashcards.parts.dica")}</p>
          <Html html={c.tip} />
        </div>
      )}
    </div>
  );
}

function FcCompare({ before, after }: { before: { text: string; answer: string; tip: string | null } | null; after: { text: string; answer: string; tip: string | null } }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="min-w-0 space-y-1 rounded-lg border border-border p-3">
        <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.compare.published")}</p>
        {before ? <CardView c={before} /> : <p className="text-sm text-muted-foreground">{t("importacao.flashcards.compare.none")}</p>}
      </div>
      <div className="min-w-0 space-y-1 rounded-lg border border-brand p-3">
        <p className="text-xs font-semibold uppercase text-brand-text">{t("importacao.compare.imported")}</p>
        <CardView c={after} />
      </div>
    </div>
  );
}
