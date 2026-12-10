/**
 * Karina 2026-12-06, item 3 — "Revisar o resumo do tema" inside a Revisão QUESTION session:
 *   - the answer is recorded BEFORE the Resumo opens;
 *   - the student's progress and position in the session are kept;
 *   - the Resumo offers "Voltar à revisão" and no "Próximo tópico" (no way into new content from there);
 *   - back in the session: the same question, answered; "Próximo" moves on;
 *   - no duplicate record, no lost progress, no extra step of the spaced-repetition schedule, no Meu Plano change;
 *   - a Resumo opened any other way is unchanged.
 * (The write itself — one row, the existing SM-2 step — is covered against the real action in
 * revisao-releitura-sem-duplicidade.test.ts.)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  FRESH_STATE,
  RETURN_WINDOW_MS,
  advance,
  itemKeyOf,
  parseItems,
  parseSessionReturn,
  parseSnapshot,
  sameSession,
  sessionHref,
  sessionReturnTarget,
  sessionReturnValue,
  shouldGrade,
  shouldResume,
  startRetry,
  storageKeys,
  withPick,
  withResult,
  withSessionReturnParam,
  type SessionIdentity,
  type SessionSnapshot,
  type SessionState,
} from "@/lib/review/session-resume";
import { REMEDIATION_LABELS } from "@/lib/review/remediation";
import { REVIEW_LABELS, isReviewParam } from "@/lib/review/review-mode";

const src = (...p: string[]) =>
  readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");
const code = (...p: string[]) =>
  src(...p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const DUE: SessionIdentity = { mode: "due", page: null };
const WRONG: SessionIdentity = { mode: "wrong", page: null };
const PAGE12: SessionIdentity = { mode: "due", page: 12 };
const q = (id: number) => ({ kind: "quiz", id });
const KEYS = [1, 2, 3, 4].map((i) => itemKeyOf(q(i)));

// ── The link to the Resumo ────────────────────────────────────────────────────────────────────────────────────────

test("the Resumo link carries the session it came from: sessao-due / -wrong / -weak / -pagina-N, and nothing else is believed", () => {
  assert.equal(sessionReturnValue(DUE), "sessao-due");
  assert.equal(sessionReturnValue(WRONG), "sessao-wrong");
  assert.equal(sessionReturnValue({ mode: "weak", page: null }), "sessao-weak");
  assert.equal(sessionReturnValue(PAGE12), "sessao-pagina-12");
  assert.equal(
    withSessionReturnParam("/app/cirurgia-geral/apendicite-resumos", WRONG),
    "/app/cirurgia-geral/apendicite-resumos?revisao=sessao-wrong",
  );
  assert.equal(withSessionReturnParam("/app/x/y#topo", DUE), "/app/x/y?revisao=sessao-due#topo");
  assert.equal(withSessionReturnParam("/app/x/y?s=3", DUE), "/app/x/y?s=3&revisao=sessao-due");
  for (const id of [DUE, WRONG, PAGE12, { mode: "weak", page: null } as SessionIdentity])
    assert.deepEqual(parseSessionReturn(sessionReturnValue(id)), id);
  // junk, other flags and attempts to point somewhere else are not a session return
  for (const v of [undefined, null, "", "1", "sessao", "sessao-", "sessao-x", "sessao-pagina-0", "sessao-pagina-01",
    "sessao-pagina--1", "sessao-pagina-99999999999", "sessao-due ", "SESSAO-DUE", "sessao-due&x=1",
    "sessao-../../admin", "http://evil.example", "//evil.example", "sessao-pagina-1e3"])
    assert.equal(parseSessionReturn(v as string | undefined), null, String(v));
  assert.deepEqual(parseSessionReturn(["sessao-wrong", "x"]), WRONG);
  // "Voltar à revisão" can only ever be one of the session's own addresses
  assert.equal(sessionHref(DUE), "/app/revisao/sessao");
  assert.equal(sessionHref(WRONG), "/app/revisao/sessao?mode=wrong");
  assert.equal(sessionHref(PAGE12), "/app/revisao/sessao?page=12");
  assert.deepEqual(sessionReturnTarget("sessao-wrong"), { href: "/app/revisao/sessao?mode=wrong" });
  assert.equal(sessionReturnTarget("//evil.example"), null);
  // the re-read flag (?revisao=1) and the session flag never mistake each other
  assert.equal(isReviewParam("sessao-due"), false);
  assert.equal(parseSessionReturn("1"), null);
});

// ── One answer, one record ────────────────────────────────────────────────────────────────────────────────────────

test("an item is recorded once per answer: link → Resumo → back → Próximo records it ONE time", () => {
  let grades = 0;
  const record = (s: SessionState, key: string, result: "correct" | "incorrect") => {
    if (shouldGrade(s, key)) grades++;
    return withResult(s, key, result);
  };
  let s: SessionState = FRESH_STATE;
  s = withPick(s, KEYS[0], 2); // answers (wrong)
  assert.equal(shouldGrade(s, KEYS[0]), true, "answering alone records nothing: 'Próximo' or the link does");
  s = record(s, KEYS[0], "incorrect"); // taps "Revisar o resumo do tema": recorded here
  assert.equal(grades, 1);
  // …Resumo… back: the saved state is restored; "Próximo" now only moves on
  s = record(s, KEYS[0], "incorrect");
  s = advance(s, KEYS.length);
  assert.equal(grades, 1, "no second record");
  assert.equal(s.idx, 1);
  // a double tap on the link, or the link twice, is the same single record
  const t = record(record(withPick(FRESH_STATE, KEYS[1], 0), KEYS[1], "incorrect"), KEYS[1], "incorrect");
  assert.equal(grades, 2);
  assert.deepEqual(t.results, { [KEYS[1]]: "incorrect" });
});

test("the first answer stands, results are never overwritten, a retry may record the same item again", () => {
  let s = withPick(FRESH_STATE, KEYS[0], 1);
  assert.equal(withPick(s, KEYS[0], 3).picks[KEYS[0]], 1, "the option cannot change after answering");
  s = withResult(s, KEYS[0], "incorrect");
  assert.equal(withResult(s, KEYS[0], "correct").results[KEYS[0]], "incorrect");
  s = withResult(withPick(s, KEYS[1], 0), KEYS[1], "correct");
  // "Refazer as erradas": only the wrong one starts again, cleared so it can be recorded anew
  const r = startRetry(s, [KEYS[0]]);
  assert.deepEqual(r.retryKeys, [KEYS[0]]);
  assert.equal(shouldGrade(r, KEYS[0]), true);
  assert.equal(shouldGrade(r, KEYS[1]), false, "the right one keeps its record");
  assert.equal(r.idx, 0);
  assert.equal(r.done, false);
});

test("advance: next question, then the summary after the last one — a single step each", () => {
  let s: SessionState = FRESH_STATE;
  for (let i = 1; i < KEYS.length; i++) {
    s = advance(s, KEYS.length);
    assert.equal(s.idx, i);
    assert.equal(s.done, false);
  }
  s = advance(s, KEYS.length);
  assert.equal(s.done, true);
  assert.equal(s.idx, KEYS.length - 1);
});

// ── What is saved while the student reads the Resumo ──────────────────────────────────────────────────────────────

function snapshot(over: Partial<SessionSnapshot> = {}, state: Partial<SessionState> = {}): SessionSnapshot {
  return {
    v: 1,
    id: DUE,
    savedAt: 1_000_000,
    pendingReturn: true,
    state: { ...FRESH_STATE, idx: 1, results: { [KEYS[0]]: "incorrect" }, picks: { [KEYS[0]]: 2, [KEYS[1]]: 0 }, ...state },
    ...over,
  };
}
const items = (n = 4) => ({
  v: 1 as const,
  keys: KEYS.slice(0, n),
  items: KEYS.slice(0, n).map((_, i) => q(i + 1)),
});

test("the saved session round-trips exactly, and anything that is not what we wrote is refused", () => {
  const snap = snapshot();
  assert.deepEqual(parseSnapshot(JSON.stringify(snap)), snap);
  const retry = snapshot({}, { retryKeys: [KEYS[0], KEYS[2]] });
  assert.deepEqual(parseSnapshot(JSON.stringify(retry)), retry);
  const it = items();
  assert.deepEqual(parseItems(JSON.stringify(it)), it);
  for (const bad of [
    null, "", "not json", "[]", "{}",
    JSON.stringify({ ...snap, v: 2 }),
    JSON.stringify({ ...snap, id: { mode: "x", page: null } }),
    JSON.stringify({ ...snap, id: { mode: "due", page: 0 } }),
    JSON.stringify({ ...snap, id: { mode: "due", page: "7" } }),
    JSON.stringify({ ...snap, savedAt: "now" }),
    JSON.stringify({ ...snap, pendingReturn: 1 }),
    JSON.stringify({ ...snap, state: { ...snap.state, idx: -1 } }),
    JSON.stringify({ ...snap, state: { ...snap.state, results: { a: "maybe" } } }),
    JSON.stringify({ ...snap, state: { ...snap.state, picks: { a: -2 } } }),
    JSON.stringify({ ...snap, state: { ...snap.state, retryKeys: [1] } }),
  ])
    assert.equal(parseSnapshot(bad as string | null), null, String(bad).slice(0, 60));
  for (const bad of [null, "x", JSON.stringify({ v: 1, keys: ["quiz:1"], items: [] }),
    JSON.stringify({ v: 1, keys: ["quiz:9"], items: [q(1)] }),
    JSON.stringify({ v: 1, keys: ["quiz:1"], items: [{ kind: "quiz" }] })])
    assert.equal(parseItems(bad as string | null), null, String(bad).slice(0, 60));
  // one saved session per student per tab: another account never reads it
  assert.notEqual(storageKeys("u1").snapshot, storageKeys("u2").snapshot);
  assert.notEqual(storageKeys("u1").items, storageKeys("u2").items);
});

test("a session is resumed ONLY on the way back from the Resumo: same session, marked as left, recent, still valid", () => {
  const now = 1_000_000 + 5 * 60 * 1000;
  assert.equal(shouldResume(snapshot(), items(), DUE, now), true);
  // not left through the link (a closed tab, "Sair", a normal visit later): fresh
  assert.equal(shouldResume(snapshot({ pendingReturn: false }), items(), DUE, now), false);
  // another session (mode / page): never dropped into someone else's position
  assert.equal(shouldResume(snapshot(), items(), WRONG, now), false);
  assert.equal(shouldResume(snapshot({ id: PAGE12 }), items(), DUE, now), false);
  assert.equal(shouldResume(snapshot({ id: PAGE12 }), items(), PAGE12, now), true);
  assert.equal(sameSession(DUE, { mode: "due", page: null }), true);
  // too old / clock went back
  assert.equal(shouldResume(snapshot(), items(), DUE, 1_000_000 + RETURN_WINDOW_MS + 1), false);
  assert.equal(shouldResume(snapshot(), items(), DUE, 1_000_000 - 1), false);
  // missing pieces
  assert.equal(shouldResume(null, items(), DUE, now), false);
  assert.equal(shouldResume(snapshot(), null, DUE, now), false);
  // a finished session, a position past the deck, answers for items that are not in the saved deck
  assert.equal(shouldResume(snapshot({}, { done: true }), items(), DUE, now), false);
  assert.equal(shouldResume(snapshot({}, { idx: 9 }), items(), DUE, now), false);
  assert.equal(shouldResume(snapshot({}, { results: { "quiz:99": "correct" } }), items(), DUE, now), false);
  assert.equal(shouldResume(snapshot({}, { picks: { "quiz:99": 1 } }), items(), DUE, now), false);
  // the retry deck: its own length is the limit
  assert.equal(shouldResume(snapshot({}, { retryKeys: [KEYS[0], KEYS[2]], idx: 1 }), items(), DUE, now), true);
  assert.equal(shouldResume(snapshot({}, { retryKeys: [KEYS[0], KEYS[2]], idx: 2 }), items(), DUE, now), false);
  assert.equal(shouldResume(snapshot({}, { retryKeys: ["quiz:99"], idx: 0 }), items(), DUE, now), false);
});

test("what comes back is the same question, answered: position, the option chosen and the record are all in the snapshot", () => {
  let s = withPick(withPick(FRESH_STATE, KEYS[0], 1), KEYS[1], 2);
  s = advance(withResult(s, KEYS[0], "correct"), 4); // question 1 done, now on question 2…
  s = withResult(s, KEYS[1], "incorrect"); // …answered wrong, tapped the link: recorded here
  const saved = parseSnapshot(JSON.stringify(snapshot({}, s)))!;
  assert.equal(saved.state.idx, 1, "the same position");
  assert.equal(saved.state.picks[KEYS[1]], 2, "the same option chosen");
  assert.equal(saved.state.results[KEYS[1]], "incorrect", "the answer stays recorded");
  assert.equal(shouldGrade(saved.state, KEYS[1]), false, "and 'Próximo' will not record it again");
});

// ── The wiring ────────────────────────────────────────────────────────────────────────────────────────────────────

test("the link records the answer, then saves the session as left, and only then navigates", () => {
  const c = src("components", "content", "review-session.tsx");
  const link = c.slice(c.indexOf("function RemediationLink"));
  // a plain tap is held back (preventDefault) until the answer is recorded …
  const onClick = link.slice(link.indexOf("async function onClick"), link.indexOf("return (", link.indexOf("async function onClick")));
  assert.ok(onClick.indexOf("e.preventDefault()") < onClick.indexOf("await recordThenLeave("));
  // the record is the first thing recordThenLeave does and the navigation its last (recordThenLeave itself is
  // covered with the real action in revisao-ajustes-finais.test.ts, item 5)
  assert.ok(onClick.indexOf("record: () => onBeforeLeave(result, true)") < onClick.indexOf("router.push(href)"));
  // … and a failed write keeps the student here with a message, not on the Resumo with a lost answer
  assert.match(onClick, /if \(!left\) \{\s+setBusy\(false\);\s+setFailed\(true\);\s+\}/);
  assert.match(link, /Não foi possível registrar a resposta\. Tente de novo\./);
  // a new tab (ctrl / cmd / middle click) records too and leaves the session where it is
  assert.match(onClick, /e\.button !== 0 \|\| e\.metaKey \|\| e\.ctrlKey \|\| e\.shiftKey \|\| e\.altKey/);
  assert.match(link, /void onBeforeLeave\(result, false\)/);
  assert.match(link, /onAuxClick=/);
  // the record: ONE write per answer, gated by shouldGrade; the session is marked "left" only after it succeeded
  const rec = c.slice(c.indexOf("const recordForLeaving"), c.indexOf("const suspend"));
  assert.match(rec, /if \(shouldGrade\(stateRef\.current, key\)\) \{\s+const ok = await startGrade\(item, result\);\s+if \(!ok\) return false;/);
  assert.ok(rec.indexOf("startGrade(item, result)") < rec.indexOf("persist(stateRef.current, true)"));
  assert.match(rec, /if \(leaving\) persist\(stateRef\.current, true\);/);
  // "Próximo" / Errei / Acertei record through the same gate — never a second time for the same answer
  const grade = c.slice(c.indexOf("const grade = useCallback"), c.indexOf("/**\n   * \"Revisar o resumo do tema\""));
  assert.match(grade, /if \(shouldGrade\(stateRef\.current, key\)\) void startGrade\(item, result\);/);
  // one request per item, however many taps
  assert.match(c, /const existing = writes\.current\.get\(key\);\s+if \(existing\) return existing;/);
});

test("both destinations (Resumo and, since item 4, Revalida Up) get the way back; the session itself is saved on every change", () => {
  const c = src("components", "content", "review-session.tsx");
  assert.match(c, /const href = withSessionReturnParam\(remediation\.href, sessionId\);/);
  assert.doesNotMatch(c, /remediation\.label ===/, "no destination is left without the way back");
  assert.equal(REMEDIATION_LABELS.resumo, "Revisar o resumo do tema");
  // every state change goes through update(): it saves the snapshot; the summary clears it
  assert.match(c, /const update = useCallback\(\s+\(fn: \(s: SessionState\) => SessionState\) => \{\s+const next = fn\(stateRef\.current\);\s+stateRef\.current = next;\s+setState\(next\);\s+persist\(next, false\);/);
  assert.match(c, /if \(next\.done\) \{\s+window\.sessionStorage\.removeItem\(keys\.snapshot\);/);
  // the saved session is restored once, on the way back, and the return is consumed
  assert.match(c, /if \(booted\.current\) return;\s+booted\.current = true;/);
  assert.match(c, /shouldResume\(snap, saved, id, Date\.now\(\)\)/);
  assert.match(c, /persist\(snap\.state, false\); \/\/ the return is consumed/);
  // the server may have nothing left to send: the saved session decides, else the Revisão
  assert.match(c, /if \(serverItems\.length === 0\) router\.replace\("\/app\/revisao"\);/);
  const page = code("app", "app", "revisao", "sessao", "page.tsx");
  assert.doesNotMatch(page, /items\.length === 0\) redirect|if \(items\.length === 0\)/);
  assert.match(page, /<ReviewSession items=\{items\} mode=\{sessionMode\} page=\{sessionPage\} userId=\{user\.id\} \/>/);
  // "Sair" on purpose forgets the saved session
  assert.match(c, /export function SessionExitLink/);
});

// ── The Resumo ────────────────────────────────────────────────────────────────────────────────────────────────────

test("the Resumo opened from a question: Modo revisão + Voltar à revisão, no Próximo tópico, no hub link, no Concluir leitura (item 3, 2026-12-06)", () => {
  const r = src("components", "content", "plain-content-renderer.tsx");
  // only a Resumo honours it, only when the route found a valid session value
  assert.match(r, /const returnToReview = view === "resumos" && sessionReturn \? sessionReturn : null;/);
  assert.match(r, /\{returnToReview && <ReviewModeBar href=\{returnToReview\.href\} className="mb-4" \/>\}/);
  assert.match(r, /returnToReview=\{returnToReview\}/);
  const route = (src("app", "app", "[specialty]", "[slug]", "page.tsx") + src("components", "content", "content-page-view.tsx"));
  assert.match(route, /sessionReturn=\{sessionReturnTarget\(revisao\)\}/);
  assert.match(route, /import \{ sessionReturnTarget \} from "@\/lib\/review\/session-resume";/);
  // the footer: the way on to new content and the hub link give way to "Voltar à revisão"
  const f = src("components", "content", "page-complete-footer.tsx");
  assert.match(f, /\{!returnToReview && nextHref && \(/);
  assert.match(f, /href=\{returnToReview \? returnToReview\.href : backHref\}/);
  assert.match(f, /\{returnToReview \? `← \$\{REVIEW_LABELS\.back\}` : <>← Voltar para \{backName\}<\/>\}/);
  assert.equal(REVIEW_LABELS.back, "Voltar à revisão");
  // "Concluir leitura" is still the study footer's control, and only a session visit hides it (see
  // revisao-ajustes-finais.test.ts for the full list)
  assert.match(f, /\{!returnToReview &&\s+\(done \?/);
  assert.match(f, /Concluir leitura/);
  // the bar's back link is the session, not the Revisão hub
  assert.match(src("components", "content", "review-mode.tsx"), /href = REVIEW_HREF,/);
});

test("any other way into a Resumo is unchanged: no flag → no return target, no prop, the original footer", () => {
  assert.equal(sessionReturnTarget(undefined), null);
  assert.equal(sessionReturnTarget("1"), null);
  const r = src("components", "content", "plain-content-renderer.tsx");
  assert.match(r, /sessionReturn = null,/);
  const f = src("components", "content", "page-complete-footer.tsx");
  assert.match(f, /returnToReview = null,/);
  // the Revalida Up page (the OTHER remediation destination) takes the same optional prop, null by default
  // (revisao-ajustes-finais.test.ts covers it: no prop → the player is the one it always was)
  assert.match(src("components", "content", "revalida-up-renderer.tsx"), /sessionReturn = null,/);
  assert.match(src("components", "content", "revalida-up-slides.tsx"), /returnToReview = null,/);
});

test("the session never touches Meu Plano or the Resumo's completion: its only writes are the schedule row (a question's, or a flashcard's with its rating) and 'Já domino isto'", () => {
  const c = code("components", "content", "review-session.tsx");
  const actions = [...c.matchAll(/import \{([^}]*)\} from "@\/actions\/([a-z0-9-]+)";/g)].map((m) => `${m[2]}:${m[1].trim()}`);
  assert.deepEqual(actions, ["review:gradeReviewItem, suspendReviewItem", "flashcard-sm2:updateFlashcardSM2"]);
  assert.doesNotMatch(c, /recordLessonCompletion|lesson_completions|quiz_attempts|quiz-attempt|medhelp60|study-plan/);
  // the Resumo side adds no write either
  const footer = code("components", "content", "page-complete-footer.tsx");
  assert.equal((footer.match(/recordLessonCompletion\(/g) ?? []).length, 1, "only the 'Concluir leitura' it always had");
});

test("only the session and its helper build the Resumo's session link", () => {
  const root = path.join(process.cwd(), "src");
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name)) {
        const t = readFileSync(p, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
        if (/revisao=sessao|withSessionReturnParam\(/.test(t))
          offenders.push(path.relative(root, p).replace(/\\/g, "/"));
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders.sort(), [
    "components/content/review-session.tsx",
    "lib/review/session-resume.ts",
  ]);
});

// ── Phone ─────────────────────────────────────────────────────────────────────────────────────────────────────────

test("the link is a 44 px tap target and the session adds no fixed layer", () => {
  const c = src("components", "content", "review-session.tsx");
  const link = c.slice(c.indexOf("function RemediationLink"));
  assert.match(link, /inline-flex min-h-11 items-center gap-1\.5 text-sm font-medium text-brand/);
  assert.doesNotMatch(c, /\b(fixed|sticky)\b/);
  // the sessao page keeps the padding that clears the fixed bottom nav
  assert.match(src("app", "app", "revisao", "sessao", "page.tsx"), /pt-7 pb-16/);
});
