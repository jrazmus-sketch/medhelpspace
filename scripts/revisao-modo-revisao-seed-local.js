#!/usr/bin/env node
/**
 * LOCAL-ONLY seed for checking "Modo revisão" (Karina 2026-12-04) by eye.
 *
 *   node scripts/revisao-modo-revisao-seed-local.js
 *
 * Creates (or resets) the test account revisao-modo@local.test / Teste-Revisao-2026 in the local turma
 * `teste-60d-local` (exam 19/12/2026 → MedHelp 60D open), and gives it a Revisão with:
 *   - 7 MemoreCards themes due (2 overdue, 5 due today) across specialties — "Reler MemoreCards";
 *   - 2 MemoreCards themes due later (must NOT be listed);
 *   - 3 Fórmula MedHelp pages chosen for review and due today — "Reler Fórmula MedHelp";
 *   - 1 Fórmula page chosen but NOT due (due in 5 days) and 1 never chosen: the pages to open with a stale
 *     ?revisao=1 (Karina 2026-12-06) — they must show the ordinary STUDY page, with "Concluir leitura" and "Quero revisar".
 * Re-running resets that account's MemoreCards/Fórmula rows to the same state (only that account is touched).
 *
 * Refuses any database that is not 127.0.0.1 / localhost. Never point it at production.
 */
const fs = require("node:fs");
const path = require("node:path");
const postgres = require("postgres");

const DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const EMAIL = "revisao-modo@local.test";
const PASSWORD = "Teste-Revisao-2026";
const COHORT = "teste-60d-local";

function isLocal(url) {
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost";
  } catch {
    return false;
  }
}

function localEnv() {
  const file = path.join(__dirname, "..", "app", ".env.development.local");
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return env;
}

/** "Aborto Revalida Up" → "Aborto" (as the app shows it). */
const theme = (title) => title.replace(/\s*revalida\s*up\s*$/i, "").trim();

/** BR day key (America/Sao_Paulo) shifted by `days`. */
function brDay(days = 0) {
  const d = new Date(Date.now() + days * 86400000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
  }).format(d);
}

async function ensureUser(env) {
  const base = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!base || !isLocal(base) || !key)
    throw new Error("app/.env.development.local must point at the LOCAL stack");
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  const list = await fetch(`${base}/auth/v1/admin/users?per_page=1000`, {
    headers,
  }).then((r) => r.json());
  const found = (list.users ?? []).find((u) => u.email === EMAIL);
  if (found) {
    await fetch(`${base}/auth/v1/admin/users/${found.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ password: PASSWORD, email_confirm: true }),
    });
    return found.id;
  }
  const res = await fetch(`${base}/auth/v1/admin/users`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email: EMAIL,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { display_name: "Revisão Teste" },
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`create user: ${JSON.stringify(body)}`);
  return body.id;
}

(async () => {
  if (!isLocal(DB_URL)) {
    console.error(
      "Refused: this seed runs only against the LOCAL database (127.0.0.1 / localhost).",
    );
    process.exit(1);
  }
  const env = localEnv();
  const userId = await ensureUser(env);
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const today = brDay(0);
    const [cohort] = await sql`SELECT id FROM cohorts WHERE slug = ${COHORT}`;
    if (!cohort) throw new Error(`local turma ${COHORT} not found`);

    // Themes with cards, alphabetical, one per specialty first so the list crosses specialties.
    const themes = await sql`
      SELECT DISTINCT ON (p.title) p.id, p.title, s.slug AS spec
      FROM memorecard_items mi
      JOIN pages p ON p.id = mi.topic_page_id
      JOIN specialties s ON s.id = p.specialty_id
      WHERE p.view = 'revalida-up' AND p.status = 'publish'
      ORDER BY p.title`;
    const formula = await sql`
      SELECT p.id, p.title, p.slug, s.slug AS spec FROM pages p JOIN specialties s ON s.id = p.specialty_id
      WHERE p.view = 'formula' AND p.status = 'publish'
      ORDER BY p.title LIMIT 5`;
    if (themes.length < 9)
      throw new Error(`only ${themes.length} themes with cards locally`);

    await sql.begin(async (tx) => {
      await tx`UPDATE profiles SET role = 'member', display_name = 'Revisão Teste' WHERE id = ${userId}`;
      await tx`DELETE FROM user_cohort_memberships WHERE user_id = ${userId}`;
      await tx`INSERT INTO user_cohort_memberships (user_id, cohort_id, access_level) VALUES (${userId}, ${cohort.id}, 'completo')`;
      await tx`DELETE FROM review_schedule WHERE user_id = ${userId} AND item_type IN ('memorecard', 'formula')`;
      for (const [i, t] of themes.slice(0, 9).entries()) {
        // 0–1 overdue (2 days), 2–6 due today, 7–8 due in 5 days (not listed).
        const due = i < 2 ? brDay(-2) : i < 7 ? today : brDay(5);
        await tx`
          INSERT INTO review_schedule (user_id, item_type, item_id, repetitions, interval_days, due_date, last_reviewed_at)
          VALUES (${userId}, 'memorecard', ${t.id}, 1, 3, ${due}, now() - interval '3 days')`;
      }
      // formula[0..2]: chosen and due today; [3]: chosen, due in 5 days; [4]: never chosen (no row at all).
      for (const [i, f] of formula.slice(0, 4).entries()) {
        await tx`
          INSERT INTO review_schedule (user_id, item_type, item_id, repetitions, interval_days, due_date, last_reviewed_at)
          VALUES (${userId}, 'formula', ${f.id}, 1, 3, ${i < 3 ? today : brDay(5)}, now() - interval '3 days')`;
      }
    });

    console.log(
      `Account: ${EMAIL} / ${PASSWORD} (turma ${COHORT}, MedHelp 60D open)`,
    );
    console.log(
      "Reler MemoreCards — expected list order (overdue first, then alphabetical):",
    );
    const listed = themes
      .slice(0, 7)
      .map((t, i) => ({ ...t, due: i < 2 ? brDay(-2) : today }));
    listed
      .sort((a, b) =>
        a.due < b.due
          ? -1
          : a.due > b.due
            ? 1
            : a.title.localeCompare(b.title, "pt-BR", { sensitivity: "base" }),
      )
      .forEach((t, i) =>
        console.log(`  ${i + 1}. ${theme(t.title)} (${t.spec}, due ${t.due})`),
      );
    console.log(
      "Not listed (due later):",
      themes
        .slice(7, 9)
        .map((t) => theme(t.title))
        .join(", "),
    );
    const url = (f, flag) => `/app/${f.spec}/${f.slug}${flag ? "?revisao=1" : ""}`;
    console.log("Reler Fórmula MedHelp (due today):");
    formula
      .slice(0, 3)
      .forEach((f) => console.log(`  ${f.title}: ${url(f, true)}  (review mode)  |  ${url(f, false)}  (study)`));
    if (formula[3])
      console.log(`Chosen, due in 5 days: ${url(formula[3], true)}  (stale flag -> must show STUDY)`);
    if (formula[4])
      console.log(`Never chosen: ${url(formula[4], true)}  (stale flag -> must show STUDY)`);
  } finally {
    await sql.end();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
