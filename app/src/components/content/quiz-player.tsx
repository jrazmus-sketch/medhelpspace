"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { keySeenOf } from "@/lib/quiz/key-seen";
import { usePreviewMode } from "@/providers/preview-mode-provider";
import { AnnulledNotice, KeyUpdatedNotice, noticeTitle } from "./key-updated-notice";
import { annulledStatement, formatPctBR } from "@/lib/quiz/annulled";
import type { KeyUpdateNotice } from "@/lib/quiz/key-update-notices";
import Link from "next/link";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { safe } from "@/lib/sanitize";
import { EditableText } from "@/components/admin/editable-text";
import { useEditMode } from "@/providers/edit-mode-provider";
import { QUIZ_ERROR_CATEGORIES, type QuizErrorCategory } from "@/lib/quiz-errors";
import { setQuizErrorTag } from "@/actions/quiz-attempts";
import { setSimuladoQuestionReviewChoice } from "@/actions/review";
import { ReviewChoiceBox } from "./review-choice-box";
import { PlanDoneBox, PlanSessionBar } from "./plan-session";
import { PLAN_LABELS, planTargetReached } from "@/lib/study-plan/plan-context";
import type { QuizQuestionData } from "./quiz-renderer";

// Builds the "Análise das alternativas incorretas:" block from each wrong
// answer's `feedback` field. Restores the WP behaviour where students saw
// why every wrong option was wrong, not just the one they clicked. Renders
// nothing if no wrong answer has feedback.
function buildDistractorAnalysisHtml(
  answers: QuizQuestionData["answers"],
  annulled = false,
): string {
  const wrongs = answers
    .map((a, i) => ({ ...a, letter: "ABCDE"[i] }))
    .filter((a) => !a.correct && a.feedback && a.feedback.trim().length > 0);
  if (wrongs.length === 0) return "";
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const items = wrongs
    .map((a) => `<p><strong>(${a.letter})</strong> ${escape(a.feedback)}</p>`)
    .join("\n");
  // An annulled question has no official answer (Karina 2026-12-11): the same analysis, without calling the others
  // "incorretas".
  return `<h4>${annulled ? "Análise das alternativas:" : "Análise das alternativas incorretas:"}</h4>\n${items}`;
}

// Splices the distractor-analysis block into explanation_html immediately
// before <h4>PEGA REVALIDA:</h4> or <h4>Resumo-chave:</h4> when present,
// otherwise appends. Matches the original WP ordering (Comentário →
// Análise → PEGA → Resumo).
function augmentExplanationForDisplay(
  explanationHtml: string | null,
  answers: QuizQuestionData["answers"],
  annulled = false,
): string | null {
  const analysis = buildDistractorAnalysisHtml(answers, annulled);
  if (!explanationHtml) return analysis || null;
  if (!analysis) return explanationHtml;
  const splitIdx = explanationHtml.search(/<h4>(?:PEGA REVALIDA|Resumo-chave)/);
  if (splitIdx === -1) return explanationHtml + "\n" + analysis;
  return (
    explanationHtml.slice(0, splitIdx) +
    analysis +
    "\n" +
    explanationHtml.slice(splitIdx)
  );
}

interface Props {
  questions: QuizQuestionData[];
  pageId: number;
  specialtyId: number | null;
  nextQuizHref: string | null;
  nextQuizTitle: string | null;
  specialtyHref: string;
  specialtyName: string;
  /**
   * Mini simulados only (Karina 2026-11-17): the student's current run of this
   * page — question id → last answer correct? — so a simulado left half-way
   * reopens on the first unanswered question. Absent → always starts on question 1.
   */
  run?: { results: Record<number, boolean | null> } | null;
  /**
   * Simulados 100Q only (Karina 2026-11-19): answers never enter the Revisão by themselves; each WRONG question
   * gets a "Quero revisar" box in its correction and in the result list. `chosen` = the questions of this page
   * already in the student's Revisão (not suspended) — so a choice made earlier, or undone with "Já domino isto",
   * shows as it is.
   */
  reviewChoice?: { chosen: number[] } | null;
  /**
   * The Meu Plano topic the student opened these questions for (`?tema=` / `?estudo=`), sent with each
   * answer so the plan knows which topic was begun. Absent when the page was opened any other way.
   */
  studyTopicId?: number | null;
  /**
   * Opened from Meu Plano (`?plano=N`, Karina 2026-12-09): N questions were scheduled for today. The page counts
   * the questions answered in this visit and, at N, offers "Concluir e voltar ao Meu Plano" — continuing past the
   * schedule stays a separate, voluntary choice. Absent → the page is exactly as before.
   */
  plan?: { target: number } | null;
  /**
   * "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): the questions whose key was corrected after this student's
   * own answer, with the key of that answer. The earlier result is never recalculated.
   */
  keyUpdated?: KeyUpdateNotice[];
}

