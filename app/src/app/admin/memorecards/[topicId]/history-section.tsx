"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { History, RotateCcw } from "lucide-react";
import { restoreMemorecardVersion } from "@/actions/memorecard-drafts";
import { ConfirmDialog } from "@/components/admin/memorecards/confirm-dialog";
import { ORIGINAL_VERSION, RESTORE_ERROR_KEY, type HistoryEntry, type PublishedCard } from "@/lib/memorecards-drafts-shared";

const whenBR = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));

const THUMBS = 8;

function Thumbs({ cards }: { cards: PublishedCard[] }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" aria-hidden>
      {cards.slice(0, THUMBS).map((c, i) => (
        <li key={`${c.image_url}-${i}`} className="h-14 w-14 overflow-hidden rounded-md bg-surface-2 ring-1 ring-border">
          {/* eslint-disable-next-line @next/next/no-img-element -- CDN image at its own size; next/image adds nothing here */}
          <img src={c.image_url} alt="" loading="lazy" className="h-full w-full object-contain" />
        </li>
      ))}
      {cards.length > THUMBS && (
        <li className="flex h-14 w-14 items-center justify-center rounded-md bg-surface-2 text-xs text-muted-foreground ring-1 ring-border">
          +{cards.length - THUMBS}
        </li>
      )}
    </ul>
  );
}

/**
 * Version history: every publication kept its set of cards (the files stay on the CDN), so any version — and the
 * original — can be brought back. "Restaurar" (Karina 2026-12-13) turns the version into the theme's DRAFT: nothing is
 * published, students keep seeing the current cards, and the editor previews, adjusts and publishes it like any draft.
 * It asks for confirmation and is unavailable (and refused by the database) while a draft is open: it never overwrites one.
 */
export function HistorySection({
  topicId,
  entries,
  authors,
  publishedCount,
  hasDraft,
}: {
  topicId: number;
  entries: HistoryEntry[];
  authors: Record<string, string>;
  publishedCount: number;
  hasDraft: boolean;
}) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<HistoryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labelOf = (e: HistoryEntry) =>
    e.version === ORIGINAL_VERSION ? t("memorecardsAdmin.historyOriginal") : t("memorecardsAdmin.historyVersion", { n: e.version });
  const kindOf = (e: HistoryEntry) => {
    if (e.kind === "original") return t("memorecardsAdmin.historyOriginalHint");
    if (e.kind === "importacao") return t("memorecardsAdmin.historyImport");
    return e.restoredFrom === ORIGINAL_VERSION
      ? t("memorecardsAdmin.historyRestoredFromOriginal")
      : t("memorecardsAdmin.historyRestoredFrom", { n: e.restoredFrom });
  };

  async function confirm() {
    if (!target) return;
    setBusy(true);
    setError(null);
    const r = await restoreMemorecardVersion(topicId, target.version).catch(() => null);
    if (r?.ok) {
      // To the editor, where the restored draft opens with its banner; the published cards are untouched.
      window.location.assign(`/admin/memorecards/${topicId}?ok=restaurado`);
      return;
    }
    setBusy(false);
    setError(t(`memorecardsAdmin.${RESTORE_ERROR_KEY[r && !r.ok ? r.error : "FAILED"]}`));
  }

  return (
    <section aria-labelledby="mc-history-title" className="rounded-2xl border border-border bg-surface-1 p-4 sm:p-6">
      <h2 id="mc-history-title" className="flex items-center gap-2 text-lg font-semibold">
        <History className="h-5 w-5 text-brand-text" aria-hidden />
        {t("memorecardsAdmin.historyTitle")}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("memorecardsAdmin.historyIntro")}</p>

      {entries.length === 0 ? (
        <p className="mt-4 rounded-lg bg-surface-2 p-3 text-sm text-muted-foreground">{t("memorecardsAdmin.historyEmpty")}</p>
      ) : (
        <ol className="mt-4 space-y-3">
          {entries.map((e) => (
            <li key={e.version} className="rounded-xl border border-border bg-background p-3" data-testid={`history-${e.version}`}>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {labelOf(e)}
                    {e.isCurrent && (
                      <span className="rounded-full bg-brand-muted px-2 py-0.5 text-xs font-medium text-brand-text">
                        {t("memorecardsAdmin.historyCurrent")}
                      </span>
                    )}
                    {!e.isCurrent && e.sameAsCurrent && (
                      <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {t("memorecardsAdmin.historySame")}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {kindOf(e)}
                    {e.publishedAt && ` · ${whenBR(e.publishedAt)}`}
                    {e.publishedBy && authors[e.publishedBy] && ` · ${t("memorecardsAdmin.historyBy", { name: authors[e.publishedBy] })}`}
                    {` · ${t("memorecardsAdmin.cardCount", { count: e.cards.length })}`}
                  </p>
                  {e.cards.length > 0 && <Thumbs cards={e.cards} />}
                </div>
                <button
                  type="button"
                  disabled={hasDraft || e.sameAsCurrent}
                  onClick={() => {
                    setError(null);
                    setTarget(e);
                  }}
                  aria-label={t("memorecardsAdmin.historyRestoreAria", { label: labelOf(e) })}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  {t("memorecardsAdmin.historyRestore")}
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {hasDraft && entries.length > 0 && <p className="mt-3 text-sm text-muted-foreground">{t("memorecardsAdmin.historyBlockedDraft")}</p>}

      {target && (
        <ConfirmDialog
          title={t("memorecardsAdmin.restoreTitle", { label: labelOf(target) })}
          confirmLabel={t("memorecardsAdmin.restoreConfirm")}
          busyLabel={t("memorecardsAdmin.restoring")}
          busy={busy}
          error={error}
          onConfirm={() => void confirm()}
          onCancel={() => setTarget(null)}
        >
          <p className="font-medium text-foreground">{t("memorecardsAdmin.restoreBodyReplaced", { count: publishedCount })}</p>
          <p className="font-medium text-foreground">{t("memorecardsAdmin.restoreBodyNext", { count: target.cards.length })}</p>
          {target.cards.length === 0 && <p>{t("memorecardsAdmin.restoreBodyEmpty")}</p>}
          <p>{t("memorecardsAdmin.restoreBodyNote")}</p>
          {target.cards.length > 0 && <Thumbs cards={target.cards} />}
        </ConfirmDialog>
      )}
    </section>
  );
}
