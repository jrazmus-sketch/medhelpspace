// Financeiro v3 — Etapa 4: builds a package plan against the LOCAL test database and writes its reports to a folder
// for inspection. Local only (reads app/.env.development.local).  node --import ./tests/helpers/alias-hook.mjs ../scripts/financeiro-etapa4-plano-teste.ts <outDir>
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { buildPackagePlan, diffManifests, normalizeSelection } from "@/lib/financeiro/export";
import { createAdminClient } from "@/lib/supabase/admin";

const out = process.argv[2];
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/127\.0\.0\.1|localhost/.test(url)) { console.error("Refused: not the local Supabase"); process.exit(2); }
let failed = 0;
const check = (n: string, ok: boolean, d = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${n}${d ? " — " + d : ""}`); };

(async () => {
  check("invalid selection refused", normalizeSelection({ mode: "mes", from: "2026-13", to: "", groups: ["01"], format: "xlsx" }) === null);
  check("empty groups refused", normalizeSelection({ mode: "ano", from: "2026", to: "", groups: [], format: "xlsx" }) === null);
  const sel = normalizeSelection({ mode: "ano", from: "2026", to: "", groups: ["01", "02", "03", "04", "05", "06", "07"], format: "xlsx" })!;
  check("year selection covers 01/01–31/12", sel.periodFrom === "2026-01-01" && sel.periodTo === "2026-12-31");
  const plan = await buildPackagePlan(sel);
  mkdirSync(out, { recursive: true });
  for (const r of plan.reports) {
    const p = path.join(out, r.path);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, Buffer.from(r.data, "base64"));
  }
  check("one workbook per group + PagBank note", plan.reports.length === 7, plan.reports.map((r) => r.path).join(" ; "));
  const admin = createAdminClient();
  let same = 0;
  for (const f of plan.files) {
    const { data: v } = await admin.from("fin_document_versions").select("storage_path").eq("id", f.versionId).single();
    const { data } = await admin.storage.from("financeiro-documentos").download(v!.storage_path as string);
    if (data && createHash("sha256").update(Buffer.from(await data.arrayBuffer())).digest("hex") === f.sha256) same++;
  }
  check("every planned file's stored bytes match its SHA-256", same === plan.files.length, `${same}/${plan.files.length}`);
  check("file names start with the record identification", plan.files.every((f) => path.basename(f.path).startsWith(f.record + "_")), plan.files.slice(0, 3).map((f) => path.basename(f.path)).join(" ; "));
  const csv = normalizeSelection({ ...sel, format: "csv" })!;
  const csvPlan = await buildPackagePlan(csv);
  check("CSV option writes one CSV per sheet", csvPlan.reports.filter((r) => r.path.endsWith(".csv")).length > 7);
  check("CSV and XLSX keep different version series", csv.key !== sel.key);
  const d0 = diffManifests(null, plan.manifest);
  const d1 = diffManifests({ version: 1, manifest: plan.manifest }, plan.manifest);
  check("first version lists everything as new; an identical rebuild lists no change", d0.recordsAdded > 0 && d1.recordsAdded + d1.recordsChanged + d1.recordsRemoved + d1.filesAdded.length === 0);
  console.log(`pendencies: ${plan.pendencies.length}; files: ${plan.files.length}; records: ${Object.keys(plan.manifest.records).length}`);
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
