/**
 * Karina 2026-12-06, item 1: the Fórmula MedHelp page keeps ONE structure — same route, same content — and shows
 * the controls that fit HOW the student got there:
 *   - study mode (Estudar, MedHelp 60D, Meu Plano — anything that is not the Revisão page): exactly the footer it
 *     always had ("Concluir leitura", "Quero revisar", "Próximo tópico"…);
 *   - review mode (the Revisão page's link only): "Modo revisão", "Concluir revisão", "Voltar à revisão", and NO
 *     "Concluir leitura" and NO "Quero revisar".
 * Hiding is presentation only: the choice, the schedule and the lesson completion are never touched (the writes are
 * covered, against the real actions, in revisao-releitura-sem-duplicidade.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  REVIEW_LABELS,
  formulaPageMode,
  isReviewParam,
  withReviewParam,
} from "@/lib/review/review-mode";

const src = (...p: string[]) =>
  readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");

/** The code of a file, without its comments (a comment that EXPLAINS a rule is not the rule). */
const code = (...p: string[]) =>
  src(...p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// ── Which mode: the access origin, with the flag made robust ──────────────────────────────────────────────────────

test("study is the default: only ?revisao=1 on a page the student chose to review, with a review to do, turns review on", () => {
  const base = { reviewParam: true, enrolled: true, pendingNow: true, reviewedToday: false };
  assert.equal(formulaPageMode(base), "review", "Revisão link, due today");
  // No flag → study, whatever the schedule says (Estudar, 60D, Meu Plano, "Próximo tópico", a plain bookmark).
  for (const pendingNow of [true, false])
    for (const reviewedToday of [true, false])
      assert.equal(
        formulaPageMode({ reviewParam: false, enrolled: true, pendingNow, reviewedToday }),
        "study",
        `no flag, pending=${pendingNow}, reviewedToday=${reviewedToday}`,
      );
  // Flag but not in the student's review (never chose it, or took it out): a stale link is just the study page.
  assert.equal(formulaPageMode({ ...base, enrolled: false }), "study");
  assert.equal(formulaPageMode({ ...base, enrolled: false, pendingNow: false, reviewedToday: true }), "study");
});

test("a stale ?revisao=1 cannot hide the study controls: nothing to review and not reviewed today → study", () => {
  // The link kept in the history from days ago: the re-read is not due, it was not concluded today.
  assert.equal(
    formulaPageMode({ reviewParam: true, enrolled: true, pendingNow: false, reviewedToday: false }),
    "study",
  );
  // Right after "Concluir revisão" the list refreshes and the re-read is no longer due — the page keeps the
  // review controls (and the confirmation) instead of flipping to the study footer under the student's eyes.
  assert.equal(
    formulaPageMode({ reviewParam: true, enrolled: true, pendingNow: false, reviewedToday: true }),
    "review",
  );
});

test("the flag is exactly ?revisao=1; nothing else the platform builds carries it", () => {
  assert.equal(isReviewParam("1"), true);
  for (const v of [undefined, "", "0", "true", "sessao-due", "1 ", ["0", "1"]])
    assert.equal(isReviewParam(v as string | undefined), false, String(v));
  assert.equal(withReviewParam("/app/cardiologia/ic-formula"), "/app/cardiologia/ic-formula?revisao=1");
  // The Revisão's Fórmula list is the one place whose links carry it …
  const q = src("lib", "review", "queries.ts");
  const list = q.slice(q.indexOf("export async function getFormulaRereadDue"), q.indexOf("// ── Stats"));
  assert.match(list, /href: withReviewParam\(ss \? `\/app\/\$\{ss\}\/\$\{p\.slug\}` : `\/app\/\$\{p\.slug\}`\)/);
  // … and the study entrances never build it: the 60D schedule, the hubs, Meu Plano, the sibling links.
  for (const f of [
    ["lib", "medhelp60", "cronograma.ts"],
    ["lib", "page-siblings.ts"],
    ["lib", "study-plan", "derive.ts"],
  ] as const)
    assert.doesNotMatch(code(...f), /revisao=|withReviewParam/, f.join("/"));
});

test("one route, one page: the content route does not fork on the mode — the renderer picks the footer", () => {
  const route = (src("app", "app", "[specialty]", "[slug]", "page.tsx") + src("components", "content", "content-page-view.tsx"));
  assert.match(route, /reviewMode=\{isReviewParam\(revisao\)\}/, "only the flag is passed down");
  assert.equal((route.match(/<PlainContentRenderer/g) ?? []).length, 1, "no second page for review");
  const r = src("components", "content", "plain-content-renderer.tsx");
  // the mode comes from the pure rule …
  assert.match(r, /formulaPageMode\(\{\s+reviewParam: reviewMode,\s+enrolled: true,\s+pendingNow: review\.rereadDue,/);
  assert.match(r, /if \(mode === "review"\) reviewSession = reviewSessionFrom\(await getFormulaRereadDue\(user\.id\), pageId\)/);
  // … and picks ONE footer per render, remounted by key so no state crosses from one mode to the other.
  assert.match(r, /\{reviewSession \? \(\s+<FormulaReviewFooter key=\{`revisao-\$\{pageId\}`\} pageId=\{pageId\} session=\{reviewSession\} \/>\s+\) : \(\s+<PageCompleteFooter\s+key=\{`estudo-\$\{pageId\}`\}/);
  // The content itself is rendered once, the same way, in both modes.
  assert.equal((r.match(/<EditableText/g) ?? []).length, 1);
});

// ── Study mode: nothing changes ───────────────────────────────────────────────────────────────────────────────────

test("study footer: still Concluir leitura → Quero revisar → Próximo tópico → Voltar, with the 2026-11-19 rules, and no review code", () => {
  const f = src("components", "content", "page-complete-footer.tsx");
  const iConcluir = f.indexOf("Concluir leitura");
  const iBox = f.indexOf("<ReviewChoiceBox");
  const iNext = f.indexOf("Próximo tópico{");
  const iBack = f.indexOf("Voltar para {backName}");
  assert.ok(iConcluir > 0 && iBox > iConcluir && iNext > iBox && iBack > iNext, "order on the page");
  // "Quero revisar": mark / unmark, with the action it always had.
  assert.match(f, /setFormulaReviewChoice\(pageId, next\)/);
  assert.match(f, /onChange=\{toggleReview\}/);
  // the due re-read counts when the footer is reached (study mode keeps that rule)
  assert.match(f, /const rereadDue = !!review\?\.rereadDue;/);
  assert.match(f, /void completeFormulaReread\(pageId\)/);
  // "Concluir leitura" writes the lesson completion, as before, and never touches the review choice
  assert.match(f, /recordLessonCompletion\(lessonId, pageId\)/);
  const mark = f.slice(f.indexOf("function markComplete"), f.indexOf("return (", f.indexOf("function markComplete")));
  assert.doesNotMatch(mark, /setFormulaReviewChoice|ReviewChoice/);
  // The review mode lives in its own component: nothing of it in the study footer.
  assert.doesNotMatch(code("components", "content", "page-complete-footer.tsx"), /reviewSession|useConcludeReview|ConcludeReview|Concluir revisão/);
  // Without the Resumo prop the footer is the one it always was (the prop only removes "Próximo tópico" there).
  assert.match(f, /\{!returnToReview && nextHref && \(/);
  assert.match(f, /returnToReview = null,/);
});

test("study mode on the page: the choice box is built for every Fórmula page, whatever the origin", () => {
  const r = src("components", "content", "plain-content-renderer.tsx");
  assert.match(r, /view === "formula" \? \{ chosen: false, rereadDue: false \} : null/);
  assert.match(r, /review = \{ chosen: true, rereadDue: due <= today && formulaRereadOffered\(due, today, await examAheadFor\(user\.id, today\)\) \};/);
  assert.match(r, /review=\{review\}/, "the study footer still receives the choice");
});

// ── Review mode: her list, to the letter ──────────────────────────────────────────────────────────────────────────

test("review footer: Modo revisão badge, Concluir revisão, Voltar à revisão — and none of the study controls", () => {
  assert.equal(REVIEW_LABELS.mode, "Modo revisão");
  assert.equal(REVIEW_LABELS.conclude, "Concluir revisão");
  assert.equal(REVIEW_LABELS.back, "Voltar à revisão");
  const rf = code("components", "content", "formula-review-footer.tsx");
  assert.match(rf, /<ConcludeReviewButton state=\{state\} onConclude=\{\(\) => void conclude\(\)\} \/>/);
  assert.match(rf, /← \{REVIEW_LABELS\.back\}/);
  assert.match(rf, /<ReviewDonePanel kind="formula" state=\{state\} \/>/, "the confirmation + Próxima revisão / Voltar à revisão");
  for (const banned of [
    "Concluir leitura",
    "Concluído",
    "Quero revisar",
    "QUERO_REVISAR",
    "ReviewChoiceBox",
    "Próximo tópico",
    "Voltar para",
    "recordLessonCompletion",
    "setFormulaReviewChoice",
    "completeFormulaReread",
    "IntersectionObserver",
    "nextHref",
  ])
    assert.equal(rf.includes(banned), false, `review footer must not contain "${banned}"`);
  // The badge sits above the content, on the same page.
  const r = src("components", "content", "plain-content-renderer.tsx");
  assert.match(r, /\{reviewSession && <ReviewModeBar className="mb-4" \/>\}/);
  assert.match(code("components", "content", "review-mode.tsx"), /\{REVIEW_LABELS\.mode\}/);
});

test("the review page reads nothing and writes nothing about the study choice, the lesson or Meu Plano", () => {
  const rf = code("components", "content", "formula-review-footer.tsx");
  const rm = code("components", "content", "review-mode.tsx");
  for (const text of [rf, rm]) {
    assert.doesNotMatch(text, /lesson_completions|recordLessonCompletion|medhelp60|study-plan|quiz_attempts/);
  }
  // "Concluir revisão" is the one write, and it only moves the schedule (guarded UPDATE of the one row).
  assert.match(rm, /concludeFormulaReview/);
  // Reaching the end of the page records nothing in review mode: the footer mounts no observer at all.
  assert.doesNotMatch(rf, /useEffect|IntersectionObserver/);
});

test("every way to take the page out of the reviews survives: the Revisão list and, in study mode, the box", () => {
  const list = src("app", "app", "revisao", "formula-reread-list.tsx");
  assert.match(list, /Já domino isto — não revisar mais/);
  assert.match(list, /setFormulaReviewChoice\(pageId, false\)/);
  assert.match(src("components", "content", "page-complete-footer.tsx"), /onChange=\{toggleReview\}/);
});

// ── Mobile-first (375 / 414 / 768 px and desktop) ─────────────────────────────────────────────────────────────────

test("review footer layout: stacked full-width tap targets on a phone, side by side from sm; nothing fixed over the content", () => {
  const rf = src("components", "content", "formula-review-footer.tsx");
  assert.match(rf, /flex w-full flex-col items-stretch gap-3 border-t pt-6 sm:flex-row sm:flex-wrap sm:items-start sm:justify-end/);
  assert.match(rf, /min-h-\[44px\] w-full items-center justify-center/);
  assert.match(rf, /sm:w-auto/);
  const rm = src("components", "content", "review-mode.tsx");
  assert.match(rm, /min-h-11 w-full items-center justify-center gap-1\.5 rounded-lg bg-brand px-4 text-sm font-semibold/);
  // No fixed / sticky / absolute layer: the buttons live in the page flow and reserve their own height.
  for (const f of [rf, rm]) assert.doesNotMatch(f, /\b(fixed|sticky|absolute)\b/);
});

test("the footer is the same on every breakpoint: no hidden-on-mobile control, no text that only shows on desktop", () => {
  const rf = src("components", "content", "formula-review-footer.tsx");
  assert.doesNotMatch(rf, /hidden sm:|sm:hidden|md:hidden|hidden md:/);
});
