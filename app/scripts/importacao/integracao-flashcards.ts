/**
 * Integration scenarios of the Flashcards import (Etapa I5) against the TEST COPY.
 *
 * It runs the REAL Server Actions (analyzeFlashcards, writeFlashcardDrafts, publishFlashcardImport, cancelImport) with
 * only two things replaced: the signed-in editor and `revalidatePath`. Everything else is the app's own code talking to
 * the copy's API (http://127.0.0.1:56321) and database (127.0.0.1:56322). Refuses anything that is not 127.0.0.1.
 *
 * It WRITES drafts on the copy (that is the point) and CANCELS the imports it does not publish; cancelled import rows stay
 * in the log (history is never deleted). Scenario 6 really PUBLISHES one deck on the copy (one answer changed) and then
 * imports the original text back and publishes again: the deck's cards end exactly as they started (checked by hash);
 * the two versions, the change log and the import rows stay as history. No scenario touches the CDN (the Flashcards
 * publication is SQL only; no audio is uploaded or promoted).
 *
 * Run from app/ (needs the copy running):
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/integracao-flashcards.ts <karina-asma.docx> <karina-pneumologia-folder>
 */

import { mock } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const file = (...p: string[]) => pathToFileURL(path.join(APP, ...p)).href;
const plain = (...p: string[]) => path.join(APP, ...p);

for (const line of readFileSync(plain(".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
if (!/^http:\/\/127\.0\.0\.1:56321\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") || !/@127\.0\.0\.1:56322\//.test(process.env.DATABASE_URL ?? "")) {
  throw new Error("refusing to run: the environment does not point at the test copy (127.0.0.1:56321 / 56322)");
}
const sql = postgres(process.env.DATABASE_URL as string, { max: 1 });
const [karinaAsma, karinaFolder] = process.argv.slice(2);
if (!karinaAsma || !karinaFolder) throw new Error("usage: integracao-flashcards.ts <karina-asma.docx> <karina-pneumologia-folder>");

const [editor] = await sql`select id from profiles where role in ('super_admin','content_admin') order by role desc, created_at limit 1`;
if (!editor) throw new Error("no content admin in the copy");
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: editor.id } } }) },
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: "super_admin" } }) }) }) }),
    }),
  },
});
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: () => {} } });

const { analyzeFlashcards, writeFlashcardDrafts, publishFlashcardImport } = await import("@/actions/importacao-flashcards");
const { cancelImport } = await import("@/actions/importacao");
const { createImportRevertDrafts, publishImportRevert } = await import("@/actions/importacao-reversao");
const { getDraftAudiocardPreview } = await import("@/actions/content-drafts");
const { readDocx } = await import("@/lib/import/docx-reader");
const { parseFlashcards } = await import("@/lib/import/flashcards");
type ParsedFcCard = import("@/lib/import/flashcards").ParsedFcCard;
type FcImportFileInput = import("@/lib/import/tipos-flashcards").FcImportFileInput;
type FcChoice = import("@/lib/import/analise-flashcards").FcChoice;

let failures = 0;
const ok = (cond: unknown, label: string, extra?: unknown) => {
  if (cond) console.log("  ok   ", label);
  else {
    failures++;
    console.log("  FAIL ", label, extra === undefined ? "" : JSON.stringify(extra).slice(0, 700));
  }
};

async function parsedOf(docx: string) {
  const bytes = new Uint8Array(readFileSync(docx));
  const p = parseFlashcards(await readDocx(bytes));
  return { parsed: p, sha: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, name: path.basename(docx) };
}
const inputOf = (f: { sha: string; size: number; name: string }, cards: ParsedFcCard[], mode: "individual" | "lote" = "lote"): FcImportFileInput => ({ fileName: f.name, fileSha256: f.sha, fileSize: f.size, templateVersion: 1, mode, cards });
const setText = (c: ParsedFcCard, part: "front" | "back", t: string) => {
  c[part] = [{ t }];
};

