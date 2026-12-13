"use client";

// Importação I1 — one import's pages (Karina 2026-12-11). Publication: one page, the selected ones, or every
// validated one, each through the preview's content_draft_publish in its own transaction. A page whose draft
// changes an answer key or an annulment is published from the page editor, where the Etapa 3 confirmation (reason,
// kind) is asked: it is never published in batch.
// Karina 2026-12-11 (1a2669c2a108ae64): pages that share a question are one group, published together (every copy of
// a question changes at the same time); the confirmation lists every question that will be published; a question can
// be withdrawn from the drafts ("Retirar do rascunho") and stays recorded, to be imported again later.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Eye, Loader2, RotateCcw, TriangleAlert, Undo2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { cancelImport, publishImportPages, restoreImportedQuestion, withdrawImportedQuestion } from "@/actions/importacao";
import type { PublishPageResult } from "@/lib/import/tipos-importacao";

export type ImportPageRow = {
  pageId: number;
  title: string;
  slug: string;
  pageStatus: string;
  status: "rascunho" | "publicada" | "cancelada";
  publishedVersion: number | null;
  /** imported: the import's draft, untouched; edited: changed in the editor after the import; gone: discarded. */
  draft: "none" | "imported" | "edited" | "gone";
  keyChanges: number;
  /** I4: the page also belongs to the MedHelp 60D (a content module): the notice "complete and independent". */
  in60d?: boolean;
  items: { edition: string; number: number; question_id: number | null; change: "nova" | "atualizada"; blocks: string[]; key_change?: boolean; annul_change?: boolean; withdrawn?: boolean }[];
};

/** Pages in draft that share a question (not withdrawn) form one group: they are published together. */
function groupsOf(pages: ImportPageRow[]): Map<number, number[]> {
  const open = pages.filter((p) => p.status === "rascunho");
  const parent = new Map(open.map((p) => [p.pageId, p.pageId]));
  const find = (x: number): number => (parent.get(x) === x ? x : find(parent.get(x)!));
  const first = new Map<string, number>();
  for (const p of open) {
    for (const i of p.items) {
      if (i.withdrawn) continue;
      const k = `${i.edition}#${i.number}`;
      const o = first.get(k);
      if (o == null) first.set(k, p.pageId);
      else parent.set(find(p.pageId), find(o));
    }
  }
  const byRoot = new Map<number, number[]>();
  for (const p of open) byRoot.set(find(p.pageId), [...(byRoot.get(find(p.pageId)) ?? []), p.pageId]);
  const out = new Map<number, number[]>();
  for (const g of byRoot.values()) for (const id of g) out.set(id, g);
  return out;
}

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const btnGhost = `${btn} border border-border hover:bg-accent`;
const warnText = "text-amber-700 dark:text-amber-300";

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

// The Word template each resource is read with (the detail header names it).
const TEMPLATE_ID: Record<string, string> = {
  questoes_oficiais: "MHS-QO",
  pegada_inep: "MHS-SQ",
  mini_simulados: "MHS-SQ",
  simulados_100q: "MHS-SQ",
  flashcards: "MHS-FC",
};

