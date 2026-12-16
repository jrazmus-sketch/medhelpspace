import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { finAudit, getFinanceCtx } from "@/lib/financeiro/server";
import { loadSales } from "@/lib/financeiro/revenue";
import { buildCsv, buildXlsx, type Sheet } from "@/lib/financeiro/xlsx";
import { isDateKey } from "@/lib/financeiro/rules";
import { toDateKeyBR, todayKeyBR } from "@/lib/br-date";

// Plan v3 item 10: the list of NFS-e in Excel and CSV (Revalida and ClinAct), with cancellations and substitutions.
// super_admin / billing_admin only; every export is recorded in fin_audit_log. Internal tests are left out.
export const dynamic = "force-dynamic";

const NFSE_STATE: Record<string, string> = { issued: "Emitida", cancelled: "Cancelada", skipped: "Dispensada" };

export async function GET(request: NextRequest) {
  const ctx = await getFinanceCtx();
  if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sp = request.nextUrl.searchParams;
  const format = sp.get("formato") === "csv" ? "csv" : "xlsx";
  const from = isDateKey(sp.get("de")) ? sp.get("de")! : null;
  const to = isDateKey(sp.get("ate")) ? sp.get("ate")! : null;

  const [sales, subs] = await Promise.all([
    loadSales(),
    createAdminClient().from("fin_nfse_substitutions").select("product, sale_ref, original_number, substitute_number, event_date, reason").eq("status", "ativo"),
  ]);
  const subOf = new Map<string, string>();
  for (const s of subs.data ?? []) subOf.set(`${s.product}:${s.sale_ref}`, `${s.original_number} → ${s.substitute_number} (${s.event_date}: ${s.reason})`);

  const rows = sales
    .filter((s) => {
      const day = toDateKeyBR(s.paidAt ?? s.orderDate);
      return (!from || day >= from) && (!to || day <= to);
    })
    .map((s) => [
      s.product === "revalida" ? "Revalida" : "ClinAct",
      s.ref,
      s.item,
      toDateKeyBR(s.paidAt ?? s.orderDate),
      s.chargedCents,
      s.status === "refunded" ? (s.refund?.kind === "chargeback" ? "Chargeback" : s.refund?.kind === "partial" ? "Estorno parcial" : "Estornada") : "Paga",
      s.nfse.number ?? "",
      s.nfse.verificacao ?? "",
      s.nfse.status ? NFSE_STATE[s.nfse.status] ?? s.nfse.status : "Pendente",
      s.nfse.issuedAt ? toDateKeyBR(s.nfse.issuedAt) : "",
      s.nfse.cancelledAt ? toDateKeyBR(s.nfse.cancelledAt) : "",
      subOf.get(s.key) ?? "",
      s.customerName,
      s.customerDoc,
    ]);
  const sheet: Sheet = {
    name: "Notas fiscais",
    header: [
      "Produto", "Pedido / cobrança", "Item", "Data do pagamento", "Valor cobrado", "Situação da venda", "Número da NFS-e",
      "Código de verificação", "Situação da NFS-e", "Emitida em", "Cancelada em", "Substituição", "Tomador", "CPF/CNPJ do tomador",
    ],
    rows,
    moneyColumns: [4],
  };
  await finAudit(ctx.userId, "exportacao", "notas_fiscais", null, { formato: format, de: from, ate: to, linhas: rows.length });
  const stamp = todayKeyBR();
  if (format === "csv") {
    return new NextResponse(buildCsv(sheet), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="MedHelpSpace_Notas_Fiscais_${stamp}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return new NextResponse(Buffer.from(buildXlsx([sheet])), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="MedHelpSpace_Notas_Fiscais_${stamp}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
