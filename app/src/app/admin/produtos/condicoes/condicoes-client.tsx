"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { deleteLaunchCondition, saveLaunchCondition, setLaunchConditionActive } from "@/actions/launch-conditions-admin";
import { brasiliaInputToIso, formatBrasilia, isoToBrasiliaInput } from "@/lib/catalog/pricing";
import {
  canReactivate, launchProblems, launchState,
  type LaunchCondition, type LaunchForm, type LaunchTurma,
} from "@/lib/catalog/launch-conditions";

type Row = LaunchCondition & { paidOrders: number; sold: boolean };

const btn = "inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-sm font-semibold disabled:opacity-50";
const field = "min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm";
const label = "text-xs font-semibold text-muted-foreground";

const blank = (turmas: LaunchTurma[]): LaunchForm => {
  const live = turmas.filter((t) => t.active && t.archived_at == null);
  return { cohort_id: live[0]?.id ?? 0, rollover_to_cohort_id: live[1]?.id ?? 0, starts_local: "", ends_local: "", blocks_coupons: true, notes: "" };
};
const formOf = (c: LaunchCondition): LaunchForm => ({
  cohort_id: c.cohort_id, rollover_to_cohort_id: c.rollover_to_cohort_id,
  starts_local: isoToBrasiliaInput(c.starts_at), ends_local: isoToBrasiliaInput(c.ends_at),
  blocks_coupons: c.blocks_coupons, notes: c.notes ?? "",
});

