// Which turmas the PUBLIC may see (launch of 05/12/2026 — Karina 2026-11-30, §11: "os produtos novos
// deverão permanecer indisponíveis ao público, inclusive por links diretos").
//
// A turma has to exist — active, with its dates — before its product can be previewed or programmed
// to open at an instant. Until it opens it must not show anywhere a visitor chooses a turma (the free
// simulado, the free funnels, the lead forms). Pure and client-safe; the loader is released.ts.
//
// The rule: a turma is UNRELEASED while it cannot be bought right now AND nobody has ever been
// enrolled in it or ordered it. So a turma that was sold and then closed (a retired edition whose
// exam is still ahead) stays where it is today — its students and leads still name it — and a turma
// just created stays out until the moment its sales open, with nothing to flip by hand.

export type ReleaseCohort = {
  id: number;
  slug: string;
  active: boolean | null;
  is_for_sale: boolean | null;
  sale_ends_at: string | null;
};

/** A product on sale now, as far as release is concerned: its slug and the turma(s) it covers. */
export type ReleaseProduct = { slug: string; individual: boolean; editionSlugs: string[] };

export type ReleaseState = {
  /** Turmas whose OWN product can be bought now (the funnels link to /checkout?cohort=<turma slug>). */
  purchasable: Set<string>;
  /** Active turmas the public may not see yet. */
  unreleased: Set<string>;
};

export function releaseState(input: {
  source: "turmas" | "produtos";
  cohorts: readonly ReleaseCohort[];
  /** Under 'produtos': every product on sale now. Ignored under 'turmas'. */
  productsOnSale: readonly ReleaseProduct[];
  /** Turmas that have (or had) an enrollment, a passage into them, or an order. */
  usedCohortIds: ReadonlySet<number>;
  nowIso: string;
}): ReleaseState {
  const active = input.cohorts.filter((c) => c.active === true);
  const purchasable = new Set<string>();
  const offered = new Set<string>();
  if (input.source === "produtos") {
    for (const p of input.productsOnSale) {
      if (p.individual) purchasable.add(p.slug);
      for (const s of p.editionSlugs) offered.add(s);
    }
  } else {
    for (const c of active) {
      if (c.is_for_sale === true && (c.sale_ends_at == null || c.sale_ends_at > input.nowIso)) {
        purchasable.add(c.slug);
        offered.add(c.slug);
      }
    }
  }
  const unreleased = new Set<string>();
  for (const c of active) {
    if (!purchasable.has(c.slug) && !offered.has(c.slug) && !input.usedCohortIds.has(c.id)) unreleased.add(c.slug);
  }
  return { purchasable, unreleased };
}
