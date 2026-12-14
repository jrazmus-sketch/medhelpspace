// Importação I5 — the shapes the Flashcards import Server Actions exchange with the admin screen. Types only
// ("use server" files may export async functions only).

import type { ImportMode, PreviousImport } from "@/lib/import/tipos-importacao";
import type { ParsedFcCard } from "@/lib/import/flashcards";
import type { FcChoice, FcDistributionRow, FcItemAnalysis } from "@/lib/import/analise-flashcards";
import type { FlashcardChangeKind } from "@/lib/content-drafts/shared";
import type { ResourceError } from "@/lib/import/tipos-recursos";

export type { FcChoice, FcItemAnalysis, FlashcardChangeKind };

export type FcImportFileInput = {
  fileName: string;
  fileSha256: string;
  fileSize: number;
  templateVersion: number | null;
  mode: ImportMode;
  cards: ParsedFcCard[];
};

/** The decks and groups of the specialties the file reaches (for the admin's pick of a group). */
export type FcDeckSummary = { id: number; title: string; slug: string; groups: { id: number; label: string }[] };

export type FcAnalyzeResult =
  | { ok: true; items: FcItemAnalysis[]; distribution: FcDistributionRow[]; decks: FcDeckSummary[]; previousImports: PreviousImport[] }
  | { ok: false; error: ResourceError; count?: number };

export type FcWritePageResult = { pageId: number; items: number; result: "ok" | "PAGE_HAS_DRAFT" | "BASE_CHANGED" | "NOT_ELIGIBLE" | "FAILED" };

export type FcWriteResult =
  | { ok: true; importId: number; pages: FcWritePageResult[]; skippedItems: number[] }
  | { ok: false; error: ResourceError | "NOTHING_SELECTED" };

export type FcPublishPageResult = {
  pageId: number;
  result: "ok" | "NO_DRAFT" | "DRAFT_EDITED" | "BASE_CHANGED" | "FREE_DECK_CARD" | "INVALID_GROUP" | "INVALID_CARD" | "GROUP_REMOVED" | "FAILED";
  version?: number;
};

export type FcPublishResult = { ok: true; pages: FcPublishPageResult[] } | { ok: false; error: "FAILED" | "FORBIDDEN" | "NOT_FOUND" };
