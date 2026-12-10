import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  AVAILABILITY_LINK_LABEL, INTENSIVO_ACCESS_GUIDANCE, INTENSIVO_NAME, INTENSIVO_PRESENTATION, INTENSIVO_RESOURCES, INTENSIVO_TAGLINE,
  accessEndStatement, examCountdown, longDateBR, medhelp60IndexOf, medhelp60NavActive, openingStatement, shortDateBR,
} from "@/lib/access/intensivo";
import { MEDHELP60_NAV, medhelp60Href } from "@/lib/access/content-scope";
import { availabilityFit, nextActivities, progressSummary, weekExceeds } from "@/lib/medhelp60/intensivo-load";
import { buildCronograma, DEFAULT_D60_SETTINGS, type D60SimuladoInput, type D60Unit } from "@/lib/medhelp60/cronograma";
import {
  COACH_KEYS, GUIDE_GROUPS, type CoachKey, MEDHELP60_GUIDE_GROUPS, MEDHELP60_TIPS, MEDHELP60_TIP_PLACES, MEDHELP60_TIP_PREFIX, TIPS, tipFor,
} from "@/lib/onboarding/tips";
import { diffDaysKey } from "@/lib/br-date";

// MedHelp 60D independente — Etapa 4 (interface do intensivo), Karina 2026-12-08. Test environment only.
// What is proven here: the 60D-only student's home and 60D page (pre-opening and open), the availability editor inside the
// 60D page, the navigation coherence (menu, breadcrumbs, notifications, Dicas, links), and that the regular / Plus
// student's pages are the same as before. The database side (what a 60D-only student may read or write) is Etapa 2's.

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8").replace(/\r\n/g, "\n");
const SRC = path.join(process.cwd(), "src");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));

// ── a small schedule to compute against (the same shape the schedule's own tests use) ────────────────────────────────

const unit = (id: number): D60Unit => ({
  topicId: id, name: `Tema ${String(id).padStart(3, "0")}`, specialtyName: "Cardiologia", frequency: 100 - id, tier: "A",
  formula: { pageId: 1000 + id, href: `/app/cardiologia/t${id}-formula` }, memore: null,
});
const UNITS = Array.from({ length: 20 }, (_, i) => unit(i + 1));
const SIMS: D60SimuladoInput[] = Array.from({ length: 7 }, (_, i) => ({
  n: i + 1, title: `Simulado ${i + 1}`, href: `/app/geral/simulado-100q-${i + 1}`, questions: 100,
}));
const C = buildCronograma({ examKey: "2027-05-30", units: UNITS, simulados: SIMS, settings: DEFAULT_D60_SETTINGS });

// ── 1. The product, its resources and its wording ────────────────────────────────────────────────────────────────────

test("the product and the link wording are Karina's, exactly", () => {
  assert.equal(INTENSIVO_NAME, "MedHelp 60D — Intensivo de Reta Final");
  assert.equal(INTENSIVO_TAGLINE, "Preparação estratégica para a reta final do Revalida INEP.");
  assert.equal(AVAILABILITY_LINK_LABEL, "Ajustar disponibilidade de estudo");
});

test("the six resources, in her order; every address is inside the scope of a 60D-only student", () => {
  assert.deepEqual(
    INTENSIVO_RESOURCES.map((r) => r.title),
    ["Fórmula MedHelp", "MemoreCards", "Simulados 100Q", "AudioCards", "Revisão", "Cronograma estratégico"],
  );
  for (const r of INTENSIVO_RESOURCES) {
    if (r.href.startsWith("#")) continue; // the schedule is an anchor inside the 60D page
    assert.equal(medhelp60Href(r.href), r.href, `${r.title} → ${r.href} must be a destination the scope allows`);
  }
  const audio = INTENSIVO_RESOURCES.find((r) => r.key === "audiocards")!;
  assert.equal(audio.href, "/app/audiocards", "AudioCards links to the AudioCards content, never to Flashcards");
  assert.match(audio.description, /livre utilização/);
  assert.doesNotMatch(INTENSIVO_RESOURCES.map((r) => r.description + r.title).join(" "), /Flashcards|Meu Plano|Revalida Up|Resumos/);
  assert.doesNotMatch(INTENSIVO_PRESENTATION + INTENSIVO_ACCESS_GUIDANCE.join(" "), /Flashcards|Meu Plano|Revalida Up|Resumos/);
});

