"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { publishMemorecardDraft } from "@/actions/memorecard-drafts";
import { PUBLISH_ERROR_KEY } from "@/lib/memorecards-drafts-shared";
import { ConfirmDialog } from "./confirm-dialog";

export type MemorecardPublishOutcome = "published" | "changed";

/**
 * "Publicar e substituir": the explicit confirmation names how many published cards are replaced and by how many.
 * Used by the editor and by the preview frame. A refusal is shown here and nothing changed for students.
 */
export function PublishMemorecardDialog({
  topicId,
  revision,
  publishedCount,
  draftCount,
  newCount,
  onClose,
  onDone,
}: {
  topicId: number;
  revision: number;
  publishedCount: number;
  draftCount: number;
  newCount: number;
  onClose: () => void;
  onDone: (outcome: MemorecardPublishOutcome) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const r = await publishMemorecardDraft(topicId, revision).catch(() => null);
    if (r?.ok) {
      onDone("published");
      return;
    }
    setBusy(false);
    const code = r && !r.ok ? r.error : "FAILED";
    setError(t(`memorecardsAdmin.${PUBLISH_ERROR_KEY[code]}`));
    if (code === "DRAFT_CHANGED") onDone("changed");
  }

  return (
    <ConfirmDialog
      title={t("memorecardsAdmin.publishTitle")}
      confirmLabel={t("memorecardsAdmin.publish")}
      busyLabel={t("memorecardsAdmin.publishing")}
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <p className="font-medium text-foreground">{t("memorecardsAdmin.publishBodyReplaced", { count: publishedCount })}</p>
      <p className="font-medium text-foreground">{t("memorecardsAdmin.publishBodyNext", { count: draftCount })}</p>
      {newCount > 0 && <p>{t("memorecardsAdmin.publishBodyNew", { count: newCount })}</p>}
      {draftCount === 0 && <p>{t("memorecardsAdmin.publishBodyEmpty")}</p>}
      <p>{t("memorecardsAdmin.publishBodyNote")}</p>
    </ConfirmDialog>
  );
}
