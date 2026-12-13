"use client";

// Importação I5 — AudioCards audio (Karina 2026-12-13). A `.zip` with MP3s only; the topic comes from each file name.
// The zip is read HERE, in the browser, one entry at a time (a delivery can be hundreds of megabytes, so it is never
// loaded whole): the server only gets the names and hashes for the analysis, then the audio files one by one. They go to
// the PROTECTED storage as each AudioCard's pending audio. Nothing on this screen publishes a published audio: that is
// "Publicar" on the import's page (/admin/importar/[id]), which calls the same function as "Publicar áudio".

import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, FileArchive, Info, Loader2, Play, TriangleAlert, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { listZip, readZipEntry, ZipReadError, type ZipEntry } from "@/lib/import/zip-leitor";
import { AUDIO_TEMPLATE_ID, AUDIO_TEMPLATE_VERSION, MAX_AUDIO_FILES, MAX_AUDIO_FILE_BYTES, ignoredReason, looksLikeMp3, manifestText, parseAudioName, type AudioFileInput, type IgnoredEntry } from "@/lib/import/audiocards";
import { audioSelectedByDefault, isAudioWritable, type AudioChoice, type AudioFileAnalysis } from "@/lib/import/analise-audiocards";
import type { ImportMode } from "@/lib/import/tipos-importacao";
import type { AudioAnalyzeResult, AudioImportInput, AudioQueueItem } from "@/lib/import/tipos-audiocards";
import { analyzeAudioImport, finishAudioImport, startAudioImport, uploadAudioImportFile } from "@/actions/importacao-audiocards";
import { HistoryList } from "./importar-simulados";
import {
  DownloadsBox,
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

type Analysis = Extract<AudioAnalyzeResult, { ok: true }>;
type ZipInfo = { name: string; size: number; sha: string; files: AudioFileInput[]; ignored: IgnoredEntry[]; entries: Map<number, ZipEntry> };
type Progress = { done: number; total: number; current: string };

const DOWNLOADS = [{ name: "audio-guia", kind: "guia" }] as const;
const mb = (n: number) => Math.max(0.1, Math.round((n / 1048576) * 10) / 10);

export function AudiocardsPanel({ onResource, imports }: { onResource: (r: ResourceKey) => void; imports: HistoryRow[] }) {
  const { t } = useTranslation();
  const issueText = useIssueText("audiocards");
  const fileRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<File | null>(null);
  const [mode, setMode] = useState<ImportMode>("lote");
  const [zip, setZip] = useState<ZipInfo | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<number, AudioChoice>>({});
  const [filter, setFilter] = useState<ItemStatus | "todos">("todos");
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState<Progress | null>(null);
  const [result, setResult] = useState<null | { importId: number; stored: number; total: number; failed: { name: string; error: string }[]; skipped: number }>(null);
  const [pending, startTransition] = useTransition();
  const [reading, setReading] = useState(false);
  const [listening, setListening] = useState<Record<number, string | "loading" | "error">>({});

  const input = (z: ZipInfo, m: ImportMode): AudioImportInput => ({ fileName: z.name, fileSha256: z.sha, fileSize: z.size, mode: m, files: z.files, ignored: z.ignored });

  function runAnalysis(z: ZipInfo, m: ImportMode, ch: Record<number, AudioChoice>) {
    startTransition(async () => {
      setAnalysisError(null);
      const res = await analyzeAudioImport(input(z, m), Object.values(ch));
      if (!res.ok) {
        setAnalysis(null);
        setAnalysisError(t(`importacao.audiocards.errors.${res.error}`, { count: res.count ?? 0, defaultValue: t(`importacao.errors.${res.error}`, { count: res.count ?? 0 }) }));
        return;
      }
      setAnalysis(res);
      setChoices((prev) => {
        const next: Record<number, AudioChoice> = { ...prev };
        for (const a of res.items) {
          const old = prev[a.seq];
          next[a.seq] = old ? { ...old, include: old.include && isAudioWritable(a) } : { seq: a.seq, include: audioSelectedByDefault(a) };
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
    setZip(null);
    setChoices({});
    setReadError(null);
    setAnalysisError(null);
    setListening({});
    if (!/\.zip$/i.test(f.name)) {
      setReadError(t("importacao.audiocards.read.onlyZip"));
      return;
    }
    setReading(true);
    try {
      zipRef.current = f;
      const all = await listZip(f);
      const ignored: IgnoredEntry[] = [];
      const wanted: ZipEntry[] = [];
      for (const e of all) {
        const why = ignoredReason(e.name);
        if (why) ignored.push({ path: e.name, reason: why });
        else wanted.push(e);
      }
      if (wanted.length === 0) {
        setReadError(t("importacao.audiocards.read.empty"));
        return;
      }
      if (wanted.length > MAX_AUDIO_FILES) {
        setReadError(t("importacao.audiocards.errors.TOO_MANY", { count: wanted.length }));
        return;
      }
      const files: AudioFileInput[] = [];
      const entries = new Map<number, ZipEntry>();
      // one entry at a time: its bytes are hashed and checked, then let go (the file is read again when it is sent)
      for (let i = 0; i < wanted.length; i++) {
        const e = wanted[i];
        setProgress({ done: i, total: wanted.length, current: parseAudioName(e.name).base });
        let sha: string | null = null;
        let mp3 = false;
        let readable = true;
        if (e.size > MAX_AUDIO_FILE_BYTES) {
          mp3 = true; // not read: the analysis reports it as too large
        } else if (/\.mp3$/i.test(e.name) && e.size > 0) {
          try {
            const bytes = await readZipEntry(f, e);
            sha = await sha256Hex(bytes);
            mp3 = looksLikeMp3(bytes);
          } catch {
            readable = false;
          }
        }
        files.push({ seq: i, path: e.name, size: e.size, sha256: sha, mp3, readable });
        entries.set(i, e);
      }
      setProgress(null);
      const sha = await sha256Hex(new TextEncoder().encode(manifestText(wanted)));
      const z: ZipInfo = { name: f.name, size: f.size, sha, files, ignored, entries };
      setZip(z);
      const m: ImportMode = mode === "individual" && files.length !== 1 ? "lote" : mode;
      if (m !== mode) setMode(m);
      runAnalysis(z, m, {});
    } catch (e) {
      setReadError(e instanceof ZipReadError ? t(`importacao.audiocards.read.zip.${e.code}`, { defaultValue: t("importacao.audiocards.read.failed") }) : t("importacao.audiocards.read.failed"));
    } finally {
      setReading(false);
      setProgress(null);
    }
  }

  function pickLesson(seq: number, lessonId: number) {
    if (!zip) return;
    const next = { ...choices, [seq]: { ...choices[seq], seq, include: true, lessonId } };
    setChoices(next);
    runAnalysis(zip, mode, next);
  }

  /** Plays the NEW audio straight from the zip (the entry is read when asked; nothing is sent anywhere). */
  async function listen(seq: number) {
    const f = zipRef.current;
    const entry = zip?.entries.get(seq);
    if (!f || !entry) return;
    setListening((l) => ({ ...l, [seq]: "loading" }));
    try {
      const bytes = await readZipEntry(f, entry);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "audio/mpeg" }));
      setListening((l) => ({ ...l, [seq]: url }));
    } catch {
      setListening((l) => ({ ...l, [seq]: "error" }));
    }
  }

  const items = analysis?.items ?? [];
  const counts = useMemo(() => {
    const c: Record<ItemStatus, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 };
    for (const a of items) c[a.status] += 1;
    return c;
  }, [items]);
  const selected = items.filter((a) => choices[a.seq]?.include && isAudioWritable(a));
  const shown = useMemo(() => (filter === "todos" ? items : items.filter((a) => a.status === filter)), [items, filter]);
  const history = imports.filter((r) => r.resource === "audiocards");

  async function doWrite() {
    const f = zipRef.current;
    if (!zip || !f) return;
    setConfirming(false);
    setResult(null);
    const started = await startAudioImport(input(zip, mode), Object.values(choices));
    if (!started.ok) {
      toast.error(t(`importacao.audiocards.errors.${started.error}`, { count: 0, defaultValue: t(`importacao.errors.${started.error}`, { count: 0 }) }));
      return;
    }
    const failed: { name: string; error: string }[] = [];
    let stored = 0;
    const queue: AudioQueueItem[] = started.queue;
    for (let i = 0; i < queue.length; i++) {
      const q = queue[i];
      const entry = zip.entries.get(q.seq);
      const name = parseAudioName(q.path).base;
      setSending({ done: i, total: queue.length, current: name });
      try {
        if (!entry) throw new Error("NOT_FOUND");
        const bytes = await readZipEntry(f, entry);
        const body = new FormData();
        body.set("importId", String(started.importId));
        body.set("seq", String(q.seq));
        body.set("file", new File([bytes as BlobPart], name, { type: "audio/mpeg" }));
        const res = await uploadAudioImportFile(body);
        if (res.ok) stored += 1;
        else failed.push({ name, error: res.error });
      } catch {
        failed.push({ name, error: "FAILED" });
      }
    }
    setSending(null);
    await finishAudioImport(started.importId);
    setResult({ importId: started.importId, stored, total: queue.length, failed, skipped: started.skippedItems.length });
    toast.success(t("importacao.audiocards.write.done"));
  }

  const busy = pending || !!sending || reading;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">{t("importacao.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("importacao.subtitle")}</p>
      </header>

      <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <ResourceSelect value="audiocards" onChange={onResource} />
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium">{t("importacao.mode")}</legend>
            <div className="flex flex-wrap gap-2">
              {(["individual", "lote"] as const).map((m) => (
                <label key={m} className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3", mode === m ? "border-brand" : "border-border")}>
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === m}
                    disabled={busy}
                    onChange={() => {
                      setMode(m);
                      if (zip) runAnalysis(zip, m, choices);
                    }}
                  />
                  {t(`importacao.modes.${m}`)}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept=".zip,application/zip,application/x-zip-compressed" className="hidden" onChange={(e) => onFile(e.target.files)} />
          <button type="button" className={btnPrimary} onClick={() => fileRef.current?.click()} disabled={busy}>
            {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t("importacao.audiocards.chooseFile")}
          </button>
          {zip && (
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              <FileArchive className="h-4 w-4 shrink-0" />
              <span className="truncate">{zip.name}</span>
              <span className="shrink-0 text-muted-foreground">· {mb(zip.size)} MB</span>
            </span>
          )}
        </div>
        {progress && <ProgressLine label={t("importacao.audiocards.read.reading", { done: progress.done, total: progress.total })} current={progress.current} done={progress.done} total={progress.total} />}
        {readError && <p className="flex gap-1.5 text-sm text-destructive"><CircleAlert className="h-4 w-4 shrink-0" />{readError}</p>}
        {zip && (
          <div className="space-y-1 text-sm">
            <p>
              {t("importacao.audiocards.read.found", { count: zip.files.length })}{" "}
              <span className="text-muted-foreground">{t("importacao.audiocards.read.template", { template: AUDIO_TEMPLATE_ID, version: AUDIO_TEMPLATE_VERSION })}</span>
            </p>
            {zip.ignored.length > 0 && (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer">{t("importacao.audiocards.read.ignored", { count: zip.ignored.length })}</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                  {zip.ignored.slice(0, 60).map((g, i) => (
                    <li key={i} className="break-words">{g.path} — {t(`importacao.audiocards.read.ignoredReason.${g.reason}`)}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        <DownloadsBox ns="audiocards" files={DOWNLOADS} version={AUDIO_TEMPLATE_VERSION} templateId={AUDIO_TEMPLATE_ID} />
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
          <p className="text-xs text-muted-foreground">{t("importacao.audiocards.rules")}</p>

          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], seq: a.seq, include: audioSelectedByDefault(a) }])))}>
              {t("importacao.selectValid")}
            </button>
            <button type="button" className={btnGhost} onClick={() => setChoices((p) => Object.fromEntries(items.map((a) => [a.seq, { ...p[a.seq], seq: a.seq, include: false }])))}>
              {t("importacao.selectNone")}
            </button>
          </div>

          <ul className="space-y-2">
            {shown.map((a) => (
              <AudioItemCard
                key={a.seq}
                a={a}
                include={!!choices[a.seq]?.include}
                lessons={analysis.lessons}
                onInclude={(v) => setChoices((c) => ({ ...c, [a.seq]: { ...c[a.seq], seq: a.seq, include: v } }))}
                onPick={(lessonId) => pickLesson(a.seq, lessonId)}
                listening={listening[a.seq]}
                onListen={() => listen(a.seq)}
                issueText={issueText}
                busy={busy}
              />
            ))}
          </ul>

          <div className="sticky bottom-0 z-10 -mx-2 flex flex-wrap items-center gap-3 border-t border-border bg-background/95 px-2 py-3 backdrop-blur">
            <button type="button" className={btnPrimary} disabled={busy || selected.length === 0} onClick={() => setConfirming(true)}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {t("importacao.audiocards.write.button", { count: selected.length })}
            </button>
            <span className="text-xs text-muted-foreground">{t("importacao.audiocards.write.hint")}</span>
          </div>
          {sending && <ProgressLine label={t("importacao.audiocards.write.progress", { done: sending.done, total: sending.total })} current={sending.current} done={sending.done} total={sending.total} />}
        </section>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">{t("importacao.audiocards.write.confirmTitle")}</h2>
            <p className="text-sm">{t("importacao.audiocards.write.confirmBody", { count: selected.length, mb: mb(selected.reduce((n, a) => n + a.size, 0)) })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
              <button type="button" className={btnPrimary} onClick={doWrite}>{t("importacao.audiocards.write.confirm")}</button>
            </div>
          </div>
        </div>
      )}

      {result && (
        <section className="space-y-2 rounded-xl border border-brand bg-card p-4 text-sm">
          <p className="font-medium">{t("importacao.audiocards.write.result", { ok: result.stored, total: result.total })}</p>
          {result.failed.length > 0 && (
            <ul className="space-y-1">
              {result.failed.map((f, i) => (
                <li key={i} className={cn("flex gap-1.5", warnText)}>
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="break-words">{f.name} — {t(`importacao.audiocards.uploadErrors.${f.error}`, { defaultValue: t("importacao.audiocards.uploadErrors.FAILED") })}</span>
                </li>
              ))}
            </ul>
          )}
          {result.skipped > 0 && <p className={warnText}>{t("importacao.audiocards.write.skipped", { count: result.skipped })}</p>}
          <Link className={btnPrimary} href={`/admin/importar/${result.importId}`}>{t("importacao.audiocards.write.open")}</Link>
        </section>
      )}

      <HistoryList rows={history} />
    </div>
  );
}

