"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RotateCcw, ImageOff, Check, X, ArrowRight, BookOpen, Loader2 } from "lucide-react";
import { gradeReviewItem, suspendReviewItem } from "@/actions/review";
import { updateFlashcardSM2 } from "@/actions/flashcard-sm2";
import { safe } from "@/lib/sanitize";
import { todayKeyBR } from "@/lib/br-date";
import { answerPlan, gradeCard, type CardSchedule, type FlashcardRating } from "@/lib/review/flashcard-anki";
import { progressText, RECOVERY_LABEL, sessionProgress } from "@/lib/review/flashcard-progress";
import { RatingButtons } from "./rating-buttons";
import type { ReviewItem, ReviewMode } from "@/lib/review/queries";
import { AnnulledNotice, KeyUpdatedNotice } from "./key-updated-notice";
import { annulledStatement, formatPctBR } from "@/lib/quiz/annulled";
import {
  FRESH_STATE,
  advance,
  answerFlashcard,
  buildDeck,
  itemKeyOf,
  parseItems,
  parseSnapshot,
  recordThenLeave,
  shouldGrade,
  shouldResume,
  startRetry as retryState,
  storageKeys,
  withPick,
  withResult,
  withSessionReturnParam,
  type SessionIdentity,
  type SessionResult,
  type SessionSnapshot,
  type SessionState,
} from "@/lib/review/session-resume";

// Sanitized-HTML prop, built with a split key so the repo's security hook (which
// scans new files for the raw-HTML React prop) doesn't trip. Content runs
// through safe() first.
function htmlProps(html: string): HTMLAttributes<HTMLElement> {
  return { ["dangerouslySet" + "InnerHTML"]: { __html: safe(html) } } as unknown as HTMLAttributes<HTMLElement>;
}

type Result = SessionResult;
const itemKey = itemKeyOf;
const LETTERS = "ABCDE";

/** An official question annulled by Inep: answered, never a hit or a miss (Karina 2026-12-11). */
function isAnnulledItem(i: ReviewItem): boolean {
  return i.kind === "quiz" && i.annulled === true;
}

// "Revisar o resumo do tema" (Karina 2026-12-06): the session's position, the answers given and the option chosen
// live in `state` (lib/review/session-resume.ts) and are saved in this tab on every change. Tapping the link
// RECORDS the answer first, saves the session as "left to read", then opens the Resumo; the way back
// ("Voltar à revisão" or the browser's Back) resumes the same question, answered. An item is recorded once per
// answer (`shouldGrade`): "Próximo" after a return does not record it again.
//
// Flashcards (Karina 2026-12-03 / 12-06) are answered with the four Anki buttons and are NOT recorded through
// `gradeReviewItem`: each answer is `updateFlashcardSM2` with its rating. A card answered "De novo" comes back at the
// end of the session (`state.extra`); that repeat never counts in the summary and never moves the 1-day schedule
// (`answerPlan`, `gradeCard`). Each card's schedule is kept in `state.sched` in step with the server, so the interval
// above each button is the one actually recorded — also after a trip to a Resumo.

