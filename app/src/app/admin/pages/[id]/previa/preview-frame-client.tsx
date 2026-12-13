"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { ArrowLeft, Eye, History, Info, Monitor, Moon, Smartphone, Sun, Tablet } from "lucide-react";
import { PublishDialog, type PublishOutcome } from "@/components/admin/content-draft/publish-dialog";
import { RestoreDialog } from "@/components/admin/content-draft/restore-dialog";
import { previewRouteFor } from "@/lib/content-drafts/shared";
import { ORIGINAL_VERSION, RESTORE_ERROR_TEXT, versionPreviewQuery, type HistoryEntry, type RestorePlan } from "@/lib/content-drafts/versions";
import { cn } from "@/lib/utils";

// The widths promised in the plan (Karina 2026-12-10): the frame IS that wide, so the page lays out exactly as on
// the device; on a narrower screen the frame is scaled down to fit, never re-flowed.
const DEVICES = [
  { key: "desktop", width: 1280, height: 800, label: "frameDesktop", Icon: Monitor },
  { key: "tablet", width: 820, height: 1180, label: "frameTablet", Icon: Tablet },
  { key: "mobile", width: 390, height: 844, label: "frameMobile", Icon: Smartphone },
] as const;
type DeviceKey = (typeof DEVICES)[number]["key"];

