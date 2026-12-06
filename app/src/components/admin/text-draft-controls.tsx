"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import type { TFunction } from "i18next";
import { discardSiteTextDrafts, publishSiteTextDrafts } from "@/actions/catalog-text-drafts";
import { PAY_TEXT_KEYS } from "@/lib/catalog/installments-shared";
import type { TextConflict } from "@/lib/catalog/text-drafts-shared";

// The publish side of the TEXT drafts (Karina 2026-12-05), shared by the product sheet, the site-texts
// card of /admin/produtos and the bar of the preview. Her condition lives here on screen: when a text was
// corrected on the site after the draft was saved, publishing stops, lists those texts with the three
// versions side by side, and waits for an explicit choice per text (default: keep the public correction).

export type Tone = "theme" | "dark";

const PRODUCT_FIELD_LABEL: Record<string, string> = {
  name: "catalog.product.name",
  tagline: "catalog.product.tagline",
  description: "catalog.product.description",
  access_text: "catalog.product.accessText",
  d60_text: "catalog.product.d60Text",
  price_note: "catalog.product.priceNote",
  cta_text: "catalog.product.ctaText",
  pay_headline_text: "catalog.pay.textHeadline",
  pay_below_text: "catalog.pay.textBelow",
  pay_total_text: "catalog.pay.textTotal",
};
const PAY_KEY_LABEL: Record<string, string> = {
  [PAY_TEXT_KEYS.headline]: "catalog.pay.textHeadline",
  [PAY_TEXT_KEYS.below]: "catalog.pay.textBelow",
  [PAY_TEXT_KEYS.total]: "catalog.pay.textTotal",
};

/** A product column or a site_content key, as the panel names it. */
export function textFieldLabel(t: TFunction, field: string): string {
  if (PRODUCT_FIELD_LABEL[field]) return t(PRODUCT_FIELD_LABEL[field]);
  if (PAY_KEY_LABEL[field]) return `${t("catalog.pay.site.title")} · ${t(PAY_KEY_LABEL[field])}`;
  return field;
}

const styles = (tone: Tone) =>
  tone === "dark"
    ? {
        box: "rounded-lg border border-amber-300/60 bg-black/40 p-3 text-white",
        muted: "text-white/75",
        value: "rounded bg-white/10 px-2 py-1 text-sm text-white",
        btn: "min-h-11 rounded-lg bg-amber-400 px-4 text-sm font-bold text-black disabled:opacity-50",
        ghost: "min-h-11 rounded-lg border border-white/30 px-4 text-sm font-semibold text-white disabled:opacity-50",
        danger: "min-h-11 rounded-lg border border-red-300/60 px-4 text-sm font-semibold text-red-200 disabled:opacity-50",
        warn: "rounded-lg border border-red-300/70 bg-red-950/60 p-3 text-white",
        ok: "text-sm text-emerald-300",
        err: "text-sm text-red-300",
      }
    : {
        box: "rounded-lg border border-border bg-surface-1 p-3",
        muted: "text-muted-foreground",
        value: "rounded bg-surface-2 px-2 py-1 text-sm",
        btn: "min-h-11 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-50",
        ghost: "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-medium transition-colors hover:bg-surface-2 disabled:opacity-50",
        danger: "min-h-11 rounded-lg border border-red-500/40 px-4 py-2 text-sm font-medium text-red-600 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400",
        warn: "rounded-lg border border-red-500/50 bg-red-500/10 p-3",
        ok: "text-sm text-emerald-700 dark:text-emerald-300",
        err: "text-sm text-red-600 dark:text-red-400",
      };

function Value({ text, tone }: { text: string | null; tone: Tone }) {
  const { t } = useTranslation();
  const s = styles(tone);
  return (
    <div className={`${s.value} whitespace-pre-wrap break-words`}>
      {text && text.length > 0 ? text : <span className={s.muted}>{t("catalog.textDrafts.site.empty")}</span>}
    </div>
  );
}

/**
 * The conflicts of a publish attempt: per text the version the draft was based on, the public one now
 * (the newer correction) and the draft, with an explicit choice. Default = keep the public correction.
 */
