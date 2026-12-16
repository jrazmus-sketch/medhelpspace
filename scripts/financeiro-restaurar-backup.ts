// Financeiro v3 — restore of the document files from the private backup zone (plan v3 item 19).
//
//   node --import ./app/tests/helpers/alias-hook.mjs scripts/financeiro-restaurar-backup.ts --env <file> [--apply] [--sample N]
//
// --env       the env file to read (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, FIN_BACKUP_STORAGE_ENDPOINT,
//             FIN_BACKUP_STORAGE_PASSWORD). The test environment uses app/.env.development.local.
// default     CHECK ONLY: for every version with a backup, downloads the backup copy and compares its SHA-256 with the
//             registered one, and says whether the original is still in storage. Changes nothing.
// --sample N  checks N random versions (the monthly sampling check of plan v3 item 19).
// --apply     ALSO puts back, from the backup, every original that is MISSING from storage, under the same path
//             (never overwrites an existing file), after its SHA-256 matched. Records, versions and links are never
//             touched: they live in the database backup.

import fs from "node:fs";
import crypto from "node:crypto";

const args = process.argv.slice(2);
const envFile = args[args.indexOf("--env") + 1];
if (!args.includes("--env") || !envFile || !fs.existsSync(envFile)) {
  console.error("Usage: --env <file> [--apply] [--sample N]");
  process.exit(2);
}
for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) process.env[m[1]] = m[2];
}
const apply = args.includes("--apply");
const sample = args.includes("--sample") ? Number(args[args.indexOf("--sample") + 1]) : 0;

const { createAdminClient } = await import("../app/src/lib/supabase/admin.ts");
const { FIN_BUCKET } = await import("../app/src/lib/financeiro/rules.ts");
const { finBackupConfig } = await import("../app/src/lib/financeiro/backup.ts");
const cfg = finBackupConfig();
if (!cfg) { console.error("FIN_BACKUP_STORAGE_ENDPOINT / FIN_BACKUP_STORAGE_PASSWORD missing."); process.exit(2); }
const admin = createAdminClient();

const { data: versions, error } = await admin
  .from("fin_document_versions")
  .select("id, storage_path, sha256, content_type, backup_path")
  .not("backup_copied_at", "is", null)
  .order("id");
if (error) { console.error(error.message); process.exit(1); }
let list = versions ?? [];
if (sample > 0) list = list.sort(() => Math.random() - 0.5).slice(0, sample);

let ok = 0, bad = 0, missing = 0, restored = 0;
for (const v of list) {
  const res = await fetch(`${cfg.endpoint}/${v.backup_path}`, { headers: { AccessKey: cfg.key } });
  if (!res.ok) { bad++; console.log(`FAIL v${v.id}: backup copy unreadable (HTTP ${res.status})`); continue; }
  const bytes = Buffer.from(await res.arrayBuffer());
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  if (sha !== v.sha256) { bad++; console.log(`FAIL v${v.id}: backup fingerprint differs`); continue; }
  ok++;
  const { error: dErr } = await admin.storage.from(FIN_BUCKET).download(v.storage_path as string);
  if (!dErr) continue;
  missing++;
  console.log(`missing original v${v.id} (${v.storage_path})${apply ? " — restoring" : ""}`);
  if (apply) {
    const { error: uErr } = await admin.storage
      .from(FIN_BUCKET)
      .upload(v.storage_path as string, bytes, { contentType: v.content_type as string, upsert: false });
    if (uErr) { bad++; console.log(`FAIL v${v.id}: restore ${uErr.message}`); } else restored++;
  }
}
console.log(`\nchecked ${list.length}: backup identical ${ok}, problems ${bad}, originals missing ${missing}, restored ${restored}`);
process.exit(bad ? 1 : 0);
