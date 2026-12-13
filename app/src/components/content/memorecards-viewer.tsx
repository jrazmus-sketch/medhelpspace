"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePreviewMode } from "@/providers/preview-mode-provider";
import Link from "next/link";
import { Check, CheckCircle2, ChevronLeft, ChevronRight, List, Loader2, Maximize2, RotateCcw, X } from "lucide-react";
import { enrollMemorecardReread } from "@/actions/review";
import { MemorecardsFullscreen } from "@/components/content/memorecards-fullscreen";
import { ReviewDonePanel, ReviewModeBar, useConcludeReview } from "@/components/content/review-mode";
import { ScrollToTopOnMount } from "@/components/content/scroll-to-top";
import {
  REVIEW_LABELS,
  memorecardForward,
  reachingEndCompletes,
  type ReviewSessionInfo,
} from "@/lib/review/review-mode";
import {
  availableThemes,
  isThemeFinished,
  nextPosition,
  prevPosition,
  startPosition,
  type MemorecardTheme,
  type SequencePosition,
} from "@/lib/memorecards-shared";

// MemoreCards v2 viewer (Karina, 2026-09-23). MedVoice's layout — theme list on the
// left, the content on the right — with the audio player replaced by ONE image card
// at a time. Her rules, in the order she gave them:
//   · the student advances by hand; there is NO timer ("playlist" means an unbroken
//     sequence, not autoplay — cards differ in how long they take to read);
//   · the last card of a theme leads straight into the first card of the next theme
//     of the same specialty, with title, list and counters following along — the
//     student never has to return to an index;
//   · a theme without cards stays visible as "em breve" but is never in the sequence;
//   · the end of the specialty is a closing screen, not a jump to another specialty;
//   · the image is shown whole, at its own proportions, never cropped or stretched.
// Tapping the card (or the expand button, or F) opens it full screen with zoom —
// see memorecards-fullscreen.tsx; the sequence and its counters carry on in there.
//
// REVIEW MODE (Karina 2026-12-04, opened from the Revisão page with ?revisao=1 — lib/review/review-mode.ts): the
// viewer holds ONLY the theme under review; its last card offers "Concluir revisão" instead of "Próximo tema", and
// only that click records the re-read (reaching the last card does not). Then "Próxima revisão" / "Voltar à
// revisão". Without `review` the viewer is exactly the study viewer it always was.

const NO_REVIEW: ReviewSessionInfo = { pageId: 0, pending: false, next: null, remaining: 0 };

