/**
 * Revisão: the study page offered after a missed question (lib/review remediationForQuestions — the topic's Resumo,
 * else its Revalida Up), for EVERY non-archived question on a published page. Run before and after a links change
 * and compare: a link that only regularizes keeps the same page; a question that had none and now has one is a
 * material offered by Revisão for the first time; a question whose page changed must not exist (Karina 2026-12-14,
 * 1a276da027c85d94, section 7).
 *
 * Read-only. Test environment only (refuses any Supabase URL that is not on this machine).
 *   node --import ./app/tests/helpers/alias-hook.mjs scripts/revisao-remediacao-verificacao.ts <SUPABASE_URL> <SECRET_KEY> <out.json>
 */
import { writeFileSync } from "node:fs";

const [url, key, out] = process.argv.slice(2);
if (!url || !key || !out) throw new Error("usage: <SUPABASE_URL> <SECRET_KEY> <out.json>");
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error("test environment only: refusing " + url);
process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.SUPABASE_SECRET_KEY = key;

const { createAdminClient } = await import("@/lib/supabase/admin");
const { remediationForQuestions } = await import("@/lib/review/queries");
const admin = createAdminClient();

const pages: number[] = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await admin.from("pages").select("id").eq("status", "publish").range(from, from + 999);
  if (error) throw error;
  pages.push(...(data ?? []).map((p) => Number(p.id)));
  if (!data || data.length < 1000) break;
}
const questions: { id: number; page_id: number }[] = [];
for (let i = 0; i < pages.length; i += 200) {
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("quiz_questions").select("id, page_id").in("page_id", pages.slice(i, i + 200))
      .is("archived_at", null).order("id").range(from, from + 999);
    if (error) throw error;
    questions.push(...(data ?? []).map((q) => ({ id: Number(q.id), page_id: Number(q.page_id) })));
    if (!data || data.length < 1000) break;
  }
}
questions.sort((a, b) => a.id - b.id);
const result: Record<string, string | null> = {};
for (let i = 0; i < questions.length; i += 250) {
  const batch = questions.slice(i, i + 250);
  const m = await remediationForQuestions(admin, batch);
  for (const q of batch) result[q.id] = m.get(q.id)?.href ?? null;
}
writeFileSync(out, JSON.stringify(result));
console.log("questions:", questions.length, "with a study page:", Object.values(result).filter(Boolean).length, "→", out);
