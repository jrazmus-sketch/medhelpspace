"use client";

import { useSearchParams } from "next/navigation";
import { REVIEW_PARAM, isReviewNavContext } from "@/lib/review/review-mode";

/**
 * True while the student is on a content page opened FROM the Revisão (Karina 2026-12-06, item 2): the navigation
 * bar then lights "Revisão" and not "Estudar". It reads the same origin marker the page itself reads
 * (`?revisao=1` / `?revisao=sessao-…`, see lib/review/review-mode.ts) — no other state, nothing stored — so every
 * page opened any other way keeps the bar exactly as it was. Used by the desktop header and the phone's bottom nav.
 */
export function useReviewNav(pathname: string): boolean {
  const params = useSearchParams();
  return isReviewNavContext(pathname, params?.get(REVIEW_PARAM));
}
