"use client";

// Importação I2 + I3 — one lesson import's pages (Karina 2026-12-13; test environment until she approves).
// Publication: one page, the selected ones, or every validated one, each through the page editor's own publication
// (audio and pictures leave protected storage for the public address only here), page by page: a page that fails
// stays a draft and the others go on. Cancel discards the drafts nobody edited after the import and never touches
// what is published. A page that also appears in the MedHelp 60D says so: what is published applies in both places.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Eye, Info, Loader2, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { cancelLessonImport, publishLessonImportPages } from "@/actions/importacao-licoes";
import type { LessonImportPageRow, PublishLessonResult } from "@/lib/import/licoes/tipos";

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const btnGhost = `${btn} border border-border hover:bg-accent`;
const warnText = "text-amber-700 dark:text-amber-300";

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

export function LicoesDetalhe({
  imp,
  pages,
}: {
  imp: { id: number; createdAt: string; fileName: string; resource: string; mode: "individual" | "lote"; status: string; totals: Record<string, number>; templateVersion: number | null };
  pages: LessonImportPageRow[];
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [sel, setSel] = useState<Record<number, boolean>>({});
  const [results, setResults] = useState<Record<number, PublishLessonResult>>({});
  const [confirm, setConfirm] = useState<null | { kind: "publish"; ids: number[] } | { kind: "cancel" }>(null);

  const byId = new Map(pages.map((p) => [p.pageId, p]));
  // an edited draft is published as it stands (the editor's own publication reads its current revision)
  const publishable = (p: LessonImportPageRow) => p.status === "rascunho" && (p.draft === "imported" || p.draft === "edited");
  const validated = pages.filter(publishable);
  const selectedIds = validated.filter((p) => sel[p.pageId]).map((p) => p.pageId);
  const open = imp.status === "aberta";
  const any60d = pages.some((p) => p.items.some((i) => i.in_60d));

  function publish(ids: number[]) {
    setConfirm(null);
    startTransition(async () => {
      const res = await publishLessonImportPages(imp.id, ids);
      if (!res.ok) {
        toast.error(t(`importacaoLicoes.errors.${res.error}`, { count: 0, defaultValue: t("importacaoLicoes.errors.FAILED") }));
        return;
      }
      setResults((r) => ({ ...r, ...Object.fromEntries(res.pages.map((p) => [p.pageId, p])) }));
      toast.success(t("importacaoLicoes.detail.published", { ok: res.pages.filter((p) => p.result === "ok").length, total: res.pages.length }));
      router.refresh();
    });
  }

  function cancel() {
    setConfirm(null);
    startTransition(async () => {
      const res = await cancelLessonImport(imp.id);
      if (!res.ok) {
        toast.error(t(`importacaoLicoes.errors.${res.error}`, { count: 0, defaultValue: t("importacaoLicoes.errors.FAILED") }));
        return;
      }
      toast.success(t("importacaoLicoes.detail.cancelled", { discarded: res.discarded.length, kept: res.kept.length }));
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="space-y-1">
        <Link href="/admin/importar" className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline">{t("importacao.detail.back")}</Link>
        <h1 className="break-words text-2xl font-bold">{t("importacaoLicoes.detail.title", { id: imp.id })}</h1>
        <p className="break-words text-sm text-muted-foreground">
          {t("importacaoLicoes.detail.resource", { resource: t(`importacaoLicoes.resources.${imp.resource}`, { defaultValue: imp.resource }) })} · {imp.fileName} · {fmtDate(imp.createdAt)} ·{" "}
          {t(`importacao.modes.${imp.mode}`)} · {t(`importacao.importStatus.${imp.status}`)}
          {imp.templateVersion != null && ` · ${t("importacaoLicoes.read.template", { version: imp.templateVersion, current: imp.templateVersion })}`}
        </p>
        <p className="text-sm">
          {(["novo", "alterado", "sem_alteracoes", "conferencia", "erro"] as const).map((s) => `${t(`importacao.status.${s}`)}: ${imp.totals[s] ?? 0}`).join(" · ")}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} disabled={pending || selectedIds.length === 0} onClick={() => setConfirm({ kind: "publish", ids: selectedIds })}>
          {t("importacaoLicoes.detail.publishSelected", { count: selectedIds.length })}
        </button>
        <button type="button" className={btnGhost} disabled={pending || validated.length === 0} onClick={() => setConfirm({ kind: "publish", ids: validated.map((p) => p.pageId) })}>
          {t("importacaoLicoes.detail.publishAll", { count: validated.length })}
        </button>
        {open && (
          <button type="button" className={cn(btnGhost, "text-destructive")} disabled={pending} onClick={() => setConfirm({ kind: "cancel" })}>
            <XCircle className="h-4 w-4" />
            {t("importacaoLicoes.detail.cancel")}
          </button>
        )}
        {pending && <Loader2 className="h-5 w-5 animate-spin self-center" />}
      </div>
      <p className="text-xs text-muted-foreground">{t("importacaoLicoes.detail.rules")}</p>
      {any60d && (
        <p className={cn("flex gap-1.5 text-sm", warnText)}>
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          {t("importacaoLicoes.detail.rules60d")}
        </p>
      )}

      <ul className="space-y-3">
        {pages.map((p) => {
          const r = results[p.pageId];
          const in60d = p.items.some((i) => i.in_60d);
          return (
            <li key={p.pageId} className="space-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
              <div className="flex flex-wrap items-start gap-2">
                <label className="flex min-h-11 min-w-11 items-center justify-center">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    disabled={!publishable(p) || pending}
                    checked={!!sel[p.pageId] && publishable(p)}
                    onChange={(e) => setSel((s) => ({ ...s, [p.pageId]: e.target.checked }))}
                    aria-label={t("importacaoLicoes.detail.select")}
                  />
                </label>
                <div className="min-w-0 flex-1">
                  <p className="break-words font-medium">{p.title}</p>
                  <p className="break-words text-xs text-muted-foreground">
                    {p.slug} · {p.pageStatus === "publish" ? t("importacaoLicoes.detail.pagePublished") : t("importacaoLicoes.detail.pageUnpublished")}
                  </p>
                </div>
                <span className="text-sm">{t(`importacao.pageStatus.${p.status}`)}{p.publishedVersion != null && ` · v${p.publishedVersion}`}</span>
              </div>

              {in60d && (
                <p className={cn("flex gap-1.5 text-sm", warnText)}>
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  {t("importacaoLicoes.detail.in60d")}
                </p>
              )}
              {p.status === "rascunho" && (
                <p className={cn("flex gap-1.5 text-sm", p.draft === "imported" ? "text-muted-foreground" : warnText)}>
                  {p.draft !== "imported" && <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
                  {t(`importacao.draft.${p.draft}`)}
                </p>
              )}
              {r && (
                <p className={cn("flex gap-1.5 text-sm", r.result === "ok" ? "" : "text-destructive")}>
                  {r.result === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
                  {t(`importacaoLicoes.publishResult.${r.result}`)}
                </p>
              )}

              <ul className="space-y-1 text-sm">
                {p.items.map((i) => (
                  <li key={i.seq} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="break-words">{i.title}</span>
                    <span className="text-muted-foreground">
                      {i.change === "nova" ? t("importacaoLicoes.detail.itemNew") : i.blocks.map((b) => t(`importacaoLicoes.detail.blocks.${b}`, { defaultValue: b })).join(", ")}
                      {i.audio_file && ` · ${i.audio_file}`}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="flex flex-wrap gap-2">
                {p.status === "rascunho" && p.draft !== "gone" && (
                  <>
                    <Link className={btnGhost} href={`/admin/pages/${p.pageId}/previa`}>
                      <Eye className="h-4 w-4" />
                      {t("importacaoLicoes.detail.preview")}
                    </Link>
                    <Link className={btnGhost} href={`/admin/pages/${p.pageId}/edit`}>
                      <ExternalLink className="h-4 w-4" />
                      {t("importacaoLicoes.detail.editor")}
                    </Link>
                    {publishable(p) && (
                      <button type="button" className={btnPrimary} disabled={pending} onClick={() => setConfirm({ kind: "publish", ids: [p.pageId] })}>
                        {t("importacaoLicoes.detail.publishOne")}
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
              {confirm.kind === "publish" ? t("importacaoLicoes.detail.confirmPublishTitle", { count: confirm.ids.length }) : t("importacaoLicoes.detail.confirmCancelTitle")}
            </h2>
            <p className="text-sm">{confirm.kind === "publish" ? t("importacaoLicoes.detail.confirmPublishBody") : t("importacaoLicoes.detail.confirmCancelBody")}</p>
            {confirm.kind === "publish" && (
              <div className="max-h-[50vh] space-y-2 overflow-y-auto rounded-lg border border-border p-3 text-sm">
                <p className="font-medium">{t("importacaoLicoes.detail.confirmList")}</p>
                {confirm.ids.map((id) => {
                  const p = byId.get(id);
                  return (
                    <div key={id} className="space-y-0.5">
                      <p className="break-words font-medium">{p?.title ?? `#${id}`}</p>
                      {p?.items.some((i) => i.in_60d) && <p className={cn("text-xs", warnText)}>{t("importacaoLicoes.detail.in60d")}</p>}
                      <ul className="list-disc space-y-0.5 pl-5">
                        {(p?.items ?? []).map((i) => (
                          <li key={i.seq} className="break-words">
                            {i.title}
                            <span className="text-muted-foreground"> · {i.change === "nova" ? t("importacaoLicoes.detail.itemNew") : i.blocks.map((b) => t(`importacaoLicoes.detail.blocks.${b}`, { defaultValue: b })).join(", ")}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setConfirm(null)}>{t("importacaoLicoes.detail.dismiss")}</button>
              <button type="button" className={btnPrimary} onClick={() => (confirm.kind === "publish" ? publish(confirm.ids) : cancel())}>
                {confirm.kind === "publish" ? t("importacaoLicoes.detail.confirmPublish") : t("importacaoLicoes.detail.confirmCancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