export function ImportDetailClient({
  imp,
  pages,
}: {
  imp: { id: number; createdAt: string; fileName: string; mode: "individual" | "lote"; status: string; totals: Record<string, number>; templateVersion: number | null; resource?: string };
  pages: ImportPageRow[];
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [sel, setSel] = useState<Record<number, boolean>>({});
  const [results, setResults] = useState<Record<number, PublishPageResult>>({});
  const [confirm, setConfirm] = useState<
    null | { kind: "publish"; ids: number[] } | { kind: "cancel" } | { kind: "withdraw"; edition: string; number: number; pages: number[] }
  >(null);

  // I4: Pegada INEP / Mini Simulados / Simulados 100Q items are "Questão N" of their page, and are never withdrawn one by one
  const isSim = imp.resource === "pegada_inep" || imp.resource === "mini_simulados" || imp.resource === "simulados_100q";
  const itemLabel = (i: { edition: string; number: number }) => (isSim ? t("importacao.simulados.item.short", { number: i.number }) : t("importacao.item.title", { edition: i.edition, number: i.number }));
  const groups = groupsOf(pages);
  const groupOf = (id: number) => groups.get(id) ?? [id];
  const byId = new Map(pages.map((p) => [p.pageId, p]));
  const pageReady = (p: ImportPageRow) => p.status === "rascunho" && (p.draft === "imported" || p.draft === "edited") && p.keyChanges === 0;
  // a page is publishable here only with every page of its group
  const publishable = (p: ImportPageRow) => groupOf(p.pageId).every((id) => !!byId.get(id) && pageReady(byId.get(id)!));
  const validated = pages.filter(publishable);
  const selectedIds = validated.filter((p) => sel[p.pageId]).map((p) => p.pageId);
  const open = imp.status === "aberta";
  const titles = (ids: number[]) => ids.map((id) => byId.get(id)?.title ?? `#${id}`).join("; ");

  function withdraw(edition: string, number: number) {
    setConfirm(null);
    startTransition(async () => {
      const res = await withdrawImportedQuestion(imp.id, edition, number);
      if (!res.ok) {
        toast.error(t(`importacao.detail.withdrawErr.${res.error}`));
        return;
      }
      toast.success(res.discarded.length ? t("importacao.detail.withdrawOkDiscarded", { pages: titles(res.discarded) }) : t("importacao.detail.withdrawOk"));
      router.refresh();
    });
  }

  function publish(ids: number[]) {
    setConfirm(null);
    startTransition(async () => {
      const res = await publishImportPages(imp.id, ids);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      setResults((r) => ({ ...r, ...Object.fromEntries(res.pages.map((p) => [p.pageId, p])) }));
      const ok = res.pages.filter((p) => p.result === "ok").length;
      toast.success(t("importacao.detail.published", { ok, total: res.pages.length }));
      router.refresh();
    });
  }

  function cancel() {
    setConfirm(null);
    startTransition(async () => {
      const res = await cancelImport(imp.id);
      if (!res.ok) {
        toast.error(t(`importacao.errors.${res.error}`, { count: 0 }));
        return;
      }
      toast.success(t("importacao.detail.cancelled", { discarded: res.discarded.length, kept: res.kept.length }));
      router.refresh();
    });
  }

  function restore(pageId: number, questionId: number) {
    startTransition(async () => {
      const res = await restoreImportedQuestion(imp.id, pageId, questionId);
      if (!res.ok) {
        toast.error(t(`importacao.restore.${res.error}`));
        return;
      }
      toast.success(t("importacao.restore.ok"));
      router.push(`/admin/pages/${pageId}/edit`);
    });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="space-y-1">
        <Link href="/admin/importar" className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline">{t("importacao.detail.back")}</Link>
        <h1 className="break-words text-2xl font-bold">{t("importacao.detail.title", { id: imp.id })}</h1>
        <p className="break-words text-sm text-muted-foreground">
          {imp.fileName} · {fmtDate(imp.createdAt)} · {t(`importacao.modes.${imp.mode}`)} · {t(`importacao.importStatus.${imp.status}`)}
          {imp.templateVersion != null && ` · ${t("importacao.recursos.templateVersion", { template: TEMPLATE_ID[imp.resource ?? "questoes_oficiais"] ?? "MHS-QO", version: imp.templateVersion })}`}
        </p>
        <p className="text-sm">
          {(["novo", "alterado", "sem_alteracoes", "conferencia", "erro"] as const).map((s) => `${t(`importacao.status.${s}`)}: ${imp.totals[s] ?? 0}`).join(" · ")}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} disabled={pending || selectedIds.length === 0} onClick={() => setConfirm({ kind: "publish", ids: selectedIds })}>
          {t("importacao.detail.publishSelected", { count: selectedIds.length })}
        </button>
        <button type="button" className={btnGhost} disabled={pending || validated.length === 0} onClick={() => setConfirm({ kind: "publish", ids: validated.map((p) => p.pageId) })}>
          {t("importacao.detail.publishAll", { count: validated.length })}
        </button>
        {open && (
          <button type="button" className={cn(btnGhost, "text-destructive")} disabled={pending} onClick={() => setConfirm({ kind: "cancel" })}>
            <XCircle className="h-4 w-4" />
            {t("importacao.detail.cancel")}
          </button>
        )}
        {pending && <Loader2 className="h-5 w-5 animate-spin self-center" />}
      </div>
      <p className="text-xs text-muted-foreground">{t("importacao.detail.rules")}</p>

      <ul className="space-y-3">
        {pages.map((p) => {
          const r = results[p.pageId];
          return (
            <li key={p.pageId} className="space-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
              <div className="flex flex-wrap items-start gap-2">
                <label className="flex min-h-11 min-w-11 items-center justify-center">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    disabled={!publishable(p) || pending}
                    checked={!!sel[p.pageId] && publishable(p)}
                    onChange={(e) => setSel((s) => ({ ...s, ...Object.fromEntries(groupOf(p.pageId).map((id) => [id, e.target.checked])) }))}
                    aria-label={t("importacao.detail.select")}
                  />
                </label>
                <div className="min-w-0 flex-1">
                  <p className="break-words font-medium">{p.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {p.slug} · {p.pageStatus === "publish" ? t("importacao.detail.pagePublished") : t("importacao.detail.pageUnpublished")}
                  </p>
                  {isSim && p.in60d && <p className="text-xs text-muted-foreground">{t("importacao.simulados.detail.in60d")}</p>}
                  {groupOf(p.pageId).length > 1 && (
                    <p className="text-xs text-muted-foreground">{t("importacao.detail.groupNote", { pages: titles(groupOf(p.pageId).filter((id) => id !== p.pageId)) })}</p>
                  )}
                </div>
                <span className="text-sm">{t(`importacao.pageStatus.${p.status}`)}{p.publishedVersion != null && ` · v${p.publishedVersion}`}</span>
              </div>

              {p.status === "rascunho" && (
                <p className={cn("flex gap-1.5 text-sm", p.draft === "imported" ? "text-muted-foreground" : warnText)}>
                  {p.draft !== "imported" && <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
                  {t(`importacao.draft.${p.draft}`)}
                </p>
              )}
              {p.keyChanges > 0 && p.status === "rascunho" && (
                <p className={cn("flex gap-1.5 text-sm", warnText)}>
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  {t("importacao.detail.keyChanges", { count: p.keyChanges })}
                </p>
              )}
              {r && (
                <p className={cn("flex gap-1.5 text-sm", r.result === "ok" ? "" : "text-destructive")}>
                  {r.result === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <TriangleAlert className="h-4 w-4 shrink-0" />}
                  {t(`importacao.publishResult.${r.result}`, { pages: titles((r.group ?? []).filter((id) => id !== p.pageId)) })}
                </p>
              )}

              <ul className="space-y-1 text-sm">
                {p.items.map((i, k) => (
                  <li key={k} className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", i.withdrawn && "text-muted-foreground")}>
                    <span className={cn(i.withdrawn && "line-through")}>{itemLabel(i)}</span>
                    <span className="text-muted-foreground">
                      {i.withdrawn
                        ? t("importacao.detail.withdrawn")
                        : i.change === "nova"
                          ? t("importacao.detail.itemNew")
                          : i.blocks.map((b) => t(`importacao.blocks.${b}`)).join(", ")}
                      {!i.withdrawn && i.key_change && ` · ${t("importacao.detail.itemKey")}`}
                      {!i.withdrawn && i.annul_change && ` · ${t("importacao.detail.itemAnnul")}`}
                    </span>
                    {open && !isSim && p.status === "rascunho" && p.draft === "imported" && !i.withdrawn && (
                      <button
                        type="button"
                        className={cn(btnGhost, "px-2.5 text-xs")}
                        disabled={pending}
                        onClick={() =>
                          setConfirm({
                            kind: "withdraw",
                            edition: i.edition,
                            number: i.number,
                            pages: pages.filter((x) => x.status === "rascunho" && x.items.some((y) => !y.withdrawn && y.edition === i.edition && y.number === i.number)).map((x) => x.pageId),
                          })
                        }
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                        {t("importacao.detail.withdraw")}
                      </button>
                    )}
                    {p.status === "publicada" && i.question_id != null && !i.withdrawn && (
                      <button type="button" className={cn(btnGhost, "px-2.5 text-xs")} disabled={pending} onClick={() => restore(p.pageId, i.question_id as number)}>
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t("importacao.restore.button")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>

              <div className="flex flex-wrap gap-2">
                {p.status === "rascunho" && p.draft !== "gone" && (
                  <>
                    <Link className={btnGhost} href={`/admin/pages/${p.pageId}/previa`}>
                      <Eye className="h-4 w-4" />
                      {t("importacao.detail.preview")}
                    </Link>
                    <Link className={btnGhost} href={`/admin/pages/${p.pageId}/edit`}>
                      <ExternalLink className="h-4 w-4" />
                      {t("importacao.detail.editor")}
                    </Link>
                    {publishable(p) && (
                      <button type="button" className={btnPrimary} disabled={pending} onClick={() => setConfirm({ kind: "publish", ids: groupOf(p.pageId) })}>
                        {t("importacao.detail.publishOne")}
                      </button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-t-xl bg-card p-5 sm:rounded-xl">
            <h2 className="text-lg font-semibold">
              {confirm.kind === "publish"
                ? t("importacao.detail.confirmPublishTitle", { count: confirm.ids.length })
                : confirm.kind === "withdraw"
                  ? t("importacao.detail.withdrawTitle")
                  : t("importacao.detail.confirmCancelTitle")}
            </h2>
            <p className="text-sm">
              {confirm.kind === "publish"
                ? t("importacao.detail.confirmPublishBody")
                : confirm.kind === "withdraw"
                  ? t("importacao.detail.withdrawBody", { edition: confirm.edition, number: confirm.number, pages: titles(confirm.pages) })
                  : t("importacao.detail.confirmCancelBody")}
            </p>
            {confirm.kind === "publish" && (
              <div className="max-h-[50vh] space-y-2 overflow-y-auto rounded-lg border border-border p-3 text-sm">
                <p className="font-medium">{t("importacao.detail.confirmList")}</p>
                {confirm.ids.map((id) => (
                  <div key={id} className="space-y-0.5">
                    <p className="break-words font-medium">{byId.get(id)?.title ?? `#${id}`}</p>
                    <ul className="list-disc space-y-0.5 pl-5">
                      {(byId.get(id)?.items ?? []).filter((i) => !i.withdrawn).map((i, k) => (
                        <li key={k}>
                          {itemLabel(i)}
                          <span className="text-muted-foreground"> · {i.change === "nova" ? t("importacao.detail.itemNew") : i.blocks.map((b) => t(`importacao.blocks.${b}`)).join(", ")}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirm(null)}>{t("importacao.detail.dismiss")}</button>
              <button
                type="button"
                className={btnPrimary}
                onClick={() => (confirm.kind === "publish" ? publish(confirm.ids) : confirm.kind === "withdraw" ? withdraw(confirm.edition, confirm.number) : cancel())}
              >
                {confirm.kind === "publish" ? t("importacao.detail.confirmPublish") : confirm.kind === "withdraw" ? t("importacao.detail.withdrawConfirm") : t("importacao.detail.confirmCancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
