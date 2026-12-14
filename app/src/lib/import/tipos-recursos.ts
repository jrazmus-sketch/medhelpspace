// Importação I4 — the shapes the Pegada INEP / Mini Simulados / Simulados 100Q import Server Actions exchange with the
// admin screen (the Flashcards and AudioCards ones are in tipos-flashcards.ts and tipos-audiocards.ts). Types only ("use server" files may export async functions only).

import type { ImportMode, PreviousImport, WritePageResult } from "@/lib/import/tipos-importacao";
import type { ParsedSim, SimBlockSelection, SimResource } from "@/lib/import/simulados";
import type { SimDistributionRow, SimItemAnalysis } from "@/lib/import/analise-simulados";

export type { ImportMode, WritePageResult, PreviousImport };

export type ResourceError = "FAILED" | "FORBIDDEN" | "INVALID_INPUT" | "MODE_MISMATCH" | "TOO_MANY";

// ── I4: simulados ──

export type SimImportFileInput = {
  resource: SimResource;
  fileName: string;
  fileSha256: string;
  fileSize: number;
  templateVersion: number | null;
  mode: ImportMode;
  questions: ParsedSim[];
};

export type SimItemChoice = { seq: number; include: boolean; blocks?: Partial<SimBlockSelection> | null };

export type SimAnalyzeResult =
  | { ok: true; items: SimItemAnalysis[]; distribution: SimDistributionRow[]; previousImports: PreviousImport[] }
  | { ok: false; error: ResourceError; count?: number };

export type SimWriteResult =
  | { ok: true; importId: number; pages: WritePageResult[]; skippedItems: number[] }
  | { ok: false; error: ResourceError | "NOTHING_SELECTED" };
