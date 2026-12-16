import type { DocumentState, FundingSource, PartnerState, PaymentState } from "@/lib/financeiro/rules";

// Plain, serializable shapes passed from the server pages (which read the fin_* tables with the service role) to the
// client screens. Nothing here is a database row as-is: dates stay "YYYY-MM-DD", months "YYYY-MM", money in cents.

export interface CategoryOption {
  id: number;
  name: string;
  active: boolean;
}

export type ExpenseStatus = "confirmada" | "prevista" | "cancelada";

export interface ExpenseRow {
  id: number;
  code: string;
  description: string;
  supplierName: string | null;
  categoryId: number;
  categoryName: string;
  amountCents: number;
  expenseDate: string;
  /** YYYY-MM */
  competenceMonth: string;
  dueDate: string | null;
  paidDate: string | null;
  paymentMethod: string | null;
  fundingSource: FundingSource;
  costCenter: string | null;
  notes: string | null;
  status: ExpenseStatus;
  cancelReason: string | null;
  docsNotApplicable: boolean;
  docsNaReason: string | null;
  recurrenceId: number | null;
  paymentBatchRef: string | null;
  partnerConfirmedAt: string | null;
  documentsCount: number;
  documentState: DocumentState;
  paymentState: PaymentState;
  partnerState: PartnerState | null;
  /** Sum of the active reimbursement allocations linked to the expense (Etapa 3). */
  reimbursedCents: number;
}

export interface RecurrenceRow {
  id: number;
  description: string;
  supplierName: string | null;
  categoryId: number;
  categoryName: string;
  amountCents: number;
  frequency: "mensal" | "anual";
  dueDay: number | null;
  /** YYYY-MM */
  startMonth: string;
  endMonth: string | null;
  paymentMethod: string | null;
  fundingSource: FundingSource;
  costCenter: string | null;
  notes: string | null;
  active: boolean;
  endReason: string | null;
}

/** A light expense reference for searching and for naming a document link. */
export interface ExpenseOption {
  id: number;
  code: string;
  description: string;
  supplierName: string | null;
  amountCents: number;
  expenseDate: string;
  status: ExpenseStatus;
}

export interface DocumentVersionView {
  id: number;
  versionNo: number;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  replaceReason: string | null;
  uploadedByName: string;
  uploadedAt: string;
  backupCopiedAt: string | null;
}

export interface DocumentLinkView {
  id: number;
  entityType: string;
  entityId: string;
  /** The code of the linked movement (e.g. DES-2027-0012), or "type #id" for kinds without a screen yet. */
  label: string;
  /** Short description of the linked movement, when known. */
  detail: string | null;
  createdAt: string;
  removedAt: string | null;
  removedReason: string | null;
}

export interface DocumentView {
  id: number;
  code: string;
  title: string;
  docType: string;
  referenceDate: string | null;
  /** YYYY-MM */
  competenceMonth: string | null;
  supplierName: string | null;
  notes: string | null;
  status: "ativo" | "arquivado";
  archiveReason: string | null;
  currentVersion: number;
  updatedAt: string;
  updatedByName: string;
  versions: DocumentVersionView[];
  links: DocumentLinkView[];
}

export interface SettingView {
  key: string;
  value: unknown;
  note: string | null;
  updatedAt: string;
  updatedByName: string;
}
