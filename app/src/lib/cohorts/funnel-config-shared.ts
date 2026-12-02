// What the free funnels, their e-mails and the "next turma" links know about the turmas — built
// from the database, never from a list in code (Karina 2026-11-25: a turma created in the admin
// must work everywhere without a code change). Pure: client components and tests import it.
// The server loader is lib/cohorts/funnel-config.ts.

/** The sentinel a lead carries before choosing a turma. Not a row of `cohorts`. */
export const UNDECIDED = "undecided";

/** site_settings keys (schema-patch-cohort-admin-autonomy.sql). */
export const FUNNEL_SETTING_KEYS = {
  defaultCohort: "default_cohort_slug",
  welcomeCoupon: "funnel_welcome_coupon_code",
  recoveryCoupon: "funnel_recovery_coupon_code",
  undecidedCoupon: "funnel_undecided_coupon_code",
  /**
   * The coupon of the "50 Flashcards gratuitos" funnel only (Karina 2026-11-30: FLASH5 is
   * advertised exclusively there). While this row does NOT exist the flashcards funnel keeps
   * offering the welcome coupon, as before (schema-patch-cupons-lancamento-2026-12-05.sql adds it).
   */
  flashcardsCoupon: "funnel_flashcards_coupon_code",
} as const;

export type FunnelCohortRow = {
  slug: string;
  name: string;
  test_date: string | null;
  date_confirmed: boolean | null;
  active: boolean | null;
  is_for_sale: boolean | null;
  display_order: number | null;
  sale_ends_at: string | null;
  funnel_when_label: string | null;
};

export type FunnelCouponRow = {
  code: string;
  discount_type: string;
  discount_value: number;
  active: boolean | null;
  archived_at: string | null;
  starts_at: string | null;
  expires_at: string | null;
  applies_to_cohort_slugs: string[] | null;
};

export type FunnelCohort = {
  slug: string;
  name: string;
  /** Exam date key (YYYY-MM-DD) — an internal reference while `dateConfirmed` is false. */
  testDate: string | null;
  dateConfirmed: boolean;
  /** "início de 2027" — what the funnels show for when the exam is. */
  whenLabel: string;
  /** On the storefront right now (active, for sale, sale not closed). */
  pickable: boolean;
};

export type OfferedCoupon = { code: string; percent: number };
export type CouponTable = Record<string, OfferedCoupon>;

export type FunnelConfig = {
  /** The turma used when a lead or a link names none. Always an existing slug when any turma exists. */
  defaultCohort: string;
  /** Every ACTIVE turma, soonest exam first. */
  cohorts: FunnelCohort[];
  /** The turmas a visitor may pick in a funnel: on the storefront, in storefront order. */
  pickable: FunnelCohort[];
  /** Coupon each turma's funnel OFFERS, by turma slug (+ the undecided sentinel). */
  welcome: CouponTable;
  recovery: CouponTable;
  /**
   * What the 50-Flashcards funnel offers (its reward screen and its e-mails), by turma slug
   * (+ the undecided sentinel when the coupon is valid for every turma). No other funnel reads it.
   */
  flashcards: CouponTable;
};

const MONTHS = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/**
 * The "quando" text of a turma. The admin's own text wins. Without one: the full date once INEP
 * confirmed it; before that ONLY the semester and the year — never a month, which would read as an
 * announced exam date (Karina's rule for every public text).
 */
