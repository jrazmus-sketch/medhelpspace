"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { usePreviewMode } from "@/providers/preview-mode-provider";
import Link from "next/link";
import { Headphones } from "lucide-react";
import { recordFlashcardAttempt } from "@/actions/flashcard-attempts";
import { updateFlashcardSM2 } from "@/actions/flashcard-sm2";
import { safe } from "@/lib/sanitize";
import { answerPlan, gradeCard, type CardSchedule, type FlashcardRating } from "@/lib/review/flashcard-anki";
import { progressText, RECOVERY_LABEL, sessionProgress } from "@/lib/review/flashcard-progress";
import { RatingButtons } from "./rating-buttons";
import { EditableText } from "@/components/admin/editable-text";
import { SiteText } from "@/components/landing/site-text";
import { PlanDoneBox, PlanSessionBar } from "./plan-session";
import { PLAN_LABELS, planTargetReached } from "@/lib/study-plan/plan-context";

export interface FlashCard {
  id: number;
  text: string;
  answer: string;
  image_url: string | null;
  tip: string | null;
}

export interface CardGroup {
  position: number;
  label: string | null;
  cards: FlashCard[];
}

type Result = "correct" | "incorrect";
type Phase = "play" | "group-done" | "deck-done";

interface Props {
  groups: CardGroup[];
  pageId: number;
  dueTodayCount?: number;
  totalCards?: number;
  /** Cards already well spaced (interval ≥ 21 days — the Relatório's "Dominados"). */
  masteredCount?: number;
  /** Each card's stored schedule (review_schedule), for the interval shown above each button. */
  schedules?: Record<number, CardSchedule>;
  /** Today's Brazilian day (YYYY-MM-DD), from the server — the day the schedule is counted from. */
  today: string;
  /** Back-to-category-grid link. Null for single-category decks (no grid). */
  gridHref?: string | null;
  /** Next category within the same deck (null on the last/only category). */
  nextCategoryHref?: string | null;
  nextCategoryName?: string | null;
  nextDeckHref: string | null;
  nextDeckTitle: string | null;
  specialtyHref: string;
  specialtyName: string;
  /** Passive nudge to this specialty's audiocards page on the deck-done summary. Null = none. */
  audiocardsHref?: string | null;
  /**
   * Opened from Meu Plano (`?plano=N`, Karina 2026-12-09): N cards of this group were scheduled for today. The cards
   * answered for the first time in this visit are counted with the plan's own rule (the first answer of a card —
   * the "De novo" repeat never counts); at N the player offers "Concluir e voltar ao Meu Plano", and studying on is
   * a separate choice. The four buttons, the intervals and the history are untouched. Absent → as before.
   */
  planVisit?: { target: number } | null;
}

