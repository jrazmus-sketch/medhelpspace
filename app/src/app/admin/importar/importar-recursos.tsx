"use client";

// Importação I4 / I5 — the panels of the resources that are not the official questions (Karina 2026-12-13): the
// resource select of importar-client.tsx hands over to this one.

import { isSimResource } from "@/lib/import/simulados";
import { SimuladosPanel } from "./importar-simulados";
import { FlashcardsPanel } from "./importar-flashcards";
import { AudiocardsPanel } from "./importar-audiocards";
import type { HistoryRow, ResourceKey } from "./recursos-ui";

export function RecursosPanel({ resource, onResource, imports }: { resource: ResourceKey; onResource: (r: ResourceKey) => void; imports: HistoryRow[] }) {
  if (isSimResource(resource)) return <SimuladosPanel resource={resource} onResource={onResource} imports={imports} />;
  if (resource === "flashcards") return <FlashcardsPanel onResource={onResource} imports={imports} />;
  if (resource === "audiocards") return <AudiocardsPanel onResource={onResource} imports={imports} />;
  return null;
}
