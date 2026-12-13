/**
 * Karina 2026-12-06 — final adjustments to the Revisão (items 1 to 6):
 *   1. the Fórmula MedHelp quick tip: not in review mode; in study mode a tip of its own that says how "Quero revisar"
 *      brings the page into the spaced review; "Como ler os resumos" stays on the Resumos;
 *   2. the navigation bar lights "Revisão", not "Estudar", on a content page opened from the Revisão;
 *   3. a Resumo opened from the question session has no "Concluir leitura";
 *   4. a Revalida Up opened from the question session: "Modo revisão" + "Voltar à revisão", no way on to new content,
 *      no completion written, the same destination reached by any other path unchanged;
 *   5. "Não foi possível registrar a resposta. Tente de novo.": the student keeps the chosen option and is NOT sent to
 *      the Resumo / Revalida Up before the answer is confirmed recorded — run against the real server action;
 *   6. "Próxima revisão" opens the next content at the top of the page.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { FakeDb } from "./helpers/fake-supabase";
import { TIPS, COACH_KEYS, GUIDE_GROUPS, TIP_PLACES } from "@/lib/onboarding/tips";
import { QUERO_REVISAR } from "@/lib/review/revisao-escolha";
import {
  REVIEW_LABELS,
  formulaPageMode,
  isReviewNavContext,
  isReviewParam,
  withReviewParam,
} from "@/lib/review/review-mode";
import {
  FRESH_STATE,
  itemKeyOf,
  recordThenLeave,
  sessionReturnTarget,
  shouldGrade,
  withPick,
  withResult,
  withSessionReturnParam,
  type SessionIdentity,
} from "@/lib/review/session-resume";
import { getStudyTypeFromPathname } from "@/lib/page-type";

const src = (...p: string[]) =>
  readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");
const code = (...p: string[]) =>
  src(...p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const root = (...p: string[]) =>
  readFileSync(path.join(process.cwd(), "..", ...p), "utf8").replace(/\r\n/g, "\n");

const DUE: SessionIdentity = { mode: "due", page: null };

// ── The server action, real, on an in-memory stand-in for Supabase (item 5) ───────────────────────────────────────

const U = "00000000-0000-0000-0000-00000000000a";
const db = new FakeDb();
let signedIn: string | null = U;
const file = (...p: string[]) => pathToFileURL(path.join(process.cwd(), ...p)).href;
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: { createClient: async () => db.client(signedIn) },
});
mock.module(file("src", "lib", "supabase", "admin.ts"), {
  namedExports: { createAdminClient: () => db.client(null) },
});
mock.module(file("node_modules", "next", "cache.js"), {
  namedExports: { revalidatePath: () => undefined },
});
// The access seam of the MedHelp 60D independente (Etapa 2) is server-only (cookies, the viewer's enrollments): a full
// student passes straight through, which is the behaviour these tests are about.
mock.module(file("src", "lib", "access", "viewer-access.ts"), {
  namedExports: { getAccessScope: async () => "full" },
});
mock.module(file("src", "lib", "access", "review-scope.ts"), {
  namedExports: { reviewItemAllowedForViewer: async () => true },
});
const study = await import("@/actions/review");

// ── 1. The Fórmula MedHelp quick tip ──────────────────────────────────────────────────────────────────────────────

test("item 1: Fórmula MedHelp has a tip of its own that names \"Quero revisar\"; the Resumos tip is untouched", () => {
  const t = TIPS.formula;
  assert.equal(t.key, "formula");
  assert.ok(COACH_KEYS.has("formula"), "a closed tip can be restored: the key is valid for the API");
  assert.ok(t.body.includes(`**“${QUERO_REVISAR}”**`), "the option is named by its label on the page");
  assert.match(t.body, /revisão espaçada/);
  // Karina's final text, word for word (2026-12-07 00:21Z)
  assert.equal(t.title, "Como usar a Fórmula MedHelp");
  assert.equal(
    t.body,
    "Leia o conteúdo no seu ritmo. Se quiser revisá-lo mais tarde, marque **“Quero revisar”** ao final da página. O conteúdo será incluído na revisão espaçada e aparecerá na página Revisão nas datas programadas.",
  );
  assert.equal(t.reviewNote, "Na Fórmula MedHelp, a inclusão na revisão espaçada é opcional. Você pode desmarcar essa opção quando quiser.");
  // none of the Resumos lines is on it
  assert.doesNotMatch(`${t.title} ${t.body} ${t.reviewNote}`, /Resumos não entram|Concluir e continuar|índice lateral/);
  // "Como ler os resumos" is exactly what it was (Karina: unchanged on the Resumos pages)
  assert.equal(TIPS.lesson.title, "Como ler os resumos");
  assert.equal(
    TIPS.lesson.body,
    "Use o índice lateral para navegar entre as seções. Ao terminar cada uma, toque em **“Concluir e continuar”** para marcá-la como concluída e avançar para a próxima.",
  );
  assert.equal(
    TIPS.lesson.reviewNote,
    "Resumos não entram na Revisão — fixe o conteúdo praticando as **questões e flashcards** do mesmo tema.",
  );
});

test("item 1: the tip is on the central tips page once, with the place where it shows", () => {
  const listed = GUIDE_GROUPS.flatMap((g) => g.keys);
  assert.equal(listed.filter((k) => k === "formula").length, 1);
  assert.equal(TIP_PLACES.formula, "Páginas da Fórmula MedHelp");
  assert.equal(TIP_PLACES.lesson, "Páginas de leitura (Resumos)", "the Resumos tip no longer claims the Fórmula pages");
});

test("item 1: Fórmula STUDY shows the new tip, Fórmula REVIEW shows none, Resumos keep theirs", () => {
  const route = (src("app", "app", "[specialty]", "[slug]", "page.tsx") + src("components", "content", "content-page-view.tsx"));
  const pick = route.slice(route.indexOf("function coachmarkKeyForPage"), route.indexOf("function PageBody"));
  // the route no longer draws the Resumos tip on a Fórmula page …
  assert.match(pick, /case "plain-content":[\s\S]*if \(page\.view === "formula"\) return null;\s+return "lesson";/);
  // … the renderer draws the Fórmula tip, and only when the page is NOT in review mode
  const r = src("components", "content", "plain-content-renderer.tsx");
  assert.match(r, /\{view === "formula" && !reviewSession && <Coachmark coachKey="formula" \/>\}/);
  // reviewSession is non-null exactly when formulaPageMode answers "review"
  assert.match(r, /if \(mode === "review"\) reviewSession = reviewSessionFrom\(/);
  const ok = { reviewParam: true, enrolled: true, pendingNow: true, reviewedToday: false };
  assert.equal(formulaPageMode(ok), "review");
  // a stale ?revisao=1 (nothing to review) is the study page, with its tip
  assert.equal(formulaPageMode({ ...ok, pendingNow: false }), "study");
  assert.equal(formulaPageMode({ ...ok, reviewParam: false }), "study");
  assert.equal(formulaPageMode({ ...ok, enrolled: false }), "study");
  // a Resumo keeps drawing "lesson" from the route; the Fórmula tip is never drawn for another view
  assert.match(pick, /return "lesson";/);
  assert.equal((r.match(/coachKey="formula"/g) ?? []).length, 1);
});

test("item 1: the rows are NEW keys, guarded, data only — and say what tips.ts says", () => {
  const sql = root("schema-patch-revisao-ajustes-finais-2026-12-06.sql");
  const body = sql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(body, /\b(CREATE|ALTER|DROP|TRUNCATE|DELETE|UPDATE|GRANT|REVOKE)\b/i, "data only: inserts, nothing else");
  const inserts = [...body.matchAll(/INSERT INTO site_content \(key, value\)\s+VALUES \(\s*'([^']+)',\s*'([^']+)'\s*\)\s+ON CONFLICT \(key\) DO NOTHING;/g)];
  assert.equal(inserts.length, 3, "three rows, each guarded: an existing row is never overwritten");
  const byKey = Object.fromEntries(inserts.map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(byKey).sort(), ["onboarding.formula.body", "onboarding.formula.review", "onboarding.formula.title"]);
  assert.equal(byKey["onboarding.formula.title"], TIPS.formula.title);
  assert.equal(byKey["onboarding.formula.body"], TIPS.formula.body);
  assert.equal(byKey["onboarding.formula.review"], TIPS.formula.reviewNote);
  assert.doesNotMatch(body, /DO UPDATE/);
  // rollback: only the three keys, and only while they still hold the seeded text (an inline edit survives)
  const rb = root("schema-patch-revisao-ajustes-finais-2026-12-06-rollback.sql").replace(/--[^\n]*/g, "");
  assert.equal((rb.match(/AND value = '/g) ?? []).length, 3);
  assert.doesNotMatch(rb, /onboarding\.(lesson|plano|revisao|memorecards|medhelp)/);
});

// ── 2. Navigation: "Revisão", not "Estudar" ───────────────────────────────────────────────────────────────────────

test("item 2: the marker lights Revisão on a content page only — Fórmula, MemoreCards, a Resumo or a Revalida Up from the session", () => {
  // the pages that carry the marker today
  assert.equal(isReviewNavContext("/app/cardiologia/ic-formula", "1"), true);
  assert.equal(isReviewNavContext("/app/memorecards/cardiologia", "1"), true);
  assert.equal(isReviewNavContext("/app/cardiologia/ic-resumos", "sessao-due"), true);
  assert.equal(isReviewNavContext("/app/cardiologia/ic-revalida-up", "sessao-wrong"), true);
  assert.equal(isReviewNavContext("/app/cardiologia/ic-revalida-up", "sessao-weak"), true);
  assert.equal(isReviewNavContext("/app/cardiologia/ic-resumos", "sessao-pagina-12"), true);
  // the links the app really builds are recognised by the very same rule
  const [, search] = withReviewParam("/app/cardiologia/ic-formula").split("?");
  assert.equal(isReviewNavContext("/app/cardiologia/ic-formula", new URLSearchParams(search).get("revisao")), true);
  const [, s2] = withSessionReturnParam("/app/cardiologia/ic-revalida-up", DUE).split("?");
  assert.equal(isReviewNavContext("/app/cardiologia/ic-revalida-up", new URLSearchParams(s2).get("revisao")), true);
});

test("item 2: normal navigation is untouched — no marker, a wrong marker or another kind of page changes nothing", () => {
  for (const v of [undefined, null, "", "0", "true", "sessao", "sessao-", "sessao-xyz", "sessao-pagina-0", "1 ", ["0", "1"]])
    assert.equal(isReviewNavContext("/app/cardiologia/ic-formula", v as string | undefined), false, String(v));
  // a marker on an address that is not a content page does nothing
  for (const p of ["/app", "/app/plano", "/app/revisao", "/app/memorecards", "/app/a/b/c", "/admin/x/y", "/x/y/z", "/"])
    assert.equal(isReviewNavContext(p, "1"), false, p);
  // the plain Estudar highlight is exactly the old one: the type of the path
  assert.equal(getStudyTypeFromPathname("/app/cardiologia/ic-formula"), "formula");
  assert.equal(getStudyTypeFromPathname("/app/cardiologia/ic-resumos"), "resumos");
});

test("item 2: desktop header and phone bar read the same hook; Estudar gives way, Revisão lights, nothing else moves", () => {
  const hook = code("components", "layout", "use-review-nav.ts");
  assert.match(hook, /useSearchParams\(\)/);
  assert.match(hook, /isReviewNavContext\(pathname, params\?\.get\(REVIEW_PARAM\)\)/);
  assert.doesNotMatch(hook, /localStorage|sessionStorage|fetch\(|useState|useEffect/, "derived from the URL alone, nothing stored");

  const header = code("components", "layout", "member-header.tsx");
  assert.match(header, /const inReview = useReviewNav\(pathname\);\s+const currentType = inReview \? null : getStudyTypeFromPathname\(pathname\);/);
  assert.match(header, /\(exact \? pathname === href : pathname\.startsWith\(href\)\) \|\| \(inReview && href === "\/app\/revisao"\)/);
  assert.match(header, /renderPersonalLink\(link, pathname, link\.href === "\/app\/revisao" \? reviewDueCount : 0, inReview\)/);
  // Estudar's own look is still driven by currentType alone
  assert.match(header, /const active = currentType != null;/);

  const mobile = code("components", "layout", "mobile-nav.tsx");
  assert.match(mobile, /const inReview = useReviewNav\(pathname\);\s+const currentType = inReview \? null : getStudyTypeFromPathname\(pathname\);/);
  assert.match(mobile, /active=\{pathname\.startsWith\("\/app\/revisao"\) \|\| inReview\}/);
  assert.match(mobile, /<MobileEstudarSheet currentType=\{currentType\} \/>/);
  // every other cell keeps its own rule
  assert.match(mobile, /active=\{pathname === "\/app"\}/);
  assert.match(mobile, /active=\{pathname\.startsWith\("\/app\/plano"\)\}/);
});

// ── 3. The Resumo from the session ────────────────────────────────────────────────────────────────────────────────

test("item 3: a Resumo opened from the session has no Concluir leitura (nor Concluído, nor any Concluir revisão); any other way keeps it", () => {
  const f = src("components", "content", "page-complete-footer.tsx");
  // the whole "done / Concluir leitura" block is behind the session flag
  assert.match(
    f,
    /\{!returnToReview &&\s+\(done \? \(\s+<span[^>]*>\s+<Check className="h-4 w-4" \/>\s+Concluído\s+<\/span>\s+\) : \(\s+<button type="button" onClick=\{markComplete\} className=\{PRIMARY\}>\s+<Check className="h-4 w-4" \/>\s+Concluir leitura\s+<\/button>\s+\)\)\}/,
  );
  assert.equal((code("components", "content", "page-complete-footer.tsx").match(/Concluir leitura/g) ?? []).length, 1, "one label, on the button");
  assert.doesNotMatch(code("components", "content", "page-complete-footer.tsx"), /Concluir revisão|REVIEW_LABELS\.conclude/);
  // the way back and nothing that leads on
  assert.match(f, /\{!returnToReview && nextHref && \(/);
  assert.match(f, /← \$\{REVIEW_LABELS\.back\}/);
  // the study footer is otherwise as before: the button still records the one lesson completion
  assert.equal((code("components", "content", "page-complete-footer.tsx").match(/recordLessonCompletion\(/g) ?? []).length, 1);
  // only a Resumo gets the prop, and only for a valid session value
  const r = src("components", "content", "plain-content-renderer.tsx");
  assert.match(r, /const returnToReview = view === "resumos" && sessionReturn \? sessionReturn : null;/);
  assert.equal(sessionReturnTarget("1"), null);
  assert.equal(sessionReturnTarget(undefined), null);
  assert.deepEqual(sessionReturnTarget("sessao-due"), { href: "/app/revisao/sessao" });
});

// ── 4. The Revalida Up from the session ───────────────────────────────────────────────────────────────────────────

test("item 4: the Revalida Up link carries the session, and the page shows Modo revisão + Voltar à revisão", () => {
  // the link
  assert.equal(
    withSessionReturnParam("/app/cardiologia/ic-revalida-up", { mode: "wrong", page: null }),
    "/app/cardiologia/ic-revalida-up?revisao=sessao-wrong",
  );
  assert.deepEqual(sessionReturnTarget("sessao-wrong"), { href: "/app/revisao/sessao?mode=wrong" });
  // the route hands the target to the Revalida Up renderer, which hands it to the player
  const route = (src("app", "app", "[specialty]", "[slug]", "page.tsx") + src("components", "content", "content-page-view.tsx"));
  assert.match(route, /<RevalidaUpRenderer\s+pageId=\{page\.id\}\s+specialtySlug=\{specialtySlug\}\s+sessionReturn=\{sessionReturn\}\s+(planVisit=\{[^}]*\}\s+)?(preview=\{preview\}\s+)?(draftView=\{draftView\}\s+)?\/>/);
  assert.match(src("components", "content", "revalida-up-renderer.tsx"), /returnToReview=\{sessionReturn\}/);
  // the player: the badge + bar, in the slides and in the "no slides" fallback
  const s = src("components", "content", "revalida-up-slides.tsx");
  assert.equal((s.match(/\{returnToReview && <ReviewModeBar href=\{returnToReview\.href\} className="mb-4" \/>\}/g) ?? []).length, 2);
  assert.equal(REVIEW_LABELS.mode, "Modo revisão");
  assert.equal(REVIEW_LABELS.back, "Voltar à revisão");
});

test("item 4: from the session the player offers no way on to new content and writes no completion", () => {
  const s = src("components", "content", "revalida-up-slides.tsx");
  const finish = s.slice(s.indexOf("function FinishRow"));
  const early = finish.slice(finish.indexOf("if (returnToReview) {"), finish.indexOf("return (", finish.indexOf("if (returnToReview) {") + 30));
  assert.match(early, /href=\{returnToReview\.href\}/);
  assert.match(early, /← \{REVIEW_LABELS\.back\}/);
  for (const banned of ["Próximo tema", "Marcar como concluído", "nextHref", "specialtyHref", "onComplete"])
    assert.equal(early.includes(banned), false, `session footer must not contain ${banned}`);
  // the deck finishing does not record the theme as studied from a session visit
  assert.match(s, /if \(doneRef\.current \|\| returnToReview\) return;/);
  assert.match(s, /\[lessonId, pageId, returnToReview(, preview)?\]/);
  // still exactly the writes it always had: one recordLessonCompletion call, in markComplete
  assert.equal((code("components", "content", "revalida-up-slides.tsx").match(/recordLessonCompletion\(/g) ?? []).length, 1);
  assert.doesNotMatch(code("components", "content", "revalida-up-slides.tsx"), /gradeReviewItem|review_schedule|quiz_attempts|enrollMemorecard/);
});

test("item 4: any other way into the Revalida Up is unchanged — null by default, original footer, original completion", () => {
  const r = src("components", "content", "revalida-up-renderer.tsx");
  assert.match(r, /sessionReturn = null,/);
  const s = src("components", "content", "revalida-up-slides.tsx");
  assert.match(s, /returnToReview = null,/);
  // the original footer is still there, word for word, for returnToReview === null
  for (const kept of ["Marcar como concluído", "Tema concluído", "Próximo tema{nextTitle", "← Voltar para {specialtyName}"])
    assert.ok(s.includes(kept), `kept: ${kept}`);
  assert.match(s, /if \(mode === "slides" && isLast\) markComplete\(\);/);
  // the Resumo-only flag of the study route (?revisao=1) never reaches the player
  assert.doesNotMatch(route(), /<RevalidaUpRenderer[^>]*reviewMode/);
  assert.equal(isReviewParam("sessao-due"), false);
});

function route() {
  return (src("app", "app", "[specialty]", "[slug]", "page.tsx") + src("components", "content", "content-page-view.tsx"));
}

// ── 5. Error on recording the answer ──────────────────────────────────────────────────────────────────────────────

test("item 5: record fails (false, rejects or throws) → the student does not leave; confirmed → leaves once", async () => {
  const dest: string[] = [];
  const navigate = () => void dest.push("go");

  assert.equal(await recordThenLeave({ record: async () => false, navigate }), false);
  assert.equal(await recordThenLeave({ record: async () => Promise.reject(new Error("network")), navigate }), false);
  assert.equal(
    await recordThenLeave({
      record: () => {
        throw new Error("sync");
      },
      navigate,
    }),
    false,
  );
  // anything that is not exactly "saved" is not a confirmation (an old action that answered nothing)
  assert.equal(await recordThenLeave({ record: async () => undefined as unknown as boolean, navigate }), false);
  assert.equal(await recordThenLeave({ record: async () => "yes" as unknown as boolean, navigate }), false);
  assert.deepEqual(dest, [], "never navigated while the record was not confirmed");

  assert.equal(await recordThenLeave({ record: async () => true, navigate }), true);
  assert.deepEqual(dest, ["go"], "navigated once, after the confirmation");
});

test("item 5: record, then navigate — never the other way, and the destination is not opened while the write is out", async () => {
  const order: string[] = [];
  let release!: (ok: boolean) => void;
  const write = new Promise<boolean>((res) => (release = res));
  const p = recordThenLeave({
    record: () => {
      order.push("write started");
      return write;
    },
    navigate: () => void order.push("navigate"),
  });
  await Promise.resolve();
  assert.deepEqual(order, ["write started"], "still on the question while the write is out");
  release(true);
  assert.equal(await p, true);
  assert.deepEqual(order, ["write started", "navigate"]);
});

test("item 5: on a failed write the chosen option stays, nothing is recorded, and a retry records ONE row and then leaves", async () => {
  db.tables = {};
  db.log = [];
  signedIn = U;
  const KEY = itemKeyOf({ kind: "quiz", id: 900 });
  let state = withPick(FRESH_STATE, KEY, 2); // the student chose alternative C
  const opened: string[] = [];
  const href = withSessionReturnParam("/app/cardiologia/ic-resumos", DUE);

  // exactly the composition of review-session.tsx: record through the real action (once per answer), THEN navigate
  async function tap(): Promise<boolean> {
    return recordThenLeave({
      record: async () => {
        if (shouldGrade(state, KEY)) {
          const ok = await study.gradeReviewItem("quiz_question", 900, "incorrect", 3).catch(() => false);
          if (!ok) return false;
          state = withResult(state, KEY, "incorrect");
        }
        return true;
      },
      navigate: () => void opened.push(href),
    });
  }

  // 1. the database refuses the write
  db.failWrites = true;
  assert.equal(await tap(), false);
  assert.deepEqual(opened, [], "not sent to the Resumo");
  assert.equal(state.picks[KEY], 2, "the selected alternative is kept");
  assert.equal(KEY in state.results, false, "the answer is not marked as recorded …");
  assert.equal(shouldGrade(state, KEY), true, "… so the next tap (or Próximo) tries again");
  assert.equal(db.find("review_schedule", { user_id: U, item_type: "quiz_question", item_id: 900 }).length, 0);

  // 2. signed out (session expired): the action says so, the student stays
  db.failWrites = false;
  signedIn = null;
  assert.equal(await tap(), false);
  assert.deepEqual(opened, []);
  assert.equal(state.picks[KEY], 2);

  // 3. back online: one write, then the Resumo opens
  signedIn = U;
  assert.equal(await tap(), true);
  assert.deepEqual(opened, [href]);
  assert.equal(state.picks[KEY], 2);
  assert.equal(state.results[KEY], "incorrect");
  const rows = db.find("review_schedule", { user_id: U, item_type: "quiz_question", item_id: 900 });
  assert.equal(rows.length, 1, "one row");
  const once = { repetitions: rows[0].repetitions, interval_days: rows[0].interval_days, lapses: rows[0].lapses };

  // 4. a second tap (back from the Resumo, "Próximo"): no new write, the schedule does not take a second step
  assert.equal(await tap(), true);
  assert.equal(db.find("review_schedule", { user_id: U, item_type: "quiz_question", item_id: 900 }).length, 1);
  const again = db.find("review_schedule", { user_id: U, item_type: "quiz_question", item_id: 900 })[0];
  assert.deepEqual({ repetitions: again.repetitions, interval_days: again.interval_days, lapses: again.lapses }, once);
  assert.equal(db.writesTo("review_schedule").length, 1, "exactly one write to the schedule in the whole scenario");
  assert.equal(db.writesTo("lesson_completions").length + db.writesTo("quiz_attempts").length, 0);
});

test("item 5: the component navigates only through recordThenLeave, keeps the pick in the session state and shows the approved message", () => {
  const c = src("components", "content", "review-session.tsx");
  const link = c.slice(c.indexOf("function RemediationLink"));
  assert.equal((link.match(/router\.push\(/g) ?? []).length, 1, "one navigation");
  assert.match(
    link,
    /const left = await recordThenLeave\(\{\s+record: \(\) => onBeforeLeave\(result, true\),\s+navigate: \(\) => router\.push\(href\),[^\n]*\n\s+\}\);\s+if \(!left\) \{\s+setBusy\(false\);\s+setFailed\(true\);\s+\}/,
  );
  assert.match(link, /Não foi possível registrar a resposta\. Tente de novo\./);
  // a new-tab tap that fails says so too (the student stays here with the option)
  assert.match(link, /function recordInBackground\(\) \{[\s\S]*?if \(!ok\) setFailed\(true\);[\s\S]*?\(\) => setFailed\(true\)/);
  // the option chosen lives in the session state, set on the tap of the alternative, before any record …
  assert.match(c, /onPick=\{\(i\) => update\(\(s\) => withPick\(s, itemKey\(current\), i\)\)\}/);
  // … and a failed record returns BEFORE it touches the state (no result, no pick change)
  const rec = c.slice(c.indexOf("const recordForLeaving"), c.indexOf("const suspend"));
  assert.ok(rec.indexOf("if (!ok) return false;") < rec.indexOf("update((s) => withResult(s, key, result))"));
  assert.doesNotMatch(rec, /picks|withPick|startRetry/);
  // and the retry may write again: a failed write is dropped from the in-flight map
  assert.match(c, /void p\.then\(\(ok\) => \{\s+if \(!ok\) writes\.current\.delete\(key\);\s+\}\);/);
  // the picks are cleared by one thing only: the explicit "Refazer as erradas"
  assert.equal([...code("lib", "review", "session-resume.ts").matchAll(/delete picks\[[^\]]+\]/g)].length, 1);
});

// ── 6. "Próxima revisão" opens at the top ─────────────────────────────────────────────────────────────────────────

test("item 6: the review content scrolls to the top when it opens — Fórmula and MemoreCards, once per content", () => {
  const s = src("components", "content", "scroll-to-top.tsx");
  assert.match(s, /useEffect\(\(\) => \{\s+window\.scrollTo\(\{ top: 0, left: 0, behavior: "instant" \}\);\s+\}, \[\]\);/);
  assert.doesNotMatch(code("components", "content", "scroll-to-top.tsx"), /fetch\(|sessionStorage|localStorage|useState|use server/);

  const r = src("components", "content", "plain-content-renderer.tsx");
  // Fórmula: only in review mode, keyed by the page so the next one runs it again
  assert.match(r, /\{reviewSession && <ScrollToTopOnMount key=\{`topo-\$\{pageId\}`\} \/>\}/);
  const v = src("components", "content", "memorecards-viewer.tsx");
  assert.match(v, /\{reviewMode && <ScrollToTopOnMount \/>\}/);
  // the viewer is remounted per theme in review mode, so the scroll runs for each next theme
  assert.match(src("app", "app", "memorecards", "[specialty]", "page.tsx"), /key=\{review \? `revisao-\$\{review\.pageId\}` : "estudo"\}/);
  // the study pages never get it
  assert.doesNotMatch(code("components", "content", "page-complete-footer.tsx"), /ScrollToTop/);
});

test("item 6: 'Próxima revisão' is still a plain link to the next item, and the review footers gained no effect of their own", () => {
  const rm = code("components", "content", "review-mode.tsx");
  assert.match(rm, /<Link href=\{state\.next\.href\} className=\{PRIMARY\}>\s+\{REVIEW_LABELS\.next\}/);
  // the Fórmula review footer must stay effect-free (revisao-formula-modo-estudo-e-revisao.test.ts)
  assert.doesNotMatch(code("components", "content", "formula-review-footer.tsx"), /useEffect|IntersectionObserver|ScrollToTop/);
  assert.equal(REVIEW_LABELS.next, "Próxima revisão");
});