// ── numbers that must not move ──
async function snapshot() {
  const [c] = await sql`select count(*)::int n, md5(string_agg(id::text || ':' || coalesce(group_id::text,'') || ':' || position::text || ':' || md5(text || '|' || answer || '|' || coalesce(tip,'') || '|' || coalesce(image_url,'')), ',' order by id)) h from flashcard_items`;
  const [g] = await sql`select count(*)::int n, md5(string_agg(id::text || ':' || page_id::text || ':' || position::text || ':' || label || ':' || coalesce(audiocard_lesson_id::text,''), ',' order by id)) h from flashcard_groups`;
  const [f] = await sql`select count(*)::int n, md5(string_agg(flashcard_item_id::text || ':' || position::text, ',' order by position)) h from free_flashcard_deck`;
  const [a] = await sql`select count(*)::int n from quiz_attempts`;
  const [d] = await sql`select count(*)::int n from content_drafts`;
  const [q] = await sql`select count(*)::int n, md5(string_agg(id::text || ':' || md5(question || answers::text), ',' order by id)) h from quiz_questions where archived_at is null`;
  const [l] = await sql`select md5(string_agg(l.id::text || ':' || md5(coalesce(l.body_html,'') || coalesce(l.audio_url,'')), ',' order by l.id)) h from lessons l where l.id in (select audiocard_lesson_id from flashcard_groups where audiocard_lesson_id is not null)`;
  return { cards: c.n, cardsHash: c.h, groups: g.n, groupsHash: g.h, freeDeck: f.n, freeDeckHash: f.h, attempts: a.n, drafts: d.n, questions: q.n, questionsHash: q.h, audiocardLessonsHash: l.h };
}
const deckCards = async (pageId: number) => (await sql`select i.id, i.group_id, i.position, i.text, i.answer, i.tip from flashcard_items i join flashcard_groups g on g.id = i.group_id where i.page_id = ${pageId} order by g.position, i.position`).map((r) => ({ id: Number(r.id), group: Number(r.group_id), position: r.position as number, text: r.text as string, answer: r.answer as string, tip: r.tip as string | null }));

const [marked] = await sql`select count(*)::int n from flashcard_items where answer like '%(alteração de teste)%'`;
if (marked.n > 0) throw new Error("the copy still has a card marked by an interrupted earlier run: restore it first");
const before = await snapshot();
const imports: number[] = [];
const ASMA_DECK = 3799; // pneumologia-flashcards

console.log("1. Karina's real document of one topic (Pneumologia / Asma, 22/09/2026): the copy already has that text");
const asma = await parsedOf(karinaAsma);
{
  ok(asma.parsed.fileIssues.length === 0 && asma.parsed.cards.length > 0, `read: ${asma.parsed.cards.length} cards, no file error`, asma.parsed.fileIssues);
  ok(asma.parsed.topics.length === 1 && asma.parsed.topics[0].subject === "Asma", "one topic: Asma");
  const r = await analyzeFlashcards(inputOf(asma, asma.parsed.cards, "individual"));
  ok(r.ok, "analysis runs", r);
  if (r.ok) {
    const st: Record<string, number> = {};
    for (const a of r.items) st[a.status] = (st[a.status] ?? 0) + 1;
    console.log("        statuses:", JSON.stringify(st));
    ok(r.items.every((a) => a.status === "sem_alteracoes"), "every card of the real document is 'sem alterações'", r.items.filter((a) => a.status !== "sem_alteracoes").slice(0, 3).map((a) => [a.status, a.front]));
    ok(r.distribution.length === 1 && r.distribution[0].absent === 0, "no published card of the topic is left out", r.distribution);
  }
  const w = await writeFlashcardDrafts(inputOf(asma, asma.parsed.cards, "individual"), asma.parsed.cards.map((c) => ({ seq: c.seq, include: true })));
  ok(!w.ok && w.error === "NOTHING_SELECTED", "writing it is refused: nothing to write", w);
  const m = await analyzeFlashcards(inputOf(asma, [...asma.parsed.cards, { ...asma.parsed.cards[0], seq: 9999, subject: "Outro tema" }], "individual"));
  ok(!m.ok && m.error === "MODE_MISMATCH", "an 'individual' file with two topics is refused", m);
}

