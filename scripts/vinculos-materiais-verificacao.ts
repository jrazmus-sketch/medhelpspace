/**
 * Links of published materials to their topics (Karina 2026-12-14: the 30 of category A, 1a275aaa37ec5e57 Parte 2;
 * categories B and C, 1a276da027c85d94) — before/after
 * snapshot of everything the links must NOT change, plus what they are meant to change.
 *
 * Read-only. Refuses any database that is not on this machine (test environment only).
 *   node --import ./app/tests/helpers/alias-hook.mjs scripts/vinculos-materiais-verificacao.ts <DATABASE_URL> <out.json>
 *
 * Snapshot:
 *  - hashes of the content and of the student data (questions, classification, cards, groups, lessons, audio, pages,
 *    navigation, histories, schedules, progress) — must be identical before and after;
 *  - topics' incidence, ranking and priority tiers — identical;
 *  - the MedHelp 60D Fórmula match (the real matchFormulaPages over the real links) — identical (Fórmula stays out);
 *  - Revisão: the Resumo / Revalida Up a topic offers (lib/review — topic_content 'resumo' | 'revalida_up');
 *  - topic_content rows by type, and the links these preparations add.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { matchFormulaPages } from "@/lib/medhelp60/cronograma";

const require = createRequire(import.meta.url);
const postgres = require("postgres");

const [url, out] = process.argv.slice(2);
if (!url || !out) throw new Error("usage: <DATABASE_URL> <out.json>");
if (!/@(127\.0\.0\.1|localhost):/.test(url)) throw new Error("test environment only: refusing " + url.replace(/\/\/.*@/, "//***@"));
const sql = postgres(url, { max: 1, ssl: false });

// Category A (the 30, 14/12) and categories B + C (Karina 14/12 23:18Z, 1a276da027c85d94: 49 materials, 50 links).
const NOTES = ["Karina 14/12/2026 (vínculos de materiais publicados)", "Karina 14/12/2026 (vínculos categorias B e C)"];

const h = (rows: unknown) => createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16);

const snapshot: Record<string, unknown> = {};
await sql.begin("read only", async (tx: any) => {
  const hashOf = async (label: string, q: string) => {
    const rows = await tx.unsafe(q);
    snapshot[`hash:${label}`] = { rows: rows.length, sha: h(rows) };
  };
  await hashOf("quiz_questions", "select id, page_id, position, md5(question), md5(answers::text), md5(coalesce(explanation_html,'')), exam_question_id, archived_at from quiz_questions order by id");
  await hashOf("exam_questions (classificação)", "select id, edition, number, annulled, topic_id, topic_status from exam_questions order by id");
  await hashOf("exam_question_secondary_topics", "select * from exam_question_secondary_topics order by 1, 2");
  await hashOf("topics (incidência, ranking, faixas)", "select * from topics order by id");
  await hashOf("specialties", "select * from specialties order by id");
  await hashOf("flashcard_groups", "select * from flashcard_groups order by id");
  await hashOf("flashcard_items", "select id, page_id, group_id, group_position, position, md5(text), md5(answer), image_url, md5(coalesce(tip,'')) from flashcard_items order by id");
  await hashOf("lessons (texto e áudio)", "select id, page_id, position, title, md5(coalesce(body_html,'')), audio_url, audio_duration_seconds, audio_unavailable from lessons order by id");
  await hashOf("lesson_audio_history", "select * from lesson_audio_history order by 1");
  await hashOf("pages", "select id, slug, title, status, parent_id, specialty_id, track_id, view from pages order by id");
  await hashOf("nav_items", "select * from nav_items order by id");
  await hashOf("free_flashcard_deck", "select * from free_flashcard_deck order by 1");
  for (const t of ["lesson_completions", "lesson_progress", "review_schedule", "flashcard_attempts", "quiz_attempts", "study_plans", "medhelp60_checks"]) {
    await hashOf(t, `select * from ${t} order by 1`);
  }
  // 60D Fórmula match — exactly as loadD60 builds it (published topic pages from every link).
  const topics = (await tx`select id, slug from topics order by id`).map((r: any) => ({ id: Number(r.id), slug: r.slug }));
  const pages = await tx`select id, slug, status, view from pages where view in ('formula','revalida-up','quiz','resumos')`;
  const byId = new Map(pages.map((p: any) => [Number(p.id), p]));
  const tc = await tx`select topic_id, resource_type, page_id from topic_content order by id`;
  const topicPages: { topicId: number; slug: string }[] = [];
  for (const c of tc) {
    const p: any = c.page_id == null ? undefined : byId.get(Number(c.page_id));
    if (!p || p.status !== "publish") continue;
    topicPages.push({ topicId: Number(c.topic_id), slug: p.slug });
  }
  const formula = pages.filter((p: any) => p.view === "formula" && p.status === "publish" && p.slug !== "formula-medhelp");
  const { byTopic, unmatched } = matchFormulaPages(formula as { slug: string; id: number }[], topics, topicPages);
  snapshot["60D: Fórmula por tema"] = [...byTopic.entries()].map(([t, p]) => [t, (p as any).slug]).sort((a, b) => Number(a[0]) - Number(b[0]));
  snapshot["60D: Fórmula sem tema"] = unmatched.map((p) => p.slug).sort();
  // Revisão: the study page each topic offers — the FIRST published link by id (lib/review/queries.ts reads the links
  // ordered by id, so a topic that already had a Resumo keeps offering it when another one is linked).
  snapshot["Revisão: resumo/revalida_up oferecido por tema"] = (await tx`
    select distinct on (c.topic_id, c.resource_type) c.topic_id, c.resource_type, p.slug
      from topic_content c join pages p on p.id = c.page_id
     where c.resource_type in ('resumo','revalida_up') and p.status = 'publish'
       and p.view::text = case c.resource_type when 'resumo' then 'resumos' else 'revalida-up' end
     order by c.topic_id, c.resource_type, c.id`).map((r: any) => `${r.topic_id} ${r.resource_type} ${r.slug}`);
  snapshot["topic_content por tipo"] = Object.fromEntries((await tx`select resource_type, count(*)::int n from topic_content group by 1 order by 1`).map((r: any) => [r.resource_type, r.n]));
  snapshot["vínculos desta preparação"] = (await tx`
    select c.topic_id, t.name, c.resource_type, c.page_id, c.flashcard_group_id, c.question_filter from topic_content c join topics t on t.id = c.topic_id
     where c.note = any(${NOTES}) order by c.note, c.topic_id, c.resource_type`).map((r: any) => ({ ...r, topic_id: Number(r.topic_id), page_id: Number(r.page_id) }));
  // A material linked to more than one topic (the plan asks for it once).
  snapshot["materiais com mais de um tema"] = (await tx`
    select resource_type, coalesce(flashcard_group_id::text, question_filter->>'lesson_id', page_id::text) mat, array_agg(topic_id order by topic_id) topics
      from topic_content where resource_type <> 'quiz' group by 1, 2 having count(distinct topic_id) > 1 order by 1, 2`).map((r: any) => `${r.resource_type} ${r.mat} → ${r.topics.join(",")}`);
});
await sql.end();
writeFileSync(out, JSON.stringify(snapshot, null, 1));
console.log("snapshot written:", out, Object.keys(snapshot).length, "keys");