export function QuizPlayer({
  questions,
  pageId,
  specialtyId,
  nextQuizHref,
  nextQuizTitle,
  specialtyHref,
  specialtyName,
  run,
  reviewChoice,
  studyTopicId,
  plan = null,
  keyUpdated = [],
}: Props) {
  const keyNotice = new Map(keyUpdated.map((n) => [n.id, n]));
  const router = useRouter();
  // The answer was refused because the key changed while the page was open (Karina 2026-12-11).
  const [staleKey, setStaleKey] = useState<number | null>(null);
  // Questions found annulled by Inep when this page's answer was recorded (the annulment was published while the
  // page was open): shown as annulled at once, before the refresh brings the updated question (Karina 2026-12-11).
  const [annulledNow, setAnnulledNow] = useState<Set<number>>(() => new Set());
  const isAnnulled = (q: QuizQuestionData | undefined) => q != null && (q.annulled === true || annulledNow.has(q.id));
  const { active: editActive } = useEditMode();
  // ── Where the run stands when the page opens ───────────────────────────────
  const tracked = run != null;
  const answeredBefore = tracked ? questions.filter((q) => q.id in run.results) : [];
  // Some answered, not all → continue. All answered → a finished simulado being
  // taken again: it starts on question 1 and its first answer begins a new run.
  const resuming = answeredBefore.length > 0 && answeredBefore.length < questions.length;
  // Question id → verdict of the answer: true right, false wrong, null = an answer to a question annulled by Inep
  // (Karina 2026-12-11): answered, never right or wrong, out of the percentage.
  const [results, setResults] = useState<Record<number, boolean | null>>(() =>
    resuming ? Object.fromEntries(answeredBefore.map((q) => [q.id, run!.results[q.id]])) : {},
  );
  const [activeIds, setActiveIds] = useState<number[]>(() =>
    (resuming ? questions.filter((q) => !(q.id in run!.results)) : questions).map((q) => q.id),
  );
  // "resume": only the questions not answered yet. "retry": only the wrong ones.
  const [mode, setMode] = useState<"full" | "resume" | "retry">(resuming ? "resume" : "full");
  // The next answer begins a new run (the earlier attempts stay in the history).
  const newRunPending = useRef(tracked && answeredBefore.length >= questions.length && questions.length > 0);
  const [currentIdx, setCurrentIdx] = useState(0);
  const preview = usePreviewMode();
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [phase, setPhase] = useState<"quiz" | "summary">("quiz");
  // Error classification (Phase 4): attemptId of the current wrong answer +
  // the student's chosen "why I missed it" tag.
  const [attemptId, setAttemptId] = useState<number | null>(null);
  const [errorTag, setErrorTag] = useState<QuizErrorCategory | null>(null);
  // Simulados 100Q: the questions the student chose to review, and the ones being saved.
  const choosing = reviewChoice != null;
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(reviewChoice?.chosen ?? []));
  const [saving, setSaving] = useState<Set<number>>(() => new Set());
  // Meu Plano visit: the questions answered in this visit, the answer still being saved (going back to the plan
  // waits for it), and whether the student chose to keep answering past the schedule.
  const [planAnswered, setPlanAnswered] = useState<Set<number>>(() => new Set());
  const [planContinued, setPlanContinued] = useState(false);
  const pendingAnswer = useRef<Promise<unknown>>(Promise.resolve());
  const planReached = plan != null && planTargetReached(planAnswered.size, plan.target, questions.length);
  const planGoal = plan ? Math.min(plan.target, questions.length) : 0;
  const planProgress = plan
    ? `${Math.min(planAnswered.size, planGoal)} de ${planGoal} ${planGoal === 1 ? "questão programada respondida" : "questões programadas respondidas"}`
    : null;
  const waitForAnswer = () => pendingAnswer.current;

  function toggleChosen(questionId: number, next: boolean) {
    const flip = (on: boolean) =>
      setChosen((prev) => {
        const s = new Set(prev);
        if (on) s.add(questionId);
        else s.delete(questionId);
        return s;
      });
    flip(next);
    if (preview) return; // content preview: the choice shows, nothing is recorded
    setSaving((prev) => new Set(prev).add(questionId));
    setSimuladoQuestionReviewChoice(questionId, next)
      .then((r) => {
        if (!r.ok) flip(!next);
      })
      .catch(() => flip(!next))
      .finally(() =>
        setSaving((prev) => {
          const s = new Set(prev);
          s.delete(questionId);
          return s;
        }),
      );
  }

  const activeQuestions = activeIds.map((id) => questions.find((q) => q.id === id)!);
  const question = activeQuestions[currentIdx];
  // Edição rápida saves into the draft of the page a question BELONGS to (Etapa 5). In a Meu Plano topic view a question
  // can come from another page: its draft would not show here, so it is edited on its own page, not from this view.
  const editLocked = question != null && question.page_id != null && question.page_id !== pageId;
  const answered = selectedIdx !== null;
  const stale = staleKey != null && staleKey === question?.id;
  const isRetry = mode === "retry";
  // The question's own number in the simulado ("Questão 13 de 25" when continuing),
  // except while redoing the wrong ones, which is a list of its own.
  const position = isRetry ? currentIdx + 1 : questions.findIndex((q) => q.id === question?.id) + 1;
  const positionTotal = isRetry ? activeQuestions.length : questions.length;
  const correctAnswer = question?.answers.find((a) => a.correct);
  const selectedAnswer = answered ? question?.answers[selectedIdx] : null;
  // Per-distractor feedback ("why this wrong answer is wrong") is often empty in
  // legacy simulados; the canonical explanation lives on the correct answer.
  const showSelectedFeedback = Boolean(
    selectedAnswer && !selectedAnswer.correct && selectedAnswer.feedback,
  );
  const feedback = showSelectedFeedback
    ? selectedAnswer!.feedback
    : correctAnswer?.feedback || "";
  const explanationHtml = question?.explanation_html ?? null;
  // Display version includes the per-distractor "Análise das alternativas
  // incorretas:" block reconstructed from each wrong answer's feedback.
  // Admin edits remain on the raw explanation_html field (editHtml below).
  // Questão anulada pelo Inep (Karina 2026-12-11, 1a2671650ebba505): after the answer no alternative is shown as the
  // official answer and the student's choice is never shown as wrong. Counting is unchanged (her decision first).
  const annulled = isAnnulled(question);
  const explanationDisplayHtml = question
    ? augmentExplanationForDisplay(explanationHtml, question.answers, annulled)
    : null;

  function resetAnswerState() {
    setStaleKey(null);
    setSelectedIdx(null);
    setAttemptId(null);
    setErrorTag(null);
  }

  async function handleSelect(idx: number) {
    if (answered) return;
    const correct = question.answers[idx].correct;
    // An annulled question has no official answer: the answer is studied, with no verdict (Karina 2026-12-11).
    const verdict: boolean | null = isAnnulled(question) ? null : correct;
    setSelectedIdx(idx);
    setResults((prev) => ({ ...prev, [question.id]: verdict }));
    setAttemptId(null);
    setErrorTag(null);
    if (plan) setPlanAnswered((prev) => (prev.has(question.id) ? prev : new Set(prev).add(question.id)));

    // Content preview: the answer shows as on the real page, but no attempt is recorded.
    if (!USE_MOCK_DATA && !preview) {
      try {
        const request = fetch("/api/quiz-attempt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            questionId: question.id,
            // R1 topic view: a question may come from another section — record
            // the attempt under the section/specialty the record belongs to.
            pageId: question.page_id ?? pageId,
            specialtyId: question.page_id != null ? question.specialty_id ?? null : specialtyId,
            isCorrect: correct,
            ...(studyTopicId != null ? { studyTopicId } : {}),
            ...(tracked && newRunPending.current ? { newRun: true } : {}),
            keySeen: keySeenOf(question.answers),
            annulledSeen: isAnnulled(question),
          }),
        });
        pendingAnswer.current = request.catch(() => undefined);
        const res = await request;
        if (res.status === 409) {
          // Not recorded: the question's key was corrected after the page opened. It leaves this session's result
          // and comes back with the current key.
          setStaleKey(question.id);
          setResults((prev) => {
            const next = { ...prev };
            delete next[question.id];
            return next;
          });
          if (plan) setPlanAnswered((prev) => { const s = new Set(prev); s.delete(question.id); return s; });
          return;
        }
        if (res.ok) newRunPending.current = false;
        const data = res.ok ? await res.json().catch(() => null) : null;
        // Annulled by Inep while the page was open: the answer IS recorded (no new choice is asked, as there is no
        // official answer to choose), the question switches to the annulled presentation, and the page refreshes to
        // bring its updated title and comment. The answers already given in this session stay as they are.
        if (data?.annulledNow) {
          setAnnulledNow((prev) => new Set(prev).add(question.id));
          router.refresh();
        }
        // The database recorded it as an answer to an annulled question: no verdict in this session either.
        if (data?.annulled) setResults((prev) => ({ ...prev, [question.id]: null }));
        // Only wrong answers can be error-tagged; capture the attempt id for it.
        if (!correct && !data?.annulled && verdict === false && data?.attemptId) setAttemptId(data.attemptId);
      } catch {
        /* attempt logging is best-effort; a failure just means no tagging UI */
      }
    }
  }

  function handleTag(slug: QuizErrorCategory) {
    if (!attemptId) return;
    const next = errorTag === slug ? null : slug; // tap again to clear
    setErrorTag(next);
    // Optimistic — persist in the background; the UI already reflects the choice.
    if (!preview) void setQuizErrorTag(attemptId, next);
  }

  function handleNext() {
    if (currentIdx < activeQuestions.length - 1) {
      setCurrentIdx((i) => i + 1);
      resetAnswerState();
    } else {
      setPhase("summary");
      setCurrentIdx(0);
      resetAnswerState();
    }
  }

  function handleRetry() {
    const wrongIds = questions.filter((q) => results[q.id] === false).map((q) => q.id);
    setActiveIds(wrongIds);
    setMode("retry");
    setCurrentIdx(0);
    resetAnswerState();
    setPhase("quiz");
  }

  function handleRestart() {
    // The earlier attempts are never deleted: the next answer only marks where
    // the new run begins (quiz_runs), so the history is preserved.
    newRunPending.current = tracked;
    setMode("full");
    setResults({});
    setActiveIds(questions.map((q) => q.id));
    setCurrentIdx(0);
    resetAnswerState();
    setPhase("quiz");
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  if (phase === "summary") {
    const correctCount = questions.filter((q) => results[q.id] === true).length;
    const wrongCount = questions.filter((q) => results[q.id] === false).length;
    // Studied vs valid (Karina 2026-12-11): a question annulled by Inep stays out of the denominator — answered in
    // this session with no verdict (null), or annulled and not answered here. An answer recorded with a verdict
    // before the annulment keeps it (nothing is recalculated).
    const annulledHere = questions.filter((q) => results[q.id] === null || (isAnnulled(q) && !(q.id in results)));
    const total = questions.length - annulledHere.length;
    const pctLabel = formatPctBR(correctCount, total);
    const pct = total > 0 ? (correctCount / total) * 100 : 0;

    return (
      <div className="space-y-6 max-w-2xl">
        {/* Score card */}
        <div className="rounded-xl border border-border bg-surface-1 p-6 text-center" data-testid="quiz-score">
          {pctLabel != null ? (
            <>
              <div className="text-5xl font-bold tabular-nums text-brand">
                {correctCount}
                <span className="text-2xl font-normal text-muted-foreground">/{total}</span>
              </div>
              <div className="mt-1 text-sm text-muted-foreground">
                questões corretas ({pctLabel}){annulledHere.length > 0 ? ` de ${total} ${total === 1 ? "válida" : "válidas"}` : ""}
              </div>
              <div className="mt-4 h-2 w-full rounded-full bg-surface-2 overflow-hidden">
                <div
                  className="h-full rounded-full bg-brand transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </>
          ) : (
            // Only annulled questions: no percentage that could read as 0% or 100% (Karina 2026-12-11).
            <div className="text-sm text-muted-foreground">Sem questões válidas para calcular o desempenho.</div>
          )}
          {annulledHere.length > 0 && (
            <p className="mt-3 text-xs text-muted-foreground" data-testid="quiz-score-annulled">
              {annulledHere.length === 1
                ? "1 questão anulada pelo Inep, sem acerto ou erro."
                : `${annulledHere.length} questões anuladas pelo Inep, sem acerto ou erro.`}
            </p>
          )}
        </div>

        {/* Per-question results */}
        <div className="space-y-2">
          {questions.map((q) => {
            const ok = results[q.id];
            // An answer to an annulled question is listed without a right/wrong mark (Karina 2026-12-11).
            const neutral = q.id in results && ok === null;
            return (
              <div
                key={q.id}
                className={[
                  "flex items-start gap-3 rounded-lg border p-3 text-sm",
                  neutral
                    ? "border-border bg-surface-1"
                    : ok
                      ? "border-green-500/30 bg-green-500/5"
                      : "border-red-500/30 bg-red-500/5",
                ].join(" ")}
              >
                <span
                  className={[
                    "shrink-0 font-bold",
                    neutral
                      ? "text-muted-foreground"
                      : ok
                        ? "text-green-600 dark:text-green-400"
                        : "text-red-600 dark:text-red-400",
                  ].join(" ")}
                  aria-label={neutral ? "Questão anulada pelo Inep" : undefined}
                >
                  {neutral ? "–" : ok ? "✓" : "✗"}
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    className="text-muted-foreground line-clamp-2 [&_h3]:inline [&_h3]:text-xs [&_h3]:font-normal [&_p]:inline [&_strong]:font-normal"
                    dangerouslySetInnerHTML={{ __html: safe(annulledStatement(q.question, isAnnulled(q) || q.annulled)) }}
                  />
                  {keyNotice.has(q.id) && (keyNotice.get(q.id)!.kind === "key" || isAnnulled(q)) && (
                    <p className="mt-1 text-xs font-medium text-brand-text">{noticeTitle(keyNotice.get(q.id)!.kind)}</p>
                  )}
                  {choosing && (results[q.id] === false || chosen.has(q.id)) && (
                    <ReviewChoiceBox
                      id={`revisar-resultado-${q.id}`}
                      className="mt-2"
                      checked={chosen.has(q.id)}
                      disabled={saving.has(q.id)}
                      onChange={(v) => toggleChosen(q.id, v)}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Meu Plano visit: the way back to the plan comes first (Karina 2026-12-09). */}
        {plan && (
          <PlanDoneBox
            message={
              planReached
                ? "Atividade do Meu Plano concluída: as questões programadas foram respondidas e registradas."
                : `Você respondeu ${planAnswered.size} de ${planGoal} questões programadas. O que faltar continua no Meu Plano.`
            }
            beforeLeave={waitForAnswer}
          />
        )}

        {/* Actions */}
        <div className="space-y-3">
          {/* Primary: continue forward */}
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {nextQuizHref && (
              <Link
                href={nextQuizHref}
                className="rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5"
              >
                <span className="truncate">
                  Próxima questão{nextQuizTitle ? `: ${nextQuizTitle}` : ""}
                </span>
                <span aria-hidden>→</span>
              </Link>
            )}
            <Link
              href={specialtyHref}
              className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center"
            >
              ← Voltar para {specialtyName}
            </Link>
          </div>

          {/* Secondary: redo this quiz */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground pt-1">
            {wrongCount > 0 && (
              <button
                onClick={handleRetry}
                className="hover:text-brand underline-offset-4 hover:underline transition-colors"
              >
                Refazer as erradas ({wrongCount})
              </button>
            )}
            <button
              onClick={handleRestart}
              className="hover:text-brand underline-offset-4 hover:underline transition-colors"
            >
              Recomeçar do zero
            </button>
            {!choosing && (
              <Link
                href={`/app/revisao/sessao?page=${pageId}`}
                className="hover:text-brand underline-offset-4 hover:underline transition-colors"
              >
                Revisar com repetição espaçada
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── Quiz ───────────────────────────────────────────────────────────────────
  // Meu Plano visit: once the scheduled questions are answered, the next step is the way back to the plan;
  // answering more is offered apart, and only then does the usual "Próxima questão" come back.
  const offerPlanReturn = plan != null && planReached && !planContinued && answered;
  return (
    <div className="space-y-6 max-w-2xl">
      {plan && <PlanSessionBar progress={planProgress} beforeLeave={waitForAnswer} />}
      {/* Progress bar */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            {isRetry && <span className="text-brand font-medium mr-1">Refazendo erradas —</span>}
            Questão {position} de {positionTotal}
          </span>
          <span>{Object.values(results).filter((v) => v === true).length} corretas</span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-surface-2 overflow-hidden">
          <div
            className="h-full rounded-full bg-brand transition-all duration-300"
            style={{ width: `${((position - 1) / positionTotal) * 100}%` }}
          />
        </div>
      </div>

      {/* Continuing a mini simulado left half-way (Karina 2026-11-17). */}
      {mode === "resume" && (
        <div className="rounded-xl border border-brand/30 bg-brand/5 px-4 py-3 text-sm">
          <p className="font-medium text-foreground">Continuando de onde você parou</p>
          <p className="mt-0.5 text-muted-foreground">
            {answeredBefore.length} de {questions.length} questões já respondidas. Suas respostas continuam salvas.
          </p>
          <button
            type="button"
            onClick={handleRestart}
            className="mt-1 inline-flex min-h-11 items-center text-brand-text underline-offset-4 hover:underline"
          >
            Recomeçar do início
          </button>
          <p className="text-xs text-muted-foreground">
            Recomeçar não apaga o histórico das tentativas anteriores.
          </p>
        </div>
      )}

      {annulled ? (
        <AnnulledNotice updated={keyNotice.get(question.id)?.kind === "annulled"} answered={answered && !stale} />
      ) : (
        // The annulled wording only on a question whose registration IS annulled (the branch above).
        keyNotice.get(question.id)?.kind === "key" && (
          <KeyUpdatedNotice previous={keyNotice.get(question.id)!.previous} kind={keyNotice.get(question.id)!.kind} answers={question.answers} />
        )
      )}

      {/* Media image (ECG strips, diagrams, etc.) */}
      {question.media_url && (
        <div className="rounded-lg overflow-hidden border border-border">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={question.media_url}
            alt=""
            className="w-full max-h-72 object-contain bg-white dark:bg-neutral-100"
          />
        </div>
      )}

      {/* Question text */}
      <EditableText
        variant="rich"
        readOnly={editLocked}
        table="quiz_questions"
        id={question.id}
        field="question"
        className="prose-content quiz-stem"
        html={safe(annulledStatement(question.question, annulled || question.annulled))}
        editHtml={question.question}
      />

      {/* Answer options */}
      <div className="space-y-2">
        {question.answers.map((answer, idx) => {
          let cls =
            "w-full text-left rounded-lg border p-3.5 text-sm transition-colors leading-snug";

          if (!answered) {
            cls += " border-border cursor-pointer hover:border-brand/50 hover:bg-surface-2";
          } else if (annulled) {
            // No official answer: the choice is marked as chosen, never as right or wrong.
            cls += idx === selectedIdx ? " border-brand bg-brand/10 cursor-default" : " border-border/40 opacity-50 cursor-default";
          } else if (idx === selectedIdx) {
            cls += answer.correct
              ? " border-green-500 bg-green-500/10 cursor-default"
              : " border-red-500 bg-red-500/10 cursor-default";
          } else if (answer.correct) {
            cls += " border-green-500 bg-green-500/10 cursor-default";
          } else {
            cls += " border-border/40 opacity-50 cursor-default";
          }

          return (
            <button
              key={idx}
              className={cls}
              onClick={() => handleSelect(idx)}
              // Stay clickable in edit mode so the EditableText inside can receive clicks;
              // handleSelect already short-circuits when `answered` is true.
              disabled={answered && !editActive}
            >
              <EditableText
                variant="answer"
                readOnly={editLocked}
                questionId={question.id}
                answerIdx={idx}
                field="text"
                html={safe(answer.text)}
                editHtml={answer.text}
              />
            </button>
          );
        })}
      </div>

      {/* Feedback (per-distractor "why wrong" or correct-answer feedback).
          Edit mode rewrites the existing feedback; adding feedback to an
          answer that has none goes through the full admin editor. */}
      {stale && (
        <div role="alert" className="rounded-lg border border-brand/30 bg-brand/5 px-4 py-3 text-sm">
          <p className="font-semibold text-foreground">Gabarito atualizado</p>
          <p className="mt-1 text-foreground">
            O gabarito desta questão foi atualizado enquanto você respondia. Esta resposta não foi registrada: atualize a
            questão e responda novamente.
          </p>
          <button
            type="button"
            onClick={() => {
              resetAnswerState();
              router.refresh();
            }}
            className="mt-2 inline-flex min-h-11 items-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg"
          >
            Atualizar questão
          </button>
        </div>
      )}

      {answered && !stale && !annulled && feedback && (
        <div className="rounded-lg border border-brand/20 bg-brand-muted p-4">
          {showSelectedFeedback ? (
            <EditableText
              variant="answer"
              readOnly={editLocked}
              questionId={question.id}
              answerIdx={selectedIdx!}
              field="feedback"
              className="prose-content text-sm"
              html={safe(selectedAnswer!.feedback)}
              editHtml={selectedAnswer!.feedback}
            />
          ) : correctAnswer ? (
            <EditableText
              variant="answer"
              readOnly={editLocked}
              questionId={question.id}
              answerIdx={question.answers.findIndex((a) => a.correct)}
              field="feedback"
              className="prose-content text-sm"
              html={safe(correctAnswer.feedback)}
              editHtml={correctAnswer.feedback}
            />
          ) : null}
        </div>
      )}

      {/* Rich explanation block (Comentário / Análise / PEGA / Resumo).
          Display HTML may include a reconstructed "Análise das alternativas
          incorretas:" section assembled from per-answer feedback; edit HTML
          is the raw explanation_html so admin edits stay scoped to one field. */}
      {answered && !stale && explanationDisplayHtml && (
        <div className="rounded-lg border border-border bg-surface-1 p-4">
          <EditableText
            variant="rich"
            readOnly={editLocked}
            table="quiz_questions"
            id={question.id}
            field="explanation_html"
            className="prose-content quiz-explanation text-sm"
            html={safe(explanationDisplayHtml)}
            editHtml={explanationHtml ?? ""}
          />
        </div>
      )}

      {/* Simulados 100Q: "Quero revisar" in the correction of a WRONG question, once its answer is saved (the
          server accepts only a question whose latest answer was wrong) — or on one already chosen, to undo it. */}
      {choosing && answered && selectedAnswer && ((!selectedAnswer.correct && attemptId) || chosen.has(question.id)) && (
        <ReviewChoiceBox
          id={`revisar-correcao-${question.id}`}
          checked={chosen.has(question.id)}
          disabled={saving.has(question.id)}
          onChange={(v) => toggleChosen(question.id, v)}
        />
      )}

      {/* Error classification (Phase 4) — only after a WRONG answer, once the
          attempt is logged. Optional: helps the student build an error profile
          and tilts the study plan toward genuine knowledge gaps. */}
      {answered && selectedAnswer && !selectedAnswer.correct && attemptId && !annulled && (
        <div className="rounded-lg border border-border bg-surface-1 p-4">
          <div className="mb-2.5 text-xs font-medium text-muted-foreground">
            Por que você errou? <span className="opacity-60">(opcional)</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {QUIZ_ERROR_CATEGORIES.map((c) => {
              const on = errorTag === c.slug;
              return (
                <button
                  key={c.slug}
                  onClick={() => handleTag(c.slug)}
                  title={c.hint}
                  aria-pressed={on}
                  className={[
                    "rounded-full border px-3.5 py-2.5 text-xs font-medium transition-colors",
                    on
                      ? "border-brand bg-brand/10 text-brand"
                      : "border-border text-muted-foreground hover:border-brand/50 hover:text-foreground",
                  ].join(" ")}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
          {errorTag && (
            <div className="mt-2.5 text-xs text-muted-foreground">
              {QUIZ_ERROR_CATEGORIES.find((c) => c.slug === errorTag)?.hint} · registrado ✓
            </div>
          )}
        </div>
      )}

      {offerPlanReturn && (
        <PlanDoneBox
          message="Atividade do Meu Plano concluída: as questões programadas para hoje foram respondidas e registradas."
          beforeLeave={waitForAnswer}
          continueLabel={currentIdx < activeQuestions.length - 1 ? PLAN_LABELS.continueQuestions : "Ver resultado"}
          onContinue={() => {
            setPlanContinued(true);
            handleNext();
          }}
        />
      )}

      {/* Next / finish */}
      {answered && !offerPlanReturn && !stale && (
        <button
          onClick={handleNext}
          className="rounded-lg bg-brand px-5 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
        >
          {currentIdx < activeQuestions.length - 1 ? "Próxima questão →" : "Ver resultado"}
        </button>
      )}
    </div>
  );
}