export function CondicoesClient({ conditions, turmas, nowIso }: { conditions: Row[]; turmas: LaunchTurma[]; nowIso: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, start] = useTransition();
  // null = closed, 0 = a new condition, otherwise the id being edited
  const [editing, setEditing] = useState<number | null>(null);
  const [form, setForm] = useState<LaunchForm>(blank(turmas));
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const nowMs = Date.parse(nowIso);
  const name = (id: number) => turmas.find((x) => x.id === id)?.name ?? `#${id}`;
  const live = turmas.filter((x) => x.active && x.archived_at == null);

  const existing = editing ? conditions.find((c) => c.id === editing) ?? null : null;
  const problems = editing == null ? [] : launchProblems(
    {
      cohort_id: Number(form.cohort_id), rollover_to_cohort_id: Number(form.rollover_to_cohort_id),
      starts_at: brasiliaInputToIso(form.starts_local), ends_at: brasiliaInputToIso(form.ends_local),
      blocks_coupons: form.blocks_coupons, notes: form.notes,
    },
    turmas, conditions, existing, existing?.sold ?? false,
  );

  const open = (c: Row | null) => { setEditing(c ? c.id : 0); setForm(c ? formOf(c) : blank(turmas)); setMessage(null); };
  const done = (r: { ok: boolean; error?: string }, okKey: string) => {
    if (!r.ok) return setMessage({ kind: "error", text: t(`catalog.launch.errors.${r.error}`) });
    setEditing(null);
    setMessage({ kind: "ok", text: t(okKey) });
    router.refresh();
  };
  const save = () => {
    const startsNow = (brasiliaInputToIso(form.starts_local) ?? "9") <= new Date().toISOString();
    if (startsNow && !window.confirm(t("catalog.launch.confirmLive"))) return;
    start(async () => done(await saveLaunchCondition(editing === 0 ? null : editing, form), "catalog.launch.saved"));
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <div>
        <a href="/admin/produtos" className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline">{t("catalog.launch.back")}</a>
        <h1 className="text-2xl font-bold">{t("catalog.launch.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("catalog.launch.intro")}</p>
      </div>

      {message && (
        <p role="status" className={"rounded-lg p-3 text-sm " + (message.kind === "ok" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-red-500/10 text-red-700 dark:text-red-300")}>
          {message.text}
        </p>
      )}

      {editing == null && (
        <button type="button" className={btn + " self-start bg-primary text-primary-foreground"} disabled={live.length < 2} onClick={() => open(null)}>
          {t("catalog.launch.new")}
        </button>
      )}

      {editing != null && (
        <Card>
          <CardHeader><CardTitle className="text-base">{t(editing === 0 ? "catalog.launch.formNew" : "catalog.launch.formEdit")}</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-4">
            {existing?.sold && <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">{t("catalog.launch.soldNote")}</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className={label}>{t("catalog.launch.turma")}</span>
                <select className={field} value={form.cohort_id} disabled={existing?.sold} onChange={(e) => setForm({ ...form, cohort_id: Number(e.target.value) })}>
                  {(existing?.sold ? turmas : live).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">{t("catalog.launch.turmaHint")}</span>
              </label>
              <label className="flex flex-col gap-1">
                <span className={label}>{t("catalog.launch.destination")}</span>
                <select className={field} value={form.rollover_to_cohort_id} disabled={existing?.sold} onChange={(e) => setForm({ ...form, rollover_to_cohort_id: Number(e.target.value) })}>
                  {(existing?.sold ? turmas : live).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">{t("catalog.launch.destinationHint")}</span>
              </label>
              <label className="flex flex-col gap-1">
                <span className={label}>{t("catalog.launch.starts")}</span>
                <input type="datetime-local" className={field} value={form.starts_local} onChange={(e) => setForm({ ...form, starts_local: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                <span className={label}>{t("catalog.launch.ends")}</span>
                <input type="datetime-local" className={field} value={form.ends_local} onChange={(e) => setForm({ ...form, ends_local: e.target.value })} />
                <span className="text-xs text-muted-foreground">{t("catalog.launch.endsHint")}</span>
              </label>
            </div>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={form.blocks_coupons} onChange={(e) => setForm({ ...form, blocks_coupons: e.target.checked })} />
              {t("catalog.launch.blocksCoupons")}
            </label>
            <label className="flex flex-col gap-1">
              <span className={label}>{t("catalog.launch.notes")}</span>
              <input className={field} maxLength={500} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </label>
            {problems.length > 0 && (
              <ul className="rounded-lg bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">
                {problems.map((p) => <li key={p}>{t(`catalog.launch.problems.${p}`)}</li>)}
              </ul>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <button type="button" className={btn + " bg-primary text-primary-foreground"} disabled={pending || problems.length > 0} onClick={save}>{t("catalog.launch.save")}</button>
              <button type="button" className={btn + " border border-border text-foreground"} disabled={pending} onClick={() => setEditing(null)}>{t("catalog.launch.cancel")}</button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">{t("catalog.launch.listTitle")}</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-3">
          {conditions.length === 0 && <p className="text-sm text-muted-foreground">{t("catalog.launch.none")}</p>}
          {conditions.map((c) => {
            const state = launchState(c, nowMs);
            return (
              <div key={c.id} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold">{t("catalog.launch.rowTitle", { turma: name(c.cohort_id), destination: name(c.rollover_to_cohort_id) })}</p>
                  <span className={"rounded-full px-2 py-0.5 text-xs font-semibold " + (state === "running" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
                    {t(`catalog.launch.state.${state}`)}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t("catalog.launch.window", { from: formatBrasilia(c.starts_at), to: formatBrasilia(c.ends_at) })}
                  {" · "}
                  {t(c.blocks_coupons ? "catalog.launch.couponsBlocked" : "catalog.launch.couponsAllowed")}
                  {" · "}
                  {t("catalog.launch.purchases", { count: c.paidOrders })}
                </p>
                {c.notes && <p className="text-sm text-muted-foreground">{c.notes}</p>}
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <button type="button" className={btn + " border border-border text-foreground"} disabled={pending} onClick={() => open(c)}>{t("catalog.launch.edit")}</button>
                  {c.active ? (
                    <button type="button" className={btn + " border border-border text-foreground"} disabled={pending}
                      onClick={() => { if (window.confirm(t("catalog.launch.confirmEnd"))) start(async () => done(await setLaunchConditionActive(c.id, false), "catalog.launch.ended")); }}>
                      {t("catalog.launch.end")}
                    </button>
                  ) : (
                    <button type="button" className={btn + " border border-border text-foreground"} disabled={pending || !canReactivate(c, conditions)}
                      onClick={() => { if (window.confirm(t("catalog.launch.confirmReactivate"))) start(async () => done(await setLaunchConditionActive(c.id, true), "catalog.launch.reactivated")); }}>
                      {t("catalog.launch.reactivate")}
                    </button>
                  )}
                  {!c.sold && (
                    <button type="button" className={btn + " border border-border text-foreground"} disabled={pending}
                      onClick={() => { if (window.confirm(t("catalog.launch.confirmDelete"))) start(async () => done(await deleteLaunchCondition(c.id), "catalog.launch.deleted")); }}>
                      {t("catalog.launch.delete")}
                    </button>
                  )}
                </div>
                {c.sold && <p className="text-xs text-muted-foreground">{t("catalog.launch.soldRow")}</p>}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
