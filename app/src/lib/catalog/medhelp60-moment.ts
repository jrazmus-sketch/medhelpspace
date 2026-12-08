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
// The texts below are Karina's illustrative wording (her e-mail of 2026-12-08); each one can be replaced per
// product from the admin (draftable columns). Final texts and layout are hers to approve later.

export type Medhelp60Moment = "pre_venda" | "lancamento" | "regular";

export const MEDHELP60_DEFAULT_TEXTS = {
  presalePriceLabel: "Preço exclusivo de pré-venda",
  presaleAccessText: "Acesso programado.",
  presaleNote: "Liberação 60 dias antes da prova.",
  launchPriceLabel: "Preço especial de lançamento",
  launchAccessText: "Acesso imediato após a confirmação do pagamento.",
  launchNote: "Condição especial até o encerramento da campanha.",
  regularAccessText: "Acesso imediato após a confirmação do pagamento.",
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
 * What the price block says in a moment. `badge` = the price label (shown as the campaign's name: no struck
 * price, no percentage); `accessText`; `priceNote` = the moment's line + "Após a campanha: <regular price>."
 * while the campaign runs.
 */
export function medhelp60Display(args: {
  texts: Medhelp60MomentTexts;
  moment: Medhelp60Moment;
  accessScheduled: boolean;
  regularPriceLabel: string;
  regularNote?: string | null;
}): { badge: string | null; accessText: string; priceNote: string | null } {
  const t = args.texts;
  const D = MEDHELP60_DEFAULT_TEXTS;
  const after = `Após a campanha: ${args.regularPriceLabel}.`;
  const accessText = args.accessScheduled
    ? own(t.presale_access_text) ?? D.presaleAccessText
    : args.moment === "lancamento"
      ? own(t.launch_access_text) ?? D.launchAccessText
      : own(t.access_text) ?? D.regularAccessText;
  if (args.moment === "pre_venda") {
    return { badge: own(t.presale_price_label) ?? D.presalePriceLabel, accessText, priceNote: `${own(t.presale_note) ?? D.presaleNote} ${after}` };
  }
  if (args.moment === "lancamento") {
    return { badge: own(t.launch_price_label) ?? D.launchPriceLabel, accessText, priceNote: `${own(t.launch_note) ?? D.launchNote} ${after}` };
  }
  return { badge: null, accessText, priceNote: own(args.regularNote) };
}
