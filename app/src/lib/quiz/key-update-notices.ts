import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthUser } from "@/lib/viewer";
import { pickNotice } from "./key-update-text";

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

  // Same-record key changes per question, oldest first (most pages have none: one cheap query, then nothing).
  type Change = { at: number; previous: string; kind: string };
  const changes = new Map<number, Change[]>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin
      .from("quiz_answer_key_changes")
      .select("question_id, changed_at, previous_key, kind")
      .in("question_id", ids.slice(i, i + 200))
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

  // The student's earliest answer to each of those questions: one answered before the change gets the notice.
  const changed = [...changes.keys()];
  const firstAnswer = new Map<number, string>();
  for (let i = 0; i < changed.length; i += 200) {
    const { data, error } = await admin
      .from("quiz_attempts")
      .select("question_id, created_at")
      .eq("user_id", user.id)
      .in("question_id", changed.slice(i, i + 200))
      .order("created_at", { ascending: true })
      .limit(1000);
    if (error) return [];
    for (const r of (data ?? []) as { question_id: number | null; created_at: string }[]) {
      if (r.question_id != null && !firstAnswer.has(r.question_id)) firstAnswer.set(r.question_id, r.created_at);
    }
  }
  const out: KeyUpdateNotice[] = [];
  for (const id of changed) {
    const answered = firstAnswer.get(id);
    if (answered == null) continue;
    const notice = pickNotice(changes.get(id)!, new Date(answered).getTime());
    if (notice) out.push({ id, ...notice });
  }
  return out;
}
