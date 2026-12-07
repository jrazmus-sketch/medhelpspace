"use client";

import { useEffect } from "react";

/**
 * Puts the window back at the very top when it mounts (Karina 2026-12-06, item 6): "Próxima revisão" must open the
 * next content at the top of the page, not at the scroll position the student left the last one at. Next scrolls a
 * navigation back to the top only when the new page's first element is out of the viewport; this makes it certain,
 * for every way the next review is reached (same specialty, another one, the Revisão list).
 *
 * Mount it with a `key` that names the content (the page id), so a new content remounts it; the review contents
 * (Fórmula MedHelp, MemoreCards) mount it only in REVIEW mode — the study pages keep the browser's own behaviour.
 * It renders nothing and touches nothing else: no state, no storage, no request.
 */
export function ScrollToTopOnMount() {
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, []);
  return null;
}
