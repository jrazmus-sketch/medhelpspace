import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { gradeReviewItem } from "@/actions/review";
import { isSimulado100Page } from "@/lib/review/revisao-escolha";
import { getD60Cycle } from "@/lib/medhelp60/cycle";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60MayOpenPage } from "@/lib/access/page-access";
import { keyChangedSince } from "@/lib/quiz/key-seen";
import { examAnnulled } from "@/lib/quiz/annulled";
import { isViewerStaff, viewerHasActiveMembership, viewerHasModuleAccess } from "@/lib/viewer";

// IDs arrive as numbers from the quiz player (JSON.stringify of numeric props);
// specialtyId is optional (the route stores `specialtyId ?? null`).
function fromContentPreview(request: Request): boolean {
  const referer = request.headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).pathname.startsWith("/app/previa-conteudo");
  } catch {
    return false;
  }
}

const bodySchema = z.object({
  questionId: z.number().int().positive(),
  pageId: z.number().int().positive(),
  specialtyId: z.number().int().positive().nullish(),
  isCorrect: z.boolean(),
  // Mini simulados: this answer begins a NEW run of the page ("Recomeçar", or a
  // finished simulado taken again). See quiz_runs.
  newRun: z.boolean().optional(),
  // The Meu Plano topic the student was studying (`?tema=` / `?estudo=`). Recorded only when the
  // question really belongs to that topic; never trusted as sent.
  studyTopicId: z.number().int().positive().nullish(),
  // The key the student saw (Karina 2026-12-11): an answer graded on a key corrected since is not recorded.
  keySeen: z
    .object({ letters: z.array(z.string().max(2)).max(10), texts: z.array(z.string().max(20000)).max(10) })
    .optional(),
  // Whether the page showed the question as annulled by Inep (Karina 2026-12-11): an annulment published while the
  // page was open is recorded, never refused (there is no official answer to choose again).
  annulledSeen: z.boolean().optional(),
});

// May the viewer open this question page? The same answer the content route gives: staff always; a member needs a
// published page, an active enrollment and, for a module page (MedHelp 60D), access to that module. A 60D-only student
// was already checked by medhelp60MayOpenPage (scopeChecked).
async function mayOpenQuestionPage(
  page: { status: string; content_module_id: number | null },
  scopeChecked: boolean,
): Promise<boolean> {
  if (scopeChecked) return true;
  if (await isViewerStaff()) return true;
  if (page.status !== "publish") return false;
  if (!(await viewerHasActiveMembership())) return false;
  return page.content_module_id == null || (await viewerHasModuleAccess(Number(page.content_module_id)));
}

