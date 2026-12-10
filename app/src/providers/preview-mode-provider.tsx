"use client";

import { createContext, useContext, type ReactNode } from "react";

// Content preview (Karina 2026-12-10): inside /app/previa-conteudo every student component behaves as on the real
// page but records nothing — no completion, audio position, review choice, answer, plan tick or statistic. This
// flag is the client half; the server half refuses the same writes for any request on the preview path
// (lib/content-drafts/preview-request.ts). Default false: outside the preview nothing changes.
const PreviewModeContext = createContext(false);

export function PreviewModeProvider({ children }: { children: ReactNode }) {
  return <PreviewModeContext.Provider value={true}>{children}</PreviewModeContext.Provider>;
}

export function usePreviewMode(): boolean {
  return useContext(PreviewModeContext);
}