export function MemorecardsViewer({
  specialty,
  themes,
  initialSlug,
  review = null,
}: {
  specialty: { id: number; slug: string; name: string };
  /** Every theme of the specialty, in order — including those without cards yet. */
  themes: MemorecardTheme[];
  initialSlug?: string | null;
  /** Review mode: the theme under review (its Revalida Up page id) and what comes next in the student's list. */
  review?: ReviewSessionInfo | null;
}) {
  const reviewMode = review != null;
  const seq = useMemo(() => {
    const all = availableThemes(themes);
    if (!review) return all;
    const one = all.filter((t) => t.pageId === review.pageId);
    return one.length > 0 ? one : all;
  }, [themes, review]);
  const upcoming = useMemo(() => (reviewMode ? [] : themes.filter((t) => t.cards.length === 0)), [themes, reviewMode]);
  const { state: reviewState, conclude } = useConcludeReview("memorecard", review ?? NO_REVIEW);
  const reviewDone = reviewMode && reviewState.status === "done";
  const [pos, setPos] = useState<SequencePosition>(() => startPosition(seq, initialSlug));
  const [done, setDone] = useState(false);
  const preview = usePreviewMode();
  const [listOpen, setListOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const expandBtn = useRef<HTMLButtonElement>(null);
  const enrolled = useRef(new Set<number>());
  const viewerTop = useRef<HTMLDivElement>(null);

  const theme = seq[pos.theme];
  const card = theme?.cards[pos.card];

  // Keep ?tema= on the current theme, so a refresh or a shared link reopens it.
  useEffect(() => {
    if (!theme) return;
    // Content preview (MemoreCards drafts, Etapa 7): the frame's address carries ?tema=claro|escuro, so it is left alone.
    if (preview) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("tema") !== theme.slug) {
      url.searchParams.set("tema", theme.slug);
      window.history.replaceState(null, "", url.toString());
    }
  }, [theme, preview]);

  // Reaching a theme's last card counts it as studied: it joins the Revisão re-read
  // cycle (3 → 7 → 14 → 30 days), as a finished MemoreCards set always has. NOT in review
  // mode: there only the "Concluir revisão" click records the re-read.
  useEffect(() => {
    if (!reachingEndCompletes(reviewMode)) return;
    if (preview) return; // content preview: reaching the end records nothing
    if (!theme || done || !isThemeFinished(seq, pos)) return;
    if (enrolled.current.has(theme.pageId)) return;
    enrolled.current.add(theme.pageId);
    enrollMemorecardReread(theme.pageId, specialty.id).catch(() => {
      enrolled.current.delete(theme.pageId); // let a later visit try again
    });
  }, [seq, pos, theme, done, specialty.id, reviewMode, preview]);

  // Warm the neighbours so the swap is instant — including across a theme boundary.
  useEffect(() => {
    for (const q of [nextPosition(seq, pos), prevPosition(seq, pos)]) {
      if (!q || q === "end") continue;
      const c = seq[q.theme]?.cards[q.card];
      if (c) {
        const img = new window.Image();
        img.decoding = "async";
        img.src = c.url;
      }
    }
  }, [seq, pos]);

  const goNext = useCallback(() => {
    if (done) return;
    // Review mode: past the last card there is nothing — the "Concluir revisão" button is the way on.
    // A swipe or → never concludes the review.
    if (reviewMode && (reviewDone || isThemeFinished(seq, pos))) return;
    const n = nextPosition(seq, pos);
    if (n === "end") {
      setDone(true);
      setFullscreen(false); // the closing screen belongs to the page
    } else setPos(n);
  }, [seq, pos, done, reviewMode, reviewDone]);

  const closeFullscreen = useCallback(() => {
    setFullscreen(false);
    expandBtn.current?.focus({ preventScroll: true });
  }, []);

  const goPrev = useCallback(() => {
    if (reviewDone) return;
    if (done) {
      setDone(false);
      return;
    }
    const p = prevPosition(seq, pos);
    if (p) setPos(p);
  }, [seq, pos, done, reviewDone]);

  function concludeReview() {
    setFullscreen(false); // the confirmation belongs to the page
    void conclude();
  }

  function openTheme(seqIndex: number) {
    setDone(false);
    setPos({ theme: seqIndex, card: 0 });
    setListOpen(false);
    viewerTop.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function restart() {
    setDone(false);
    setPos({ theme: 0, card: 0 });
    viewerTop.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ← / → on a keyboard (desktop). Ignored while typing anywhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if ((e.key === "f" || e.key === "F") && !done && !reviewDone) {
        e.preventDefault();
        setFullscreen((o) => !o);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goNext, goPrev, done, reviewDone]);

  // Horizontal swipe on a phone. A mostly-vertical gesture is a scroll, not a swipe.
  const touch = useRef<{ x: number; y: number } | null>(null);
  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    touch.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) goNext();
    else goPrev();
  }

  if (!theme || !card) return null;

  const themeList = (
    <nav aria-label={`Temas de ${specialty.name}`}>
      <ol className="flex flex-col gap-1">
        {seq.map((t, i) => {
          const active = !done && i === pos.theme;
          return (
            <li key={t.pageId}>
              <button
                type="button"
                onClick={() => openTheme(i)}
                aria-current={active ? "true" : undefined}
                className={`flex min-h-11 w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                  active
                    ? "bg-brand-muted font-semibold text-brand"
                    : "text-foreground hover:bg-surface-2"
                }`}
              >
                <span className="mt-px w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {i + 1}.
                </span>
                <span className="min-w-0 flex-1 break-words leading-snug">{t.title}</span>
                <span className="mt-px shrink-0 text-xs tabular-nums text-muted-foreground">{t.cards.length}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {upcoming.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Em breve
          </p>
          <ul className="mt-1.5 flex flex-col">
            {upcoming.map((t) => (
              <li key={t.pageId} className="px-3 py-1.5 text-sm leading-snug text-muted-foreground">
                {t.title}
              </li>
            ))}
          </ul>
        </div>
      )}
    </nav>
  );

  const ratio = card.width / card.height;
  const forward = memorecardForward({
    reviewMode,
    isLastCardOfTheme: pos.card === theme.cards.length - 1,
    isLastTheme: pos.theme === seq.length - 1,
  });
  const nextLabel = forward === "proximo-tema" ? "Próximo tema" : "Próximo";
  const saving = reviewState.status === "saving";

  return (
    <div
      className={
        reviewMode ? "mx-auto grid w-full max-w-3xl gap-6" : "grid gap-6 md:grid-cols-[260px_minmax(0,1fr)] md:items-start"
      }
    >
      {/* ── Theme list: sticky column on desktop, a collapsible panel on a phone (not in review mode) ── */}
      {!reviewMode && (
        <aside className="hidden md:block md:sticky md:top-24 md:max-h-[calc(100svh-7rem)] md:overflow-y-auto md:pr-1">
          {themeList}
        </aside>
      )}

      <div ref={viewerTop} className="min-w-0 scroll-mt-24">
        {/* "Próxima revisão" opens the next theme at the top of the page (Karina 2026-12-06, item 6). The viewer is
            remounted per theme in review mode (key in the route), so this runs once per theme opened. */}
        {reviewMode && <ScrollToTopOnMount />}
        {reviewMode && <ReviewModeBar className="mb-2" />}
        {/* Where am I: theme position in the specialty + theme title */}
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0" aria-live="polite">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground tabular-nums">
              {reviewMode
                ? `MemoreCards · ${specialty.name}`
                : done
                  ? "Especialidade concluída"
                  : `Tema ${pos.theme + 1} / ${seq.length}`}
            </p>
            <h2 className="mt-0.5 break-words text-lg font-semibold leading-snug text-foreground">
              {done ? specialty.name : theme.title}
            </h2>
          </div>
          {!reviewMode && (
          <button
            type="button"
            onClick={() => setListOpen((o) => !o)}
            aria-expanded={listOpen}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium text-foreground transition-colors hover:bg-surface-2 md:hidden"
          >
            {listOpen ? <X size={16} /> : <List size={16} />}
            Temas
          </button>
          )}
        </div>

        {listOpen && !reviewMode && (
          <div className="mb-4 rounded-xl border border-border bg-surface-1 p-2 md:hidden">{themeList}</div>
        )}

        {reviewMode && reviewState.status === "done" ? (
          <ReviewDonePanel
            kind="memorecard"
            state={reviewState}
            reopen={{ href: `/app/memorecards/${specialty.slug}?tema=${theme.slug}`, label: "Ver os cards deste tema" }}
          />
        ) : done ? (
          <FinishedPanel specialtyName={specialty.name} onRestart={restart} />
        ) : (
          <>
            {/* The card: whole, at its own proportions. Width = what fits the screen
                height at this ratio, capped at the column — so a phone uses its full
                width and a desktop shows a comfortable, centred card. */}
            <div
              // Review mode adds the "Modo revisão" bar above the title: reserve its height too, so the card
              // AND its controls (with "Concluir revisão") still fit the first screen.
              className={
                reviewMode
                  ? "mx-auto [--mc-chrome:250px] md:[--mc-chrome:470px]"
                  : "mx-auto [--mc-chrome:200px] md:[--mc-chrome:420px]"
              }
              style={{
                width: `min(100%, max(240px, calc((100svh - var(--mc-chrome)) * ${ratio.toFixed(4)})))`,
              }}
            >
              <div
                className="relative overflow-hidden rounded-[var(--radius)] bg-surface-1 shadow-sm ring-1 ring-[var(--surface-2)] select-none"
                style={{ aspectRatio: `${card.width} / ${card.height}`, touchAction: "pan-y" }}
                onTouchStart={onTouchStart}
                onTouchEnd={onTouchEnd}
                onClick={() => setFullscreen(true)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- CDN image at intrinsic size; next/image adds nothing here */}
                <img
                  key={card.url}
                  src={card.url}
                  width={card.width}
                  height={card.height}
                  alt={`MemoreCard ${pos.card + 1} de ${theme.cards.length} — ${theme.title}`}
                  draggable={false}
                  decoding="async"
                  className="mc-fade absolute inset-0 h-full w-full cursor-zoom-in object-contain"
                />
                <button
                  ref={expandBtn}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFullscreen(true);
                  }}
                  aria-label="Ver em tela cheia"
                  title="Tela cheia (F)"
                  className="absolute right-2 top-2 flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-mc-stage/70 px-3 text-sm font-medium text-mc-stage-fg backdrop-blur-sm transition-colors hover:bg-mc-stage/85"
                >
                  <Maximize2 size={18} />
                  <span className="hidden md:inline">Tela cheia</span>
                </button>
              </div>
            </div>

            {/* ← anterior | 3 / 7 | próximo → */}
            <div className="mx-auto mt-4 flex max-w-md items-center justify-between gap-3">
              <button
                type="button"
                onClick={goPrev}
                disabled={pos.theme === 0 && pos.card === 0}
                className="flex min-h-11 min-w-11 items-center gap-1 rounded-lg border border-border px-3 text-sm font-medium text-foreground transition-colors hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronLeft size={18} />
                <span className="hidden sm:inline">Anterior</span>
              </button>
              <p className="text-sm font-semibold tabular-nums text-foreground" aria-live="polite">
                {pos.card + 1} / {theme.cards.length}
              </p>
              {forward === "concluir-revisao" ? (
                // Review mode, last card: the ONLY control that records the review. Label visible on a phone too.
                <button
                  type="button"
                  onClick={concludeReview}
                  disabled={saving}
                  className="flex min-h-11 items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-60"
                >
                  {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                  {REVIEW_LABELS.conclude}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={goNext}
                  className="flex min-h-11 min-w-11 items-center gap-1 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90"
                >
                  <span className="hidden sm:inline">{nextLabel}</span>
                  <ChevronRight size={18} />
                </button>
              )}
            </div>
            {reviewMode && reviewState.status === "error" && (
              <p role="alert" className="mt-2 text-center text-xs text-red-600 dark:text-red-400">
                Não foi possível registrar a revisão. Tente de novo.
              </p>
            )}
          </>
        )}
      </div>

      {fullscreen && !done && !reviewDone && (
        <MemorecardsFullscreen
          card={card}
          alt={`MemoreCard ${pos.card + 1} de ${theme.cards.length} — ${theme.title}`}
          themeTitle={theme.title}
          themeLabel={reviewMode ? REVIEW_LABELS.mode : `Tema ${pos.theme + 1} / ${seq.length}`}
          counter={`${pos.card + 1} / ${theme.cards.length}`}
          nextLabel={nextLabel}
          finish={forward === "concluir-revisao" ? { label: REVIEW_LABELS.conclude, onClick: concludeReview } : null}
          canPrev={!(pos.theme === 0 && pos.card === 0)}
          onPrev={goPrev}
          onNext={goNext}
          onClose={closeFullscreen}
        />
      )}
    </div>
  );
}

function FinishedPanel({ specialtyName, onRestart }: { specialtyName: string; onRestart: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-[var(--radius)] bg-surface-1 px-6 py-12 text-center ring-1 ring-[var(--surface-2)]">
      <CheckCircle2 size={44} strokeWidth={1.6} className="text-brand" aria-hidden="true" />
      <h2 className="text-lg font-semibold text-foreground">
        Você concluiu os MemoreCards de {specialtyName}.
      </h2>
      <div className="flex w-full max-w-xs flex-col gap-2.5">
        <button
          type="button"
          onClick={onRestart}
          className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90"
        >
          <RotateCcw size={16} />
          Rever a especialidade
        </button>
        <Link
          href="/app/memorecards"
          className="flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:bg-surface-2"
        >
          Escolher outra especialidade
        </Link>
      </div>
    </div>
  );
}
