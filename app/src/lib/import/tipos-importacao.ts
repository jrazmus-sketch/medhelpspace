// Importação I1 — the shapes the import Server Actions exchange with the admin screen. Types only ("use server"
// files may export async functions only).

import type { ParsedQuestion } from "@/lib/import/questoes-oficiais";
import type { BlockSelection, DistributionRow, ImportOption, ItemAnalysis } from "@/lib/import/analise-questoes";

export type ImportMode = "individual" | "lote";

export type ImportFileInput = {
  fileName: string;
  fileSha256: string;
  fileSize: number;
  templateVersion: number | null;
  mode: ImportMode;
  questions: ParsedQuestion[];
};

export type ItemChoice = {
  seq: number;
  include: boolean;
  blocks: BlockSelection;
  /** A new question: the topic she chose when the document's topic was not an unambiguous match. */
  topicOverride: number | null;
  /** An annulled question with no letter in the file: the technical letter chosen in the review (never shown). */
  internalLetter?: string | null;
  /** "edition#number" of the registered question whose stem is similar, confirmed in the review as ANOTHER question. */
  distinctFrom?: string | null;
};

/** A figure of the file (stem or comment of a new question): its bytes, base64, checked against the sha256 on the server. */
export type ImportImageInput = { sha256: string; contentType: string; name: string; data: string };

export type TopicOption = { id: number; label: string; pageId: number | null };
export type PageSummary = { id: number; title: string; slug: string; status: string };
export type PreviousImport = { id: number; createdAt: string; fileName: string; status: string };

export type AnalyzeResult =
  | {
      ok: true;
      items: ItemAnalysis[];
      distribution: DistributionRow[];
      previousImports: PreviousImport[];
      topics: TopicOption[];
      pages: Record<number, PageSummary>;
    }
  | { ok: false; error: "FAILED" | "FORBIDDEN" | "INVALID_INPUT" | "MODE_MISMATCH" | "TOO_MANY"; count?: number };

export type WritePageResult = {
  pageId: number;
  items: number;
  result: "ok" | "PAGE_HAS_DRAFT" | "BASE_CHANGED" | "NOT_ELIGIBLE" | "IMAGE_MISSING" | "FAILED";
};

export type WriteResult =
  | { ok: true; importId: number; pages: WritePageResult[]; skippedItems: number[] }
  | { ok: false; error: "FAILED" | "FORBIDDEN" | "INVALID_INPUT" | "MODE_MISMATCH" | "NOTHING_SELECTED" | "TOO_MANY" };

export type PublishPageResult = {
  pageId: number;
  result:
    | "ok"
    | "KEY_CHANGES"
    | "NO_DRAFT"
    | "DRAFT_EDITED"
    | "BASE_CHANGED"
    | "INVALID_QUESTION"
    | "LETTER_MISMATCH"
    | "OFFICIAL_EXISTS"
    | "OFFICIAL_TOPIC"
    | "GROUP_INCOMPLETE"
    | "GROUP_REFUSED"
    | "FAILED";
  version?: number;
  /** The pages published together with this one (they share a question). */
  group?: number[];
};

export type PublishResult = { ok: true; pages: PublishPageResult[] } | { ok: false; error: "FAILED" | "FORBIDDEN" | "NOT_FOUND" };

export type CancelResult = { ok: true; discarded: number[]; kept: number[] } | { ok: false; error: "FAILED" | "FORBIDDEN" | "IMPORT_CLOSED" | "NOT_FOUND" };

export type WithdrawResult =
  | { ok: true; pages: number[]; discarded: number[] }
  | { ok: false; error: "FAILED" | "FORBIDDEN" | "NOT_FOUND" | "IMPORT_CLOSED" | "DRAFT_EDITED"; pageId?: number };

export type RestoreResult =
  | { ok: true; pageId: number }
  | { ok: false; error: "FAILED" | "FORBIDDEN" | "NOT_FOUND" | "NOT_PUBLISHED" | "PAGE_HAS_DRAFT" | "CHANGED_SINCE" };

export type { BlockSelection, ImportOption };
