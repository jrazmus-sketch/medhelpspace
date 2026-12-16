import "server-only";
import crypto from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import {
  FIN_BUCKET,
  MAX_FILE_BYTES,
  SIGNED_DOWNLOAD_SECONDS,
  addMonths,
  detectContentType,
  dueDateFor,
  extensionFor,
  isFinanceRole,
  monthOfDate,
  monthToDate,
  recurrenceMonths,
  safeOriginalFilename,
  type DocType,
  type LinkEntityType,
} from "./rules";

// Financeiro v3 server helpers (Karina 2026-12-16). Every Financeiro table refuses anon / authenticated and has no
// policy: the service-role client is the only way in, so the role check below is the access boundary in the app,
// and the database refuses every other role (plan v3 item 18: "verificado no servidor e no banco").

export interface FinanceCtx {
  userId: string;
  role: string;
}

/** The signed-in administrator, if she or he is super_admin or billing_admin; otherwise null. */
export async function getFinanceCtx(): Promise<FinanceCtx | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: me } = await createAdminClient().from("profiles").select("role").eq("id", user.id).single();
  if (!me || !isFinanceRole(me.role)) return null;
  return { userId: user.id, role: me.role as string };
}

export async function finAudit(actor: string | null, action: string, entityType: string, entityId: string | number | null, details: Record<string, unknown> = {}) {
  const { error } = await createAdminClient()
    .from("fin_audit_log")
    .insert({ actor, action, entity_type: entityType, entity_id: entityId == null ? null : String(entityId), details });
  if (error) console.error("[finAudit]", action, error.message);
}

// ── Upload: the browser sends the file straight to private storage (plan v3 item 18) ──────────────────────────

export interface UploadPurpose {
  /** New document, or a new version of an existing one. */
  kind: "novo" | "versao";
  documentId?: number;
  replaceReason?: string;
  title?: string;
  docType?: DocType;
  referenceDate?: string | null;
  competenceMonth?: string | null;
  supplierId?: number | null;
  notes?: string | null;
  link?: { entityType: LinkEntityType; entityId: string } | null;
}

const TICKET_MINUTES = 110; // storage signed upload addresses last two hours

/** Issues one private upload address for one file. The path carries no name — only year and random ids. */
export async function issueUploadTicket(ctx: FinanceCtx, purpose: UploadPurpose) {
  const admin = createAdminClient();
  const year = todayKeyBR().slice(0, 4);
  const path = `${year}/${crypto.randomUUID()}`;
  const { data, error } = await admin.storage.from(FIN_BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("[issueUploadTicket]", error?.message);
    return { ok: false as const, error: "upload_failed" as const };
  }
  const { error: tErr } = await admin.from("fin_upload_tickets").insert({
    storage_path: path,
    issued_to: ctx.userId,
    expires_at: new Date(Date.now() + TICKET_MINUTES * 60_000).toISOString(),
    purpose,
  });
  if (tErr) {
    console.error("[issueUploadTicket] ticket", tErr.message);
    return { ok: false as const, error: "upload_failed" as const };
  }
  return { ok: true as const, path, signedUrl: data.signedUrl };
}

export type RegisterError =
  | "ticket_invalid"
  | "ticket_expired"
  | "file_missing"
  | "too_large"
  | "bad_type"
  | "document_missing"
  | "reason_required"
  | "save_failed";

/**
 * After the browser finished the upload: checks the ticket (issued to this administrator, unused, not expired),
 * reads the stored file, checks its REAL type and size, computes its fingerprint (SHA-256) and registers the
 * document version. A refused file is removed from storage and never registered.
 */
export async function registerUpload(
  ctx: FinanceCtx,
  path: string,
  originalName: string,
): Promise<
  | { ok: true; documentId: number; versionId: number; versionNo: number; sha256: string; sameFileAs: { code: string; versionNo: number }[] }
  | { ok: false; error: RegisterError }
