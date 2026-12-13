import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthUser } from "@/lib/viewer";
import { pickNoticeForCopies } from "./key-update-text";

/**
 * "Gabarito atualizado" (Karina 2026-12-10, Etapa 3). The questions, among `questionIds`, whose answer key was
 * corrected in the same record (correção de cadastro or retificação oficial do Inep, quiz_answer_key_changes) AFTER
 * one of the signed-in student's own answers to them. The student then sees the notice on the question; the earlier
 * attempt keeps its original result (nothing is recalculated) and new answers are graded with the current key.
 *
 * `previous` is the key in force when the student first answered (the letters of the first change after that
 * answer), so the notice can tell the earlier key from the current one.
 *
 * Read with the service-role client (the log is closed to students), filtered by the viewer's own id. Empty when
 * nobody is signed in, when nothing changed, or when it cannot be read: the notice is information, never a gate.
 */
// "Questão anulada pelo Inep" (Karina 2026-12-11): an official question annulled after the student's answer gets that
// notice instead of the generic one (kind "annulled"); it stays only while the question is still annulled.
export type KeyUpdateNotice = { id: number; previous: string; kind: "key" | "annulled" };

export async function loadKeyUpdateNotices(questionIds: number[]): Promise<KeyUpdateNotice[]> {
  const ids = [...new Set(questionIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return [];
  const user = await getAuthUser();
  if (!user) return [];
  const admin = createAdminClient();

  // Copies of the same official question (Karina 2026-12-11, 1a2671650ebba505): the annulment is a mark of the
  // official registration, shared by every copy, but it is logged on the record that was edited. So an annulment
  // logged on ANY copy counts for all of them, and the student's answer to any copy is "the answer". A key change
  // stays per record (each copy has its own alternatives).
  const examOf = new Map<number, number>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin.from("quiz_questions").select("id, exam_question_id").in("id", ids.slice(i, i + 200));
    if (error) return [];
    for (const r of (data ?? []) as { id: number; exam_question_id: number | null }[]) {
      if (r.exam_question_id != null) examOf.set(Number(r.id), Number(r.exam_question_id));
    }
  }
  const copiesOf = new Map<number, number[]>(); // exam question → its records
  const exams = [...new Set(examOf.values())];
  for (let i = 0; i < exams.length; i += 200) {
    const { data, error } = await admin.from("quiz_questions").select("id, exam_question_id").in("exam_question_id", exams.slice(i, i + 200));
    if (error) return [];
    for (const r of (data ?? []) as { id: number; exam_question_id: number }[]) {
      const list = copiesOf.get(Number(r.exam_question_id)) ?? [];
      list.push(Number(r.id));
      copiesOf.set(Number(r.exam_question_id), list);
    }
  }
  const group = (id: number) => (examOf.has(id) ? copiesOf.get(examOf.get(id)!) ?? [id] : [id]);
  const all = [...new Set(ids.flatMap(group))];

  // Same-record key changes per question, oldest first (most pages have none: one cheap query, then nothing).
  type Change = { at: number; previous: string; kind: string };
  const changes = new Map<number, Change[]>();
  for (let i = 0; i < all.length; i += 200) {
    const { data, error } = await admin
      .from("quiz_answer_key_changes")
      .select("question_id, changed_at, previous_key, kind")
      .in("question_id", all.slice(i, i + 200))
      .in("kind", ["correcao_cadastro", "retificacao_inep", "anulacao_inep", "anulacao_revertida"])
      .order("changed_at", { ascending: true });
    if (error) return [];
    for (const r of (data ?? []) as { question_id: number; changed_at: string; previous_key: { letter: string }[] | null; kind: string }[]) {
      const list = changes.get(r.question_id) ?? [];
      list.push({ at: new Date(r.changed_at).getTime(), previous: (r.previous_key ?? []).map((k) => k.letter).join(", "), kind: r.kind });
      changes.set(r.question_id, list);
    }
  }
  if (changes.size === 0) return [];

  // What each requested record sees: its own changes, plus the annulments logged on its copies.
  const isAnnulment = (c: Change) => c.kind === "anulacao_inep" || c.kind === "anulacao_revertida";
  const seen = new Map<number, Change[]>();
  for (const id of ids) {
    const own = changes.get(id) ?? [];
    const fromCopies = group(id).filter((c) => c !== id).flatMap((c) => (changes.get(c) ?? []).filter(isAnnulment));
    const list = [...own, ...fromCopies].sort((a, b) => a.at - b.at);
    if (list.length > 0) seen.set(id, list);
  }
  if (seen.size === 0) return [];

  // The student's earliest answer to each record (and to its copies): one answered before the change gets the notice.
  const firstAnswer = new Map<number, string>();
  const asked = [...new Set([...seen.keys()].flatMap(group))];
  for (let i = 0; i < asked.length; i += 200) {
    const { data, error } = await admin
      .from("quiz_attempts")
      .select("question_id, created_at")
      .eq("user_id", user.id)
      .in("question_id", asked.slice(i, i + 200))
      .order("created_at", { ascending: true })
      .limit(1000);
    if (error) return [];
    for (const r of (data ?? []) as { question_id: number | null; created_at: string }[]) {
      if (r.question_id != null && !firstAnswer.has(r.question_id)) firstAnswer.set(r.question_id, r.created_at);
    }
  }
  const out: KeyUpdateNotice[] = [];
  for (const [id, list] of seen) {
    const own = firstAnswer.get(id);
    const anyCopy = group(id)
      .map((c) => firstAnswer.get(c))
      .filter((t): t is string => t != null)
      .map((t) => new Date(t).getTime());
    // A key change needs an answer to this very record; an annulment, an answer to any copy.
    const notice = pickNoticeForCopies(list, own != null ? new Date(own).getTime() : null, anyCopy.length > 0 ? Math.min(...anyCopy) : null);
    if (notice) out.push({ id, ...notice });
  }
  return out;
}
