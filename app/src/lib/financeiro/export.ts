import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { toDateKeyBR } from "@/lib/br-date";
import { loadSales, type SaleRow } from "./revenue";
import { buildCsv, buildXlsx, type Cell, type Sheet } from "./xlsx";
import { extensionFor, isDateKey, isMonthKey, type AllowedContentType } from "./rules";
import { loadFinanceData } from "./etapa5-data";
import { computeCashFlow, computeIndicators, monthOf, monthsBetween, pagbankCovered } from "./indicators";
import { computeDivergences } from "./reconcile";
import { computeClosingSteps } from "./closing-steps";
import type { Reason } from "./etapa5-types";
import ptBR from "@/locales/admin/pt-BR.json" with { type: "json" };

// Financeiro v3 — Etapa 4: the accounting package (plan v3 item 12). The server prepares the spreadsheets, the list
// of original files (with their SHA-256) and the pending items; the browser assembles the ZIP and writes it straight
// to disk (item 12.1). Documents enter by the competence they belong to, not by the date they were issued or paid.

export const EXPORT_GROUPS = ["01", "02", "03", "04", "05", "06", "07"] as const;
export type ExportGroup = (typeof EXPORT_GROUPS)[number];
export const GROUP_FOLDERS: Record<ExportGroup, string> = {
  "01": "01 Receitas e vendas",
  "02": "02 Despesas",
  "03": "03 Notas fiscais",
  "04": "04 PagBank",
  "05": "05 Tributos",
  "06": "06 Movimentações da sócia",
  "07": "07 Fechamento financeiro",
};

export interface ExportSelection {
  mode: "mes" | "datas" | "competencias" | "ano";
  /** mes: YYYY-MM · competencias: YYYY-MM · datas: YYYY-MM-DD · ano: YYYY */
  from: string;
  to: string;
  groups: ExportGroup[];
  format: "xlsx" | "csv";
}

export interface NormalizedSelection extends ExportSelection {
  periodFrom: string; // YYYY-MM-DD
  periodTo: string; // YYYY-MM-DD
  basis: "competencia" | "datas";
  label: string;
  key: string;
}

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

export function normalizeSelection(s: ExportSelection): NormalizedSelection | null {
  if (!s || !["mes", "datas", "competencias", "ano"].includes(s.mode)) return null;
  if (s.format !== "xlsx" && s.format !== "csv") return null;
  const groups = [...new Set(s.groups)].filter((g) => (EXPORT_GROUPS as readonly string[]).includes(g)).sort() as ExportGroup[];
  if (!groups.length) return null;
  let periodFrom: string, periodTo: string, label: string;
  if (s.mode === "mes") {
    if (!isMonthKey(s.from)) return null;
    periodFrom = `${s.from}-01`;
    periodTo = lastDay(s.from);
    label = s.from;
  } else if (s.mode === "competencias") {
    if (!isMonthKey(s.from) || !isMonthKey(s.to) || s.to < s.from) return null;
    periodFrom = `${s.from}-01`;
    periodTo = lastDay(s.to);
    label = s.from === s.to ? s.from : `${s.from}_a_${s.to}`;
  } else if (s.mode === "ano") {
    if (!/^\d{4}$/.test(s.from)) return null;
    periodFrom = `${s.from}-01-01`;
    periodTo = `${s.from}-12-31`;
    label = s.from;
  } else {
    if (!isDateKey(s.from) || !isDateKey(s.to) || s.to < s.from) return null;
    periodFrom = s.from;
    periodTo = s.to;
    label = `${s.from}_a_${s.to}`;
  }
  const basis = s.mode === "datas" ? "datas" : "competencia";
  return { ...s, groups, periodFrom, periodTo, basis, label, key: `${basis}:${periodFrom}..${periodTo}|${groups.join(",")}|${s.format}` };
}

export interface PlannedFile {
  path: string;
  versionId: number;
  sha256: string;
  size: number;
  record: string;
}
export interface PlannedReport {
  path: string;
  /** base64 of the file bytes */
  data: string;
}
export interface Pendency {
  area: string;
  record: string;
  description: string;
}
export interface PackagePlan {
  reports: PlannedReport[];
  files: PlannedFile[];
  pendencies: Pendency[];
  /** record id → fingerprint of its exported line; file path → sha256 */
  manifest: { records: Record<string, string>; files: Record<string, string> };
}

