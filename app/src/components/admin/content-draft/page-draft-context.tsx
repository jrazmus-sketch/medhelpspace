"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { PageDraftBarState } from "@/lib/content-drafts/quick-edit";

// The student page (a server component) knows whether the page has a draft; the administrator bar (in the layout,
// above the page) shows it. This context carries the one from the other (Etapa 5, Karina 2026-12-10: "com os três
// botões na barra de administrador"). The page registers its draft while it is on screen; leaving the page clears it.

type Ctx = { state: PageDraftBarState | null; set: (s: PageDraftBarState | null) => void };

const PageDraftContext = createContext<Ctx | null>(null);

export function PageDraftProvider({ children }: { children: ReactNode }) {
  const [state, set] = useState<PageDraftBarState | null>(null);
  return <PageDraftContext.Provider value={{ state, set }}>{children}</PageDraftContext.Provider>;
}

/** The draft of the page on screen, or null (no draft, not an administrator, or outside the member layout). */
export function usePageDraft(): PageDraftBarState | null {
  return useContext(PageDraftContext)?.state ?? null;
}

/** Rendered by the student page for an administrator when the page has a draft. Renders nothing itself. */
export function PageDraftRegistrar({ state }: { state: PageDraftBarState }) {
  const ctx = useContext(PageDraftContext);
  const set = ctx?.set;
  // A new object on every refresh would re-run the effect for nothing: compare by content.
  const key = JSON.stringify(state);
  useEffect(() => {
    set?.(JSON.parse(key) as PageDraftBarState);
    return () => set?.(null);
  }, [key, set]);
  return null;
}