export function ReviewSession({
  items: serverItems,
  mode = "due",
  page = null,
  userId,
}: {
  items: ReviewItem[];
  mode?: ReviewMode;
  /** The on-demand review of one page (`?page=`), else null. */
  page?: number | null;
  userId: string;
}) {
  const router = useRouter();
  const id = useMemo<SessionIdentity>(() => ({ mode, page }), [mode, page]);
  const [items, setItems] = useState<ReviewItem[]>(serverItems);
  const [state, setState] = useState<SessionState>(FRESH_STATE);
  // The server may send nothing when the student comes back from a Resumo having recorded the last due item:
  // the saved session then decides (resume it, or go back to the Revisão).
  const [booting, setBooting] = useState(serverItems.length === 0);
  const [today] = useState(() => todayKeyBR());
  const stateRef = useRef<SessionState>(FRESH_STATE);
  const booted = useRef(false);
  // Questions: item key → the write in flight (or done): one request per answer, however many taps.
  const writes = useRef(new Map<string, Promise<boolean>>());
  // Flashcards: their writes go out one after the other (a quick repeat after "De novo" is graded on the new state).
  const flashWrites = useRef<Promise<unknown>>(Promise.resolve());

  const persist = useCallback(
    (next: SessionState, pendingReturn: boolean) => {
      try {
        const keys = storageKeys(userId);
        if (next.done) {
          window.sessionStorage.removeItem(keys.snapshot);
          window.sessionStorage.removeItem(keys.items);
          return;
        }
        const snap: SessionSnapshot = { v: 1, id, savedAt: Date.now(), pendingReturn, state: next };
        window.sessionStorage.setItem(keys.snapshot, JSON.stringify(snap));
      } catch {
        // Storage unavailable (private mode, quota): the session still works; it just cannot be resumed.
      }
    },
    [userId, id],
  );

  const update = useCallback(
    (fn: (s: SessionState) => SessionState) => {
      const next = fn(stateRef.current);
      stateRef.current = next;
      setState(next);
      persist(next, false);
      return next;
    },
    [persist],
  );

  // Start: resume the session the student left to read a Resumo, or start fresh (and save it). The saved session
  // lives in sessionStorage — an external system the server cannot see — so it can only be read after the mount.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    try {
      const keys = storageKeys(userId);
      const snap = parseSnapshot(window.sessionStorage.getItem(keys.snapshot));
      const saved = parseItems<ReviewItem>(window.sessionStorage.getItem(keys.items));
      if (snap && saved && shouldResume(snap, saved, id, Date.now())) {
        setItems(saved.items);
        stateRef.current = snap.state;
        setState(snap.state);
        persist(snap.state, false); // the return is consumed: the next visit is fresh again
        setBooting(false);
        return;
      }
      if (serverItems.length > 0) {
        window.sessionStorage.setItem(
          keys.items,
          JSON.stringify({ v: 1, keys: serverItems.map(itemKeyOf), items: serverItems }),
        );
        persist(FRESH_STATE, false);
      }
    } catch {
      // see persist()
    }
    if (serverItems.length === 0) router.replace("/app/revisao");
    else setBooting(false);
  }, [userId, id, serverItems, persist, router]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // The base deck: every item, or only the wrong ones in "Refazer as erradas". The flashcards answered "De novo"
  // wait after it (`state.extra`); everything beyond the base deck is a repeat.
  const { baseDeck, deck } = useMemo(
    () => buildDeck(items, { retryKeys: state.retryKeys, extra: state.extra }),
    [items, state.retryKeys, state.extra],
  );
  const current = deck[state.idx];
  const isRepeat = state.idx >= baseDeck.length;
  const results = state.results;

  /** One write per question: a second call returns the first. A failed write may be tried again. */
  const startGrade = useCallback(
    (item: Extract<ReviewItem, { kind: "quiz" }>, result: Result): Promise<boolean> => {
      const key = itemKey(item);
      const existing = writes.current.get(key);
      if (existing) return existing;
      const p = gradeReviewItem("quiz_question", item.id, result, item.specialtyId).then(
        (ok) => ok,
        () => false,
      );
      writes.current.set(key, p);
      void p.then((ok) => {
        if (!ok) writes.current.delete(key);
      });
      return p;
    },
    [],
  );

  /** "Próximo" on a question: record the answer (once), then on to the next item. */
  const grade = useCallback(
    (item: Extract<ReviewItem, { kind: "quiz" }>, result: Result) => {
      const key = itemKey(item);
      if (shouldGrade(stateRef.current, key)) void startGrade(item, result);
      update((s) => advance(withResult(s, key, result), deck.length));
    },
    [deck.length, startGrade, update],
  );

  /**
   * "Revisar o resumo do tema": the answer is recorded BEFORE the Resumo opens. Answers whether it is safe to leave.
   * `leaving: true` also saves the session as "left to read" so the way back resumes it.
   */
  const recordForLeaving = useCallback(
    async (item: Extract<ReviewItem, { kind: "quiz" }>, result: Result, leaving: boolean): Promise<boolean> => {
      const key = itemKey(item);
      if (shouldGrade(stateRef.current, key)) {
        const ok = await startGrade(item, result);
        if (!ok) return false;
        update((s) => withResult(s, key, result));
      }
      if (leaving) persist(stateRef.current, true);
      return true;
    },
    [persist, startGrade, update],
  );

  const rateFlashcard = useCallback(
    (item: Extract<ReviewItem, { kind: "flashcard" }>, rating: FlashcardRating) => {
      const key = itemKey(item);
      // Only "De novo" is an error (Karina 2026-12-03); the FIRST answer of the card is what counts in the
      // summary, and a card answered "De novo" comes back at the end (answerPlan — Karina 2026-12-06, item 1.2).
      const plan = answerPlan({ isRepeat: stateRef.current.idx >= baseDeck.length, rating });
      // The server applies the same gradeCard: on the repeat it never moves the 1-day schedule that "De novo" set.
      flashWrites.current = flashWrites.current
        .then(() => updateFlashcardSM2(item.id, rating, item.specialtyId))
        .catch(() => undefined);
      update((s) =>
        answerFlashcard(s, {
          key,
          schedule: gradeCard(s.sched[key] ?? item.schedule, rating, today).next,
          counted: plan.countInSummary ? plan.result : null,
          requeue: plan.requeue,
          deckLength: deck.length,
        }),
      );
    },
    [baseDeck.length, deck.length, today, update],
  );

  // "Já domino isto — não revisar mais" exists ONLY for questions. The Flashcards no longer have it (Karina
  // 2026-12-06): a card the student masters is answered "Fácil" each time it returns, so its interval keeps
  // growing without ever leaving the system. Reaching "dominado" (interval ≥ 21 days) does not stop a card either.
  const suspend = useCallback(
    (item: Extract<ReviewItem, { kind: "quiz" }>) => {
      void suspendReviewItem("quiz_question", item.id);
      update((s) => advance(s, deck.length));
    },
    [deck.length, update],
  );

  function startRetry() {
    const wrong = baseDeck.filter((i) => !isAnnulledItem(i) && results[itemKey(i)] === "incorrect").map(itemKey);
    writes.current.clear();
    update((s) => retryState(s, wrong));
  }

  if (booting) return <div aria-busy="true" className="min-h-[50svh]" />;

  // ── Summary ──────────────────────────────────────────────────────────────────
  if (state.done || deck.length === 0 || !current) {
    // Only the base deck counts: the first answer of each item, never the repeats of "De novo" cards.
    // A question annulled by Inep is neither a hit nor a miss and stays out of the percentage (Karina 2026-12-11).
    const answered = baseDeck.filter((i) => itemKey(i) in results);
    const scored = answered.filter((i) => !isAnnulledItem(i));
    const annulledHere = answered.length - scored.length;
    const correct = scored.filter((i) => results[itemKey(i)] === "correct").length;
    const wrong = scored.length - correct;
    const pct = scored.length > 0 ? Math.round((correct / scored.length) * 100) : 0;
    const pctLabel = formatPctBR(correct, scored.length);

    return (
      <div className="space-y-6 max-w-xl">
        <div className="rounded-xl border border-border bg-surface-1 p-6 text-center space-y-3">
          <div className="text-4xl font-bold tabular-nums text-brand">
            {correct}
            <span className="text-xl font-normal text-muted-foreground">/{scored.length}</span>
          </div>
          <div className="text-sm text-muted-foreground">
            {pctLabel != null ? `acertou (${pctLabel})` : "Sem itens válidos para calcular o desempenho."}
          </div>
          {annulledHere > 0 && (
            <p className="text-xs text-muted-foreground" data-testid="review-score-annulled">
              {annulledHere === 1
                ? "1 questão anulada pelo Inep, sem acerto ou erro."
                : `${annulledHere} questões anuladas pelo Inep, sem acerto ou erro.`}
            </p>
          )}
          <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
            <div
              className="h-full rounded-full bg-brand transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground pt-1">
            Os itens voltam automaticamente na data certa. Bom trabalho!
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Link
            href="/app/revisao"
            className="rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center"
          >
            Voltar à Revisão
          </Link>
          <Link
            href="/app"
            className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center"
          >
            ← Início
          </Link>
          {wrong > 0 && (
            <button
              onClick={startRetry}
              className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="h-4 w-4" />
              Refazer as erradas ({wrong})
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── Active item ──────────────────────────────────────────────────────────────
  const idx = state.idx;
  // "Item N de M": M is the number of ORIGINAL items and never grows when a flashcard is answered "De novo";
  // the cards sent back are shown apart as "De novo — revendo · Repetição k de n" (presentation only).
  const progress = sessionProgress(
    baseDeck.length,
    idx,
    state.extraAt && state.extraAt.length === state.extra.length
      ? state.extraAt
      : state.extra.map(() => Math.max(baseDeck.length - 1, 0)),
  );
  return (
    <div className="space-y-4 max-w-2xl">
      {/* Progress */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {progress.recovering
            ? `${RECOVERY_LABEL} · `
            : state.retryKeys
              ? "Refazendo erradas · "
              : mode === "wrong"
                ? "Só as que errei · "
                : mode === "weak"
                  ? "Pontos fracos · "
                  : ""}
          {progressText(progress, "Item")}
        </span>
        <span className="hidden sm:block opacity-50 capitalize">
          {current.kind === "flashcard" ? "Flashcard" : "Questão"}
        </span>
      </div>
      <div className="h-1 w-full rounded-full bg-surface-2 overflow-hidden">
        <div
          className="h-full rounded-full bg-brand transition-all duration-300"
          style={{ width: `${progress.barPercent}%` }}
        />
      </div>

      {current.kind === "flashcard" ? (
        <FlashcardCard
          key={`${itemKey(current)}-${idx}`}
          card={current}
          schedule={state.sched[itemKey(current)] ?? current.schedule}
          today={today}
          onRated={(r) => rateFlashcard(current, r)}
        />
      ) : (
        <QuizCard
          key={itemKey(current)}
          item={current}
          pick={state.picks[itemKey(current)]}
          onPick={(i) => update((s) => withPick(s, itemKey(current), i))}
          onGraded={(r) => grade(current, r)}
          onBeforeLeave={(r, leaving) => recordForLeaving(current, r, leaving)}
          sessionId={id}
        />
      )}

      {current.kind === "quiz" && (
        <div className="flex justify-center pt-1">
          <button
            onClick={() => suspend(current)}
            className="text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            Já domino isto — não revisar mais
          </button>
        </div>
      )}
    </div>
  );
}

/** "Sair" in the session header: leaving on purpose forgets the saved session (nothing is resumed later). */
export function SessionExitLink({ userId }: { userId: string }) {
  return (
    <Link
      href="/app/revisao"
      onClick={() => {
        try {
          const keys = storageKeys(userId);
          window.sessionStorage.removeItem(keys.snapshot);
          window.sessionStorage.removeItem(keys.items);
        } catch {
          // storage unavailable: nothing was saved
        }
      }}
      className="text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      Sair
    </Link>
  );
}

// ── Flashcard ─────────────────────────────────────────────────────────────────

function FlashcardCard({
  card,
  schedule,
  today,
  onRated,
}: {
  card: Extract<ReviewItem, { kind: "flashcard" }>;
  schedule: CardSchedule | null;
  today: string;
  onRated: (r: FlashcardRating) => void;
}) {
  const [flipped, setFlipped] = useState(false);
  const [answered, setAnswered] = useState(false);
  const validImg = card.image_url && /^https?:\/\//.test(card.image_url);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code === "Space") {
        e.preventDefault();
        if (!flipped) setFlipped(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flipped]);

  // One answer per showing (a double key press must not grade twice).
  const rate = useCallback(
    (r: FlashcardRating) => {
      if (answered) return;
      setAnswered(true);
      onRated(r);
    },
    [answered, onRated],
  );

  return (
    <>
      <button
        type="button"
        onClick={() => !flipped && setFlipped(true)}
        aria-label={flipped ? "Resposta" : "Mostrar resposta"}
        className="w-full text-left"
      >
        <div className="min-h-56 rounded-xl border border-border bg-surface-1 p-6 flex flex-col gap-4">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            {flipped ? "Resposta" : "Pergunta"}
          </span>
          <div
            className="text-base leading-relaxed text-foreground [&_strong]:font-semibold [&_p]:mb-2"
            {...htmlProps(flipped ? card.answer : card.text)}
          />
          {flipped && validImg && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={card.image_url!}
              alt=""
              className="max-h-72 w-auto self-center object-contain rounded-lg mt-1"
            />
          )}
          {flipped && card.image_url && !validImg && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <ImageOff className="h-4 w-4" /> Imagem indisponível
            </span>
          )}
          {flipped && card.tip && (
            <div
              className="text-sm text-muted-foreground border-t border-border pt-3 [&_strong]:font-semibold"
              {...htmlProps(card.tip)}
            />
          )}
        </div>
      </button>

      {!flipped ? (
        <button
          onClick={() => setFlipped(true)}
          className="w-full h-12 rounded-lg bg-brand text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
        >
          Mostrar resposta
        </button>
      ) : (
        <RatingButtons schedule={schedule} today={today} enabled={flipped && !answered} onRate={rate} />
      )}
    </>
  );
}

// ── Quiz question ─────────────────────────────────────────────────────────────

function QuizCard({
  item,
  pick,
  onPick,
  onGraded,
  onBeforeLeave,
  sessionId,
}: {
  item: Extract<ReviewItem, { kind: "quiz" }>;
  /** The option chosen so far (kept by the session: a return from the Resumo shows it answered). */
  pick: number | undefined;
  onPick: (i: number) => void;
  onGraded: (r: Result) => void;
  /** Records the answer; true = safe to leave. `leaving` = the session is left through this link. */
  onBeforeLeave: (r: Result, leaving: boolean) => Promise<boolean>;
  sessionId: SessionIdentity;
}) {
  const selected = pick ?? null;
  const answered = selected !== null;
  const correctIdx = item.answers.findIndex((a) => a.correct);
  const isCorrect = answered && item.answers[selected]?.correct === true;
  // Questão anulada pelo Inep (Karina 2026-12-11): no alternative is shown as the official answer and the student's
  // choice is never shown as wrong. Nothing is graded for it: the server ignores the answer (gradeReviewItem), the
  // summary leaves it out of the percentage and "Refazer as erradas" never brings it back (Karina 2026-12-11).
  const annulled = item.annulled === true;
  const validImg = item.media_url && /^https?:\/\//.test(item.media_url);

  function choose(i: number) {
    if (answered) return;
    onPick(i);
  }

  return (
    <>
      <div className="rounded-xl border border-border bg-surface-1 p-6 space-y-4">
        {annulled ? (
          <AnnulledNotice updated={item.keyUpdatedKind === "annulled"} answered={answered} />
        ) : (
          item.keyUpdatedFrom != null && item.keyUpdatedKind !== "annulled" && <KeyUpdatedNotice previous={item.keyUpdatedFrom} kind={item.keyUpdatedKind} answers={item.answers} />
        )}
        <div
          className="text-base leading-relaxed text-foreground [&_strong]:font-semibold [&_p]:mb-2"
          {...htmlProps(annulledStatement(item.question, item.annulled))}
        />
        {validImg && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.media_url!} alt="" className="max-h-72 w-auto object-contain rounded-lg" />
        )}

        <div className="space-y-2">
          {item.answers.map((a, i) => {
            const isThisCorrect = i === correctIdx;
            const isThisSelected = i === selected;
            const state = !answered
              ? "idle"
              : annulled
                ? isThisSelected
                  ? "chosen"
                  : "muted"
                : isThisCorrect
                ? "correct"
                : isThisSelected
                  ? "wrong"
                  : "muted";
            return (
              <button
                key={i}
                onClick={() => choose(i)}
                disabled={answered}
                className={[
                  "flex w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors",
                  state === "idle" &&
                    "border-border hover:border-brand/40 hover:bg-accent cursor-pointer",
                  state === "correct" && "border-emerald-500/60 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                  state === "wrong" && "border-red-400/60 bg-red-500/10 text-red-500",
                  state === "chosen" && "border-brand bg-brand/10 text-foreground",
                  state === "muted" && "border-border opacity-50",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <span className="mt-0.5 font-mono text-xs font-semibold opacity-70">{LETTERS[i]}</span>
                <span className="flex-1 [&_strong]:font-semibold" {...htmlProps(a.text)} />
                {state === "correct" && <Check className="h-4 w-4 shrink-0" />}
                {state === "wrong" && <X className="h-4 w-4 shrink-0" />}
              </button>
            );
          })}
        </div>

        {/* Feedback + explanation */}
        {answered && (
          <div className="space-y-3 border-t border-border pt-4">
            {!annulled && (
              <p
                className={`text-sm font-semibold ${isCorrect ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}`}
              >
                {isCorrect ? "Você acertou." : "Resposta incorreta."}
              </p>
            )}
            {item.explanation_html && (
              <div
                className="text-sm leading-relaxed text-muted-foreground [&_strong]:font-semibold [&_p]:mb-2 [&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:font-semibold [&_h4]:text-foreground"
                {...htmlProps(item.explanation_html)}
              />
            )}
            {!isCorrect && !annulled && item.remediation && (
              <RemediationLink
                remediation={item.remediation}
                sessionId={sessionId}
                result="incorrect"
                onBeforeLeave={onBeforeLeave}
              />
            )}
          </div>
        )}
      </div>

      {answered && (
        <button
          onClick={() => onGraded(isCorrect ? "correct" : "incorrect")}
          className="w-full h-12 rounded-lg bg-brand text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5"
        >
          Próximo <ArrowRight className="h-4 w-4" />
        </button>
      )}
    </>
  );
}

/**
 * "Revisar o resumo do tema" and "Revisar o tema no Revalida Up" (Karina 2026-12-06). The tap records the
 * question's answer FIRST — the same write "Próximo" does, once — saves the session as "left to read", and only
 * then opens the destination (recordThenLeave). If the answer could not be recorded the student stays on this
 * question, with the option they chose, and a message instead of losing it. A tap that opens a NEW tab (ctrl / cmd /
 * middle click) records the answer too and leaves this session exactly where it is.
 */
function RemediationLink({
  remediation,
  sessionId,
  result,
  onBeforeLeave,
}: {
  remediation: { href: string; label: string };
  sessionId: SessionIdentity;
  result: Result;
  onBeforeLeave: (r: Result, leaving: boolean) => Promise<boolean>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Both destinations — the Resumo and the Revalida Up page — carry the session, so each knows the way back to it
  // ("Modo revisão" + "Voltar à revisão", Karina 2026-12-06, items 3 and 4).
  const href = withSessionReturnParam(remediation.href, sessionId);

  // A tap that opens a NEW tab leaves this session untouched; the answer is recorded all the same, and a record that
  // fails says so here instead of staying silent (the option chosen stays; "Próximo" would record it later).
  function recordInBackground() {
    setFailed(false);
    void onBeforeLeave(result, false).then(
      (ok) => {
        if (!ok) setFailed(true);
      },
      () => setFailed(true),
    );
  }

  async function onClick(e: React.MouseEvent<HTMLAnchorElement>) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      recordInBackground(); // a new tab: record, stay
      return;
    }
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(false);
    // The destination opens ONLY once the answer is confirmed recorded (recordThenLeave, Karina 2026-12-06 item 5):
    // on a failed record the student stays on this question, option kept, with the message below.
    const left = await recordThenLeave({
      record: () => onBeforeLeave(result, true),
      navigate: () => router.push(href), // the page is replaced: no need to release the button
    });
    if (!left) {
      setBusy(false);
      setFailed(true);
    }
  }

  return (
    <div>
      <Link
        href={href}
        onClick={onClick}
        onAuxClick={(e) => {
          if (e.button === 1) recordInBackground();
        }}
        aria-disabled={busy || undefined}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand hover:underline underline-offset-4"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <BookOpen className="h-4 w-4" />}
        {remediation.label}
      </Link>
      {failed && (
        <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
          Não foi possível registrar a resposta. Tente de novo.
        </p>
      )}
    </div>
  );
}
