import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR, toDateKeyBR } from "@/lib/br-date";
import {
  revalidaRefundKind,
  reviewNotaState,
  REVIEW_CONCLUDED_ACTION,
  REVIEW_REOPENED_ACTION,
  refundedAmount,
} from "@/lib/admin/nfse-rule";

// Records what Karina did BY HAND on the national Emissor (Portal Nacional) for
// one sale — a Revalida order or a ClinAct invoice. Nothing here issues,
// cancels or changes any nota, and no money moves: it only writes the tracking
// columns + an audit row (Karina 2026-10-27: "serve apenas para controle").
//
//   issue    — the nota exists: número, data de emissão, chave (optional)
//   cancel   — the nota was cancelled on the portal (only an issued one)
//   uncancel — undo a cancel recorded by mistake
//   refund / unrefund — ClinAct only: RECORDS a refund made in the PagBank
//              panel (who + when). The "Reembolsar" button moves the money
//              itself (api/admin/clinact/refund); a refund it made can never be
//              "unrefunded" here. A Revalida refund is the order's own status,
//              set by the refund flow, never by this route.
//   test / untest — an internal test, not a sale: kept as history, never listed
//              as a sale or a pending nota (Karina 2026-10-27).
//   review / unreview — "NFS-e a conferir" (Karina 2026-12-10): records that the
//              fiscal check of a partial refund, a chargeback or a sale refunded
//              before its nota was concluded, with the treatment given (required),
//              or reopens it. Written ONLY to admin_audit_log — the sale, its nota
//              and its money are untouched, and every record is kept.
type Kind = "revalida" | "clinact";
type Action =
  | "issue" | "cancel" | "uncancel" | "refund" | "unrefund" | "test" | "untest" | "review" | "unreview";