console.log("2. Karina's seven real documents of Pneumologia read as ONE batch: what has changed on the platform since 22/09");
{
  const files = readdirSync(karinaFolder).filter((n) => n.endsWith(".docx")).sort();
  const cards: ParsedFcCard[] = [];
  for (const f of files) {
    const p = await parsedOf(path.join(karinaFolder, f));
    for (const c of p.parsed.cards) cards.push({ ...c, seq: cards.length + 1 });
  }
  const sha = createHash("sha256").update(files.join("|")).digest("hex");
  const r = await analyzeFlashcards({ fileName: "pneumologia-lote.docx", fileSha256: sha, fileSize: 1, templateVersion: null, mode: "lote", cards });
  ok(r.ok && r.items.length === cards.length, `batch of ${files.length} files / ${cards.length} cards analysed`);
  if (r.ok) {
    const st: Record<string, number> = {};
    for (const a of r.items) st[a.status] = (st[a.status] ?? 0) + 1;
    console.log("        statuses:", JSON.stringify(st));
    const byTopic = new Map<string, Record<string, number>>();
    for (const a of r.items) {
      const t = byTopic.get(a.subject) ?? {};
      t[a.status] = (t[a.status] ?? 0) + 1;
      byTopic.set(a.subject, t);
    }
    for (const [t, c] of byTopic) console.log("        ", t.padEnd(28), JSON.stringify(c));
    ok(r.items.filter((a) => a.status === "erro").length === 0, "no card is an error");
    ok(!r.items.some((a) => a.target && a.target.cardId == null && a.status !== "novo"), "a new card is always 'novo'");
  }
}

