"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { undoMedhelp60Upgrade, upgradeMedhelp60ToCompleto } from "@/actions/medhelp60-upgrade";
import {
  REASON_MAX,
  REASON_MIN,
  type EnrollmentPhase,
  type UpgradeClosedReason,
  type UpgradeStatus,
} from "@/lib/medhelp60/upgrade";

// Pessoas → Upgrade do MedHelp 60D (Etapa 7). Mobile-first: one card per enrollment / record, no table.
// Every label goes through react-i18next (locales/admin/*.json → medhelp60Upgrade.*).

type Person = { name: string | null; email: string | null };
export type UpgradeCandidate = Person & {
  userId: string;
  cohortId: number;
  cohortName: string;
  examDate: string | null;
  dateConfirmed: boolean;
  unlockDate: string | null;
  phase: EnrollmentPhase;
  originOrder: { id: string; status: string; createdAt: string } | null;
  blocker: string | null;
  upgradeOrders: { id: string; createdAt: string }[];
};
export type UpgradeRecord = Person & {
  id: number;
  userId: string;
  cohortId: number;
  cohortName: string;
  status: UpgradeStatus;
  phaseAtUpgrade: "before_opening" | "during_access";
  reason: string;
  performedAt: string;
  performedBy: Person;
  originOrderId: string;
  originOrderStatus: string | null;
  upgradeOrderId: string | null;
  closedAt: string | null;
  closedBy: Person | null;
  closedReason: UpgradeClosedReason | null;
  closedNote: string | null;
  closedByOrderId: string | null;
  levelNow: string | null;
};

const btn = "inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold disabled:opacity-50";
const field = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm";
const label = "text-xs font-semibold text-muted-foreground";
const pill = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium";

