"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { restoreContentVersion } from "@/actions/content-versions";
import type { DraftPageMeta } from "@/lib/content-drafts/shared";
import { RESTORE_ERROR_TEXT, type RestoreReport, type RestoreSummary } from "@/lib/content-drafts/versions";

const FIELD_KEYS: Record<keyof DraftPageMeta, string> = {
  title: "fieldTitle",
  slug: "fieldSlug",
  status: "fieldStatus",
  specialty_id: "fieldSpecialty",
  track_id: "fieldTrack",
  view: "fieldView",
  content_module_id: "fieldModule",
  notes: "fieldNotes",
};

/**
 * "Restaurar esta versão" confirmation (Etapa 6). It lists what the restore would change and what the database
 * adjusts for the editor to know (lessons coming back or recreated, questions that cannot return). Confirming turns
 * the version into the page's DRAFT — nothing is published — and sends the editor to the Editor completo, where the
 * draft is previewed and published (or discarded) with the usual buttons.
 */
export function RestoreDialog({
  pageId,
  version,
  label,
  summary,
  report,
  onClose,
}: {
  pageId: number;
  version: number;
  label: string;
  summary: RestoreSummary;
  report: RestoreReport;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await restoreContentVersion(pageId, version);
      if (res.ok) {
        window.location.assign(`/admin/pages/${pageId}/edit`);
        return;
      }
      setError(t(`pageEdit.history.${RESTORE_ERROR_TEXT[res.error] ?? "errorFailed"}`));
    } catch {
      setError(t("pageEdit.history.errorFailed"));
    }
    setBusy(false);
  }

  const lines: string[] = [];
  if (summary.pageFields.length > 0) {
    lines.push(
      t("pageEdit.history.changeFields", {
        fields: summary.pageFields.map((f) => t(`pageEdit.draft.${FIELD_KEYS[f]}`)).join(", "),
      }),
    );
  }
  if (summary.lessonsEdited > 0) lines.push(t("pageEdit.history.changeLessonsEdited", { count: summary.lessonsEdited }));
  if (summary.lessonsAdded > 0) lines.push(t("pageEdit.history.changeLessonsAdded", { count: summary.lessonsAdded }));
  if (summary.lessonsRemoved > 0) lines.push(t("pageEdit.history.changeLessonsRemoved", { count: summary.lessonsRemoved }));
  if (summary.questionsEdited > 0) lines.push(t("pageEdit.history.changeQuestionsEdited", { count: summary.questionsEdited }));
  if (summary.questionsRemoved > 0) lines.push(t("pageEdit.history.changeQuestionsRemoved", { count: summary.questionsRemoved }));
  if (summary.keyChanges > 0) lines.push(t("pageEdit.history.changeKeys", { count: summary.keyChanges }));
  if (summary.annulmentChanges > 0) lines.push(t("pageEdit.history.changeAnnulments", { count: summary.annulmentChanges }));
  if (summary.reordered) lines.push(t("pageEdit.history.changeOrder"));

  const notes: string[] = [];
  if (report.lessonsReturning.length > 0) {
    notes.push(t("pageEdit.history.adjustReturning", { titles: report.lessonsReturning.map((l) => `“${l.title}”`).join(", ") }));
  }
  if (report.lessonsRecreated.length > 0) {
    notes.push(t("pageEdit.history.adjustRecreated", { titles: report.lessonsRecreated.map((l) => `“${l.title}”`).join(", ") }));
  }
  if (report.questionsSkipped.length > 0) {
    notes.push(t("pageEdit.history.adjustSkipped", { count: report.questionsSkipped.length }));
  }
  if (report.slugTaken) notes.push(t("pageEdit.history.adjustSlug"));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-surface-1 p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="restore-title" className="text-base font-semibold">
          {t("pageEdit.history.restoreTitle", { label })}
        </h3>
        <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.history.restoreBody")}</p>

        {lines.length > 0 && (
          <div className="mt-3 text-sm">
            <p className="font-medium">{t("pageEdit.history.restoreChanges")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5" data-testid="restore-changes">
              {lines.map((l) => (
                <li key={l} className="break-words">
                  {l}
                </li>
              ))}
            </ul>
          </div>
        )}

        {notes.length > 0 && (
          <div className="mt-3 rounded-lg bg-surface-2 p-3 text-sm" data-testid="restore-notes">
            <p className="font-medium">{t("pageEdit.history.restoreNotes")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {notes.map((n) => (
                <li key={n} className="break-words">
                  {n}
                </li>
              ))}
            </ul>
            {report.questionsSkipped.length > 0 && (
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {report.questionsSkipped.map((q) => (
                  <li key={`${q.position}-${q.id}`} className="break-words">
                    {t("pageEdit.history.adjustSkippedItem", { position: q.position, text: q.question })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {error && (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
          >
            {t("pageEdit.history.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {busy ? t("pageEdit.history.restoring") : t("pageEdit.history.restoreAction")}
          </button>
        </div>
      </div>
    </div>
  );
}
