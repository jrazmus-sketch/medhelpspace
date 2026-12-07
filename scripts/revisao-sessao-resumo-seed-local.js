#!/usr/bin/env node
/**
 * LOCAL-ONLY seed for checking "Revisar o resumo do tema" in the Revisão question session (Karina 2026-12-06, item 3).
 *
 *   node scripts/revisao-modo-revisao-seed-local.js     (once: creates the account + the MemoreCards / Fórmula rows)
 *   node scripts/revisao-sessao-resumo-seed-local.js
 *
 * Gives the test account revisao-modo@local.test / Teste-Revisao-2026 a Revisão with:
 *   - 10 QUESTIONS due (1 overdue, 9 due today): 8 from 4 topics whose Meu Plano topic has a Resumo (a wrong answer
 *     shows "Revisar o resumo do tema") and 2 from a control topic that only has a Revalida Up; 4 of them are already
 *     "wrong" (repetitions 0) so "Só as que errei" lists them;
 *   - 2 flashcards due today, so the session interleaves question / flashcard as it does for a student.
 * Re-running resets that account's question and flashcard rows to the same state (only that account is touched).
 *
 * Refuses any database that is not 127.0.0.1 / localhost. Never point it at production.
 */
const postgres = require("postgres");

const DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const EMAIL = "revisao-modo@local.test";
// Topics whose own Meu Plano topic has a Resumo: a missed question shows "Revisar o resumo do tema".
const RESUMO_TOPICS = [
  "arboviroses",
  "imunizacoes",
  "etica-medica",
  "infeccao-do-trato-urinario",
];
// Revalida Up topic: its Meu Plano topic has only a Revalida Up, so the link says "Revisar o tema no Revalida Up".
// Since Karina's final adjustments (2026-12-06, item 4) it behaves like the Resumo link: it records the answer, opens
// the Revalida Up with "Modo revisão" + "Voltar à revisão" (no "Próximo tema"), and returns to the same question.
const CONTROL_TOPIC = "tuberculose";

function isLocal(url) {
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost";
  } catch {
    return false;
  }
}

/** BR day key (America/Sao_Paulo) shifted by `days`. */
function brDay(days = 0) {
  const d = new Date(Date.now() + days * 86400000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
  }).format(d);
}

(async () => {
  if (!isLocal(DB_URL)) {
    console.error(
      "Refused: this seed runs only against the LOCAL database (127.0.0.1 / localhost).",
    );
    process.exit(1);
  }
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [user] = await sql`SELECT id FROM auth.users WHERE email = ${EMAIL}`;
    if (!user)
      throw new Error(
        `${EMAIL} not found: run scripts/revisao-modo-revisao-seed-local.js first`,
      );

    // Two questions per topic. For the Resumo topics the question's OWN topic must have a published Resumo
    // (that is what decides the link, rule R1); for the control topic it must have none.
    const picked = [];
    for (const slug of [...RESUMO_TOPICS, CONTROL_TOPIC]) {
      const wantResumo = slug !== CONTROL_TOPIC;
      const rows = await sql`
        SELECT qq.id, qq.page_id, qp.slug, qp.title, qp.specialty_id, s.slug AS spec
        FROM quiz_questions qq
        JOIN pages qp ON qp.id = qq.page_id
        JOIN specialties s ON s.id = qp.specialty_id
        JOIN exam_questions eq ON eq.id = qq.exam_question_id
        WHERE qp.slug = ${slug} AND qp.status = 'publish'
          AND jsonb_array_length(qq.answers) >= 3
          AND (SELECT count(*) FROM jsonb_array_elements(qq.answers) a WHERE (a->>'correct')::boolean) = 1
          AND ${wantResumo} = EXISTS (
            SELECT 1 FROM topic_content tc
            JOIN pages rp ON rp.id = tc.page_id AND rp.status = 'publish' AND rp.view = 'resumos'
            WHERE tc.topic_id = eq.topic_id AND tc.resource_type = 'resumo')
        ORDER BY qq.position LIMIT 2`;
      if (rows.length < 2)
        throw new Error(`topic ${slug}: fewer than 2 usable questions locally`);
      for (const r of rows) picked.push({ ...r, control: !wantResumo });
    }
    const cards = await sql`
      SELECT fi.id, p.specialty_id FROM flashcard_items fi
      JOIN pages p ON p.id = fi.page_id
      WHERE p.status = 'publish' AND p.track_id = 3
      ORDER BY fi.id LIMIT 2`;
    if (cards.length < 2) throw new Error("fewer than 2 flashcards locally");

    await sql.begin(async (tx) => {
      await tx`DELETE FROM review_schedule WHERE user_id = ${user.id} AND item_type IN ('quiz_question', 'flashcard')`;
      for (const [i, q] of picked.entries()) {
        // 0 overdue (2 days), the rest due today. Questions 0, 3, 5 and 8 are "wrong" (repetitions 0, lapses 1).
        const wrong = i === 0 || i === 3 || i === 5 || i === 8;
        await tx`
          INSERT INTO review_schedule
            (user_id, item_type, item_id, specialty_id, repetitions, interval_days, ease_factor, lapses, due_date, last_reviewed_at)
          VALUES (${user.id}, 'quiz_question', ${q.id}, ${q.specialty_id},
                  ${wrong ? 0 : 2}, ${wrong ? 1 : 6}, ${wrong ? 2.3 : 2.5}, ${wrong ? 1 : 0},
                  ${i === 0 ? brDay(-2) : brDay(0)}, now() - interval '4 days')`;
      }
      for (const c of cards) {
        await tx`
          INSERT INTO review_schedule
            (user_id, item_type, item_id, specialty_id, repetitions, interval_days, due_date, last_reviewed_at)
          VALUES (${user.id}, 'flashcard', ${c.id}, ${c.specialty_id}, 1, 1, ${brDay(0)}, now() - interval '2 days')`;
    }
    });

    console.log(`Account: ${EMAIL} / Teste-Revisao-2026`);
    console.log("Questions in the Revisão (topic → its Resumo):");
    for (const q of picked)
      console.log(
        `  question ${q.id} · ${q.slug} → ${q.control ? "control: Revisar o tema no Revalida Up" : `Revisar o resumo do tema (/app/${q.spec}/${q.slug}-resumos)`}`,
      );
    console.log(`Flashcards due today: ${cards.map((c) => c.id).join(", ")}`);
    console.log("Check: /app/revisao/sessao (all), /app/revisao/sessao?mode=wrong (the 4 wrong ones).");
  } finally {
    await sql.end();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