export function PreviewFrameClient({
  pageId,
  title,
  revision,
  statusChange,
  removedTitles,
  questionPage = false,
  deckPage = false,
  retiredCards = 0,
  version = null,
}: {
  pageId: number;
  title: string;
  /** null = the page has no draft (the frame shows the published page). */
  revision: number | null;
  statusChange: "publish" | "draft" | null;
  removedTitles: string[];
  questionPage?: boolean;
  /** Flashcards deck (Etapa 4). */
  deckPage?: boolean;
  retiredCards?: number;
  /** Etapa 6: the frame shows a past version (the page as it was published by it) instead of the draft. */
  version?: { number: number; entry: Omit<HistoryEntry, "current">; plan: RestorePlan } | null;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [device, setDevice] = useState<DeviceKey>("desktop");
  const [tema, setTema] = useState<"claro" | "escuro">("claro");
  const [publishing, setPublishing] = useState(false);
  const [draftChanged, setDraftChanged] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const holderRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);

  // On a phone the 1280px "Computador" frame would shrink to a quarter: the first measurement
  // starts it on "Celular" there.
  const sizedRef = useRef(false);

  useEffect(() => {
    const el = holderRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setAvailable(el.clientWidth);
      if (!sizedRef.current) {
        sizedRef.current = true;
        if (window.innerWidth < 768) setDevice("mobile");
      }
    });
    ro.observe(el);
    setAvailable(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const d = DEVICES.find((x) => x.key === device) ?? DEVICES[0];
  const scale = available > 0 ? Math.min(1, available / d.width) : 1;
  const src = `${previewRouteFor(pageId)}?tema=${tema}${version ? `&${versionPreviewQuery(version.number)}` : ""}`;
  const editHref = `/admin/pages/${pageId}/edit`;
  const historyHref = `/admin/pages/${pageId}/historico`;
  const original = version?.number === ORIGINAL_VERSION;
  // "v3 · 12/12/2026 14:30" — what the banner and the confirmation call the version.
  const versionLabel = version
    ? original
      ? t("pageEdit.history.originalLabel")
      : `${t("pageEdit.history.versionLabel", { n: version.number })} · ${version.entry.when}`
    : "";
  // Why the version cannot be restored right now (the database's own dry run).
  const blockedText =
    version && !version.plan.ok
      ? t(`pageEdit.history.${version.plan.error === "SAME_AS_PUBLISHED" ? "previewIsCurrent" : RESTORE_ERROR_TEXT[version.plan.error]}`)
      : null;

  function onDone(outcome: PublishOutcome) {
    if (outcome === "published") {
      setPublishing(false);
      window.location.assign(`${editHref}?publicado=1`);
    } else {
      setDraftChanged(true);
    }
  }

  return (
    <div className="mx-auto max-w-[1340px] space-y-4">
      <div className="rounded-2xl border border-border bg-surface-1 p-4 sm:p-6">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Eye className="h-5 w-5 text-brand-text" />
            {t("pageEdit.draft.frameTitle")}
          </h1>
          <span className="text-sm text-muted-foreground">{t("pageEdit.draft.frameAdminOnly")}</span>
        </div>
        <p className="mt-1 truncate text-sm text-muted-foreground">{title}</p>

        {version && (
          <div role="status" className="mt-3 rounded-xl border border-brand/40 bg-brand/5 p-3 text-sm" data-testid="version-banner">
            <p className="flex items-start gap-2 font-semibold">
              <History className="mt-0.5 h-4 w-4 shrink-0 text-brand-text" />
              <span>
                {original
                  ? t("pageEdit.history.previewBannerOriginal")
                  : t("pageEdit.history.previewBanner", { label: versionLabel })}
              </span>
            </p>
            {!original && version.entry.author && (
              <p className="mt-0.5 text-muted-foreground">{t("pageEdit.history.by", { author: version.entry.author })}</p>
            )}
            <p className="mt-1 text-muted-foreground">{t("pageEdit.history.previewNote")}</p>
            {blockedText && <p className="mt-1 font-medium">{blockedText}</p>}
          </div>
        )}

        <div className="mt-4 flex flex-col items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 sm:flex-row sm:justify-center sm:gap-6">
          <div className="flex flex-wrap justify-center gap-1" role="group" aria-label={t("pageEdit.draft.frameTitle")}>
            {DEVICES.map(({ key, label, Icon }) => (
              <button
                key={key}
                type="button"
                aria-pressed={device === key}
                onClick={() => setDevice(key)}
                className={cn(
                  "inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors",
                  device === key ? "text-brand-text" : "text-foreground hover:text-brand-text",
                )}
              >
                <Icon className="h-4 w-4" />
                {t(`pageEdit.draft.${label}`)}
              </button>
            ))}
          </div>
          <div className="flex justify-center gap-1" role="group">
            {(["claro", "escuro"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={tema === v}
                onClick={() => setTema(v)}
                className={cn(
                  "inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors",
                  tema === v ? "text-brand-text" : "text-foreground hover:text-brand-text",
                )}
              >
                {v === "claro" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                {t(v === "claro" ? "pageEdit.draft.frameLight" : "pageEdit.draft.frameDark")}
              </button>
            ))}
          </div>
        </div>

        <div ref={holderRef} className="mt-4 flex w-full justify-center overflow-hidden">
          <div style={{ width: d.width * scale, height: d.height * scale }} className="shrink-0">
            <iframe
              key={`${device}-${tema}`}
              src={src}
              title={version ? t("pageEdit.history.frameIframeTitle") : t("pageEdit.draft.frameIframeTitle")}
              style={{ width: d.width, height: d.height, transform: `scale(${scale})`, transformOrigin: "top left" }}
              className="rounded-xl border border-border bg-background"
            />
          </div>
        </div>

        {!version && (
          <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            {revision == null ? t("pageEdit.draft.frameNoDraft") : t("pageEdit.draft.frameNote")}
          </p>
        )}
        {draftChanged && <p className="mt-2 text-sm text-destructive">{t("pageEdit.draft.errorDraftChanged")}</p>}

        <div className="mt-4 flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-between">
          <button
            type="button"
            onClick={() => router.push(version ? historyHref : editHref)}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30"
          >
            <ArrowLeft className="h-4 w-4" />
            {version ? t("pageEdit.history.back") : t("pageEdit.draft.frameBack")}
          </button>
          {version ? (
            <button
              type="button"
              disabled={!version.plan.ok}
              onClick={() => setRestoring(true)}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {t("pageEdit.history.restoreThis")}
            </button>
          ) : (
            <button
              type="button"
              disabled={revision == null || draftChanged}
              onClick={() => setPublishing(true)}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {t("pageEdit.draft.publish")}
            </button>
          )}
        </div>
      </div>

      {restoring && version && version.plan.ok && (
        <RestoreDialog
          pageId={pageId}
          version={version.number}
          label={versionLabel}
          summary={version.plan.summary}
          report={version.plan.report}
          onClose={() => setRestoring(false)}
        />
      )}

      {publishing && revision != null && (
        <PublishDialog
          pageId={pageId}
          revision={revision}
          statusChange={statusChange}
          removedTitles={removedTitles}
          questionPage={questionPage}
          deckPage={deckPage}
          retiredCards={retiredCards}
          onClose={() => setPublishing(false)}
          onDone={onDone}
        />
      )}
    </div>
  );
}
