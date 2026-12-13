import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { getScopedPageSiblings } from "@/lib/access/scoped-siblings";
import { getAuthUser } from "@/lib/viewer";
import { runProgress } from "@/lib/study-plan/simulado";
import { isSimulado100Page } from "@/lib/review/revisao-escolha";
import { orderForPlanVisit } from "@/lib/study-plan/plan-context";
import type { PreviewContent } from "@/lib/content-drafts/preview-content";
import { overlayQuestions } from "@/lib/content-drafts/quick-edit";
import type { DraftPayload } from "@/lib/content-drafts/shared";
import { loadKeyUpdateNotices } from "@/lib/quiz/key-update-notices";
import { withAnnulled } from "@/lib/quiz/annulled";
import { QuizPlayer } from "./quiz-player";

export interface QuizQuestionData {
  id: number;
  position: number;
  question: string;
  answers: { text: string; correct: boolean; feedback: string }[];
  media_url: string | null;
  explanation_html: string | null;
  /**
   * The section the record lives in, when it differs from the page being viewed
   * (a topic view gathers its questions from every section — R1). The attempt is
   * recorded against the record's OWN section and specialty.
   */
  page_id?: number;
  specialty_id?: number | null;
  /**
   * Official question annulled by Inep (exam_questions.annulled, shared by every copy — Karina 2026-12-11). Null or
   * absent: not an official question. The alternative marked correct is then only the one used internally for the
   * registration, never shown as the official answer.
   */
  annulled?: boolean | null;
}

type TopicQuestions = {
  topic: { id: number; name: string };
  questions: QuizQuestionData[];
};

/**
 * R1: the questions of ONE Meu Plano topic (`?tema=<topic slug>`), wherever they are
 * filed. One record per original question — the copy in the section being viewed
 * when there is one — in exam order (edition, then number). Null when the topic is
 * unknown or has no published questions: the page then shows the whole section.
 */
/**
 * `?estudo=<topic slug>`: the topic being studied, when it really has questions in this section.
 * Null otherwise — an address typed by hand records nothing.
 */
async function loadStudyTopic(pageId: number, slug: string): Promise<number | null> {
  const admin = createAdminClient();
  const { data: topic } = await admin.from("topics").select("id").eq("slug", slug).maybeSingle();
  if (!topic) return null;
  const { data: link } = await admin
    .from("topic_question_links")
    .select("question_id")
    .eq("topic_id", topic.id)
    .eq("page_id", pageId)
    .limit(1);
  return link && link.length > 0 ? Number(topic.id) : null;
}

async function loadTopicQuestions(pageId: number, temaSlug: string): Promise<TopicQuestions | null> {
  const admin = createAdminClient();
  const { data: topic } = await admin.from("topics").select("id, name").eq("slug", temaSlug).maybeSingle();
  if (!topic) return null;
  const { data: links } = await admin
    .from("topic_question_links")
    .select("exam_question_id, question_id, page_id, edition, number")
    .eq("topic_id", topic.id)
    .limit(1000);
  if (!links || links.length === 0) return null;

  // One copy per original: the one on this page, else the lowest record id.
  const chosen = new Map<number, { question_id: number; page_id: number; edition: string; number: number }>();
  for (const l of links) {
    const origin = Number(l.exam_question_id);
    const cand = { question_id: Number(l.question_id), page_id: Number(l.page_id), edition: String(l.edition), number: Number(l.number) };
    const cur = chosen.get(origin);
    const better =
      !cur ||
      (cand.page_id === pageId && cur.page_id !== pageId) ||
      (cand.page_id !== pageId && cur.page_id !== pageId && cand.question_id < cur.question_id);
    if (better) chosen.set(origin, cand);
  }
  const picks = [...chosen.values()];
  const sectionIds = [...new Set(picks.map((p) => p.page_id))];
  const [{ data: rows }, { data: sections }] = await Promise.all([
    admin
      .from("quiz_questions")
      .select("id, position, question, answers, media_url, explanation_html, page_id, exam:exam_questions(annulled)")
      .in("id", picks.map((p) => p.question_id)),
    admin.from("pages").select("id, specialty_id").in("id", sectionIds),
  ]);
  const specOf = new Map((sections ?? []).map((s) => [Number(s.id), (s.specialty_id as number | null) ?? null]));
  const rank = (ed: string) => {
    const [y, s] = ed.split(".");
    return Number(y) * 10 + Number(s ?? 0);
  };
  const order = new Map(picks.map((p) => [p.question_id, rank(p.edition) * 1000 + p.number]));
  const questions = withAnnulled((rows ?? []) as unknown as (QuizQuestionData & { page_id: number; exam?: { annulled: boolean }[] | null })[])
    .map((q) => ({ ...q, page_id: Number(q.page_id), specialty_id: specOf.get(Number(q.page_id)) ?? null }))
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  if (questions.length === 0) return null;
  return { topic: { id: Number(topic.id), name: topic.name as string }, questions };
}

