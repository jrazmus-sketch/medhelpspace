"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Loader2, X } from "lucide-react";
import {
  clearMaterialException,
  createMaterialLink,
  moveMaterialLink,
  removeMaterialLink,
  setMaterialException,
  type VinculoResult,
} from "@/actions/vinculos-materiais";
import { EXCEPTION_STATUSES, topicLabel, type ExceptionStatus, type RowTopic, type VinculoRowView } from "@/lib/vinculos-materiais";
import type { SpecialtyOption, TopicOption } from "./filtros-vinculos";

export type DialogKind = "link" | "move" | "remove" | "exceptionSet" | "exceptionClear";
export type DialogState = { kind: DialogKind; row: VinculoRowView; topic: RowTopic | null };

const FIELD = "min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand disabled:opacity-60";
const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium transition-colors disabled:opacity-50";

/**
 * One action on one material, always behind an explicit confirmation: the dialog restates the material and the topic,
 * asks for the reason or justification, and the button stays off until the person ticks the sentence that says exactly
 * what will happen. The topic is never pre-selected or suggested: the specialty and the topic start empty.
 */
export function AcaoDialog({
  state,
  specialties,
  topics,
  onClose,
}: {
  state: DialogState;
  specialties: SpecialtyOption[];
  topics: TopicOption[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { kind, row, topic } = state;
  const titleId = useId();
  const firstField = useRef<HTMLSelectElement | HTMLTextAreaElement | null>(null);

  const [specialtyId, setSpecialtyId] = useState("");
  const [topicId, setTopicId] = useState("");
  const [reason, setReason] = useState("");
  const [exStatus, setExStatus] = useState<ExceptionStatus | "">(row.exception?.status ?? "");
  const [justification, setJustification] = useState(row.exception?.justification ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape closes (unless a save is running); the page behind does not scroll while the dialog is open.
  const closeRef = useRef(onClose);
  const pendingRef = useRef(pending);
  useEffect(() => {
    closeRef.current = onClose;
    pendingRef.current = pending;
  });
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pendingRef.current) closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    firstField.current?.focus();
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  // an exception that already exists is edited, not registered
  const editing = kind === "exceptionSet" && row.exception != null;
  const needsTopic = kind === "link" || kind === "move";
  const scoped = specialtyId ? topics.filter((x) => x.specialtyId === Number(specialtyId)) : [];
  const chosenTopic = topics.find((x) => String(x.id) === topicId) ?? null;
  const chosenSpecialty = specialties.find((s) => String(s.id) === specialtyId) ?? null;
  const chosenLabel = chosenTopic && chosenSpecialty ? topicLabel(chosenSpecialty.name, chosenTopic.name) : "";

  const reasonRequired = kind === "remove" || kind === "exceptionClear";
  const valid =
    (!needsTopic || !!chosenTopic) &&
    (!reasonRequired || reason.trim().length > 0) &&
    (kind !== "exceptionSet" || (exStatus !== "" && justification.trim().length > 0));
  const target = row.target;
  // moving or removing works on the link itself; the others on the material (an AudioCard without a group has none)
  const ready = kind === "move" || kind === "remove" ? topic != null : target != null;

  const sentence = (() => {
    const material = row.title;
    switch (kind) {
      case "link": return t("vinculos.dialog.confirm.link", { material, topic: chosenLabel || "…" });
      case "move": return t("vinculos.dialog.confirm.move", { material, from: topic?.label ?? "…", to: chosenLabel || "…" });
      case "remove": return t("vinculos.dialog.confirm.remove", { material, topic: topic?.label ?? "…" });
      case "exceptionSet": return t(editing ? "vinculos.dialog.confirm.exceptionEdit" : "vinculos.dialog.confirm.exceptionSet", { material, status: exStatus ? t(`vinculos.status.${exStatus}`) : "…" });
      case "exceptionClear": return t("vinculos.dialog.confirm.exceptionClear", { material, status: row.exception ? t(`vinculos.status.${row.exception.status}`) : "…" });
    }
  })();

  function submit() {
    if (!valid || !confirmed || pending || !ready) return;
    setError(null);
    startTransition(async () => {
      let res: VinculoResult;
      try {
        if (kind === "link") res = await createMaterialLink({ resourceType: target!.resourceType, materialId: target!.materialId, topicId: Number(topicId), reason });
        else if (kind === "move") res = await moveMaterialLink({ linkId: topic!.linkId, topicId: Number(topicId), reason });
        else if (kind === "remove") res = await removeMaterialLink({ linkId: topic!.linkId, reason });
        else if (kind === "exceptionSet") res = await setMaterialException({ resourceType: target!.resourceType, materialId: target!.materialId, status: exStatus, justification });
        else res = await clearMaterialException({ resourceType: target!.resourceType, materialId: target!.materialId, reason });
      } catch {
        res = { ok: false, error: "failed" };
      }
      if (!res.ok) {
        setError(t(`vinculos.errors.${res.error}`));
        return;
      }
      toast.success(t(`vinculos.dialog.saved.${kind}`));
      onClose();
      router.refresh();
    });
  }

  const scopeNote = row.groupTitle != null ? t("vinculos.dialog.audioScope", { group: row.groupTitle }) : null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="max-h-[92vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-t-xl bg-card p-4 text-card-foreground shadow-xl sm:rounded-xl sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold">{t(editing ? "vinculos.dialog.title.exceptionEdit" : `vinculos.dialog.title.${kind}`)}</h2>
          <button type="button" onClick={onClose} disabled={pending} aria-label={t("common.close")} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-accent disabled:opacity-50">
            <X className="h-5 w-5" />
          </button>
        </div>

        <dl className="space-y-1.5 rounded-lg bg-muted/60 p-3 text-sm">
          <div>
            <dt className="text-xs font-medium text-muted-foreground">{t("vinculos.dialog.material")}</dt>
            <dd className="break-words font-medium">{row.title}</dd>
            <dd className="break-words text-muted-foreground">
              {[t(`vinculos.resources.${row.resourceType}`), row.container, row.specialty].filter(Boolean).join(" · ")}
            </dd>
          </div>
          {topic && (kind === "move" || kind === "remove") && (
            <div>
              <dt className="text-xs font-medium text-muted-foreground">{t("vinculos.dialog.currentTopic")}</dt>
              <dd className="break-words font-medium">{topic.label}</dd>
            </div>
          )}
          {kind === "exceptionClear" && row.exception && (
            <div>
              <dt className="text-xs font-medium text-muted-foreground">{t("vinculos.dialog.currentException")}</dt>
              <dd className="break-words">{t(`vinculos.status.${row.exception.status}`)}: {row.exception.justification}</dd>
            </div>
          )}
        </dl>
        {scopeNote && <p className="text-sm text-muted-foreground">{scopeNote}</p>}

        {needsTopic && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("vinculos.dialog.noAuto")}</p>
            <label className="block space-y-1 text-sm font-medium">
              <span>{t("vinculos.dialog.specialty")}</span>
              <select
                ref={(el) => { firstField.current = el; }}
                className={FIELD}
                value={specialtyId}
                onChange={(e) => { setSpecialtyId(e.target.value); setTopicId(""); setConfirmed(false); }}
                disabled={pending}
              >
                <option value="">{t("vinculos.dialog.pickSpecialty")}</option>
                {specialties.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-sm font-medium">
              <span>{kind === "move" ? t("vinculos.dialog.newTopic") : t("vinculos.dialog.topic")}</span>
              <select className={FIELD} value={topicId} onChange={(e) => { setTopicId(e.target.value); setConfirmed(false); }} disabled={pending || !specialtyId}>
                <option value="">{t("vinculos.dialog.pickTopic")}</option>
                {scoped.map((x) => (
                  <option key={x.id} value={x.id} disabled={topic?.topicId === x.id}>
                    {x.name}{topic?.topicId === x.id ? ` ${t("vinculos.dialog.currentMarker")}` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {kind === "exceptionSet" && (
          <div className="space-y-3">
            <label className="block space-y-1 text-sm font-medium">
              <span>{t("vinculos.dialog.exceptionStatus")}</span>
              <select
                ref={(el) => { firstField.current = el; }}
                className={FIELD}
                value={exStatus}
                onChange={(e) => { setExStatus(e.target.value as ExceptionStatus | ""); setConfirmed(false); }}
                disabled={pending}
              >
                <option value="">{t("vinculos.dialog.pickExceptionStatus")}</option>
                {EXCEPTION_STATUSES.map((s) => (
                  <option key={s} value={s}>{t(`vinculos.status.${s}`)}</option>
                ))}
              </select>
            </label>
            {exStatus && <p className="text-sm text-muted-foreground">{t(`vinculos.dialog.exceptionHelp.${exStatus}`)}</p>}
            <label className="block space-y-1 text-sm font-medium">
              <span>{t("vinculos.dialog.justification")}</span>
              <textarea className={`${FIELD} min-h-24`} rows={4} maxLength={2000} value={justification} onChange={(e) => { setJustification(e.target.value); setConfirmed(false); }} disabled={pending} />
            </label>
          </div>
        )}

        {kind !== "exceptionSet" && (
          <label className="block space-y-1 text-sm font-medium">
            <span>{reasonRequired ? t("vinculos.dialog.reasonRequired") : t("vinculos.dialog.reasonOptional")}</span>
            <textarea
              ref={(el) => { if (!needsTopic) firstField.current = el; }}
              className={`${FIELD} min-h-24`}
              rows={3}
              maxLength={2000}
              value={reason}
              onChange={(e) => { setReason(e.target.value); setConfirmed(false); }}
              disabled={pending}
            />
          </label>
        )}

        {!ready && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t("vinculos.list.noGroup")}</p>}

        <label className="flex min-h-11 items-start gap-3 rounded-lg border border-border p-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={confirmed} disabled={!valid || pending || !ready} onChange={(e) => setConfirmed(e.target.checked)} />
          <span className="min-w-0 break-words font-medium">{sentence}</span>
        </label>

        {error && (
          <p role="alert" className="rounded-lg border border-red-600/40 bg-red-500/10 p-3 text-sm text-red-900 dark:text-red-200">
            {error}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={`${btn} border border-border hover:bg-accent`} onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className={`${btn} ${kind === "remove" || kind === "exceptionClear" ? "bg-destructive text-white hover:opacity-90" : "bg-brand text-brand-fg hover:opacity-90"}`}
            onClick={submit}
            disabled={!valid || !confirmed || pending || !ready}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {pending ? t("vinculos.dialog.saving") : t(`vinculos.dialog.submit.${kind}`)}
          </button>
        </div>
      </div>
    </div>
  );
}
