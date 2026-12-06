/**
 * Meu Plano — the visual proposal for today's list (Karina 2026-11-30, item 2 of her reply 1a22f8476dce1717).
 *
 * Her rule: "A organização visual não deve modificar a programação pedagógica, a ordem de prioridade, os critérios
 * de conclusão nem a duração das atividades." So every test here proves the presentation LOSES, ADDS, MOVES and
 * RESIZES nothing: the grouped blocks flatten back to exactly the plan's list, the minutes add up to the same
 * total, and the plan's own numbers do not depend on the new presentation fields.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { withFrozenTime, MORNING_BRT } from "./helpers/freeze-time";
import {
  derivePlan, defaultPrefs,
  type PlanItem, type StudyPlanPrefs, type Signals, type TopicRow, type PageRow, type TopicContentRow, type SpecialtyRow,
} from "@/lib/study-plan/derive";
import {
  groupDay, flattenBlocks, visibleSplit, hiddenSummary, rowDetail, rowLabel, daySummaryCounts, blockMinutes,
} from "@/lib/study-plan/group-day";

const src = (...p: string[]) => readFileSync(path.join(process.cwd(), "src", ...p), "utf8");

// ── pure grouping ─────────────────────────────────────────────────────────────

function item(over: Partial<PlanItem> & { kind: PlanItem["kind"] }): PlanItem {
  return {
    title: "x", subtitle: "", href: `/h/${Math.random()}`, estimatedMinutes: 5, iconHint: over.kind, reason: "",
    ...over,
  };
}
const revisao = item({ kind: "flashcards", title: "12 itens para revisar", subtitle: "Repetição espaçada · SM-2", href: "/app/revisao", estimatedMinutes: 6 });
const mini = item({ kind: "simulado", title: "Mini simulado — 25 questões", href: "/app/estudo-por-questoes?tab=simulados", estimatedMinutes: 30 });
const t = (topicId: number, kind: PlanItem["kind"], minutes = 5, status: PlanItem["status"] = "pending") =>
  item({ kind, topicId, title: `Tema ${topicId}`, specialtyName: "Cardiologia", estimatedMinutes: minutes, status, href: `/t/${topicId}/${kind}` });

/** A synthetic day of the size Karina asked about: Revisão + 47 content activities in 16 topics + mini simulado. */
function bigDay(): PlanItem[] {
  const out: PlanItem[] = [revisao];
  const kinds: PlanItem["kind"][] = ["quiz", "revalida_up", "flashcards"];
  for (let topic = 1; out.length < 48; topic++) {
    for (const k of kinds) if (out.length < 48) out.push(t(topic, k, 3 + (topic % 4), topic % 5 === 0 ? "in_progress" : "pending"));
  }
  out.push(mini);
  return out;
}

test("grouping: flattening the blocks gives back exactly the plan's list (same items, same order)", () => {
  for (const items of [[], [revisao], [revisao, t(1, "quiz"), t(1, "flashcards"), t(2, "quiz"), mini], bigDay()]) {
    const blocks = groupDay(items);
    assert.deepEqual(flattenBlocks(blocks), items);
    const total = items.reduce((s, i) => s + i.estimatedMinutes, 0);
    assert.equal(blocks.reduce((s, b) => s + blockMinutes(b), 0), total, "the blocks add up to the day's total");
  }
});

test("grouping: a topic is one heading at its first appearance; fixed blocks stay single in their place", () => {
  const items = [revisao, t(1, "quiz", 10), t(1, "revalida_up", 6), t(2, "quiz", 4), mini];
  const blocks = groupDay(items);
  assert.deepEqual(blocks.map((b) => (b.type === "topic" ? `T${b.topicId}` : "S")), ["S", "T1", "T2", "S"]);
  const t1 = blocks[1];
  assert.ok(t1.type === "topic");
  assert.equal(t1.minutes, 16);
  assert.equal(t1.specialtyName, "Cardiologia");
  assert.deepEqual(t1.items.map((i) => i.kind), ["quiz", "revalida_up"]);
});

test("grouping: a topic split in two places (never produced by the plan) still loses nothing", () => {
  const items = [t(1, "quiz"), t(2, "quiz"), t(1, "flashcards")];
  const blocks = groupDay(items);
  assert.equal(blocks.length, 2);
  assert.deepEqual(flattenBlocks(blocks).map((i) => i.href).sort(), items.map((i) => i.href).sort());
  assert.equal(new Set(flattenBlocks(blocks)).size, 3, "no duplicate");
});