export function whenLabelFor(row: Pick<FunnelCohortRow, "test_date" | "date_confirmed" | "funnel_when_label">): string {
  const own = row.funnel_when_label?.trim();
  if (own) return own;
  const key = (row.test_date ?? "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return "";
  const [, y, mo, d] = m;
  if (row.date_confirmed) return `${Number(d)} de ${MONTHS[Number(mo) - 1]} de ${y}`;
  return `${Number(mo) <= 6 ? "1º" : "2º"} semestre de ${y}`;
}

function couponUsable(c: FunnelCouponRow, nowIso: string): boolean {
  if (c.active !== true || c.archived_at) return false;
  if (c.discount_type !== "percent" || !(c.discount_value > 0)) return false;
  if (c.starts_at && c.starts_at > nowIso) return false;
  if (c.expires_at && c.expires_at <= nowIso) return false;
  return true;
}

/**
 * The code a funnel may offer for each turma: the configured code, and only where the coupon
 * itself is active, a percentage, inside its dates and valid for that turma. A turma the coupon
 * does not cover gets NO entry — the funnel then shows no code instead of one checkout refuses.
 */
function couponTable(
  code: string | null | undefined,
  undecidedCode: string | null | undefined,
  cohorts: FunnelCohort[],
  coupons: FunnelCouponRow[],
  nowIso: string,
): CouponTable {
  const byCode = new Map(coupons.map((c) => [c.code.toUpperCase(), c]));
  const table: CouponTable = {};
  const main = code ? byCode.get(code.trim().toUpperCase()) : undefined;
  if (main && couponUsable(main, nowIso)) {
    for (const c of cohorts) {
      const scope = main.applies_to_cohort_slugs;
      if (scope == null || scope.includes(c.slug)) {
        table[c.slug] = { code: main.code, percent: main.discount_value };
      }
    }
  }
  // An undecided lead picks the turma at checkout, so only an all-turma coupon can be offered.
  const und = undecidedCode ? byCode.get(undecidedCode.trim().toUpperCase()) : undefined;
  if (und && couponUsable(und, nowIso) && und.applies_to_cohort_slugs == null) {
    table[UNDECIDED] = { code: und.code, percent: und.discount_value };
  }
  return table;
}

export function buildFunnelConfig(input: {
  cohorts: FunnelCohortRow[];
  settings: Record<string, string | null | undefined>;
  coupons: FunnelCouponRow[];
  nowIso: string;
  /** Today in Brasília (YYYY-MM-DD). */
  today: string;
  /**
   * What the store says right now (lib/cohorts/released.ts). `unreleased` = turmas the public may
   * not see yet (created, never sold, sales not open): they are left out of everything here.
   * `purchasable` = turmas whose own product can be bought now; when given it decides `pickable`
   * (the store reads the product catalog), otherwise the turma's own "à venda" does, as always.
   */
  release?: { unreleased?: ReadonlySet<string> | null; purchasable?: ReadonlySet<string> | null } | null;
}): FunnelConfig {
  const { nowIso, today, settings } = input;
  const hidden = input.release?.unreleased ?? null;
  const purchasable = input.release?.purchasable ?? null;
  const active = input.cohorts.filter((c) => c.active === true && !hidden?.has(c.slug));

  const toCohort = (c: FunnelCohortRow): FunnelCohort => ({
    slug: c.slug,
    name: c.name,
    testDate: c.test_date ? c.test_date.slice(0, 10) : null,
    dateConfirmed: c.date_confirmed === true,
    whenLabel: whenLabelFor(c),
    pickable: purchasable ? purchasable.has(c.slug) : c.is_for_sale === true && (c.sale_ends_at == null || c.sale_ends_at > nowIso),
  });

  const order = new Map(active.map((c) => [c.slug, c.display_order ?? 0]));
  const cohorts = active
    .map(toCohort)
    .sort((a, b) => (a.testDate ?? "9999").localeCompare(b.testDate ?? "9999") || a.slug.localeCompare(b.slug));
  const pickable = cohorts
    .filter((c) => c.pickable)
    .sort((a, b) => (order.get(a.slug)! - order.get(b.slug)!) || (a.testDate ?? "").localeCompare(b.testDate ?? ""));

  // Default turma: the admin's choice while it is an active turma; otherwise the soonest turma on
  // sale whose exam is still ahead, then any turma on sale, then the latest active one.
  const wanted = settings[FUNNEL_SETTING_KEYS.defaultCohort]?.trim();
  const upcoming = (list: FunnelCohort[]) => list.filter((c) => c.testDate != null && c.testDate >= today);
  const defaultCohort =
    cohorts.find((c) => c.slug === wanted)?.slug ??
    upcoming(pickable).sort((a, b) => a.testDate!.localeCompare(b.testDate!))[0]?.slug ??
    pickable[0]?.slug ??
    cohorts[cohorts.length - 1]?.slug ??
    wanted ??
    UNDECIDED;

  const undecided = settings[FUNNEL_SETTING_KEYS.undecidedCoupon];
  const welcome = couponTable(settings[FUNNEL_SETTING_KEYS.welcomeCoupon], undecided, cohorts, input.coupons, nowIso);
  // The flashcards funnel has its own coupon once the setting exists (even empty = no coupon);
  // before that it offers what it always did, the welcome coupon.
  const fc = settings[FUNNEL_SETTING_KEYS.flashcardsCoupon];
  const flashcards = fc == null ? welcome : couponTable(fc, fc, cohorts, input.coupons, nowIso);
  return {
    defaultCohort,
    cohorts,
    pickable,
    welcome,
    flashcards,
    // The recovery nudges never go to an undecided lead with a code of their own.
    recovery: couponTable(settings[FUNNEL_SETTING_KEYS.recoveryCoupon], null, cohorts, input.coupons, nowIso),
  };
}

/** The turma's display name, for a slug that may be the undecided sentinel or no longer exist. */
export function cohortNameFor(config: Pick<FunnelConfig, "cohorts">, slug: string | null | undefined): string | null {
  return config.cohorts.find((c) => c.slug === slug)?.name ?? null;
}

export function whenLabelOf(config: Pick<FunnelConfig, "cohorts">, slug: string | null | undefined): string {
  return config.cohorts.find((c) => c.slug === slug)?.whenLabel ?? "";
}

export function examDateOf(config: Pick<FunnelConfig, "cohorts">, slug: string | null | undefined): string | null {
  return config.cohorts.find((c) => c.slug === slug)?.testDate ?? null;
}

/** One button of a funnel's "para qual prova você está estudando?" step. Serializable. */
export type CohortChoice = { slug: string; label: string; when: string; note?: string };

const capFirst = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * The turmas a visitor may pick, in storefront order: the first is the "Próxima prova", the last
 * (when there is more than one) "Mais tempo". The "ainda não decidi" button is the funnel's own.
 */
export function cohortChoices(config: Pick<FunnelConfig, "pickable">): CohortChoice[] {
  const list = config.pickable;
  return list.map((c, i) => ({
    slug: c.slug,
    label: c.name,
    when: capFirst(c.whenLabel),
    ...(i === 0 ? { note: "Próxima prova" } : i === list.length - 1 ? { note: "Mais tempo" } : {}),
  }));
}

/**
 * "Prova no início de 2027" / "Prova em setembro de 2027" — the sentence the questions funnel
 * shows under a turma, with the preposition the "quando" text asks for. Empty text → "".
 */
export function examPhrase(when: string): string {
  const w = when.trim();
  if (!w) return "";
  const lower = w.charAt(0).toLowerCase() + w.slice(1);
  const takesNo = /^(início|inicio|meio|fim|final|começo|comeco|1º|2º|primeiro|segundo)(?=\s|$)/i.test(lower) || /^[12]º/.test(lower);
  return `Prova ${takesNo ? "no" : "em"} ${lower}`;
}

/**
 * The turmas on sale as one phrase for running text: ["Revalida 2027.1", "Revalida 2027.2"] →
 * "Revalida 2027.1 e 2027.2" (the shared first word is said once). `lastSep` is " e " in a
 * sentence and " / " in a compact label.
 */
export function turmasPhrase(names: string[], lastSep = " e "): string {
  const list = names.map((n) => n.trim()).filter(Boolean);
  if (list.length === 0) return "";
  const first = list[0].split(" ")[0];
  const shared = list.length > 1 && list.every((n) => n.startsWith(first + " ") && n.length > first.length + 1);
  const parts = shared ? [list[0], ...list.slice(1).map((n) => n.slice(first.length + 1))] : list;
  if (parts.length === 1) return parts[0];
  const sep = lastSep.trim() === "/" ? lastSep : ", ";
  return parts.slice(0, -1).join(sep) + lastSep + parts[parts.length - 1];
}
