"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Download, FileArchive, FileSpreadsheet, History, Info, PackageCheck, XCircle } from "lucide-react";
import { exportFileUrl, exportReportsOnly, finishExport, prepareExport, type PreparedPackage } from "@/actions/financeiro-exportacao";
import { isDateKey, isMonthKey } from "@/lib/financeiro/rules";
import {
  CHECKLIST_NAME,
  GIB,
  MAX_VOLUME_BYTES,
  MEMORY_VOLUME_BYTES,
  VolumeWriter,
  buildChecklist,
  canWriteToDisk,
  decodeBase64,
  diskSink,
  fetchVerified,
  memorySink,
  pickFolder,
  planVolumes,
  sha256Hex,
  volumeFileName,
  type ChecklistRow,
  type FetchFailure,
} from "@/lib/financeiro/export-zip";
import type { ExportPackageView } from "@/lib/financeiro/view-types-etapa4";
import { formatDateTimeBR } from "@/lib/br-date";
import { EM_DASH, fmtBytes, fmtDate, fmtMonth } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, LINK_BTN, Segmented, ToneBadge, WarningNote, errorText } from "../_components/ui";

type Mode = "mes" | "competencias" | "datas" | "ano";
type Group = "01" | "02" | "03" | "04" | "05" | "06" | "07";
const GROUPS: Group[] = ["01", "02", "03", "04", "05", "06", "07"];
const VOLUME_CHOICES = [1, 2, 3.5];

/** What goes in the checklist when an original could not be included (the package itself is in Portuguese). */
const FAILURE_PT: Record<FetchFailure | "write", string> = {
  link: "Não incluído: o link privado não pôde ser gerado",
  download: "Não incluído: o download falhou depois de 4 tentativas",
  hash: "Não incluído: a impressão digital não confere com a do arquivo guardado",
  cancelled: "Não incluído: exportação interrompida",
  write: "Não incluído: erro de gravação",
};

interface Progress {
  done: number;
  total: number;
  bytes: number;
  volume: number;
  volumes: number;
  current: string;
}
interface Outcome {
  status: "concluido" | "interrompido";
  included: number;
  failed: { path: string; reason: FetchFailure; versionId: number }[];
  bytes: number;
  volumes: string[];
  error?: string;
}

const noSubscribe = () => () => {};