export async function POST(request: Request) {
  // Content preview (Karina 2026-12-10, Etapa 3): an answer given inside /app/previa-conteudo is never recorded. The
  // player and PreviewGuard already send nothing from there; this is the server half (the proxy does not run on
  // /api, so the page the request came from is read from its Referer).
  if (fromContentPreview(request)) return NextResponse.json({ ok: false, preview: true });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  const { questionId, pageId, specialtyId, isCorrect, newRun, keySeen, annulledSeen } = parsed.data;
  let { studyTopicId } = parsed.data;

  const admin = createAdminClient();
  // Set when the 60D-only gate below has already confirmed the viewer may open the question's own page.
  let scopeChecked = false;

  // A 60D-only student (MedHelp 60D independente, Etapa 2) may answer ONLY a question of a Simulado 100Q they may open.
  // Decided by the question's OWN page (never the page the client names), and the page sent must be that very page.
  // The Meu Plano topic is ignored for them (they have no Meu Plano). Full students go straight on, unchanged.
  if ((await getAccessScope()) === "medhelp60") {
    const { data: q } = await admin
      .from("quiz_questions")
      .select("page_id, page:pages(view, content_module_id)")
      .eq("id", questionId)
      .maybeSingle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ownPageId = Number((q as any)?.page_id);
    if (
      !q ||
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      !isSimulado100Page((q as any).page) ||
      ownPageId !== pageId ||
      !(await medhelp60MayOpenPage(ownPageId))
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    studyTopicId = null;
    scopeChecked = true;
  }

  // A key change or annulment published while the student had the page open (Karina 2026-12-11): the answer was
  // graded on the key the page showed, so it is NOT recorded; the player reloads the question with the current key
  // and the student answers again. Earlier answers of the session stay as they are (nothing is recalculated).
  // The comparison runs only for a viewer who may open the question's own page (the page sent must be that very page):
  // otherwise the 409 would tell anyone signed in which letter of a question they cannot open is correct. Anyone else
  // gets exactly the behaviour from before this check.
  //
  // Questão anulada pelo Inep (Karina 2026-12-11): an annulment published while the page was open is NOT a reason to
  // answer again — there is no official answer to choose. The answer is recorded as given (same grading as any answer
  // given before an annulment; nothing recalculated) and the player switches the question to the annulled
  // presentation (`annulledNow`). The opposite (the mark removed while the page showed it annulled) means an official
  // answer is in force again: like a key change, the answer is not recorded and the student answers again.
  let annulledNow = false;
  if (keySeen || annulledSeen !== undefined) {
    const { data: cur } = await admin
      .from("quiz_questions")
      .select("answers, page_id, page:pages(status, content_module_id), exam:exam_questions(annulled)")
      .eq("id", questionId)
      .maybeSingle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = (cur as any)?.page as { status: string; content_module_id: number | null } | null;
    const answers = (cur?.answers ?? null) as { text: string; correct: boolean }[] | null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const annulledNowInDb = examAnnulled((cur ?? {}) as any) === true;
    if (answers && page && Number(cur?.page_id) === pageId && (await mayOpenQuestionPage(page, scopeChecked))) {
      if (annulledSeen === false && annulledNowInDb) {
        annulledNow = true;
      } else if ((annulledSeen === true && !annulledNowInDb) || (keySeen && keyChangedSince(keySeen, answers))) {
        return NextResponse.json({ ok: false, keyChanged: true }, { status: 409 });
      }
    }
  }

  // The topic being studied is kept only when this very question is one of that topic's questions.
  let studyTopic: number | null = null;
  if (studyTopicId != null) {
    const { data: link } = await admin
      .from("topic_question_links")
      .select("question_id")
      .eq("topic_id", studyTopicId)
      .eq("question_id", questionId)
      .limit(1);
    if (link && link.length > 0) studyTopic = studyTopicId;
  }
  const row = {
    user_id: user.id,
    question_id: questionId,
    page_id: pageId,
    specialty_id: specialtyId ?? null,
    is_correct: isCorrect,
  };
  // An answer to a question annulled by Inep (Karina 2026-12-11, contabilização): the database classifies it from the
  // registration at this moment (trigger quiz_attempts_classify_annulled) — annulled = true, is_correct NULL — whatever
  // the page sent. It is recorded as activity, never a hit or a miss.
  const insert = (values: Record<string, unknown>) =>
    admin.from("quiz_attempts").insert(values).select("id, created_at, annulled").single();
  let { data: inserted, error } = await insert(studyTopic != null ? { ...row, study_topic_id: studyTopic } : row);
  // The answer is never lost over the study topic: without the column, it is saved as before.
  if (error && studyTopic != null) ({ data: inserted, error } = await insert(row));

  if (error || !inserted) return NextResponse.json({ error: error?.message ?? "insert failed" }, { status: 400 });
  const annulledAnswer = (inserted as { annulled?: boolean | null }).annulled === true;

  // A new run begins AT this answer (the database's own timestamp, so the answer
  // can never fall before its run). Earlier attempts are not touched: the history
  // stays, only the mark of "where the current run starts" moves. Best-effort —
  // without the table the player simply reopens on question 1, as before.
  if (newRun) {
    await admin
      .from("quiz_runs")
      .upsert({ user_id: user.id, page_id: pageId, started_at: inserted.created_at }, { onConflict: "user_id,page_id" });
  }

  // Enroll/schedule the question for spaced-repetition review. Answering it (in
  // the normal player) is what makes it "completed" and thus reviewable later.
  // EXCEPT a Simulado 100Q question (Karina 2026-11-19): it enters the Revisão only when the student ticks
  // "Quero revisar" on it after getting it wrong (setSimuladoQuestionReviewChoice) — an answer, right or wrong,
  // never enrols it, and re-answering one already chosen leaves its schedule alone. Decided by the question's
  // OWN page, never the page the client names.
  const { data: own } = await admin
    .from("quiz_questions")
    .select("page_id, page:pages(view, content_module_id)")
    .eq("id", questionId)
    .maybeSingle();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const simulado100 = isSimulado100Page((own as any)?.page);
  // An annulled answer never creates or moves a Revisão schedule (Karina 2026-12-11): there is no error to recover.
  if (!simulado100 && !annulledAnswer) {
    await gradeReviewItem("quiz_question", questionId, isCorrect ? "correct" : "incorrect", specialtyId ?? null);
  }
  if (simulado100) {
    // The student's result in this Simulado 100Q, for the CURRENT 60D cycle, is written down now
    // (medhelp60_simulado_results) so that editing or replacing the simulado later never moves
    // it (Karina 2026-11-27). Best-effort: the answer itself is already saved.
    try {
      const cycle = await getD60Cycle(user.id, admin);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ownPageId = Number((own as any)?.page_id);
      const { error: recErr } = await admin.rpc("medhelp60_record_simulado_result", {
        p_user_id: user.id,
        p_cycle_cohort_id: cycle.cohortId,
        p_since: cycle.startedAt,
        p_page_id: ownPageId,
      });
      if (recErr) console.error("medhelp60_record_simulado_result failed", recErr);
    } catch (err) {
      console.error("medhelp60_record_simulado_result failed", err);
    }
  }

  // attemptId lets the player attach an error-classification tag to THIS attempt.
  return NextResponse.json({
    ok: true,
    attemptId: inserted.id,
    ...(annulledAnswer ? { annulled: true } : {}),
    ...(annulledNow ? { annulledNow: true } : {}),
  });
}