console.log("3. Changes: one answer, one reworded question (admin picks), new cards, an unknown topic (admin picks the group)");
let importA = 0;
let liveWordedId: number | undefined;
let pickScenario: { all: ParsedFcCard[]; worded: ParsedFcCard; strange: ParsedFcCard; pickedWorded: FcChoice[] } | null = null;
{
  const base = asma.parsed.cards.map((c) => ({ ...c }));
  const target = base[2]; // changed answer
  setText(target, "back", text(target.back) + " (alteração de teste)");
  const worded = base[4]; // reworded question
  setText(worded, "front", text(worded.front).replace("?", " em adultos?"));
  const extra1: ParsedFcCard = { ...base[0], seq: base.length + 1, number: base.length + 1, front: [{ t: "Qual a pergunta nova de teste número um?" }], back: [{ t: "Resposta nova de teste número um." }] };
  const extra2: ParsedFcCard = { ...base[0], seq: base.length + 2, number: base.length + 2, front: [{ t: "Qual a pergunta nova de teste número dois?" }], back: [{ t: "Resposta nova de teste número dois." }], tip: [{ t: "Dica de teste." }] };
  const strange: ParsedFcCard = { ...base[0], seq: base.length + 3, number: 1, subject: "Tema que o baralho não tem", front: [{ t: "Pergunta de um tema desconhecido?" }], back: [{ t: "Resposta." }] };
  const all = [...base, extra1, extra2, strange];
  const r = await analyzeFlashcards(inputOf(asma, all));
  ok(r.ok, "analysis runs");
  if (!r.ok) throw new Error("analysis failed");
  const by = (seq: number) => r.items.find((a) => a.seq === seq)!;
  ok(by(target.seq).status === "alterado" && by(target.seq).target?.changed.join() === "resposta", "changed answer: 'alterado' (answer only)", by(target.seq).target?.changed);
  ok(by(worded.seq).status === "conferencia" && by(worded.seq).needs === "card" && by(worded.seq).candidates.length > 0, "reworded question: 'conferência', candidates offered", by(worded.seq).status);
  const liveWorded = by(worded.seq).candidates[0]?.cardId;
  liveWordedId = liveWorded;
  ok(by(extra1.seq).status === "novo" && by(extra2.seq).status === "novo", "two new cards: 'novo'");
  ok(by(strange.seq).status === "conferencia" && by(strange.seq).needs === "group", "unknown topic: 'conferência', the admin picks the group");
  ok(r.items.filter((a) => a.seq <= base.length && ![target.seq, worded.seq].includes(a.seq)).every((a) => a.status === "sem_alteracoes"), "every other card is 'sem alterações'");
  // without the admin's picks the reworded card and the strange one are never written
  const choices: FcChoice[] = all.map((c) => ({ seq: c.seq, include: true }));
  const pickedWorded = choices.map((c) => (c.seq === worded.seq ? { ...c, cardId: liveWorded } : c));
  const w0 = await writeFlashcardDrafts(inputOf(asma, all), choices);
  ok(w0.ok, "writing with no picks: only the cards that need no decision are written", w0);
  if (w0.ok) {
    imports.push(w0.importId);
    importA = w0.importId;
    ok(w0.pages.length === 1 && w0.pages[0].result === "ok" && w0.pages[0].items === 3, "one deck draft with 3 cards (changed answer + 2 new); the reworded and the unknown-topic cards left out", w0.pages);
    ok(w0.skippedItems.includes(worded.seq) && w0.skippedItems.includes(strange.seq), "the 2 cards that needed a decision are reported as left out", w0.skippedItems);
    ok(!w0.skippedItems.includes(target.seq) && !w0.skippedItems.includes(extra1.seq), "the written cards are not reported as left out");
    const [d] = await sql`select payload, revision from content_drafts where page_id = ${ASMA_DECK}`;
    ok(!!d, "the draft exists");
    const live = deckCardsFromRows(await deckCards(ASMA_DECK));
    const payload = d.payload as { groups: { id: number; key: string; label: string }[]; cards: { id: number | null; group_key: string; text: string; answer: string; tip: string | null }[] };
    ok(payload.cards.length === live.length + 2, `the draft has ${live.length + 2} cards (${live.length} published + 2 new)`, payload.cards.length);
    const kept = payload.cards.filter((c) => c.id != null);
    ok(kept.map((c) => Number(c.id)).join() === live.map((c) => c.id).join(), "every published card keeps its id and its order");
    const changedOnes = kept.filter((c) => { const l = live.find((x) => x.id === Number(c.id))!; return l.text !== c.text || l.answer !== c.answer || (l.tip ?? null) !== (c.tip ?? null); });
    ok(changedOnes.length === 1 && text1(changedOnes[0].answer).endsWith("(alteração de teste)"), "exactly one published card differs (the answer)", changedOnes.map((c) => c.id));
    const news = payload.cards.filter((c) => c.id == null);
    const lastOfGroup = payload.cards.filter((c) => c.group_key === news[0].group_key);
    ok(news.length === 2 && lastOfGroup.slice(-2).every((c) => c.id == null) && news[1].tip === "Dica de teste." && news[0].tip == null, "the new cards are at the end of their group, in the file's order", news);
    ok(JSON.stringify(payload.groups.map((g) => [g.id, g.label])) === JSON.stringify((await sql`select id, label from flashcard_groups where page_id = ${ASMA_DECK} order by position`).map((g) => [Number(g.id), g.label])), "the groups are exactly the published ones (none created)");
    const [row] = await sql`select items, status from content_import_pages where import_id = ${w0.importId} and page_id = ${ASMA_DECK}`;
    ok(row && row.status === "rascunho" && (row.items as unknown[]).length === 3, "the import log has the 3 items", row?.items);
    // the published deck did not change
    ok(JSON.stringify(await deckCards(ASMA_DECK)) === JSON.stringify(live), "the PUBLISHED deck is untouched");
    // a second import of the same deck while the draft exists is refused with a notice
    const r2 = await analyzeFlashcards(inputOf(asma, all));
    ok(r2.ok && r2.items.some((a) => a.target?.skipped === "PAGE_HAS_DRAFT"), "while the draft exists the deck's cards are held back (PAGE_HAS_DRAFT)");
    const w2 = await writeFlashcardDrafts(inputOf(asma, all), choices);
    ok(!w2.ok && w2.error === "NOTHING_SELECTED", "a second write is refused", w2);
    // the AudioCard texts the draft would produce (computed and undone by the database)
    const pv = await getDraftAudiocardPreview(ASMA_DECK);
    ok(pv.ok, "the AudioCard preview of the draft works", pv);
    // publication rehearsal in ONE rolled-back transaction: the database function the page editor uses
    const free0 = await sql`select flashcard_item_id from free_flashcard_deck order by position`;
    const rehearsal = await sql
      .begin(async (tx) => {
        const res = await tx`select content_flashcard_draft_publish(${ASMA_DECK}, ${d.revision}, ${editor.id}, null, 'editorial') as r`;
        const after = await tx`select id, group_id, position, text, answer, tip from flashcard_items where page_id = ${ASMA_DECK} order by group_id, position`;
        const free1 = await tx`select flashcard_item_id from free_flashcard_deck order by position`;
        const audioChanged = await tx`select count(*)::int n from flashcard_item_changes`;
        throw Object.assign(new Error("rollback"), { rehearsal: { res: res[0].r, after, free1, audioChanged } });
      })
      .catch((e: { rehearsal?: unknown }) => e.rehearsal as { res: { ok: boolean; version?: number; error?: string }; after: { id: string; group_id: string; position: number; text: string; answer: string }[]; free1: unknown[] });
    ok(rehearsal.res.ok === true, "the publication function accepts the draft (rolled back)", rehearsal.res);
    ok(rehearsal.after.length === live.length + 2, "after publishing the deck would have +2 cards");
    ok(live.every((l) => rehearsal.after.some((a) => Number(a.id) === l.id && Number(a.group_id) === l.group && a.position === l.position)), "every published card keeps its id, group and position");
    ok(JSON.stringify(rehearsal.free1) === JSON.stringify(free0), "the free deck is the same");
    const [still] = await sql`select count(*)::int n from content_drafts where page_id = ${ASMA_DECK}`;
    ok(still.n === 1, "the rehearsal rolled back: the draft is still there");
  }
  pickScenario = { all, worded, strange, pickedWorded };
}

