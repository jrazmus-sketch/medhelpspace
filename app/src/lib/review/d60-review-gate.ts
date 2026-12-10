import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { get60dAccess, MEDHELP_60D_MODULE_ID } from "@/lib/medhelp-60d";

// The Revisão shows a MedHelp 60D item only while the MedHelp 60D is open for whoever is viewing (Karina 2026-12-09,
// "Possível falha de permissões na Revisão — Revalida 2027.1"). The 60D items in review_schedule are:
//   · memorecard — a MemoreCards theme (re-read);
//   · formula    — a Fórmula MedHelp page (re-read, "Quero revisar");
//   · quiz_question of a page of the 60D module — a wrong Simulado 100Q question the student chose to review.
// Their rows are never deleted or changed here: while the 60D is closed they are just not offered, and they come back
// by themselves when it opens. The answer is the same one the 60D pages use (get60dAccess): a member's own turma, and
// for staff the view-as choice — so "Visualizando como membro · <turma>" shows that turma's Revisão.

type HiddenRow = {
  item_id: number;
  due_date: string | null;
  repetitions: number | null;
  suspended: boolean | null;
  specialty_id: number | null;
};

/** Is the MedHelp 60D closed for the viewer (their turma, or the turma an admin is previewing)? */
export const d60ClosedForViewer = cache(async (): Promise<boolean> => !(await get60dAccess()).unlocked);

/** Ids of every question on a page of the MedHelp 60D module (the Simulados 100Q). */
const d60QuestionIds = cache(async (): Promise<number[]> => {
  const admin = createAdminClient();
  const out: number[] = [];
  const PAGE = 1000; // PostgREST silently caps a response at 1000 rows
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("quiz_questions")
      .select("id, page:pages!inner(content_module_id)")
      .eq("page.content_module_id", MEDHELP_60D_MODULE_ID)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = data ?? [];
    out.push(...rows.map((r) => Number(r.id)));
    if (rows.length < PAGE) return out;
  }
});

/**
 * The viewer's review rows of MedHelp 60D QUESTIONS that must not be offered now: empty while the 60D is open. Read in
 * chunks (a long `in` list would not fit in one request).
 */
export const hiddenD60QuestionRows = cache(async (userId: string): Promise<HiddenRow[]> => {
  if (!(await d60ClosedForViewer())) return [];
  const ids = await d60QuestionIds();
  if (ids.length === 0) return [];
  const admin = createAdminClient();
  const out: HiddenRow[] = [];
  const CHUNK = 200;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await admin
      .from("review_schedule")
      .select("item_id, due_date, repetitions, suspended, specialty_id")
      .eq("user_id", userId)
      .eq("item_type", "quiz_question")
      .in("item_id", ids.slice(i, i + CHUNK));
    if (error) throw error;
    out.push(...((data ?? []) as HiddenRow[]).map((r) => ({ ...r, item_id: Number(r.item_id) })));
  }
  return out;
});
