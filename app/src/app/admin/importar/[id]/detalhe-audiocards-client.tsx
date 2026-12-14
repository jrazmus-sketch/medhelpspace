"use client";

// Importação I5 — one AudioCards import (Karina 2026-12-13). The audio files this import stored wait in protected
// storage; here they can be listened to next to the published audio, and published (the same function as "Publicar áudio":
// the file is copied to the CDN under a NEW name, the lesson points at it, the previous address stays in the lesson's
// audio history). Cancel discards only what this import stored and nobody replaced. Text, groups and the audio of any
// other AudioCard are never touched, and no audio is ever suspended.
// Reverting (I7, Karina 2026-12-14): "Preparar a reversão" changes nothing for the students. Each prepared AudioCard is
// listed with the audio it plays now and the audio that would come back (or "sem áudio" when it had none before the
// import); the editor listens, then confirms one by one or all together, or cancels the preparation.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Loader2, RotateCcw, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  cancelAudioImport,
  cancelAudioImportRevert,
  confirmAudioImportRevert,
  discardAudioImportItem,
  prepareAudioImportRevert,
  publishAudioImport,
} from "@/actions/importacao-audiocards";
import type { AudioImportItem, AudioPublishItemResult, AudioRevertItemResult } from "@/lib/import/tipos-audiocards";
import { isRevertPrepared, preparableItems, preparedView } from "@/lib/import/reversao-audiocards";
import { btnGhost, btnPrimary, fmtDate, warnText } from "../recursos-ui";

export type AcItemRow = AudioImportItem & {
  /** The AudioCard's published audio now. */
  currentUrl: string | null;
  /** Is the pending audio still the one this import stored? Signed address (one hour) when it is. */
  pending: "yes" | "changed" | "missing" | "n/a";
  pendingUrl: string | null;
};

type RevertAction = "prepare" | "confirm" | "cancel";

export type AcPageRow = { pageId: number; title: string; slug: string; pageStatus: string; status: "rascunho" | "publicada" | "cancelada"; items: AcItemRow[] };

