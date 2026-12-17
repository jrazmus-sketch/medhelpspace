"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, FileUp, MinusCircle, XCircle } from "lucide-react";
import { importPagbankFile, previewPagbankFile, reviewDivergence, type PagbankPreview } from "@/actions/financeiro-pagbank";
import { formatDateTimeBR } from "@/lib/br-date";
import { formatCents } from "@/lib/financeiro/rules";
import type { PagbankView } from "@/lib/financeiro/queries-etapa5";
import type { Divergence } from "@/lib/financeiro/reconcile";
import { EM_DASH, fmtDate, fmtMonth } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, LINK_BTN, ReasonDialog, Segmented, ToneBadge, WarningNote, errorText } from "../_components/ui";

type ExtractChoice = "auto" | "transacional" | "financeiro";
const short = (s: string | null) => (s ? (s.length > 14 ? `${s.slice(0, 12)}…` : s) : EM_DASH);
const cents = (c: number | null) => (c === null ? EM_DASH : formatCents(c));

export function PagbankClient({ view, today }: { view: PagbankView; today: string }) {
  const { t } = useTranslation();
  const anySimulated = view.imports.some((i) => i.simulated);
  return (
    <div className="space-y-8">
      <p className="text-sm text-muted-foreground">{t("financeiro.pagbank.intro")}</p>
      <WarningNote>{t("financeiro.pagbank.layoutNote")}</WarningNote>
      {anySimulated && <WarningNote>{t("financeiro.pagbank.simulatedNote")}</WarningNote>}
      <ImportCard today={today} />
      <Months view={view} />
      <Divergences items={view.divergences} />
      <History view={view} />
    </div>
  );
}

