"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { ArrowLeft, CheckCircle2, Circle, Lock, LockOpen, MinusCircle } from "lucide-react";
import { closeMonth, closeYear, confirmClosingStep, reopenMonth, reopenYear, saveClosingBank } from "@/actions/financeiro-fechamento";
import { formatDateTimeBR } from "@/lib/br-date";
import { formatCents } from "@/lib/financeiro/rules";
import type { ClosingStep, MonthClosingView, YearClosingView } from "@/lib/financeiro/etapa5-types";
import type { ClosingListView } from "@/lib/financeiro/queries-etapa5";
import { EM_DASH, centsToInput, fmtMonth, parseSignedBRLToCents } from "../_components/format";
import { IndicatorCard, ReasonList } from "../_components/indicator-card";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, LINK_BTN, ReasonDialog, ToneBadge, WarningNote, errorText } from "../_components/ui";

const BASE = "/admin/financeiro/fechamento";

export function FechamentoClient({ list, month, year }: { list: ClosingListView; month: MonthClosingView | null; year: YearClosingView | null }) {
  if (month) return <MonthDetail m={month} />;
  if (year) return <YearDetail y={year} />;
  return <ClosingList list={list} />;
}

function StatusBadge({ status }: { status: "aberto" | "fechado" }) {
  const { t } = useTranslation();
  return (
    <ToneBadge tone={status === "fechado" ? "ok" : "neutral"}>
      {status === "fechado" ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
      {t(`financeiro.closing.status.${status}`)}
    </ToneBadge>
  );
}

function ClosingList({ list }: { list: ClosingListView }) {
  const { t } = useTranslation();
  if (!list.openingDay) return <WarningNote>{t("financeiro.closing.noOpening")}</WarningNote>;
  return (
    <div className="space-y-8">
      <p className="text-sm text-muted-foreground">{t("financeiro.closing.intro")}</p>
      <section aria-labelledby="fin-close-months" className="space-y-3">
        <h2 id="fin-close-months" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.monthsTitle")}
        </h2>
        {list.months.length === 0 ? (
          <EmptyState>{t("financeiro.closing.noMonths")}</EmptyState>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {list.months.map((m) => (
              <li key={m.month}>
                <Link href={`${BASE}?mes=${m.month}`} className="flex min-h-11 flex-col gap-1.5 rounded-xl border border-border bg-surface-1 p-4 transition-colors hover:bg-accent">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{fmtMonth(m.month)}</span>
                    <StatusBadge status={m.status} />
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {t("financeiro.closing.financial")}: {m.financialDone ? t("financeiro.closing.done") : t("financeiro.closing.pendingShort")}
                    {" · "}
                    {t("financeiro.closing.tax")}: {m.taxDone ? t("financeiro.closing.done") : t("financeiro.closing.pendingShort")}
                  </span>
                  {m.pending > 0 && <span className="text-xs text-muted-foreground">{t("financeiro.closing.pendingSteps", { count: m.pending })}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="fin-close-years" className="space-y-3">
        <h2 id="fin-close-years" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.yearsTitle")}
        </h2>
        {list.years.length === 0 ? (
          <EmptyState>{t("financeiro.closing.noYears")}</EmptyState>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {list.years.map((y) => (
              <li key={y.year}>
                <Link href={`${BASE}?ano=${y.year}`} className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-border bg-surface-1 p-4 transition-colors hover:bg-accent">
                  <span className="font-medium text-foreground">{y.year}</span>
                  <StatusBadge status={y.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function StepIcon({ s }: { s: ClosingStep }) {
  if (s.state === "concluida") return <CheckCircle2 className="h-5 w-5 shrink-0 text-brand-text" aria-hidden="true" />;
  if (s.state === "nao_aplicavel") return <MinusCircle className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  return <Circle className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

function StepItem({ s, month, closed, onChanged }: { s: ClosingStep; month: string; closed: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  async function toggle() {
    setBusy(true);
    try {
      const r = await confirmClosingStep(month, s.n, !s.confirmed);
      if (!r.ok) toast.error(errorText(t, r.error));
      else onChanged();
    } catch {
      toast.error(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex gap-3 rounded-lg border border-border p-3">
      <StepIcon s={s} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium text-foreground">
            {s.n}. {t(`financeiro.closing.steps.${s.n}.title`)}
          </p>
          <span className="text-xs text-muted-foreground">{t(`financeiro.closing.stepState.${s.state}`)}</span>
        </div>
        <p className="text-sm text-muted-foreground">{t(`financeiro.closing.steps.${s.n}.when`)}</p>
        <ReasonList reasons={s.reasons.filter((r) => r.code !== "aguardando_confirmacao")} />
        <div className="flex flex-wrap items-center gap-x-4">
          {s.state === "pendente" && (
            <Link href={s.href} className={LINK_BTN}>
              {t("financeiro.closing.openRecords")}
            </Link>
          )}
          {s.needsConfirmation && (
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground">
              <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={s.confirmed} disabled={closed || busy} onChange={toggle} />
              {t(`financeiro.closing.steps.${s.n}.confirm`)}
              {s.confirmed && s.confirmedBy && <span className="text-xs text-muted-foreground">({s.confirmedBy})</span>}
            </label>
          )}
        </div>
      </div>
    </li>
  );
}

function MonthDetail({ m }: { m: MonthClosingView }) {
  const { t } = useTranslation();
  const router = useRouter();
  const closed = m.status === "fechado";
  const [bank, setBank] = useState(m.bankBalanceCents === null ? "" : centsToInput(m.bankBalanceCents));
  const [bankDay, setBankDay] = useState(m.bankBalanceDay ?? "");
  const [notes, setNotes] = useState(m.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reopen, setReopen] = useState(false);
  const refresh = () => router.refresh();

  const financial = m.steps.filter((s) => s.n <= 7);
  const tax = m.steps.filter((s) => s.n >= 8 && s.n <= 11);
  const exportStep = m.steps.find((s) => s.n === 12)!;
  const doneCount = m.steps.filter((s) => s.state !== "pendente").length;

  async function saveBank() {
    setError(null);
    const cents = bank.trim() ? parseSignedBRLToCents(bank) : null;
    if (bank.trim() && cents === null) {
      setError(errorText(t, "amount_invalid"));
      return;
    }
    setBusy(true);
    try {
      const r = await saveClosingBank(m.month, { cents, day: cents === null ? null : bankDay || null, notes: notes || null });
      if (!r.ok) setError(errorText(t, r.error));
      else {
        toast.success(t("financeiro.closing.bankSaved"));
        refresh();
      }
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    setError(null);
    setBusy(true);
    try {
      const r = await closeMonth(m.month);
      if (!r.ok) setError(errorText(t, r.error));
      else {
        toast.success(t("financeiro.closing.closedToast"));
        refresh();
      }
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  const diff = m.bankBalanceCents !== null && m.computedBalance.cents !== null ? m.bankBalanceCents - m.computedBalance.cents : null;

  return (
    <div className="space-y-6">
      <Link href={BASE} className={LINK_BTN}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t("financeiro.closing.back")}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-foreground">{t("financeiro.closing.monthTitle", { month: fmtMonth(m.month) })}</h2>
        <StatusBadge status={m.status} />
      </div>
      <p className="text-sm text-muted-foreground">
        {t("financeiro.closing.progress", { done: doneCount, total: m.steps.length })}
        {closed && m.closedAt && ` · ${t("financeiro.closing.closedAt", { at: formatDateTimeBR(m.closedAt) })}`}
      </p>
      {closed && <WarningNote>{t("financeiro.closing.closedNote")}</WarningNote>}

      <section aria-labelledby="fin-close-fin" className="space-y-3">
        <h3 id="fin-close-fin" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.financialTitle")}
        </h3>
        <ol className="space-y-2">
          {financial.map((s) => (
            <StepItem key={s.n} s={s} month={m.month} closed={closed} onChanged={refresh} />
          ))}
        </ol>
      </section>

      <section aria-labelledby="fin-close-tax" className="space-y-3">
        <h3 id="fin-close-tax" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.taxTitle")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("financeiro.closing.taxHint")}</p>
        <ol className="space-y-2">
          {tax.map((s) => (
            <StepItem key={s.n} s={s} month={m.month} closed={closed} onChanged={refresh} />
          ))}
        </ol>
      </section>

      <section aria-labelledby="fin-close-exp" className="space-y-3">
        <h3 id="fin-close-exp" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.exportTitle")}
        </h3>
        <ol>
          <StepItem s={exportStep} month={m.month} closed={closed} onChanged={refresh} />
        </ol>
      </section>

      <section aria-labelledby="fin-close-bank" className="space-y-3 rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
        <h3 id="fin-close-bank" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.bankTitle")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("financeiro.closing.bankHint")}</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
          <FormField label={t("financeiro.closing.bankAmount")}>
            <input className={FIELD} inputMode="decimal" value={bank} disabled={closed} onChange={(e) => setBank(e.target.value)} placeholder="0,00" />
          </FormField>
          <FormField label={t("financeiro.closing.bankDay")}>
            <input type="date" className={FIELD} value={bankDay} disabled={closed} onChange={(e) => setBankDay(e.target.value)} />
          </FormField>
        </div>
        <dl className="grid gap-1 text-sm sm:grid-cols-2">
          <div className="flex gap-1">
            <dt className="text-muted-foreground">{t("financeiro.closing.computed")}:</dt>
            <dd className="text-foreground">{m.computedBalance.cents === null ? EM_DASH : formatCents(m.computedBalance.cents)}</dd>
          </div>
          {diff !== null && (
            <div className="flex gap-1">
              <dt className="text-muted-foreground">{t("financeiro.closing.difference")}:</dt>
              <dd className={diff === 0 ? "text-foreground" : "font-medium text-destructive"}>{formatCents(diff)}</dd>
            </div>
          )}
        </dl>
        <ReasonList reasons={m.computedBalance.reasons} />
        <FormField label={t("financeiro.closing.notes")}>
          <textarea className={`${FIELD} min-h-20`} value={notes} disabled={closed} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </FormField>
        {!closed && (
          <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={saveBank}>
            {t("financeiro.closing.saveBank")}
          </button>
        )}
      </section>

      {error && <ErrorAlert>{error}</ErrorAlert>}

      <div className="flex flex-wrap gap-2">
        {!closed ? (
          <>
            <button type="button" className={BTN_PRIMARY} disabled={busy || !m.financialDone} onClick={close}>
              <Lock className="h-4 w-4" />
              {t("financeiro.closing.closeMonth")}
            </button>
            {!m.financialDone && <p className="w-full text-sm text-muted-foreground">{t("financeiro.closing.closeBlocked")}</p>}
          </>
        ) : (
          <button type="button" className={BTN_SECONDARY} onClick={() => setReopen(true)}>
            <LockOpen className="h-4 w-4" />
            {t("financeiro.closing.reopen")}
          </button>
        )}
      </div>

      <History events={m.events} />

      {reopen && (
        <ReasonDialog
          title={t("financeiro.closing.reopenTitle", { month: fmtMonth(m.month) })}
          description={t("financeiro.closing.reopenHint")}
          label={t("financeiro.closing.reason")}
          confirmLabel={t("financeiro.closing.reopen")}
          onConfirm={(reason) => reopenMonth(m.month, reason)}
          onClose={() => setReopen(false)}
          onDone={() => {
            setReopen(false);
            toast.success(t("financeiro.closing.reopenedToast"));
            refresh();
          }}
        />
      )}
    </div>
  );
}

function History({ events }: { events: MonthClosingView["events"] }) {
  const { t } = useTranslation();
  if (!events.length) return null;
  return (
    <section aria-labelledby="fin-close-hist" className="space-y-2">
      <h3 id="fin-close-hist" className="text-base font-semibold text-foreground">
        {t("financeiro.closing.historyTitle")}
      </h3>
      <ul className="space-y-1 text-sm">
        {events.map((e, i) => (
          <li key={i} className="text-foreground">
            {formatDateTimeBR(e.at)} · {t(`financeiro.closing.event.${e.action}`)} · {e.by}
            {e.reason && <span className="text-muted-foreground"> — {e.reason}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function YearDetail({ y }: { y: YearClosingView }) {
  const { t } = useTranslation();
  const router = useRouter();
  const closed = y.status === "fechado";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reopen, setReopen] = useState(false);

  async function close() {
    setError(null);
    setBusy(true);
    try {
      const r = await closeYear(y.year);
      if (!r.ok) setError(errorText(t, r.error));
      else {
        toast.success(t("financeiro.closing.yearClosedToast"));
        router.refresh();
      }
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Link href={BASE} className={LINK_BTN}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t("financeiro.closing.back")}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-foreground">{t("financeiro.closing.yearTitle", { year: y.year })}</h2>
        <StatusBadge status={y.status} />
      </div>
      <p className="text-sm text-muted-foreground">{t("financeiro.closing.yearIntro")}</p>

      <section aria-labelledby="fin-year-months" className="space-y-2">
        <h3 id="fin-year-months" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.yearMonths")}
        </h3>
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          {y.months.map((m) => (
            <li key={m.month}>
              {m.status === "fora" ? (
                <span className="flex min-h-11 flex-col justify-center rounded-lg border border-dashed border-border px-2 py-1 text-sm text-muted-foreground">
                  {fmtMonth(m.month)}
                  <span className="text-xs">{t("financeiro.closing.status.fora")}</span>
                </span>
              ) : (
                <Link href={`${BASE}?mes=${m.month}`} className="flex min-h-11 flex-col justify-center rounded-lg border border-border px-2 py-1 text-sm text-foreground hover:bg-accent">
                  {fmtMonth(m.month)}
                  <span className="text-xs text-muted-foreground">{t(`financeiro.closing.status.${m.status}`)}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      </section>

      <ul className="space-y-1 text-sm">
        <li className="flex items-center gap-2">
          {y.allMonthsClosed ? <CheckCircle2 className="h-4 w-4 text-brand-text" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
          {t("financeiro.closing.yearAllMonths")}
        </li>
        <li className="flex items-center gap-2">
          {y.defisAttached ? <CheckCircle2 className="h-4 w-4 text-brand-text" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
          {t("financeiro.closing.yearDefis")}
          {!y.defisAttached && (
            <Link href="/admin/financeiro/tributos" className={LINK_BTN}>
              {t("financeiro.closing.openRecords")}
            </Link>
          )}
        </li>
      </ul>

      <section aria-labelledby="fin-year-summary" className="space-y-3">
        <h3 id="fin-year-summary" className="text-base font-semibold text-foreground">
          {t("financeiro.closing.yearSummary")}
        </h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {y.summary.map((ind) => (
            <IndicatorCard key={ind.key} ind={ind} />
          ))}
        </div>
      </section>

      {error && <ErrorAlert>{error}</ErrorAlert>}
      <div className="flex flex-wrap gap-2">
        {!closed ? (
          <button type="button" className={BTN_PRIMARY} disabled={busy || !y.allMonthsClosed || !y.defisAttached} onClick={close}>
            <Lock className="h-4 w-4" />
            {t("financeiro.closing.closeYear")}
          </button>
        ) : (
          <button type="button" className={BTN_SECONDARY} onClick={() => setReopen(true)}>
            <LockOpen className="h-4 w-4" />
            {t("financeiro.closing.reopen")}
          </button>
        )}
      </div>
      {closed && y.closedAt && <p className="text-sm text-muted-foreground">{t("financeiro.closing.closedAt", { at: formatDateTimeBR(y.closedAt) })}</p>}
      <History events={y.events} />
      {reopen && (
        <ReasonDialog
          title={t("financeiro.closing.reopenYearTitle", { year: y.year })}
          description={t("financeiro.closing.reopenHint")}
          label={t("financeiro.closing.reason")}
          confirmLabel={t("financeiro.closing.reopen")}
          onConfirm={(reason) => reopenYear(y.year, reason)}
          onClose={() => setReopen(false)}
          onDone={() => {
            setReopen(false);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

