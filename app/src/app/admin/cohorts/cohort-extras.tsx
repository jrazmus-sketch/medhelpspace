"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  deleteCohortPermanently,
  restoreArchivedCohort,
  getCohortDeleteCheck,
  updateCohortFunnelLabel,
  updateFunnelSettings,
} from "@/actions/cohort-admin";

// Turmas screen, the parts added for admin autonomy (Karina 2026-11-25):
//   • FunnelSettingsCard — default turma + the coupons the free funnels offer;
//   • CohortFunnelLabel  — the "quando" text a turma shows in the funnels;
//   • DeleteCohortButton — permanent deletion, refused with every reason while anything depends
//     on the turma (the database decides: admin_delete_cohort).

const inputCls =
  "w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50";

export type FunnelSettings = {
  defaultCohort: string;
  welcomeCoupon: string;
  recoveryCoupon: string;
  undecidedCoupon: string;
  /** null while the setting does not exist: the field is not shown and nothing is written. */
  flashcardsCoupon: string | null;
};

export function FunnelSettingsCard({
  settings,
  cohorts,
  coupons,
  resolvedDefault,
}: {
  settings: FunnelSettings;
  /** Active turmas. */
  cohorts: { slug: string; name: string }[];
  /** Active coupons; `allTurmas` = valid for every turma. */
  coupons: { code: string; label: string; allTurmas: boolean }[];
  /** The default turma actually in use (differs from the saved one when that one is inactive). */
  resolvedDefault: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [state, setState] = useState<FunnelSettings>(settings);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const dirty = (Object.keys(state) as (keyof FunnelSettings)[]).some((k) => state[k] !== settings[k]);
  const savedIsInactive = !cohorts.some((c) => c.slug === settings.defaultCohort);

  function save() {
    setMsg(null);
    startTransition(async () => {
      const res = await updateFunnelSettings(state);
      if (res.ok) {
        setMsg({ ok: true, text: t("cohorts.funnel.saved") });
        router.refresh();
      } else {
        setMsg({ ok: false, text: t(`cohorts.funnel.errors.${res.error}`) });
      }
    });
  }

  const couponSelect = (key: "welcomeCoupon" | "recoveryCoupon" | "undecidedCoupon" | "flashcardsCoupon", onlyAllTurmas = false) => {
    const options = coupons.filter((c) => !onlyAllTurmas || c.allTurmas);
    // Keep a saved code selectable even when it is no longer in the list (inactive coupon).
    const missing = state[key] && !options.some((c) => c.code === state[key]);
    return (
      <select
        value={state[key] ?? ""}
        onChange={(e) => setState((s) => ({ ...s, [key]: e.target.value }))}
        className={inputCls}
      >
        <option value="">{t("cohorts.funnel.noCoupon")}</option>
        {missing && <option value={state[key] ?? ""}>{`${state[key]} — ${t("cohorts.funnel.couponInactive")}`}</option>}
        {options.map((c) => (
          <option key={c.code} value={c.code}>
            {c.label}
          </option>
        ))}
      </select>
    );
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{t("cohorts.funnel.title")}</CardTitle>
        <p className="text-xs text-muted-foreground">{t("cohorts.funnel.intro")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">{t("cohorts.funnel.defaultCohort")}</span>
            <select
              value={state.defaultCohort}
              onChange={(e) => setState((s) => ({ ...s, defaultCohort: e.target.value }))}
              className={inputCls}
            >
              {savedIsInactive && <option value={state.defaultCohort}>{state.defaultCohort}</option>}
              {cohorts.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
            <span className="block text-[11px] text-muted-foreground">{t("cohorts.funnel.defaultCohortHint")}</span>
            {savedIsInactive && (
              <span className="block text-[11px] text-amber-600 dark:text-amber-400">
                {t("cohorts.funnel.defaultInactive", {
                  name: cohorts.find((c) => c.slug === resolvedDefault)?.name ?? resolvedDefault,
                })}
              </span>
            )}
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">{t("cohorts.funnel.welcomeCoupon")}</span>
            {couponSelect("welcomeCoupon")}
            <span className="block text-[11px] text-muted-foreground">{t("cohorts.funnel.couponHint")}</span>
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">{t("cohorts.funnel.recoveryCoupon")}</span>
            {couponSelect("recoveryCoupon")}
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">{t("cohorts.funnel.undecidedCoupon")}</span>
            {couponSelect("undecidedCoupon", true)}
            <span className="block text-[11px] text-muted-foreground">{t("cohorts.funnel.undecidedHint")}</span>
          </label>
          {state.flashcardsCoupon != null && (
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">{t("cohorts.funnel.flashcardsCoupon")}</span>
              {couponSelect("flashcardsCoupon")}
              <span className="block text-[11px] text-muted-foreground">{t("cohorts.funnel.flashcardsHint")}</span>
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={save}
            disabled={!dirty || isPending}
            className="min-h-11 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-50 sm:min-h-0"
          >
            {isPending ? t("common.loading") : t("common.save")}
          </button>
          {msg && (
            <p className={`text-xs ${msg.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}`}>{msg.text}</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function CohortFunnelLabel({
  cohortId,
  value,
  derived,
}: {
  cohortId: number;
  value: string | null;
  /** What the funnels show when the field is empty. */
  derived: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [text, setText] = useState(value ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();
  const dirty = text.trim() !== (value ?? "");

  function save() {
    setMsg(null);
    startTransition(async () => {
      const res = await updateCohortFunnelLabel(cohortId, text);
      if (res.ok) {
        setMsg({ ok: true, text: t("cohorts.funnel.saved") });
        router.refresh();
      } else {
        setMsg({ ok: false, text: t(`cohorts.funnel.errors.${res.error}`) });
      }
    });
  }

  return (
    <div className="space-y-1 border-t border-border pt-3">
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">{t("cohorts.funnel.whenLabel")}</span>
        <div className="flex gap-2">
          <input
            value={text}
            maxLength={60}
            onChange={(e) => setText(e.target.value)}
            placeholder={derived}
            className={inputCls}
          />
          <button
            onClick={save}
            disabled={!dirty || isPending}
            className="shrink-0 rounded-lg border border-border px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:border-brand/40 hover:text-foreground disabled:opacity-50"
          >
            {isPending ? t("common.loading") : t("common.save")}
          </button>
        </div>
      </label>
      <p className="text-[11px] text-muted-foreground">
        {t("cohorts.funnel.whenLabelHint", { derived: derived || "—" })}
      </p>
      {msg && <p className={`text-xs ${msg.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}`}>{msg.text}</p>}
    </div>
  );
}

type Blocker = { reason: string; n: number; kind: "blocking" | "historical" };

export function DeleteCohortButton({ cohortId, name }: { cohortId: number; name: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [blockers, setBlockers] = useState<Blocker[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [isPending, startTransition] = useTransition();

  function openDialog() {
    setOpen(true);
    setBlockers(null);
    setError(null);
    setTyped("");
    startTransition(async () => {
      const res = await getCohortDeleteCheck(cohortId);
      if (res.ok) setBlockers(res.blockers);
      else setError(t("cohorts.delete.errors.GENERIC"));
    });
  }

  function confirm() {
    setError(null);
    startTransition(async () => {
      const res = await deleteCohortPermanently(cohortId);
      if (res.ok) {
        setOpen(false);
        router.refresh();
      } else if (res.error === "HAS_DEPENDENCIES") {
        setBlockers(res.blockers);
      } else {
        setError(t(`cohorts.delete.errors.${res.error}`));
      }
    });
  }

  // Something still in force → refused. Only history → the turma is archived for good.
  // Nothing at all → deleted.
  const blocking = (blockers ?? []).filter((b) => b.kind === "blocking");
  const historical = (blockers ?? []).filter((b) => b.kind === "historical");
  const canDelete = blockers != null && blocking.length === 0;
  const willArchive = canDelete && historical.length > 0;
  const nameMatches = typed.trim() === name.trim();

  return (
    <>
      <button
        onClick={openDialog}
        className="rounded-md px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400"
      >
        {t("cohorts.delete.button")}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div
            className="mx-4 max-h-[85vh] w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-border bg-background p-6 shadow-xl"
            role="dialog"
            aria-modal="true"
          >
            <h3 className="text-base font-semibold">{t("cohorts.delete.title", { name })}</h3>

            {blockers == null && !error && <p className="text-sm text-muted-foreground">{t("cohorts.delete.checking")}</p>}

            {blocking.length > 0 && (
              <div className="space-y-2 text-sm">
                <p className="font-medium text-foreground">{t("cohorts.delete.blockedIntro")}</p>
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  {blocking.map((b) => (
                    <li key={b.reason}>{t(`cohorts.delete.reasons.${b.reason}`, { count: b.n })}</li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">{t("cohorts.delete.blockedHint")}</p>
              </div>
            )}

            {canDelete && (
              <div className="space-y-3 text-sm">
                {willArchive ? (
                  <>
                    <p className="font-medium text-foreground">{t("cohorts.delete.archiveIntro")}</p>
                    <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                      {historical.map((b) => (
                        <li key={b.reason}>{t(`cohorts.delete.reasons.${b.reason}`, { count: b.n })}</li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground">{t("cohorts.delete.archiveKeeps")}</p>
                  </>
                ) : (
                  <>
                    <p className="text-muted-foreground">{t("cohorts.delete.freeIntro")}</p>
                    <p className="font-medium text-red-600 dark:text-red-400">{t("cohorts.delete.irreversible")}</p>
                  </>
                )}
                <label className="block space-y-1">
                  <span className="text-xs text-muted-foreground">{t("cohorts.delete.typeName", { name })}</span>
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} className={inputCls} />
                </label>
              </div>
            )}

            {error && <p className="text-sm text-red-500">{error}</p>}

            <div className="flex justify-end gap-3 pt-1">
              <button
                onClick={() => setOpen(false)}
                disabled={isPending}
                className="min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50 sm:min-h-0"
              >
                {canDelete ? t("common.cancel") : t("common.close")}
              </button>
              {canDelete && (
                <button
                  onClick={confirm}
                  disabled={isPending || !nameMatches}
                  className="min-h-11 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 sm:min-h-0"
                >
                  {isPending ? t("common.loading") : t(willArchive ? "cohorts.delete.confirmArchive" : "cohorts.delete.confirm")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export type ArchivedCohort = { id: number; name: string; test_date: string; archived_at: string };

// Turmas removed from the operational register whose history (orders, leads, coupons, notices)
// still points at them. Closed by default: this is a record, not a working list.
export function ArchivedCohorts({ rows, canRestore }: { rows: ArchivedCohort[]; canRestore: boolean }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  if (rows.length === 0) return null;

  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language === "en" ? "en-US" : "pt-BR", { timeZone: "America/Sao_Paulo" });

  function restore(id: number) {
    setError(null);
    startTransition(async () => {
      const res = await restoreArchivedCohort(id);
      if (res.ok) router.refresh();
      else setError(t("cohorts.delete.errors.GENERIC"));
    });
  }

  return (
    <details className="rounded-xl border border-border/50 bg-card">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 py-3 text-sm font-medium text-foreground">
        {t("cohorts.archived.title", { count: rows.length })}
      </summary>
      <div className="space-y-3 border-t border-border/50 px-4 py-4">
        <p className="text-xs text-muted-foreground">{t("cohorts.archived.hint")}</p>
        <ul className="divide-y divide-border/50">
          {rows.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">{c.name}</p>
                <p className="text-xs text-muted-foreground">
                  {t("cohorts.archived.line", { exam: day(c.test_date + "T12:00:00Z"), archived: day(c.archived_at) })}
                </p>
              </div>
              {canRestore && (
                <button
                  onClick={() => restore(c.id)}
                  disabled={isPending}
                  className="min-h-11 rounded-lg border border-border px-4 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50 sm:min-h-0"
                >
                  {t("cohorts.archived.restore")}
                </button>
              )}
            </li>
          ))}
        </ul>
        {error && <p className="text-sm text-red-500">{error}</p>}
      </div>
    </details>
  );
}