/**
 * Mini simulados (Karina 2026-11-17): where the student's CURRENT run of this page
 * stands — the latest answer to each question since the run began (quiz_runs; no
 * row = the whole history). The player uses it to reopen on the first unanswered
 * question. Null when it cannot be read: the player then starts on question 1.
 */
async function loadSimuladoRun(pageId: number, questionIds: number[]): Promise<Record<number, boolean | null> | null> {
  const user = await getAuthUser();
  if (!user) return null;
  const admin = createAdminClient();
  const { data: run } = await admin
    .from("quiz_runs")
    .select("started_at")
    .eq("user_id", user.id)
    .eq("page_id", pageId)
    .maybeSingle();
  const startedAt = (run?.started_at as string | undefined) ?? null;
  // Newest first, so the 1000-row cap can only ever drop the OLDEST answers.
  let query = admin
    .from("quiz_attempts")
    .select("page_id, question_id, is_correct, created_at")
    .eq("user_id", user.id)
    .eq("page_id", pageId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1000);
  if (startedAt) query = query.gte("created_at", startedAt);
  const { data, error } = await query;
  if (error) return null;
  const rows = ((data ?? []) as { page_id: number; question_id: number | null; is_correct: boolean | null; created_at: string }[]).reverse();
  return Object.fromEntries(runProgress(rows, questionIds, startedAt).results);
}

/**
 * Meu Plano visit (Karina 2026-12-09): the student's latest verdict per question of the set (answered → correct?).
 * Read-only; empty when it cannot be read — the questions then keep their stored order.
 */
async function loadLatestVerdicts(questionIds: number[]): Promise<Map<number, boolean | null>> {
  const out = new Map<number, boolean | null>();
  const user = await getAuthUser();
  if (!user || questionIds.length === 0) return out;
  const admin = createAdminClient();
  for (let i = 0; i < questionIds.length; i += 200) {
    const ids = questionIds.slice(i, i + 200);
    // Newest first: the first row seen per question is its latest answer.
    const { data, error } = await admin
      .from("quiz_attempts")
      .select("question_id, is_correct")
      .eq("user_id", user.id)
      .in("question_id", ids)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1000);
    if (error) return new Map();
    // null = the latest answer was an answer to an annulled question (no verdict).
    for (const r of (data ?? []) as { question_id: number | null; is_correct: boolean | null }[]) {
      if (r.question_id != null && !out.has(r.question_id)) out.set(r.question_id, r.is_correct ?? null);
    }
  }
  return out;
}

/**
 * Simulados 100Q (Karina 2026-11-19): the questions of this page the student has in the Revisão right now (chosen
 * with "Quero revisar", not undone, not "Já domino"). Empty when it cannot be read: every box starts unticked.
 */
async function loadChosenForReview(questionIds: number[]): Promise<number[]> {
  const user = await getAuthUser();
  if (!user || questionIds.length === 0) return [];
  const admin = createAdminClient();
  const { data } = await admin
    .from("review_schedule")
    .select("item_id")
    .eq("user_id", user.id)
    .eq("item_type", "quiz_question")
    .eq("suspended", false)
    .in("item_id", questionIds);
  return (data ?? []).map((r) => r.item_id as number);
}

