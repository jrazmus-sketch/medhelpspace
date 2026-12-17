"use server";

import { revalidatePath } from "next/cache";
import { dbError } from "@/lib/financeiro/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { finAudit, getFinanceCtx, signedVersionUrl } from "@/lib/financeiro/server";
import {
  buildPackagePlan,
  diffManifests,
  normalizeSelection,
  type ExportSelection,
  type ManifestChanges,
  type PlannedFile,
  type PlannedReport,
} from "@/lib/financeiro/export";

// Financeiro v3 — Etapa 4 (Exportação para a contabilidade), plan v3 item 12. The server only prepares and records;
// the ZIP is assembled in the browser and written straight to disk (item 12.1). Every step is audited.

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

export interface PreparedPackage {
  ok: true;
  packageId: number;
  fileName: string;
  version: number;
  reports: PlannedReport[];
  files: PlannedFile[];
  pendenciesCount: number;
  changes: ManifestChanges;
}

/** Prepares a new version of the package for the selection: spreadsheets, list of original files, pending items. */
export async function prepareExport(selection: ExportSelection): Promise<PreparedPackage | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const sel = normalizeSelection(selection);
  if (!sel) return fail("selection_invalid");
  const plan = await buildPackagePlan(sel);
  const admin = createAdminClient();
  const { data: prev } = await admin
    .from("fin_export_packages")
    .select("version, manifest")
    .eq("selection_key", sel.key)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  const changes = diffManifests(prev ? { version: prev.version as number, manifest: prev.manifest as never } : null, plan.manifest);
  let version = ((prev?.version as number | undefined) ?? 0) + 1;
  for (let attempt = 0; attempt < 3; attempt++, version++) {
    const fileName = `MedHelpSpace_Contabilidade_${sel.label}_v${version}.zip`;
    const { data, error } = await admin
      .from("fin_export_packages")
      .insert({
        selection_key: sel.key,
        mode: sel.mode,
        period_from: sel.periodFrom,
        period_to: sel.periodTo,
        groups: sel.groups,
        format: sel.format,
        version,
        file_name: fileName,
        manifest: plan.manifest,
        changes,
        pendencies_count: plan.pendencies.length,
        files_expected: plan.files.length,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select("id")
      .single();
    if (error && /duplicate key/i.test(error.message)) continue;
    if (error || !data) return fail(error ? dbError(error) : "save_failed");
    await finAudit(ctx.userId, "exportacao_preparada", "fin_export_packages", data.id as number, {
      arquivo: fileName,
      arquivos: plan.files.length,
      pendencias: plan.pendencies.length,
    });
    revalidatePath("/admin/financeiro", "layout");
    return {
      ok: true,
      packageId: data.id as number,
      fileName,
      version,
      reports: plan.reports,
      files: plan.files,
      pendenciesCount: plan.pendencies.length,
      changes,
    };
  }
  return fail("save_failed");
}

/**
 * A fresh private link (5 minutes) for one file of a package, asked for at the moment of its download and again when
 * a link expires. Only files listed in that package's manifest are served.
 */
export async function exportFileUrl(packageId: number, versionId: number): Promise<{ ok: true; url: string } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const admin = createAdminClient();
  const { data: pkg } = await admin.from("fin_export_packages").select("manifest, status, created_by").eq("id", packageId).maybeSingle();
  if (!pkg || pkg.status !== "preparado") return fail("not_found");
  const { data: v } = await admin.from("fin_document_versions").select("sha256").eq("id", versionId).maybeSingle();
  const files = ((pkg.manifest as { files?: Record<string, string> })?.files ?? {}) as Record<string, string>;
  if (!v || !Object.values(files).includes(v.sha256 as string)) return fail("not_found");
  const r = await signedVersionUrl(ctx, versionId, "baixar", { pacote: packageId });
  if (!r) return fail("not_found");
  return { ok: true, url: r };
}

export interface FinishInput {
  status: "concluido" | "interrompido";
  filesIncluded: number;
  failed: { path: string; reason: string; versionId?: number }[];
  bytesWritten: number;
}

export async function finishExport(packageId: number, input: FinishInput): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (input.status !== "concluido" && input.status !== "interrompido") return fail("selection_invalid");
  const failed = (Array.isArray(input.failed) ? input.failed : []).slice(0, 5000).map((f) => {
    const versionId = Number(f.versionId);
    return {
      path: String(f.path).slice(0, 300),
      reason: String(f.reason).slice(0, 200),
      ...(Number.isInteger(versionId) && versionId > 0 ? { versionId } : {}),
    };
  });
  const { error } = await createAdminClient()
    .from("fin_export_packages")
    .update({
      status: input.status,
      files_included: Math.max(0, Math.floor(Number(input.filesIncluded) || 0)),
      files_failed: failed,
      bytes_written: Math.max(0, Math.floor(Number(input.bytesWritten) || 0)),
      finished_at: new Date().toISOString(),
      updated_by: ctx.userId,
    })
    .eq("id", packageId)
    .eq("status", "preparado");
  if (error) return fail(dbError(error));
  await finAudit(ctx.userId, input.status === "concluido" ? "exportacao_concluida" : "exportacao_interrompida", "fin_export_packages", packageId, {
    incluidos: input.filesIncluded,
    falhas: failed.length,
  });
  revalidatePath("/admin/financeiro", "layout");
  return { ok: true };
}

/** "Exportações individuais": only the spreadsheets of the selection (one Excel file per group), zipped, no documents. */
export async function exportReportsOnly(selection: ExportSelection): Promise<{ ok: true; fileName: string; data: string } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const sel = normalizeSelection({ ...selection, format: "xlsx" });
  if (!sel) return fail("selection_invalid");
  const plan = await buildPackagePlan(sel);
  await finAudit(ctx.userId, "exportacao_relatorios", "fin_export_packages", null, { selecao: sel.key, relatorios: plan.reports.length });
  const { zipSync } = await import("fflate");
  const entries: Record<string, Uint8Array> = {};
  for (const r of plan.reports) entries[r.path] = Buffer.from(r.data, "base64");
  return { ok: true, fileName: `MedHelpSpace_Relatorios_${sel.label}.zip`, data: Buffer.from(zipSync(entries, { level: 6 })).toString("base64") };
}
