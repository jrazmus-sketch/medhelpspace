// MedHelp 60D independente — the commercial MOMENT of the product and what the store, the sales page and the
// checkout say in it (Karina 2026-12-08, §7 and the 19:10Z authorization of Etapa 3).
//
// Pure and client-safe. One campaign, two moments: the special price that starts in the pre-sale and continues
// after the opening is the SAME campaign — only its wording changes, automatically, at the opening, and that
// change never restarts or extends it (the campaign's end is the database's: schema-patch-60d-etapa3-catalogo.sql).
// The access wording follows the opening the content gate uses (cohort_module_access.unlock_date, a Brasília day):
// before it the buyer waits ("Acesso programado"), after it access is immediate. So the store never announces
// immediate access to a buyer who still has to wait — also after an exam postponement.
//
// The texts below are Karina's FINAL commercial wording (her e-mail of 2026-12-09, §4); each moment's label, access
// text and complementary text can be replaced per product from the admin (draftable columns). Three moments:
//   pre-sale  "Preço exclusivo de pré-venda"  + "Acesso programado."                          + end of the condition + "Após a campanha: …"
//   launch    "Preço especial de lançamento"  + "Acesso imediato após a confirmação do pagamento." + end of the condition + "Após a campanha: …"
//   regular   "Investimento" (the PUBLIC name; inside the admin and the rules it stays "Preço regular") + the same immediate access.
// The price, the instalment and the total are never typed here: they come from the product, its campaign and the
// PagBank answer (see medhelp60PriceLines); only the words around them are.

import { formatCentsBRL } from "./pricing";

export type Medhelp60Moment = "pre_venda" | "lancamento" | "regular";

export const MEDHELP60_DEFAULT_TEXTS = {
  presalePriceLabel: "Preço exclusivo de pré-venda",
  presaleAccessText: "Acesso programado.",
  // No default complementary line: her final presentation (2026-12-09 §4) lists the lines of each moment and has none
  // ("Liberação 60 dias antes da prova." / "Condição especial até o encerramento da campanha." were the 2026-12-08
  // illustration). A text typed in the admin is still shown, before the end date.
  presaleNote: "",
  launchPriceLabel: "Preço especial de lançamento",
  launchAccessText: "Acesso imediato após a confirmação do pagamento.",
  launchNote: "",
  // Public name of the regular price. Internally (admin, rules, database) it remains "Preço regular".
  regularPriceLabel: "Investimento",
  regularAccessText: "Acesso imediato após a confirmação do pagamento.",
  /** The end of the special condition; {data} = the last day it is valid (dd/mm/aaaa). */
  campaignEnds: "Condição especial até {data}.",
} as const;

/**
 * The three price lines (her §4), every number filled in from the product and PagBank's answer — never typed:
 *   "R$ 897,00 à vista" · "ou 12x de R$ 92,77 no cartão de crédito." · "Total parcelado: R$ 1.113,27."
 */
export const MEDHELP60_PRICE_TEXTS = {
  cash: "{preco_avista} à vista",
  card: "ou {parcelas}x de {valor_parcela} no cartão de crédito.",
  total: "Total parcelado: {total}.",
} as const;

/** The product's own moment texts (revalida_products columns); empty = the default above. */
export type Medhelp60MomentTexts = {
  presale_price_label?: string | null;
  presale_access_text?: string | null;
  presale_note?: string | null;
  launch_price_label?: string | null;
  launch_access_text?: string | null;
  launch_note?: string | null;
  /** The regular access text (the product's ordinary access_text). */
  access_text?: string | null;
};