export async function QuizRenderer({
  pageId,
  tema,
  estudo,
  sectionHref,
  planUnits = null,
  preview,
  draftView,
}: {
  pageId: number;
  /**
   * Edição rápida ON (administrator, Etapa 5): the draft's statement, alternatives and comment over the published
   * questions, matched by id; the set and the order of the questions, the key shown as official and the viewer's own
   * record all stay the published page's. Nothing is recorded differently: this is still the real page.
   */
  draftView?: DraftPayload;
  /**
   * Content preview (Karina 2026-12-10, Etapa 3): the draft's questions instead of the published rows. Nothing of
   * the viewer's own record is read (simulado in progress, Revisão choices, Meu Plano, key notices) and the player
   * records nothing.
   */
  preview?: PreviewContent;
  /** `?plano=N` — opened from Meu Plano with N questions scheduled today (lib/study-plan/plan-context.ts). */
  planUnits?: number | null;
  /** R1: a Meu Plano topic slug — show only that topic's questions. */
  tema?: string;
  /**
   * A Meu Plano topic slug that changes NOTHING on the page: the whole section is shown as always, and
   * each answer records that this topic was the one being studied (Karina 2026-11-29).
   */
  estudo?: string;
  /** The section's own address (no `?tema=`), for "ver todas as questões". */
  sectionHref?: string;
}) {
  const admin = createAdminClient();
  const draftQuestions = preview?.questions ?? null;
  const [{ data: questions }, { data: page }, siblings, topicView, studyTopic] = await Promise.all([
    draftQuestions
      ? Promise.resolve({ data: draftQuestions as QuizQuestionData[] })
      : admin
          .from("quiz_questions")
          .select("id, position, question, answers, media_url, explanation_html, exam:exam_questions(annulled)")
          .eq("page_id", pageId)
          .order("position")
          .then((r) => ({ ...r, data: r.data ? (withAnnulled(r.data as unknown as (QuizQuestionData & { exam?: { annulled: boolean }[] | null })[]) as QuizQuestionData[]) : r.data })),
    admin
      .from("pages")
      .select("specialty_id, title, view, content_module_id")
      .eq("id", pageId)
      .single(),
    getScopedPageSiblings(pageId),
    // The preview never receives `tema` / `estudo` (content-page-view passes it only `s`).
    tema ? loadTopicQuestions(pageId, tema) : Promise.resolve(null),
    !tema && estudo ? loadStudyTopic(pageId, estudo) : Promise.resolve(null),
  ]);

  const published = topicView?.questions ?? (questions as QuizQuestionData[] | null);
  const stored = published && draftView ? overlayQuestions(published, draftView) : published;
  if (!stored || stored.length === 0) {
    return <p className="text-muted-foreground text-sm">Conteúdo em preparação.</p>;
  }
  // Meu Plano visit: the scheduled questions (not answered yet, or answered wrong) come first. Never for a
  // simulado, whose order is the exam's.
  const planVisit = !preview && planUnits != null && page?.view !== "simulados";
  const shown = planVisit ? orderForPlanVisit(stored, await loadLatestVerdicts(stored.map((q) => q.id))) : stored;
  const sectionCount = questions?.length ?? 0;
  // A regular mini simulado (never a MedHelp 60D Simulado 100Q, never a topic view)
  // is continued where the student stopped.
  const isMiniSimulado = !topicView && page?.view === "simulados" && page?.content_module_id == null;
  const simuladoRun = isMiniSimulado && !preview ? await loadSimuladoRun(pageId, shown.map((q) => q.id)) : null;
  const isSimulado100 = !topicView && isSimulado100Page(page);
  // The preview shows the "Quero revisar" boxes unticked (the player records no choice there).
  const chosenForReview = isSimulado100 ? (preview ? [] : await loadChosenForReview(shown.map((q) => q.id))) : null;
  // "Gabarito atualizado" (Karina 2026-12-10): the questions whose key changed after this student's own answer.
  const keyUpdated = preview ? [] : await loadKeyUpdateNotices(shown.map((q) => q.id));

  return (
    <>
      {topicView && (
        <div className="mb-6 max-w-2xl rounded-xl border border-brand/30 bg-brand/5 px-4 py-3 text-sm">
          <p className="font-medium text-foreground">Tema do Meu Plano: {topicView.topic.name}</p>
          <p className="mt-0.5 text-muted-foreground">
            {topicView.questions.length === 1 ? "1 questão deste tema" : `${topicView.questions.length} questões deste tema`}
          </p>
          {sectionHref && sectionCount > 0 && (
            <Link
              href={sectionHref}
              className="mt-1 inline-flex min-h-11 items-center text-brand-text underline-offset-4 hover:underline"
            >
              Ver todas as {sectionCount} questões de {page?.title ?? "esta seção"}
            </Link>
          )}
        </div>
      )}
      <QuizPlayer
        // Remount when switching between the topic view and the whole section.
        key={`${topicView ? `tema-${topicView.topic.id}` : "secao"}${planVisit ? "-plano" : ""}`}
        questions={shown}
        pageId={pageId}
        specialtyId={page?.specialty_id ?? null}
        nextQuizHref={siblings.nextHref}
        nextQuizTitle={siblings.nextTitle}
        specialtyHref={siblings.specialtyHref}
        specialtyName={siblings.specialtyName}
        studyTopicId={topicView?.topic.id ?? studyTopic ?? null}
        run={simuladoRun ? { results: simuladoRun } : null}
        reviewChoice={chosenForReview ? { chosen: chosenForReview } : null}
        plan={planVisit && planUnits != null ? { target: planUnits } : null}
        keyUpdated={keyUpdated}
      />
    </>
  );
}
