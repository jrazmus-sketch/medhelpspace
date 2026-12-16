import "server-only";
import crypto from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { FIN_BUCKET } from "./rules";

// Nightly incremental copy of the Financeiro files (plan v3 item 19, approved by Karina): every version not yet
// copied goes to a PRIVATE Bunny storage zone that has no pull zone (no CDN, no public address), checked by its
// SHA-256 on the way in. The copy never deletes anything. The zone and its key live only in the server environment
// (FIN_BACKUP_STORAGE_ENDPOINT = https://<region>.storage.bunnycdn.com/<zone>, FIN_BACKUP_STORAGE_PASSWORD); the
// test environment points them at scripts/armazenamento-teste-audio.js, so a test never writes to the real zone.

export function finBackupConfig() {
  const endpoint = process.env.FIN_BACKUP_STORAGE_ENDPOINT;
  const key = process.env.FIN_BACKUP_STORAGE_PASSWORD;
  return endpoint && key ? { endpoint: endpoint.replace(/\/$/, ""), key } : null;
}

export interface BackupResult {
  runId: number | null;
  status: "ok" | "parcial" | "erro";
  copied: number;
  failed: number;
  pending: number;
  errors: string[];
}

/** Copies up to `limit` versions not yet in the backup zone. Safe to run again: copied versions are skipped. */
export async function runFinanceBackup(limit = 500): Promise<BackupResult> {
  const admin = createAdminClient();
  const cfg = finBackupConfig();
  const { data: run } = await admin.from("fin_backup_runs").insert({}).select("id").single();
  const runId = (run?.id as number | undefined) ?? null;
  const finish = async (r: Omit<BackupResult, "runId">) => {
    if (runId) {
      await admin
        .from("fin_backup_runs")
        .update({ finished_at: new Date().toISOString(), status: r.status, copied: r.copied, failed: r.failed, details: { errors: r.errors.slice(0, 20), pending: r.pending } })
        .eq("id", runId);
    }
    return { runId, ...r };
  };
  if (!cfg) return finish({ status: "erro", copied: 0, failed: 0, pending: 0, errors: ["backup_not_configured"] });

  const { data: versions, error } = await admin
    .from("fin_document_versions")
    .select("id, storage_path, sha256, content_type")
    .is("backup_copied_at", null)
    .order("id")
    .limit(limit);
  if (error) return finish({ status: "erro", copied: 0, failed: 0, pending: 0, errors: [error.message] });

  let copied = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const v of versions ?? []) {
    try {
      const { data: blob, error: dErr } = await admin.storage.from(FIN_BUCKET).download(v.storage_path as string);
      if (dErr || !blob) throw new Error(`download ${v.id}: ${dErr?.message ?? "vazio"}`);
      const bytes = Buffer.from(await blob.arrayBuffer());
      const sha = crypto.createHash("sha256").update(bytes).digest("hex");
      if (sha !== v.sha256) throw new Error(`impressao_digital_divergente ${v.id}`);
      const remotePath = `documentos/${v.storage_path}`;
      const res = await fetch(`${cfg.endpoint}/${remotePath}`, {
        method: "PUT",
        // Bunny verifies the upload against this checksum and refuses a corrupted file.
        headers: { AccessKey: cfg.key, "Content-Type": "application/octet-stream", Checksum: sha.toUpperCase() },
        body: bytes,
      });
      if (!res.ok) throw new Error(`envio ${v.id}: HTTP ${res.status}`);
      const { error: uErr } = await admin
        .from("fin_document_versions")
        .update({ backup_copied_at: new Date().toISOString(), backup_path: remotePath })
        .eq("id", v.id);
      if (uErr) throw new Error(`registro ${v.id}: ${uErr.message}`);
      copied++;
    } catch (e) {
      failed++;
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  const { count } = await admin.from("fin_document_versions").select("id", { count: "exact", head: true }).is("backup_copied_at", null);
  const status = failed === 0 ? "ok" : copied > 0 ? "parcial" : "erro";
  return finish({ status, copied, failed, pending: count ?? 0, errors });
}

/** Last run, for the panel's warning (plan v3 item 19: a failed copy raises a warning in the admin panel). */
export async function lastBackupState() {
  const admin = createAdminClient();
  const { data } = await admin
    .from("fin_backup_runs")
    .select("id, started_at, finished_at, status, copied, failed, details")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { count } = await admin.from("fin_document_versions").select("id", { count: "exact", head: true }).is("backup_copied_at", null);
  return { last: data, pending: count ?? 0 };
}
