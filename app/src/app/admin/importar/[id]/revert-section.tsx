"use client";

// Importação I7 — "Reverter a importação" (Karina's approved plan; test environment, 2026-12-13 item 5). Step 1 makes
// the revert drafts (the pages right before the import), step 2 publishes them; pages changed after the import, or
// holding another draft, are listed and left as they are. Students' records are never reverted.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { ExternalLink, Eye, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { createImportRevertDrafts, publishImportRevert } from "@/actions/importacao-reversao";
import type { RevertState } from "@/lib/import/reversao";

export type RevertRowView = { pageId: number; title: string; state: RevertState; version?: number; keyChanges: number; group: number[] };

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const btnGhost = `${btn} border border-border hover:bg-accent`;
const warnText = "text-amber-700 dark:text-amber-300";

export function RevertSection({ importId, rows }: { importId: number; rows: RevertRowView[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<"drafts" | "publish" | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});

  if (rows.length === 0) return null;
  const titleOf = new Map(rows.map((r) => [r.pageId, r.title]));
  const revertible = rows.filter((r) => r.state === "revertivel");
  const drafts = rows.filter((r) => r.state === "rascunho_reversao");

  const run = (kind: "drafts" | "publish") => {
    setConfirm(null);
    startTransition(async () => {
      if (kind === "drafts") {
        const res = await createImportRevertDrafts(importId);
        if (!res.ok) {
          toast.error(t(`importacao.revert.error.${res.error}`));
          return;
        }
        setNotes(Object.fromEntries(res.pages.map((p) => [p.pageId, t(`importacao.revert.draftResult.${p.result}`)])));
        toast.success(t("importacao.revert.draftsDone", { count: res.pages.filter((p) => p.result === "ok").length }));
      } else {
        const res = await publishImportRevert(importId);
        if (!res.ok) {
          toast.error(t(`importacao.revert.error.${res.error}`));
          return;
        }
        setNotes(Object.fromEntries(res.pages.map((p) => [p.pageId, t(`importacao.revert.publishResult.${p.result}`, { version: p.version ?? "" })])));
        toast.success(t("importacao.revert.publishDone", { count: res.pages.filter((p) => p.result === "ok").length }));
      }
      router.refresh();
    });
  };

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4" aria-labelledby="revert-title">
      <h2 id="revert-title" className="flex items-center gap-2 text-lg font-semibold">
        <RotateCcw className="h-5 w-5" />
        {t("importacao.revert.title")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("importacao.revert.intro")}</p>

      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.pageId} className="space-y-1 rounded-lg border border-border p-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 break-words font-medium">{r.title}</p>
              <span className={cn(r.state === "alterada_depois" || r.state === "rascunho_em_andamento" ? warnText : "text-muted-foreground")}>
                {t(`importacao.revert.state.${r.state}`, { version: r.version ?? "" })}
              </span>
            </div>
            {r.group.length > 1 && (
              <p className="text-xs text-muted-foreground">
                {t("importacao.revert.groupNote", { pages: r.group.filter((p) => p !== r.pageId).map((p) => titleOf.get(p) ?? `#${p}`).join(", ") })}
              </p>
            )}
            {r.state === "rascunho_reversao" && r.keyChanges > 0 && (
              <p className={cn("flex gap-1.5", warnText)}>
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                {t("importacao.revert.keyChanges", { count: r.keyChanges })}
              </p>
            )}
            {notes[r.pageId] && <p className="text-xs">{notes[r.pageId]}</p>}
            {r.state === "rascunho_reversao" && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Link className={btnGhost} href={`/admin/pages/${r.pageId}/previa`}>
                  <Eye className="h-4 w-4" />
                  {t("importacao.detail.preview")}
                </Link>
                <Link className={btnGhost} href={`/admin/pages/${r.pageId}/edit`}>
                  <ExternalLink className="h-4 w-4" />
                  {t("importacao.detail.editor")}
                </Link>
              </div>
            )}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnGhost} disabled={pending || revertible.length === 0} onClick={() => setConfirm("drafts")}>
          {t("importacao.revert.makeDrafts", { count: revertible.length })}
        </button>
        <button type="button" className={btnPrimary} disabled={pending || drafts.length === 0} onClick={() => setConfirm("publish")}>
          {t("importacao.revert.publish", { count: drafts.length })}
        </button>
        {pending && <Loader2 className="h-5 w-5 animate-spin self-center" />}
      </div>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">{t(confirm === "drafts" ? "importacao.revert.confirmDraftsTitle" : "importacao.revert.confirmPublishTitle")}</h2>
            <p className="text-sm">{t(confirm === "drafts" ? "importacao.revert.confirmDraftsBody" : "importacao.revert.confirmPublishBody")}</p>
            <ul className="max-h-[40vh] list-disc space-y-0.5 overflow-y-auto pl-5 text-sm">
              {(confirm === "drafts" ? revertible : drafts).map((r) => (
                <li key={r.pageId} className="break-words">{r.title}</li>
              ))}
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirm(null)}>{t("importacao.detail.dismiss")}</button>
              <button type="button" className={btnPrimary} onClick={() => run(confirm)}>
                {t(confirm === "drafts" ? "importacao.revert.confirmDrafts" : "importacao.revert.confirmPublish")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