export function FlashcardPlayer({
  groups,
  pageId,
  dueTodayCount,
  totalCards,
  masteredCount = 0,
  schedules = {},
  today,
  gridHref = null,
  nextCategoryHref = null,
  nextCategoryName = null,
  nextDeckHref,
  nextDeckTitle,
  specialtyHref,
  specialtyName,
  audiocardsHref = null,
  planVisit = null,
}: Props) {
  const [sessionId] = useState(() => crypto.randomUUID());
  const preview = usePreviewMode();
  const [groupIdx, setGroupIdx] = useState(0);
  const [cardIdx, setCardIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [results, setResults] = useState<Record<number, Result>>({});
  const [phase, setPhase] = useState<Phase>("play");
  // When set, retry mode: only show cards with IDs in this set (flattened into one group)
  const [retryIds, setRetryIds] = useState<Set<number> | null>(null);
  // Each card's schedule, kept in step with what the server writes (same pure function), so the
  // interval above each button stays right after the card is answered in this session.
  const [sched, setSched] = useState<Record<number, CardSchedule>>(schedules);
  // "De novo" puts the card back at the end of the current group (Anki-style relearning). The repeat
  // is practice: it records no attempt and never moves the schedule forward (lib/review/flashcard-anki.ts).
  // `at` = the queue position being answered when the card was sent back; it only feeds the counters
  // (lib/review/flashcard-progress.ts), which keep the number of ORIGINAL cards fixed.
  const [relearn, setRelearn] = useState<{ id: number; at: number }[]>([]);
  // Writes go out one after the other, so a quick repeat after "De novo" is always graded on the
  // state the first answer left (never on the stale one).
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback((fn: () => Promise<unknown>) => {
    // Content preview: the cards play as on the real page; no attempt or schedule write is sent.
    if (preview) return;
    writes.current = writes.current.then(fn).catch(() => undefined);
  }, [preview]);
  // Meu Plano visit: cards answered (first answer) in this visit, and whether the student chose to go on.
  const [planSeen, setPlanSeen] = useState<Set<number>>(() => new Set());
  const [planContinued, setPlanContinued] = useState(false);
  const planAvailable = groups.reduce((n, g) => n + g.cards.length, 0);
  const planGoal = planVisit ? Math.min(planVisit.target, planAvailable) : 0;
  const planReached = planVisit != null && planTargetReached(planSeen.size, planVisit.target, planAvailable);
  const planProgress = planVisit
    ? `${Math.min(planSeen.size, planGoal)} de ${planGoal} ${planGoal === 1 ? "cartão programado" : "cartões programados"}`
    : null;
  // Going back to the plan waits for the ratings still being written.
  const waitForWrites = useCallback(() => writes.current, []);

  // In retry mode, present all incorrect cards as a single flat group
  const activeDeck = useMemo<CardGroup[]>(() => {
    if (!retryIds) return groups;
    const wrongCards = groups.flatMap((g) => g.cards).filter((c) => retryIds.has(c.id));
    return [{ position: -1, label: `Refazendo ${retryIds.size} erradas`, cards: wrongCards }];
  }, [groups, retryIds]);

  const group = activeDeck[groupIdx];
  const queue = useMemo<FlashCard[]>(() => {
    if (!group) return [];
    if (relearn.length === 0) return group.cards;
    const byId = new Map(group.cards.map((c) => [c.id, c]));
    return [...group.cards, ...relearn.map((r) => byId.get(r.id)).filter((c): c is FlashCard => !!c)];
  }, [group, relearn]);
  const card = queue[cardIdx];
  const isRepeat = !!group && cardIdx >= group.cards.length;
  const isLastGroup = groupIdx === activeDeck.length - 1;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCardIdx(0);
     
    setFlipped(false);

    setRelearn([]);
  }, [groupIdx]);

  useEffect(() => {
    if (retryIds !== null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGroupIdx(0);
       
      setCardIdx(0);
       
      setFlipped(false);
       
      setPhase("play");

      setRelearn([]);
    }
  }, [retryIds]);

  const handleAnswer = useCallback(
    (rating: FlashcardRating) => {
      if (!card || !flipped || phase !== "play") return;
      // answerPlan (lib/review/flashcard-anki.ts): the FIRST answer of a card is the one that counts — stats,
      // "Refazer as erradas", the flashcard_attempts row, Meu Plano's "cards seen". The repeat after "De novo"
      // is practice: no second attempt, nothing added to the summary (Karina 2026-12-06, item 1.2).
      const plan = answerPlan({ isRepeat, rating });
      if (plan.countInSummary) setResults((prev) => ({ ...prev, [card.id]: plan.result }));
      if (plan.recordAttempt) enqueue(() => recordFlashcardAttempt(card.id, rating, sessionId));
      if (planVisit && plan.recordAttempt) {
        setPlanSeen((prev) => (prev.has(card.id) ? prev : new Set(prev).add(card.id)));
      }
      // The server decides with the same rule; on a repeat it never moves the 1-day schedule "De novo" set
      // (it only marks a lapsed card as recovered, same date).
      enqueue(() => updateFlashcardSM2(card.id, rating));
      setSched((prev) => ({ ...prev, [card.id]: gradeCard(prev[card.id] ?? null, rating, today).next }));
      const nextLen = queue.length + (plan.requeue ? 1 : 0);
      if (plan.requeue) setRelearn((prev) => [...prev, { id: card.id, at: cardIdx }]);
      if (cardIdx + 1 >= nextLen) {
        setPhase(isLastGroup ? "deck-done" : "group-done");
      } else {
        setCardIdx((i) => i + 1);
        setFlipped(false);
      }
    },
    [card, flipped, isRepeat, isLastGroup, phase, sessionId, today, queue.length, cardIdx, enqueue, planVisit],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (phase !== "play") return;
      if (e.code === "Space") {
        e.preventDefault();
        if (!flipped) setFlipped(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flipped, phase, handleAnswer]);

  // ── Helpers ──────────────────────────────────────────────────────────────────

  function goToGroup(i: number) {
    setGroupIdx(i);
    setRetryIds(null);
    setPhase("play");
  }

  function handleNextGroup() {
    setGroupIdx((i) => i + 1);
    setRetryIds(null);
    setPhase("play");
  }

  function handleRestartGroup() {
    setResults((prev) => {
      const next = { ...prev };
      group.cards.forEach((c) => delete next[c.id]);
      return next;
    });
    setCardIdx(0);
    setFlipped(false);
    setPhase("play");
    setRetryIds(null);
    setRelearn([]);
  }

  function handleRetryDeck() {
    const wrong = new Set(
      groups.flatMap((g) => g.cards)
        .filter((c) => results[c.id] === "incorrect")
        .map((c) => c.id),
    );
    setRetryIds(wrong);
  }

  function handleRestartDeck() {
    setResults({});
    setGroupIdx(0);
    setCardIdx(0);
    setFlipped(false);
    setRetryIds(null);
    setRelearn([]);
    setPhase("play");
  }

  // ── Deck-done summary ─────────────────────────────────────────────────────────
  if (phase === "deck-done") {
    const allCards = groups.flatMap((g) => g.cards);
    const answered = allCards.filter((c) => c.id in results);
    const totalCorrect = answered.filter((c) => results[c.id] === "correct").length;
    const totalWrong = answered.filter((c) => results[c.id] === "incorrect").length;
    const pct = answered.length > 0 ? Math.round((totalCorrect / answered.length) * 100) : 0;

    return (
      <div className="space-y-6 max-w-xl">
        <div className="rounded-xl border border-border bg-surface-1 p-6 text-center space-y-3">
          <div className="text-4xl font-bold tabular-nums text-brand">
            {totalCorrect}
            <span className="text-xl font-normal text-muted-foreground">/{answered.length}</span>
          </div>
          <div className="text-sm text-muted-foreground">acertou ({pct}%)</div>
          <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
            <div
              className="h-full rounded-full bg-brand transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* Per-group breakdown */}
        {groups.length > 1 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Por grupo
            </p>
            {groups.map((g) => {
              const gc = g.cards.filter((c) => results[c.id] === "correct").length;
              const gt = g.cards.filter((c) => c.id in results).length;
              const gpct = gt > 0 ? Math.round((gc / gt) * 100) : 0;
              return (
                <div key={g.position} className="flex items-center gap-3 text-sm">
                  <span className="w-36 truncate text-muted-foreground text-xs">
                    {g.label ?? `Grupo ${g.position}`}
                  </span>
                  <div className="flex-1 h-1.5 rounded-full bg-surface-2 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-brand"
                      style={{ width: `${gpct}%` }}
                    />
                  </div>
                  <span className="tabular-nums text-xs text-muted-foreground w-12 text-right">
                    {gc}/{gt}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Meu Plano visit: the way back to the plan comes first (Karina 2026-12-09). */}
        {planVisit && (
          <PlanDoneBox
            message={
              planReached
                ? "Atividade do Meu Plano concluída: os cartões programados foram respondidos e registrados."
                : `Você respondeu ${planSeen.size} de ${planGoal} cartões programados. O que faltar continua no Meu Plano.`
            }
            beforeLeave={waitForWrites}
          />
        )}

        <div className="space-y-3">
          {/* Primary: continue forward. In a multi-category deck the forward
              action is the next category (falling back to the next deck on the
              last one); the secondary action returns to the category grid. */}
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {nextCategoryHref ? (
              <Link
                href={nextCategoryHref}
                className="rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5"
              >
                <span className="truncate">
                  Próximo tema{nextCategoryName ? `: ${nextCategoryName}` : ""}
                </span>
                <span aria-hidden>→</span>
              </Link>
            ) : nextDeckHref ? (
              <Link
                href={nextDeckHref}
                className="rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5"
              >
                <span className="truncate">
                  Próximo deck{nextDeckTitle ? `: ${nextDeckTitle}` : ""}
                </span>
                <span aria-hidden>→</span>
              </Link>
            ) : null}
            {gridHref ? (
              <Link
                href={gridHref}
                className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center"
              >
                ← Voltar aos temas
              </Link>
            ) : (
              <Link
                href={specialtyHref}
                className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center"
              >
                ← Voltar para {specialtyName}
              </Link>
            )}
          </div>

          {/* Secondary: redo this deck */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground pt-1">
            {totalWrong > 0 && (
              <button
                onClick={handleRetryDeck}
                className="hover:text-brand underline-offset-4 hover:underline transition-colors"
              >
                Refazer as erradas ({totalWrong})
              </button>
            )}
            <button
              onClick={handleRestartDeck}
              className="hover:text-brand underline-offset-4 hover:underline transition-colors"
            >
              Recomeçar do zero
            </button>
            <Link
              href={`/app/revisao/sessao?page=${pageId}`}
              className="hover:text-brand underline-offset-4 hover:underline transition-colors"
            >
              Revisar com repetição espaçada
            </Link>
          </div>
        </div>

        {/* Passive AudioCards nudge — optional aid, reached AROUND the flashcard
            loop. Not a review item, not the thing that "finishes" the deck. */}
        {audiocardsHref && (
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
                <Headphones size={18} strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground">
                  <SiteText k="audiocards.nudge.title" fallback="Fixe ouvindo" />
                </p>
                <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                  <SiteText
                    k="audiocards.nudge.body"
                    fallback="Os mesmos cartões em áudio, para revisar de novo — no trânsito, na academia, sem olhar a tela."
                  />
                </p>
              </div>
            </div>
            <Link
              href={audiocardsHref}
              className="mt-3 flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 px-4 text-xs font-semibold text-brand transition-colors hover:bg-brand/10"
            >
              Ouvir AudioCards de {specialtyName}
              <span aria-hidden>→</span>
            </Link>
          </div>
        )}
      </div>
    );
  }

  // ── Group-done summary ────────────────────────────────────────────────────────
  if (phase === "group-done") {
    const gc = group.cards.filter((c) => results[c.id] === "correct").length;
    const gw = group.cards.filter((c) => results[c.id] === "incorrect").length;
    const gpct = Math.round((gc / group.cards.length) * 100);

    return (
      <div className="space-y-6 max-w-xl">
        <GroupTabs groups={groups} activeIdx={groupIdx} results={results} onSelect={goToGroup} />

        <div className="rounded-xl border border-border bg-surface-1 p-6 text-center space-y-3">
          <div className="text-4xl font-bold tabular-nums text-brand">
            {gc}
            <span className="text-xl font-normal text-muted-foreground">/{group.cards.length}</span>
          </div>
          <div className="text-sm text-muted-foreground">acertou ({gpct}%)</div>
          <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
            <div className="h-full rounded-full bg-brand" style={{ width: `${gpct}%` }} />
          </div>
        </div>

        <div className="flex flex-wrap gap-3">
          {gw > 0 && (
            <button
              onClick={() => {
                const wrong = new Set(
                  group.cards.filter((c) => results[c.id] === "incorrect").map((c) => c.id),
                );
                setRetryIds(wrong);
              }}
              className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
            >
              Refazer as erradas ({gw})
            </button>
          )}
          <button
            onClick={handleNextGroup}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
          >
            Próximo grupo →
          </button>
          <button
            onClick={handleRestartGroup}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:text-foreground hover:border-brand/40 transition-colors"
          >
            Recomeçar grupo
          </button>
        </div>
      </div>
    );
  }

  // ── Meu Plano: the scheduled cards are done ───────────────────────────────────
  // Shown once, right after the last scheduled card; "Continuar estudando" returns to the group where it was.
  if (planVisit && planReached && !planContinued && phase === "play") {
    const answeredHere = [...planSeen];
    const correctHere = answeredHere.filter((id) => results[id] === "correct").length;
    return (
      <div className="space-y-5 max-w-xl">
        <PlanSessionBar progress={planProgress} beforeLeave={waitForWrites} />
        <div className="rounded-xl border border-border bg-surface-1 p-6 text-center space-y-1">
          <div className="text-4xl font-bold tabular-nums text-brand">
            {correctHere}
            <span className="text-xl font-normal text-muted-foreground">/{answeredHere.length}</span>
          </div>
          <div className="text-sm text-muted-foreground">acertos nos cartões programados</div>
        </div>
        <PlanDoneBox
          message="Atividade do Meu Plano concluída: os cartões programados para hoje foram respondidos e registrados."
          beforeLeave={waitForWrites}
          continueLabel={PLAN_LABELS.continueCards}
          onContinue={() => setPlanContinued(true)}
        />
      </div>
    );
  }

  // ── Card view ─────────────────────────────────────────────────────────────────
  if (!card) return null;

  // Counters: the total of ORIGINAL cards of the group stays fixed (a "De novo" card never grows it); the cards
  // sent back are shown apart as "De novo — revendo · Repetição k de n".
  const progress = sessionProgress(group.cards.length, cardIdx, relearn.map((r) => r.at));
  const totalAnswered = Object.keys(results).length;
  const totalCorrect = Object.values(results).filter((r) => r === "correct").length;

  return (
    <div className="space-y-5 max-w-xl">
      {planVisit && <PlanSessionBar progress={planProgress} beforeLeave={waitForWrites} />}
      {/* Back to the category grid (multi-category decks only) */}
      {gridHref && (
        <Link
          href={gridHref}
          className="-my-1 inline-flex items-center gap-1 py-1.5 text-xs text-muted-foreground hover:text-brand transition-colors"
        >
          ← Voltar aos temas
        </Link>
      )}

      {/* SM-2 due-today header */}
      {dueTodayCount != null && totalCards != null && totalCards > 0 && !retryIds && (
        <div className="flex items-center justify-between text-xs px-3 py-2 rounded-md bg-surface-1 border border-border">
          <span className="text-muted-foreground">
            <span className="font-semibold text-brand tabular-nums">{dueTodayCount}</span>
            {" "}para revisar hoje
            {/* "Dominadas" = interval of 21 days or more (same as the Relatório) — a card answered
                today is scheduled, not mastered (Karina 2026-12-03, no premature "dominado"). */}
            {masteredCount > 0 && (
              <span className="opacity-60"> · {masteredCount} {masteredCount === 1 ? "dominada" : "dominadas"}</span>
            )}
          </span>
          <span className="text-muted-foreground/70 font-mono text-[10px]">
            SM-2
          </span>
        </div>
      )}

      <GroupTabs groups={groups} activeIdx={groupIdx} results={results} onSelect={goToGroup} />

      {/* Progress */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            {progress.recovering
              ? <span className="text-brand-text font-medium mr-1">{RECOVERY_LABEL} ·</span>
              : retryIds
                ? <span className="text-brand font-medium mr-1">Refazendo erradas —</span>
                : null}
            {progressText(progress, "Card")}
            {!retryIds && group.label && (
              <span className="ml-1.5 opacity-60">· {group.label}</span>
            )}
          </span>
          <span>{totalCorrect}/{totalAnswered} acertos</span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-surface-2 overflow-hidden">
          <div
            className="h-full rounded-full bg-brand transition-all duration-300"
            style={{ width: `${progress.barPercent}%` }}
          />
        </div>
      </div>

      {/* Flip card — CSS 3D transform */}
      <div style={{ perspective: "1200px" }}>
        <div
          key={card.id}
          className="relative w-full rounded-xl"
          style={{
            minHeight: "13rem",
            transformStyle: "preserve-3d",
            transition: "transform 0.45s cubic-bezier(0.4, 0, 0.2, 1)",
            transform: flipped ? "rotateY(180deg)" : "rotateY(0deg)",
          }}
          onClick={() => { if (!flipped) setFlipped(true); }}
        >
          {/* Front face */}
          <div
            className="absolute inset-0 rounded-xl border border-border bg-surface-1 p-6 flex flex-col items-center justify-center text-center gap-3 cursor-pointer hover:border-brand/40 hover:bg-surface-2 transition-colors"
            style={{ backfaceVisibility: "hidden" }}
          >
            {card.image_url && (
              <div className="w-full rounded overflow-hidden border border-border">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={card.image_url}
                  alt=""
                  className="w-full max-h-40 object-contain bg-white dark:bg-neutral-100"
                />
              </div>
            )}
            <EditableText
              variant="rich"
              table="flashcard_items"
              id={card.id}
              field="text"
              askChangeKind
              className="text-foreground [&_p]:mb-2 [&_strong]:font-semibold"
              html={safe(card.text)}
              editHtml={card.text}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Clique para ver · <kbd className="font-sans">Espaço</kbd>
            </p>
          </div>

          {/* Back face */}
          <div
            className="absolute inset-0 rounded-xl border border-brand/30 bg-surface-1 p-6 flex flex-col items-center justify-center text-center gap-3 overflow-y-auto"
            style={{ backfaceVisibility: "hidden", transform: "rotateY(180deg)" }}
          >
            <EditableText
              variant="rich"
              table="flashcard_items"
              id={card.id}
              field="answer"
              askChangeKind
              className="text-foreground [&_p]:mb-2 [&_strong]:font-semibold"
              html={safe(card.answer)}
              editHtml={card.answer}
            />
            {card.tip && (
              <p className="text-xs text-muted-foreground border-t border-border pt-2 mt-1 italic w-full text-center">
                {card.tip}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Self-assessment — four buttons, next interval above each (Karina 2026-12-03) */}
      {flipped && (
        <RatingButtons
          key={`${card.id}-${cardIdx}`}
          schedule={sched[card.id] ?? null}
          today={today}
          enabled={flipped && phase === "play"}
          onRate={handleAnswer}
        />
      )}
    </div>
  );
}

// ── Group tab bar ──────────────────────────────────────────────────────────────

function GroupTabs({
  groups,
  activeIdx,
  results,
  onSelect,
}: {
  groups: CardGroup[];
  activeIdx: number;
  results: Record<number, Result>;
  onSelect: (i: number) => void;
}) {
  if (groups.length <= 1) return null;

  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
      {groups.map((g, i) => {
        const done = g.cards.every((c) => c.id in results);
        const correct = g.cards.filter((c) => results[c.id] === "correct").length;
        const pct = done ? Math.round((correct / g.cards.length) * 100) : null;
        const active = i === activeIdx;

        return (
          <button
            key={g.position}
            onClick={() => onSelect(i)}
            className={[
              "shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap",
              active
                ? "bg-brand text-brand-fg"
                : "bg-surface-2 text-muted-foreground hover:text-foreground hover:bg-surface-3",
            ].join(" ")}
          >
            {g.label ?? `Grupo ${g.position}`}
            {pct !== null && (
              <span className="ml-1.5 opacity-75">{pct}%</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
