/**
 * Meu Plano — test accounts for the visual proposal (Karina 2026-11-30, item 4: "testada visualmente em computador e
 * celular, utilizando dias com poucas, médias e muitas atividades").
 *
 * LOCAL SUPABASE ONLY. Reads app/.env.development.local (never .env.local, which points at production) and refuses to
 * run unless both the API and the database are on this machine.
 *
 *   node --import ./app/tests/helpers/alias-hook.mjs scripts/plano-visual-seed.ts            create / re-create the 3 students
 *   node --import ./app/tests/helpers/alias-hook.mjs scripts/plano-visual-seed.ts --limpar   delete them (cascade)
 *
 * Students (password: Plano-visual-2026!), turma revalida-2027-1 (exam more than 60 days away), all 7 days:
 *   zz-plano-poucas@cenario.test   2 h a day, mini simulados not selected, nothing studied → a short day
 *   zz-plano-medias@cenario.test   7 h a day, five questions of the first topic answered today → "Em andamento"
 *   zz-plano-muitas@cenario.test   12 h 30 a day (≈ 49 activities), progress today (below)
 * "Progress today" = what a student would leave by studying: every question of the first topic answered right and its
 * Revalida Up concluded (→ "Concluídas hoje"), two questions of the second topic (→ "Em andamento"), two minutes of a
 * MedVoice heard (→ "Em andamento"). Written into the same tables the players write.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { register } from "node:module";

// The plan loader is server code ("server-only" marker): outside Next the marker is an empty module.
register("data:text/javascript," + encodeURIComponent(
  'export async function resolve(s, c, n) { return s === "server-only" ? { url: "data:text/javascript,", shortCircuit: true } : n(s, c); }',
));

const ROOT = path.resolve(import.meta.dirname, "..");
const DB_URL = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const PASSWORD = "Plano-visual-2026!";
const COHORT_SLUG = "revalida-2027-1";

type Profile = { key: string; email: string; dailyMinutes: number; progress: "none" | "some" | "full"; noSimulado?: boolean };
const PROFILES: Profile[] = [
  { key: "poucas", email: "zz-plano-poucas@cenario.test", dailyMinutes: 120, progress: "none", noSimulado: true },
  { key: "medias", email: "zz-plano-medias@cenario.test", dailyMinutes: 420, progress: "some" },
  { key: "muitas", email: "zz-plano-muitas@cenario.test", dailyMinutes: 750, progress: "full" },
];

function loadLocalEnv(): void {
  const file = path.join(ROOT, "app", ".env.development.local");
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^(NEXT_PUBLIC_SUPABASE_URL|SUPABASE_SECRET_KEY)=(.*)$/);
    if (m) process.env[m[1]] = m[2].trim().replace(/^"|"$/g, "");
  }
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid");
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error(`Refusing: the API URL is not local (${url.hostname}).`);
  }
  if (!["127.0.0.1", "localhost"].includes(new URL(DB_URL).hostname)) throw new Error("Refusing: database not local.");
  if (!process.env.SUPABASE_SECRET_KEY) throw new Error("SUPABASE_SECRET_KEY missing in app/.env.development.local");
}

async function main() {
  loadLocalEnv();
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const { getDerivedPlanForUser } = await import("@/lib/study-plan/fetch");
  const { groupDay, visibleSplit } = await import("@/lib/study-plan/group-day");
  const admin = createAdminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const clean = process.argv.includes("--limpar");
  try {
    for (const p of PROFILES) {
      const [old] = await sql`SELECT id FROM auth.users WHERE email = ${p.email}`;
      if (old) {
        const { error } = await admin.auth.admin.deleteUser(old.id);
        if (error) throw error;
        console.log(`deleted ${p.email}`);
      }
    }
    if (clean) return;

    const [cohort] = await sql`SELECT id, test_date FROM cohorts WHERE slug = ${COHORT_SLUG}`;
    if (!cohort) throw new Error(`turma ${COHORT_SLUG} not found`);

    for (const p of PROFILES) {
      const { data, error } = await admin.auth.admin.createUser({
        email: p.email, password: PASSWORD, email_confirm: true,
        user_metadata: { display_name: `Teste plano ${p.key}` },
      });
      if (error || !data.user) throw error ?? new Error("createUser");
      const uid = data.user.id;
      await sql`UPDATE profiles SET display_name = ${`Teste plano ${p.key}`}, onboarding_seen_at = now() WHERE id = ${uid}`;
      await sql`INSERT INTO user_cohort_memberships (user_id, cohort_id, access_level) VALUES (${uid}, ${cohort.id}, 'completo')`;
      await sql`
        INSERT INTO study_plans (user_id, welcomed_at, available_days, recurring_off_days, daily_minutes)
        VALUES (${uid}, now(), 127, 0, ${p.dailyMinutes})
        ON CONFLICT (user_id) DO UPDATE SET welcomed_at = now(), available_days = 127, recurring_off_days = 0,
          daily_minutes = ${p.dailyMinutes}`;
      if (p.noSimulado) {
        await sql`UPDATE study_plans SET preferred_content_types = array_remove(preferred_content_types, 'simulado') WHERE user_id = ${uid}`;
      }

      if (p.progress === "some") {
        const plan = await getDerivedPlanForUser(uid);
        const t1 = (plan?.items ?? []).find((i) => i.topicId != null)?.topicId;
        if (t1 != null) {
          const qs = await sql`
            SELECT l.question_id, l.page_id, pg.specialty_id FROM topic_question_links l JOIN pages pg ON pg.id = l.page_id
             WHERE l.topic_id = ${t1} ORDER BY l.question_id LIMIT 5`;
          for (const q of qs) {
            await sql`INSERT INTO quiz_attempts (user_id, question_id, page_id, specialty_id, is_correct, created_at, study_topic_id)
                      VALUES (${uid}, ${q.question_id}, ${q.page_id}, ${q.specialty_id}, true, ${new Date(Date.now() - 60_000)}, ${t1})`;
          }
        }
      }
      if (p.progress === "full") {
        const plan = await getDerivedPlanForUser(uid);
        const topicItems = (plan?.items ?? []).filter((i) => i.topicId != null);
        const topics = [...new Set(topicItems.map((i) => i.topicId as number))];
        const now = new Date();
        // 1st topic: every question answered right + its Revalida Up concluded → "Concluídas hoje".
        const [t1, t2] = topics;
        if (t1 != null) {
          const qs = await sql`
            SELECT l.question_id, l.page_id, pg.specialty_id FROM topic_question_links l JOIN pages pg ON pg.id = l.page_id
             WHERE l.topic_id = ${t1}`;
          let k = 0;
          for (const q of qs) {
            const at = new Date(now.getTime() - (qs.length - k++) * 70_000);
            await sql`INSERT INTO quiz_attempts (user_id, question_id, page_id, specialty_id, is_correct, created_at, study_topic_id)
                      VALUES (${uid}, ${q.question_id}, ${q.page_id}, ${q.specialty_id}, true, ${at}, ${t1})`;
          }
          const ru = topicItems.find((i) => i.topicId === t1 && i.kind === "revalida_up");
          if (ru?.pageId) {
            const [lesson] = await sql`SELECT id FROM lessons WHERE page_id = ${ru.pageId} ORDER BY position LIMIT 1`;
            if (lesson) {
              await sql`INSERT INTO lesson_completions (user_id, lesson_id, page_id, completed_at)
                        VALUES (${uid}, ${lesson.id}, ${ru.pageId}, ${new Date(now.getTime() - 60_000)})`;
            }
          }
        }
        // 2nd topic: two questions → "Em andamento".
        if (t2 != null) {
          const qs = await sql`
            SELECT l.question_id, l.page_id, pg.specialty_id FROM topic_question_links l JOIN pages pg ON pg.id = l.page_id
             WHERE l.topic_id = ${t2} ORDER BY l.question_id LIMIT 2`;
          for (const q of qs) {
            await sql`INSERT INTO quiz_attempts (user_id, question_id, page_id, specialty_id, is_correct, created_at, study_topic_id)
                      VALUES (${uid}, ${q.question_id}, ${q.page_id}, ${q.specialty_id}, true, ${new Date(now.getTime() - 30_000)}, ${t2})`;
          }
        }
        // A MedVoice further down the list: two minutes heard → "Em andamento".
        const audio = topicItems.find((i) => i.kind === "audio" && i.topicId !== t1 && i.topicId !== t2);
        const lessonId = audio ? Number(audio.href.split("#section-")[1]) : NaN;
        if (Number.isFinite(lessonId)) {
          await sql`INSERT INTO lesson_progress (user_id, lesson_id, position_seconds) VALUES (${uid}, ${lessonId}, 120)
                    ON CONFLICT (user_id, lesson_id) DO UPDATE SET position_seconds = 120`;
        }
      }

      const plan = await getDerivedPlanForUser(uid);
      const items = plan?.items ?? [];
      const blocks = groupDay(items);
      const split = visibleSplit(blocks);
      const statuses = items.reduce<Record<string, number>>((acc, i) => {
        const s = i.status ?? "fixed";
        acc[s] = (acc[s] ?? 0) + 1;
        return acc;
      }, {});
      console.log(
        `${p.email}: ${items.length} activities in ${blocks.filter((b) => b.type === "topic").length} topics, ` +
        `${plan?.totalEstimatedMinutes ?? 0} min left today; shown at once ${split.head.length + split.tail.length} blocks, ` +
        `behind the button ${split.hidden.length}; status ${JSON.stringify(statuses)}; ` +
        `concluded today ${(plan?.doneToday ?? []).map((d) => `${d.title}/${d.kind}`).join(", ") || "none"}`,
      );
      if (process.argv.includes("--detalhe")) {
        for (const i of items) console.log(`    ${i.topicId ?? "-"} ${i.kind} ${i.status ?? "fixed"} ~${i.estimatedMinutes} ${i.title} | ${i.subtitle}`);
      }
    }
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error("FAILED —", e instanceof Error ? e.message : e);
  process.exit(1);
});