const fp = (row: Cell[]) => createHash("sha256").update(JSON.stringify(row)).digest("hex").slice(0, 16);
const brMonth = (d: string | null | undefined) => (d ? `${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const brDate = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const brIso = (iso: string | null | undefined) => (iso ? brDate(toDateKeyBR(iso)) : "");
const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/[^A-Za-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

const PAYMENT_STATE_PT: Record<string, string> = {
  paga: "Paga", paga_pela_socia: "Paga pela sócia", a_pagar: "A pagar", vence_7_dias: "Vence em 7 dias", vencida: "Vencida",
  prevista: "Prevista", cancelada: "Cancelada",
};
const DOC_STATE_PT: Record<string, string> = { ok: "Com documento", pendente: "Documento pendente", nao_aplicavel: "Não aplicável", cancelada: "Cancelada" };
const PARTNER_STATE_PT: Record<string, string> = {
  aguardando_documentacao: "Aguardando documentação", aguardando_confirmacao: "Aguardando confirmação", reembolsavel: "Reembolsável",
  reembolsado_parcial: "Reembolsado em parte", reembolsado: "Reembolsado",
};
const TAX_SITUATION_PT: Record<string, string> = { sem_movimento: "Sem movimento", apuracao_pendente: "Apuração pendente", pago: "Pago", em_atraso: "Em atraso", a_vencer: "A vencer" };
const REFUND_KIND_PT: Record<string, string> = { estorno_plataforma: "Estorno pela plataforma", estorno_pagbank: "Estorno no PagBank", chargeback: "Chargeback", estorno_parcial: "Estorno parcial" };
const FISCAL_PT: Record<string, string> = { a_definir: "Ajuste fiscal a definir", retificacao_pgdas: "Retificação do PGDAS-D", sem_ajuste: "Sem ajuste", outro: "Outro" };
const MOVEMENT_PT: Record<string, string> = {
  reembolso: "Reembolso", aporte: "Aporte de capital", emprestimo: "Empréstimo da sócia", devolucao_emprestimo: "Devolução de empréstimo",
  pro_labore: "Pró-labore", encargos_pro_labore: "Encargos do pró-labore", distribuicao_lucros: "Distribuição de lucros", outra_retirada: "Outra retirada",
};
const NFSE_PT: Record<string, string> = { issued: "Emitida", cancelled: "Cancelada", skipped: "Dispensada" };
const METHOD_PT: Record<string, string> = { pix: "Pix", credit_card: "Cartão de crédito", cartao: "Cartão de crédito", boleto: "Boleto" };

// Etapa 5 texts come from the admin locale (pt-BR), the same words the screens show.
const FIN_PT = (ptBR as unknown as { financeiro: Record<string, unknown> }).financeiro as {
  reason: Record<string, string>;
  indicators: Record<string, { title: string }>;
  closing: { steps: Record<string, { title: string }>; stepState: Record<string, string> };
};
const IND_PT = FIN_PT.indicators;
const STEP_PT = FIN_PT.closing.steps;
const STEP_STATE_PT = FIN_PT.closing.stepState;
const reasonsPt = (rs: Reason[]) =>
  rs.map((r) => (FIN_PT.reason[r.code] ?? r.code).replace("{{count}}", String(r.count ?? ""))).join("; ");
const PB_TYPE_PT: Record<string, string> = {
  venda: "Venda", cancelamento: "Cancelamento", chargeback: "Chargeback", disputa: "Disputa", taxa: "Taxa", ajuste: "Ajuste", outro: "Outro",
};
const PB_METHOD_PT: Record<string, string> = { pix: "Pix", boleto: "Boleto", credito: "Cartão de crédito", debito: "Cartão de débito", outro: "Outro" };
const DIV_PT: Record<string, string> = {
  transacao_sem_pedido: "Transação do PagBank sem venda na plataforma",
  pedido_sem_transacao: "Venda da plataforma sem transação no PagBank",
  valor_diferente: "Valor diferente entre a venda e o PagBank",
};
/** The sale's code as in folder 01 (VENDA-RV-xxxxxxxx / VENDA-CA-<id>). */
const saleRef = (key: string) => (key.startsWith("revalida:") ? `VENDA-RV-${key.slice(9, 17)}` : `VENDA-CA-${key.slice(8)}`);

async function all<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

type Row = Record<string, unknown>;

export async function buildPackagePlan(sel: NormalizedSelection): Promise<PackagePlan> {
  const admin = createAdminClient();
  const inRange = (d: string | null | undefined) => !!d && d >= sel.periodFrom && d <= sel.periodTo;
  const want = (g: ExportGroup) => sel.groups.includes(g);
  const reports: PlannedReport[] = [];
  const files: PlannedFile[] = [];
  const pendencies: Pendency[] = [];
  const records: Record<string, string> = {};

  const [sales, metas, refunds, expenses, suppliers, categories, taxPeriods, taxYears, subs, movements, allocations, links, docs, versions] =
    await Promise.all([
      loadSales(),
      all<Row>((a, b) => admin.from("fin_revenue_meta").select("sale_key, competence_month, competence_reason, available_date").range(a, b)),
      all<Row>((a, b) => admin.from("fin_refund_events").select("*").range(a, b)),
      all<Row>((a, b) => admin.from("fin_expense_overview").select("*").order("id").range(a, b)),
      all<Row>((a, b) => admin.from("fin_suppliers").select("id, name").range(a, b)),
      all<Row>((a, b) => admin.from("fin_categories").select("id, name").range(a, b)),
      all<Row>((a, b) => admin.from("fin_tax_period_overview").select("*").order("competence_month").range(a, b)),
      all<Row>((a, b) => admin.from("fin_tax_years").select("*").range(a, b)),
      all<Row>((a, b) => admin.from("fin_nfse_substitutions").select("*").range(a, b)),
      all<Row>((a, b) => admin.from("fin_partner_movements").select("*").order("movement_date").range(a, b)),
      all<Row>((a, b) => admin.from("fin_reimbursement_allocations").select("*").eq("status", "ativo").range(a, b)),
      all<Row>((a, b) => admin.from("fin_document_links").select("document_id, entity_type, entity_id").is("removed_at", null).range(a, b)),
      all<Row>((a, b) => admin.from("fin_documents").select("id, code, title, doc_type, current_version").eq("status", "ativo").range(a, b)),
      all<Row>((a, b) => admin.from("fin_document_versions").select("id, document_id, version_no, original_filename, content_type, size_bytes, sha256").range(a, b)),
    ]);
  const supplierName = new Map(suppliers.map((s) => [s.id as number, s.name as string]));
  const categoryName = new Map(categories.map((c) => [c.id as number, c.name as string]));
  const metaOf = new Map(metas.map((m) => [m.sale_key as string, m]));
  const docById = new Map(docs.map((d) => [d.id as number, d]));
  const currentVersion = new Map<number, Row>();
  for (const v of versions) {
    const d = docById.get(v.document_id as number);
    if (d && d.current_version === v.version_no) currentVersion.set(d.id as number, v);
  }
  const linksOf = new Map<string, number[]>();
  for (const l of links) {
    const k = `${l.entity_type}:${l.entity_id}`;
    linksOf.set(k, [...(linksOf.get(k) ?? []), l.document_id as number]);
  }

  /** Adds the current version of every document linked to the record; returns the file names for the sheet. */
  const attach = (group: ExportGroup, entityType: string, entityId: string, recordCode: string): string => {
    const names: string[] = [];
    for (const docId of linksOf.get(`${entityType}:${entityId}`) ?? []) {
      const d = docById.get(docId);
      const v = currentVersion.get(docId);
      if (!d || !v) continue;
      const ext = extensionFor(v.content_type as AllowedContentType) ?? "bin";
      const base = slug(String(v.original_filename ?? d.title ?? "")) || "documento";
      const name = `${recordCode}_${d.code}_v${v.version_no}_${base}.${ext}`;
      const path = `${GROUP_FOLDERS[group]}/Documentos/${name}`;
      if (!files.some((f) => f.path === path)) {
        files.push({ path, versionId: v.id as number, sha256: v.sha256 as string, size: Number(v.size_bytes), record: recordCode });
      }
      names.push(name);
    }
    return names.join(" | ");
  };
  const push = (group: ExportGroup, base: string, sheets: Sheet[]) => {
    for (const sh of sheets) for (const r of sh.rows) records[`${group}:${sh.name}:${r[0]}`] = fp(r);
    if (sel.format === "xlsx") {
      reports.push({ path: `${GROUP_FOLDERS[group]}/${base}.xlsx`, data: Buffer.from(buildXlsx(sheets)).toString("base64") });
    } else {
      for (const sh of sheets) reports.push({ path: `${GROUP_FOLDERS[group]}/${base} - ${sh.name}.csv`, data: Buffer.from(buildCsv(sh), "utf8").toString("base64") });
    }
  };

  // ── Sales in the selection ────────────────────────────────────────────────────────────────────────────
  const saleIn = (s: SaleRow) => {
    const comp = (metaOf.get(s.key)?.competence_month as string | null) ?? null;
    const paidDay = toDateKeyBR(s.paidAt ?? s.orderDate);
    if (sel.basis === "datas") return inRange(paidDay);
    return comp ? inRange(comp) : inRange(paidDay);
  };
  const saleSet = sales.filter(saleIn);
  const saleCode = (s: SaleRow) => (s.product === "revalida" ? `VENDA-RV-${s.ref.slice(0, 8)}` : `VENDA-CA-${s.ref}`);

  if (want("01")) {
    const rows: Cell[][] = saleSet.map((s) => {
      const m = metaOf.get(s.key);
      const comp = (m?.competence_month as string | null) ?? null;
      if (!comp) pendencies.push({ area: "Receitas", record: saleCode(s), description: "Competência fiscal não informada" });
      return [
        saleCode(s), s.product === "revalida" ? "Revalida" : "ClinAct", s.item, brIso(s.orderDate), brIso(s.paidAt),
        comp ? brMonth(comp) : "A informar", (m?.competence_reason as string) ?? "",
        s.paidAt && toDateKeyBR(s.paidAt) < "2027-01-01" ? "Sim" : "Não",
        s.baseCents, s.discountCents, s.interestCents, s.chargedCents, METHOD_PT[s.paymentMethod ?? ""] ?? s.paymentMethod ?? "", s.installments,
        s.status === "refunded" ? "Estornada" : "Paga", s.nfse.number ?? "", brDate(m?.available_date as string | null),
        attach("01", "receita", s.key, saleCode(s)),
      ];
    });
    const saleKeys = new Set(saleSet.map((s) => s.key));
    const saleByKey = new Map(sales.map((s) => [s.key, s]));
    const periodCode = new Map(taxPeriods.map((t) => [t.id as number, t.code as string]));
    const refundRows: Cell[][] = refunds
      .filter((r) => saleKeys.has(r.sale_key as string) || inRange(r.event_date as string | null))
      .map((r) => {
        const s = saleByKey.get(r.sale_key as string);
        const code = `EST-${r.id}`;
        if (r.status === "ativo" && r.fiscal_state === "a_definir") pendencies.push({ area: "Estornos", record: code, description: "Ajuste fiscal a definir" });
        if (r.status === "ativo" && !r.event_date) pendencies.push({ area: "Estornos", record: code, description: "Data do estorno a confirmar" });
        return [
          code, s ? saleCode(s) : String(r.sale_key), REFUND_KIND_PT[r.kind as string] ?? r.kind as string, brDate(r.event_date as string | null) || "A confirmar",
          r.origin === "automatico" ? "Automática" : "Manual", r.amount_cents as number | null, FISCAL_PT[r.fiscal_state as string] ?? "",
          (r.fiscal_note as string) ?? "", r.fiscal_period_id ? periodCode.get(r.fiscal_period_id as number) ?? "" : "", r.status === "ativo" ? "Ativo" : "Anulado",
        ];
      });
    push("01", "Receitas e vendas", [
      {
        name: "Vendas",
        header: ["Identificação", "Produto", "Item", "Data do pedido", "Confirmação do pagamento", "Competência fiscal", "Motivo da competência",
          "Operação de 2026", "Valor original", "Desconto", "Acréscimo do parcelamento", "Valor cobrado", "Forma de pagamento", "Parcelas",
          "Situação", "NFS-e", "Disponibilização pelo PagBank", "Arquivos"],
        rows,
        moneyColumns: [8, 9, 10, 11],
      },
      {
        name: "Estornos e chargebacks",
        header: ["Identificação", "Venda", "Tipo", "Data", "Origem", "Valor", "Efeito fiscal", "Observação fiscal", "Competência tributária", "Situação"],
        rows: refundRows,
        moneyColumns: [5],
      },
    ]);
  }

  // ── Expenses ─────────────────────────────────────────────────────────────────────────────────────────
  const expenseSet = expenses.filter((e) => (sel.basis === "datas" ? inRange(e.expense_date as string) : inRange(e.competence_month as string)));
  if (want("02")) {
    const rows: Cell[][] = expenseSet.map((e) => {
      const code = e.code as string;
      if (e.document_state === "pendente") pendencies.push({ area: "Despesas", record: code, description: "Documento pendente" });
      if (e.status === "prevista") pendencies.push({ area: "Despesas", record: code, description: "Recorrência prevista sem confirmação" });
      return [
        code, e.description as string, supplierName.get(e.supplier_id as number) ?? "", categoryName.get(e.category_id as number) ?? "",
        e.amount_cents as number, brDate(e.expense_date as string), brMonth(e.competence_month as string), brDate(e.due_date as string | null),
        brDate(e.paid_date as string | null), (e.payment_method as string) ?? "", e.funding_source === "socia" ? "Sócia" : "Empresa",
        (e.cost_center as string) ?? "", e.status === "confirmada" ? "Confirmada" : e.status === "prevista" ? "Prevista" : "Cancelada",
        PAYMENT_STATE_PT[e.payment_state as string] ?? "", DOC_STATE_PT[e.document_state as string] ?? "",
        (e.docs_na_reason as string) ?? (e.cancel_reason as string) ?? "", (e.notes as string) ?? "", attach("02", "despesa", String(e.id), code),
      ];
    });
    push("02", "Despesas", [
      {
        name: "Despesas",
        header: ["Identificação", "Descrição", "Fornecedor", "Categoria", "Valor", "Data", "Competência", "Vencimento", "Pagamento",
          "Forma de pagamento", "Origem dos recursos", "Centro de custo", "Situação", "Situação do pagamento", "Documentação", "Motivo",
          "Observações", "Arquivos"],
        rows,
        moneyColumns: [4],
      },
    ]);
  }

  // ── NFS-e ────────────────────────────────────────────────────────────────────────────────────────────
  if (want("03")) {
    const subOf = new Map<string, Row[]>();
    for (const s of subs) subOf.set(`${s.product}:${s.sale_ref}`, [...(subOf.get(`${s.product}:${s.sale_ref}`) ?? []), s]);
    const rows: Cell[][] = saleSet.map((s) => {
      if (s.status === "paid" && !s.nfse.status) pendencies.push({ area: "Notas fiscais", record: saleCode(s), description: "NFS-e ainda não registrada" });
      const active = (subOf.get(s.key) ?? []).filter((x) => x.status === "ativo");
      return [
        saleCode(s), s.product === "revalida" ? "Revalida" : "ClinAct", s.item, brIso(s.paidAt ?? s.orderDate), s.chargedCents,
        s.status === "refunded" ? "Estornada" : "Paga", s.nfse.number ?? "", s.nfse.verificacao ?? "",
        s.nfse.status ? NFSE_PT[s.nfse.status] ?? s.nfse.status : "Não registrada", brIso(s.nfse.issuedAt), brIso(s.nfse.cancelledAt),
        active.map((x) => `${x.original_number} → ${x.substitute_number}`).join(" | "), s.customerName, s.customerDoc,
        attach("03", "nfse", s.key, saleCode(s)),
      ];
    });
    const saleKeys = new Set(saleSet.map((s) => s.key));
    const subRows: Cell[][] = subs
      .filter((x) => saleKeys.has(`${x.product}:${x.sale_ref}`) || inRange(x.event_date as string))
      .map((x) => [`SUB-${x.id}`, `${x.product}:${x.sale_ref}`, x.original_number as string, x.substitute_number as string, brDate(x.event_date as string), x.reason as string, x.status === "ativo" ? "Ativa" : `Anulada: ${x.void_reason}`]);
    push("03", "Notas fiscais", [
      {
        name: "Notas fiscais",
        header: ["Identificação", "Produto", "Item", "Data do pagamento", "Valor cobrado", "Situação da venda", "Número da NFS-e",
          "Código de verificação", "Situação da NFS-e", "Emitida em", "Cancelada em", "Substituição", "Tomador", "CPF/CNPJ do tomador", "Arquivos"],
        rows,
        moneyColumns: [4],
      },
      { name: "Substituições", header: ["Identificação", "Venda", "Nota original", "Nota substituta", "Data", "Motivo", "Situação"], rows: subRows },
    ]);
  }

  // ── PagBank and closing (Etapa 5): the same computations as the screens ─────────────────────────────
  const fin = want("04") || want("07") ? await loadFinanceData() : null;
  const months = monthsBetween(monthOf(sel.periodFrom), monthOf(sel.periodTo));
  const today = toDateKeyBR(new Date().toISOString());

  if (want("04") && fin) {
    const pb = fin.pagbank.movements.filter((m) => inRange(m.eventDay) || inRange(m.releaseDay));
    const movRows: Cell[][] = pb
      .sort((a, b) => (a.eventDay + a.transactionCode + a.installmentNo < b.eventDay + b.transactionCode + b.installmentNo ? -1 : 1))
      .map((m) => [
        `${m.transactionCode}/${m.type}/${m.installmentNo}/${m.eventDay}`,
        m.transactionCode, PB_TYPE_PT[m.type] ?? m.type, m.installmentNo, m.installmentsTotal ?? "", brDate(m.eventDay), brDate(m.releaseDay),
        m.settled ? "Sim" : "Não", PB_METHOD_PT[m.method ?? ""] ?? "", m.grossCents, m.feeCents, m.netCents, m.saleKey ? saleRef(m.saleKey) : "",
      ]);
    const impRows: Cell[][] = fin.pagbank.imports
      .filter((i) => i.to >= sel.periodFrom && i.from <= sel.periodTo)
      .map((i) => [`IMP-${i.id}`, i.extract === "transacional" ? "Transacional" : "Financeiro", brDate(i.from), brDate(i.to), i.simulated ? "Sim (teste)" : "Não"]);
    const divs = computeDivergences(fin).filter((d) => months.includes(d.month));
    const divRows: Cell[][] = divs.map((d) => [
      d.key, DIV_PT[d.kind], brMonth(d.month), d.transactionCode ?? "", d.saleKey ? saleRef(d.saleKey) : "", d.expectedCents ?? "", d.foundCents ?? "",
      d.reviewedNote === null ? "Em aberto" : "Conferida", d.reviewedNote ?? "",
    ]);
    for (const m of months) {
      const hasSales = fin.sales.some((x) => x.paidDay && monthOf(x.paidDay) === m);
      if (hasSales && m < monthOf(today) && !pagbankCovered(fin, m)) pendencies.push({ area: "PagBank", record: brMonth(m), description: "Relatório do PagBank não importado para todos os dias do mês" });
    }
    for (const d of divs) if (d.reviewedNote === null) pendencies.push({ area: "PagBank", record: d.key, description: `Divergência em aberto: ${DIV_PT[d.kind]}` });
    push("04", "PagBank", [
      {
        name: "Movimentos",
        header: ["Identificação", "Transação", "Tipo", "Parcela", "Parcelas", "Data do evento", "Data de liberação", "Liberado", "Meio de pagamento", "Valor bruto", "Taxa", "Valor líquido", "Venda"],
        rows: movRows,
        moneyColumns: [9, 10, 11],
      },
      { name: "Importações", header: ["Identificação", "Extrato", "De", "Até", "Simulado"], rows: impRows },
      {
        name: "Conciliação",
        header: ["Identificação", "Divergência", "Mês", "Transação", "Venda", "Valor na plataforma", "Valor no PagBank", "Situação", "Nota"],
        rows: divRows,
        moneyColumns: [5, 6],
      },
    ]);
  }

  // ── Taxes (by competence: a DAS paid the following month enters its own competence) ──────────────────
  const monthFrom = sel.periodFrom.slice(0, 7) + "-01";
  const periodSet = taxPeriods.filter((t) => (t.competence_month as string) >= monthFrom && (t.competence_month as string) <= sel.periodTo);
  if (want("05")) {
    const rows: Cell[][] = periodSet.map((t) => {
      const code = t.code as string;
      for (const m of (t.missing_docs as string[]) ?? []) pendencies.push({ area: "Tributos", record: code, description: `Documento pendente: ${m}` });
      return [
        code, brMonth(t.competence_month as string), t.no_movement ? "Sim" : "Não", t.official_amount_cents as number | null, brDate(t.due_date as string | null),
        brDate(t.paid_date as string | null), t.paid_amount_cents as number | null, TAX_SITUATION_PT[t.situation as string] ?? "",
        t.retification_in_progress ? "Sim" : "Não", t.cash_regime_history ? "Histórico (regime de caixa 2026)" : "", (t.notes as string) ?? "",
        attach("05", "tributo", String(t.id), code),
      ];
    });
    const y0 = Number(sel.periodFrom.slice(0, 4)), y1 = Number(sel.periodTo.slice(0, 4));
    const yearRows: Cell[][] = taxYears
      .filter((y) => (y.year as number) >= y0 && (y.year as number) <= y1)
      .map((y) => [y.code as string, y.year as number, (y.notes as string) ?? "", attach("05", "tributo_anual", String(y.id), y.code as string)]);
    push("05", "Tributos", [
      {
        name: "Apuração mensal",
        header: ["Identificação", "Competência", "Sem movimento", "Valor apurado (PGDAS-D)", "Vencimento do DAS", "Pagamento", "Valor pago",
          "Situação", "Retificação em andamento", "Observação", "Notas", "Arquivos"],
        rows,
        moneyColumns: [3, 6],
      },
      { name: "Anual (DEFIS)", header: ["Identificação", "Ano", "Notas", "Arquivos"], rows: yearRows },
    ]);
  }

  // ── Partner movements ───────────────────────────────────────────────────────────────────────────────
  if (want("06")) {
    const movSet = movements.filter((m) =>
      sel.basis === "competencia" && m.competence_month ? inRange(m.competence_month as string) : inRange(m.movement_date as string),
    );
    const movCode = new Map(movements.map((m) => [m.id as number, m.code as string]));
    const expCode = new Map(expenses.map((e) => [e.id as number, e.code as string]));
    const rows: Cell[][] = movSet.map((m) => {
      const code = m.code as string;
      if (m.status === "ativo" && m.classification_pending) pendencies.push({ area: "Sócia", record: code, description: "Classificação pendente" });
      return [
        code, MOVEMENT_PT[m.kind as string] ?? m.kind as string, brDate(m.movement_date as string), brMonth(m.competence_month as string | null),
        m.amount_cents as number, (m.description as string) ?? "", m.classification_pending ? "Sim" : "Não",
        m.status === "ativo" ? "Ativa" : `Cancelada: ${m.cancel_reason}`, attach("06", "socia", String(m.id), code),
      ];
    });
    const movIds = new Set(movSet.map((m) => m.id as number));
    const allocRows: Cell[][] = allocations
      .filter((a) => movIds.has(a.movement_id as number))
      .map((a) => [`ALO-${a.id}`, movCode.get(a.movement_id as number) ?? "", expCode.get(a.expense_id as number) ?? "", a.amount_cents as number]);
    const partnerExpRows: Cell[][] = expenseSet
      .filter((e) => e.funding_source === "socia" && e.status === "confirmada")
      .map((e) => {
        if (e.partner_state === "aguardando_documentacao" || e.partner_state === "aguardando_confirmacao")
          pendencies.push({ area: "Sócia", record: e.code as string, description: PARTNER_STATE_PT[e.partner_state as string] });
        return [e.code as string, e.description as string, e.amount_cents as number, Number(e.reimbursed_cents ?? 0), PARTNER_STATE_PT[e.partner_state as string] ?? ""];
      });
    const { data: bal } = await admin.from("fin_partner_balance").select("*").maybeSingle();
    const b = (bal ?? {}) as Record<string, number>;
    push("06", "Movimentações da sócia", [
      {
        name: "Movimentações",
        header: ["Identificação", "Tipo", "Data", "Competência", "Valor", "Descrição", "Classificação pendente", "Situação", "Arquivos"],
        rows,
        moneyColumns: [4],
      },
      { name: "Reembolsos por despesa", header: ["Identificação", "Reembolso", "Despesa", "Valor"], rows: allocRows, moneyColumns: [3] },
      { name: "Despesas pagas pela sócia", header: ["Identificação", "Descrição", "Valor", "Reembolsado", "Situação"], rows: partnerExpRows, moneyColumns: [2, 3] },
      {
        name: "Saldo atual",
        header: ["Item", "Valor"],
        rows: [
          ["Despesas reembolsáveis", Number(b.reimbursable_cents ?? 0)],
          ["Reembolsos feitos", Number(b.reimbursed_cents ?? 0)],
          ["Saldo de reembolso", Number(b.reimbursable_cents ?? 0) - Number(b.reimbursed_cents ?? 0)],
          ["Empréstimos da sócia", Number(b.loans_cents ?? 0)],
          ["Devoluções de empréstimo", Number(b.loan_repayments_cents ?? 0)],
          ["Saldo de empréstimos a devolver", Number(b.loans_cents ?? 0) - Number(b.loan_repayments_cents ?? 0)],
        ],
        moneyColumns: [1],
      },
    ]);
  }

  // ── Closing: pending items (the file checklist is written by the browser at the end) ────────────────
  if (want("07") && fin) {
    const ind = computeIndicators(fin, { from: months[0], to: months[months.length - 1] }, today);
    const indRows: Cell[][] = ind.map((x) => [
      IND_PT[x.key]?.title ?? x.key, x.state === "ok" ? "Calculado" : x.state === "incompleto" ? "Incompleto" : "Pendente",
      x.cents === null ? "" : x.cents, x.count ?? "", reasonsPt(x.reasons),
    ]);
    const cashRows: Cell[][] = computeCashFlow(fin, months.filter((m) => m <= monthOf(today)), today).map((c) => [
      brMonth(c.month), c.inCents, c.outCents, c.inCents - c.outCents, c.inIncomplete ? "Não" : "Sim",
    ]);
    const stepRows: Cell[][] = [];
    const closingRows: Cell[][] = [];
    for (const m of months.filter((x) => x < monthOf(today))) {
      for (const st of computeClosingSteps(fin, m)) {
        stepRows.push([`${m}/${st.n}`, brMonth(m), st.n, STEP_PT[String(st.n)]?.title ?? "", STEP_STATE_PT[st.state] ?? st.state, reasonsPt(st.reasons)]);
      }
      const c = fin.closings.find((x) => x.kind === "mes" && x.start === `${m}-01`);
      closingRows.push([brMonth(m), c?.status === "fechado" ? "Fechado" : "Aberto", brIso(c?.closedAt), c?.bankBalanceCents ?? "", brDate(c?.bankBalanceDay), c?.notes ?? ""]);
    }
    push("07", "Fechamento financeiro", [
      { name: "Indicadores", header: ["Indicador", "Situação", "Valor", "Quantidade", "Motivo"], rows: indRows, moneyColumns: [2] },
      { name: "Fluxo de caixa", header: ["Mês", "Entradas", "Saídas", "Saldo do mês", "PagBank importado"], rows: cashRows, moneyColumns: [1, 2, 3] },
      { name: "Checklist", header: ["Identificação", "Mês", "Etapa", "Descrição", "Situação", "Motivo"], rows: stepRows },
      { name: "Fechamentos", header: ["Mês", "Situação", "Fechado em", "Saldo bancário informado", "Data do saldo", "Observações"], rows: closingRows, moneyColumns: [3] },
    ]);
    push("07", "Pendências", [
      {
        name: "Pendências",
        header: ["Área", "Identificação", "Pendência"],
        rows: pendencies.map((p) => [p.area, p.record, p.description]),
      },
    ]);
  }

  const manifestFiles: Record<string, string> = {};
  for (const f of files) manifestFiles[f.path] = f.sha256;
  return { reports, files, pendencies, manifest: { records, files: manifestFiles } };
}

export interface ManifestChanges {
  previousVersion: number | null;
  recordsAdded: number;
  recordsRemoved: number;
  recordsChanged: number;
  filesAdded: string[];
  filesRemoved: string[];
  filesChanged: string[];
}

export function diffManifests(
  prev: { version: number; manifest: PackagePlan["manifest"] } | null,
  cur: PackagePlan["manifest"],
): ManifestChanges {
  if (!prev) return { previousVersion: null, recordsAdded: Object.keys(cur.records).length, recordsRemoved: 0, recordsChanged: 0, filesAdded: Object.keys(cur.files), filesRemoved: [], filesChanged: [] };
  const pr = prev.manifest.records ?? {}, pf = prev.manifest.files ?? {};
  return {
    previousVersion: prev.version,
    recordsAdded: Object.keys(cur.records).filter((k) => !(k in pr)).length,
    recordsRemoved: Object.keys(pr).filter((k) => !(k in cur.records)).length,
    recordsChanged: Object.keys(cur.records).filter((k) => k in pr && pr[k] !== cur.records[k]).length,
    filesAdded: Object.keys(cur.files).filter((k) => !(k in pf)),
    filesRemoved: Object.keys(pf).filter((k) => !(k in cur.files)),
    filesChanged: Object.keys(cur.files).filter((k) => k in pf && pf[k] !== cur.files[k]),
  };
}
