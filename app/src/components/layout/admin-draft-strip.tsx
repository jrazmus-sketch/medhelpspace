"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Eye, PencilLine } from "lucide-react";
import { discardContentDraft } from "@/actions/content-drafts";
import { PublishDialog, type PublishOutcome } from "@/components/admin/content-draft/publish-dialog";
import { usePageDraft } from "@/components/admin/content-draft/page-draft-context";

/**
 * "Alterações não publicadas" + the same three buttons as the Editor completo, in the administrator bar (Etapa 5, Karina
 * 2026-12-10). Shown while the page on screen has a draft — whether the changes came from the Editor completo or from the
 * Edição rápida: it is the same draft. "Salvar e publicar" opens THE SAME publish dialog as the editor (reason, kind,
 * copies of an official question, the answer-key rules), nothing reimplemented here.
 *
 * Hard-coded pt-BR like the rest of this bar (staff-only chrome of the member site); the dialog is the editor's own.
 */
export function AdminDraftStrip({ onHeight }: { onHeight?: (height: number) => void }) {
  const state = usePageDraft();
  const router = useRouter();
  const ref = useRef<HTMLDivElement | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // The strip wraps on a phone: the bar reports its real height so sticky elements below clear it (--app-sticky-top).
  const present = state != null;
  useEffect(() => {
    const el = ref.current;
    if (!present || !el || !onHeight) return;
    const report = () => onHeight(el.offsetHeight);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => {
      ro.disconnect();
      onHeight(0);
    };
  }, [present, onHeight]);

  if (!state) return null;

  async function discard() {
    if (!state) return;
    setBusy(true);
    try {
      const r = await discardContentDraft(state.pageId, state.revision);
      setDiscardOpen(false);
      if (r.ok) {
        toast.success("Alterações descartadas. O conteúdo publicado não mudou.");
      } else if (r.error === "DRAFT_CHANGED") {
        toast.error("Este rascunho foi alterado em outra aba ou por outra pessoa. Nada foi descartado: confira e tente de novo.");
      } else {
        toast.error("Erro ao descartar as alterações");
      }
      router.refresh();
    } catch {
      toast.error("Erro ao descartar as alterações");
    } finally {
      setBusy(false);
    }
  }

  function onPublishDone(outcome: PublishOutcome) {
    setPublishOpen(false);
    if (outcome === "published") toast.success("Alterações publicadas");
    router.refresh();
  }

  const button =
    "inline-flex min-h-9 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-xs font-semibold transition-colors disabled:opacity-60 md:min-h-8 md:px-3";

  return (
    <>
      <div
        ref={ref}
        data-testid="admin-draft-strip"
        className="flex flex-col gap-1.5 border-b border-amber-600/40 bg-amber-100 px-3 py-1.5 text-amber-950 md:flex-row md:items-center md:gap-3 md:px-6 dark:bg-amber-950 dark:text-amber-100"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold md:text-[13px]" aria-live="polite">
          <PencilLine className="h-3.5 w-3.5 shrink-0" />
          <span>Alterações não publicadas</span>
          <span className="hidden font-normal opacity-80 lg:inline">· os alunos continuam vendo o conteúdo publicado</span>
        </span>
        <div className="grid grid-cols-3 gap-1.5 md:ml-auto md:flex md:gap-2">
          <button
            type="button"
            onClick={() => setDiscardOpen(true)}
            disabled={busy}
            className={`${button} border border-amber-900/40 hover:bg-amber-200 dark:border-amber-100/40 dark:hover:bg-amber-900`}
          >
            Cancelar alterações
          </button>
          <button
            type="button"
            onClick={() => router.push(`/admin/pages/${state.pageId}/previa`)}
            disabled={busy}
            className={`${button} border border-amber-900/40 hover:bg-amber-200 dark:border-amber-100/40 dark:hover:bg-amber-900`}
          >
            <Eye className="h-3.5 w-3.5" />
            Pré-visualizar
          </button>
          <button
            type="button"
            onClick={() => setPublishOpen(true)}
            disabled={busy}
            className={`${button} bg-brand text-brand-fg hover:opacity-90`}
          >
            Salvar e publicar
          </button>
        </div>
      </div>

      {/* Dialogs go to <body>: this strip sits inside the sticky header's stacking context, under the fixed mobile nav. */}
      {discardOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            data-testid="discard-dialog"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={() => !busy && setDiscardOpen(false)}
          >
            <div
              className="w-full max-w-sm rounded-xl border border-border bg-surface-1 p-5 text-foreground shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-base font-semibold">Descartar as alterações?</h3>
              <p className="mt-2 text-sm text-muted-foreground">
                O rascunho desta página será apagado. O conteúdo publicado não muda.
              </p>
              <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDiscardOpen(false)}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
                >
                  Continuar editando
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void discard()}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg bg-destructive px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
                >
                  Descartar alterações
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {publishOpen &&
        createPortal(
          <PublishDialog
            pageId={state.pageId}
            revision={state.revision}
            statusChange={state.statusChange}
            removedTitles={state.removedTitles}
            questionPage={state.questionPage}
            removedQuestions={state.removedQuestions}
            onClose={() => setPublishOpen(false)}
            onDone={onPublishDone}
          />,
          document.body,
        )}
    </>
  );
}
