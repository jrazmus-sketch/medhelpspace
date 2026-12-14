import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

// Sales-page indicators without redundant copies (Karina 2026-12-14, 1a275ad6dbb5d43d).
// Database side: checked on the production copy before publication (parsed/indicadores-2026-12-14).

const root = path.resolve(process.cwd(), "..");
const patch = readFileSync(path.join(root, "schema-patch-landing-contagens-2026-12-14.sql"), "utf8");
const rollback = readFileSync(path.join(root, "schema-patch-landing-contagens-2026-12-14-rollback.sql"), "utf8");
const stats = readFileSync(path.join(root, "app", "src", "lib", "landing", "stats.ts"), "utf8");
const showcase = readFileSync(path.join(root, "app", "src", "components", "landing", "system-showcase.tsx"), "utf8");

test("official questions count once per exam_questions row (edition + number)", () => {
  assert.match(patch, /count\(\*\) filter \(where q\.exam_question_id is null\)\s*\+ count\(distinct q\.exam_question_id\)/);
  assert.match(patch, /p\.status = 'publish'/);
  assert.match(patch, /q\.archived_at is null/);
});

test("a flashcard counts once only when question, answer and image are identical", () => {
  assert.match(patch, /count\(distinct \(f\.text, f\.answer, coalesce\(f\.image_url, ''\)\)\)/);
});

test("the function only counts: no update, delete or archive of content", () => {
  const fn = patch.slice(patch.indexOf("create or replace function"), patch.indexOf("revoke all"));
  assert.doesNotMatch(fn, /\b(update|delete|insert)\b/i);
  assert.match(patch, /revoke all on function public\.landing_content_counts\(\) from public, anon, authenticated/);
  assert.match(patch, /grant execute on function public\.landing_content_counts\(\) to service_role/);
});

test("the tagline keeps Karina's sentence and only the typed number becomes {flashcards}", () => {
  assert.match(patch, /set value = '\{flashcards\} flashcards que voltam no momento certo\.'/);
  assert.match(patch, /and value = '5\.385 flashcards que voltam no momento certo\.'/);
  assert.match(rollback, /set value = '5\.385 flashcards que voltam no momento certo\.'/);
  assert.match(rollback, /drop function if exists public\.landing_content_counts\(\)/);
  // The band and the sentence read the same value.
  assert.match(showcase, /taglineVars = \{ flashcards: stats\.flashcards\.toLocaleString\("pt-BR"\) \}/);
});

test("stats.ts reads questoes and flashcards from the function, others unchanged", () => {
  assert.match(stats, /admin\.rpc\("landing_content_counts"\)/);
  assert.doesNotMatch(stats, /from\("flashcard_items"\)/);
  assert.doesNotMatch(stats, /from\("quiz_questions"\)/);
  assert.match(stats, /\.not\("audio_url", "is", null\)/);
  assert.match(stats, /\.neq\("slug", "outros"\)/);
  assert.match(stats, /flashcards: 5277/);
  assert.match(stats, /questoes: 5275/);
});