const ACTIONS: Action[] = [
  "issue", "cancel", "uncancel", "refund", "unrefund", "test", "untest", "review", "unreview",
];
const REVIEW_NOTE_MIN = 5;
const REVIEW_NOTE_MAX = 500;

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (!profile || !["super_admin", "billing_admin"].includes(profile.role as string)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  let body: {
    kind?: string;
    id?: string;
    action?: string;
    numero?: string;
    verificacao?: string;
    issuedOn?: string;
    note?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });
  }

  const kind: Kind = body.kind === "clinact" ? "clinact" : "revalida";
  const id = typeof body.id === "string" ? body.id : "";
  const action = ACTIONS.find((a) => a === body.action);
  if (!id || !action) {
    return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });
  }
  if ((action === "refund" || action === "unrefund") && kind !== "clinact") {
    return NextResponse.json(
      { error: "O reembolso de uma turma é feito pelo próprio pedido, não aqui." },
      { status: 400 },
    );
  }

  // Cap lengths so a pasted blob can't bloat the row / audit JSON.
  const numero = typeof body.numero === "string" ? body.numero.trim().slice(0, 60) : "";
  const verificacao =
    typeof body.verificacao === "string" ? body.verificacao.trim().slice(0, 80) : "";

  const table = kind === "clinact" ? "clinact_invoices" : "orders";
  const { data: current } = await admin
    .from(table)
    .select(
      kind === "clinact"
        ? "id, user_id, amount_cents, nfse_status, refunded_at, refund_id, internal_test"
        : "id, user_id, amount_cents, status, nfse_status, internal_test, " +
            "pb_status:pagbank_response->>status, " +
            "pb_paid:pagbank_response->amount->summary->>paid, " +
            "pb_refunded:pagbank_response->amount->summary->>refunded",
    )
    .eq("id", id)
    .maybeSingle();
  const row = current as unknown as {
    user_id: string;
    amount_cents: number;
    nfse_status: string | null;
    status?: string;
    refunded_at?: string | null;
    refund_id?: string | null;
    internal_test?: boolean;
    pb_status?: string | null;
    pb_paid?: number | string | null;
    pb_refunded?: number | string | null;
  } | null;
  if (!row) {
    return NextResponse.json({ error: "Venda não encontrada" }, { status: 404 });
  }
  if (kind === "revalida" && row.status !== "paid" && row.status !== "refunded") {
    return NextResponse.json(
      { error: "Só vendas pagas ou reembolsadas podem ter nota fiscal." },
      { status: 409 },
    );
  }

  const nowIso = new Date().toISOString();
  let update: Record<string, unknown> | null = null;
  let issuedAt: string | null = null;
  // review / unreview: the situation the check was made for.
  let review: { refundKind: string; notaState: string; note: string | null; amount: number | null } | null = null;

  switch (action) {
    case "issue": {
      // A 100%-off "Matrícula gratuita" (R$ 0) never gets an NFS-e of value zero
      // (Karina 2026-10-28) — the screen hides the form; this is the second layer.
      if (row.amount_cents === 0) {
        return NextResponse.json(
          { error: "Matrícula gratuita — sem cobrança: não gera NFS-e." },
          { status: 409 },
        );
      }
      if (!numero) {
        return NextResponse.json({ error: "Informe o número da NFS-e." }, { status: 400 });
      }
      // Data de emissão: a real calendar date, not in the future (Brasília).
      const issuedOn = typeof body.issuedOn === "string" ? toDateKeyBR(body.issuedOn) : "";
      if (!issuedOn || issuedOn > todayKeyBR()) {
        return NextResponse.json({ error: "Informe uma data de emissão válida." }, { status: 400 });
      }
      // Noon in Brasília keeps it on that calendar day whoever reads it later.
      issuedAt = new Date(`${issuedOn}T12:00:00-03:00`).toISOString();
      update = {
        nfse_status: "issued",
        nfse_number: numero,
        nfse_verificacao: verificacao || null,
        nfse_issued_at: issuedAt,
        nfse_issued_by: user.id,
        nfse_cancelled_at: null,
      };
      break;
    }
    case "cancel":
      if (row.nfse_status !== "issued") {
        return NextResponse.json(
          { error: "Só uma NFS-e registrada como emitida pode ser marcada como cancelada." },
          { status: 409 },
        );
      }
      update = { nfse_status: "cancelled", nfse_cancelled_at: nowIso };
      break;
    case "uncancel":
      if (row.nfse_status !== "cancelled") {
        return NextResponse.json({ error: "Esta NFS-e não está cancelada." }, { status: 409 });
      }
      update = { nfse_status: "issued", nfse_cancelled_at: null };
      break;
    case "refund":
      if (row.refunded_at) {
        return NextResponse.json({ error: "Esta cobrança já está registrada como reembolsada." }, { status: 409 });
      }
      update = { refunded_at: nowIso, refunded_by: user.id };
      break;
    case "unrefund":
      // Money returned by the app stayed returned — only a hand-made mark undoes.
      if (row.refund_id) {
        return NextResponse.json(
          { error: "Este reembolso foi feito pelo botão Reembolsar e não pode ser desfeito." },
          { status: 409 },
        );
      }
      update = { refunded_at: null, refunded_by: null };
      break;
    case "test":
    case "untest":
      update = { internal_test: action === "test" };
      break;
    case "review":
    case "unreview": {
      const refunded = kind === "clinact" ? row.refunded_at != null : row.status === "refunded";
      // A ClinAct refund is always the whole charge.
      const refundKind = !refunded
        ? null
        : kind === "clinact"
          ? "full"
          : revalidaRefundKind(row.pb_status, row.pb_paid, row.pb_refunded);
      const notaState = reviewNotaState(refunded, row.nfse_status, refundKind);
      if (!notaState || !refundKind || row.internal_test || row.amount_cents === 0) {
        return NextResponse.json(
          { error: "Esta venda não está em “NFS-e a conferir”." },
          { status: 409 },
        );
      }
      let note: string | null = null;
      if (action === "review") {
        note = typeof body.note === "string" ? body.note.trim().slice(0, REVIEW_NOTE_MAX) : "";
        if (note.length < REVIEW_NOTE_MIN) {
          return NextResponse.json(
            { error: "Descreva o tratamento fiscal dado antes de concluir a conferência." },
            { status: 400 },
          );
        }
      }
      // The refunded amount is recorded with the conclusion: a later refund changes it
      // and brings the sale back to "NFS-e a conferir".
      const amount = kind === "clinact" ? null : refundedAmount(row.pb_refunded);
      review = { refundKind, notaState, note, amount };
      break;
    }
  }

  if (update) {
    const { error: updErr } = await admin.from(table).update(update).eq("id", id);
    if (updErr) {
      console.error("nfse record failed", kind, id, updErr);
      return NextResponse.json({ error: "Não foi possível salvar." }, { status: 500 });
    }
  }

  // The fiscal check lives only in the audit log, so its row is required.
  if (review) {
    const { data: logged, error: reviewErr } = await admin
      .from("admin_audit_log")
      .insert({
        actor_user_id: user.id,
        action: action === "review" ? REVIEW_CONCLUDED_ACTION : REVIEW_REOPENED_ACTION,
        target_user_id: row.user_id,
        details: {
          product: kind,
          [kind === "clinact" ? "invoice_id" : "order_id"]: id,
          refund_kind: review.refundKind,
          nota_state: review.notaState,
          refunded_amount: review.amount,
          note: review.note,
        },
      })
      .select("created_at")
      .single();
    if (reviewErr) {
      console.error("nfse review record failed", kind, id, reviewErr);
      return NextResponse.json({ error: "Não foi possível salvar." }, { status: 500 });
    }
    return NextResponse.json({
      ok: true,
      review:
        action === "review"
          ? { refundKind: review.refundKind, notaState: review.notaState, at: logged?.created_at, note: review.note }
          : null,
    });
  }

  // Audit trail (best-effort).
  const auditAction = {
    issue: "nfse_issued",
    cancel: "nfse_cancelled",
    uncancel: "nfse_uncancelled",
    refund: "clinact_refund_marked",
    unrefund: "clinact_refund_unmarked",
    test: "nfse_test_marked",
    untest: "nfse_test_unmarked",
  }[action as Exclude<Action, "review" | "unreview">];
  const { error: auditErr } = await admin.from("admin_audit_log").insert({
    actor_user_id: user.id,
    action: auditAction,
    target_user_id: row.user_id,
    details: {
      product: kind,
      [kind === "clinact" ? "invoice_id" : "order_id"]: id,
      nfse_number: action === "issue" ? numero : null,
      nfse_verificacao: action === "issue" ? verificacao || null : null,
      nfse_issued_at: issuedAt,
    },
  });
  if (auditErr) {
    console.error("nfse audit log failed", kind, id, auditErr);
  }

  return NextResponse.json({ ok: true, issuedAt });
}
