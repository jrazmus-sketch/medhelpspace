// The benefit lines of the sales page and the store (sales_benefits — Revalida Plus, etapa 4,
// part 4). Pure and client-safe: the pages, the preview and the admin editor use the same rules.

export type BenefitSurface = "sales" | "store" | "store_60d";
export const BENEFIT_SURFACES: readonly BenefitSurface[] = ["sales", "store", "store_60d"];
export type BenefitKind = "revalida" | "revalida_plus";

export type BenefitRow = {
  id?: number;
  surface: BenefitSurface;
  stage: "published" | "draft";
  product_id: number | null;
  kind: BenefitKind | null;
  text: string;
  position: number;
  visible: boolean;
};

/** A line as the editor holds it (order = array order). */
export type BenefitDraftLine = { text: string; visible: boolean; kind: BenefitKind | null; product_id: number | null };

export const MAX_BENEFIT_LINES = 40;
export const MAX_BENEFIT_TEXT = 300;

/**
 * The list a surface shows: the DRAFT when one exists and it was asked for (preview / editor),
 * otherwise the published list. In its order.
 */
export function stageRows(rows: readonly BenefitRow[], surface: BenefitSurface, preferDraft: boolean): BenefitRow[] {
  const of = (stage: BenefitRow["stage"]) =>
    rows.filter((r) => r.surface === surface && r.stage === stage).sort((a, b) => a.position - b.position || (a.id ?? 0) - (b.id ?? 0));
  const draft = preferDraft ? of("draft") : [];
  return draft.length > 0 ? draft : of("published");
}

/** A product as the benefit rules see it (the MedHelp 60D independente has its own lines only). */
export type BenefitProduct = { productId?: number | null; productKind?: BenefitKind | "medhelp_60d" };

/**
 * Does a line apply to this product? No scope = every product of the full preparation. A MedHelp 60D independente
 * product takes ONLY the lines written for it (by product): the full preparation's list does not describe it.
 */
export function lineApplies(line: Pick<BenefitRow, "product_id" | "kind">, product: BenefitProduct): boolean {
  if (line.product_id != null) return product.productId != null && line.product_id === product.productId;
  if (product.productKind === "medhelp_60d") return false;
  if (line.kind != null) return (product.productKind ?? "revalida") === line.kind;
  return true;
}

/** The visible lines of one product on one surface, in order. */
export function benefitsFor(
  rows: readonly BenefitRow[],
  surface: BenefitSurface,
  product: BenefitProduct,
  preferDraft = false,
): string[] {
  return stageRows(rows, surface, preferDraft)
    .filter((r) => r.visible && r.text.trim() !== "" && lineApplies(r, product))
    .map((r) => r.text.trim());
}

/** What the pages receive: per product slug, the lines of the sales card and of the store card; plus the 60D panel lines. */
export type StorefrontBenefits = {
  sales: Record<string, string[]>;
  store: Record<string, string[]>;
  store60d: string[];
};

export function storefrontBenefits(
  rows: readonly BenefitRow[],
  products: readonly ({ slug: string } & BenefitProduct)[],
  preferDraft = false,
): StorefrontBenefits {
  const per = (surface: BenefitSurface) => Object.fromEntries(products.map((p) => [p.slug, benefitsFor(rows, surface, p, preferDraft)]));
  return {
    sales: per("sales"),
    store: per("store"),
    // The 60D panel is one for the whole store: only lines without a scope.
    store60d: stageRows(rows, "store_60d", preferDraft)
      .filter((r) => r.visible && r.text.trim() !== "" && r.product_id == null && r.kind == null)
      .map((r) => r.text.trim()),
  };
}

/**
 * Where a product's OWN lines begin, when they close its list: the index of the first line that no
 * other product's list has, provided every line from there on is its own and every line before it
 * is shared. Null when there is nothing to set apart (no other list, no own line, own lines mixed
 * into the shared ones). Presentation only — the cards put a small label before that line.
 */
export function ownTailStart(lines: readonly string[], others: readonly (readonly string[])[]): number | null {
  if (others.length === 0) return null;
  const shared = new Set(others.flat());
  let i = lines.length;
  while (i > 0 && !shared.has(lines[i - 1])) i--;
  if (i === 0 || i === lines.length) return null;
  if (lines.slice(0, i).some((l) => !shared.has(l))) return null;
  return i;
}

export type BenefitProblem = "EMPTY_TEXT" | "TEXT_TOO_LONG" | "TOO_MANY" | "NO_VISIBLE_LINE" | "BAD_SCOPE";

/** What stops a list from being saved. A list with no visible line for everyone would publish an empty card. */
export function draftProblems(lines: readonly BenefitDraftLine[], surface: BenefitSurface): BenefitProblem[] {
  const out = new Set<BenefitProblem>();
  if (lines.length > MAX_BENEFIT_LINES) out.add("TOO_MANY");
  for (const l of lines) {
    const t = l.text.trim();
    if (t === "") out.add("EMPTY_TEXT");
    if (t.length > MAX_BENEFIT_TEXT) out.add("TEXT_TOO_LONG");
    if (l.kind != null && l.product_id != null) out.add("BAD_SCOPE");
    if (surface === "store_60d" && (l.kind != null || l.product_id != null)) out.add("BAD_SCOPE");
  }
  if (!lines.some((l) => l.visible && l.kind == null && l.product_id == null && l.text.trim() !== "")) out.add("NO_VISIBLE_LINE");
  return [...out];
}