> {
  const admin = createAdminClient();
  const { data: ticket } = await admin
    .from("fin_upload_tickets")
    .select("id, issued_to, expires_at, purpose, used_at")
    .eq("storage_path", path)
    .maybeSingle();
  if (!ticket || ticket.issued_to !== ctx.userId || ticket.used_at) return { ok: false, error: "ticket_invalid" };
  if (Date.parse(ticket.expires_at) < Date.now()) return { ok: false, error: "ticket_expired" };
  const purpose = ticket.purpose as UploadPurpose;

  const refuse = async (error: RegisterError) => {
    await admin.storage.from(FIN_BUCKET).remove([path]);
    await admin.from("fin_upload_tickets").update({ used_at: new Date().toISOString(), outcome: "recusado" }).eq("id", ticket.id);
    await finAudit(ctx.userId, "envio_recusado", "fin_document_versions", null, { motivo: error, nome: safeOriginalFilename(originalName) });
    return { ok: false as const, error };
  };

  const { data: blob, error: dErr } = await admin.storage.from(FIN_BUCKET).download(path);
  if (dErr || !blob) return { ok: false, error: "file_missing" };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length === 0) return refuse("file_missing");
  if (bytes.length > MAX_FILE_BYTES) return refuse("too_large");
  const contentType = detectContentType(bytes.subarray(0, 1024));
  if (!contentType) return refuse("bad_type");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");

  let documentId = purpose.documentId ?? null;
  let versionNo = 1;
  if (purpose.kind === "versao") {
    if (!documentId) return refuse("document_missing");
    if (!purpose.replaceReason || purpose.replaceReason.trim().length < 3) return refuse("reason_required");
    const { data: doc } = await admin.from("fin_documents").select("id, current_version, status").eq("id", documentId).maybeSingle();
    if (!doc || doc.status !== "ativo") return refuse("document_missing");
    versionNo = (doc.current_version ?? 0) + 1;
  } else {
    const { data: doc, error: cErr } = await admin
      .from("fin_documents")
      .insert({
        title: (purpose.title || safeOriginalFilename(originalName)).trim().slice(0, 200),
        doc_type: purpose.docType ?? "outro",
        reference_date: purpose.referenceDate || null,
        competence_month: purpose.competenceMonth ? monthToDate(purpose.competenceMonth) : null,
        supplier_id: purpose.supplierId ?? null,
        notes: purpose.notes || null,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select("id")
      .single();
    if (cErr || !doc) {
      console.error("[registerUpload] document", cErr?.message);
      return refuse("save_failed");
    }
    documentId = doc.id as number;
  }

  // Same file already stored (same fingerprint)? A warning only (plan v3 item 7), never a block.
  const { data: same } = await admin
    .from("fin_document_versions")
    .select("version_no, document:fin_documents(code)")
    .eq("sha256", sha256);

  const { data: version, error: vErr } = await admin
    .from("fin_document_versions")
    .insert({
      document_id: documentId,
      version_no: versionNo,
      storage_path: path,
      original_filename: safeOriginalFilename(originalName),
      content_type: contentType,
      size_bytes: bytes.length,
      sha256,
      replace_reason: purpose.kind === "versao" ? purpose.replaceReason!.trim() : null,
      uploaded_by: ctx.userId,
    })
    .select("id")
    .single();
  if (vErr || !version) {
    console.error("[registerUpload] version", vErr?.message);
    // A new document whose first version failed would stay empty: archive it (documents are never deleted).
    if (purpose.kind === "novo" && documentId) {
      await admin
        .from("fin_documents")
        .update({ status: "arquivado", archive_reason: "Envio não concluído (falha ao registrar a versão)", updated_by: ctx.userId })
        .eq("id", documentId)
        .eq("current_version", 0);
    }
    return refuse("save_failed");
  }
  if (purpose.kind === "novo" && purpose.link) {
    await linkDocument(ctx, documentId!, purpose.link.entityType, purpose.link.entityId);
  }
  await admin.from("fin_upload_tickets").update({ used_at: new Date().toISOString(), outcome: "registrado" }).eq("id", ticket.id);
  return {
    ok: true,
    documentId: documentId!,
    versionId: version.id as number,
    versionNo,
    sha256,
    sameFileAs: (same ?? []).map((s) => ({
      code: ((s.document as unknown as { code: string } | null)?.code ?? "") as string,
      versionNo: s.version_no as number,
    })),
  };
}

/**
 * Whether the record a document is being linked to exists. Every link type is checked (a link to a record that does
 * not exist would leave a document that appears nowhere). Sale links use the key "revalida:<uuid>" / "clinact:<id>".
 */
export async function linkTargetExists(entityType: LinkEntityType, entityId: string): Promise<boolean> {
  const admin = createAdminClient();
  const numeric = /^[0-9]{1,18}$/.test(entityId) ? Number(entityId) : null;
  const byId = async (table: string) => {
    if (numeric === null) return false;
    const { data } = await admin.from(table).select("id").eq("id", numeric).maybeSingle();
    return !!data;
  };
  switch (entityType) {
    case "despesa":
      return byId("fin_expenses");
    case "tributo":
      return byId("fin_tax_periods");
    case "tributo_anual":
      return byId("fin_tax_years");
    case "socia":
      return byId("fin_partner_movements");
    case "fechamento":
      return byId("fin_closings");
    case "receita":
    case "nfse": {
      const m = /^(revalida):([0-9a-f-]{36})$|^(clinact):([A-Za-z0-9_-]{1,80})$/.exec(entityId);
      if (!m) return false;
      const { data } = m[1]
        ? await admin.from("orders").select("id").eq("id", m[2]).maybeSingle()
        : await admin.from("clinact_invoices").select("id").eq("id", m[4]).maybeSingle();
      return !!data;
    }
    case "pagbank":
      return byId("fin_pagbank_imports");
    default:
      return false;
  }
}

export async function linkDocument(ctx: FinanceCtx, documentId: number, entityType: LinkEntityType, entityId: string) {
  const { error } = await createAdminClient()
    .from("fin_document_links")
    .insert({ document_id: documentId, entity_type: entityType, entity_id: entityId, created_by: ctx.userId, updated_by: ctx.userId });
  // Already linked (unique active link) is fine.
  if (error && !/duplicate key/i.test(error.message)) {
    console.error("[linkDocument]", error.message);
    return false;
  }
  return true;
}

/** A short-lived private address to open or download one stored version; every use is audited. */
export async function signedVersionUrl(
  ctx: FinanceCtx,
  versionId: number,
  mode: "ver" | "baixar",
  extraAudit: Record<string, unknown> = {},
) {
  const admin = createAdminClient();
  const { data: v } = await admin
    .from("fin_document_versions")
    .select("id, storage_path, original_filename, content_type, version_no, document:fin_documents(id, code)")
    .eq("id", versionId)
    .maybeSingle();
  if (!v) return null;
  const doc = v.document as unknown as { id: number; code: string } | null;
  const downloadName = `${doc?.code ?? "DOC"}_v${v.version_no}.${extensionFor(v.content_type as "application/pdf")}`;
  const { data, error } = await admin.storage
    .from(FIN_BUCKET)
    .createSignedUrl(v.storage_path as string, SIGNED_DOWNLOAD_SECONDS, mode === "baixar" ? { download: downloadName } : undefined);
  if (error || !data) return null;
  await finAudit(ctx.userId, mode === "baixar" ? "download" : "visualizacao", "fin_document_versions", v.id as number, {
    documento: doc?.code,
    versao: v.version_no,
    ...extraAudit,
  });
  return data.signedUrl;
}

// ── Recurrences: the next occurrences appear as "prevista" (plan v3 item 7) ───────────────────────────────────

/**
 * Creates the missing "prevista" occurrences of every active recurrence, up to the month after the current one.
 * Idempotent: one occurrence per recurrence and competence month (unique index), so concurrent visits never
 * duplicate. Returns how many were created.
 */
export async function ensureRecurrenceForecasts(ctx: FinanceCtx): Promise<number> {
  const admin = createAdminClient();
  const until = addMonths(monthOfDate(todayKeyBR()), 1);
  const { data: recs } = await admin
    .from("fin_recurrences")
    .select("id, description, supplier_id, category_id, amount_cents, frequency, due_day, start_month, end_month, payment_method, funding_source, cost_center, active")
    .eq("active", true);
  if (!recs?.length) return 0;
  const { data: existing } = await admin
    .from("fin_expenses")
    .select("recurrence_id, competence_month")
    .in("recurrence_id", recs.map((r) => r.id));
  const have = new Set((existing ?? []).map((e) => `${e.recurrence_id}:${(e.competence_month as string).slice(0, 7)}`));
  const rows = [];
  for (const r of recs) {
    for (const m of recurrenceMonths(r as never, until)) {
      if (have.has(`${r.id}:${m}`)) continue;
      const due = dueDateFor(m, r.due_day as number | null);
      rows.push({
        description: r.description,
        supplier_id: r.supplier_id,
        category_id: r.category_id,
        amount_cents: r.amount_cents,
        expense_date: due ?? `${m}-01`,
        competence_month: monthToDate(m),
        due_date: due,
        payment_method: r.payment_method,
        funding_source: r.funding_source,
        cost_center: r.cost_center,
        status: "prevista",
        recurrence_id: r.id,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      });
    }
  }
  let created = 0;
  for (const row of rows) {
    const { error } = await admin.from("fin_expenses").insert(row);
    if (!error) created++;
    // A closed month (Etapa 5) refuses new rows: its forecasts are simply not created.
    else if (!/duplicate key|FIN_MES_FECHADO/i.test(error.message)) console.error("[ensureRecurrenceForecasts]", error.message);
  }
  return created;
}
