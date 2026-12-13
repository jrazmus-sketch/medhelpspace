"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Lock, Upload, Loader2 } from "lucide-react";
import {
  discardPendingLessonAudio,
  getDraftAudioUrl,
  publishPendingLessonAudio,
  restoreLessonAudio,
  uploadPendingLessonAudio,
} from "@/actions/draft-audio";
import { isDraftAudioRef, type AudioHistoryEntry, type PendingAudio } from "@/lib/content-drafts/shared";

const whenBR = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));

/**
 * Plays a lesson's audio in the editor. A protected one (`rascunho-audio:`, Etapa 4) gets a signed address valid for
 * one hour and is labelled as not yet published.
 */
export function LessonAudioPreview({ url }: { url: string }) {
  const { t } = useTranslation();
  const protectedRef = isDraftAudioRef(url);
  const [signed, setSigned] = useState<string | null>(null);
  useEffect(() => {
    if (!protectedRef) return;
    let live = true;
    void getDraftAudioUrl(url).then((r) => {
      if (live) setSigned(r.ok ? r.url : null);
    });
    return () => {
      live = false;
    };
  }, [url, protectedRef]);
  if (!protectedRef) return <audio controls src={url} className="w-full" preload="none" />;
  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-surface-2/40 p-3" data-testid="protected-audio">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Lock className="h-4 w-4 shrink-0" aria-hidden />
        {t("protectedAudio.draftLabel")}
      </p>
      {signed ? <audio controls src={signed} className="w-full" preload="none" /> : <p className="text-xs text-muted-foreground">{t("common.loading")}</p>}
    </div>
  );
}

/**
 * AudioCards (no draft): a new audio waits, protected, until "Publicar áudio"; "Descartar" drops it. The published
 * audio never changes before that. Earlier recordings stay on the CDN and can be restored.
 */
export function PendingAudioPanel({
  lessonId,
  currentUrl,
  initialPending,
  history,
  onAudioChanged,
}: {
  /** The lesson's published address changed (published or restored): the editor's own copy follows it, so a later
   *  "Salvar" never writes the old address back. */
  onAudioChanged?: (url: string) => void;
  lessonId: number;
  currentUrl: string | null;
  initialPending: PendingAudio | null;
  history: AudioHistoryEntry[];
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingAudio | null>(initialPending);
  const [busy, setBusy] = useState<"upload" | "publish" | "discard" | "restore" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);

  async function upload(file: File) {
    setBusy("upload");
    setMessage(null);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("lessonId", String(lessonId));
    try {
      const r = await uploadPendingLessonAudio(fd);
      if (r.ok) setPending(r.pending);
      else setMessage({ kind: "error", text: t("audioUpload.errorUploadFailed") });
    } catch {
      setMessage({ kind: "error", text: t("audioUpload.errorUploadFailed") });
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }
  async function publish() {
    setBusy("publish");
    setMessage(null);
    try {
      const r = await publishPendingLessonAudio(lessonId);
      if (r.ok) {
        setPending(null);
        setConfirmPublish(false);
        onAudioChanged?.(r.url);
        setMessage({ kind: "ok", text: t("protectedAudio.published") });
        router.refresh();
      } else setMessage({ kind: "error", text: t("protectedAudio.publishFailed") });
    } finally {
      setBusy(null);
    }
  }
  async function discard() {
    setBusy("discard");
    try {
      await discardPendingLessonAudio(lessonId);
      setPending(null);
    } finally {
      setBusy(null);
    }
  }
  async function restore(url: string) {
    setBusy("restore");
    setMessage(null);
    try {
      const r = await restoreLessonAudio(lessonId, url);
      if (r.ok) {
        onAudioChanged?.(url);
        setMessage({ kind: "ok", text: t("protectedAudio.restored") });
        router.refresh();
      } else setMessage({ kind: "error", text: t("protectedAudio.restoreFailed") });
    } finally {
      setBusy(null);
    }
  }

  // The addresses this lesson had before, newest first, without the one in use now.
  const earlier = [...new Set(history.flatMap((h) => [h.previousUrl, h.newUrl]).filter((u): u is string => !!u && u !== currentUrl))];

  return (
    <div className="space-y-3" data-testid="pending-audio-panel">
      {currentUrl ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("protectedAudio.publishedLabel")}</p>
          <audio controls src={currentUrl} className="w-full" preload="none" />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("protectedAudio.noPublished")}</p>
      )}

      {pending ? (
        <div className="space-y-2 rounded-lg border border-border bg-surface-2/40 p-3" data-testid="pending-audio">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <Lock className="h-4 w-4 shrink-0" aria-hidden />
            {t("protectedAudio.pendingLabel", { filename: pending.filename })}
          </p>
          <p className="text-xs text-muted-foreground">{t("protectedAudio.pendingHint")}</p>
          {pending.url && <audio controls src={pending.url} className="w-full" preload="none" />}
          {confirmPublish ? (
            <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
              <p>{t("protectedAudio.confirmPublish")}</p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" disabled={busy != null} onClick={() => setConfirmPublish(false)} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm">
                  {t("protectedAudio.back")}
                </button>
                <button type="button" disabled={busy != null} onClick={publish} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg disabled:opacity-60">
                  {busy === "publish" ? t("common.loading") : t("protectedAudio.publish")}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy != null} onClick={() => setConfirmPublish(true)} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg disabled:opacity-60">
                {t("protectedAudio.publish")}
              </button>
              <button type="button" disabled={busy != null} onClick={discard} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm disabled:opacity-60">
                {busy === "discard" ? t("common.loading") : t("protectedAudio.discard")}
              </button>
            </div>
          )}
        </div>
      ) : null}

      <div className="space-y-1.5">
        <input
          ref={inputRef}
          type="file"
          accept="audio/mpeg,audio/mp3,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/ogg,audio/webm,.mp3,.m4a,.aac,.wav,.ogg,.webm"
          className="sr-only"
          id={`pending-audio-${lessonId}`}
          disabled={busy != null}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
        <button
          type="button"
          disabled={busy != null}
          onClick={() => inputRef.current?.click()}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface-2 px-4 text-sm font-medium disabled:opacity-50"
        >
          {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          {busy === "upload" ? t("audioUpload.uploading") : pending ? t("protectedAudio.replacePending") : t("protectedAudio.upload")}
        </button>
        <p className="text-xs text-muted-foreground">{t("audioUpload.hintProtected")}</p>
      </div>

      {earlier.length > 0 && (
        <details className="text-sm" data-testid="audio-history">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">{t("protectedAudio.historyTitle", { count: earlier.length })}</summary>
          <ul className="space-y-2">
            {earlier.map((u) => {
              const when = history.find((h) => h.previousUrl === u || h.newUrl === u)?.changedAt;
              return (
                <li key={u} className="space-y-1 rounded-lg border border-border p-2">
                  {when && <p className="text-xs text-muted-foreground">{t("protectedAudio.historyWhen", { when: whenBR(when) })}</p>}
                  <audio controls src={u} className="w-full" preload="none" />
                  <button type="button" disabled={busy != null} onClick={() => restore(u)} className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm disabled:opacity-60">
                    {t("protectedAudio.restore")}
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {message && <p className={message.kind === "error" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{message.text}</p>}
    </div>
  );
}
