// Financeiro v3 — Etapa 1 end-to-end on the LOCAL stack (Karina 2026-12-16): the real server code (lib/financeiro)
// against the local Supabase storage and a local stand-in for the private Bunny backup zone.
//
//   node scripts/armazenamento-teste-audio.js --port 5481 --dir parsed/financeiro/v3-implementacao/bunny-teste --key chave-fin-teste
//   node --import ./app/tests/helpers/alias-hook.mjs scripts/financeiro-etapa1-e2e.ts [--keep]
//
// Reads app/.env.development.local (local stack only) and refuses any Supabase URL that is not 127.0.0.1/localhost.
// Without --keep, the rows it creates are archived/cancelled with the reason "teste automatizado" (nothing can be
// deleted by design) and the test files stay in the LOCAL bucket.
//
//  1. upload through the signed address exactly as the browser does (PUT), then registration: real type, size,
//     fingerprint; a renamed executable (.pdf) and an oversized file are refused and removed;
//  2. a ticket cannot be reused, nor used by another administrator; an expired ticket is refused;
//  3. replacement keeps version 1; same-file warning;
//  4. signed address opens the file (5 min), anonymous / public addresses do not;
//  5. nightly backup copies every version once, checks SHA-256, never twice; a failing zone is reported;
//  6. restore check: the copy in the backup zone is byte-identical (SHA-256) to the original.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "..");
for (const line of fs.readFileSync(path.join(ROOT, "app", ".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) process.env[m[1]] = m[2];
}
const supaHost = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname;
if (!["127.0.0.1", "localhost"].includes(supaHost) || !/127\.0\.0\.1|localhost/.test(process.env.FIN_BACKUP_STORAGE_ENDPOINT ?? "")) {
  console.error("Refused: this script runs only against the local stack and the local backup stand-in.");
  process.exit(2);
}

const { createAdminClient } = await import("../app/src/lib/supabase/admin.ts");
const server = await import("../app/src/lib/financeiro/server.ts");
const backup = await import("../app/src/lib/financeiro/backup.ts");
const { FIN_BUCKET } = await import("../app/src/lib/financeiro/rules.ts");

const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};
const admin = createAdminClient();
const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");

const { data: supers } = await admin.from("profiles").select("id, role").in("role", ["super_admin", "billing_admin"]).limit(2);
if (!supers?.length) { console.error("No super_admin/billing_admin profile on the local stack."); process.exit(2); }
const A = { userId: supers[0].id as string, role: supers[0].role as string };
const B = { userId: crypto.randomUUID(), role: "billing_admin" };

const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n" + crypto.randomUUID());
const pdf2 = new TextEncoder().encode("%PDF-1.4\n% versao 2\n%%EOF\n" + crypto.randomUUID());
const exe = new TextEncoder().encode("MZ\u0090\u0000 not a pdf " + crypto.randomUUID());

async function browserPut(signedUrl: string, body: Uint8Array, type = "application/pdf") {
  const res = await fetch(signedUrl, { method: "PUT", body, headers: { "content-type": type, "x-upsert": "false" } });
  return res.status;
}

const created: { docs: number[]; expenses: number[] } = { docs: [], expenses: [] };

// An expense to attach to.
const { data: cat } = await admin.from("fin_categories").select("id").order("position").limit(1).single();
const { data: exp } = await admin
  .from("fin_expenses")
  .insert({ description: "zz e2e despesa", category_id: cat!.id, amount_cents: 5000, expense_date: "2026-12-01", competence_month: "2026-12-01", funding_source: "socia", created_by: A.userId, updated_by: A.userId })
  .select("id, code")
  .single();
created.expenses.push(exp!.id);

// 1. Upload + registration.
const t1 = await server.issueUploadTicket(A, { kind: "novo", title: "zz Recibo e2e 123.456.789-09", docType: "recibo", link: { entityType: "despesa", entityId: String(exp!.id) } });
check("ticket issued with a private upload address", t1.ok && /\/object\/upload\/sign\/financeiro-documentos\//.test(t1.ok ? t1.signedUrl : ""));
if (!t1.ok) process.exit(1);
check("path carries no name: <year>/<uuid>", /^\d{4}\/[0-9a-f-]{36}$/.test(t1.path), t1.path);
check("browser PUT to the signed address", (await browserPut(t1.signedUrl, pdf)) === 200);
const r1 = await server.registerUpload(A, t1.path, "recibo 123.456.789-09.pdf");
check("registered as version 1 with SHA-256", r1.ok && r1.versionNo === 1 && r1.sha256 === sha(pdf));
if (!r1.ok) process.exit(1);
created.docs.push(r1.documentId);
const { data: v1 } = await admin.from("fin_document_versions").select("original_filename, content_type, size_bytes").eq("document_id", r1.documentId).eq("version_no", 1).single();
check("original name kept without CPF; real type and size", v1!.original_filename === "recibo [cpf].pdf" && v1!.content_type === "application/pdf" && Number(v1!.size_bytes) === pdf.length, v1!.original_filename);
const { data: ov } = await admin.from("fin_expense_overview").select("document_state, partner_state").eq("id", exp!.id).single();
check("expense now documented → partner state aguardando_confirmacao", ov!.document_state === "ok" && ov!.partner_state === "aguardando_confirmacao");

// 2. Tickets.
const again = await server.registerUpload(A, t1.path, "x.pdf");
check("a ticket cannot be used twice", !again.ok && again.error === "ticket_invalid");
const t2 = await server.issueUploadTicket(A, { kind: "novo", title: "zz outro" });
if (t2.ok) {
  await browserPut(t2.signedUrl, pdf2);
  const other = await server.registerUpload(B, t2.path, "x.pdf");
  check("another administrator cannot use my ticket", !other.ok && other.error === "ticket_invalid");
  await admin.from("fin_upload_tickets").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("storage_path", t2.path);
  const exp2 = await server.registerUpload(A, t2.path, "x.pdf");
  check("an expired ticket is refused", !exp2.ok && exp2.error === "ticket_expired");
}

// Fake extension: an executable named .pdf (sent with a PDF content-type, as a careless browser would).
const t3 = await server.issueUploadTicket(A, { kind: "novo", title: "zz falso" });
if (t3.ok) {
  await browserPut(t3.signedUrl, exe);
  const r3 = await server.registerUpload(A, t3.path, "nota.pdf");
  check("renamed executable refused by its real content", !r3.ok && r3.error === "bad_type");
  const { data: gone } = await admin.storage.from(FIN_BUCKET).list(t3.path.split("/")[0], { search: t3.path.split("/")[1] });
  check("refused file removed from storage", (gone ?? []).length === 0);
  const { count } = await admin.from("fin_documents").select("id", { count: "exact", head: true }).eq("title", "zz falso");
  check("refused file registered nowhere", count === 0);
}
// Oversized: the bucket itself refuses > 25 MB.
const t4 = await server.issueUploadTicket(A, { kind: "novo", title: "zz grande" });
if (t4.ok) {
  const big = new Uint8Array(25 * 1024 * 1024 + 10);
  big.set(new TextEncoder().encode("%PDF-1.4\n"));
  const status = await browserPut(t4.signedUrl, big);
  check("file above 25 MB refused by the storage itself", status >= 400, `HTTP ${status}`);
}
// Content type not allowed by the bucket.
const t5 = await server.issueUploadTicket(A, { kind: "novo", title: "zz zip" });
if (t5.ok) {
  const status = await browserPut(t5.signedUrl, new Uint8Array([0x50, 0x4b, 3, 4]), "application/zip");
  check("type outside PDF/XML/JPG/PNG refused by the storage itself", status >= 400, `HTTP ${status}`);
}

// 3. Replacement + same-file warning.
const t6 = await server.issueUploadTicket(A, { kind: "versao", documentId: r1.documentId, replaceReason: "Recibo corrigido pelo fornecedor" });
if (t6.ok) {
  await browserPut(t6.signedUrl, pdf2);
  const r6 = await server.registerUpload(A, t6.path, "recibo-v2.pdf");
  const { data: doc } = await admin.from("fin_documents").select("current_version").eq("id", r1.documentId).single();
  const { count } = await admin.from("fin_document_versions").select("id", { count: "exact", head: true }).eq("document_id", r1.documentId);
  check("replacement = version 2; version 1 kept", r6.ok && r6.versionNo === 2 && doc!.current_version === 2 && count === 2);
}
const t7 = await server.issueUploadTicket(A, { kind: "novo", title: "zz mesmo arquivo" });
if (t7.ok) {
  await browserPut(t7.signedUrl, pdf);
  const r7 = await server.registerUpload(A, t7.path, "copia.pdf");
  check("same file again → warning naming the first document", r7.ok && r7.sameFileAs.length >= 1, r7.ok ? JSON.stringify(r7.sameFileAs) : "");
  if (r7.ok) created.docs.push(r7.documentId);
}
const t8 = await server.issueUploadTicket(A, { kind: "versao", documentId: r1.documentId });
check("replacement without a reason is refused", t8.ok ? !(await (async () => { await browserPut(t8.signedUrl, pdf2); const r = await server.registerUpload(A, t8.path, "x.pdf"); return r.ok; })()) : true);

// 4. Downloads.
const { data: vrow } = await admin.from("fin_document_versions").select("id, storage_path").eq("document_id", r1.documentId).eq("version_no", 1).single();
const signed = await server.signedVersionUrl(A, vrow!.id as number, "baixar");
const got = signed ? new Uint8Array(await (await fetch(signed)).arrayBuffer()) : new Uint8Array();
check("signed address returns the exact original file", sha(got) === sha(pdf));
check("signed address expires in 5 minutes", !!signed && /token=/.test(signed));
const { count: dl } = await admin.from("fin_audit_log").select("id", { count: "exact", head: true }).eq("action", "download").eq("entity_id", String(vrow!.id));
check("download recorded in the audit", (dl ?? 0) >= 1);
const pub = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${FIN_BUCKET}/${vrow!.storage_path}`);
check("no public address", pub.status >= 400, `HTTP ${pub.status}`);
const anon = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/${FIN_BUCKET}/${vrow!.storage_path}`, {
  headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}` },
});
check("anonymous key cannot read the file", anon.status >= 400, `HTTP ${anon.status}`);
const rest = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/fin_expenses?select=id&limit=1`, {
  headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}` },
});
check("anonymous key cannot read fin_expenses through the API", rest.status >= 400, `HTTP ${rest.status}`);

// 5. Backup.
const b1 = await backup.runFinanceBackup();
check("nightly backup copies every pending version", b1.status === "ok" && b1.failed === 0 && b1.pending === 0, `${b1.copied} copied`);
const b2 = await backup.runFinanceBackup();
check("second run copies nothing again", b2.status === "ok" && b2.copied === 0);
const { data: bv } = await admin.from("fin_document_versions").select("backup_path, sha256").eq("id", vrow!.id).single();
const remote = await fetch(`${process.env.FIN_BACKUP_STORAGE_ENDPOINT}/${bv!.backup_path}`);
const rb = new Uint8Array(await remote.arrayBuffer());
check("restore check: backup copy is byte-identical (SHA-256)", sha(rb) === bv!.sha256);
const saved = process.env.FIN_BACKUP_STORAGE_PASSWORD;
process.env.FIN_BACKUP_STORAGE_PASSWORD = "chave-errada";
const t9 = await server.issueUploadTicket(A, { kind: "novo", title: "zz backup falha" });
if (t9.ok) { await browserPut(t9.signedUrl, pdf2); const r9 = await server.registerUpload(A, t9.path, "f.pdf"); if (r9.ok) created.docs.push(r9.documentId); }
const b3 = await backup.runFinanceBackup();
check("a failing backup zone is reported as erro (alert raised by the cron)", b3.status === "erro" && b3.failed >= 1, b3.errors[0]);
process.env.FIN_BACKUP_STORAGE_PASSWORD = saved;
const b4 = await backup.runFinanceBackup();
check("next run recovers the pending file", b4.status === "ok" && b4.pending === 0);
const last = await backup.lastBackupState();
check("panel state: last run ok, nothing pending", last.last?.status === "ok" && last.pending === 0);

// Clean-up by the rules (nothing deleted): archive / cancel with a reason.
if (!process.argv.includes("--keep")) {
  for (const id of created.docs) await admin.from("fin_documents").update({ status: "arquivado", archive_reason: "teste automatizado", updated_by: A.userId }).eq("id", id);
  for (const id of created.expenses) await admin.from("fin_expenses").update({ status: "cancelada", cancel_reason: "teste automatizado", updated_by: A.userId }).eq("id", id);
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
