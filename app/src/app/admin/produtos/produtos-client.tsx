"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createMedhelp60Product,
  createPlusProduct,
  deleteCampaign,
  deleteProduct,
  publishCampaign,
  refreshInstallmentQuotes,
  saveCampaign,
  savePaymentTexts,
  setCampaignStatus,
  setMedhelp60CommercialSwitch,
  setMedhelp60SalesAuthorized,
  updateProduct,
} from "@/actions/catalog-admin";
import {
  DEFAULT_PAY_TEMPLATES, MAX_HEADLINE_INSTALLMENTS, MIN_HEADLINE_INSTALLMENTS, PAY_TEXT_MAX, PAY_TOKENS,
  installmentDisplay, quoteKey,
  type PayTemplates, type PriceHeadline,
} from "@/lib/catalog/installments-shared";
import { switchStoreSource } from "@/actions/catalog-switch-admin";
import { discardProductTextDraft, publishProductTextDraft, savePaymentTextsDraft, saveProductTextDraft } from "@/actions/catalog-text-drafts";
import { ConflictResolver, SiteDraftsControls, textFieldLabel, type SiteDraftItem } from "@/components/admin/text-draft-controls";
import {
  PRODUCT_TEXT_FIELDS, PRODUCT_TEXT_FORM_KEYS, PRODUCT_TEXT_MAX, draftedFields,
  type ProductTextDraft, type ProductTextField, type TextConflict,
} from "@/lib/catalog/text-drafts-shared";
import { MEDHELP60_DEFAULT_TEXTS } from "@/lib/catalog/medhelp60-moment";
import {
  advertisedPercent,
  campaignRunning,
  discountLabel,
  formatBrasilia,
  formatCentsBRL,
  formatPercent,
  isoToBrasiliaInput,
  parseBRLToCents,
  percentToBps,
  productOffer,
  productOnSale,
  promoFromPercent,
  regularPriceCents,
  brasiliaInputToIso,
  DEFAULT_DISCOUNT_LABEL,
  type CampaignProblem,
  type CatalogCampaign,
  type ProductStatus,
} from "@/lib/catalog/pricing";

// Comercial → Produtos e campanhas (Revalida Plus, etapa 4; Karina 2026-11-25 §4–5).
// Every number shown here comes from lib/catalog/pricing.ts — the same functions the storefront
// and the charge use — so what the admin previews is what a buyer will be charged.
//
// MedHelp 60D independente (Karina 2026-12-08, Etapa 3): the 60D products, the sale authorization and the general
// commercial switch (both super_admin only), and the launch campaign (end derived by the database) live here too.

export type ProductRow = {
  id: number;
  slug: string;
  kind: "revalida" | "revalida_plus" | "medhelp_60d";
  name: string;
  firstCohortName: string;
  secondCohortName: string | null;
  price_cents: number | null;
  status: ProductStatus;
  sale_starts_at: string | null;
  sale_ends_at: string | null;
  display_order: number;
  next_price_cents: number | null;
  next_price_at: string | null;
  show_struck_price: boolean;
  show_discount_percent: boolean;
  tagline: string | null;
  description: string | null;
  access_text: string | null;
  d60_text: string | null;
  price_note: string | null;
  cta_text: string | null;
  price_headline: PriceHeadline;
  headline_installments: number;
  installment_override_cents: number | null;
  pay_headline_text: string | null;
  pay_below_text: string | null;
  pay_total_text: string | null;
  /** MedHelp 60D only: Karina's authorization of the sale (super_admin sets it). False for every other kind. */
  sales_authorized: boolean;
  sales_authorized_at: string | null;
  /** MedHelp 60D only: the texts of each moment of the special price. Empty = the suggested wording. */
  presale_price_label: string | null;
  presale_access_text: string | null;
  presale_note: string | null;
  launch_price_label: string | null;
  launch_access_text: string | null;
  launch_note: string | null;
  /** MedHelp 60D only: the opening of the intensive (00:00 Brasília of the unlock date), or null = not set. */
  medhelp60OpeningAt: string | null;
  /** The first edition's exam date is official (cohorts.date_confirmed). A MedHelp 60D is never sold without it. */
  firstCohortDateConfirmed: boolean;
  /** MedHelp 60D only: when the sale was suspended automatically (exam date no longer official), or null. */
  medhelp60AutoSuspendedAt: string | null;
  /** The sheet's texts draft (Karina 2026-12-05), or null. Never a price. */
  textDraft: ProductTextDraft | null;
};

/** A campaign as this screen reads it: the catalog's fields plus the MedHelp 60D end rule. */
export type CampaignRow = CatalogCampaign & {
  end_rule: "fixed" | "medhelp60_launch";
  min_duration_days: number | null;
  /** The opening used in the last calculation of a launch campaign's end. */
  derived_opening_at: string | null;
};

/** What a product card needs to know about the MedHelp 60D commercial state. */
type M60Ctx = { isSuperAdmin: boolean; switchOn: boolean };

/** What PagBank last answered for an amount in N instalments (installment_quotes). */
export type QuoteRow = { amountCents: number; installments: number; installmentCents: number; totalCents: number; fetchedAt: string };

type Props = {
  quotes: QuoteRow[];
  payTemplates: PayTemplates;
  source: "turmas" | "produtos";
  cutover: { report: { kind: string; code: string; detail: string }[] | null; canSwitch: boolean };
  products: ProductRow[];
  campaigns: CampaignRow[];
  cohorts: { id: number; name: string }[];
  /** MedHelp 60D: only super_admin changes the general switch and the sale authorization. */
  isSuperAdmin: boolean;
  /** MedHelp 60D: the general commercial switch (site_settings.medhelp60_independente_ativo). */
  medhelp60On: boolean;
  nowIso: string;
  /** Every drafted site text (preview inline edits + payment texts) — published all at once. */
  siteDrafts: SiteDraftItem[];
  /** The drafted payment texts (site-wide), by template key. */
  payDraft: Partial<PayTemplates> | null;
};

const inputCls =
  "w-full min-h-11 rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50 disabled:opacity-60";
const btnPrimary =
  "min-h-11 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-50";
const btnGhost =
  "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-medium transition-colors hover:bg-surface-2 disabled:opacity-50";
const btnDanger =
  "min-h-11 rounded-lg border border-red-500/40 px-4 py-2 text-sm font-medium text-red-600 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400";
const labelCls = "text-xs text-muted-foreground";
const hintCls = "block text-[11px] text-muted-foreground";

const centsToInput = (c: number | null) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));

function StatusBadge({ tone, children }: { tone: "ok" | "muted" | "warn"; children: React.ReactNode }) {
  const cls =
    tone === "ok"
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
      : tone === "warn"
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
        : "bg-surface-2 text-muted-foreground";
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>{children}</span>;
}

/** The price exactly as the storefront words it: seal, struck regular price, price, discount. */
function PricePreview({
  regularCents,
  priceCents,
  badge,
  discountText,
  showStruck,
  note,
}: {
  regularCents: number;
  priceCents: number;
  badge: string | null;
  discountText: string | null;
  showStruck: boolean;
  note: string | null;
}) {
  const promo = priceCents < regularCents;
  return (
    <div className="rounded-lg border border-border bg-surface-2 p-3">
      {promo && (badge || discountText) && (
        <div className="mb-1 flex flex-wrap items-center gap-2">
          {badge && <span className="rounded bg-brand px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-brand-fg">{badge}</span>}
          {discountText && <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{discountText}</span>}
        </div>
      )}
      {promo && showStruck && <div className="text-xs text-muted-foreground line-through">{formatCentsBRL(regularCents)}</div>}
      <div className="text-xl font-semibold">{formatCentsBRL(priceCents)}</div>
      {promo && note && <div className="mt-1 text-xs text-muted-foreground">{note}</div>}
    </div>
  );
}

// ── products ─────────────────────────────────────────────────────────────────

type M60TextKey = "presalePriceLabel" | "presaleAccessText" | "presaleNote" | "launchPriceLabel" | "launchAccessText" | "launchNote";
type TextKey =
  | "name" | "tagline" | "description" | "accessText" | "d60Text" | "priceNote" | "ctaText" | "payHeadlineText" | "payBelowText" | "payTotalText"
  | M60TextKey;

/** The six moment texts of a MedHelp 60D product, by moment. Their placeholders are the suggested wording. */
const M60_TEXT_GROUPS: { group: "presale" | "launch"; fields: { key: M60TextKey; col: ProductTextField }[] }[] = [
  {
    group: "presale",
    fields: [
      { key: "presalePriceLabel", col: "presale_price_label" },
      { key: "presaleAccessText", col: "presale_access_text" },
      { key: "presaleNote", col: "presale_note" },
    ],
  },
  {
    group: "launch",
    fields: [
      { key: "launchPriceLabel", col: "launch_price_label" },
      { key: "launchAccessText", col: "launch_access_text" },
      { key: "launchNote", col: "launch_note" },
    ],
  },
];

/** The sheet's text inputs filled with the PUBLISHED texts (from the form, when given). */
function publicFormOf(p: ProductRow, form?: Record<TextKey, string>): Record<TextKey, string> {
  const out = {} as Record<TextKey, string>;
  for (const c of PRODUCT_TEXT_FIELDS) {
    const k = PRODUCT_TEXT_FORM_KEYS[c] as TextKey;
    out[k] = form ? form[k] : ((p[c] as string | null) ?? "");
  }
  return out;
}

