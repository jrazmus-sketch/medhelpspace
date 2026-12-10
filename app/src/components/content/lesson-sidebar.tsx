"use client";

import { useState, useEffect } from "react";
import { usePreviewMode } from "@/providers/preview-mode-provider";
import { Menu, X, Check } from "lucide-react";
import Link from "next/link";
import { recordLessonCompletion } from "@/actions/lesson-completions";

interface SidebarEntry {
  id: number;
  title: string;
  /** Area shown above the title (AudioCards of a group with an area, e.g. "Ortopedia"). */
  area?: string | null;
}

// Server-side persistence via lesson_completions table — cross-device synced.
// Completion sources:
//  - Audio sections: AudioPlayer fires mhs:lesson-complete at 95% playback
//  - Text-only sections: LessonCompleteButton dispatches mhs:lesson-complete on click
// Navigation alone never marks a section complete.

export function LessonSidebar({
  entries,
  activeId,
  pageId,
  initialCompleted,
}: {
  entries: SidebarEntry[];
  activeId: number;
  pageId: number;
  initialCompleted: number[];
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const preview = usePreviewMode();
  const [completed, setCompleted] = useState<Set<number>>(() => new Set(initialCompleted));

  // Listen for completion events from AudioPlayer (95% played) and LessonCompleteButton
  useEffect(() => {
    const handler = (e: Event) => {
      const { lessonId } = (e as CustomEvent<{ lessonId: number }>).detail;
      // State updater must stay pure — no side effects inside it, or invoking a
      // server action mid-render trips React's "setState while rendering" guard.
      setCompleted((current) => {
        if (current.has(lessonId)) return current;
        const next = new Set(current);
        next.add(lessonId);
        return next;
      });
      // Fire-and-forget server persistence (idempotent upsert) — done here in the
      // event handler, outside the render phase.
      if (!preview) recordLessonCompletion(lessonId, pageId).catch(() => {
        // Silent — optimistic UI already reflects completion
      });
    };
    window.addEventListener("mhs:lesson-complete", handler);
    return () => window.removeEventListener("mhs:lesson-complete", handler);
  }, [pageId, preview]);

  const completedCount = completed.size;
  const allDone = completedCount >= entries.length;
  const progressPct = entries.length > 0 ? (completedCount / entries.length) * 100 : 0;

  const navList = (
    <ul className="space-y-0.5">
      {entries.map((e, i) => {
        const isActive = e.id === activeId;
        const isDone = completed.has(e.id);
        return (
          <li key={e.id}>
            <Link
              href={`?s=${e.id}`}
              scroll={false}
              onClick={() => setMobileOpen(false)}
              className={[
                "flex items-center gap-2 text-sm leading-snug py-1.5 px-2 rounded-md transition-colors",
                isActive
                  ? "bg-brand-muted text-brand font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-surface-2",
              ].join(" ")}
            >
              <span
                className="shrink-0 flex items-center justify-center tabular-nums"
                style={{ minWidth: "1.5ch" }}
              >
                {isDone && !isActive ? (
                  <Check
                    className="h-3 w-3 text-brand"
                    style={{ opacity: 0.8 }}
                  />
                ) : (
                  <span
                    className="font-mono"
                    style={{ fontSize: 10, opacity: isActive ? 0.7 : 0.4 }}
                  >
                    {i + 1}
                  </span>
                )}
              </span>
              {e.area ? (
                <span className="min-w-0">
                  <span className="block text-xs font-semibold uppercase tracking-wide opacity-70">{e.area}</span>
                  {e.title}
                </span>
              ) : (
                e.title
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      {/* Mobile toggle */}
      <div className="lg:hidden mb-6">
        <button
          onClick={() => setMobileOpen((o) => !o)}
          className="flex items-center gap-2 text-sm font-medium text-muted-foreground border border-border rounded-lg px-3 py-2 hover:text-foreground hover:border-brand/40 transition-colors"
        >
          {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          Seções
          <span className="font-mono text-xs">
            {completedCount > 0 ? `${completedCount}/${entries.length}` : `(${entries.length})`}
          </span>
          {allDone && <Check className="h-3.5 w-3.5 text-brand ml-0.5" />}
        </button>
        {mobileOpen && (
          <div className="mt-3 border border-border rounded-lg p-3 bg-surface-1">
            {navList}
          </div>
        )}
      </div>

      {/* Desktop sidebar */}
      <nav className="hidden lg:block w-52 shrink-0">
        <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pr-1 scrollbar-brand">
          {/* Header row */}
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Seções
            </p>
            {completedCount > 0 && (
              <span
                className={`flex items-center gap-1 text-xs font-mono ${
                  allDone ? "text-brand" : "text-muted-foreground"
                }`}
              >
                {allDone && <Check className="h-3 w-3" />}
                {completedCount}/{entries.length}
              </span>
            )}
          </div>

          {/* Progress bar — only shown once there's something to show */}
          {completedCount > 0 && (
            <div className="mb-3 h-1 rounded-full bg-surface-2 overflow-hidden">
              <div
                className="h-full rounded-full bg-brand transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}

          {navList}
        </div>
      </nav>
    </>
  );
}