test("the opening date: a Brasília day, worded as an estimate while the exam is not confirmed", () => {
  assert.equal(longDateBR("2027-02-24T00:00:00.000Z"), "24 de fevereiro de 2027");
  assert.equal(shortDateBR("2027-02-24"), "24/02/2027");
  assert.equal(longDateBR(null), "");
  assert.equal(openingStatement(null, false), null);
  const est = openingStatement("2027-02-24", false)!;
  assert.equal(est.estimated, true);
  assert.match(est.note, /ainda não foi confirmada/);
  const ok = openingStatement("2027-02-24", true)!;
  assert.equal(ok.estimated, false);
  assert.equal(ok.dateLabel, "24 de fevereiro de 2027");
});

test("the access end never prints an unconfirmed exam day", () => {
  assert.equal(accessEndStatement("2027-04-25", false), "Seu acesso vai até a data da prova.");
  assert.equal(accessEndStatement("2027-04-25", true), "Seu acesso vai até 25 de abril de 2027.");
  assert.equal(accessEndStatement(null, true), "Seu acesso vai até a data da prova.");
});

test("time to the exam: a number only for a confirmed date", () => {
  assert.deepEqual(examCountdown("2027-04-25", false, diffDaysKey, "2027-03-01"), { kind: "unconfirmed" });
  assert.deepEqual(examCountdown("2027-04-25", true, diffDaysKey, "2027-04-15"), { kind: "days", days: 10, dateLabel: "25 de abril de 2027" });
  assert.deepEqual(examCountdown("2027-04-25", true, diffDaysKey, "2027-04-26"), { kind: "done" });
  assert.deepEqual(examCountdown(null, true, diffDaysKey, "2027-04-15"), { kind: "unknown" });
});

// ── 2. The schedule's own rule, applied to the student's availability ────────────────────────────────────────────────