function ProgressLine({ label, current, done, total }: { label: string; current: string; done: number; total: number }) {
  return (
    <div className="space-y-1 text-sm" role="status" aria-live="polite">
      <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />{label}</p>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-brand transition-all" style={{ width: `${Math.round((done / Math.max(1, total)) * 100)}%` }} />
      </div>
      <p className="break-all text-xs text-muted-foreground">{current}</p>
    </div>
  );
}

function AudioItemCard(props: {
  a: AudioFileAnalysis;
  include: boolean;
  lessons: { lessonId: number; topic: string; specialty: string }[];
  onInclude: (v: boolean) => void;
  onPick: (lessonId: number) => void;
  listening: string | "loading" | "error" | undefined;
  onListen: () => void;
  issueText: (code: string, params?: Record<string, string | number>) => string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { a } = props;
  const writable = isAudioWritable(a);
  const l = a.lesson;
  const suggested = new Set(a.candidates.map((c) => c.lessonId));
  const bySpecialty = useMemo(() => {
    const m = new Map<string, { lessonId: number; topic: string }[]>();
    for (const x of props.lessons) m.set(x.specialty, [...(m.get(x.specialty) ?? []), x]);
    return [...m.entries()];
  }, [props.lessons]);
  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-start gap-2">
        <label className="flex min-h-11 min-w-11 items-center justify-center">
          <input type="checkbox" className="h-5 w-5" checked={props.include && writable} disabled={!writable || props.busy} onChange={(e) => props.onInclude(e.target.checked)} aria-label={t("importacao.audiocards.item.include")} />
        </label>
        <div className="min-w-[12rem] flex-1 space-y-0.5">
          <p className="break-all font-medium">{a.name}</p>
          <p className="text-sm text-muted-foreground">
            {l ? t("importacao.audiocards.item.target", { specialty: l.specialty, topic: l.topic }) : t("importacao.audiocards.item.none")} · {mb(a.size)} MB
          </p>
        </div>
        <StatusBadge status={a.status} />
      </div>

      <IssueLines issues={a.issues} text={props.issueText} />

      {l && !a.pending && (a.status === "novo" || a.status === "alterado") && (
        <p className="text-sm text-muted-foreground">{l.audioUrl ? t("importacao.audiocards.item.replaces") : t("importacao.audiocards.item.firstAudio")}</p>
      )}
      {a.status === "sem_alteracoes" && <p className="text-sm text-muted-foreground">{t("importacao.audiocards.item.identical")}</p>}

      {a.needs === "lesson" && (
        <label className="block space-y-1 rounded-lg border border-amber-600 p-3 text-sm dark:border-amber-400">
          <span className={cn("flex gap-1.5 font-medium", warnText)}>
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            {t("importacao.audiocards.pick.title", { topic: a.topic })}
          </span>
          <span className="block text-xs text-muted-foreground">{t("importacao.audiocards.pick.hint")}</span>
          <select className={selectCls} disabled={props.busy} defaultValue="" onChange={(e) => e.target.value && props.onPick(Number(e.target.value))}>
            <option value="">{t("importacao.audiocards.pick.placeholder")}</option>
            {a.candidates.length > 0 && (
              <optgroup label={t("importacao.audiocards.pick.suggestions")}>
                {a.candidates.map((c) => (
                  <option key={`s${c.lessonId}`} value={c.lessonId}>{c.specialty} · {c.topic}</option>
                ))}
              </optgroup>
            )}
            {bySpecialty.map(([sp, list]) => (
              <optgroup key={sp} label={sp}>
                {list.filter((x) => !suggested.has(x.lessonId) || a.candidates.length === 0).map((x) => (
                  <option key={x.lessonId} value={x.lessonId}>{x.topic}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      )}

      {l && a.status !== "erro" && (
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.audiocards.listen.new")}</p>
            {typeof props.listening === "string" && props.listening !== "loading" && props.listening !== "error" ? (
              <audio controls autoPlay src={props.listening} className="h-11 max-w-full" />
            ) : (
              <button type="button" className={btnGhost} disabled={props.busy || props.listening === "loading"} onClick={props.onListen}>
                {props.listening === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                {props.listening === "error" ? t("importacao.audiocards.listen.error") : t("importacao.audiocards.listen.play")}
              </button>
            )}
          </div>
          {l.audioUrl && (
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.audiocards.listen.published")}</p>
              <audio controls preload="none" src={l.audioUrl} className="h-11 max-w-full" />
            </div>
          )}
        </div>
      )}
    </li>
  );
}