function ImportCard({ today }: { today: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [extract, setExtract] = useState<ExtractChoice>("auto");
  const [preview, setPreview] = useState<PagbankPreview | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function read(f: { name: string; text: string }, ex: ExtractChoice) {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const r = await previewPagbankFile(f.text, f.name, ex === "auto" ? null : ex);
      if (!r.ok) {
        setError(errorText(t, r.error) + ("line" in r && r.line ? ` (${t("financeiro.pagbank.line", { n: r.line })})` : ""));
        return;
      }
      setPreview(r);
      setFrom(r.firstDay ?? "");
      setTo(r.lastDay ?? "");
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 20 * 1024 * 1024) {
      setError(errorText(t, "pagbank_too_large"));
      return;
    }
    const loaded = { name: f.name, text: await f.text() };
    setFile(loaded);
    await read(loaded, extract);
  }

  async function submit() {
    if (!file || !preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await importPagbankFile({ text: file.text, fileName: file.name, extract: preview.extract, from, to });
      if (!r.ok) {
        setError(errorText(t, r.error));
        return;
      }
      toast.success(t("financeiro.pagbank.imported", { new: r.new, updated: r.updated, unchanged: r.unchanged }));
      setFile(null);
      setPreview(null);
      if (input.current) input.current.value = "";
      router.refresh();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  const periodOk = !!from && !!to && from <= to && to <= today && (!preview?.firstDay || (from <= preview.firstDay && to >= preview.lastDay!));

  return (
    <section aria-labelledby="fin-pb-import" className="space-y-4 rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
      <h2 id="fin-pb-import" className="text-base font-semibold text-foreground">
        {t("financeiro.pagbank.importTitle")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("financeiro.pagbank.importHint")}</p>
      <Segmented<ExtractChoice>
        label={t("financeiro.pagbank.extract")}
        value={extract}
        onChange={(v) => {
          setExtract(v);
          if (file) void read(file, v);
        }}
        options={[
          { value: "auto", label: t("financeiro.pagbank.extractAuto") },
          { value: "transacional", label: t("financeiro.pagbank.extracts.transacional") },
          { value: "financeiro", label: t("financeiro.pagbank.extracts.financeiro") },
        ]}
      />
      <FormField label={t("financeiro.pagbank.file")} hint={t("financeiro.pagbank.fileHint")}>
        <input ref={input} type="file" accept=".json,.csv,.txt,application/json,text/csv,text/plain" onChange={onFile} disabled={busy} className={`${FIELD} file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-sm`} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
      {preview && (
        <div className="space-y-4">
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={t("financeiro.pagbank.extract")} value={t(`financeiro.pagbank.extracts.${preview.extract}`)} />
            <Stat label={t("financeiro.pagbank.lines")} value={t("financeiro.pagbank.linesValue", { read: preview.rowsRead, movements: preview.movements })} />
            <Stat label={t("financeiro.pagbank.matched")} value={t("financeiro.pagbank.matchedValue", { matched: preview.matched, total: preview.movements })} />
            <Stat label={t("financeiro.pagbank.days")} value={preview.firstDay ? `${fmtDate(preview.firstDay)} – ${fmtDate(preview.lastDay)}` : EM_DASH} />
          </dl>
          {preview.simulated && <WarningNote>{t("financeiro.pagbank.simulatedFile")}</WarningNote>}
          {preview.ignored.length > 0 && (
            <ul className="space-y-1 text-sm text-muted-foreground">
              {preview.ignored.map((i) => (
                <li key={i.code}>{t(`financeiro.pagbank.ignored.${i.code}`, { count: i.count })}</li>
              ))}
            </ul>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={t("financeiro.pagbank.periodFrom")} required>
              <input type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} className={FIELD} />
            </FormField>
            <FormField label={t("financeiro.pagbank.periodTo")} required>
              <input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} className={FIELD} />
            </FormField>
          </div>
          <p className="text-sm text-muted-foreground">{t("financeiro.pagbank.periodHint")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_PRIMARY} disabled={busy || !periodOk || preview.movements === 0} onClick={submit}>
              <FileUp className="h-4 w-4" />
              {t("financeiro.pagbank.import")}
            </button>
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={busy}
              onClick={() => {
                setFile(null);
                setPreview(null);
                setError(null);
                if (input.current) input.current.value = "";
              }}
            >
              {t("financeiro.pagbank.cancel")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-medium text-foreground">{value}</dd>
    </div>
  );
}

function Months({ view }: { view: PagbankView }) {
  const { t } = useTranslation();
  const Yes = ({ ok }: { ok: boolean }) =>
    ok ? <CheckCircle2 aria-label={t("financeiro.pagbank.yes")} className="h-4 w-4 text-brand-text" /> : <XCircle aria-label={t("financeiro.pagbank.no")} className="h-4 w-4 text-muted-foreground" />;
  return (
    <section aria-labelledby="fin-pb-months" className="space-y-3">
      <h2 id="fin-pb-months" className="text-base font-semibold text-foreground">
        {t("financeiro.pagbank.monthsTitle")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("financeiro.pagbank.monthsHint")}</p>
      {view.months.length === 0 ? (
        <EmptyState>{t("financeiro.closing.noOpening")}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-surface-2 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">{t("financeiro.pagbank.month")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("financeiro.pagbank.sales")}</th>
                <th className="px-3 py-2 font-medium">{t("financeiro.pagbank.extracts.transacional")}</th>
                <th className="px-3 py-2 font-medium">{t("financeiro.pagbank.extracts.financeiro")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("financeiro.pagbank.openDivergences")}</th>
              </tr>
            </thead>
            <tbody>
              {view.months.map((m) => (
                <tr key={m.month} className="border-t border-border">
                  <td className="px-3 py-2 font-medium text-foreground">{fmtMonth(m.month)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{m.sales}</td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Yes ok={m.covered} />
                      {m.covered ? t("financeiro.pagbank.covered") : m.sales ? t("financeiro.pagbank.notCovered") : t("financeiro.pagbank.noSales")}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Yes ok={m.financial} />
                      {m.financial ? t("financeiro.pagbank.imported_") : t("financeiro.pagbank.notImported")}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{m.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Divergences({ items }: { items: Divergence[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [show, setShow] = useState<"abertas" | "todas">("abertas");
  const [reviewing, setReviewing] = useState<Divergence | null>(null);
  const open = items.filter((d) => d.reviewedNote === null);
  const list = useMemo(() => (show === "abertas" ? items.filter((d) => d.reviewedNote === null) : items), [items, show]);
  return (
    <section aria-labelledby="fin-pb-div" className="space-y-3">
      <h2 id="fin-pb-div" className="text-base font-semibold text-foreground">
        {t("financeiro.pagbank.divergencesTitle")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("financeiro.pagbank.divergencesHint")}</p>
      <Segmented<"abertas" | "todas">
        label={t("financeiro.pagbank.show")}
        value={show}
        onChange={setShow}
        options={[
          { value: "abertas", label: t("financeiro.pagbank.showOpen"), count: open.length },
          { value: "todas", label: t("financeiro.pagbank.showAll"), count: items.length },
        ]}
      />
      {list.length === 0 ? (
        <EmptyState>{t("financeiro.pagbank.noDivergences")}</EmptyState>
      ) : (
        <ul className="space-y-2">
          {list.map((d) => (
            <li key={d.key} className="space-y-2 rounded-xl border border-border bg-surface-1 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">{t(`financeiro.pagbank.kind.${d.kind}`)}</span>
                {d.reviewedNote === null ? (
                  <ToneBadge tone="attention">{t("financeiro.pagbank.open")}</ToneBadge>
                ) : (
                  <ToneBadge tone="ok">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t("financeiro.pagbank.checked")}
                  </ToneBadge>
                )}
              </div>
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <Field label={t("financeiro.pagbank.month")} value={fmtMonth(d.month)} />
                <Field label={t("financeiro.pagbank.transaction")} value={short(d.transactionCode)} title={d.transactionCode ?? undefined} />
                <Field label={t("financeiro.pagbank.sale")} value={d.saleKey ? `${t(`financeiro.pagbank.product.${d.saleKey.split(":")[0]}`)} · ${short(d.saleKey.split(":")[1])}` : EM_DASH} title={d.saleKey ?? undefined} />
                <Field label={t("financeiro.pagbank.amounts")} value={`${cents(d.expectedCents)} / ${cents(d.foundCents)}`} />
              </dl>
              {d.reviewedNote !== null && <p className="text-sm text-muted-foreground">{t("financeiro.pagbank.noteShown", { note: d.reviewedNote })}</p>}
              <button type="button" className={LINK_BTN} onClick={() => setReviewing(d)}>
                {d.reviewedNote === null ? (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    {t("financeiro.pagbank.markChecked")}
                  </>
                ) : (
                  <>
                    <MinusCircle className="h-4 w-4" />
                    {t("financeiro.pagbank.editNote")}
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {reviewing && (
        <ReasonDialog
          title={t("financeiro.pagbank.reviewTitle")}
          subtitle={`${t(`financeiro.pagbank.kind.${reviewing.kind}`)} · ${fmtMonth(reviewing.month)}`}
          description={t("financeiro.pagbank.reviewHint")}
          label={t("financeiro.pagbank.note")}
          confirmLabel={t("financeiro.pagbank.saveNote")}
          onConfirm={(note) => reviewDivergence(reviewing.key, note)}
          onClose={() => setReviewing(null)}
          onDone={() => {
            setReviewing(null);
            toast.success(t("financeiro.pagbank.noteSaved"));
            router.refresh();
          }}
        />
      )}
    </section>
  );
}

function Field({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-foreground" title={title}>
        {value}
      </dd>
    </div>
  );
}

function History({ view }: { view: PagbankView }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="fin-pb-hist" className="space-y-3">
      <h2 id="fin-pb-hist" className="text-base font-semibold text-foreground">
        {t("financeiro.pagbank.historyTitle")}
      </h2>
      {view.imports.length === 0 ? (
        <EmptyState>{t("financeiro.pagbank.noImports")}</EmptyState>
      ) : (
        <ul className="space-y-2">
          {view.imports.map((i) => (
            <li key={i.id} className="space-y-1 rounded-xl border border-border bg-surface-1 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium text-foreground" title={i.fileName}>
                  {i.fileName}
                </span>
                <span className="flex flex-wrap gap-1.5">
                  <ToneBadge tone="neutral">{t(`financeiro.pagbank.extracts.${i.extract}`)}</ToneBadge>
                  {i.simulated && <ToneBadge tone="attention">{t("financeiro.pagbank.simulated")}</ToneBadge>}
                </span>
              </div>
              <p className="text-muted-foreground">
                {t("financeiro.pagbank.historyPeriod", { from: fmtDate(i.from), to: fmtDate(i.to) })} ·{" "}
                {t("financeiro.pagbank.historyCounts", { read: i.read, new: i.new, updated: i.updated, unchanged: i.unchanged, ignored: i.ignored })}
              </p>
              <p className="text-muted-foreground">{t("financeiro.pagbank.historyBy", { at: formatDateTimeBR(i.at), by: i.by })}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