export function AudiocardsDetailClient({
  imp,
  pages,
}: {
  imp: { id: number; createdAt: string; fileName: string; mode: "individual" | "lote"; status: string; totals: Record<string, number>; templateVersion: number | null };
  pages: AcPageRow[];
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [sel, setSel] = useState<Record<number, boolean>>({});
  const [results, setResults] = useState<Record<number, AudioPublishItemResult>>({});
  const [confirm, setConfirm] = useState<null | { kind: "publish"; ids: number[] } | { kind: "cancel" } | { kind: "revert-confirm"; ids: number[] } | { kind: "revert-cancel"; ids: number[] }>(null);
  const [reverted, setReverted] = useState<Record<number, { action: RevertAction; res: AudioRevertItemResult }>>({});

  const open = imp.status === "aberta";
  const all = pages.flatMap((p) => p.items.map((i) => ({ ...i, pageTitle: p.title })));
  const ready = (i: AcItemRow) => open && i.state === "guardado" && i.pending === "yes";
  const readyItems = all.filter(ready);
  const selectedIds = readyItems.filter((i) => sel[i.lesson_id]).map((i) => i.lesson_id);
  const byId = new Map(all.map((i) => [i.lesson_id, i]));
  const wasPublished = (i: AcItemRow) => i.state === "publicado" || i.state === "reversao_pendente";
  // I7: the audios this import published and that the AudioCard still plays (they can be prepared for restoration), and
  // the ones already prepared, waiting for the editor's confirmation
  const preparable = preparableItems(all);
  const prepared = all.filter(isRevertPrepared);
  const confirmable = prepared.filter((i) => preparedView(i, i.currentUrl).canConfirm);

  function publish(ids: number[]) {
    setConfirm(null);
    startTransition(async () => {
      const res = await publishAudioImport(imp.id, ids);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      setResults((r) => ({ ...r, ...Object.fromEntries(res.items.map((p) => [p.lessonId, p])) }));
      toast.success(t("importacao.audiocards.detail.published", { ok: res.items.filter((p) => p.result === "ok").length, total: res.items.length }));
      router.refresh();
    });
  }

  function cancel() {
    setConfirm(null);
    startTransition(async () => {
      const res = await cancelAudioImport(imp.id);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      toast.success(t("importacao.audiocards.detail.cancelled", { discarded: res.discarded.length, kept: res.kept.length }));
      router.refresh();
    });
  }

  /** Step 1: PREPARES the restoration. Nothing changes for the students. */
  function prepareRevert() {
    startTransition(async () => {
      const res = await prepareAudioImportRevert(imp.id);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      noteRevert("prepare", res.items);
      toast.success(t("importacao.audiocards.revert.preparedDone", { count: res.items.filter((p) => p.result === "ok").length }));
      router.refresh();
    });
  }

  /** Step 2: the editor confirmed (after listening): the restoration takes effect for the students. */
  function confirmRevert(ids: number[]) {
    setConfirm(null);
    startTransition(async () => {
      const res = await confirmAudioImportRevert(imp.id, ids);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      noteRevert("confirm", res.items);
      toast.success(t("importacao.audiocards.revert.restoredDone", { count: res.items.filter((p) => p.result === "ok").length }));
      router.refresh();
    });
  }

  function cancelRevert(ids: number[]) {
    setConfirm(null);
    startTransition(async () => {
      const res = await cancelAudioImportRevert(imp.id, ids);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      noteRevert("cancel", res.items);
      toast.success(t("importacao.audiocards.revert.cancelledDone", { count: res.items.filter((p) => p.result === "ok").length }));
      router.refresh();
    });
  }

  function noteRevert(action: RevertAction, items: AudioRevertItemResult[]) {
    setReverted((r) => ({ ...r, ...Object.fromEntries(items.map((p) => [p.lessonId, { action, res: p }])) }));
  }

  /** The message key of one result: what was done (ok) or why it was refused. */
  const revertKey = (n: { action: RevertAction; res: AudioRevertItemResult }) =>
    n.res.result !== "ok" ? n.res.result : n.action === "prepare" ? "prepared" : n.action === "cancel" ? "cancelled" : n.res.kind === "no_audio" ? "restoredNone" : "restored";

  function discard(lessonId: number) {
    startTransition(async () => {
      const res = await discardAudioImportItem(imp.id, lessonId);
      if (!res.ok) {
        toast.error(t(`importacao.audiocards.detail.discardErr.${res.error}`, { defaultValue: t("importacao.audiocards.uploadErrors.FAILED") }));
        return;
      }
      toast.success(t("importacao.audiocards.detail.discarded"));
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="space-y-1">
        <Link href="/admin/importar" className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline">{t("importacao.detail.back")}</Link>
        <h1 className="break-words text-2xl font-bold">{t("importacao.detail.title", { id: imp.id })}</h1>
        <p className="break-words text-sm text-muted-foreground">
          {imp.fileName} · {fmtDate(imp.createdAt)} · {t(`importacao.modes.${imp.mode}`)} · {t(`importacao.importStatus.${imp.status}`)}
        </p>
        <p className="text-sm">{(["novo", "alterado", "sem_alteracoes", "conferencia", "erro"] as const).map((s) => `${t(`importacao.status.${s}`)}: ${imp.totals[s] ?? 0}`).join(" · ")}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} disabled={pending || selectedIds.length === 0} onClick={() => setConfirm({ kind: "publish", ids: selectedIds })}>
          {t("importacao.audiocards.detail.publishSelected", { count: selectedIds.length })}
        </button>
        <button type="button" className={btnGhost} disabled={pending || readyItems.length === 0} onClick={() => setConfirm({ kind: "publish", ids: readyItems.map((i) => i.lesson_id) })}>
          {t("importacao.audiocards.detail.publishAll", { count: readyItems.length })}
        </button>
        {open && (
          <button type="button" className={cn(btnGhost, "text-destructive")} disabled={pending} onClick={() => setConfirm({ kind: "cancel" })}>
            <XCircle className="h-4 w-4" />
            {t("importacao.detail.cancel")}
          </button>
        )}
        {pending && <Loader2 className="h-5 w-5 animate-spin self-center" />}
      </div>
      <p className="text-xs text-muted-foreground">{t("importacao.audiocards.detail.rules")}</p>

      <ul className="space-y-3">
        {pages.map((p) => (
          <li key={p.pageId} className="space-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
            <div className="flex flex-wrap items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="break-words font-medium">{p.title}</p>
                <p className="text-xs text-muted-foreground">{p.slug}</p>
              </div>
              <span className="text-sm">{t(`importacao.pageStatus.${p.status}`)}</span>
              <Link className={btnGhost} href={`/admin/pages/${p.pageId}/edit`}>
                <ExternalLink className="h-4 w-4" />
                {t("importacao.detail.editor")}
              </Link>
            </div>

            <ul className="space-y-3">
              {p.items.map((i) => {
                const r = results[i.lesson_id];
                return (
                  <li key={i.lesson_id} className="space-y-2 rounded-lg border border-border bg-background p-3">
                    <div className="flex flex-wrap items-start gap-2">
                      <label className="flex min-h-11 min-w-11 items-center justify-center">
                        <input type="checkbox" className="h-5 w-5" disabled={!ready(i) || pending} checked={!!sel[i.lesson_id] && ready(i)} onChange={(e) => setSel((s) => ({ ...s, [i.lesson_id]: e.target.checked }))} aria-label={t("importacao.audiocards.detail.select")} />
                      </label>
                      <div className="min-w-0 flex-1">
                        <p className="break-words font-medium">{i.topic}</p>
                        <p className="break-all text-xs text-muted-foreground">
                          {i.file} · {t("importacao.audiocards.detail.size", { mb: Math.max(0.1, Math.round((i.size / 1048576) * 10) / 10) })} · {i.change === "nova" ? t("importacao.audiocards.detail.changeNew") : t("importacao.audiocards.detail.changeReplace")}
                        </p>
                      </div>
                      <span className="text-sm">{t(i.state === "revertido" && i.revert_kind === "no_audio" ? "importacao.audiocards.states.revertido_sem_audio" : `importacao.audiocards.states.${i.state}`)}</span>
                    </div>

                    {i.state === "guardado" && i.pending !== "yes" && (
                      <p className={cn("flex gap-1.5 text-sm", warnText)}>
                        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        {t(`importacao.audiocards.detail.pending.${i.pending}`)}
                      </p>
                    )}
                    {i.error && i.state === "falhou" && <p className="text-sm text-destructive">{t(`importacao.audiocards.uploadErrors.${i.error}`, { defaultValue: t("importacao.audiocards.uploadErrors.FAILED") })}</p>}
                    {reverted[i.lesson_id] && (
                      <p className={cn("flex gap-1.5 text-sm", reverted[i.lesson_id].res.result === "ok" ? "" : warnText)}>
                        <RotateCcw className="mt-0.5 h-4 w-4 shrink-0" />
                        {t(`importacao.audiocards.revert.result.${revertKey(reverted[i.lesson_id])}`)}
                      </p>
                    )}
                    {i.state === "revertido" && i.revert_kind === "no_audio" && (
                      <p className="flex gap-1.5 text-sm">
                        <RotateCcw className="mt-0.5 h-4 w-4 shrink-0" />
                        {t("importacao.audiocards.revert.doneNoAudio")}
                      </p>
                    )}
                    {r && (
                      <p className={cn("flex gap-1.5 text-sm", r.result === "ok" ? "" : "text-destructive")}>
                        {r.result === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <TriangleAlert className="h-4 w-4 shrink-0" />}
                        {t(`importacao.audiocards.detail.result.${r.result}`)}
                      </p>
                    )}

                    <div className="flex flex-wrap items-start gap-4">
                      {i.pendingUrl && (
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold uppercase text-brand-text">{t("importacao.audiocards.detail.waiting")}</p>
                          <audio controls preload="none" src={i.pendingUrl} className="h-11 max-w-full" />
                        </div>
                      )}
                      {(i.state === "publicado" || i.state === "reversao_pendente") && i.new_url && (
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold uppercase text-brand-text">{t("importacao.audiocards.detail.nowPublished")}</p>
                          <audio controls preload="none" src={i.new_url} className="h-11 max-w-full" />
                        </div>
                      )}
                      {(wasPublished(i) ? i.previous_url : i.currentUrl) && (
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">{wasPublished(i) ? t("importacao.audiocards.detail.before") : t("importacao.audiocards.detail.current")}</p>
                          <audio controls preload="none" src={(wasPublished(i) ? i.previous_url : i.currentUrl) as string} className="h-11 max-w-full" />
                        </div>
                      )}
                      {wasPublished(i) && !i.previous_url && (
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.audiocards.detail.before")}</p>
                          <p className="text-sm text-muted-foreground">{t("importacao.audiocards.detail.beforeNone")}</p>
                        </div>
                      )}
                    </div>

                    {open && i.state === "guardado" && i.pending === "yes" && (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={btnPrimary} disabled={pending} onClick={() => setConfirm({ kind: "publish", ids: [i.lesson_id] })}>
                          {t("importacao.audiocards.detail.publishOne")}
                        </button>
                        <button type="button" className={btnGhost} disabled={pending} onClick={() => discard(i.lesson_id)}>
                          {t("importacao.audiocards.detail.discard")}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>

      {all.some((i) => i.state === "publicado" || i.state === "reversao_pendente" || i.state === "revertido") && (
        <section className="space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4" aria-labelledby="audio-revert-title">
          <h2 id="audio-revert-title" className="flex items-center gap-2 text-lg font-semibold">
            <RotateCcw className="h-5 w-5" />
            {t("importacao.audiocards.revert.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("importacao.audiocards.revert.intro")}</p>
          <button type="button" className={btnGhost} disabled={pending || preparable.length === 0} onClick={prepareRevert}>
            {t("importacao.audiocards.revert.prepareButton", { count: preparable.length })}
          </button>

          {prepared.length > 0 && (
            <div className="space-y-3 border-t border-border pt-3" data-testid="audio-revert-prepared">
              <h3 className="font-semibold">{t("importacao.audiocards.revert.pendingTitle", { count: prepared.length })}</h3>
              <p className="text-sm text-muted-foreground">{t("importacao.audiocards.revert.pendingIntro")}</p>
              <ul className="space-y-3">
                {prepared.map((i) => {
                  const v = preparedView(i, i.currentUrl);
                  const note = reverted[i.lesson_id];
                  return (
                    <li key={i.lesson_id} className="space-y-2 rounded-lg border border-border bg-background p-3">
                      <div className="min-w-0">
                        <p className="break-words font-medium">{i.topic}</p>
                        <p className="break-words text-xs text-muted-foreground">{i.pageTitle}</p>
                      </div>
                      <p className="text-sm font-medium">{t(v.kind === "previous" ? "importacao.audiocards.revert.kindPrevious" : "importacao.audiocards.revert.kindNoAudio")}</p>
                      {!v.canConfirm && (
                        <p className={cn("flex gap-1.5 text-sm", warnText)}>
                          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                          {t("importacao.audiocards.revert.changedAfterWarning")}
                        </p>
                      )}
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold uppercase text-brand-text">{t("importacao.audiocards.revert.playingNow")}</p>
                          {v.importedUrl ? <audio controls preload="none" src={v.importedUrl} className="h-11 w-full" /> : <p className="text-sm text-muted-foreground">{t("importacao.audiocards.revert.noAudioShort")}</p>}
                        </div>
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">{t("importacao.audiocards.revert.willReturn")}</p>
                          {v.returnsToUrl ? (
                            <audio controls preload="none" src={v.returnsToUrl} className="h-11 w-full" />
                          ) : (
                            <p className="rounded-lg border border-dashed border-border p-3 text-sm" data-testid="audio-revert-no-audio">
                              {t("importacao.audiocards.revert.noAudioBox")}
                            </p>
                          )}
                        </div>
                      </div>
                      {note && (
                        <p className={cn("flex gap-1.5 text-sm", note.res.result === "ok" ? "" : warnText)}>
                          <RotateCcw className="mt-0.5 h-4 w-4 shrink-0" />
                          {t(`importacao.audiocards.revert.result.${revertKey(note)}`)}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={btnPrimary} disabled={pending || !v.canConfirm} onClick={() => setConfirm({ kind: "revert-confirm", ids: [i.lesson_id] })}>
                          {t("importacao.audiocards.revert.confirmOne")}
                        </button>
                        <button type="button" className={btnGhost} disabled={pending} onClick={() => setConfirm({ kind: "revert-cancel", ids: [i.lesson_id] })}>
                          {t("importacao.audiocards.revert.cancelOne")}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnPrimary} disabled={pending || confirmable.length === 0} onClick={() => setConfirm({ kind: "revert-confirm", ids: confirmable.map((i) => i.lesson_id) })}>
                  {t("importacao.audiocards.revert.confirmAll", { count: confirmable.length })}
                </button>
                <button type="button" className={btnGhost} disabled={pending} onClick={() => setConfirm({ kind: "revert-cancel", ids: prepared.map((i) => i.lesson_id) })}>
                  {t("importacao.audiocards.revert.cancelAll", { count: prepared.length })}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">
              {confirm.kind === "publish"
                ? t("importacao.audiocards.detail.confirmPublishTitle", { count: confirm.ids.length })
                : confirm.kind === "revert-confirm"
                  ? t("importacao.audiocards.revert.confirmTitle", { count: confirm.ids.length })
                  : confirm.kind === "revert-cancel"
                    ? t("importacao.audiocards.revert.cancelTitle", { count: confirm.ids.length })
                    : t("importacao.detail.confirmCancelTitle")}
            </h2>
            <p className="text-sm">
              {confirm.kind === "publish"
                ? t("importacao.audiocards.detail.confirmPublishBody")
                : confirm.kind === "revert-confirm"
                  ? t("importacao.audiocards.revert.confirmBody")
                  : confirm.kind === "revert-cancel"
                    ? t("importacao.audiocards.revert.cancelBody")
                    : t("importacao.audiocards.detail.confirmCancelBody")}
            </p>
            {confirm.kind === "revert-confirm" && (
              <div className="max-h-[50vh] space-y-2 overflow-y-auto rounded-lg border border-border p-3 text-sm">
                {confirm.ids.map((id) => {
                  const i = byId.get(id);
                  return (
                    <p key={id} className="break-words">
                      {i?.pageTitle} · {i?.topic ?? `#${id}`}
                      <span className="block text-xs text-muted-foreground">
                        {t(i && preparedView(i, i.currentUrl).kind === "no_audio" ? "importacao.audiocards.revert.kindNoAudio" : "importacao.audiocards.revert.kindPrevious")}
                      </span>
                    </p>
                  );
                })}
              </div>
            )}
            {confirm.kind === "revert-cancel" && (
              <div className="max-h-[50vh] space-y-1 overflow-y-auto rounded-lg border border-border p-3 text-sm">
                {confirm.ids.map((id) => (
                  <p key={id} className="break-words">
                    {byId.get(id)?.pageTitle} · {byId.get(id)?.topic ?? `#${id}`}
                  </p>
                ))}
              </div>
            )}
            {confirm.kind === "publish" && (
              <div className="max-h-[50vh] space-y-1 overflow-y-auto rounded-lg border border-border p-3 text-sm">
                <p className="font-medium">{t("importacao.audiocards.detail.confirmList")}</p>
                {confirm.ids.map((id) => (
                  <p key={id} className="break-words">
                    {byId.get(id)?.pageTitle} · {byId.get(id)?.topic ?? `#${id}`}
                  </p>
                ))}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirm(null)}>{t("importacao.detail.dismiss")}</button>
              <button
                type="button"
                className={btnPrimary}
                onClick={() =>
                  confirm.kind === "publish" ? publish(confirm.ids) : confirm.kind === "revert-confirm" ? confirmRevert(confirm.ids) : confirm.kind === "revert-cancel" ? cancelRevert(confirm.ids) : cancel()
                }
              >
                {confirm.kind === "publish"
                  ? t("importacao.detail.confirmPublish")
                  : confirm.kind === "revert-confirm"
                    ? t("importacao.audiocards.revert.confirm")
                    : confirm.kind === "revert-cancel"
                      ? t("importacao.audiocards.revert.cancelConfirm")
                      : t("importacao.detail.confirmCancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