/** 00:00 in Brasília of the unlock date (Brazil has no daylight saving time since 2019: UTC−3). */
export function medhelp60OpeningMs(unlockDate: string | null | undefined): number | null {
  if (!unlockDate) return null;
  const day = String(unlockDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00-03:00`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The moment at `nowMs`. A campaign in force before the opening = pre-sale; in force after it = launch; no
 * campaign = regular. `accessScheduled` = the buyer would still wait for the opening (unknown opening = wait:
 * never promise immediate access on an unknown date).
 */
export function medhelp60MomentAt(args: { campaignOn: boolean; nowMs: number; openingMs: number | null }): {
  moment: Medhelp60Moment;
  accessScheduled: boolean;
} {
  const accessScheduled = args.openingMs == null || args.nowMs < args.openingMs;
  const moment: Medhelp60Moment = !args.campaignOn ? "regular" : accessScheduled ? "pre_venda" : "lancamento";
  return { moment, accessScheduled };
}

const own = (v: string | null | undefined) => (v ?? "").trim() || null;

/**
 * "dd/mm/aaaa" of the LAST day the campaign's special condition is valid, in Brasília. A campaign's end is exclusive
 * (it is set to 00:00 of the day after: "para terminar em 20/01 às 23h59, informe 21/01 às 00h00"), so the day shown
 * is the one of the last millisecond before it — never the day the regular price is already back.
 */
export function medhelp60CampaignLastDay(endsAt: string | null | undefined): string | null {
  const ms = Date.parse(String(endsAt ?? ""));
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms - 1 - 3 * 3_600_000).toISOString(); // Brasília = UTC−3 (no daylight saving time since 2019)
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** The instalment as PagBank answered it for the price in force (ProductInstallment, structurally). */
export type Medhelp60Instalment = { count: number; installmentCents: number; totalCents: number };

function fillTemplate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) out = out.split(k).join(v);
  return out;
}

/**
 * What the price block says under the label: the price "à vista" (value + suffix, so a page can set the value large),
 * then — only when PagBank's answer for this price is known — the instalment and the total. No answer = no instalment
 * lines (never a number guessed by dividing). No struck price, no percentage, nothing here knows a price in advance.
 */
export function medhelp60PriceLines(args: { priceCents: number; installment?: Medhelp60Instalment | null }): {
  cash: string;
  cashValue: string;
  cashSuffix: string;
  card: string | null;
  total: string | null;
} {
  const T = MEDHELP60_PRICE_TEXTS;
  const cashValue = formatCentsBRL(args.priceCents);
  const i = args.installment ?? null;
  const vars = i
    ? { "{parcelas}": String(i.count), "{valor_parcela}": formatCentsBRL(i.installmentCents), "{total}": formatCentsBRL(i.totalCents) }
    : null;
  return {
    cash: fillTemplate(T.cash, { "{preco_avista}": cashValue }),
    cashValue,
    cashSuffix: T.cash.replace("{preco_avista}", "").trim(),
    card: vars ? fillTemplate(T.card, vars) : null,
    total: vars ? fillTemplate(T.total, vars) : null,
  };
}

/**
 * What the price block says in a moment. `badge` = the price label (the campaign's name, or "Investimento" in the
 * regular moment: no struck price, no percentage); `accessText`; `priceNote` = the moment's own text (if one was typed),
 * the end of the special condition (`campaignEndsOn`, the last valid day, when it is to be published) and
 * "Após a campanha: <regular price>." while the campaign runs.
 */
export function medhelp60Display(args: {
  texts: Medhelp60MomentTexts;
  moment: Medhelp60Moment;
  accessScheduled: boolean;
  regularPriceLabel: string;
  regularNote?: string | null;
  campaignEndsOn?: string | null;
}): { badge: string | null; accessText: string; priceNote: string | null } {
  const t = args.texts;
  const D = MEDHELP60_DEFAULT_TEXTS;
  const after = `Após a campanha: ${args.regularPriceLabel}.`;
  const ends = args.campaignEndsOn ? D.campaignEnds.replace("{data}", args.campaignEndsOn) : null;
  const note = (typed: string | null) => [typed, ends, after].filter((x): x is string => !!x).join(" ");
  const accessText = args.accessScheduled
    ? own(t.presale_access_text) ?? D.presaleAccessText
    : args.moment === "lancamento"
      ? own(t.launch_access_text) ?? D.launchAccessText
      : own(t.access_text) ?? D.regularAccessText;
  if (args.moment === "pre_venda") {
    return { badge: own(t.presale_price_label) ?? D.presalePriceLabel, accessText, priceNote: note(own(t.presale_note) ?? own(D.presaleNote)) };
  }
  if (args.moment === "lancamento") {
    return { badge: own(t.launch_price_label) ?? D.launchPriceLabel, accessText, priceNote: note(own(t.launch_note) ?? own(D.launchNote)) };
  }
  return { badge: D.regularPriceLabel, accessText, priceNote: own(args.regularNote) };
}