test("grouping: a topic is 'Em andamento' as soon as one of its materials was begun or concluded", () => {
  const blocks = groupDay([t(1, "quiz", 5, "pending"), t(1, "flashcards", 5, "in_progress"), t(2, "quiz", 5, "pending")]);
  assert.deepEqual(blocks.map((b) => (b.type === "topic" ? b.status : null)), ["in_progress", "pending"]);
  // Questões concluded earlier: the remaining Flashcards are not begun, but the topic is.
  const started = groupDay([{ ...t(3, "flashcards", 5, "pending"), topicStarted: true }]);
  assert.equal(started[0].type === "topic" && started[0].status, "in_progress");
});

test("short list: up to 8 activities everything is shown", () => {
  const items = [revisao, t(1, "quiz"), t(1, "flashcards"), t(2, "quiz"), t(3, "quiz"), t(4, "quiz"), t(5, "quiz"), mini];
  const s = visibleSplit(groupDay(items));
  assert.equal(s.hidden.length, 0);
  assert.deepEqual(flattenBlocks([...s.head, ...s.hidden, ...s.tail]), items);
});

test("long list (49 activities): first topics shown, the rest one tap away, the mini simulado never hidden", () => {
  const items = bigDay();
  assert.equal(items.length, 49);
  const blocks = groupDay(items);
  const s = visibleSplit(blocks);
  assert.deepEqual([...s.head, ...s.hidden, ...s.tail], blocks, "order kept");
  const headTopics = s.head.filter((b) => b.type === "topic").length;
  const headRows = flattenBlocks(s.head).length;
  assert.ok(headTopics >= 3 && headRows >= 6, `head shows ${headTopics} topics / ${headRows} rows`);
  assert.ok(headRows <= 12, "the phone does not open on dozens of cards");
  assert.deepEqual(s.tail, [{ type: "single", item: mini }]);
  const rest = hiddenSummary(s.hidden);
  assert.equal(rest.activities + headRows + 1, 49);
  assert.equal(rest.minutes + s.head.reduce((n, b) => n + blockMinutes(b), 0) + 30, items.reduce((n, i) => n + i.estimatedMinutes, 0));
});

test("long list: one block alone is never hidden behind the button", () => {
  const items = [t(1, "quiz"), t(1, "flashcards"), t(2, "quiz"), t(2, "flashcards"), t(3, "quiz"), t(3, "flashcards"), t(4, "quiz"), t(4, "flashcards"), t(4, "revalida_up")];
  const s = visibleSplit(groupDay(items));
  assert.equal(s.hidden.length, 0);
  assert.equal(flattenBlocks(s.head).length, 9);
});

test("rows: the label names the material, the detail is the card's text without the repeated specialty", () => {
  const q = item({ kind: "quiz", specialtyName: "Cardiologia", subtitle: "Cardiologia · 3 de 20 questões respondidas · 5 programadas para hoje" });
  assert.equal(rowLabel(q), "Questões");
  assert.equal(rowDetail(q), "3 de 20 questões respondidas · 5 programadas para hoje");
  const fc = item({ kind: "flashcards", specialtyName: "Cardiologia", subtitle: "Cardiologia · flashcards · 12 cartões programados para hoje" });
  assert.equal(rowDetail(fc), "12 cartões programados para hoje");
  const ru = item({ kind: "revalida_up", specialtyName: "Cardiologia", subtitle: "Cardiologia · Revalida Up" });
  assert.equal(rowDetail(ru), "");
  const au = item({ kind: "audio", specialtyName: "Cirurgia Geral", subtitle: "Cirurgia Geral · áudio: Hérnia Estrangulada · comece hoje" });
  assert.equal(rowLabel(au), "MedVoice");
  assert.equal(rowDetail(au), "Hérnia Estrangulada · comece hoje");
});

test("summary: activities and topics of the day", () => {
  assert.deepEqual(daySummaryCounts([revisao, t(1, "quiz"), t(1, "flashcards"), t(2, "quiz"), mini]), { activities: 5, topics: 2 });
});

// ── derivePlan: presentation fields are additive ──────────────────────────────

