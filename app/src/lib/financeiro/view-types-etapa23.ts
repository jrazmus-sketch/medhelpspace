// Financeiro v3 — Etapas 2 and 3 (Tributos e notas fiscais; Receitas, competência e sócia). Plain, serializable shapes
// passed from the server pages (which read the fin_* tables with the service role) to the client screens: dates stay
// "YYYY-MM-DD", months "YYYY-MM", money in cents. Pure types and helpers only — nothing here touches the database.

export type SaleProduct = "revalida" | "clinact";

/** A document attached to a movement (tax month, tax year, sale, NFS-e, partner movement). */
export interface AttachedDocView {
  linkId: number;
  documentId: number;
  code: string;
  title: string;
  docType: string;
}

/** One sale (a Revalida order or a ClinAct invoice) with what the Financeiro records about it. */
export interface SaleView {
  /** "revalida:<order uuid>" or "clinact:<invoice id>" */
  key: string;
  product: SaleProduct;
  /** Order uuid (revalida) or invoice id (clinact): what the actions take as `saleRef`. */
  ref: string;
  item: string;
  customerName: string;
  /** Brasília calendar date of the order. */
  orderDate: string;
  /** Brasília calendar date of the payment confirmation; null when PagBank sent none. */
  paidDate: string | null;
  /** YYYY-MM of the payment (the order date when there is no payment date). */
  payMonth: string;
  /** YYYY-MM; null = "A informar". */
  competenceMonth: string | null;
  competenceReason: string | null;
  availableDate: string | null;
  /** Payment before 2027-01-01: cash-regime history, not an operation of the new base. */
  operation2026: boolean;
  baseCents: number | null;
  discountCents: number | null;
  interestCents: number | null;
  chargedCents: number;
  status: "paid" | "refunded";
  /** Amount refunded, from the platform records; null when unknown (the totals then fall back to the charged amount). */
  refundCents: number | null;
  nfseNumber: string | null;
  nfseStatus: string | null;
  nfseIssuedOn: string | null;
  /** Documents linked to the sale itself (entity "receita"). */
  revenueDocs: AttachedDocView[];
  /** NFS-e files (entity "nfse"). */
  nfseDocs: AttachedDocView[];
}

export const REFUND_KINDS = ["estorno_plataforma", "estorno_pagbank", "chargeback", "estorno_parcial"] as const;
export type RefundKindValue = (typeof REFUND_KINDS)[number];
export const REFUND_FISCAL_STATES = ["a_definir", "retificacao_pgdas", "sem_ajuste", "outro"] as const;
export type RefundFiscalState = (typeof REFUND_FISCAL_STATES)[number];

export interface RefundEventView {
  id: number;
  saleKey: string;
  kind: RefundKindValue;
  /** null = "A confirmar". */
  eventDate: string | null;
  dateSource: string;
  amountCents: number | null;
  origin: "automatico" | "manual";
  fiscalState: RefundFiscalState;
  fiscalNote: string | null;
  fiscalPeriodId: number | null;
  fiscalPeriodCode: string | null;
  status: "ativo" | "anulado";
  voidReason: string | null;
}

export const TAX_SITUATIONS = ["sem_movimento", "apuracao_pendente", "a_vencer", "pago", "em_atraso"] as const;
export type TaxSituation = (typeof TAX_SITUATIONS)[number];

export interface TaxPeriodView {
  id: number;
  code: string;
  /** YYYY-MM */
  competenceMonth: string;
  situation: TaxSituation;
  noMovement: boolean;
  officialAmountCents: number | null;
  dueDate: string | null;
  paidDate: string | null;
  paidAmountCents: number | null;
  retificationInProgress: boolean;
  notes: string | null;
  /** Document types still expected for the month (PGDAS-D, receipt, apuração, DAS guide, DAS receipt). */
  missingDocs: string[];
  hasPendency: boolean;
  /** 2026 and earlier: cash-regime history (the new base is by competence from 2027). */
  cashRegimeHistory: boolean;
  docs: AttachedDocView[];
}

export interface TaxYearView {
  id: number;
  year: number;
  code: string;
  notes: string | null;
  docs: AttachedDocView[];
}

export interface SubstitutionView {
  id: number;
  product: SaleProduct;
  saleRef: string;
  originalNumber: string;
  substituteNumber: string;
  eventDate: string;
  reason: string;
  status: "ativo" | "anulado";
  voidReason: string | null;
}

export const MOVEMENT_KINDS = [
  "reembolso",
  "aporte",
  "emprestimo",
  "devolucao_emprestimo",
  "pro_labore",
  "encargos_pro_labore",
  "distribuicao_lucros",
  "outra_retirada",
] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** Kinds that need a competence month (they are company expenses in their competence). */
export const KINDS_NEEDING_COMPETENCE: readonly string[] = ["pro_labore", "encargos_pro_labore"];

export interface AllocationView {
  id: number;
  movementId: number;
  expenseId: number;
  expenseCode: string;
  expenseDescription: string;
  amountCents: number;
}

export interface PartnerMovementView {
  id: number;
  code: string;
  kind: MovementKind;
  movementDate: string;
  competenceMonth: string | null;
  amountCents: number;
  description: string | null;
  classificationPending: boolean;
  status: "ativo" | "cancelado";
  cancelReason: string | null;
  docs: AttachedDocView[];
  /** Active allocations only (a reimbursement; empty for the other kinds). */
  allocations: AllocationView[];
  allocatedCents: number;
}

export interface PartnerBalanceView {
  reimbursableCents: number;
  reimbursedCents: number;
  awaitingCents: number;
  loansCents: number;
  loanRepaymentsCents: number;
}

export const COMPETENCE_RULES = ["confirmacao_pagamento", "emissao_nfse"] as const;
export type CompetenceRule = (typeof COMPETENCE_RULES)[number];

/** The stored value of the competence rule setting → a known rule, or null ("aguardando confirmação do contador"). */
export function readCompetenceRule(value: unknown): CompetenceRule | null {
  return typeof value === "string" && (COMPETENCE_RULES as readonly string[]).includes(value) ? (value as CompetenceRule) : null;
}