console.log("4. Cancel: the draft goes, the published deck and the import log stay");
{
  const c = await cancelImport(importA);
  ok(c.ok && c.discarded.length === 1, "cancel discards the draft", c);
  const [n] = await sql`select count(*)::int n from content_drafts where page_id = ${ASMA_DECK}`;
  ok(n.n === 0, "no draft left");
  // the picks (analysis only): the reworded question replaces the card she chose; the unknown topic goes to the group she chose
  if (pickScenario) {
    const { all, worded, strange, pickedWorded } = pickScenario;
    const [gAsma] = await sql`select id from flashcard_groups where page_id = ${ASMA_DECK} and label = 'Asma'`;
    const picked = await analyzeFlashcards(inputOf(asma, all), [...pickedWorded, { seq: strange.seq, include: true, groupId: Number(gAsma.id) }]);
    ok(picked.ok && picked.items.find((a) => a.seq === worded.seq)?.status === "alterado" && picked.items.find((a) => a.seq === worded.seq)?.target?.changed.join() === "pergunta" && picked.items.find((a) => a.seq === worded.seq)?.target?.cardId === liveWordedId, "with the admin's pick the reworded question replaces that card (its question; the answer was the same)");
    ok(picked.ok && picked.items.find((a) => a.seq === strange.seq)?.status === "novo", "with the admin's group the unknown-topic card is a new card in that group");
    const pickedNew = await analyzeFlashcards(inputOf(asma, all), [{ seq: worded.seq, include: true, cardId: "new" }]);
    ok(pickedNew.ok && pickedNew.items.find((a) => a.seq === worded.seq)?.status === "novo", "'new card' makes it a new card");
  }
  const [i] = await sql`select status from content_imports where id = ${importA}`;
  ok(i.status === "cancelada", "the import is marked cancelled");
}

