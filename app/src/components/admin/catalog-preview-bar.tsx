"use client";

import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { SiteDraftsControls, type SiteDraftItem } from "@/components/admin/text-draft-controls";

// The bar on top of the store preview (/previa/loja, /previa/revalida, /previa/medhelp-60d). Admin UI: every string
// goes through the admin locale. A plain GET form — the choice lives in the address, so a preview
// can be reloaded or sent to another admin as it is.
export function CatalogPreviewBar({
  page,
  at,
  atChosen,
  drafts,
  productCount,
  siteDrafts = [],
  productDrafts = [],
  emptyMedhelp60 = false,
}: {
  page: "loja" | "revalida" | "medhelp-60d";
  at: string;
  atChosen: boolean;
  drafts: boolean;
  productCount: number;
  /** The drafted site texts (inline edits made here + payment texts), published or discarded all at once. */
  siteDrafts?: SiteDraftItem[];
  /** Products whose sheet has a texts draft (published in the product sheet). */
  productDrafts?: { id: number; name: string; fields: number }[];
  /** The MedHelp 60D page has no product to show (none prepared, or none published at this instant). */
  emptyMedhelp60?: boolean;
}) {
  const { t } = useTranslation();
  const query = `?${new URLSearchParams({ ...(atChosen ? { em: at } : {}), rascunhos: drafts ? "1" : "0" }).toString()}`;
  const tab = (target: "loja" | "revalida" | "medhelp-60d", label: string) => (
    <a
      href={`/previa/${target}${query}`}
      aria-current={page === target ? "page" : undefined}
      className={
        "inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold " +
        (page === target ? "bg-white text-black" : "border border-white/30 text-white")
      }
    >
      {label}
    </a>
  );
  return (
    <div className="relative z-50 border-b border-amber-400/60 bg-[#2a1d00] px-4 py-3 text-white">
      <div className="mx-auto flex max-w-5xl min-w-0 flex-col gap-3 overflow-hidden">
        <div>
          <p className="text-sm font-bold text-amber-300">{t("catalog.preview.title")}</p>
          <p className="text-sm text-white/85">{t("catalog.preview.body")}</p>
        </div>
        <form method="get" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-white/85">
            {t("catalog.preview.at")}
            <input
              type="datetime-local"
              name="em"
              defaultValue={atChosen ? at : ""}
              className="min-h-11 w-full min-w-0 max-w-full rounded-lg border border-white/30 bg-black/40 px-3 text-sm text-white sm:w-auto"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-white/85">
            {t("catalog.preview.drafts")}
            <select
              name="rascunhos"
              defaultValue={drafts ? "1" : "0"}
              className="min-h-11 w-full min-w-0 max-w-full rounded-lg border border-white/30 bg-black/40 px-3 text-sm text-white sm:w-auto"
            >
              <option value="0">{t("catalog.preview.draftsNo")}</option>
              <option value="1">{t("catalog.preview.draftsYes")}</option>
            </select>
          </label>
          <button type="submit" className="min-h-11 w-full rounded-lg bg-amber-400 px-4 text-sm font-bold text-black sm:w-auto">
            {t("catalog.preview.apply")}
          </button>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            {tab("loja", t("catalog.preview.pageStore"))}
            {tab("revalida", t("catalog.preview.pageSales"))}
            {tab("medhelp-60d", t("catalog.preview.pageMedhelp60"))}
            <a href="/admin/produtos" className="inline-flex min-h-11 items-center rounded-lg border border-white/30 px-3 text-sm font-semibold text-white">
              {t("catalog.preview.back")}
            </a>
          </div>
        </form>
        <p className="text-xs text-white/75">
          {atChosen ? t("catalog.preview.showingAt", { when: at.replace("T", " ") }) : t("catalog.preview.showingNow")}
          {" · "}
          {t("catalog.preview.products", { count: productCount })}
        </p>
        {emptyMedhelp60 && <p className="text-sm font-semibold text-amber-300">{t("catalog.preview.noMedhelp60")}</p>}
        {/* Text drafts (Karina 2026-12-05): inline edits made here are drafts; publish or discard them all at once. */}
        <details className="rounded-lg border border-amber-300/40 p-3" open={siteDrafts.length > 0 || productDrafts.length > 0}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold text-amber-300">
            {t("catalog.preview.textDrafts")} ({siteDrafts.length + productDrafts.length})
          </summary>
          <div className="mt-2 space-y-3">
            <p className="text-xs text-white/85">{drafts ? t("catalog.textDrafts.site.editHint") : t("catalog.textDrafts.site.hiddenNote")}</p>
            <SiteDraftsControls drafts={siteDrafts} tone="dark" />
            {productDrafts.length > 0 && (
              <p className="text-xs text-white/85">
                {t("catalog.textDrafts.site.products", { names: productDrafts.map((p) => p.name).join(", ") })}{" "}
                <a href="/admin/produtos" className="font-semibold text-amber-300 underline">{t("catalog.preview.back")}</a>
              </p>
            )}
          </div>
        </details>
      </div>
    </div>
  );
}
