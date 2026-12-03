// Launch of 05/12/2026 — THE CONFIGURATION, in one place.
//
// Everything Karina approved (e-mails 1a22dcf2894c2a05 §3 §5 §7 §8, 1a22e5239cea4424 §4 §5 §6,
// 1a22ef54edc47927 §5 §6 §13), word for word the content of the approved preview
// (parsed/karina-2026-11-29/lancamento-0512/local-preview-data.js — app/tests/lancamento-0512.test.ts
// compares the two files). Step 1 writes it to commercial_launches.payload; the launch operation
// (launch_0512_apply) applies THAT row and checks the result against it.

"use strict";

const SLUG = "lancamento-0512";

// 04/12/2026 13h00 Brasília (Karina 2026-12-03, msg 1a23bfe6a1cf4a9c — was 05/12 00h00, 2026-12-05T03:00:00Z).
// The ONE source of the instant: 1-preparar, 3-agendar (cron defaults) and 3-reprogramar read it.
const LAUNCH_AT = "2026-12-04T16:00:00.000Z";

// The new turma. Internal dates only (her §4): estimated exam, never published; access from the
// purchase (the same start every turma on sale carries) until two days after the estimate.
const NEW_COHORT = {
  slug: "revalida-2028-1",
  name: "Revalida 2028.1",
  test_date: "2028-04-23",
  date_confirmed: false,
  membership_starts_at_like: "revalida-2027-1",
  membership_ends_at: "2028-04-25T00:00:00.000Z",
  // "início de 2027" is what 2027.1 carries. Never a month.
  funnel_when_label: "início de 2028",
  price_cents: 249700,
};

// The four products, in display order. `before_cents` = the regular price until the launch
// (null = the product does not exist / is not on sale before it).
const PRODUCTS = [
  {
    slug: "revalida-2027-1", kind: "revalida", name: "Revalida 2027.1", is_new: false,
    before_cents: 299700, price_cents: 189700, installment_cents: 19620, installment_total_cents: 235437,
    tagline: null,
    access_text: "Acesso até a data da prova de 2027.1.",
    d60_text: "MedHelp 60D — liberado 60 dias antes da prova de 2027.1.",
  },
  {
    slug: "revalida-20272", kind: "revalida", name: "Revalida 2027.2", is_new: false,
    before_cents: 399700, price_cents: 209700, installment_cents: 21688, installment_total_cents: 260259,
    tagline: null,
    access_text: "Acesso até a data da prova de 2027.2.",
    d60_text: "MedHelp 60D — liberado 60 dias antes da prova de 2027.2.",
  },
  {
    slug: "revalida-2028-1", kind: "revalida", name: "Revalida 2028.1", is_new: true,
    before_cents: null, price_cents: 249700, installment_cents: 25825, installment_total_cents: 309903,
    tagline: null,
    access_text: "Acesso até a data da prova de 2028.1.",
    d60_text: "MedHelp 60D — liberado 60 dias antes da prova de 2028.1.",
  },
  {
    slug: "revalida-plus-2027-2-2028-1", kind: "revalida_plus", name: "Revalida Plus 2027.2 + 2028.1", is_new: true,
    first_cohort: "revalida-20272", second_cohort: "revalida-2028-1",
    before_cents: null, price_cents: 299700, installment_cents: 30997, installment_total_cents: 371958,
    tagline: "Uma preparação. Duas oportunidades.",
    access_text: "Acesso contínuo até a data da prova de 2028.1.",
    // One line per cycle.
    d60_text: [
      "MedHelp 60D — liberado 60 dias antes da prova de 2027.2.",
      "MedHelp 60D — liberado 60 dias antes da prova de 2028.1.",
    ].join("\n"),
  },
];

// Price block: the instalment leads, 12x, and NO third line (her answer of 30/11 18h16).
const PRICE_HEADLINE = "parcelado";
const HEADLINE_INSTALLMENTS = 12;
const PAY_TOTAL_TEXT = null;

// Section texts. The buy button reads the same on the sales page and on the store ("Comprar Agora";
// the sales page keeps its arrow).
const SITE_CONTENT = {
  "pricing.eyebrow": "NOVAS TURMAS, NOVAS OPORTUNIDADES",
  "pricing.headline": "Escolha sua preparação.",
  "pricing.subhead": "O sistema é o mesmo — você escolhe a opção que melhor se encaixa no seu momento de preparação para o Revalida.",
  "pricing.cohortPrompt": "Qual é a sua preparação?",
  "pricing.cta": "Comprar Agora →",
  "loja.title": "Escolha sua preparação.",
  "loja.subhead": "O sistema é o mesmo — você escolhe a opção que melhor se encaixa no seu momento de preparação para o Revalida.",
  "loja.card.cta": "Comprar Agora",
};

// Benefit lists: ONE list per surface, in order; `kind` scopes a line (null = every product).
const ALL = null, IND = "revalida", PLUS = "revalida_plus";
const BENEFITS = [
  [ALL, "Estudo por Questões — questões oficiais e simulados comentados"],
  [ALL, "Resumos Narrativos — temas em cenas clínicas"],
  [ALL, "MedVoice — cenas clínicas e raciocínio em áudio"],
  [ALL, "Revalida Up — pistas, pegadinhas e padrões de prova"],
  [ALL, "Flashcards"],
  [ALL, "AudioCards"],
  [ALL, "Meu Plano — planejamento inteligente de estudos"],
  [IND, "MedHelp 60D — plano estratégico para os 60 dias finais"],
  [ALL, "Painel de desempenho e evolução"],
  [IND, "Atualizações contínuas"],
  [PLUS, "Preparação para duas edições consecutivas do Revalida"],
  [PLUS, "Uma única matrícula"],
  [PLUS, "Acesso contínuo até a segunda prova"],
  [PLUS, "Dois ciclos completos do MedHelp 60D"],
  [PLUS, "Continuidade do Meu Plano"],
  [PLUS, "Preservação do histórico, progresso e desempenho"],
  [PLUS, "Atualizações contínuas dos materiais"],
];
// The store's MedHelp 60D panel (store_60d) is not part of this launch.
const BENEFIT_SURFACES = ["sales", "store"];

// Coupons after the launch: FLASH5 only (the coupon patch does it; these are what the checks expect).
const ACTIVE_COUPON = "FLASH5";
const FUNNEL_SETTINGS = {
  funnel_welcome_coupon_code: "",
  funnel_recovery_coupon_code: "",
  funnel_undecided_coupon_code: "",
  funnel_flashcards_coupon_code: "FLASH5",
};

/** Benefit lines as sales_benefits_save_draft takes them. */
function benefitRows() {
  return BENEFITS.map(([kind, text]) => ({ text, visible: true, kind, product_id: null }));
}

module.exports = {
  SLUG, LAUNCH_AT, NEW_COHORT, PRODUCTS, PRICE_HEADLINE, HEADLINE_INSTALLMENTS, PAY_TOTAL_TEXT,
  SITE_CONTENT, BENEFITS, BENEFIT_SURFACES, ACTIVE_COUPON, FUNNEL_SETTINGS, benefitRows,
};
