"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { publishContentDraft } from "@/actions/content-drafts";
import type { ContentSnapshot, DraftPageMeta, SnapshotChange } from "@/lib/content-drafts/shared";
import { cn } from "@/lib/utils";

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

export type PublishOutcome = "published" | "draft-changed";

/**
 * "Salvar e publicar" confirmation, shared by the Editor completo and the preview frame (Karina 2026-12-10).
 * Confirm → publish the draft at `revision`. When the published page changed after the draft began, nothing is
 * published: the changes are listed and only an explicit "Publicar meu rascunho mesmo assim" publishes over them.
 */
export function PublishDialog({
  pageId,
  revision,
  statusChange,
  removedTitles,
  onClose,
  onDone,
}: {
  pageId: number;
  revision: number;
  /** The draft publishes or unpublishes the page as a whole (the existing status control). */
  statusChange: "publish" | "draft" | null;
  /** Lessons the draft removes (they go to retirados-*). */
  removedTitles: string[];
  onClose: () => void;
  onDone: (outcome: PublishOutcome) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changes, setChanges] = useState<SnapshotChange[] | null>(null);
  const [shownLive, setShownLive] = useState<ContentSnapshot | null>(null);

  async function publish(acceptLive: ContentSnapshot | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await publishContentDraft(pageId, revision, acceptLive);
      if (res.ok) {
        onDone("published");
        return;
      }
      if (res.error === "BASE_CHANGED") {
        setChanges(res.changes);
        setShownLive(res.live);
        return;
      }
      if (res.error === "DRAFT_CHANGED" || res.error === "NO_DRAFT") {
        setError(t("pageEdit.draft.errorDraftChanged"));
        onDone("draft-changed");
        return;
      }
      if (res.error === "SLUG_TAKEN") setError(t("pageEdit.slugTaken"));
      else if (res.error === "INVALID") setError(t("pageEdit.draft.errorInvalid"));
      else setError(t("errors.generic"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setBusy(false);
    }
  }

  function describe(c: SnapshotChange): string {
    switch (c.kind) {
      case "page":
        return t("pageEdit.draft.changeField", {
          field: t(`pageEdit.draft.${FIELD_KEYS[c.field]}`),
          before: c.before,
          after: c.after,
        });
      case "lesson":
        if (c.field === "title") return t("pageEdit.draft.changeLessonTitle", { before: c.before, after: c.after });
        if (c.field === "audio_url") return t("pageEdit.draft.changeLessonAudio", { title: c.lessonTitle });
        return t("pageEdit.draft.changeLessonText", { title: c.lessonTitle });
      case "lesson-added":
        return t("pageEdit.draft.changeLessonAdded", { title: c.lessonTitle });
      case "lesson-removed":
        return t("pageEdit.draft.changeLessonRemoved", { title: c.lessonTitle });
      case "order":
        return t("pageEdit.draft.changeOrder");
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-border bg-surface-1 p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {changes ? (
          <>
            <h3 className="text-base font-semibold">{t("pageEdit.draft.conflictTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.conflictBody")}</p>
            <ul className="mt-3 max-h-60 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
              {changes.map((c, i) => (
                <li key={i} className="break-words">{describe(c)}</li>
              ))}
            </ul>
            <p className="mt-3 text-sm font-medium">{t("pageEdit.draft.conflictWarn")}</p>
          </>
        ) : (
          <>
            <h3 className="text-base font-semibold">{t("pageEdit.draft.publishTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.publishBody")}</p>
            {statusChange && (
              <p className="mt-2 text-sm text-muted-foreground">
                {statusChange === "publish" ? t("pageEdit.confirmPublishBody") : t("pageEdit.confirmUnpublishBody")}
              </p>
            )}
            {removedTitles.length > 0 && (
              <>
                <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.publishRetired")}</p>
                <ul className="mt-1 list-disc pl-5 text-sm">
                  {removedTitles.map((title, i) => (
                    <li key={i} className="break-words">{title}</li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
          >
            {changes ? t("pageEdit.draft.conflictBack") : t("pageEdit.draft.publishBack")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => publish(changes ? shownLive : null)}
            className={cn(
              "inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-60",
              "bg-brand text-brand-fg",
            )}
          >
            {busy
              ? t("common.loading")
              : changes
                ? t("pageEdit.draft.conflictPublishAnyway")
                : t("pageEdit.draft.publishAction")}
          </button>
        </div>
      </div>
    </div>
  );
}