/** The sheet's text inputs filled with the DRAFT: a drafted text shows its draft, any other the published one. */
function draftFormOf(p: ProductRow): Record<TextKey, string> {
  const out = publicFormOf(p);
  const d = p.textDraft;
  for (const c of draftedFields(d)) out[PRODUCT_TEXT_FORM_KEYS[c] as TextKey] = d?.fields[c] ?? "";
  return out;
}

/** Which version of the texts the inputs edit: the published one (Salvar, live) or the draft. */
function TextModeSwitch({ mode, onChange, savedAt, hasDraft }: { mode: "public" | "draft"; onChange: (m: "public" | "draft") => void; savedAt: string | null; hasDraft: boolean }) {
  const { t } = useTranslation();
  const tab = (m: "public" | "draft") => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === m}
      onClick={() => onChange(m)}
      className={
        "min-h-11 flex-1 rounded-md px-3 text-sm font-medium transition-colors sm:flex-none " +
        (mode === m ? (m === "draft" ? "bg-amber-500 text-black" : "bg-brand text-brand-fg") : "text-foreground hover:bg-surface-2")
      }
    >
      {t(`catalog.textDrafts.mode.${m}`)}
    </button>
  );
  return (
    <div className="space-y-2">
      <p className={labelCls}>{t("catalog.textDrafts.mode.label")}</p>
      <div role="radiogroup" aria-label={t("catalog.textDrafts.mode.label")} className="flex gap-1 rounded-lg border border-border p-1 sm:inline-flex">
        {tab("public")}
        {tab("draft")}
      </div>
      <p className={`text-xs ${mode === "draft" ? "text-amber-800 dark:text-amber-200" : "text-muted-foreground"}`}>
        {t(mode === "draft" ? "catalog.textDrafts.mode.draftNote" : "catalog.textDrafts.mode.publicNote")}
        {hasDraft && savedAt ? " " + t("catalog.textDrafts.product.savedAt", { when: formatBrasilia(savedAt) }) : ""}
      </p>
    </div>
  );
}

