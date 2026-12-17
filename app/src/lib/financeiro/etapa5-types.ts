// Financeiro v3 — Etapa 5: the normalized data the indicators, the cash flow and the closing read, and what the
// screens receive. Days are "YYYY-MM-DD" (Brasília calendar), months "YYYY-MM". No server-only import here.

export interface FinanceData {
  sales: {
    key: string;
    chargedCents: number;
    paidDay: string | null;
    competence: string | null;
    availableDay: string | null;
    refunded: boolean;
    refundCents: number | null;
    nfseStatus: string | null;
    nfseNumber: string | null;
    updatedAt: string | null;
  }[];
  refunds: { saleKey: string; day: string | null; amountCents: number; active: boolean; updatedAt: string }[];
  expenses: {
    id: number;
    code: string;
    description: string;
    amountCents: number;
    day: string | null;
    competence: string | null;
    dueDay: string | null;
    paidDay: string | null;
    funding: "empresa" | "socia";
    status: string;
    recurring: boolean;
    paymentState: string;
    documentState: string;
    partnerState: string | null;
    updatedAt: string;
  }[];
  taxes: {
    id: number;
    code: string;
    competence: string;
    noMovement: boolean;
    officialCents: number | null;
    dueDay: string | null;
    paidDay: string | null;
    paidCents: number | null;
    situation: string;
    missingDocs: string[];
    docTypes: string[];
    updatedAt: string;
  }[];
  taxYears: { id: number; year: number; code: string }[];
  movements: {
    id: number;
    code: string;
    kind: string;
    day: string;
    competence: string | null;
    amountCents: number;
    classificationPending: boolean;
    active: boolean;
    updatedAt: string;
  }[];
  partnerBalance: { reimbursableCents: number; reimbursedCents: number; awaitingCents: number; loansCents: number; loanRepaymentsCents: number };
  openingBalance: { day: string; cents: number } | null;
  provisionPercent: number | null;
  links: { entityType: string; entityId: string; docType: string; changedAt: string }[];
  exportPackages: { id: number; mode: string; from: string; to: string; groups: string[]; status: string; finishedAt: string | null }[];
  closings: ClosingRow[];
  pagbank: {
    imports: { id: number; extract: "transacional" | "financeiro"; from: string; to: string; simulated: boolean }[];
    movements: PagbankMovement[];
    reviewed: Map<string, string>;
  };
  nfseSubstitutions: { active: boolean }[];
}

export interface PagbankMovement {
  transactionCode: string;
  type: string;
  installmentNo: number;
  installmentsTotal: number | null;
  eventDay: string;
  releaseDay: string | null;
  settled: boolean;
  method: string | null;
  grossCents: number;
  feeCents: number;
  netCents: number;
  saleKey: string | null;
}

export interface ClosingRow {
  id: number;
  kind: "mes" | "ano";
  start: string;
  status: "aberto" | "fechado";
  confirmations: Record<string, { by: string; at: string } | undefined>;
  bankBalanceCents: number | null;
  bankBalanceDay: string | null;
  notes: string | null;
  closedAt: string | null;
}

/** Why a figure is incomplete or pending: an i18n code under financeiro.indicators.reason, with its count. */
export interface Reason {
  code: string;
  count?: number;
}

export type IndicatorKey =
  | "faturamento"
  | "recebimentos"
  | "aReceber"
  | "taxas"
  | "liquidos"
  | "despesas"
  | "impostosProvisionados"
  | "impostosApurados"
  | "impostosPagos"
  | "resultado"
  | "saldoDisponivel"
  | "saldoSocia"
  | "contasPagar"
  | "documentosPendentes";

export interface Indicator {
  key: IndicatorKey;
  /** ok: complete · incompleto: computed without some of its parts (value shown as partial) · pendente: cannot be computed */
  state: "ok" | "incompleto" | "pendente";
  cents: number | null;
  count?: number;
  reasons: Reason[];
}

export interface CashFlowMonth {
  month: string;
  inCents: number;
  outCents: number;
  /** PagBank receipts of the month are not known (report not imported). */
  inIncomplete: boolean;
  lines: { key: string; cents: number }[];
}
export interface CashFlowProjection {
  month: string;
  payablesCents: number;
  taxesCents: number;
  receivablesCents: number | null;
}

export type StepState = "concluida" | "pendente" | "nao_aplicavel";
export interface ClosingStep {
  n: number;
  state: StepState;
  /** The step asks for a person's confirmation in addition to the automatic check. */
  needsConfirmation: boolean;
  confirmed: boolean;
  confirmedBy?: string;
  reasons: Reason[];
  /** Where to fix what is pending. */
  href: string;
}

export interface MonthClosingView {
  month: string;
  status: "aberto" | "fechado";
  closedAt: string | null;
  steps: ClosingStep[];
  financialDone: boolean;
  taxDone: boolean;
  bankBalanceCents: number | null;
  bankBalanceDay: string | null;
  /** Saldo financeiro disponível computed for the end of the month, to compare with the bank balance. */
  computedBalance: Indicator;
  notes: string | null;
  events: { action: "fechamento" | "reabertura"; reason: string | null; at: string; by: string }[];
}

export interface YearClosingView {
  year: number;
  status: "aberto" | "fechado";
  closedAt: string | null;
  months: { month: string; status: "aberto" | "fechado" | "fora" }[];
  defisAttached: boolean;
  allMonthsClosed: boolean;
  summary: Indicator[];
  events: MonthClosingView["events"];
}
