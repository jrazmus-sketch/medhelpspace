"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, Check, Eye, ImagePlus, Loader2, Lock, Replace, RotateCcw, Trash2 } from "lucide-react";
import { discardMemorecardDraft, saveMemorecardDraft, uploadMemorecardDraftImage } from "@/actions/memorecard-drafts";
import { ConfirmDialog } from "@/components/admin/memorecards/confirm-dialog";
import { PublishMemorecardDialog } from "@/components/admin/memorecards/publish-memorecard-dialog";
import {
  ALLOWED_IMAGE_MIME,
  MAX_DRAFT_CARDS,
  MAX_IMAGE_BYTES,
  ORIGINAL_VERSION,
  UPLOAD_ERROR_KEY,
  isNewDraftCard,
  publishedAsDraft,
  sameAsPublished,
  type HistoryEntry,
  type MemorecardDraftCard,
  type PublishedCard,
} from "@/lib/memorecards-drafts-shared";
import { HistorySection } from "./history-section";

export type EditorDraftCard = { card: MemorecardDraftCard; src: string };
export type EditorNotice = "publicado" | "descartado" | "restaurado" | null;

type Item = { uid: number; card: MemorecardDraftCard; src: string };
type SaveState = "idle" | "pending" | "saving" | "saved" | "error" | "conflict";

const AUTOSAVE_MS = 900;