test("the load comparison is the schedule's rule (no second planning system)", () => {
  const comp = src("components/content/medhelp-60d-cronograma.tsx");
  assert.match(comp, /const over = weeklyMinutes > 0 && week\.minutes > weeklyMinutes \+ 0\.5;/);
  assert.equal(weekExceeds(100, 0), false, "no study time set = no 'exceeds' flag on a week (the page says 'nenhum dia' instead)");
  assert.equal(weekExceeds(100, 99.4), true);
  assert.equal(weekExceeds(100, 99.6), false, "the same half-minute tolerance as the week block");
  assert.equal(weekExceeds(100, 100), false);
  const lib = src("lib/medhelp60/intensivo-load.ts");
  assert.doesNotMatch(lib, /^import .* from "(?!\.\/cronograma)/m, "built only on the schedule: no other planner is imported");
});

test("availability vs the planned load, week by week", () => {
  const heaviest = C.weeks.reduce((a, b) => (b.minutes > a.minutes ? b : a));
  const roomy = availabilityFit(C, heaviest.minutes + 1);
  assert.equal(roomy.fits, true);
  assert.deepEqual(roomy.overWeeks, []);
  assert.deepEqual(roomy.heaviest, { week: heaviest.n, minutes: heaviest.minutes });

  const tight = availabilityFit(C, 60);
  assert.equal(tight.fits, false);
  assert.ok(tight.overWeeks.length > 0);
  assert.deepEqual(tight.overWeeks, C.weeks.filter((w) => w.minutes > 60.5).map((w) => w.n));
  assert.ok(tight.overWeeks.every((n, i, a) => i === 0 || a[i - 1] < n), "weeks are listed in order");

  const none = availabilityFit(C, 0);
  assert.equal(none.noStudyDay, true);
  assert.equal(none.fits, false);
  assert.ok(none.overWeeks.length > 0, "with no study day every loaded week is incompatible");
  // Nothing is removed or moved by the comparison: it reads the schedule and returns numbers.
  assert.equal(C.weeks.length, 8);
});

test("progress: the ticks of the schedule, a material not delivered counts in neither number", () => {
  const items = C.weeks.flatMap((w) => w.items);
  const ticks = items.slice(0, 5).map((i) => i.key);
  const p = progressSummary(C, ticks);
  assert.equal(p.total, items.filter((i) => !i.pending).length);
  assert.equal(p.done, 5);
  assert.equal(p.pct, Math.round((5 * 100) / p.total));
  assert.equal(p.byKind.formula.total + p.byKind.memore.total + p.byKind.sim.total + p.byKind["sim-correcao"].total, p.total);
  assert.equal(progressSummary(C, []).pct, 0);
  assert.equal(progressSummary(C, ["formula:999999"]).done, 0, "a key that is not in the schedule counts for nothing");
});

test("next activities: the first unticked ones up to the current week, nothing after the exam", () => {
  const w1 = C.weeks[0];
  const first = nextActivities(C, [], C.startKey, 3);
  assert.equal(first.length, 3);
  assert.ok(first.every((i) => w1.items.includes(i)), "before the period, only week 1");
  const ticked = nextActivities(C, [first[0].key], C.startKey, 3);
  assert.ok(!ticked.some((i) => i.key === first[0].key));
  assert.deepEqual(nextActivities(C, [], C.examKey, 3), [], "from the exam day on there is nothing to do");
  const lateWeek = C.weeks[4];
  const late = nextActivities(C, [], lateWeek.startKey, 500);
  assert.ok(late.every((i) => C.weeks.slice(0, 5).some((w) => w.items.includes(i))), "never an item of a week that has not started");
});

// ── 3. The menu and where the student is ─────────────────────────────────────────────────────────────────────────────

test("menu: exactly one item is lit, and MedHelp 60D stays lit on every page of the intensivo", () => {
  const lit = (pathname: string, inReview = false) =>
    MEDHELP60_NAV.filter((l) => medhelp60NavActive(l.key, pathname, inReview)).map((l) => l.key);
  assert.deepEqual(lit("/app"), ["inicio"]);
  assert.deepEqual(lit("/app/medhelp-60d"), ["medhelp60"]);
  assert.deepEqual(lit("/app/formula-medhelp"), ["medhelp60"]);
  assert.deepEqual(lit("/app/memorecards"), ["medhelp60"]);
  assert.deepEqual(lit("/app/memorecards/cardiologia"), ["medhelp60"]);
  assert.deepEqual(lit("/app/simulados-100q"), ["medhelp60"]);
  assert.deepEqual(lit("/app/geral/simulado-100q-1"), ["medhelp60"]);
  assert.deepEqual(lit("/app/audiocards"), ["medhelp60"]);
  assert.deepEqual(lit("/app/cardiologia/cardiologia-audiocards"), ["medhelp60"]);
  assert.deepEqual(lit("/app/gastroenterologia/cirrose-formula"), ["medhelp60"]);
  assert.deepEqual(lit("/app/revisao"), ["revisao"]);
  assert.deepEqual(lit("/app/revisao/sessao"), ["revisao"]);
  assert.deepEqual(lit("/app/gastroenterologia/cirrose-formula", true), ["revisao"], "a page opened from the Revisão keeps the Revisão lit");
  assert.deepEqual(lit("/app/comecar"), ["dicas"]);
  assert.deepEqual(lit("/app/perfil"), []);
  assert.deepEqual(lit("/app/configuracoes"), []);
  assert.deepEqual(lit("/app/acesso-encerrado"), []);
});

test("menu: header and bottom bar light the item by the same function", () => {
  assert.match(src("components/layout/member-header.tsx"), /const active = medhelp60NavActive\(link\.key, pathname, inReview\);/);
  assert.match(src("components/layout/mobile-nav.tsx"), /active=\{medhelp60NavActive\(link\.key, pathname, inReview\)\}/);
  // the regular and Plus menus are untouched: they still use their own tests for "active"
  assert.match(src("components/layout/mobile-nav.tsx"), /active=\{pathname\.startsWith\("\/app\/medhelp-60d"\)\}/);
});

test("back / next on a content page: the resource's own index, never a specialty hub", () => {
  assert.deepEqual(medhelp60IndexOf({ view: "simulados", content_module_id: 1, track_slug: null }), { href: "/app/simulados-100q", name: "Simulados 100Q" });
  assert.deepEqual(medhelp60IndexOf({ view: null, content_module_id: null, track_slug: "audiocards" }), { href: "/app/audiocards", name: "AudioCards" });
  assert.deepEqual(medhelp60IndexOf({ view: "formula", content_module_id: 1, track_slug: null }), { href: "/app/formula-medhelp", name: "Fórmula MedHelp" });
  assert.deepEqual(medhelp60IndexOf({ view: null, content_module_id: 1, track_slug: null }), { href: "/app/medhelp-60d", name: "MedHelp 60D" });
  for (const f of ["quiz-renderer", "plain-content-renderer", "text-lesson-renderer"]) {
    const s = src(`components/content/${f}.tsx`);
    assert.match(s, /getScopedPageSiblings/, `${f} asks the scoped version`);
    assert.doesNotMatch(s, /\bgetPageSiblings\(/, `${f} no longer calls the unscoped one directly`);
  }
  const scoped = src("lib/access/scoped-siblings.ts");
  assert.match(scoped, /if \(\(await getAccessScope\(\)\) !== "medhelp60"\) return siblings;/, "every other viewer gets the unscoped answer, unchanged");
  assert.match(scoped, /nextInScope \? siblings\.nextHref : null/);
});

// ── 4. Dicas and the tips ───────────────────────────────────────────────────────────────────────────────────────────

test("tips: a regular or Plus student reads exactly the tips they read before", () => {
  for (const key of COACH_KEYS) {
    for (const scope of ["full", "none", undefined]) {
      const r = tipFor(key as CoachKey, scope);
      assert.equal(r.tip, TIPS[key as CoachKey], `${key} (${String(scope)})`);
      assert.equal(r.prefix, "onboarding");
    }
  }
  assert.ok(GUIDE_GROUPS.length > 0);
  assert.equal(GUIDE_GROUPS.flatMap((g) => g.keys).includes("plano"), true, "the regular guide still lists Meu Plano");
});

test("tips: a 60D-only student's tips name only what their intensivo holds, and link only inside the scope", () => {
  const FORBIDDEN = /Meu Plano|Flashcards|Revalida Up|Resumos|MedVoice|Relatório|Estudar\b|\bBusca\b|Estudo por Questões|especialidades? (que|do) seu plano/i;
  const keys = MEDHELP60_GUIDE_GROUPS.flatMap((g) => g.keys);
  assert.ok(keys.length >= 8);
  for (const key of keys) {
    const { tip, prefix } = tipFor(key, "medhelp60");
    const text = [tip.title, tip.body, tip.reviewNote, tip.section?.title, tip.section?.body, tip.hrefLabel].filter(Boolean).join(" ");
    assert.doesNotMatch(text, FORBIDDEN, `${key}: ${text.match(FORBIDDEN)?.[0]}`);
    if (tip.href) assert.equal(medhelp60Href(tip.href), tip.href, `${key} → ${tip.href} must be reachable by a 60D-only student`);
    assert.ok(prefix === "onboarding" || prefix === MEDHELP60_TIP_PREFIX);
    assert.ok(key in MEDHELP60_TIP_PLACES, `${key} has a place line in the 60D guide`);
  }
  // the variants read their own site_content rows: editing a regular tip never changes what a 60D-only student reads
  assert.equal(tipFor("welcome", "medhelp60").prefix, MEDHELP60_TIP_PREFIX);
  assert.equal(tipFor("welcome", "full").prefix, "onboarding");
  // the tips that were right as they are are reused, not copied
  assert.equal(tipFor("formula", "medhelp60").tip, TIPS.formula);
  assert.ok(!("formula" in MEDHELP60_TIPS));
});

test("tips: the escolha text is Karina's, with the Meu Plano sentence turned into the schedule", () => {
  const regular = TIPS["medhelp-60d"].section!;
  const only = MEDHELP60_TIPS["medhelp-60d"]!.section!;
  assert.equal(only.title, regular.title);
  assert.ok(regular.body.startsWith(only.body.split("\n\n")[0]), "the first paragraph is word for word");
  assert.match(only.body, /Os conteúdos selecionados ficam disponíveis pelo menu Revisão\./);
  assert.match(only.body, /não são acrescentadas ao cronograma\.$/);
  assert.doesNotMatch(only.body, /Meu Plano/);
});

test("Dicas page, welcome box and tip boxes read the variant for the scope the layout gives them", () => {
  const provider = src("providers/onboarding-provider.tsx");
  assert.match(provider, /scope\?: AccessScope/);
  assert.match(provider, /scope = "full"/);
  assert.match(src("app/app/layout.tsx"), /<OnboardingProvider content=\{onboardingContent\} scope=\{scope\}>/);
  assert.match(src("components/onboarding/coachmark.tsx"), /const \{ tip, prefix \} = tipFor\(coachKey, scope\);/);
  assert.match(src("components/onboarding/welcome-card.tsx"), /const \{ tip, prefix \} = tipFor\("welcome", scope\);/);
  const page = src("app/app/comecar/page.tsx");
  assert.match(page, /const groups = only60d \? MEDHELP60_GUIDE_GROUPS : GUIDE_GROUPS;/);
  assert.match(page, /const place = only60d \? \(MEDHELP60_TIP_PLACES\[key\] \?\? null\) : TIP_PLACES\[key\];/);
});

// ── 5. The home and the 60D page of the 60D-only student ────────────────────────────────────────────────────────────

test("/app: a 60D-only student gets their own home before anything else; the dashboard path is unchanged", () => {
  const s = src("app/app/page.tsx");
  const iHome = s.indexOf('if ((await getAccessScope()) === "medhelp60") return <IntensivoHome />;');
  const iGate = s.indexOf("await requireFullAccess();");
  assert.ok(iHome > 0 && iGate > iHome, "the 60D-only branch comes first, then the regular gate");
  assert.doesNotMatch(s, /requireMemberArea\(/);
});

test("/app/medhelp-60d: the branch for a 60D-only student, and the regular body stays as it was", () => {
  const s = src("app/app/medhelp-60d/page.tsx");
  assert.match(s, /await requireMemberArea\(\);/);
  assert.match(s, /if \(\(await getAccessScope\(\)\) === "medhelp60"\) \{\s*const fora = \(await searchParams\)\?\.fora;\s*return <IntensivoMedhelp60Page fora=\{fora === "aguarde" \? "aguarde" : fora === "1" \? "fora" : null\} \/>;/);
  // the regular / Plus page: the three cards, the schedule with the Meu Plano link, the locked and next-cycle states
  assert.match(s, /<Medhelp60Accordion \/>/);
  assert.match(s, /Revisão intensiva para os últimos 60 dias antes da prova\./);
  assert.match(s, /<Medhelp60Cronograma\s+cronograma=\{d60\.cronograma\}/);
  assert.doesNotMatch(s.slice(s.indexOf("<Medhelp60Cronograma")), /availabilitySlot/, "the regular schedule gets no availability slot");
  assert.match(s, /<Medhelp60NextCycle/);
  assert.match(s, /previousCycle && <Medhelp60PreviousCycle history=\{previousCycle\} \/>/);
});

test("the schedule component renders as before without the slot; with it, the Meu Plano link is replaced", () => {
  const s = src("components/content/medhelp-60d-cronograma.tsx");
  assert.match(s, /\{availabilitySlot \?\? \(\s*<>\s*<Link\s+href="\/app\/plano"/, "no slot: the very same link and note");
  assert.match(s, /Ajustar no Meu Plano/);
  assert.match(s, /Os tempos são estimativas\. O MedHelp 60D e o Meu Plano usam a mesma disponibilidade\./);
  assert.match(s, /aumente sua disponibilidade no Meu Plano ou escolha o que concluir primeiro\./, "the regular over-load note is untouched");
  assert.match(s, /intensivo=\{availabilitySlot !== undefined\}/);
  assert.match(s, /aumente sua disponibilidade em \\u201cAjustar disponibilidade de estudo\\u201d|aumente sua disponibilidade em “Ajustar disponibilidade de estudo”/);
});

test("pre-opening: the presentation and the opening date, every resource locked and nothing a link", () => {
  const presale = src("components/intensivo/intensivo-presale.tsx");
  const cards = src("components/intensivo/intensivo-resource-cards.tsx");
  assert.match(presale, /Matrícula confirmada/);
  assert.match(presale, /INTENSIVO_NAME/);
  assert.match(presale, /Orientações de acesso/);
  assert.match(presale, /href="\/suporte"/, "the support channel");
  assert.match(presale, /<IntensivoResourceCards mode="locked"/);
  assert.match(presale, /ctx\.examConfirmed && ctx\.unlockKey/, "the countdown only for a confirmed exam");
  // locked mode renders a div, never a link
  const locked = cards.slice(cards.indexOf('mode === "locked" ?'), cards.indexOf(") : r.href.startsWith"));
  assert.doesNotMatch(locked, /<Link|<a /);
  assert.match(locked, /aria-disabled="true"/);
  // the page branch: closed = the pre-sale state, open = the six resources
  const page = src("components/intensivo/intensivo-page.tsx");
  assert.match(page, /ctx\.opened \? \(/);
  assert.match(page, /<IntensivoPresalePage ctx=\{ctx\} \/>/);
  assert.match(page, /<IntensivoResourceCards mode="open" \/>/);
  assert.match(page, /<IntensivoSchedule/);
});

test("the opening state comes from the same answer as the gate, and a staff preview is read-only", () => {
  const s = src("lib/medhelp60/intensivo-server.ts");
  assert.match(s, /opened: access\.unlocked/);
  assert.match(s, /get60dAccess\(\)/);
  assert.doesNotMatch(s, /\.(insert|update|upsert|delete)\(/, "the loader writes nothing");
  assert.match(s, /staffPreview = !pick \|\| pick\.cohortId === 0/);
  // the exam shown is the schedule's own, so the page cannot disagree with the schedule it shows
  assert.match(s, /examKey: d60 \? d60\.cronograma\.examKey/);
});

test("the availability editor on the 60D page is Meu Plano's own component, saving to the same place", () => {
  const editor = src("app/app/plano/availability-editor.tsx");
  assert.match(editor, /variant\?: "plano" \| "medhelp60"/);
  assert.match(editor, /variant = "plano"/, "Meu Plano keeps the default");
  assert.match(editor, /variant === "plano" && \(\s*<>\s*\{\/\* Date-range pauses \*\/\}/, "pauses and the shorter day are Meu Plano only");
  assert.match(editor, /useAutosave<number>\(prefs\.daily_minutes, \(m\) => setDailyMinutes\(m\), 800\)/);
  assert.match(editor, /useAutosave\(prefs\.available_days, \(m\) => setAvailableDays\(m\)\)/);
  assert.match(editor, /useAutosave\(prefs\.recurring_off_days, \(m\) => setRecurringOffDays\(m\)\)/);
  const plano = src("app/app/plano/plano-client.tsx");
  assert.match(plano, /import \{ AvailabilityEditor, SaveNote, type PauseRow \} from "\.\/availability-editor";/);
  assert.match(plano, /<AvailabilityEditor prefs=\{prefs\} pauses=\{pauses\} \/>/, "Meu Plano renders it with no variant");
  assert.doesNotMatch(plano, /function AvailabilityEditor/, "one component, not two copies");
  const sched = src("components/intensivo/intensivo-schedule.tsx");
  assert.match(sched, /variant="medhelp60"/);
  assert.match(sched, /AVAILABILITY_LINK_LABEL/);
  assert.match(sched, /availabilityFit\(cronograma, weeklyMinutes\)/);
  assert.match(sched, /availabilitySlot=\{slot\}/);
});

test("saving the availability: three actions accept a 60D-only student, and only while their 60D is open", () => {
  const s = src("actions/study-plan.ts");
  const guard = s.slice(s.indexOf("async function getAvailabilityUser"), s.indexOf("// ── Schedule / Availability actions"));
  assert.match(guard, /if \(\(await getAccessScope\(\)\) !== "medhelp60"\) return user;/, "everyone else: the user, as before");
  assert.match(guard, /return \(await get60dAccess\(\)\)\.unlocked \? user : null;/);
  const users = [...s.matchAll(/export async function (\w+)[^{]*\{[^]*?(?:await (getUser|getAvailabilityUser)\(\))/g)];
  const byFn = new Map(users.map((m) => [m[1], m[2]]));
  for (const fn of ["setAvailableDays", "setRecurringOffDays", "setDailyMinutes"]) assert.equal(byFn.get(fn), "getAvailabilityUser", fn);
  for (const [fn, who] of byFn) if (!["setAvailableDays", "setRecurringOffDays", "setDailyMinutes"].includes(fn)) assert.equal(who, "getUser", `${fn} stays closed to a 60D-only student`);
  assert.equal((s.match(/await getAvailabilityUser\(\)/g) ?? []).length, 3);
});

// ── 6. Every link a 60D-only student can reach stays inside their scope ─────────────────────────────────────────────

test("links: every /app address written in the intensivo components is inside the scope", () => {
  const files = walk(path.join(SRC, "components", "intensivo")).concat([path.join(SRC, "lib", "access", "intensivo.ts"), path.join(SRC, "lib", "medhelp60", "intensivo-server.ts")]);
  const found = new Set<string>();
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/["'`](\/app(?:\/[A-Za-z0-9._-]+)*)(?:[?#][^"'`]*)?["'`]/g)) found.add(m[1]);
  }
  assert.ok(found.size >= 6, [...found].join(", "));
  for (const href of found) assert.equal(medhelp60Href(href), href, `${href} is outside the scope of a 60D-only student`);
});

test("links: the tips a 60D-only student reads, and the guide's own links, are all in scope", () => {
  for (const tip of Object.values(MEDHELP60_TIPS)) if (tip?.href) assert.equal(medhelp60Href(tip.href), tip.href, tip.key);
  const guide = src("app/app/comecar/page.tsx");
  assert.match(guide, /\{ label: "Início", href: "\/app" \}/);
  assert.match(guide, /<VoltarButton fallbackHref="\/app" \/>/);
});

test("notifications: a 60D-only student's bell links stay in scope; everyone else's are the stored addresses", () => {
  const bell = src("components/layout/notification-bell.tsx");
  assert.match(bell, /scope = "full"/);
  assert.match(bell, /const hrefOf = \(n: UserNotification\) => \(only60d \? medhelp60Href\(n\.href \?\? undefined\) \?\? null : n\.href\);/);
  assert.match(bell, /href=\{only60d \? MEDHELP60_HOME : "\/app\/plano"\}/);
  assert.match(bell, /Ver seu plano de estudos →/, "the regular footer is untouched");
  assert.match(bell, /Você receberá avisos sobre seu plano de estudos aqui\./, "the regular empty text is untouched");
  assert.match(src("components/layout/notification-bell-server.tsx"), /scope=\{scope\}/);
  assert.match(src("app/app/layout.tsx"), /<NotificationBellServer scope=\{scope\} \/>/);
  // the destinations the cron and the announcements write, as a 60D-only student's bell resolves them
  assert.equal(medhelp60Href("/app/plano"), "/app/medhelp-60d");
  assert.equal(medhelp60Href("/app/relatorio"), "/app/medhelp-60d");
  assert.equal(medhelp60Href("/app/revisao"), "/app/revisao");
  assert.equal(medhelp60Href("/app"), "/app");
});

test("blocked access: the gates send a 60D-only student to the 60D page with a notice, and the page says why", () => {
  const gate = src("lib/membership-gate.ts");
  assert.equal((gate.match(/redirect\(`\$\{MEDHELP60_HOME\}\?fora=1`\)/g) ?? []).length, 1, "requireFullAccess: never part of the intensivo");
  // requirePageAccess (final audit, 2026-12-09): a page outside the scope reads "não faz parte" even before the opening;
  // only an intensivo page not open yet reads "ainda não está aberto".
  assert.match(gate, /\?fora=\$\{\(await medhelp60PageInScope\(page\.id\)\) \? "aguarde" : "1"\}/);
  const page = src("components/intensivo/intensivo-page.tsx");
  assert.match(page, /Esse conteúdo não faz parte do MedHelp 60D\./);
  assert.match(page, /Esse conteúdo ainda não está aberto/);
  assert.match(page, /\{fora && \(/);
  assert.match(page, /fora === "aguarde" && !ctx\.opened/);
});

test("other screens: Revisão, the AudioCards index and the breadcrumbs speak the intensivo's language to a 60D-only student", () => {
  const rev = src("app/app/revisao/page.tsx");
  assert.match(rev, /only60d\s*\?\s*"Você está em dia\. As páginas da Fórmula MedHelp/);
  assert.match(rev, /: "Você está em dia\. Resolva questões e flashcards — eles voltam aqui para revisão na hora certa\."/, "the regular empty text is untouched");
  const hub = src("app/app/[specialty]/page.tsx");
  assert.match(hub, /k="audiocards\.hub\.intro\.medhelp60"/);
  assert.match(hub, /fallback="Revisão passiva: os mesmos cartões dos Flashcards/, "the regular intro is untouched");
  const slug = (src("app/app/[specialty]/[slug]/page.tsx") + src("components/content/content-page-view.tsx"));
  assert.match(slug, /only60d \? builtCrumbs\.map\(\(c\) => \(\{ \.\.\.c, href: medhelp60Href\(c\.href\) \}\)\) : builtCrumbs/);
  const page = src("components/intensivo/intensivo-page.tsx");
  assert.match(page, /crumbs=\{\[\{ label: "Início", href: "\/app" \}, \{ label: "MedHelp 60D" \}\]\}/, "the home icon leads to /app, not to the public site");
});

test("the regular and Plus student's home, menu and 60D page keep their own components", () => {
  const home = src("app/app/page.tsx");
  assert.match(home, /\{ id: "questoes", {3}label: "Estudo por Questões"/);
  assert.match(home, /href: "\/app\/estudo-por-questoes"/);
  const header = src("components/layout/member-header.tsx");
  assert.match(header, /\{ href: "\/app\/plano", {3}label: "Meu Plano", highlight: true \}/);
  assert.match(header, /<EstudarMenu pathname=\{pathname\} currentType=\{currentType\} \/>/);
  const accordion = src("components/content/medhelp-60d-accordion.tsx");
  assert.match(accordion, /title: "Fórmula MedHelp"/);
  assert.match(accordion, /title: "Simulados 100Q"/);
  assert.doesNotMatch(accordion, /AudioCards|Revisão/, "the regular page keeps its three cards: AudioCards and Revisão are the 60D-only student's");
});

test("visual rules: the intensivo components use semantic tokens only and no asChild", () => {
  for (const f of walk(path.join(SRC, "components", "intensivo"))) {
    const s = readFileSync(f, "utf8");
    assert.doesNotMatch(s, /asChild/, f);
    assert.doesNotMatch(s, /(?<![&\w])#(?!f59e0b\b)[0-9a-fA-F]{6}\b/, `${path.basename(f)}: literal colour`);
    assert.doesNotMatch(s, /new Date\(\)\.(getDay|getHours)\(|toISOString\(\)\.split/, `${path.basename(f)}: "today" comes from lib/br-date.ts`);
  }
});

test("staff preview 'como aluno do MedHelp 60D': the schedule counts back from the turma the page names (one turma, never the staff member's own past one)", () => {
  const server = src("lib/medhelp60/intensivo-server.ts");
  assert.match(server, /loadD60\(user\.id, admin, \{ staffPreviewAs60d: staffPreview \}\)/);
  const cron = src("lib/medhelp60/cronograma-server.ts");
  assert.match(cron, /async function examOf\(admin: Admin, userId: string, todayKey: string, nextAhead = false\)/);
  assert.match(cron, /nextAhead \? \{ data: \[\] \} : await admin\.from\("user_cohort_memberships"\)/);
  // every other caller (the regular 60D page, Meu Plano) keeps the old rule: no flag passed
  assert.match(src("app/app/medhelp-60d/page.tsx"), /await loadD60\(user\.id\)/);
  assert.match(src("lib/study-plan/fetch.ts"), /await loadD60\(userId, admin\)/);
});