export function ConflictResolver({
  conflicts,
  tone = "theme",
  pending,
  onConfirm,
  onCancel,
}: {
  conflicts: TextConflict[];
  tone?: Tone;
  pending: boolean;
  onConfirm: (resolutions: Record<string, "draft" | "public">) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const s = styles(tone);
  const [choice, setChoice] = useState<Record<string, "draft" | "public">>(
    () => Object.fromEntries(conflicts.map((c) => [c.field, "public" as const])),
  );
  return (
    <div className={s.warn} role="alert">
      <p className="text-sm font-bold">{t("catalog.textDrafts.conflict.title")}</p>
      <p className="mt-1 text-sm">{t("catalog.textDrafts.conflict.body")}</p>
      <ul className="mt-3 space-y-4">
        {conflicts.map((c) => (
          <li key={c.field} className="min-w-0 space-y-2">
            <p className="text-sm font-semibold break-words">{textFieldLabel(t, c.field)}</p>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              <div className="min-w-0 space-y-1">
                <p className={`text-xs ${s.muted}`}>{t("catalog.textDrafts.conflict.base")}</p>
                <Value text={c.base} tone={tone} />
              </div>
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-semibold">{t("catalog.textDrafts.conflict.public")}</p>
                <Value text={c.public} tone={tone} />
              </div>
              <div className="min-w-0 space-y-1">
                <p className={`text-xs ${s.muted}`}>{t("catalog.textDrafts.conflict.draft")}</p>
                <Value text={c.draft} tone={tone} />
              </div>
            </div>
            <fieldset className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-4">
              {(["public", "draft"] as const).map((v) => (
                <label key={v} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="h-5 w-5"
                    name={`conflict-${c.field}`}
                    checked={choice[c.field] === v}
                    disabled={pending}
                    onChange={() => setChoice((old) => ({ ...old, [c.field]: v }))}
                  />
                  {t(v === "public" ? "catalog.textDrafts.conflict.keepPublic" : "catalog.textDrafts.conflict.useDraft")}
                </label>
              ))}
            </fieldset>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button type="button" className={s.btn} disabled={pending} onClick={() => onConfirm(choice)}>
          {pending ? t("common.loading") : t("catalog.textDrafts.conflict.confirm")}
        </button>
        <button type="button" className={s.ghost} disabled={pending} onClick={onCancel}>
          {t("catalog.textDrafts.conflict.cancel")}
        </button>
      </div>
    </div>
  );
}

export type SiteDraftItem = { key: string; value: string; current: string; conflict: boolean };

/** Every drafted site text, published or discarded ALL at once (preview bar and /admin/produtos). */
export function SiteDraftsControls({ drafts, tone = "theme" }: { drafts: SiteDraftItem[]; tone?: Tone }) {
  const { t } = useTranslation();
  const router = useRouter();
  const s = styles(tone);
  const [pending, start] = useTransition();
  const [conflicts, setConflicts] = useState<TextConflict[] | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function publish(resolutions: Record<string, "draft" | "public"> = {}) {
    setMsg(null);
    start(async () => {
      const res = await publishSiteTextDrafts(resolutions);
      if (res.ok) {
        setConflicts(null);
        const kept = res.keptPublic.length
          ? " " + t("catalog.textDrafts.product.keptPublic", { fields: res.keptPublic.map((f) => textFieldLabel(t, f)).join(", ") })
          : "";
        setMsg({ ok: true, text: t("catalog.textDrafts.site.published", { count: res.changed.length }) + kept });
        router.refresh();
      } else if (res.error === "CONFLICT") {
        setConflicts(res.conflicts);
      } else setMsg({ ok: false, text: t(`catalog.textDrafts.errors.${res.error}`) });
    });
  }

  function discard() {
    setMsg(null);
    start(async () => {
      const res = await discardSiteTextDrafts();
      setConfirmDiscard(false);
      if (res.ok) {
        setConflicts(null);
        setMsg({ ok: true, text: t("catalog.textDrafts.site.discarded") });
        router.refresh();
      } else setMsg({ ok: false, text: t(`catalog.textDrafts.errors.${res.error}`) });
    });
  }

  if (drafts.length === 0) {
    return (
      <div className="space-y-1">
        <p className={`text-sm ${s.muted}`}>{t("catalog.textDrafts.site.none")}</p>
        {msg && <p className={msg.ok ? s.ok : s.err}>{msg.text}</p>}
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-3">
      <p className="text-sm font-semibold">{t("catalog.textDrafts.site.count", { count: drafts.length })}</p>
      <details className={s.box}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{t("catalog.textDrafts.site.showList")}</summary>
        <ul className="mt-2 space-y-3">
          {drafts.map((d) => (
            <li key={d.key} className="min-w-0 space-y-1">
              <p className="text-xs font-semibold break-words">
                {textFieldLabel(t, d.key)}
                {d.conflict && <span className="ml-2 text-red-500">· {t("catalog.textDrafts.site.changedSince")}</span>}
              </p>
              <Value text={d.value} tone={tone} />
            </li>
          ))}
        </ul>
      </details>
      {conflicts ? (
        <ConflictResolver conflicts={conflicts} tone={tone} pending={pending} onConfirm={publish} onCancel={() => setConflicts(null)} />
      ) : confirmDiscard ? (
        <div className={s.box}>
          <p className="text-sm">{t("catalog.textDrafts.site.discardConfirm")}</p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <button type="button" className={s.danger} disabled={pending} onClick={discard}>
              {pending ? t("common.loading") : t("catalog.textDrafts.site.discard")}
            </button>
            <button type="button" className={s.ghost} disabled={pending} onClick={() => setConfirmDiscard(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button type="button" className={s.btn} disabled={pending} onClick={() => publish()}>
            {pending ? t("common.loading") : t("catalog.textDrafts.site.publish")}
          </button>
          <button type="button" className={s.danger} disabled={pending} onClick={() => setConfirmDiscard(true)}>
            {t("catalog.textDrafts.site.discard")}
          </button>
        </div>
      )}
      {msg && <p className={msg.ok ? s.ok : s.err}>{msg.text}</p>}
    </div>
  );
}