console.log("5. Identification errors and invalid input");
{
  const bad: ParsedFcCard = { ...asma.parsed.cards[0], seq: 1, specialty: "astrologia" };
  const r = await analyzeFlashcards(inputOf(asma, [bad]));
  ok(r.ok && r.items[0].status === "erro" && r.items[0].issues.some((i) => i.issue.code === "SPECIALTY_NOT_FOUND"), "unknown specialty: error of identification");
  const r2 = await analyzeFlashcards({ ...inputOf(asma, [asma.parsed.cards[0]]), fileSha256: "nope" });
  ok(!r2.ok && r2.error === "INVALID_INPUT", "a malformed file hash is refused");
  const evil: ParsedFcCard = { ...asma.parsed.cards[0], seq: 1, back: [{ t: "<img src=x onerror=alert(1)>" }] };
  const r3 = await analyzeFlashcards(inputOf(asma, [evil]));
  ok(r3.ok && r3.items[0].status === "erro", "HTML-looking text is an error, never written");
  const dup = [asma.parsed.cards[0], { ...asma.parsed.cards[0] }];
  const r4 = await analyzeFlashcards(inputOf(asma, dup));
  ok(!r4.ok && r4.error === "INVALID_INPUT", "two cards with the same sequence number are refused");
}

console.log("6. Real publication on the copy (one answer changed) and the way back, by reverting the import (I7)");
{
  const orig = await deckCards(ASMA_DECK);
  const target = asma.parsed.cards[2];
  const changed = asma.parsed.cards.map((c) => ({ ...c }));
  setText(changed[2], "back", text(target.back) + " (alteração de teste)");
  const all = changed.map((c) => ({ seq: c.seq, include: true }));
  const w = await writeFlashcardDrafts(inputOf(asma, changed), all);
  ok(w.ok && w.pages[0]?.result === "ok" && w.pages[0].items === 1, "draft with the one changed card", w);
  if (!w.ok) throw new Error("write failed");
  imports.push(w.importId);
  const [dv0] = await sql`select coalesce(max(version),0)::int v from content_versions where page_id = ${ASMA_DECK}`;
  const p = await publishFlashcardImport(w.importId, [ASMA_DECK], "editorial");
  ok(p.ok && p.pages[0]?.result === "ok" && (p.pages[0].version ?? 0) === dv0.v + 1, "published through content_flashcard_draft_publish (version +1)", p);
  const now = await deckCards(ASMA_DECK);
  ok(now.length === orig.length && now.every((c, i) => c.id === orig[i].id && c.position === orig[i].position && c.group === orig[i].group), "same cards, same ids, same positions");
  const changedCard = now.find((c) => c.answer.endsWith("(alteração de teste)"));
  ok(now.filter((c, i) => c.answer !== orig[i].answer || c.text !== orig[i].text).length === 1 && !!changedCard, "exactly the one answer changed");
  const [ip] = await sql`select status, published_version from content_import_pages where import_id = ${w.importId} and page_id = ${ASMA_DECK}`;
  ok(ip.status === "publicada" && Number(ip.published_version) === dv0.v + 1, "the import log marks the deck as published, with its version", ip);
  const [log] = await sql`select count(*)::int n, max(change_kind) k from flashcard_item_changes where item_id = ${changedCard!.id} and changed_at > now() - interval '5 minutes'`;
  ok(log.n >= 1 && log.k === "editorial", "the change log of the card recorded it, with the kind chosen", log);
  const [dr] = await sql`select count(*)::int n from content_drafts where page_id = ${ASMA_DECK}`;
  ok(dr.n === 0, "the draft was consumed by the publication");
  const again = await publishFlashcardImport(w.importId, [ASMA_DECK], "editorial");
  ok(again.ok && again.pages[0]?.result === "NO_DRAFT", "publishing the same import again is refused (no draft)", again);
  // the way back (I7): the revert draft is the deck right before the import, then it is published like the deck editor
  const rd = await createImportRevertDrafts(w.importId);
  ok(rd.ok && rd.pages.length === 1 && rd.pages[0].result === "ok", "revert draft created for the deck", rd);
  const [rdd] = await sql`select (payload->>'restored_from')::int rf from content_drafts where page_id = ${ASMA_DECK}`;
  ok(rdd && rdd.rf === dv0.v, "the revert draft is the version before the import", rdd);
  ok(JSON.stringify(await deckCards(ASMA_DECK)) === JSON.stringify(now), "nothing changes for students until the revert is published");
  const rp = await publishImportRevert(w.importId);
  ok(rp.ok && rp.pages.length === 1 && rp.pages[0].result === "ok" && rp.pages[0].version === dv0.v + 2, "revert published through content_flashcard_draft_publish (version +1)", rp);
  const final = await deckCards(ASMA_DECK);
  ok(JSON.stringify(final) === JSON.stringify(orig), "the deck's cards are back exactly as they were (ids, groups, positions, texts)");
  const [rv] = await sql`select source, restored_from from content_versions where page_id = ${ASMA_DECK} and version = ${dv0.v + 2}`;
  ok(rv && rv.source === "restore" && Number(rv.restored_from) === dv0.v, "the version history records the revert as a restore of the version before the import", rv);
  const [rlog] = await sql`select count(*)::int n from flashcard_item_changes where item_id = ${changedCard!.id} and changed_at > now() - interval '5 minutes'`;
  ok(rlog.n >= 2, "the card's change log keeps both changes (the import and its revert)", rlog);
  const rd2 = await createImportRevertDrafts(w.importId);
  ok(rd2.ok && rd2.pages.every((x) => x.result === "SKIPPED"), "a reverted import is not reverted twice", rd2);
  const [dr2] = await sql`select count(*)::int n from content_drafts where page_id = ${ASMA_DECK}`;
  ok(dr2.n === 0, "no draft left on the deck");
}