function ProductEditor({
  p,
  mirrored,
  campaigns,
  nowMs,
  quotes: storedQuotes,
  payTemplates,
  onDone,
  onPublished,
}: {
  p: ProductRow;
  mirrored: boolean;
  campaigns: CatalogCampaign[];
  nowMs: number;
  quotes: QuoteRow[];
  payTemplates: PayTemplates;
  onDone: () => void;
  /** After a texts draft is published the sheet closes (its form holds the old public texts); the card shows this. */
  onPublished: (message: string) => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  // A MedHelp 60D product: no struck price, no percentage, no per-cycle text; it has the six moment texts instead.
  const is60 = p.kind === "medhelp_60d";
  const [f, setF] = useState({
    name: p.name,
    tagline: p.tagline ?? "",
    description: p.description ?? "",
    accessText: p.access_text ?? "",
    d60Text: p.d60_text ?? "",
    priceNote: p.price_note ?? "",
    ctaText: p.cta_text ?? "",
    price: centsToInput(p.price_cents),
    status: p.status,
    saleStartsAt: isoToBrasiliaInput(p.sale_starts_at),
    saleEndsAt: isoToBrasiliaInput(p.sale_ends_at),
    displayOrder: String(p.display_order),
    nextPrice: centsToInput(p.next_price_cents),
    nextPriceAt: isoToBrasiliaInput(p.next_price_at),
    showStruckPrice: is60 ? false : p.show_struck_price,
    showDiscountPercent: is60 ? false : p.show_discount_percent,
    priceHeadline: p.price_headline,
    headlineInstallments: String(p.headline_installments),
    installmentOverride: centsToInput(p.installment_override_cents),
    payHeadlineText: p.pay_headline_text ?? "",
    payBelowText: p.pay_below_text ?? "",
    payTotalText: p.pay_total_text ?? "",
    // The moment texts of a MedHelp 60D (published values; they are only ever changed through the draft).
    presalePriceLabel: p.presale_price_label ?? "",
    presaleAccessText: p.presale_access_text ?? "",
    presaleNote: p.presale_note ?? "",
    launchPriceLabel: p.launch_price_label ?? "",
    launchAccessText: p.launch_access_text ?? "",
    launchNote: p.launch_note ?? "",
  });
  // The stored PagBank answers, plus the ones asked for from this form.
  const [quotes, setQuotes] = useState<QuoteRow[]>(storedQuotes);
  const [quoteMsg, setQuoteMsg] = useState<string | null>(null);
  const [isAsking, startAsking] = useTransition();
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  // The texts draft (Karina 2026-12-05): the same text inputs edit either the PUBLISHED texts (saved live
  // by Salvar, as before) or the DRAFT (Salvar rascunho → preview → Publicar). Prices never enter it.
  const hasDraft = draftedFields(p.textDraft).length > 0;
  const [mode, setMode] = useState<"public" | "draft">(hasDraft ? "draft" : "public");
  const [dt, setDt] = useState<Record<TextKey, string>>(() => draftFormOf(p));
  const [draftMsg, setDraftMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [conflicts, setConflicts] = useState<TextConflict[] | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [isDrafting, startDrafting] = useTransition();
  const tv = (k: TextKey): string => (mode === "draft" ? dt[k] : f[k]);
  const setTv = (k: TextKey, v: string) => (mode === "draft" ? setDt((s) => ({ ...s, [k]: v })) : set(k, v));
  // The draft's inputs are framed in amber, so it is never unclear which version is being typed into.
  const textCls = mode === "draft" ? `${inputCls} border-amber-500/70 bg-amber-500/5` : inputCls;
  const draftColumns = () => Object.fromEntries(PRODUCT_TEXT_FIELDS.map((c) => [c, dt[PRODUCT_TEXT_FORM_KEYS[c] as TextKey]]));

  async function saveDraftNow(): Promise<number | null> {
    const res = await saveProductTextDraft(p.id, draftColumns());
    if (!res.ok) {
      setDraftMsg({ ok: false, text: t(`catalog.textDrafts.errors.${res.error}`) });
      return null;
    }
    return res.drafted;
  }

  function saveDraft() {
    setDraftMsg(null);
    setConflicts(null);
    startDrafting(async () => {
      const n = await saveDraftNow();
      if (n == null) return;
      setDraftMsg({ ok: true, text: t(n > 0 ? "catalog.textDrafts.product.saved" : "catalog.textDrafts.product.savedEmpty") });
      router.refresh();
    });
  }

  function openPreview() {
    setDraftMsg(null);
    // Opened at the click (a window opened after a wait is blocked), pointed at the preview once saved.
    const w = window.open("about:blank", "_blank");
    startDrafting(async () => {
      const n = await saveDraftNow();
      if (n == null) {
        w?.close();
        return;
      }
      const url = "/previa/loja?rascunhos=1";
      if (w) w.location.href = url;
      else window.location.href = url;
      router.refresh();
    });
  }

  function publishDraft(resolutions: Record<string, "draft" | "public"> = {}) {
    setDraftMsg(null);
    startDrafting(async () => {
      // What is on screen is what gets published: save it first.
      if (!conflicts) {
        const n = await saveDraftNow();
        if (n == null) return;
        if (n === 0) {
          setDraftMsg({ ok: true, text: t("catalog.textDrafts.product.savedEmpty") });
          router.refresh();
          return;
        }
      }
      const res = await publishProductTextDraft(p.id, resolutions);
      if (res.ok) {
        setConflicts(null);
        const kept = res.keptPublic.length
          ? " " + t("catalog.textDrafts.product.keptPublic", { fields: res.keptPublic.map((x) => textFieldLabel(t, x)).join(", ") })
          : "";
        // Closed at once: the sheet's form still holds the old public texts, and its Salvar must never put them back.
        onPublished(t(res.changed.length === 1 ? "catalog.textDrafts.product.publishedOne" : "catalog.textDrafts.product.publishedMany", { count: res.changed.length }) + kept);
        router.refresh();
        onDone();
      } else if (res.error === "CONFLICT") {
        setConflicts(res.conflicts);
      } else setDraftMsg({ ok: false, text: t(`catalog.textDrafts.errors.${res.error}`) });
    });
  }

  function discardDraft() {
    setDraftMsg(null);
    startDrafting(async () => {
      const res = await discardProductTextDraft(p.id);
      setConfirmDiscard(false);
      setConflicts(null);
      if (res.ok || res.error === "NO_DRAFT") {
        setDt(publicFormOf(p, f));
        setDraftMsg({ ok: true, text: t("catalog.textDrafts.product.discarded") });
        router.refresh();
      } else setDraftMsg({ ok: false, text: t(`catalog.textDrafts.errors.${res.error}`) });
    });
  }

  const priceCents = f.price.trim() ? parseBRLToCents(f.price) : null;
  const nextCents = f.nextPrice.trim() ? parseBRLToCents(f.nextPrice) : null;
  const overrideCents = f.installmentOverride.trim() ? parseBRLToCents(f.installmentOverride) : null;
  const priceInvalid =
    (f.price.trim() !== "" && priceCents == null) || (f.nextPrice.trim() !== "" && nextCents == null) ||
    (f.installmentOverride.trim() !== "" && overrideCents == null);
  const installments = Number(f.headlineInstallments);
  const quoteFor = (amount: number | null | undefined) =>
    amount == null ? null : (quotes.find((q) => quoteKey(q.amountCents, q.installments) === quoteKey(amount, installments)) ?? null);

  // What the price block will show right now with these values.
  const preview = productOffer(
    {
      id: p.id,
      status: f.status,
      price_cents: mirrored ? p.price_cents : priceCents,
      next_price_cents: nextCents,
      next_price_at: f.nextPriceAt ? brasiliaInputToIso(f.nextPriceAt) : null,
      sale_starts_at: null,
      sale_ends_at: null,
      show_struck_price: f.showStruckPrice,
      show_discount_percent: f.showDiscountPercent,
    },
    campaigns,
    nowMs,
  );

  function save() {
    setMsg(null);
    startTransition(async () => {
      const res = await updateProduct(p.id, {
        name: f.name,
        tagline: f.tagline,
        description: f.description,
        accessText: f.accessText,
        d60Text: f.d60Text,
        priceNote: f.priceNote,
        ctaText: f.ctaText,
        priceCents: mirrored ? p.price_cents : priceCents,
        status: f.status,
        saleStartsAt: f.saleStartsAt,
        saleEndsAt: f.saleEndsAt,
        displayOrder: Number(f.displayOrder) || 0,
        nextPriceCents: nextCents,
        nextPriceAt: f.nextPriceAt,
        showStruckPrice: f.showStruckPrice,
        showDiscountPercent: f.showDiscountPercent,
        priceHeadline: f.priceHeadline,
        headlineInstallments: installments,
        installmentOverrideCents: overrideCents,
        payHeadlineText: f.payHeadlineText,
        payBelowText: f.payBelowText,
        payTotalText: f.payTotalText,
      });
      if (res.ok) {
        router.refresh();
        onDone();
      } else {
        setMsg(t(`catalog.product.errors.${res.error}`, { campaign: res.campaign ?? "" }));
      }
    });
  }

  function askPagBank() {
    setQuoteMsg(null);
    startAsking(async () => {
      const res = await refreshInstallmentQuotes(p.id);
      if (res.ok) {
        setQuotes((old) => {
          const byKey = new Map(old.map((q) => [quoteKey(q.amountCents, q.installments), q]));
          for (const q of res.quotes) byKey.set(quoteKey(q.amountCents, q.installments), q);
          return [...byKey.values()];
        });
        setQuoteMsg(t("catalog.pay.asked"));
      } else setQuoteMsg(t(`catalog.pay.askErrors.${res.error}`));
    });
  }

  // The price block as the card will show it with these values (same function as the store).
  const priceNow = preview?.priceCents ?? null;
  const autoNow = quoteFor(priceNow);
  const autoNext = nextCents != null ? quoteFor(nextCents) : null;
  const block =
    priceNow == null
      ? null
      : installmentDisplay({
          config: {
            price_headline: f.priceHeadline, headline_installments: installments, installment_override_cents: overrideCents,
            pay_headline_text: tv("payHeadlineText"), pay_below_text: tv("payBelowText"), pay_total_text: tv("payTotalText"),
          },
          priceCents: priceNow,
          campaignOn: preview?.campaign != null,
          quote: autoNow,
          templates: payTemplates,
        });
  const overrideDiffers = overrideCents != null && autoNow != null && autoNow.installmentCents !== overrideCents;

  return (
    <div className="mt-3 space-y-4 border-t border-border pt-4">
      {mirrored && <p className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">{t("catalog.product.mirroredNote")}</p>}
      <TextModeSwitch mode={mode} onChange={(m) => { setMode(m); setConflicts(null); setDraftMsg(null); }} savedAt={p.textDraft?.savedAt ?? null} hasDraft={hasDraft} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.name")}</span>
          <input className={textCls} value={tv("name")} disabled={mirrored} onChange={(e) => setTv("name", e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.tagline")}</span>
          <input className={textCls} value={tv("tagline")} onChange={(e) => setTv("tagline", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.taglineHint")}</span>
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className={labelCls}>{t("catalog.product.description")}</span>
          <input className={textCls} maxLength={300} value={tv("description")} onChange={(e) => setTv("description", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.descriptionHint")}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.accessText")}</span>
          <input className={textCls} maxLength={160} placeholder={is60 ? MEDHELP60_DEFAULT_TEXTS.regularAccessText : undefined} value={tv("accessText")} onChange={(e) => setTv("accessText", e.target.value)} />
          <span className={hintCls}>{t(is60 ? "catalog.m60.accessTextHint" : "catalog.product.accessTextHint")}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.ctaText")}</span>
          <input className={textCls} maxLength={60} value={tv("ctaText")} onChange={(e) => setTv("ctaText", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.ctaTextHint")}</span>
        </label>
        {!is60 && (
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.product.d60Text")}</span>
            <textarea className={textCls} rows={2} maxLength={400} value={tv("d60Text")} onChange={(e) => setTv("d60Text", e.target.value)} />
            <span className={hintCls}>{t("catalog.product.d60TextHint")}</span>
          </label>
        )}
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.priceNote")}</span>
          <input className={textCls} maxLength={200} value={tv("priceNote")} onChange={(e) => setTv("priceNote", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.priceNoteHint")}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.price")}</span>
          <input className={inputCls} inputMode="decimal" placeholder="2.997,00" value={f.price} disabled={mirrored} onChange={(e) => set("price", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.priceHint")}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.status")}</span>
          <select className={inputCls} value={f.status} disabled={mirrored} onChange={(e) => set("status", e.target.value as ProductStatus)}>
            <option value="draft">{t("catalog.status.draft")}</option>
            <option value="published">{t("catalog.status.published")}</option>
            <option value="closed">{t("catalog.status.closed")}</option>
          </select>
          <span className={hintCls}>{t(`catalog.product.statusHint.${f.status}`)}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.saleStartsAt")}</span>
          <input type="datetime-local" className={inputCls} value={f.saleStartsAt} onChange={(e) => set("saleStartsAt", e.target.value)} />
          <span className={hintCls}>{t("catalog.brasiliaHint")}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.saleEndsAt")}</span>
          <input type="datetime-local" className={inputCls} value={f.saleEndsAt} disabled={mirrored} onChange={(e) => set("saleEndsAt", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.saleEndsHint")}</span>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.displayOrder")}</span>
          <input className={inputCls} inputMode="numeric" value={f.displayOrder} disabled={mirrored} onChange={(e) => set("displayOrder", e.target.value)} />
          <span className={hintCls}>{t("catalog.product.displayOrderHint")}</span>
        </label>
      </div>

      {is60 && (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <div>
            <p className="text-sm font-medium">{t("catalog.m60.texts.title")}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("catalog.m60.texts.body")}</p>
          </div>
          {mode === "public" && (
            <div className="flex flex-col gap-2 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
              <span>{t("catalog.m60.texts.draftOnly")}</span>
              <button type="button" className={btnGhost} onClick={() => { setMode("draft"); setConflicts(null); setDraftMsg(null); }}>
                {t("catalog.m60.texts.editDraft")}
              </button>
            </div>
          )}
          {M60_TEXT_GROUPS.map((g) => (
            <div key={g.group} className="space-y-2">
              <p className="text-xs font-semibold">{t(`catalog.m60.texts.group.${g.group}`)}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {g.fields.map(({ key, col }) => (
                  <label key={key} className="space-y-1">
                    <span className={labelCls}>{t(`catalog.m60.texts.field.${key}`)}</span>
                    <input
                      className={textCls}
                      maxLength={PRODUCT_TEXT_MAX[col]}
                      placeholder={MEDHELP60_DEFAULT_TEXTS[key]}
                      value={tv(key)}
                      disabled={mode === "public"}
                      onChange={(e) => setTv(key, e.target.value)}
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">{t("catalog.m60.texts.placeholderNote")}</p>
        </div>
      )}

      <div className="rounded-lg border border-border p-3">
        <p className="text-sm font-medium">{t("catalog.product.nextPriceTitle")}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("catalog.product.nextPriceBody")}</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.product.nextPrice")}</span>
            <input className={inputCls} inputMode="decimal" placeholder="1.997,00" value={f.nextPrice} onChange={(e) => set("nextPrice", e.target.value)} />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.product.nextPriceAt")}</span>
            <input type="datetime-local" className={inputCls} value={f.nextPriceAt} onChange={(e) => set("nextPriceAt", e.target.value)} />
            <span className={hintCls}>{t("catalog.brasiliaHint")}</span>
          </label>
        </div>
      </div>

      {is60 ? (
        <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted-foreground">{t("catalog.m60.noStruck")}</p>
      ) : (
        <div className="space-y-2">
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" className="h-5 w-5" checked={f.showStruckPrice} onChange={(e) => set("showStruckPrice", e.target.checked)} />
            {t("catalog.product.showStruckPrice")}
          </label>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" className="h-5 w-5" checked={f.showDiscountPercent} onChange={(e) => set("showDiscountPercent", e.target.checked)} />
            {t("catalog.product.showDiscountPercent")}
          </label>
        </div>
      )}

      {/* How the price is presented: the price or the instalment in front (Karina 2026-11-30, §4 and §9). */}
      <div className="rounded-lg border border-border p-3">
        <p className="text-sm font-medium">{t("catalog.pay.title")}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("catalog.pay.body")}</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.pay.headline")}</span>
            <select className={inputCls} value={f.priceHeadline} onChange={(e) => set("priceHeadline", e.target.value as PriceHeadline)}>
              <option value="avista">{t("catalog.pay.mode.avista")}</option>
              <option value="parcelado">{t("catalog.pay.mode.parcelado")}</option>
            </select>
            <span className={hintCls}>{t(`catalog.pay.modeHint.${f.priceHeadline}`)}</span>
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.pay.installments")}</span>
            <select className={inputCls} value={f.headlineInstallments} onChange={(e) => set("headlineInstallments", e.target.value)}>
              {Array.from({ length: MAX_HEADLINE_INSTALLMENTS - MIN_HEADLINE_INSTALLMENTS + 1 }, (_, i) => i + MIN_HEADLINE_INSTALLMENTS).map((n) => (
                <option key={n} value={n}>{n}x</option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-3 rounded-lg bg-surface-2 p-3 text-sm">
          <p className={labelCls}>{t("catalog.pay.autoTitle")}</p>
          {priceNow == null ? (
            <p className="mt-1 text-muted-foreground">{t("catalog.product.noPrice")}</p>
          ) : (
            <ul className="mt-1 space-y-1">
              <li>
                {autoNow
                  ? t("catalog.pay.autoLine", { price: formatCentsBRL(priceNow), n: installments, value: formatCentsBRL(autoNow.installmentCents), total: formatCentsBRL(autoNow.totalCents), when: formatBrasilia(autoNow.fetchedAt) })
                  : t("catalog.pay.autoNone", { price: formatCentsBRL(priceNow), n: installments })}
              </li>
              {nextCents != null && (
                <li className="text-muted-foreground">
                  {autoNext
                    ? t("catalog.pay.autoLine", { price: formatCentsBRL(nextCents), n: installments, value: formatCentsBRL(autoNext.installmentCents), total: formatCentsBRL(autoNext.totalCents), when: formatBrasilia(autoNext.fetchedAt) })
                    : t("catalog.pay.autoNone", { price: formatCentsBRL(nextCents), n: installments })}
                </li>
              )}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className={btnGhost} disabled={isAsking || isPending} onClick={askPagBank}>
              {isAsking ? t("common.loading") : t("catalog.pay.ask")}
            </button>
            {quoteMsg && <span className="text-xs text-muted-foreground">{quoteMsg}</span>}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">{t("catalog.pay.autoHint")}</p>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1 sm:col-span-2">
            <span className={labelCls}>{t("catalog.pay.override")}</span>
            <input className={inputCls} inputMode="decimal" placeholder={t("catalog.pay.overridePlaceholder")} value={f.installmentOverride} onChange={(e) => set("installmentOverride", e.target.value)} />
            <span className={hintCls}>{t("catalog.pay.overrideHint")}</span>
            {overrideDiffers && autoNow && (
              <span className="block rounded bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-300">
                {t("catalog.pay.overrideDiffers", { value: formatCentsBRL(autoNow.installmentCents) })}
              </span>
            )}
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.pay.textHeadline")}</span>
            <input className={textCls} maxLength={PAY_TEXT_MAX.headline} placeholder={payTemplates.headline} value={tv("payHeadlineText")} onChange={(e) => setTv("payHeadlineText", e.target.value)} />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.pay.textBelow")}</span>
            <input className={textCls} maxLength={PAY_TEXT_MAX.below} placeholder={payTemplates.below} value={tv("payBelowText")} onChange={(e) => setTv("payBelowText", e.target.value)} />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className={labelCls}>{t("catalog.pay.textTotal")}</span>
            <input className={textCls} maxLength={PAY_TEXT_MAX.total} placeholder={payTemplates.total || t("catalog.pay.textTotalPlaceholder")} value={tv("payTotalText")} onChange={(e) => setTv("payTotalText", e.target.value)} />
            <span className={hintCls}>{t("catalog.pay.textsHint", { tokens: PAY_TOKENS.join(" ") })}</span>
          </label>
        </div>

        <div className="mt-3 space-y-1">
          <p className={labelCls}>{t("catalog.pay.blockPreview")}</p>
          <div className="rounded-lg border border-border bg-surface-2 p-3">
            {block ? (
              <>
                <div className="text-xl font-semibold">{block.headline}</div>
                <div className="text-sm text-muted-foreground">{block.below}</div>
                {block.total && <div className="mt-0.5 text-xs text-muted-foreground">{block.total}</div>}
                {block.manual && <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{t("catalog.pay.manualNote")}</div>}
              </>
            ) : (
              <>
                <div className="text-xl font-semibold">{priceNow != null ? formatCentsBRL(priceNow) : "—"}</div>
                {f.priceHeadline === "parcelado" && <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{t("catalog.pay.fallbackNote")}</div>}
              </>
            )}
          </div>
        </div>
      </div>

      {preview && (
        <div className="space-y-1">
          <p className={labelCls}>{t("catalog.previewNow")}</p>
          <PricePreview
            regularCents={preview.regularCents}
            priceCents={preview.priceCents}
            badge={is60 ? null : (preview.campaign?.badgeLabel ?? null)}
            discountText={is60 ? null : preview.discountText}
            showStruck={!is60 && preview.struckCents != null}
            note={is60 ? null : (preview.campaign?.note ?? null)}
          />
        </div>
      )}

      {mode === "draft" && (
        <div className="space-y-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3">
          {conflicts ? (
            <ConflictResolver conflicts={conflicts} pending={isDrafting} onConfirm={publishDraft} onCancel={() => setConflicts(null)} />
          ) : confirmDiscard ? (
            <div className="space-y-2">
              <p className="text-sm">{t("catalog.textDrafts.product.discardConfirm", { name: p.name })}</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button className={btnDanger} disabled={isDrafting} onClick={discardDraft}>{isDrafting ? t("common.loading") : t("catalog.textDrafts.product.discard")}</button>
                <button className={btnGhost} disabled={isDrafting} onClick={() => setConfirmDiscard(false)}>{t("common.cancel")}</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <button className={btnPrimary} disabled={isDrafting || isPending} onClick={saveDraft}>{isDrafting ? t("common.loading") : t("catalog.textDrafts.product.saveDraft")}</button>
              <button className={btnGhost} disabled={isDrafting || isPending} onClick={openPreview}>{t("catalog.textDrafts.product.openPreview")}</button>
              <button className={btnGhost} disabled={isDrafting || isPending} onClick={() => publishDraft()}>{t("catalog.textDrafts.product.publish")}</button>
              {hasDraft && <button className={btnDanger} disabled={isDrafting || isPending} onClick={() => setConfirmDiscard(true)}>{t("catalog.textDrafts.product.discard")}</button>}
            </div>
          )}
          {draftMsg && <p className={`text-xs ${draftMsg.ok ? "text-muted-foreground" : "text-red-500"}`}>{draftMsg.text}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button className={btnPrimary} disabled={isPending || priceInvalid} onClick={save}>
          {isPending ? t("common.loading") : t("common.save")}
        </button>
        <button className={btnGhost} disabled={isPending} onClick={onDone}>
          {t("common.cancel")}
        </button>
        {priceInvalid && <p className="text-xs text-red-500">{t("catalog.product.errors.PRICE")}</p>}
        {msg && <p className="text-xs text-red-500">{msg}</p>}
      </div>
    </div>
  );
}

function ProductCard({ p, source, campaigns, nowMs, quotes, payTemplates, m60 }: { p: ProductRow; source: Props["source"]; campaigns: CatalogCampaign[]; nowMs: number; quotes: QuoteRow[]; payTemplates: PayTemplates; m60: M60Ctx }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmAuth, setConfirmAuth] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const mirrored = source === "turmas" && p.kind === "revalida";
  const offer = productOffer(p, campaigns, nowMs);
  const onSale = productOnSale(p, nowMs);
  const programmed = p.status === "published" && !onSale && p.sale_starts_at != null && Date.parse(p.sale_starts_at) > nowMs;

  // MedHelp 60D: it is sold only when the product is published AND its sale is authorized AND the general switch is
  // on (the store also needs to read the product catalog). Each one is separate and none is automatic.
  const is60 = p.kind === "medhelp_60d";
  const forSale60 = is60 && onSale && p.sales_authorized && m60.switchOn && source === "produtos" && p.firstCohortDateConfirmed;
  const missing60: string[] = [];
  if (is60 && !forSale60) {
    if (p.status !== "published") missing60.push("published");
    else if (!onSale) missing60.push("window");
    if (!p.sales_authorized) missing60.push("authorized");
    if (!m60.switchOn) missing60.push("switch");
    if (source !== "produtos") missing60.push("catalog");
    if (!p.firstCohortDateConfirmed) missing60.push("officialDate");
  }

  function setAuthorized(next: boolean) {
    setMsg(null);
    startTransition(async () => {
      const res = await setMedhelp60SalesAuthorized(p.id, next);
      setConfirmAuth(false);
      if (res.ok) router.refresh();
      else setMsg(t(`catalog.m60.auth.errors.${res.error}`));
    });
  }

  function remove() {
    setMsg(null);
    startTransition(async () => {
      const res = await deleteProduct(p.id);
      if (res.ok) router.refresh();
      else setMsg(t(`catalog.product.deleteErrors.${res.error}`));
      setConfirmDelete(false);
    });
  }

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{p.name}</p>
            <StatusBadge tone="muted">{t(`catalog.kind.${p.kind}`)}</StatusBadge>
            <StatusBadge tone={p.status === "published" ? (onSale ? "ok" : "warn") : "muted"}>
              {programmed ? t("catalog.status.programmed") : t(`catalog.status.${p.status}`)}
            </StatusBadge>
            {draftedFields(p.textDraft).length > 0 && <StatusBadge tone="warn">{t("catalog.textDrafts.badge")}</StatusBadge>}
            {is60 && (
              <>
                <StatusBadge tone={p.sales_authorized ? "ok" : "warn"}>
                  {t(p.sales_authorized ? "catalog.m60.badge.authorized" : "catalog.m60.badge.notAuthorized")}
                </StatusBadge>
                <StatusBadge tone={m60.switchOn ? "ok" : "muted"}>
                  {t(m60.switchOn ? "catalog.m60.badge.switchOn" : "catalog.m60.badge.switchOff")}
                </StatusBadge>
                <StatusBadge tone={forSale60 ? "ok" : "warn"}>
                  {t(forSale60 ? "catalog.m60.badge.forSaleYes" : "catalog.m60.badge.forSaleNo")}
                </StatusBadge>
              </>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {p.secondCohortName ? t("catalog.product.editionsTwo", { first: p.firstCohortName, second: p.secondCohortName }) : t("catalog.product.editionsOne", { first: p.firstCohortName })}
          </p>
          <p className="mt-1 text-sm">
            {offer ? (
              <>
                {offer.campaign && offer.struckCents != null && <span className="mr-2 text-muted-foreground line-through">{formatCentsBRL(offer.regularCents)}</span>}
                <span className="font-semibold">{formatCentsBRL(offer.priceCents)}</span>
                {offer.campaign && <span className="ml-2 text-xs text-emerald-700 dark:text-emerald-300">{offer.campaign.name}{offer.percent && !is60 ? ` · ${formatPercent(offer.percent)}%` : ""}</span>}
              </>
            ) : (
              <span className="text-muted-foreground">{t("catalog.product.noPrice")}</span>
            )}
          </p>
          {p.next_price_cents != null && p.next_price_at && Date.parse(p.next_price_at) > nowMs && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("catalog.product.nextPriceLine", { price: formatCentsBRL(p.next_price_cents), when: formatBrasilia(p.next_price_at) })}
            </p>
          )}
          {programmed && <p className="mt-1 text-xs text-muted-foreground">{t("catalog.product.saleStartsLine", { when: formatBrasilia(p.sale_starts_at) })}</p>}
          {is60 && (
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              <p>{p.medhelp60OpeningAt ? t("catalog.m60.opening", { when: formatBrasilia(p.medhelp60OpeningAt) }) : t("catalog.m60.openingNone")}</p>
              {!forSale60 && (
                <p className="text-amber-700 dark:text-amber-300">
                  {t("catalog.m60.missing", { items: missing60.map((k) => t(`catalog.m60.missingItem.${k}`)).join("; ") })}
                </p>
              )}
              {p.medhelp60AutoSuspendedAt != null && (
                <>
                  <p className="text-amber-700 dark:text-amber-300">
                    {t("catalog.m60.auth.autoSuspended", { when: p.medhelp60AutoSuspendedAt ? formatBrasilia(p.medhelp60AutoSuspendedAt) : "—" })}
                  </p>
                  <p>{t("catalog.m60.auth.resumeRule")}</p>
                </>
              )}
              {p.sales_authorized && p.sales_authorized_at && <p>{t("catalog.m60.auth.since", { when: formatBrasilia(p.sales_authorized_at) })}</p>}
              {p.sales_authorized && <p>{t("catalog.m60.auth.suspendNote")}</p>}
              {!m60.isSuperAdmin && <p>{t("catalog.m60.auth.superOnly")}</p>}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={btnGhost} onClick={() => setOpen((o) => !o)}>
            {open ? t("common.close") : t("common.edit")}
          </button>
          {is60 && m60.isSuperAdmin && (
            <button className={p.sales_authorized ? btnDanger : btnPrimary} disabled={isPending} onClick={() => setConfirmAuth(true)}>
              {t(p.sales_authorized ? "catalog.m60.auth.suspend" : "catalog.m60.auth.authorize")}
            </button>
          )}
          {(p.kind === "revalida_plus" || is60) && p.status !== "published" && (
            <button className={btnDanger} disabled={isPending} onClick={() => setConfirmDelete(true)}>
              {t("common.delete")}
            </button>
          )}
        </div>
      </div>
      {confirmAuth && (
        <div className="mt-3 rounded-lg border border-border bg-surface-2 p-3 text-sm">
          <p>{t(p.sales_authorized ? "catalog.m60.auth.confirmSuspend" : "catalog.m60.auth.confirmAuthorize", { name: p.name })}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={p.sales_authorized ? btnDanger : btnPrimary} disabled={isPending} onClick={() => setAuthorized(!p.sales_authorized)}>
              {isPending ? t("common.loading") : t("common.confirm")}
            </button>
            <button className={btnGhost} disabled={isPending} onClick={() => setConfirmAuth(false)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
      {confirmDelete && (
        <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm">
          <p>{t("catalog.product.deleteConfirm", { name: p.name })}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={btnDanger} disabled={isPending} onClick={remove}>{isPending ? t("common.loading") : t("common.delete")}</button>
            <button className={btnGhost} disabled={isPending} onClick={() => setConfirmDelete(false)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
      {msg && <p className="mt-2 text-xs text-red-500">{msg}</p>}
      {notice && !open && <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">{notice}</p>}
      {open && <ProductEditor p={p} mirrored={mirrored} campaigns={campaigns} nowMs={nowMs} quotes={quotes} payTemplates={payTemplates} onDone={() => setOpen(false)} onPublished={setNotice} />}
    </div>
  );
}

function NewPlusForm({ cohorts, onDone }: { cohorts: Props["cohorts"]; onDone: () => void }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  function create() {
    setMsg(null);
    startTransition(async () => {
      const res = await createPlusProduct({ name, firstCohortId: Number(first), secondCohortId: Number(second) });
      if (res.ok) {
        router.refresh();
        onDone();
      } else setMsg(t(`catalog.plus.errors.${res.error}`));
    });
  }

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-4">
      <p className="font-medium">{t("catalog.plus.title")}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{t("catalog.plus.body")}</p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.product.name")}</span>
          <input className={inputCls} placeholder="Revalida Plus 2027.2 + 2028.1" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.plus.first")}</span>
          <select className={inputCls} value={first} onChange={(e) => setFirst(e.target.value)}>
            <option value="">—</option>
            {cohorts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.plus.second")}</span>
          <select className={inputCls} value={second} onChange={(e) => setSecond(e.target.value)}>
            <option value="">—</option>
            {cohorts.filter((c) => String(c.id) !== first).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button className={btnPrimary} disabled={isPending || !name.trim() || !first || !second} onClick={create}>
          {isPending ? t("common.loading") : t("catalog.plus.create")}
        </button>
        <button className={btnGhost} disabled={isPending} onClick={onDone}>{t("common.cancel")}</button>
        {msg && <p className="text-xs text-red-500">{msg}</p>}
      </div>
    </div>
  );
}

/** A MedHelp 60D product of one edition: born a draft, NOT authorized for sale and with no price. */
function NewMedhelp60Form({ cohorts, onDone }: { cohorts: Props["cohorts"]; onDone: () => void }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [cohortId, setCohortId] = useState("");
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const edition = cohorts.find((c) => String(c.id) === cohortId);

  function create() {
    setMsg(null);
    startTransition(async () => {
      const res = await createMedhelp60Product({ cohortId: Number(cohortId), name });
      if (res.ok) {
        router.refresh();
        onDone();
      } else setMsg(t(`catalog.m60.errors.${res.error}`));
    });
  }

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-4">
      <p className="font-medium">{t("catalog.m60.new")}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{t("catalog.m60.newBody")}</p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.m60.edition")}</span>
          <select className={inputCls} value={cohortId} onChange={(e) => setCohortId(e.target.value)}>
            <option value="">—</option>
            {cohorts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.m60.nameOptional")}</span>
          <input className={inputCls} placeholder={`MedHelp 60D — ${edition?.name ?? "2027.1"}`} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button className={btnPrimary} disabled={isPending || !cohortId} onClick={create}>
          {isPending ? t("common.loading") : t("catalog.m60.create")}
        </button>
        <button className={btnGhost} disabled={isPending} onClick={onDone}>{t("common.cancel")}</button>
        {msg && <p className="text-xs text-red-500">{msg}</p>}
      </div>
    </div>
  );
}

/**
 * MedHelp 60D independente: the general commercial switch and the new-product form. The switch is COMMERCIAL ONLY
 * (it shows / sells the product, store + checkout); no access rule reads it, so it never grants nor removes anyone's
 * access. Only super_admin changes it; turning it ON asks for a confirmation.
 */
function Medhelp60Card({ switchOn, isSuperAdmin, cohorts }: { switchOn: boolean; isSuperAdmin: boolean; cohorts: Props["cohorts"] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [adding, setAdding] = useState(false);
  const [confirmOn, setConfirmOn] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  function change(next: boolean) {
    setMsg(null);
    startTransition(async () => {
      const res = await setMedhelp60CommercialSwitch(next);
      setConfirmOn(false);
      if (res.ok) router.refresh();
      else setMsg(t(`catalog.m60.switch.errors.${res.error}`));
    });
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle>{t("catalog.m60.title")}</CardTitle>
        {!adding && <button className={btnGhost} onClick={() => setAdding(true)}>{t("catalog.m60.new")}</button>}
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("catalog.m60.intro")}</p>
        <div className="space-y-2 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{t("catalog.m60.switch.label")}</p>
            <StatusBadge tone={switchOn ? "ok" : "muted"}>{t(switchOn ? "catalog.m60.switch.on" : "catalog.m60.switch.off")}</StatusBadge>
          </div>
          <p className="text-xs text-muted-foreground">{t("catalog.m60.switch.explain")}</p>
          {isSuperAdmin ? (
            confirmOn ? (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                <p>{t("catalog.m60.switch.confirmOn")}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className={btnPrimary} disabled={isPending} onClick={() => change(true)}>{isPending ? t("common.loading") : t("common.confirm")}</button>
                  <button className={btnGhost} disabled={isPending} onClick={() => setConfirmOn(false)}>{t("common.cancel")}</button>
                </div>
              </div>
            ) : (
              <button
                className={switchOn ? btnGhost : btnPrimary}
                disabled={isPending}
                onClick={() => (switchOn ? change(false) : setConfirmOn(true))}
              >
                {isPending ? t("common.loading") : t(switchOn ? "catalog.m60.switch.turnOff" : "catalog.m60.switch.turnOn")}
              </button>
            )
          ) : (
            <p className="text-xs text-muted-foreground">{t("catalog.m60.switch.superOnly")}</p>
          )}
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
        {adding && <NewMedhelp60Form cohorts={cohorts} onDone={() => setAdding(false)} />}
      </CardContent>
    </Card>
  );
}

// ── campaigns ────────────────────────────────────────────────────────────────

type Line = { on: boolean; percent: string; promo: string };

function CampaignEditor({
  c,
  products,
  campaigns,
  nowMs,
  onDone,
}: {
  c: CampaignRow | null;
  products: ProductRow[];
  campaigns: CatalogCampaign[];
  nowMs: number;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string[]>([]);
  const [name, setName] = useState(c?.name ?? "");
  const [badge, setBadge] = useState(c?.badge_label ?? "");
  const [label, setLabel] = useState(c?.discount_label ?? DEFAULT_DISCOUNT_LABEL);
  const [note, setNote] = useState(c?.note ?? "");
  const [startsAt, setStartsAt] = useState(isoToBrasiliaInput(c?.starts_at));
  const [endsAt, setEndsAt] = useState(isoToBrasiliaInput(c?.ends_at));
  const [common, setCommon] = useState("");
  // The end rule (MedHelp 60D launch): the end is derived by the database, never typed. The rule is chosen when the
  // campaign is created; an existing campaign keeps it (a new campaign is made to change it).
  const [endRule, setEndRule] = useState<"fixed" | "medhelp60_launch">(c?.end_rule ?? "fixed");
  const [minDays, setMinDays] = useState(String(c?.min_duration_days ?? 7));
  const launch = endRule === "medhelp60_launch";
  const minDaysNum = Number(minDays);
  const minDaysOk = !launch || (minDays.trim() !== "" && Number.isInteger(minDaysNum) && minDaysNum >= 1 && minDaysNum <= 60);
  // A launch campaign takes only MedHelp 60D products (exactly one); every other campaign takes none of them.
  const offered = products.filter((p) => (p.kind === "medhelp_60d") === launch);

  // Regular price of each product as it will be when the campaign starts.
  const startMs = useMemo(() => {
    const iso = startsAt ? brasiliaInputToIso(startsAt) : null;
    return Math.max(nowMs, iso ? Date.parse(iso) : nowMs);
  }, [startsAt, nowMs]);
  const regularOf = (p: ProductRow) => regularPriceCents(p, startMs);

  const [lines, setLines] = useState<Record<number, Line>>(() => {
    const out: Record<number, Line> = {};
    for (const p of products) {
      const promo = c?.prices[p.id];
      const regular = regularPriceCents(p, Math.max(nowMs, c ? Date.parse(c.starts_at) : nowMs));
      out[p.id] =
        promo != null
          ? { on: true, promo: centsToInput(promo), percent: regular ? formatPercent(advertisedPercent(regular, promo)) : "" }
          : { on: false, promo: "", percent: "" };
    }
    return out;
  });
  const setLine = (id: number, patch: Partial<Line>) => setLines((s) => ({ ...s, [id]: { ...s[id], ...patch } }));

  // The two-way calculator: typing one side fills the other.
  function typePercent(p: ProductRow, value: string) {
    const regular = regularOf(p);
    const bps = percentToBps(value);
    setLine(p.id, { percent: value, promo: regular != null && bps != null ? centsToInput(promoFromPercent(regular, bps)) : lines[p.id].promo });
  }
  function typePromo(p: ProductRow, value: string) {
    const regular = regularOf(p);
    const cents = parseBRLToCents(value);
    setLine(p.id, { promo: value, percent: regular != null && cents != null && cents < regular ? formatPercent(advertisedPercent(regular, cents)) : "" });
  }
  // A launch campaign covers exactly one product: choosing one clears the others.
  function toggleLine(p: ProductRow, on: boolean) {
    setLines((s) => {
      const out = { ...s };
      if (launch && on) for (const o of offered) if (o.id !== p.id) out[o.id] = { ...out[o.id], on: false };
      out[p.id] = { ...out[p.id], on };
      return out;
    });
  }
  function applyCommon() {
    const bps = percentToBps(common);
    if (bps == null) return;
    setLines((s) => {
      const out = { ...s };
      for (const p of offered) {
        const regular = regularOf(p);
        if (!out[p.id].on || regular == null) continue;
        out[p.id] = { ...out[p.id], percent: common.replace("%", "").trim(), promo: centsToInput(promoFromPercent(regular, bps)) };
      }
      return out;
    });
  }

  const chosen = offered.filter((p) => lines[p.id]?.on);
  const priced = chosen.map((p) => ({ p, regular: regularOf(p), promo: parseBRLToCents(lines[p.id].promo) }));
  const lineInvalid = priced.some((x) => x.promo == null || x.regular == null || x.promo >= x.regular);

  const problemText = (pr: CampaignProblem): string => {
    const product = "productId" in pr ? (products.find((p) => p.id === pr.productId)?.name ?? "") : "";
    const other = pr.code === "OVERLAP" ? pr.otherCampaignName : "";
    return t(`catalog.campaign.problems.${pr.code}`, { product, other });
  };

  function run(after: "save" | "publish") {
    setMsg([]);
    startTransition(async () => {
      const res = await saveCampaign(c?.id ?? null, {
        name,
        badgeLabel: badge,
        discountLabel: label,
        note,
        startsAt,
        // A launch campaign's end is derived by the database; what is typed is ignored.
        endsAt: launch ? "" : endsAt,
        endRule,
        minDurationDays: launch ? minDaysNum : null,
        prices: priced.filter((x) => x.promo != null).map((x) => ({ productId: x.p.id, promoCents: x.promo as number })),
      });
      if (!res.ok) {
        setMsg(res.problems?.length ? res.problems.map(problemText) : [t(`catalog.campaign.errors.${res.error}`)]);
        return;
      }
      if (after === "publish") {
        const pub = await publishCampaign(res.id);
        if (!pub.ok) {
          router.refresh();
          setMsg(pub.problems?.length ? pub.problems.map(problemText) : [t(`catalog.campaign.errors.${pub.error}`)]);
          return;
        }
      }
      router.refresh();
      onDone();
    });
  }

  return (
    <div className="space-y-4 rounded-xl border border-border bg-surface-1 p-4">
      <p className="font-medium">{c ? t("catalog.campaign.edit") : t("catalog.campaign.new")}</p>
      <label className="block max-w-md space-y-1">
        <span className={labelCls}>{t("catalog.campaign.rule")}</span>
        <select className={inputCls} value={endRule} disabled={c != null || isPending} onChange={(e) => setEndRule(e.target.value as "fixed" | "medhelp60_launch")}>
          <option value="fixed">{t("catalog.campaign.ruleFixed")}</option>
          <option value="medhelp60_launch">{t("catalog.campaign.ruleLaunch")}</option>
        </select>
        <span className={hintCls}>{t(c ? "catalog.campaign.ruleLocked" : "catalog.campaign.ruleHint")}</span>
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.campaign.name")}</span>
          <input className={inputCls} placeholder="Ano Novo" value={name} onChange={(e) => setName(e.target.value)} />
          <span className={hintCls}>{t("catalog.campaign.nameHint")}</span>
        </label>
        {!launch && (
          <>
            <label className="space-y-1">
              <span className={labelCls}>{t("catalog.campaign.badge")}</span>
              <input className={inputCls} placeholder="ANO NOVO" value={badge} onChange={(e) => setBadge(e.target.value)} />
              <span className={hintCls}>{t("catalog.campaign.badgeHint")}</span>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>{t("catalog.campaign.discountLabel")}</span>
              <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} />
              <span className={hintCls}>{t("catalog.campaign.discountLabelHint")}</span>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>{t("catalog.campaign.note")}</span>
              <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
              <span className={hintCls}>{t("catalog.campaign.noteHint")}</span>
            </label>
          </>
        )}
        <label className="space-y-1">
          <span className={labelCls}>{t("catalog.campaign.startsAt")}</span>
          <input type="datetime-local" className={inputCls} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          <span className={hintCls}>{t("catalog.brasiliaHint")}</span>
        </label>
        {launch ? (
          <>
            <label className="space-y-1">
              <span className={labelCls}>{t("catalog.campaign.minDays")}</span>
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                inputMode="numeric"
                className={inputCls}
                value={minDays}
                onChange={(e) => setMinDays(e.target.value)}
              />
              <span className={hintCls}>{t("catalog.campaign.minDaysHint")}</span>
              {!minDaysOk && <span className="block text-[11px] text-red-500">{t("catalog.campaign.errors.MIN_DAYS")}</span>}
            </label>
            <div className="space-y-2 rounded-lg border border-border bg-surface-2 p-3 text-xs text-muted-foreground sm:col-span-2">
              <p>{t("catalog.campaign.launchEnd")}</p>
              {c && (
                <ul className="space-y-1 font-medium text-foreground">
                  <li>{t("catalog.campaign.derivedEnd", { when: formatBrasilia(c.ends_at) })}</li>
                  <li>{c.derived_opening_at ? t("catalog.campaign.derivedOpening", { when: formatBrasilia(c.derived_opening_at) }) : t("catalog.campaign.derivedOpeningNone")}</li>
                </ul>
              )}
              <p>{t("catalog.campaign.launchWording")}</p>
            </div>
          </>
        ) : (
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.campaign.endsAt")}</span>
            <input type="datetime-local" className={inputCls} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
            <span className={hintCls}>{t("catalog.campaign.endsHint")}</span>
          </label>
        )}
      </div>

      <div className="rounded-lg border border-border p-3">
        <p className="text-sm font-medium">{t("catalog.campaign.products")}</p>
        {launch ? (
          <p className="mt-1 text-xs text-muted-foreground">{t("catalog.campaign.launchOneProduct")}</p>
        ) : (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="space-y-1">
              <span className={labelCls}>{t("catalog.campaign.commonPercent")}</span>
              <input className={`${inputCls} w-28`} inputMode="decimal" placeholder="30" value={common} onChange={(e) => setCommon(e.target.value)} />
            </label>
            <button className={btnGhost} disabled={percentToBps(common) == null || chosen.length === 0} onClick={applyCommon}>
              {t("catalog.campaign.applyCommon")}
            </button>
          </div>
        )}
        {launch && offered.length === 0 && <p className="mt-2 text-xs text-red-500">{t("catalog.campaign.noMedhelp60")}</p>}
        <div className="mt-3 space-y-3">
          {offered.map((p) => {
            const regular = regularOf(p);
            const line = lines[p.id];
            const promo = parseBRLToCents(line.promo);
            const ok = line.on && regular != null && promo != null && promo < regular;
            const percent = ok ? advertisedPercent(regular, promo) : 0;
            return (
              <div key={p.id} className="rounded-lg border border-border p-3">
                <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
                  <input type="checkbox" className="h-5 w-5" checked={line.on} disabled={regular == null} onChange={(e) => toggleLine(p, e.target.checked)} />
                  <span className="min-w-0">
                    {p.name}
                    <span className="ml-2 font-normal text-muted-foreground">
                      {regular == null ? t("catalog.product.noPrice") : t("catalog.campaign.regular", { price: formatCentsBRL(regular) })}
                    </span>
                  </span>
                </label>
                {line.on && regular != null && (
                  <div className={`mt-2 grid grid-cols-1 gap-3 ${launch ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
                    {!launch && (
                      <label className="space-y-1">
                        <span className={labelCls}>{t("catalog.campaign.percent")}</span>
                        <input className={inputCls} inputMode="decimal" placeholder="30" value={line.percent} onChange={(e) => typePercent(p, e.target.value)} />
                      </label>
                    )}
                    <label className="space-y-1">
                      <span className={labelCls}>{t("catalog.campaign.promoPrice")}</span>
                      <input className={inputCls} inputMode="decimal" placeholder="2.097,90" value={line.promo} onChange={(e) => typePromo(p, e.target.value)} />
                    </label>
                    <div className="space-y-1">
                      <span className={labelCls}>{t("catalog.campaign.preview")}</span>
                      {ok ? (
                        <PricePreview
                          regularCents={regular}
                          priceCents={promo}
                          badge={launch ? null : badge.trim() || null}
                          discountText={!launch && p.show_discount_percent && percent > 0 ? discountLabel(label, percent) : null}
                          showStruck={!launch && p.show_struck_price}
                          note={launch ? null : note.trim() || null}
                        />
                      ) : (
                        <p className="text-xs text-red-500">{t("catalog.campaign.problems.PRICE_NOT_BELOW_REGULAR", { product: p.name })}</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {msg.length > 0 && (
        <ul className="list-disc space-y-1 rounded-lg border border-red-500/40 bg-red-500/5 p-3 pl-7 text-xs text-red-600 dark:text-red-400">
          {msg.map((m, i) => <li key={i}>{m}</li>)}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button className={btnPrimary} disabled={isPending || lineInvalid || !minDaysOk} onClick={() => run("save")}>
          {isPending ? t("common.loading") : c?.status === "published" ? t("common.save") : t("catalog.campaign.saveDraft")}
        </button>
        {c?.status !== "published" && (
          <button className={btnGhost} disabled={isPending || lineInvalid || !minDaysOk || (launch ? chosen.length !== 1 : chosen.length === 0)} onClick={() => run("publish")}>
            {t("catalog.campaign.saveAndPublish")}
          </button>
        )}
        <button className={btnGhost} disabled={isPending} onClick={onDone}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

function CampaignCard({ c, products, campaigns, nowMs }: { c: CampaignRow; products: ProductRow[]; campaigns: CatalogCampaign[]; nowMs: number }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | "end" | "delete">(null);
  const [msg, setMsg] = useState<string[]>([]);
  const [isPending, startTransition] = useTransition();
  const running = campaignRunning(c, nowMs);
  const over = Date.parse(c.ends_at) <= nowMs;
  const launch = c.end_rule === "medhelp60_launch";
  const state: "draft" | "running" | "scheduled" | "finished" | "ended" =
    c.status === "draft" ? "draft" : c.status === "ended" ? "ended" : running ? "running" : over ? "finished" : "scheduled";

  function act(fn: () => Promise<{ ok: true; id: number } | { ok: false; error: string; problems?: CampaignProblem[] }>) {
    setMsg([]);
    startTransition(async () => {
      const res = await fn();
      setConfirm(null);
      if (res.ok) router.refresh();
      else
        setMsg(
          res.problems?.length
            ? res.problems.map((pr) =>
                t(`catalog.campaign.problems.${pr.code}`, {
                  product: "productId" in pr ? (products.find((p) => p.id === pr.productId)?.name ?? "") : "",
                  other: pr.code === "OVERLAP" ? pr.otherCampaignName : "",
                }),
              )
            : [t(`catalog.campaign.errors.${res.error}`)],
        );
    });
  }

  if (open) return <CampaignEditor c={c} products={products} campaigns={campaigns} nowMs={nowMs} onDone={() => setOpen(false)} />;

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{c.name}</p>
            <StatusBadge tone={state === "running" ? "ok" : state === "scheduled" ? "warn" : "muted"}>{t(`catalog.campaign.state.${state}`)}</StatusBadge>
            {launch && <StatusBadge tone="muted">{t("catalog.campaign.launchBadge")}</StatusBadge>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(launch ? "catalog.campaign.windowDerived" : "catalog.campaign.window", { from: formatBrasilia(c.starts_at), to: formatBrasilia(c.ends_at) })}
          </p>
          {launch && (
            <p className="mt-1 text-xs text-muted-foreground">
              {c.derived_opening_at ? t("catalog.campaign.derivedOpening", { when: formatBrasilia(c.derived_opening_at) }) : t("catalog.campaign.derivedOpeningNone")}
            </p>
          )}
          <ul className="mt-2 space-y-1 text-sm">
            {Object.entries(c.prices).map(([pid, promo]) => {
              const p = products.find((x) => x.id === Number(pid));
              if (!p) return null;
              const regular = regularPriceCents(p, Math.max(nowMs, Date.parse(c.starts_at)));
              return (
                <li key={pid}>
                  {p.name}:{" "}
                  {!launch && regular != null && <span className="text-muted-foreground line-through">{formatCentsBRL(regular)}</span>}{" "}
                  <span className="font-semibold">{formatCentsBRL(promo)}</span>
                  {!launch && regular != null && promo < regular && <span className="ml-1 text-xs text-muted-foreground">({formatPercent(advertisedPercent(regular, promo))}%)</span>}
                </li>
              );
            })}
          </ul>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={btnGhost} disabled={isPending} onClick={() => setOpen(true)}>{t("common.edit")}</button>
          {c.status === "draft" && <button className={btnPrimary} disabled={isPending} onClick={() => act(() => publishCampaign(c.id))}>{t("catalog.campaign.publish")}</button>}
          {c.status === "published" && !over && <button className={btnGhost} disabled={isPending} onClick={() => act(() => setCampaignStatus(c.id, "draft"))}>{t("catalog.campaign.unpublish")}</button>}
          {c.status === "published" && !over && <button className={btnDanger} disabled={isPending} onClick={() => setConfirm("end")}>{t("catalog.campaign.endNow")}</button>}
          {c.status !== "published" && <button className={btnDanger} disabled={isPending} onClick={() => setConfirm("delete")}>{t("common.delete")}</button>}
        </div>
      </div>
      {confirm && (
        <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm">
          <p>{t(`catalog.campaign.confirm.${confirm}`, { name: c.name })}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={btnDanger} disabled={isPending} onClick={() => act(() => (confirm === "end" ? setCampaignStatus(c.id, "ended") : deleteCampaign(c.id)))}>
              {isPending ? t("common.loading") : t("common.confirm")}
            </button>
            <button className={btnGhost} disabled={isPending} onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
      {msg.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-red-500">{msg.map((m, i) => <li key={i}>{m}</li>)}</ul>
      )}
    </div>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────

// The switch of the store between the turmas and the product catalog. The database does the work
// and checks itself (schema-patch-catalogo-cutover.sql); this card shows what it would do first.
function StoreSourceCard({ source, cutover }: { source: Props["source"]; cutover: Props["cutover"] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  if (!cutover.report && source === "turmas") return null;
  const report = cutover.report ?? [];
  const blockers = report.filter((r) => r.kind === "blocker" && r.code !== "ALREADY_PRODUCTS");
  const brl = (detail: string) => detail.replace(/ — (\d+)$/, (_m, cents: string) => ` — ${formatCentsBRL(Number(cents))}`);
  const info = (code: string) => report.filter((r) => r.kind === "info" && r.code === code).map((r) => brl(r.detail));
  const run = (target: "turmas" | "produtos") => {
    if (!window.confirm(t(target === "produtos" ? "catalog.switch.confirmProducts" : "catalog.switch.confirmTurmas"))) return;
    start(async () => {
      const r = await switchStoreSource(target);
      if (!r.ok) return setMessage({ kind: "error", text: t(`catalog.switch.errors.${r.error}`) + (r.detail ? ` ${r.detail}` : "") });
      setMessage({ kind: "ok", text: t(target === "produtos" ? "catalog.switch.doneProducts" : "catalog.switch.doneTurmas", { count: r.campaigns }) });
      router.refresh();
    });
  };
  const btn = "inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold disabled:opacity-50";
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("catalog.switch.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="font-medium">{t(source === "produtos" ? "catalog.switch.nowProducts" : "catalog.switch.nowTurmas")}</p>
        {source === "turmas" ? (
          <>
            <p className="text-muted-foreground">{t("catalog.switch.explain")}</p>
            {info("ON_SALE").length > 0 && (
              <div>
                <p className="font-medium">{t("catalog.switch.onSale")}</p>
                <ul className="list-disc pl-5 text-muted-foreground">{info("ON_SALE").map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            )}
            {info("SALE_TO_MIGRATE").length > 0 && (
              <div>
                <p className="font-medium">{t("catalog.switch.toMigrate")}</p>
                <ul className="list-disc pl-5 text-muted-foreground">{info("SALE_TO_MIGRATE").map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            )}
            {info("PLUS_PUBLISHED").length > 0 && (
              <div>
                <p className="font-medium">{t("catalog.switch.plusPublished")}</p>
                <ul className="list-disc pl-5 text-muted-foreground">{info("PLUS_PUBLISHED").map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            )}
            {blockers.length > 0 && (
              <ul className="rounded-lg bg-red-500/10 p-3 text-red-700 dark:text-red-300">
                {blockers.map((b) => <li key={b.code + b.detail}>{t(`catalog.switch.blockers.${b.code}`, { detail: b.detail })}</li>)}
              </ul>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">{t("catalog.switch.explainBack")}</p>
        )}
        {message && (
          <p role="status" className={"rounded-lg p-3 " + (message.kind === "ok" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-red-500/10 text-red-700 dark:text-red-300")}>
            {message.text}
          </p>
        )}
        {cutover.canSwitch ? (
          source === "turmas" ? (
            <button type="button" className={btn + " bg-primary text-primary-foreground"} disabled={pending || blockers.length > 0} onClick={() => run("produtos")}>
              {t("catalog.switch.toProducts")}
            </button>
          ) : (
            <button type="button" className={btn + " border border-border text-foreground"} disabled={pending} onClick={() => run("turmas")}>
              {t("catalog.switch.toTurmas")}
            </button>
          )
        ) : (
          <p className="text-xs text-muted-foreground">{t("catalog.switch.superOnly")}</p>
        )}
      </CardContent>
    </Card>
  );
}

/** The site's payment texts: what every product without texts of its own shows around the instalment. */
function PaymentTextsCard({ templates, draft }: { templates: PayTemplates; draft: Partial<PayTemplates> | null }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const hasDraft = draft != null && Object.keys(draft).length > 0;
  // Published (Salvar = live, as before) or draft (published with the other drafted texts, all at once).
  const [mode, setMode] = useState<"public" | "draft">(hasDraft ? "draft" : "public");
  const [pub, setPub] = useState<PayTemplates>(templates);
  const [dr, setDr] = useState<PayTemplates>(() => ({ ...templates, ...(draft ?? {}) }));
  const f = mode === "draft" ? dr : pub;
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof PayTemplates, v: string) => (mode === "draft" ? setDr : setPub)((s) => ({ ...s, [k]: v }));
  const fieldCls = mode === "draft" ? `${inputCls} border-amber-500/70 bg-amber-500/5` : inputCls;

  function saveDraft() {
    setMsg(null);
    startTransition(async () => {
      const res = await savePaymentTextsDraft(dr);
      if (res.ok) {
        setMsg({ ok: true, text: t(res.drafted ? "catalog.textDrafts.pay.draftSaved" : "catalog.textDrafts.pay.draftSavedEmpty") });
        router.refresh();
      } else setMsg({ ok: false, text: t(`catalog.textDrafts.errors.${res.error}`) });
    });
  }

  function save() {
    setMsg(null);
    startTransition(async () => {
      const res = await savePaymentTexts(pub);
      if (res.ok) {
        setMsg({ ok: true, text: t("catalog.pay.site.saved") });
        router.refresh();
      } else setMsg({ ok: false, text: t(`catalog.product.errors.${res.error}`) });
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("catalog.pay.site.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("catalog.pay.site.body", { tokens: PAY_TOKENS.join(" ") })}</p>
        <TextModeSwitch mode={mode} onChange={(m) => { setMode(m); setMsg(null); }} savedAt={null} hasDraft={hasDraft} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.pay.textHeadline")}</span>
            <input className={fieldCls} maxLength={PAY_TEXT_MAX.headline} placeholder={DEFAULT_PAY_TEMPLATES.headline} value={f.headline} onChange={(e) => set("headline", e.target.value)} />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{t("catalog.pay.textBelow")}</span>
            <input className={fieldCls} maxLength={PAY_TEXT_MAX.below} placeholder={DEFAULT_PAY_TEMPLATES.below} value={f.below} onChange={(e) => set("below", e.target.value)} />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className={labelCls}>{t("catalog.pay.textTotal")}</span>
            <input className={fieldCls} maxLength={PAY_TEXT_MAX.total} placeholder={t("catalog.pay.textTotalPlaceholder")} value={f.total} onChange={(e) => set("total", e.target.value)} />
            <span className={hintCls}>{t("catalog.pay.site.totalHint")}</span>
          </label>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
          {mode === "draft" ? (
            <>
              <button className={btnPrimary} disabled={isPending} onClick={saveDraft}>{isPending ? t("common.loading") : t("catalog.textDrafts.pay.saveDraft")}</button>
              <a href="/previa/loja?rascunhos=1" target="_blank" rel="noreferrer" className={`${btnGhost} inline-flex items-center justify-center`}>{t("catalog.textDrafts.product.openPreview")}</a>
            </>
          ) : (
            <button className={btnPrimary} disabled={isPending} onClick={save}>{isPending ? t("common.loading") : t("common.save")}</button>
          )}
          {msg && <p className={`text-xs ${msg.ok ? "text-muted-foreground" : "text-red-500"}`}>{msg.text}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

/** Every drafted site text (preview inline edits + payment texts): published or discarded all at once. */
function SiteTextDraftsCard({ drafts }: { drafts: SiteDraftItem[] }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle>{t("catalog.textDrafts.site.title")}</CardTitle>
        <a href="/previa/revalida?rascunhos=1" target="_blank" rel="noreferrer" className={`${btnGhost} inline-flex items-center`}>{t("catalog.textDrafts.product.openPreview")}</a>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("catalog.textDrafts.site.body")}</p>
        <SiteDraftsControls drafts={drafts} />
      </CardContent>
    </Card>
  );
}

export function ProdutosClient({ source, products, campaigns, cohorts, isSuperAdmin, medhelp60On, nowIso, cutover, quotes, payTemplates, siteDrafts, payDraft }: Props) {
  const { t } = useTranslation();
  const nowMs = Date.parse(nowIso);
  const [newPlus, setNewPlus] = useState(false);
  const [newCampaign, setNewCampaign] = useState(false);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("catalog.title")}</h1>
        <div className="mt-3 flex flex-wrap gap-2">
          <a href="/admin/produtos/beneficios" className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-semibold text-foreground">{t("catalog.links.benefits")}</a>
          <a href="/admin/produtos/condicoes" className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-semibold text-foreground">{t("catalog.links.launch")}</a>
          <a href="/previa/loja" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-semibold text-foreground">{t("catalog.links.preview")}</a>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{t("catalog.subtitle")}</p>
      </div>

      <StoreSourceCard source={source} cutover={cutover} />

      {source === "turmas" && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
          <p className="font-medium">{t("catalog.sourceTurmas.title")}</p>
          <p className="mt-1">{t("catalog.sourceTurmas.body")}</p>
        </div>
      )}

      <Medhelp60Card switchOn={medhelp60On} isSuperAdmin={isSuperAdmin} cohorts={cohorts} />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>{t("catalog.productsTitle")}</CardTitle>
          {!newPlus && <button className={btnGhost} onClick={() => setNewPlus(true)}>{t("catalog.plus.new")}</button>}
        </CardHeader>
        <CardContent className="space-y-3">
          {newPlus && <NewPlusForm cohorts={cohorts} onDone={() => setNewPlus(false)} />}
          {products.map((p) => <ProductCard key={p.id} p={p} source={source} campaigns={campaigns} nowMs={nowMs} quotes={quotes} payTemplates={payTemplates} m60={{ isSuperAdmin, switchOn: medhelp60On }} />)}
        </CardContent>
      </Card>

      <PaymentTextsCard templates={payTemplates} draft={payDraft} />

      <SiteTextDraftsCard drafts={siteDrafts} />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>{t("catalog.campaignsTitle")}</CardTitle>
          {!newCampaign && <button className={btnGhost} onClick={() => setNewCampaign(true)}>{t("catalog.campaign.new")}</button>}
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">{t("catalog.campaignsBody")}</p>
          {newCampaign && <CampaignEditor c={null} products={products} campaigns={campaigns} nowMs={nowMs} onDone={() => setNewCampaign(false)} />}
          {campaigns.length === 0 && !newCampaign && <p className="text-sm text-muted-foreground">{t("catalog.campaign.none")}</p>}
          {campaigns.map((c) => <CampaignCard key={c.id} c={c} products={products} campaigns={campaigns} nowMs={nowMs} />)}
        </CardContent>
      </Card>
    </div>
  );
}