const SPECIALTIES: SpecialtyRow[] = [{ id: 1, name: "Cardiologia", slug: "cardiologia" }];
const N = 6;
const PAGES: PageRow[] = [];
const TOPICS: TopicRow[] = [];
const CONTENT: TopicContentRow[] = [];
for (let i = 1; i <= N; i++) {
  PAGES.push({ id: 100 + i, slug: `q${i}`, title: `Q${i}`, type: "h5p-quiz", specialty_id: 1, track_id: null, content_module_id: null, view: "quiz" });
  PAGES.push({ id: 300 + i, slug: `ru${i}`, title: `RU${i}`, type: "plain-content", specialty_id: 1, track_id: null, content_module_id: null, view: "revalida-up" });
  TOPICS.push({ id: i, name: `Tema${i}`, slug: `t${i}`, specialty_id: 1, source_page_id: 100 + i, incidence_count: 100 - i, priority_tier: "A", is_pinned: false });
  CONTENT.push({ topic_id: i, resource_type: "quiz", page_id: 100 + i, question_filter: null });
  CONTENT.push({ topic_id: i, resource_type: "revalida_up", page_id: 300 + i, question_filter: null });
  CONTENT.push({ topic_id: i, resource_type: "flashcards", page_id: 500, question_filter: { group_label: `Tema${i}` }, flashcard_group_id: 900 + i });
  CONTENT.push({ topic_id: i, resource_type: "medvoice", page_id: 600, question_filter: { lesson_id: String(700 + i) } });
}
PAGES.push({ id: 500, slug: "cardiologia-flashcards", title: "Flashcards", type: "h5p-quiz", specialty_id: 1, track_id: 3, content_module_id: null, view: "quiz" });
PAGES.push({ id: 600, slug: "cardiologia-medvoice", title: "MedVoice", type: "text-lesson", specialty_id: 1, track_id: 1, content_module_id: null, view: null });
const CATALOG: NonNullable<Signals["catalog"]> = {
  flashcardGroupSizes: new Map(Array.from({ length: N }, (_, i) => [901 + i, 20])),
  revalidaUpPages: new Map(Array.from({ length: N }, (_, i) => [301 + i, { lessonId: 801 + i, insights: 4 }])),
  medvoiceLessons: new Map(Array.from({ length: N }, (_, i) => [701 + i, { durationSeconds: 600 }])),
};
const TODAY_9H = "2026-07-28T12:00:00Z"; // 09:00 in Brasília, before the frozen clock (10:00)
const YESTERDAY = "2026-07-27T12:00:00Z";
const answers = (topic: number, n: number, at: string, right = n) => Array.from({ length: n }, (_, q) => ({
  specialty_id: 1, is_correct: q < right, created_at: at, page_id: 100 + topic, question_id: topic * 100 + q,
}));
const NO_SIMULADO = { preferred_content_types: defaultPrefs().preferred_content_types.filter((x) => x !== "simulado") };

function plan(over: { prefs?: Partial<StudyPlanPrefs>; signals?: Partial<Signals> } = {}) {
  return withFrozenTime(MORNING_BRT, () => derivePlan({
    prefs: { ...defaultPrefs(), ...NO_SIMULADO, pace_mode: "standard", daily_minutes: 240, ...over.prefs },
    cohort: { test_date: "2027-01-15" },
    specialties: SPECIALTIES, pages: PAGES, topics: TOPICS, topicContent: CONTENT,
    signals: {
      quizAttempts: [], lessonCompletions: [], reviewDueToday: 0, lessonsByPageId: new Map(), pauses: [],
      questionCountsByPageId: new Map(Array.from({ length: N }, (_, i) => [101 + i, 10])),
      catalog: CATALOG,
      flashcards: { seenByGroup: new Map(), paceSeconds: null, paceSamples: 0, attemptsToday: 0 },
      ...over.signals,
    },
  }));
}
/** The plan's own facts, without the presentation fields. */
const facts = (p: ReturnType<typeof plan>) => ({
  items: p.items.map((i) => { const rest = { ...i }; delete rest.status; delete rest.specialtyName; delete rest.topicStarted; return rest; }),
  total: p.totalEstimatedMinutes,
  forecast: p.forecast,
  days: p.scheduleDays,
});

test("derive: every topic activity carries its specialty and a status; fixed blocks carry none", () => {
  const p = plan({ signals: { quizAttempts: answers(1, 3, YESTERDAY), audioPositions: new Map([[702, 60]]) } });
  for (const it of p.items) {
    if (it.topicId != null) {
      assert.equal(it.specialtyName, "Cardiologia");
      assert.ok(it.status === "pending" || it.status === "in_progress");
    } else assert.equal(it.status, undefined);
  }
  const s = (title: string, kind: PlanItem["kind"]) => p.items.find((i) => i.title === title && i.kind === kind)?.status;
  assert.equal(s("Tema1", "quiz"), "in_progress", "3 of 10 answered");
  assert.equal(s("Tema1", "revalida_up"), "pending");
  assert.equal(s("Tema2", "audio"), "in_progress", "one minute heard");
  assert.equal(s("Tema2", "quiz"), "pending");
  assert.deepEqual(flattenBlocks(groupDay(p.items)), p.items);
});