console.log("7. Nothing else moved");
{
  const after = await snapshot();
  ok(after.cards === before.cards && after.cardsHash === before.cardsHash, "all flashcard_items identical (count and content hash)", [before.cards, after.cards]);
  ok(after.groups === before.groups && after.groupsHash === before.groupsHash, "all groups identical");
  ok(after.freeDeck === before.freeDeck && after.freeDeckHash === before.freeDeckHash, "the free deck is identical (50 cards, same ids, same order)", [before.freeDeck, after.freeDeck]);
  ok(after.attempts === before.attempts, "quiz_attempts unchanged");
  ok(after.questions === before.questions && after.questionsHash === before.questionsHash, "quiz_questions unchanged");
  ok(after.drafts === before.drafts, "no draft left on the copy", [before.drafts, after.drafts]);
  ok(after.audiocardLessonsHash === before.audiocardLessonsHash, "the AudioCard lessons (text and audio address) are identical after the round trip");
  const open = await sql`select id from content_imports where id = any(${imports}) and status = 'aberta' and resource = 'flashcards'`;
  console.log("        imports of this run still open (published ones stay open by design):", open.map((r) => Number(r.id)).join(", ") || "none");
}

console.log(failures === 0 ? "\nall scenarios passed" : `\n${failures} FAILURE(S)`);
await sql.end();
if (failures) process.exitCode = 1;

function text(segs: { t: string }[]): string {
  return segs.map((s) => s.t).join("");
}
function text1(s: string): string {
  return s;
}
function deckCardsFromRows<T>(rows: T[]): T[] {
  return rows;
}
