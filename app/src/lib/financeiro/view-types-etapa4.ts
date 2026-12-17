// Financeiro v3 — Etapa 4: what the export screen receives (client-safe types only).

export interface ExportFailedFile {
  path: string;
  reason: string;
  versionId?: number;
}

export interface ExportChangesView {
  previousVersion: number | null;
  recordsAdded: number;
  recordsRemoved: number;
  recordsChanged: number;
  filesAdded: number;
  filesRemoved: number;
  filesChanged: number;
}

export interface ExportPackageView {
  id: number;
  fileName: string;
  mode: "mes" | "datas" | "competencias" | "ano";
  periodFrom: string;
  periodTo: string;
  groups: string[];
  format: "xlsx" | "csv";
  version: number;
  status: "preparado" | "concluido" | "interrompido";
  filesExpected: number;
  filesIncluded: number | null;
  filesFailed: ExportFailedFile[];
  pendenciesCount: number;
  changes: ExportChangesView;
  bytesWritten: number | null;
  createdAt: string;
  finishedAt: string | null;
  createdBy: string;
}