/** The image's own size in pixels, measured here (the server only checks they are whole numbers of 1..32767). */
function measureImage(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export function MemorecardsEditorClient({
  topicId,
  title,
  specialtyName,
  themeStatus,
  published,
  draft,
  emptyPublishOk,
  history,
  authors,
  notice,
}: {
  topicId: number;
  title: string;
  specialtyName: string | null;
  themeStatus: string;
  published: PublishedCard[];
  /** `restoredFrom` = the version a restoration started this draft from (null: an ordinary draft). */
  draft: { revision: number; restoredFrom: number | null; cards: EditorDraftCard[] } | null;
  /** The draft is the restoration of a version with no cards: publishing the empty list takes the theme back to "Em breve". */
  emptyPublishOk: boolean;
  history: HistoryEntry[];
  authors: Record<string, string>;
  notice: EditorNotice;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const nextUid = useRef(draft?.cards.length ?? 0);
  const [items, setItems] = useState<Item[]>(() => (draft?.cards ?? []).map((c, i) => ({ uid: i + 1, card: c.card, src: c.src })));
  const itemsRef = useRef(items);
  const [revision, setRevision] = useState(draft?.revision ?? 0);
  const revisionRef = useRef(revision);
  const [saveState, setSaveState] = useState<SaveState>(draft ? "saved" : "idle");
  const dirty = useRef(false);
  const conflict = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());

  const [upload, setUpload] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"publish" | "discard" | "removeAll" | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const addInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceUid = useRef<number | null>(null);

  const hasDraft = revision > 0;
  const cards = items.map((i) => i.card);
  const unchanged = hasDraft && sameAsPublished(cards, published);
  const newCount = cards.filter(isNewDraftCard).length;
  const restoredFrom = draft?.restoredFrom ?? null;
  const publishedUrls = new Set(published.map((c) => c.image_url));

  // ── autosave: compare-and-set on the revision, one request at a time ──────────────────────────────────────────
  const save = useCallback(async () => {
    if (!dirty.current || conflict.current || revisionRef.current === 0) return;
    dirty.current = false;
    setSaveState("saving");
    const r = await saveMemorecardDraft(topicId, itemsRef.current.map((i) => i.card), revisionRef.current).catch(() => null);
    if (r?.ok) {
      revisionRef.current = r.revision;
      setRevision(r.revision);
      setSaveState(dirty.current ? "pending" : "saved");
      return;
    }
    if (r && !r.ok && (r.error === "DRAFT_CHANGED" || r.error === "NOT_FOUND")) {
      conflict.current = true;
      setSaveState("conflict");
      return;
    }
    dirty.current = true;
    setSaveState("error");
  }, [topicId]);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    chain.current = chain.current.then(save);
    return chain.current;
  }, [save]);

  function mutate(next: Item[]) {
    itemsRef.current = next;
    setItems(next);
    dirty.current = true;
    setSaveState("pending");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
  }

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && dirty.current) void flush();
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [flush]);

  // ── upload: new images go to the protected bucket; the draft names them ───────────────────────────────────────
  async function addFiles(files: File[], replacing: number | null) {
    if (conflict.current || files.length === 0) return;
    setMessage(null);
    const errors: string[] = [];
    let done = 0;
    setUpload({ done, total: files.length });
    for (const file of files) {
      if (replacing == null && itemsRef.current.length >= MAX_DRAFT_CARDS) break;
      let error: string | null = null;
      if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(file.type)) error = t("memorecardsAdmin.uploadErrorBadType");
      else if (file.size > MAX_IMAGE_BYTES) error = t("memorecardsAdmin.uploadErrorTooLarge");
      else if (file.size === 0) error = t("memorecardsAdmin.uploadErrorEmpty");
      const size = error ? null : await measureImage(file);
      if (!error && !size) error = t("memorecardsAdmin.uploadErrorBadSize");
      if (!error && size) {
        const fd = new FormData();
        fd.set("topicId", String(topicId));
        fd.set("file", file);
        fd.set("width", String(size.width));
        fd.set("height", String(size.height));
        const r = await uploadMemorecardDraftImage(fd).catch(() => null);
        if (r?.ok) {
          const base = itemsRef.current;
          if (replacing != null) {
            mutate(base.map((it) => (it.uid === replacing ? { uid: it.uid, card: r.card, src: r.url } : it)));
          } else {
            mutate([...base, { uid: ++nextUid.current, card: r.card, src: r.url }]);
          }
        } else {
          error = t(`memorecardsAdmin.${UPLOAD_ERROR_KEY[r && !r.ok ? r.error : "upload_failed"]}`);
        }
      }
      if (error) errors.push(`${file.name}: ${error}`);
      setUpload({ done: ++done, total: files.length });
    }
    setUpload(null);
    if (errors.length) setMessage(errors.join(" "));
  }

  function move(index: number, delta: number) {
    const list = [...itemsRef.current];
    const j = index + delta;
    if (j < 0 || j >= list.length) return;
    [list[index], list[j]] = [list[j], list[index]];
    mutate(list);
  }

  const removeAt = (index: number) => mutate(itemsRef.current.filter((_, i) => i !== index));

  // ── draft lifecycle ────────────────────────────────────────────────────────────────────────────────────────────
  async function createDraft(mode: "copy" | "empty") {
    setCreating(true);
    setMessage(null);
    const r = await saveMemorecardDraft(topicId, mode === "copy" ? publishedAsDraft(published) : [], 0).catch(() => null);
    if (r?.ok || (r && !r.ok && r.error === "DRAFT_CHANGED")) {
      window.location.assign(`/admin/memorecards/${topicId}`);
      return;
    }
    setCreating(false);
    setMessage(t("memorecardsAdmin.errorFailed"));
  }

  async function openPreview() {
    await flush();
    if (conflict.current) return;
    router.push(`/admin/memorecards/${topicId}/previa`);
  }

  async function openPublish() {
    await flush();
    if (conflict.current) return;
    setDialogError(null);
    setDialog("publish");
  }

  async function discard() {
    setBusy(true);
    setDialogError(null);
    const r = await discardMemorecardDraft(topicId, revisionRef.current).catch(() => null);
    if (r?.ok) {
      dirty.current = false;
      window.location.assign(`/admin/memorecards/${topicId}?ok=descartado`);
      return;
    }
    setBusy(false);
    setDialogError(t(r && !r.ok && r.error === "DRAFT_CHANGED" ? "memorecardsAdmin.errorDraftChanged" : "memorecardsAdmin.errorFailed"));
  }

  const saveLine =
    saveState === "saving"
      ? t("memorecardsAdmin.saving")
      : saveState === "pending"
        ? t("memorecardsAdmin.unsaved")
        : saveState === "saved"
          ? t("memorecardsAdmin.saved")
          : saveState === "error"
            ? t("memorecardsAdmin.saveError")
            : "";
  const emptyBlocked = items.length === 0 && !emptyPublishOk;
  const publishBlocked = !hasDraft || emptyBlocked || unchanged || upload != null || saveState === "conflict";
  const publishWhy = !hasDraft ? null : emptyBlocked ? t("memorecardsAdmin.needCards") : unchanged ? t("memorecardsAdmin.noChanges") : null;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <button
          type="button"
          onClick={() => router.push("/admin/memorecards")}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("memorecardsAdmin.backToList")}
        </button>
        <h1 className="mt-1 break-words text-2xl font-bold">{title}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {[specialtyName, t("memorecardsAdmin.title")].filter(Boolean).join(" · ")}
          {themeStatus !== "publish" && ` · ${t("memorecardsAdmin.themeNotPublished")}`}
        </p>
      </div>

      {notice && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-brand/40 bg-brand/5 p-3 text-sm" data-testid="notice">
          <Check className="h-4 w-4 shrink-0" aria-hidden />
          {t(notice === "publicado" ? "memorecardsAdmin.noticePublished" : notice === "descartado" ? "memorecardsAdmin.noticeDiscarded" : "memorecardsAdmin.noticeRestored")}
        </p>
      )}
      {themeStatus !== "publish" && (
        <p className="rounded-xl bg-surface-2 p-3 text-sm text-muted-foreground">{t("memorecardsAdmin.themeNotPublishedNote")}</p>
      )}

      {/* ── what students see now ── */}
      <section aria-labelledby="mc-published-title" className="rounded-2xl border border-border bg-surface-1 p-4 sm:p-6">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
          <h2 id="mc-published-title" className="text-lg font-semibold">
            {t("memorecardsAdmin.publishedNow")}
          </h2>
          <span className="text-sm text-muted-foreground">{t("memorecardsAdmin.cardCount", { count: published.length })}</span>
        </div>
        {published.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">{t("memorecardsAdmin.publishedEmpty")}</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-muted-foreground">{t("memorecardsAdmin.publishedNowHint")}</p>
            <ol className="mt-3 flex flex-wrap gap-2" data-testid="published-thumbs">
              {published.map((c, i) => (
                <li key={`${c.image_url}-${i}`} className="relative h-20 w-20 overflow-hidden rounded-lg bg-surface-2 ring-1 ring-border">
                  {/* eslint-disable-next-line @next/next/no-img-element -- CDN image at its own size; next/image adds nothing here */}
                  <img src={c.image_url} width={c.width} height={c.height} alt={t("memorecardsAdmin.cardLabel", { n: i + 1 })} loading="lazy" className="h-full w-full object-contain" />
                  <span className="absolute left-1 top-1 rounded bg-background/80 px-1 text-[11px] font-semibold tabular-nums">{i + 1}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      {/* ── the draft ── */}
      <section aria-labelledby="mc-draft-title" className="rounded-2xl border border-border bg-surface-1 p-4 sm:p-6">
        <h2 id="mc-draft-title" className="flex items-center gap-2 text-lg font-semibold">
          {t("memorecardsAdmin.draftTitle")}
          {hasDraft && (
            <span className="rounded-full bg-brand-muted px-2 py-0.5 text-xs font-medium text-brand-text">{t("memorecardsAdmin.draftBadge")}</span>
          )}
        </h2>

        {!hasDraft ? (
          <div className="mt-3 space-y-3">
            <p className="text-sm font-medium">{t("memorecardsAdmin.noDraftTitle")}</p>
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {t("memorecardsAdmin.noDraftText")}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={creating}
                onClick={() => void createDraft(published.length > 0 ? "copy" : "empty")}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {creating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                {published.length > 0 ? t("memorecardsAdmin.createFromPublished") : t("memorecardsAdmin.createDraft")}
              </button>
              {published.length > 0 && (
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void createDraft("empty")}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:opacity-60"
                >
                  {t("memorecardsAdmin.createEmpty")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-3 space-y-4">
            {restoredFrom != null && (
              <p role="status" className="flex items-start gap-2 rounded-lg border border-brand/40 bg-brand/5 p-3 text-sm" data-testid="restored-banner">
                <RotateCcw className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                {restoredFrom === ORIGINAL_VERSION ? t("memorecardsAdmin.restoredBannerOriginal") : t("memorecardsAdmin.restoredBanner", { n: restoredFrom })}
              </p>
            )}
            <p className="text-sm text-muted-foreground">{t("memorecardsAdmin.draftHint")}</p>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <input
                ref={addInput}
                type="file"
                multiple
                accept={ALLOWED_IMAGE_MIME.join(",")}
                className="hidden"
                data-testid="add-input"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void addFiles(files, null);
                }}
              />
              <input
                ref={replaceInput}
                type="file"
                accept={ALLOWED_IMAGE_MIME.join(",")}
                className="hidden"
                data-testid="replace-input"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []).slice(0, 1);
                  e.target.value = "";
                  const uid = replaceUid.current;
                  replaceUid.current = null;
                  if (uid != null) void addFiles(files, uid);
                }}
              />
              <button
                type="button"
                disabled={upload != null || saveState === "conflict"}
                onClick={() => addInput.current?.click()}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {upload ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ImagePlus className="h-4 w-4" aria-hidden />}
                {upload ? t("memorecardsAdmin.uploading", upload) : t("memorecardsAdmin.addImages")}
              </button>
              {items.length > 0 && (
                <button
                  type="button"
                  disabled={upload != null}
                  onClick={() => {
                    setDialogError(null);
                    setDialog("removeAll");
                  }}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                  {t("memorecardsAdmin.removeAll")}
                </button>
              )}
              <span role="status" aria-live="polite" className="text-sm text-muted-foreground sm:ml-auto" data-testid="save-state">
                {saveLine}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">{t("memorecardsAdmin.addImagesHint")}</p>

            {saveState === "conflict" && (
              <div role="alert" className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
                <span className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  {t("memorecardsAdmin.conflict")}
                </span>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-destructive px-4 font-medium"
                >
                  {t("memorecardsAdmin.reload")}
                </button>
              </div>
            )}
            {message && (
              <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {message}
              </p>
            )}

            {items.length === 0 ? (
              <p className="rounded-lg bg-surface-2 p-3 text-sm text-muted-foreground">
                {emptyPublishOk ? t("memorecardsAdmin.restoredEmptyNote") : t("memorecardsAdmin.emptyDraft")}
              </p>
            ) : (
              <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="draft-cards">
                {items.map((it, index) => {
                  const n = index + 1;
                  const fresh = isNewDraftCard(it.card);
                  return (
                    <li key={it.uid} className="flex flex-col overflow-hidden rounded-xl border border-border bg-background" data-testid="draft-card">
                      <div className="relative flex h-48 items-center justify-center bg-surface-2 p-2">
                        {it.src ? (
                          // eslint-disable-next-line @next/next/no-img-element -- admin thumbnail at its own size; next/image adds nothing here
                          <img src={it.src} width={it.card.width} height={it.card.height} alt={t("memorecardsAdmin.cardLabel", { n })} className="max-h-full max-w-full object-contain" />
                        ) : (
                          <AlertTriangle className="h-6 w-6 text-muted-foreground" aria-hidden />
                        )}
                        <span
                          className={
                            "absolute left-2 top-2 rounded-full px-2 py-0.5 text-xs font-medium " +
                            (fresh ? "bg-brand text-brand-fg" : "bg-background/90 text-muted-foreground")
                          }
                        >
                          {fresh
                            ? t("memorecardsAdmin.badgeNew")
                            : !isNewDraftCard(it.card) && !publishedUrls.has(it.card.image_url)
                              ? t("memorecardsAdmin.badgeVersion")
                              : t("memorecardsAdmin.badgePublished")}
                        </span>
                      </div>
                      <div className="space-y-2 p-3">
                        <div>
                          <p className="text-sm font-semibold">{t("memorecardsAdmin.cardLabel", { n })}</p>
                          <p className="break-words text-xs text-muted-foreground">
                            {t("memorecardsAdmin.size", { w: it.card.width, h: it.card.height })}
                            {isNewDraftCard(it.card) && it.card.filename ? ` · ${it.card.filename}` : ""}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                            aria-label={t("memorecardsAdmin.moveUpAria", { n })}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-foreground transition-colors hover:border-foreground/30 disabled:opacity-40"
                          >
                            <ArrowUp className="h-4 w-4" aria-hidden />
                          </button>
                          <button
                            type="button"
                            disabled={index === items.length - 1}
                            onClick={() => move(index, 1)}
                            aria-label={t("memorecardsAdmin.moveDownAria", { n })}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-foreground transition-colors hover:border-foreground/30 disabled:opacity-40"
                          >
                            <ArrowDown className="h-4 w-4" aria-hidden />
                          </button>
                          <button
                            type="button"
                            disabled={upload != null}
                            onClick={() => {
                              replaceUid.current = it.uid;
                              replaceInput.current?.click();
                            }}
                            aria-label={t("memorecardsAdmin.replaceAria", { n })}
                            title={t("memorecardsAdmin.replaceHint")}
                            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:opacity-50"
                          >
                            <Replace className="h-4 w-4" aria-hidden />
                            {t("memorecardsAdmin.replace")}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeAt(index)}
                            aria-label={t("memorecardsAdmin.removeAria", { n })}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-destructive transition-colors hover:border-destructive/50"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:flex-wrap sm:items-center">
              <button
                type="button"
                onClick={() => void openPreview()}
                disabled={saveState === "conflict"}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:opacity-50"
              >
                <Eye className="h-4 w-4" aria-hidden />
                {t("memorecardsAdmin.preview")}
              </button>
              <button
                type="button"
                disabled={publishBlocked}
                onClick={() => void openPublish()}
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {t("memorecardsAdmin.publish")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDialogError(null);
                  setDialog("discard");
                }}
                className="inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 sm:ml-auto"
              >
                {t("memorecardsAdmin.discard")}
              </button>
            </div>
            {publishWhy && <p className="text-sm text-muted-foreground">{publishWhy}</p>}
          </div>
        )}
      </section>

      <HistorySection topicId={topicId} entries={history} authors={authors} publishedCount={published.length} hasDraft={hasDraft} />

      {dialog === "publish" && (
        <PublishMemorecardDialog
          topicId={topicId}
          revision={revision}
          publishedCount={published.length}
          draftCount={items.length}
          newCount={newCount}
          onClose={() => setDialog(null)}
          onDone={(outcome) => {
            if (outcome === "published") {
              dirty.current = false;
              window.location.assign(`/admin/memorecards/${topicId}?ok=publicado`);
            } else {
              conflict.current = true;
              setSaveState("conflict");
              setDialog(null);
            }
          }}
        />
      )}
      {dialog === "discard" && (
        <ConfirmDialog
          title={t("memorecardsAdmin.discardTitle")}
          confirmLabel={t("memorecardsAdmin.discard")}
          busyLabel={t("memorecardsAdmin.discarding")}
          destructive
          busy={busy}
          error={dialogError}
          onConfirm={() => void discard()}
          onCancel={() => setDialog(null)}
        >
          <p>{t("memorecardsAdmin.discardBody")}</p>
        </ConfirmDialog>
      )}
      {dialog === "removeAll" && (
        <ConfirmDialog
          title={t("memorecardsAdmin.removeAllTitle")}
          confirmLabel={t("memorecardsAdmin.removeAll")}
          busyLabel={t("memorecardsAdmin.removeAll")}
          destructive
          onConfirm={() => {
            mutate([]);
            setDialog(null);
          }}
          onCancel={() => setDialog(null)}
        >
          <p>{t("memorecardsAdmin.removeAllBody")}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