/** dd/mm/yyyy (and hh:mm) in Brasília — the same for both admin languages. */
function brDate(iso: string | null, withTime = false): string {
  if (!iso) return "—";
  const ms = iso.length === 10 ? Date.parse(`${iso}T12:00:00Z`) : Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const d = new Date(ms - 3 * 3600_000).toISOString();
  const day = `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  return withTime && iso.length > 10 ? `${day} ${d.slice(11, 16)}` : day;
}
const shortId = (id: string) => id.slice(0, 8);
const who = (p: Person) => p.name || p.email || "—";

export function UpgradeClient({ candidates, upgrades }: { candidates: UpgradeCandidate[]; upgrades: UpgradeRecord[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, start] = useTransition();
  // The one form open at a time: "up:<user>:<cohort>" (upgrade) or "undo:<record id>".
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [orderId, setOrderId] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const openForm = (key: string) => {
    setOpen(key);
    setReason("");
    setOrderId("");
    setMessage(null);
  };
  const reasonOk = reason.trim().length >= REASON_MIN && reason.trim().length <= REASON_MAX;

  const doUpgrade = (c: UpgradeCandidate) =>
    start(async () => {
      const r = await upgradeMedhelp60ToCompleto({ userId: c.userId, cohortId: c.cohortId, reason, upgradeOrderId: orderId || null });
      if (!r.ok) return setMessage({ kind: "error", text: t(`medhelp60Upgrade.errors.${r.error}`) });
      setOpen(null);
      setMessage({ kind: "ok", text: t("medhelp60Upgrade.done") });
      router.refresh();
    });
  const doUndo = (u: UpgradeRecord) =>
    start(async () => {
      const r = await undoMedhelp60Upgrade({ userId: u.userId, cohortId: u.cohortId, reason });
      if (!r.ok) return setMessage({ kind: "error", text: t(`medhelp60Upgrade.errors.${r.error}`) });
      setOpen(null);
      setMessage({ kind: "ok", text: t("medhelp60Upgrade.undone") });
      router.refresh();
    });

  const statusStyle: Record<UpgradeStatus, string> = {
    active: "bg-brand/15 text-brand-text",
    undone: "bg-surface-2 text-muted-foreground",
    revoked: "bg-destructive/10 text-destructive",
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-0 sm:p-2">
      <div>
        <h1 className="text-2xl font-bold">{t("medhelp60Upgrade.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("medhelp60Upgrade.intro")}</p>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-2 pt-6 text-sm">
          <p className="font-semibold">{t("medhelp60Upgrade.rules.title")}</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>{t("medhelp60Upgrade.rules.noFinancial")}</li>
            <li>{t("medhelp60Upgrade.rules.sameEnrollment")}</li>
            <li>{t("medhelp60Upgrade.rules.preserved")}</li>
            <li>{t("medhelp60Upgrade.rules.notCompletion")}</li>
            <li>{t("medhelp60Upgrade.rules.refunds")}</li>
            <li>{t("medhelp60Upgrade.rules.history")}</li>
          </ul>
        </CardContent>
      </Card>

      {message && (
        <p
          role="status"
          className={"rounded-lg p-3 text-sm " + (message.kind === "ok" ? "bg-brand/10 text-brand-text" : "bg-destructive/10 text-destructive")}
        >
          {message.text}
        </p>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="up60-candidates">
        <h2 id="up60-candidates" className="text-lg font-semibold">
          {t("medhelp60Upgrade.candidates.title")} ({candidates.length})
        </h2>
        {candidates.length === 0 && <p className="text-sm text-muted-foreground">{t("medhelp60Upgrade.candidates.empty")}</p>}
        {candidates.map((c) => {
          const key = `up:${c.userId}:${c.cohortId}`;
          return (
            <Card key={key} data-upgrade-candidate={c.userId}>
              <CardHeader className="pb-2">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  <span className="break-all">{who(c)}</span>
                  <span className={`${pill} bg-brand/15 text-brand-text`}>{t("medhelp60Upgrade.level.medhelp_60d")}</span>
                </CardTitle>
                {c.name && c.email && <p className="break-all text-xs text-muted-foreground">{c.email}</p>}
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  <div><dt className={label}>{t("medhelp60Upgrade.fields.edition")}</dt><dd>{c.cohortName}</dd></div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.phase")}</dt>
                    <dd>{t(`medhelp60Upgrade.phase.${c.phase}`)}</dd>
                  </div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.exam")}</dt>
                    <dd>{brDate(c.examDate)} {c.dateConfirmed ? "" : `(${t("medhelp60Upgrade.fields.estimated")})`}</dd>
                  </div>
                  <div><dt className={label}>{t("medhelp60Upgrade.fields.opening")}</dt><dd>{brDate(c.unlockDate)}</dd></div>
                  <div className="sm:col-span-2">
                    <dt className={label}>{t("medhelp60Upgrade.fields.originOrder")}</dt>
                    <dd>
                      {c.originOrder
                        ? `${shortId(c.originOrder.id)} · ${t(`medhelp60Upgrade.orderStatus.${c.originOrder.status}`, { defaultValue: c.originOrder.status })} · ${brDate(c.originOrder.createdAt)}`
                        : t("medhelp60Upgrade.fields.noOrder")}
                    </dd>
                  </div>
                </dl>

                {c.blocker ? (
                  <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted-foreground">
                    {t("medhelp60Upgrade.notAvailable")} {t(`medhelp60Upgrade.errors.${c.blocker}`)}
                  </p>
                ) : open !== key ? (
                  <button type="button" className={`${btn} self-start bg-brand text-brand-fg`} onClick={() => openForm(key)}>
                    {t("medhelp60Upgrade.upgradeButton")}
                  </button>
                ) : (
                  <form
                    className="flex flex-col gap-3 rounded-lg border border-border p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (reasonOk) doUpgrade(c);
                    }}
                  >
                    <p className="font-semibold">{t("medhelp60Upgrade.confirmTitle")}</p>
                    <p className="text-muted-foreground">
                      {t("medhelp60Upgrade.confirmDesc", { student: who(c), edition: c.cohortName })}
                    </p>
                    <label className="flex flex-col gap-1">
                      <span className={label}>{t("medhelp60Upgrade.reasonLabel")}</span>
                      <textarea
                        className={`${field} min-h-24`}
                        value={reason}
                        maxLength={REASON_MAX}
                        required
                        onChange={(e) => setReason(e.target.value)}
                        placeholder={t("medhelp60Upgrade.reasonPlaceholder")}
                      />
                      <span className="text-xs text-muted-foreground">{t("medhelp60Upgrade.reasonHint")}</span>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className={label}>{t("medhelp60Upgrade.orderLabel")}</span>
                      <select className={`${field} min-h-11`} value={orderId} onChange={(e) => setOrderId(e.target.value)}>
                        <option value="">{t("medhelp60Upgrade.orderNone")}</option>
                        {c.upgradeOrders.map((o) => (
                          <option key={o.id} value={o.id}>{`${shortId(o.id)} · ${brDate(o.createdAt)}`}</option>
                        ))}
                      </select>
                      <span className="text-xs text-muted-foreground">{t("medhelp60Upgrade.orderHint")}</span>
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <button type="submit" disabled={pending || !reasonOk} className={`${btn} bg-brand text-brand-fg`}>
                        {t("medhelp60Upgrade.confirm")}
                      </button>
                      <button type="button" disabled={pending} className={`${btn} border border-border`} onClick={() => setOpen(null)}>
                        {t("medhelp60Upgrade.cancel")}
                      </button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>
          );
        })}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="up60-history">
        <h2 id="up60-history" className="text-lg font-semibold">
          {t("medhelp60Upgrade.history.title")} ({upgrades.length})
        </h2>
        <p className="text-sm text-muted-foreground">{t("medhelp60Upgrade.history.intro")}</p>
        {upgrades.length === 0 && <p className="text-sm text-muted-foreground">{t("medhelp60Upgrade.history.empty")}</p>}
        {upgrades.map((u) => {
          const key = `undo:${u.id}`;
          return (
            <Card key={u.id} data-upgrade-record={u.id}>
              <CardHeader className="pb-2">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  <span className="break-all">{who(u)}</span>
                  <span className={`${pill} ${statusStyle[u.status]}`}>{t(`medhelp60Upgrade.status.${u.status}`)}</span>
                </CardTitle>
                {u.name && u.email && <p className="break-all text-xs text-muted-foreground">{u.email}</p>}
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  <div><dt className={label}>{t("medhelp60Upgrade.fields.edition")}</dt><dd>{u.cohortName}</dd></div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.levelNow")}</dt>
                    <dd>{u.levelNow ? t(`medhelp60Upgrade.level.${u.levelNow}`) : t("medhelp60Upgrade.level.none")}</dd>
                  </div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.performed")}</dt>
                    <dd>{`${brDate(u.performedAt, true)} · ${who(u.performedBy)}`}</dd>
                  </div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.phaseAtUpgrade")}</dt>
                    <dd>{t(`medhelp60Upgrade.phase.${u.phaseAtUpgrade}`)}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className={label}>{t("medhelp60Upgrade.fields.reason")}</dt>
                    <dd className="whitespace-pre-wrap break-words">{u.reason}</dd>
                  </div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.originOrder")}</dt>
                    <dd>
                      {shortId(u.originOrderId)}
                      {u.originOrderStatus ? ` · ${t(`medhelp60Upgrade.orderStatus.${u.originOrderStatus}`, { defaultValue: u.originOrderStatus })}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className={label}>{t("medhelp60Upgrade.fields.upgradeOrder")}</dt>
                    <dd>{u.upgradeOrderId ? shortId(u.upgradeOrderId) : t("medhelp60Upgrade.orderNone")}</dd>
                  </div>
                  {u.status !== "active" && (
                    <div className="sm:col-span-2">
                      <dt className={label}>{t("medhelp60Upgrade.fields.closed")}</dt>
                      <dd className="break-words">
                        {[
                          brDate(u.closedAt, true),
                          u.closedReason ? t(`medhelp60Upgrade.closedReason.${u.closedReason}`) : null,
                          u.closedBy ? who(u.closedBy) : null,
                          u.closedByOrderId ? `${t("medhelp60Upgrade.fields.order")} ${shortId(u.closedByOrderId)}` : null,
                          u.closedNote,
                        ].filter(Boolean).join(" · ")}
                      </dd>
                    </div>
                  )}
                </dl>

                {u.status === "active" && (open !== key ? (
                  <button type="button" className={`${btn} self-start border border-border`} onClick={() => openForm(key)}>
                    {t("medhelp60Upgrade.undoButton")}
                  </button>
                ) : (
                  <form
                    className="flex flex-col gap-3 rounded-lg border border-border p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (reasonOk) doUndo(u);
                    }}
                  >
                    <p className="font-semibold">{t("medhelp60Upgrade.undoTitle")}</p>
                    <p className="text-muted-foreground">{t("medhelp60Upgrade.undoDesc", { student: who(u), edition: u.cohortName })}</p>
                    <label className="flex flex-col gap-1">
                      <span className={label}>{t("medhelp60Upgrade.reasonLabel")}</span>
                      <textarea
                        className={`${field} min-h-24`}
                        value={reason}
                        maxLength={REASON_MAX}
                        required
                        onChange={(e) => setReason(e.target.value)}
                      />
                      <span className="text-xs text-muted-foreground">{t("medhelp60Upgrade.reasonHint")}</span>
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <button type="submit" disabled={pending || !reasonOk} className={`${btn} bg-destructive text-white`}>
                        {t("medhelp60Upgrade.undoConfirm")}
                      </button>
                      <button type="button" disabled={pending} className={`${btn} border border-border`} onClick={() => setOpen(null)}>
                        {t("medhelp60Upgrade.cancel")}
                      </button>
                    </div>
                  </form>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </section>
    </div>
  );
}
