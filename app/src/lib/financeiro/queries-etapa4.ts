import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadProfileNames } from "./queries";
import type { ExportChangesView, ExportFailedFile, ExportPackageView } from "./view-types-etapa4";

// Financeiro v3 — Etapa 4: the history of accounting packages (plan v3 item 12, "o histórico registra o que mudou").

const HISTORY_LIMIT = 100;

const count = (v: unknown) => (Array.isArray(v) ? v.length : Number(v ?? 0) || 0);

export async function loadExportHistory(): Promise<ExportPackageView[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("fin_export_packages")
    .select(
      "id, file_name, mode, period_from, period_to, groups, format, version, status, files_expected, files_included, files_failed, pendencies_count, changes, bytes_written, created_at, finished_at, created_by",
    )
    .order("created_at", { ascending: false })
    .limit(HISTORY_LIMIT);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Record<string, unknown>[];
  const names = await loadProfileNames(rows.map((r) => r.created_by as string));
  return rows.map((r) => {
    const c = (r.changes ?? {}) as Record<string, unknown>;
    const changes: ExportChangesView = {
      previousVersion: (c.previousVersion as number | null) ?? null,
      recordsAdded: count(c.recordsAdded),
      recordsRemoved: count(c.recordsRemoved),
      recordsChanged: count(c.recordsChanged),
      filesAdded: count(c.filesAdded),
      filesRemoved: count(c.filesRemoved),
      filesChanged: count(c.filesChanged),
    };
    return {
      id: r.id as number,
      fileName: r.file_name as string,
      mode: r.mode as ExportPackageView["mode"],
      periodFrom: r.period_from as string,
      periodTo: r.period_to as string,
      groups: (r.groups as string[]) ?? [],
      format: r.format as ExportPackageView["format"],
      version: r.version as number,
      status: r.status as ExportPackageView["status"],
      filesExpected: Number(r.files_expected ?? 0),
      filesIncluded: r.files_included == null ? null : Number(r.files_included),
      filesFailed: (Array.isArray(r.files_failed) ? r.files_failed : []) as ExportFailedFile[],
      pendenciesCount: Number(r.pendencies_count ?? 0),
      changes,
      bytesWritten: r.bytes_written == null ? null : Number(r.bytes_written),
      createdAt: r.created_at as string,
      finishedAt: (r.finished_at as string | null) ?? null,
      createdBy: names.get(String(r.created_by)) ?? "—",
    };
  });
}