const prevMonth = (today: string) => {
  const [y, m] = today.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

function periodLabel(t: (k: string, o?: Record<string, unknown>) => string, p: Pick<ExportPackageView, "mode" | "periodFrom" | "periodTo">) {
  if (p.mode === "mes") return fmtMonth(p.periodFrom);
  if (p.mode === "ano") return t("financeiro.export.period.year", { year: p.periodFrom.slice(0, 4) });
  if (p.mode === "competencias") return t("financeiro.export.period.competences", { from: fmtMonth(p.periodFrom), to: fmtMonth(p.periodTo) });
  return t("financeiro.export.period.dates", { from: fmtDate(p.periodFrom), to: fmtDate(p.periodTo) });
}

function saveBase64(fileName: string, b64: string) {
  const url = URL.createObjectURL(new Blob([decodeBase64(b64) as unknown as BlobPart], { type: "application/zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function ExportarClient({ history, today }: { history: ExportPackageView[]; today: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("mes");
  const [month, setMonth] = useState(prevMonth(today));
  const [compFrom, setCompFrom] = useState(prevMonth(today));
  const [compTo, setCompTo] = useState(prevMonth(today));
  const [dateFrom, setDateFrom] = useState(`${prevMonth(today)}-01`);
  const [dateTo, setDateTo] = useState(today);
  const [year, setYear] = useState(String(Number(today.slice(0, 4)) - (today.slice(5, 7) === "01" ? 1 : 0)));
  const [groups, setGroups] = useState<Group[]>(GROUPS);
  const [format, setFormat] = useState<"xlsx" | "csv">("xlsx");
  const [busy, setBusy] = useState<"prepare" | "reports" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedPackage | null>(null);
  const [volumeGib, setVolumeGib] = useState(2);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Direct disk writing is a browser capability: false on the server, read once on the client.
  const disk = useSyncExternalStore(noSubscribe, canWriteToDisk, () => false);

  const running = progress !== null && outcome === null;
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const years = useMemo(() => {
    const last = Number(today.slice(0, 4));
    const out: string[] = [];
    for (let y = last; y >= 2025; y--) out.push(String(y));
    return out;
  }, [today]);

  const selection = useMemo(() => {
    if (mode === "mes") return { mode, from: month, to: month };
    if (mode === "competencias") return { mode, from: compFrom, to: compTo };
    if (mode === "datas") return { mode, from: dateFrom, to: dateTo };
    return { mode, from: year, to: year };
  }, [mode, month, compFrom, compTo, dateFrom, dateTo, year]);

  const selectionOk = useMemo(() => {
    if (!groups.length) return false;
    if (mode === "mes") return isMonthKey(month);
    if (mode === "competencias") return isMonthKey(compFrom) && isMonthKey(compTo) && compFrom <= compTo;
    if (mode === "datas") return isDateKey(dateFrom) && isDateKey(dateTo) && dateFrom <= dateTo;
    return /^\d{4}$/.test(year);
  }, [mode, month, compFrom, compTo, dateFrom, dateTo, year, groups]);

  const locked = prepared !== null;
  const toggleGroup = (g: Group) => setGroups((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g].sort()));

  async function prepare() {
    setError(null);
    setOutcome(null);
    setProgress(null);
    setBusy("prepare");
    try {
      const r = await prepareExport({ ...selection, groups, format });
      if (!r.ok) {
        setError(errorText(t, r.error));
        return;
      }
      setPrepared(r);
      router.refresh();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(null);
    }
  }

  async function reportsOnly() {
    setError(null);
    setBusy("reports");
    try {
      const r = await exportReportsOnly({ ...selection, groups, format: "xlsx" });
      if (!r.ok) {
        setError(errorText(t, r.error));
        return;
      }
      saveBase64(r.fileName, r.data);
      toast.success(t("financeiro.export.reportsOnly.done"));
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    if (!prepared) return;
    await finishExport(prepared.packageId, { status: "interrompido", filesIncluded: 0, failed: [], bytesWritten: 0 }).catch(() => undefined);
    setPrepared(null);
    setOutcome(null);
    setProgress(null);
    router.refresh();
  }

  function startNew() {
    setPrepared(null);
    setOutcome(null);
    setProgress(null);
  }

  async function generate() {
    if (!prepared) return;
    setError(null);
    // The folder must be asked for inside the click, before anything else is awaited.
    let dir: Awaited<ReturnType<typeof pickFolder>> | null = null;
    if (disk) {
      try {
        dir = await pickFolder();
      } catch {
        return; // the administrator closed the folder dialog: nothing started
      }
    }
    const pkg = prepared;
    const controller = new AbortController();
    abortRef.current = controller;

    type Item = { kind: "report"; path: string; size: number; data: string } | { kind: "file"; path: string; size: number; versionId: number; sha256: string; record: string };
    const items: Item[] = [
      ...pkg.reports.map((r) => ({ kind: "report" as const, path: r.path, size: Math.floor((r.data.length * 3) / 4), data: r.data })),
      ...pkg.files.map((f) => ({ kind: "file" as const, path: f.path, size: f.size, versionId: f.versionId, sha256: f.sha256, record: f.record })),
    ];
    const limit = Math.min(MAX_VOLUME_BYTES, Math.floor(volumeGib * GIB), dir ? Infinity : MEMORY_VOLUME_BYTES);
    const plan = planVolumes(items, limit);
    const names = plan.map((_, i) => volumeFileName(pkg.fileName, i, plan.length));
    const rows: ChecklistRow[] = [];
    const failed: Outcome["failed"] = [];
    let included = 0;
    let bytes = 0;
    let done = 0;
    let status: Outcome["status"] = "concluido";
    let writeError: string | undefined;
    setProgress({ done: 0, total: items.length, bytes: 0, volume: 1, volumes: plan.length, current: "" });

    for (let v = 0; v < plan.length && status === "concluido"; v++) {
      let writer: VolumeWriter | null = null;
      try {
        writer = new VolumeWriter(dir ? await diskSink(dir, names[v]) : memorySink(names[v]));
        for (const idx of plan[v]) {
          if (controller.signal.aborted) throw new DOMException("aborted", "AbortError");
          const it = items[idx];
          setProgress({ done, total: items.length, bytes: bytes + writer.bytes, volume: v + 1, volumes: plan.length, current: it.path });
          if (it.kind === "report") {
            const data = decodeBase64(it.data);
            await writer.add(it.path, data);
            rows.push({ path: it.path, volume: names[v], record: "", sha256: await sha256Hex(data), size: data.length, status: "Incluído" });
          } else {
            const r = await fetchVerified(it.sha256, {
              signal: controller.signal,
              getUrl: async () => {
                const u = await exportFileUrl(pkg.packageId, it.versionId);
                return u.ok ? u.url : null;
              },
            });
            if (r.ok) {
              await writer.add(it.path, r.data);
              included++;
              rows.push({ path: it.path, volume: names[v], record: it.record, sha256: it.sha256, size: r.data.length, status: "Incluído" });
            } else if (r.reason === "cancelled") {
              throw new DOMException("aborted", "AbortError");
            } else {
              failed.push({ path: it.path, reason: r.reason, versionId: it.versionId });
              rows.push({ path: it.path, volume: "", record: it.record, sha256: it.sha256, size: it.size, status: FAILURE_PT[r.reason] });
            }
          }
          done++;
        }
        if (v === plan.length - 1) await writer.add(CHECKLIST_NAME, buildChecklist(rows));
        await writer.finish();
        bytes += writer.bytes;
      } catch (e) {
        status = "interrompido";
        if (!(e instanceof DOMException && e.name === "AbortError")) writeError = e instanceof Error ? e.message : String(e);
        bytes += writer?.bytes ?? 0;
        await writer?.abort();
      }
    }

    abortRef.current = null;
    await finishExport(pkg.packageId, { status, filesIncluded: included, failed, bytesWritten: bytes }).catch(() => undefined);
    setProgress((p) => (p ? { ...p, done, bytes, current: "" } : p));
    setOutcome({ status, included, failed, bytes, volumes: status === "concluido" ? names : [], error: writeError });
    if (status === "concluido") toast.success(t("financeiro.export.run.doneToast"));
    router.refresh();
  }

  const totalBytes = prepared ? prepared.files.reduce((a, f) => a + f.size, 0) : 0;
  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="space-y-8">
      <div className="flex items-start gap-2 rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <p>{t("financeiro.export.intro")}</p>
          <p>{t("financeiro.export.introCompetence")}</p>
        </div>
      </div>

      {/* 1. Selection */}
      <section aria-labelledby="fin-exp-sel" className="space-y-4 rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
        <h2 id="fin-exp-sel" className="text-base font-semibold text-foreground">
          {t("financeiro.export.selection.title")}
        </h2>
        <fieldset disabled={locked || busy !== null} className="space-y-4 disabled:opacity-70">
          <Segmented<Mode>
            label={t("financeiro.export.selection.mode")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "mes", label: t("financeiro.export.mode.mes") },
              { value: "competencias", label: t("financeiro.export.mode.competencias") },
              { value: "datas", label: t("financeiro.export.mode.datas") },
              { value: "ano", label: t("financeiro.export.mode.ano") },
            ]}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
            {mode === "mes" && (
              <FormField label={t("financeiro.export.selection.month")}>
                <input type="month" className={FIELD} value={month} onChange={(e) => setMonth(e.target.value)} />
              </FormField>
            )}
            {mode === "competencias" && (
              <>
                <FormField label={t("financeiro.export.selection.compFrom")}>
                  <input type="month" className={FIELD} value={compFrom} onChange={(e) => setCompFrom(e.target.value)} />
                </FormField>
                <FormField label={t("financeiro.export.selection.compTo")}>
                  <input type="month" className={FIELD} value={compTo} onChange={(e) => setCompTo(e.target.value)} />
                </FormField>
              </>
            )}
            {mode === "datas" && (
              <>
                <FormField label={t("financeiro.export.selection.dateFrom")}>
                  <input type="date" className={FIELD} value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                </FormField>
                <FormField label={t("financeiro.export.selection.dateTo")}>
                  <input type="date" className={FIELD} value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                </FormField>
              </>
            )}
            {mode === "ano" && (
              <FormField label={t("financeiro.export.selection.year")}>
                <select className={FIELD} value={year} onChange={(e) => setYear(e.target.value)}>
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
          </div>
          {mode === "datas" && <p className="text-sm text-muted-foreground">{t("financeiro.export.selection.datesHint")}</p>}

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-muted-foreground">{t("financeiro.export.selection.groups")}</p>
              <button type="button" className={LINK_BTN} onClick={() => setGroups(groups.length === GROUPS.length ? [] : GROUPS)}>
                {groups.length === GROUPS.length ? t("financeiro.export.selection.none") : t("financeiro.export.selection.all")}
              </button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {GROUPS.map((g) => (
                <label key={g} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm text-foreground">
                  <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={groups.includes(g)} onChange={() => toggleGroup(g)} />
                  {t(`financeiro.export.groups.${g}`)}
                </label>
              ))}
            </div>
            {!groups.length && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {t("financeiro.export.selection.groupsRequired")}
              </p>
            )}
          </div>

          <Segmented<"xlsx" | "csv">
            label={t("financeiro.export.selection.format")}
            value={format}
            onChange={setFormat}
            options={[
              { value: "xlsx", label: t("financeiro.export.format.xlsx") },
              { value: "csv", label: t("financeiro.export.format.csv") },
            ]}
          />
        </fieldset>

        {!locked && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_PRIMARY} disabled={!selectionOk || busy !== null} onClick={prepare}>
              <PackageCheck className="h-4 w-4" />
              {busy === "prepare" ? t("financeiro.export.selection.preparing") : t("financeiro.export.selection.prepare")}
            </button>
            <button type="button" className={BTN_SECONDARY} disabled={!selectionOk || busy !== null} onClick={reportsOnly}>
              <FileSpreadsheet className="h-4 w-4" />
              {busy === "reports" ? t("financeiro.export.selection.preparing") : t("financeiro.export.reportsOnly.button")}
            </button>
          </div>
        )}
        {!locked && <p className="text-sm text-muted-foreground">{t("financeiro.export.reportsOnly.hint")}</p>}
        {error && <ErrorAlert>{error}</ErrorAlert>}
      </section>

      {/* 2. Prepared package: review, then generate */}
      {prepared && (
        <section aria-labelledby="fin-exp-pkg" className="space-y-4 rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
          <div className="flex items-start gap-2">
            <FileArchive className="mt-0.5 h-5 w-5 shrink-0 text-brand-text" />
            <div className="min-w-0">
              <h2 id="fin-exp-pkg" className="break-all text-base font-semibold text-foreground">
                {prepared.fileName}
              </h2>
              <p className="text-sm text-muted-foreground">{t("financeiro.export.package.version", { version: prepared.version })}</p>
            </div>
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-lg border border-border p-3">
              <dt className="text-muted-foreground">{t("financeiro.export.package.reports")}</dt>
              <dd className="text-lg font-semibold text-foreground">{prepared.reports.length}</dd>
            </div>
            <div className="rounded-lg border border-border p-3">
              <dt className="text-muted-foreground">{t("financeiro.export.package.files")}</dt>
              <dd className="text-lg font-semibold text-foreground">
                {prepared.files.length} <span className="text-sm font-normal text-muted-foreground">({fmtBytes(totalBytes)})</span>
              </dd>
            </div>
            <div className="rounded-lg border border-border p-3">
              <dt className="text-muted-foreground">{t("financeiro.export.package.pendencies")}</dt>
              <dd className="text-lg font-semibold text-foreground">{prepared.pendenciesCount}</dd>
            </div>
          </dl>

          {prepared.pendenciesCount > 0 && <WarningNote>{t("financeiro.export.package.pendenciesNote", { count: prepared.pendenciesCount })}</WarningNote>}

          <p className="text-sm text-muted-foreground">
            {prepared.changes.previousVersion === null
              ? t("financeiro.export.package.firstVersion")
              : t("financeiro.export.package.changes", {
                  previous: prepared.changes.previousVersion,
                  added: prepared.changes.recordsAdded,
                  changed: prepared.changes.recordsChanged,
                  removed: prepared.changes.recordsRemoved,
                  filesAdded: prepared.changes.filesAdded.length,
                  filesChanged: prepared.changes.filesChanged.length,
                  filesRemoved: prepared.changes.filesRemoved.length,
                })}
          </p>

          {!progress && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
                <FormField label={t("financeiro.export.package.volume")} hint={t("financeiro.export.package.volumeHint")}>
                  <select className={FIELD} value={volumeGib} onChange={(e) => setVolumeGib(Number(e.target.value))}>
                    {VOLUME_CHOICES.map((g) => (
                      <option key={g} value={g} disabled={!disk && g * GIB > MEMORY_VOLUME_BYTES}>
                        {t("financeiro.export.package.volumeOption", { size: g.toLocaleString("pt-BR") })}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>
              {disk ? (
                <p className="text-sm text-muted-foreground">{t("financeiro.export.package.diskNote")}</p>
              ) : (
                <WarningNote>{t("financeiro.export.package.memoryNote")}</WarningNote>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={BTN_PRIMARY} onClick={generate}>
                  <Download className="h-4 w-4" />
                  {t("financeiro.export.package.generate")}
                </button>
                <button type="button" className={BTN_SECONDARY} onClick={discard}>
                  {t("financeiro.export.package.discard")}
                </button>
              </div>
            </>
          )}

          {progress && (
            <div className="space-y-2" aria-live="polite">
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className="h-full bg-brand transition-all" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-sm text-foreground">
                {t("financeiro.export.run.progress", { done: progress.done, total: progress.total, size: fmtBytes(progress.bytes) })}
                {progress.volumes > 1 && ` · ${t("financeiro.export.run.volume", { volume: progress.volume, volumes: progress.volumes })}`}
              </p>
              {running && progress.current && <p className="break-all text-sm text-muted-foreground">{progress.current}</p>}
              {running && (
                <>
                  <p className="text-sm text-muted-foreground">{t("financeiro.export.run.keepOpen")}</p>
                  <button type="button" className={BTN_SECONDARY} onClick={() => abortRef.current?.abort()}>
                    {t("financeiro.export.run.stop")}
                  </button>
                </>
              )}
            </div>
          )}

          {outcome && (
            <div className="space-y-3">
              {outcome.status === "concluido" ? (
                <div className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm text-foreground">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-text" />
                  <div className="space-y-1">
                    <p>{t("financeiro.export.run.done", { included: outcome.included, size: fmtBytes(outcome.bytes) })}</p>
                    <ul className="list-inside list-disc text-muted-foreground">
                      {outcome.volumes.map((n) => (
                        <li key={n} className="break-all">
                          {n}
                        </li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground">{t("financeiro.export.run.checklist", { name: CHECKLIST_NAME })}</p>
                  </div>
                </div>
              ) : (
                <ErrorAlert>
                  {outcome.error ? t("financeiro.export.run.writeError", { detail: outcome.error }) : t("financeiro.export.run.stopped")}
                </ErrorAlert>
              )}
              {outcome.failed.length > 0 && <FailedList failed={outcome.failed} />}
              <button type="button" className={BTN_SECONDARY} onClick={startNew}>
                {t("financeiro.export.run.again")}
              </button>
            </div>
          )}
        </section>
      )}

      {/* 3. History */}
      <section aria-labelledby="fin-exp-hist" className="space-y-3">
        <h2 id="fin-exp-hist" className="flex items-center gap-2 text-base font-semibold text-foreground">
          <History className="h-4 w-4" />
          {t("financeiro.export.history.title")}
        </h2>
        {history.length === 0 ? (
          <EmptyState>{t("financeiro.export.history.empty")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {history.map((h) => (
              <HistoryItem key={h.id} h={h} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function FailedList({ failed }: { failed: { path: string; reason: string; versionId?: number }[] }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        {t("financeiro.export.failed.title", { count: failed.length })}
      </p>
      <p className="text-sm text-muted-foreground">{t("financeiro.export.failed.hint")}</p>
      <ul className="space-y-1 text-sm">
        {failed.map((f) => (
          <li key={f.path} className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="min-w-0 break-all text-foreground">
              {f.path} <span className="text-muted-foreground">· {t(`financeiro.export.failed.reason.${f.reason}`, { defaultValue: f.reason })}</span>
            </span>
            {f.versionId && (
              // A plain <a>: nothing prefetches a download that records an audit entry.
              <a href={`/api/admin/financeiro/documentos/${f.versionId}?modo=baixar`} className={LINK_BTN}>
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {t("financeiro.export.failed.download")}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function HistoryItem({ h }: { h: ExportPackageView }) {
  const { t } = useTranslation();
  const tone = h.status === "concluido" ? "ok" : h.status === "interrompido" ? "faded" : "attention";
  const c = h.changes;
  return (
    <li className="space-y-2 rounded-xl border border-border bg-surface-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 break-all font-medium text-foreground">{h.fileName}</p>
        <ToneBadge tone={tone}>
          {h.status === "concluido" ? <CheckCircle2 className="h-3.5 w-3.5" /> : h.status === "interrompido" ? <XCircle className="h-3.5 w-3.5" /> : null}
          {t(`financeiro.export.status.${h.status}`)}
        </ToneBadge>
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        <div className="flex gap-1">
          <dt className="text-muted-foreground">{t("financeiro.export.history.period")}:</dt>
          <dd className="text-foreground">{periodLabel(t, h)}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-muted-foreground">{t("financeiro.export.history.generated")}:</dt>
          <dd className="text-foreground">
            {formatDateTimeBR(h.createdAt)} · {h.createdBy}
          </dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-muted-foreground">{t("financeiro.export.history.groups")}:</dt>
          <dd className="text-foreground">
            {h.groups.join(", ")} · {h.format.toUpperCase()}
          </dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-muted-foreground">{t("financeiro.export.history.files")}:</dt>
          <dd className="text-foreground">
            {h.filesIncluded ?? EM_DASH} / {h.filesExpected}
            {h.bytesWritten ? ` · ${fmtBytes(h.bytesWritten)}` : ""}
          </dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-muted-foreground">{t("financeiro.export.history.pendencies")}:</dt>
          <dd className="text-foreground">{h.pendenciesCount}</dd>
        </div>
      </dl>
      <p className="text-sm text-muted-foreground">
        {c.previousVersion === null
          ? t("financeiro.export.package.firstVersion")
          : t("financeiro.export.package.changes", {
              previous: c.previousVersion,
              added: c.recordsAdded,
              changed: c.recordsChanged,
              removed: c.recordsRemoved,
              filesAdded: c.filesAdded,
              filesChanged: c.filesChanged,
              filesRemoved: c.filesRemoved,
            })}
      </p>
      {h.filesFailed.length > 0 && <FailedList failed={h.filesFailed} />}
    </li>
  );
}