test("derive: the presentation signal changes nothing in the plan (items, minutes, forecast, days)", () => {
  const base = { quizAttempts: answers(1, 10, TODAY_9H), flashcards: { seenByGroup: new Map([[901, 20]]), paceSeconds: null, paceSamples: 0, attemptsToday: 20 } };
  const without = plan({ signals: base });
  const withSignal = plan({ signals: { ...base, flashcardsFirstSeenToday: new Map([[901, 20]]) } });
  assert.equal(withSignal.doneToday?.length, 2, "the signal does reach 'Concluídas hoje'");
  assert.deepEqual(facts(withSignal), facts(without));
});

test("derive: 'Concluídas hoje' lists only materials that reached their own criterion today", () => {
  const p = plan({
    signals: {
      // Tema1 Questões: 10 of 10 right, answered today → concluded today.
      // Tema2 Questões: 10 of 10 right, answered YESTERDAY → concluded before today: not listed.
      // Tema3 Questões: 10 of 10 answered today, 5 right → below 70%: not concluded.
      quizAttempts: [...answers(1, 10, TODAY_9H), ...answers(2, 10, YESTERDAY), ...answers(3, 10, TODAY_9H, 5)],
      // Tema1 Revalida Up concluded today; Tema4 MedVoice concluded today; Tema5 Revalida Up concluded yesterday.
      lessonCompletions: [
        { lesson_id: 801, page_id: 301, completed_at: TODAY_9H },
        { lesson_id: 704, page_id: 600, completed_at: TODAY_9H },
        { lesson_id: 805, page_id: 305, completed_at: YESTERDAY },
      ],
      // Tema1 Flashcards: every card seen, 4 of them for the first time today → concluded today. (In this fixture
      // world, without a topic index, the shared deck is listed once — under the first topic.)
      flashcards: { seenByGroup: new Map([[901, 20]]), paceSeconds: null, paceSamples: 0, attemptsToday: 4 },
      flashcardsFirstSeenToday: new Map([[901, 4]]),
    },
  });
  const got = (p.doneToday ?? []).map((d) => `${d.title}:${d.kind}`).sort();
  assert.deepEqual(got, ["Tema1:flashcards", "Tema1:quiz", "Tema1:revalida_up", "Tema4:audio"]);
  for (const d of p.doneToday ?? []) {
    assert.equal(d.specialtyName, "Cardiologia");
    assert.ok(!p.items.some((i) => i.topicId === d.topicId && i.kind === d.kind), "a concluded material is not also in the list");
  }
});

test("derive: without the first-seen signal no Flashcards group is claimed as concluded today", () => {
  const p = plan({
    signals: { flashcards: { seenByGroup: new Map([[901, 20]]), paceSeconds: null, paceSamples: 0, attemptsToday: 20 } },
  });
  assert.deepEqual(p.doneToday ?? [], []);
  assert.ok(!p.items.some((i) => i.title === "Tema1" && i.kind === "flashcards"), "the group is concluded (not listed)");
});

// ── screen ───────────────────────────────────────────────────────────────────

test("screen: the plan page renders the grouped list; the forecast is one tap away; her wording is kept", () => {
  const client = src("app", "app", "plano", "plano-client.tsx");
  const list = src("app", "app", "plano", "today-list.tsx");
  const panel = src("app", "app", "plano", "forecast-panel.tsx");
  assert.match(client, /<TodayList items=\{items\}/);
  assert.match(client, /href="#previsao"/);
  assert.match(panel, /id="previsao"/);
  assert.match(list, /Mostrar as outras/);
  assert.match(list, /aria-expanded/);
  assert.match(list, /"Pendente"/);
  assert.match(list, /"Em andamento"/);
  for (const f of [client, list, panel]) assert.doesNotMatch(f, /ficam de fora/);
});

test("screen: 'Concluídas hoje' is one switch, separate from the rest of the proposal", () => {
  const client = src("app", "app", "plano", "plano-client.tsx");
  assert.match(client, /const SHOW_DONE_TODAY = (true|false);/);
  assert.match(src("app", "app", "plano", "today-list.tsx"), /export function ConcluidasHoje/);
});

test("screen: the list uses colour tokens only (no literal colours)", () => {
  const list = src("app", "app", "plano", "today-list.tsx");
  assert.doesNotMatch(list, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(src("app", "app", "plano", "plano-client.tsx"), /simulado: "#0891b2"/);
});
