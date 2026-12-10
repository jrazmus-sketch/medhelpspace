/**
 * "Modo revisão" (Karina 2026-12-04 + follow-up 05/12): a MemoreCards theme or a Fórmula MedHelp page opened FROM
 * the Revisão page is a review session —
 *   - the last card offers "Concluir revisão" (never "Próximo tema", which sent the student to the next theme of the
 *     SPECIALTY: Abdome Agudo Vascular → Apendicite instead of → Aborto);
 *   - only the click on "Concluir revisão" records the review; reaching the last card / the footer does not;
 *   - one click = one record (no duplicates), by the existing ladder (no algorithm change);
 *   - then "Próxima revisão" = the next item of the student's REVIEW list, across specialties;
 *   - the Estudar path (no ?revisao=1) is unchanged, "Próximo tema" included.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  REVIEW_LABELS,
  canConclude,
  initialReviewState,
  isReviewParam,
  memorecardForward,
  nextReview,
  orderRereadQueue,
  reachingEndCompletes,
  remainingAfter,
  reviewSessionFrom,
  stateAfterConclude,
  withReviewParam,
  type RereadQueueItem,
} from "@/lib/review/review-mode";

const src = (...p: string[]) =>
  readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");

const item = (
  pageId: number,
  title: string,
  due: string,
  spec = "x",
): RereadQueueItem => ({
  pageId,
  title,
  due,
  href: withReviewParam(`/app/memorecards/${spec}?tema=t${pageId}`),
});

// ── Next-review ordering ──────────────────────────────────────────────────────────────────────────────────────────

test("her example: after Abdome Agudo Vascular comes Aborto (the review list), not Apendicite (the specialty)", () => {
  const queue = orderRereadQueue([
    item(5, "Amenorreia", "2026-12-04", "ginecologia"),
    item(2, "Aborto", "2026-12-04", "obstetricia"),
    item(4, "Alimentação Complementar", "2026-12-04", "pediatria"),
    item(1, "Abdome Agudo Vascular", "2026-12-04", "cirurgia-geral"),
    item(3, "Aleitamento Materno", "2026-12-04", "pediatria"),
  ]);
  assert.deepEqual(
    queue.map((q) => q.title),
    [
      "Abdome Agudo Vascular",
      "Aborto",
      "Aleitamento Materno",
      "Alimentação Complementar",
      "Amenorreia",
    ],
  );
  assert.equal(nextReview(queue, 1)?.title, "Aborto");
  assert.match(
    nextReview(queue, 1)!.href,
    /obstetricia\?tema=t2&revisao=1$/,
    "across specialties, still in review mode",
  );
  assert.equal(nextReview(queue, 4)?.title, "Amenorreia");
});

test("the list order: oldest due first, then pt-BR title (accents ignored), then id", () => {
  const q = orderRereadQueue([
    item(10, "Câncer de Esôfago", "2026-12-05"),
    item(11, "Cancer Colorretal", "2026-12-05"),
    item(12, "Zika", "2026-12-01"),
    item(14, "Asma", "2026-12-05"),
    item(13, "Asma", "2026-12-05"),
  ]);
  assert.deepEqual(
    q.map((x) => x.pageId),
    [12, 13, 14, 11, 10],
  );
});

test("past the end, Próxima revisão wraps to a skipped item; nothing left → null (the all-done confirmation)", () => {
  const queue = [
    item(1, "A", "2026-12-01"),
    item(2, "B", "2026-12-01"),
    item(3, "C", "2026-12-01"),
  ];
  assert.equal(nextReview(queue, 3)?.pageId, 1, "the last one → the first still pending");
  assert.equal(nextReview([item(7, "Só", "2026-12-01")], 7), null);
  assert.equal(nextReview([], 7), null);
  assert.equal(nextReview(queue, 99)?.pageId, 1, "not in the list → its first item");
  assert.equal(remainingAfter(queue, 2), 2);
  assert.deepEqual(reviewSessionFrom(queue, 2), {
    pageId: 2,
    pending: true,
    next: { title: "C", href: queue[2].href },
    remaining: 2,
  });
  assert.equal(reviewSessionFrom(queue, 99).pending, false);
});

test("the Revisão list and Próxima revisão read the SAME ordered queue, every pending item (no cap at 20)", () => {
  const q = src("lib", "review", "queries.ts");
  for (const fn of ["getMemorecardRereadDue", "getFormulaRereadDue"]) {
    const body = q.slice(
      q.indexOf(`export async function ${fn}`),
      q.indexOf("\n}\n", q.indexOf(`export async function ${fn}`)),
    );
    assert.match(body, /return orderRereadQueue\(/, fn);
    assert.match(body, /withReviewParam\(/, `${fn}: its links open the review mode`);
    assert.doesNotMatch(body, /\.limit\(20\)/, fn);
  }
  const page = src("app", "app", "memorecards", "[specialty]", "page.tsx");
  assert.match(
    page,
    /reviewSessionFrom\(await getMemorecardRereadDue\(user\.id\), reviewTheme\.pageId\)/,
  );
  const renderer = src("components", "content", "plain-content-renderer.tsx");
  assert.match(
    renderer,
    /if \(mode === "review"\) reviewSession = reviewSessionFrom\(await getFormulaRereadDue\(user\.id\), pageId\)/,
  );
  const action = src("actions", "review-mode.ts");
  assert.match(action, /const queue = await getMemorecardRereadDue\(userId\);/);
  assert.match(action, /const queue = await getFormulaRereadDue\(userId\);/);
});

// ── The last card ─────────────────────────────────────────────────────────────────────────────────────────────────

test("last card: review mode → Concluir revisão (even on the last theme); study mode → Próximo tema, as before", () => {
  assert.equal(
    memorecardForward({ reviewMode: true, isLastCardOfTheme: true, isLastTheme: false }),
    "concluir-revisao",
  );
  assert.equal(
    memorecardForward({ reviewMode: true, isLastCardOfTheme: true, isLastTheme: true }),
    "concluir-revisao",
  );
  assert.equal(
    memorecardForward({ reviewMode: true, isLastCardOfTheme: false, isLastTheme: true }),
    "proximo",
  );
  // Estudar: unchanged.
  assert.equal(
    memorecardForward({ reviewMode: false, isLastCardOfTheme: true, isLastTheme: false }),
    "proximo-tema",
  );
  assert.equal(
    memorecardForward({ reviewMode: false, isLastCardOfTheme: true, isLastTheme: true }),
    "proximo",
  );
  assert.equal(
    memorecardForward({
      reviewMode: false,
      isLastCardOfTheme: false,
      isLastTheme: false,
    }),
    "proximo",
  );
  assert.equal(REVIEW_LABELS.conclude, "Concluir revisão");
  assert.equal(REVIEW_LABELS.next, "Próxima revisão");
  assert.equal(REVIEW_LABELS.back, "Voltar à revisão");
  assert.equal(REVIEW_LABELS.mode, "Modo revisão");
});

test("the viewer: review mode holds only the theme under review and shows the button with its label on a phone", () => {
  const v = src("components", "content", "memorecards-viewer.tsx");
  assert.match(v, /const one = all\.filter\(\(t\) => t\.pageId === review\.pageId\);/);
  assert.match(v, /forward === "concluir-revisao" \?/);
  // The concluding button shows its text at every width (no "hidden sm:inline" on it).
  const btn = v.slice(
    v.indexOf('forward === "concluir-revisao" ? ('),
    v.indexOf(") : (", v.indexOf('forward === "concluir-revisao" ? (')),
  );
  assert.match(btn, /onClick=\{concludeReview\}/);
  assert.match(btn, /\{REVIEW_LABELS\.conclude\}/);
  assert.doesNotMatch(btn, /hidden sm:inline/);
  // Full screen: the same explicit button.
  assert.match(
    v,
    /finish=\{forward === "concluir-revisao" \? \{ label: REVIEW_LABELS\.conclude, onClick: concludeReview \} : null\}/,
  );
  // A theme of the same specialty reached by "Próxima revisão" starts a fresh viewer.
  assert.match(
    src("app", "app", "memorecards", "[specialty]", "page.tsx"),
    /key=\{review \? `revisao-\$\{review\.pageId\}` : "estudo"\}/,
  );
});

// ── Completion only on the explicit click ─────────────────────────────────────────────────────────────────────────

test("reaching the end records the re-read only outside the review mode", () => {
  assert.equal(reachingEndCompletes(false), true, "Estudar: unchanged");
  assert.equal(reachingEndCompletes(true), false, "Revisão: only the click");
  const v = src("components", "content", "memorecards-viewer.tsx");
  const effect = v.slice(
    v.indexOf("useEffect(() => {\n    if (!reachingEndCompletes(reviewMode)) return;"),
  );
  assert.ok(effect.length > 0, "the last-card enrolment is gated by the review mode");
  assert.ok(effect.indexOf("enrollMemorecardReread(") > 0);
  // → / swipe on the last card in review mode does nothing (never concludes, never goes to the next theme).
  assert.match(
    v,
    /if \(reviewMode && \(reviewDone \|\| isThemeFinished\(seq, pos\)\)\) return;/,
  );
  // Fórmula (Karina 2026-12-06): the review footer is its own component and never mounts the study footer's
  // IntersectionObserver, so reaching the end of the page records nothing there; the study footer keeps its rule.
  const rf = src("components", "content", "formula-review-footer.tsx")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  assert.doesNotMatch(rf, /IntersectionObserver|completeFormulaReread|recordLessonCompletion|setFormulaReviewChoice/);
  const f = src("components", "content", "page-complete-footer.tsx");
  assert.match(f, /const rereadDue = !!review\?\.rereadDue;/);
  assert.doesNotMatch(f, /reviewSession|useConcludeReview|reachingEndCompletes/);
  // The full-screen swipe still goes through onNext (a no-op there); only the finish button concludes.
  const fs = src("components", "content", "memorecards-fullscreen.tsx");
  assert.match(fs, /if \(dir === 1\) onNext\(\);/);
  assert.equal(
    (fs.match(/onClick=\{finish\.onClick\}/g) ?? []).length,
    2,
    "phone row + inline (sm+)",
  );
});

// ── No duplicate completion ───────────────────────────────────────────────────────────────────────────────────────

test("the button sends one request: never while one is out, never after it answered; an error allows a retry", () => {
  const info = { pageId: 1, pending: true, next: null, remaining: 0 };
  const s0 = initialReviewState(info);
  assert.equal(canConclude(s0), true);
  assert.equal(canConclude({ status: "saving" }), false);
  const done = stateAfterConclude(
    { ok: true, recorded: true, next: { title: "Aborto", href: "/x" }, remaining: 4 },
    info,
  );
  assert.deepEqual(done, {
    status: "done",
    recorded: true,
    next: { title: "Aborto", href: "/x" },
    remaining: 4,
  });
  assert.equal(canConclude(done), false);
  assert.equal(
    canConclude(stateAfterConclude(null, info)),
    true,
    "network error → retry",
  );
  assert.equal(
    canConclude(stateAfterConclude({ ok: false, reason: "error" }, info)),
    true,
  );
  // Removed meanwhile ("Já domino isto" elsewhere): done, nothing recorded.
  assert.deepEqual(stateAfterConclude({ ok: false, reason: "not_pending" }, info), {
    status: "done",
    recorded: false,
    next: null,
    remaining: 0,
  });
  // A page opened when nothing is pending shows the done state and no button.
  assert.equal(canConclude(initialReviewState({ ...info, pending: false })), false);
  const hook = src("components", "content", "review-mode.tsx");
  assert.match(hook, /if \(closed\.current\) return;\s+closed\.current = true;/);
  assert.match(hook, /closed\.current = !canConclude\(next\);/);
});

test("the server write: an UPDATE of the one existing row, guarded by what was read — a replay changes nothing", () => {
  // Formatting-proof: one space for any run of whitespace, no trailing comma before a closing bracket.
  const raw = src("actions", "review-mode.ts");
  const a = raw
    .replace(/\s+/g, " ")
    .replace(/,\s*([)}\]])/g, " $1")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")");
  assert.match(raw, /^"use server";/);
  // Only async functions are exported from a "use server" file.
  const exports = raw.match(/^export .*$/gm) ?? [];
  assert.ok(
    exports.length === 2 && exports.every((l) => l.startsWith("export async function ")),
    exports.join("\n"),
  );
  for (const [fn, type] of [
    ["concludeMemorecardReview", "memorecard"],
    ["concludeFormulaReview", "formula"],
  ] as const) {
    const start = a.indexOf(`export async function ${fn}`);
    const end = a.indexOf(" export ", start + 10);
    const body = a.slice(start, end < 0 ? undefined : end);
    assert.doesNotMatch(
      body,
      /\.insert\(|\.upsert\(|\.delete\(/,
      `${fn}: never creates or deletes a row`,
    );
    assert.match(body, new RegExp(`\\.eq\\("item_type", "${type}"\\)`));
    assert.match(
      body,
      /\.update\(\{\s+repetitions: reps \+ 1,\s+interval_days: interval,\s+due_date: due,\s+last_reviewed_at: new Date\(\)\.toISOString\(\),?\s+\}\)/,
    );
    assert.match(
      body,
      /\.eq\("suspended", false\)\s+\.eq\("repetitions", reps\)\s+\.lte\("due_date", today\)/,
      `${fn}: guarded`,
    );
    assert.match(
      body,
      /if \(!current \|\| current\.suspended\) return \{ ok: false, reason: "not_pending" \};/,
    );
    assert.match(
      body,
      /refreshReviewViews\(\);/,
      `${fn}: the Revisão list, counters and badge refresh`,
    );
  }
  // The existing ladders, untouched: MemoreCards cap at the eve; Fórmula never moved, only while offered.
  const mem = a.slice(
    a.indexOf("export async function concludeMemorecardReview"),
    a.indexOf("export async function concludeFormulaReview"),
  );
  assert.match(
    mem,
    /memorecardRereadDue\(reps, today, await examAheadFor\(userId, today\)\)/,
  );
  assert.match(
    mem,
    /if \(toDateKeyBR\(current\.due_date as string\) > today\) return answer\(queue, pageId, false\);/,
  );
  const form = a.slice(a.indexOf("export async function concludeFormulaReview"));
  assert.match(form, /formulaRereadNext\(reps, today\)/);
  assert.match(
    form,
    /if \(!formulaRereadOffered\(toDateKeyBR\(current\.due_date as string\), today, await examAheadFor\(userId, today\)\)\) \{/,
  );
  assert.doesNotMatch(form, /memorecardRereadDue/);
  assert.match(a, /revalidatePath\("\/app", "layout"\)/);
});

// ── The Estudar path is unchanged ─────────────────────────────────────────────────────────────────────────────────

test("the review context is the exact ?revisao=1 — anything else is the normal page", () => {
  assert.equal(isReviewParam("1"), true);
  for (const v of [undefined, null, "", "0", "true", "sim"])
    assert.equal(isReviewParam(v as string | undefined), false, String(v));
  assert.equal(isReviewParam(["1", "0"]), true);
  assert.equal(
    withReviewParam("/app/memorecards/pediatria?tema=asma"),
    "/app/memorecards/pediatria?tema=asma&revisao=1",
  );
  assert.equal(
    withReviewParam("/app/cardiologia/ic-formula"),
    "/app/cardiologia/ic-formula?revisao=1",
  );
  assert.equal(withReviewParam("/app/x#topo"), "/app/x?revisao=1#topo");
});

test("only the Revisão builds review links: no Estudar / 60D / Meu Plano link carries revisao=1", () => {
  const root = path.join(process.cwd(), "src");
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name)) {
        // Code only: comments that EXPLAIN the parameter do not build a link.
        const t = readFileSync(p, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
        if (/revisao=1|withReviewParam\(/.test(t))
          offenders.push(path.relative(root, p).replace(/\\/g, "/"));
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders.sort(), [
    "lib/review/queries.ts",
    "lib/review/review-mode.ts",
  ]);
  // The memorecards page turns the review mode on only for ?revisao=1 on a theme that has cards.
  const page = src("app", "app", "memorecards", "[specialty]", "page.tsx");
  assert.match(
    page,
    /const reviewTheme = isReviewParam\(revisao\) && tema \? ready\.find\(\(t\) => t\.slug === tema\) : undefined;/,
  );
  // The [slug] route passes it only as a flag; PlainContentRenderer uses it only for a Fórmula page in the Revisão.
  assert.match(
    (src("app", "app", "[specialty]", "[slug]", "page.tsx") + src("components", "content", "content-page-view.tsx")),
    /reviewMode=\{isReviewParam\(revisao\)\}/,
  );
  // Without the review prop, the viewer keeps the whole specialty sequence and its "Próximo tema".
  const v = src("components", "content", "memorecards-viewer.tsx");
  assert.match(v, /if \(!review\) return all;/);
  assert.match(
    v,
    /const nextLabel = forward === "proximo-tema" \? "Próximo tema" : "Próximo";/,
  );
});
