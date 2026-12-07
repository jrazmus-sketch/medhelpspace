// "Revisar o resumo do tema" inside a Revisão QUESTION session (Karina 2026-12-06, item 3) — the pure rules,
// client-safe and testable without Next or a browser.
//
// What the student does: answers a question wrong, taps "Revisar o resumo do tema", reads the Resumo, and wants to
// come back to the SAME question. Before this, the tap left the session at once: the answer was only recorded by the
// "Próximo" button (so it was lost), the whole position lived in React state (so it was lost), and the Resumo's
// footer offered "Próximo tópico" (new content). Now:
//   1. the tap RECORDS the answer first (the same write "Próximo" does — `gradeReviewItem`), then opens the Resumo;
//   2. the session's position, the answers given and the option chosen are saved in the tab (sessionStorage) before
//      the student leaves;
//   3. the Resumo shows "Modo revisão" + "Voltar à revisão" and no "Próximo tópico" (`?revisao=sessao-…`);
//   4. "Voltar à revisão" — or the browser's Back — lands on the session at the same question, answered, with its
//      explanation; "Próximo" then moves on WITHOUT recording the answer a second time.
// A question is recorded once per answer: `shouldGrade` is the single gate (no double step of the SM-2 schedule).
//
// Flashcards in the same session (Karina 2026-12-03 / 12-06) keep their own rules — four Anki buttons, a card answered
// "De novo" comes back at the END of the session, the repeat never counts and never moves the 1-day schedule
// (`answerPlan` / `gradeCard` in flashcard-anki.ts). What that needs to survive a trip to a Resumo is part of the
// state too: `extra` (the cards waiting to come back) and `sched` (each card's schedule as the server now holds it, so
// the interval above each button stays the one actually recorded). `answerFlashcard` is the one transition.

import type { ReviewMode } from "@/lib/review/queries";
import type { CardSchedule } from "@/lib/review/flashcard-anki";

/** Where the question session lives. */
export const SESSION_HREF = "/app/revisao/sessao";

/** Which session the student is in: a mode of the Revisão, or the on-demand review of one page. */
export type SessionIdentity = { mode: ReviewMode; page: number | null };

export function sameSession(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.mode === b.mode && a.page === b.page;
}

/** The session's own URL (what the Revisão links to; "Voltar à revisão" from the Resumo goes back to it). */
export function sessionHref(id: SessionIdentity): string {
  if (id.page != null) return `${SESSION_HREF}?page=${id.page}`;
  return id.mode === "due" ? SESSION_HREF : `${SESSION_HREF}?mode=${id.mode}`;
}

// ── The query value that tells a Resumo it was opened from a session ─────────────────────────────────────────────

/** `?revisao=` value for a Resumo opened from a session: `sessao-due`, `sessao-wrong`, `sessao-weak`, `sessao-pagina-12`. */
export function sessionReturnValue(id: SessionIdentity): string {
  return id.page != null ? `sessao-pagina-${id.page}` : `sessao-${id.mode}`;
}

const RETURN_RE = /^sessao-(?:(due|wrong|weak)|pagina-([1-9]\d{0,9}))$/;

/** Reads the value back; anything that is not exactly one of the above is NOT a session return (null). */
export function parseSessionReturn(
  value: string | string[] | undefined | null,
): SessionIdentity | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (typeof v !== "string") return null;
  const m = RETURN_RE.exec(v);
  if (!m) return null;
  return m[2] != null
    ? { mode: "due", page: Number(m[2]) }
    : { mode: m[1] as ReviewMode, page: null };
}

/** Adds the session context to a Resumo link (keeps any query it already has). */
export function withSessionReturnParam(href: string, id: SessionIdentity): string {
  const [path, hash] = href.split("#");
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}revisao=${sessionReturnValue(id)}${hash != null ? `#${hash}` : ""}`;
}

/** The "Voltar à revisão" target of a Resumo opened from a session, or null for any other way in. */
export function sessionReturnTarget(
  value: string | string[] | undefined | null,
): { href: string } | null {
  const id = parseSessionReturn(value);
  return id ? { href: sessionHref(id) } : null;
}

// ── The session's state ──────────────────────────────────────────────────────────────────────────────────────────

export type SessionResult = "correct" | "incorrect";

export type SessionState = {
  /** Position in the current deck. */
  idx: number;
  /** Items already recorded in the schedule this session (a recorded item is never recorded again). */
  results: Record<string, SessionResult>;
  /** The option chosen on each question, kept so a return shows it answered. */
  picks: Record<string, number>;
  done: boolean;
  /** "Refazer as erradas": the keys of the retry deck, else null. */
  retryKeys: string[] | null;
  /**
   * Flashcards answered "De novo", in the order they come back after the deck (Anki-style relearning). A card
   * answered "De novo" again while it is being repeated is added once more. Their keys are in `results` only for the
   * FIRST answer: the repeat never counts.
   */
  extra: string[];
  /**
   * PRESENTATION ONLY (Karina 2026-12-07, counters): for each card in `extra`, the deck position being answered when
   * it was sent back. It only feeds lib/review/flashcard-progress.ts, which keeps "Item N de M" on the ORIGINAL items
   * and shows the cards sent back as "De novo — revendo · Repetição k de n". Optional: an older snapshot has none.
   */
  extraAt?: number[];
  /**
   * The schedule of each flashcard answered in this session, as `gradeCard` says the server now holds it. A card
   * that has not been answered yet is not here: it still has the schedule it came with.
   */
  sched: Record<string, CardSchedule>;
};

export const FRESH_STATE: SessionState = {
  idx: 0,
  results: {},
  picks: {},
  done: false,
  retryKeys: null,
  extra: [],
  sched: {},
};

/** `kind:id` — the key of an item in `results` / `picks`. */
export function itemKeyOf(item: { kind: string; id: number }): string {
  return `${item.kind}:${item.id}`;
}

/**
 * The single gate to the schedule: an item is recorded only while it has no result in this session. "Próximo" after
 * a return from the Resumo, a second tap on "Revisar o resumo do tema", a double click — none records it again.
 */
export function shouldGrade(state: SessionState, key: string): boolean {
  return !(key in state.results);
}

export function withPick(state: SessionState, key: string, pick: number): SessionState {
  if (key in state.picks) return state; // the first answer stands
  return { ...state, picks: { ...state.picks, [key]: pick } };
}

export function withResult(
  state: SessionState,
  key: string,
  result: SessionResult,
): SessionState {
  if (key in state.results) return state;
  return { ...state, results: { ...state.results, [key]: result } };
}

/** Next question of the deck, or the summary after the last one. */
export function advance(state: SessionState, deckLength: number): SessionState {
  return state.idx >= deckLength - 1
    ? { ...state, done: true }
    : { ...state, idx: state.idx + 1 };
}

/**
 * The deck the student walks through: the BASE deck (every item, or only the wrong ones in "Refazer as erradas")
 * followed by the flashcards waiting to come back (`state.extra`). Everything at or beyond `baseDeck.length` is a
 * repeat: it never counts in the summary.
 */
export function buildDeck<T extends { kind: string; id: number }>(
  items: T[],
  state: Pick<SessionState, "retryKeys" | "extra">,
): { baseDeck: T[]; deck: T[] } {
  const retry = state.retryKeys ? new Set(state.retryKeys) : null;
  const baseDeck = retry ? items.filter((i) => retry.has(itemKeyOf(i))) : items;
  if (state.extra.length === 0) return { baseDeck, deck: baseDeck };
  const byKey = new Map(items.map((i) => [itemKeyOf(i), i] as const));
  return { baseDeck, deck: [...baseDeck, ...state.extra.flatMap((k) => byKey.get(k) ?? [])] };
}

/**
 * One answer to a flashcard (the Flashcards never go through `gradeReviewItem` / `shouldGrade`: their write is
 * `updateFlashcardSM2` with the rating, chosen by `answerPlan`). In one step:
 *   - `schedule` (what `gradeCard` says the server now holds) is remembered for the interval previews;
 *   - `counted` is the FIRST answer's result ("incorrect" only for "De novo"), null for a repeat — a repeat adds
 *     nothing to the summary, and a result already there is never overwritten;
 *   - `requeue` ("De novo") puts the card back at the end of the deck;
 *   - then on to the next item, or to the summary after the last one — a requeued card is a next item.
 * `deckLength` is the deck BEFORE this answer (the base deck plus the cards already waiting to come back).
 */
export function answerFlashcard(
  state: SessionState,
  a: {
    key: string;
    schedule: CardSchedule;
    counted: SessionResult | null;
    requeue: boolean;
    deckLength: number;
  },
): SessionState {
  let next: SessionState = { ...state, sched: { ...state.sched, [a.key]: a.schedule } };
  if (a.counted) next = withResult(next, a.key, a.counted);
  if (a.requeue)
    return advance(
      { ...next, extra: [...next.extra, a.key], extraAt: [...(next.extraAt ?? []), state.idx] },
      a.deckLength + 1,
    );
  return advance(next, a.deckLength);
}

/** "Refazer as erradas": the wrong ones start again (their results and picks are cleared so they can be recorded anew). */
export function startRetry(state: SessionState, wrongKeys: string[]): SessionState {
  const results = { ...state.results };
  const picks = { ...state.picks };
  for (const k of wrongKeys) {
    delete results[k];
    delete picks[k];
  }
  // The cards waiting to come back belong to the pass that just ended; the schedules stay (they mirror the server).
  return { idx: 0, results, picks, done: false, retryKeys: wrongKeys, extra: [], extraAt: [], sched: state.sched };
}

// ── Leaving the session to read ──────────────────────────────────────────────────────────────────────────────────

/**
 * The one rule behind "Revisar o resumo do tema" and "Revisar o tema no Revalida Up" (Karina 2026-12-06, item 5):
 * the student leaves the question ONLY after its answer is confirmed recorded. If the write answers `false`, rejects
 * (network, server action error) or throws, `navigate` is never called: the student stays on the same question with
 * the option they chose (that is session state, untouched here) and sees "Não foi possível registrar a resposta.
 * Tente de novo."; the next tap tries again. Answers whether the student left.
 */
export async function recordThenLeave(args: {
  /** The write. Resolves `true` only when the schedule row was saved. */
  record: () => Promise<boolean>;
  /** Opens the destination. Called at most once, and only after a confirmed record. */
  navigate: () => void;
}): Promise<boolean> {
  let confirmed = false;
  try {
    confirmed = (await args.record()) === true;
  } catch {
    confirmed = false;
  }
  if (!confirmed) return false;
  args.navigate();
  return true;
}

// ── What is saved in the tab while the student reads the Resumo ──────────────────────────────────────────────────

/** How long a "left to read a Resumo" marker is honoured. */
export const RETURN_WINDOW_MS = 2 * 60 * 60 * 1000;

export type SessionSnapshot = {
  v: 1;
  id: SessionIdentity;
  /** Epoch ms of the last save. */
  savedAt: number;
  /** Set when the student left through "Revisar o resumo do tema": the next visit to THIS session resumes it. */
  pendingReturn: boolean;
  state: SessionState;
};

export type SessionItems<T> = { v: 1; keys: string[]; items: T[] };

/** One saved session per student per tab. The student id is in the key: another account never reads it. */
export function storageKeys(userId: string): { snapshot: string; items: string } {
  return {
    snapshot: `mhs:revisao-sessao:v1:${userId}:estado`,
    items: `mhs:revisao-sessao:v1:${userId}:itens`,
  };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** A stored snapshot, or null when it is missing or not exactly what `serializeSnapshot` wrote. */
export function parseSnapshot(raw: string | null | undefined): SessionSnapshot | null {
  if (!raw) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(o) || o.v !== 1 || !isRecord(o.id) || !isRecord(o.state)) return null;
  const id = o.id;
  const st = o.state;
  const mode = id.mode;
  const page = id.page;
  if (mode !== "due" && mode !== "wrong" && mode !== "weak") return null;
  if (page !== null && !(Number.isInteger(page) && (page as number) > 0)) return null;
  if (typeof o.savedAt !== "number" || typeof o.pendingReturn !== "boolean") return null;
  if (!Number.isInteger(st.idx) || (st.idx as number) < 0 || typeof st.done !== "boolean")
    return null;
  if (!isRecord(st.results) || !isRecord(st.picks)) return null;
  const results: Record<string, SessionResult> = {};
  for (const [k, v] of Object.entries(st.results)) {
    if (v !== "correct" && v !== "incorrect") return null;
    results[k] = v;
  }
  const picks: Record<string, number> = {};
  for (const [k, v] of Object.entries(st.picks)) {
    if (!Number.isInteger(v) || (v as number) < 0) return null;
    picks[k] = v as number;
  }
  let retryKeys: string[] | null = null;
  if (st.retryKeys !== null) {
    if (!Array.isArray(st.retryKeys) || !st.retryKeys.every((k) => typeof k === "string"))
      return null;
    retryKeys = st.retryKeys as string[];
  }
  // `extra` and `sched` arrived with the flashcard re-queue: a snapshot saved before it has neither and is still good.
  let extra: string[] = [];
  if (st.extra !== undefined) {
    if (!Array.isArray(st.extra) || !st.extra.every((k) => typeof k === "string")) return null;
    extra = st.extra as string[];
  }
  // `extraAt` (counters only) is kept when it matches `extra`; otherwise it is simply dropped.
  let extraAt: number[] | undefined;
  if (
    Array.isArray(st.extraAt) &&
    st.extraAt.length === extra.length &&
    st.extraAt.every((n) => Number.isInteger(n) && (n as number) >= 0)
  )
    extraAt = st.extraAt as number[];
  const sched: Record<string, CardSchedule> = {};
  if (st.sched !== undefined) {
    if (!isRecord(st.sched)) return null;
    for (const [k, v] of Object.entries(st.sched)) {
      const cs = parseCardSchedule(v);
      if (!cs) return null;
      sched[k] = cs;
    }
  }
  return {
    v: 1,
    id: { mode, page: page as number | null },
    savedAt: o.savedAt,
    pendingReturn: o.pendingReturn,
    state: { idx: st.idx as number, results, picks, done: st.done, retryKeys, extra, ...(extraAt ? { extraAt } : {}), sched },
  };
}

function parseCardSchedule(v: unknown): CardSchedule | null {
  if (!isRecord(v)) return null;
  const { ease_factor, interval_days, repetitions, lapses, due_date } = v;
  if (typeof ease_factor !== "number" || !Number.isFinite(ease_factor)) return null;
  for (const n of [interval_days, repetitions, lapses])
    if (!Number.isInteger(n) || (n as number) < 0) return null;
  if (due_date !== null && typeof due_date !== "string") return null;
  return {
    ease_factor,
    interval_days: interval_days as number,
    repetitions: repetitions as number,
    lapses: lapses as number,
    due_date: due_date as string | null,
  };
}

export function parseItems<T extends { kind: string; id: number }>(
  raw: string | null | undefined,
): SessionItems<T> | null {
  if (!raw) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(o) || o.v !== 1 || !Array.isArray(o.keys) || !Array.isArray(o.items))
    return null;
  if (o.keys.length !== o.items.length) return null;
  const items = o.items as T[];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!isRecord(it) || typeof it.kind !== "string" || !Number.isInteger(it.id)) return null;
    if (itemKeyOf(it as { kind: string; id: number }) !== o.keys[i]) return null;
  }
  return { v: 1, keys: o.keys as string[], items };
}

/**
 * Whether opening the session `id` right now resumes a saved one: the student left THIS session through "Revisar
 * o resumo do tema" (`pendingReturn`), not too long ago, and what was saved still fits the items it holds.
 * Anything else is a fresh session — a student who walks into the Revisão later, or another mode, is never
 * dropped into an old position.
 */
export function shouldResume(
  snap: SessionSnapshot | null,
  saved: SessionItems<{ kind: string; id: number }> | null,
  id: SessionIdentity,
  now: number,
): boolean {
  if (!snap || !saved) return false;
  if (!snap.pendingReturn || !sameSession(snap.id, id)) return false;
  if (now - snap.savedAt > RETURN_WINDOW_MS || now < snap.savedAt) return false;
  if (snap.state.done) return false;
  const keys = new Set(saved.keys);
  const baseLen = snap.state.retryKeys
    ? saved.keys.filter((k) => snap.state.retryKeys!.includes(k)).length
    : saved.keys.length;
  // The cards answered "De novo" wait after the base deck: the position may be among them.
  const deckLen = baseLen + snap.state.extra.length;
  if (baseLen === 0 || snap.state.idx >= deckLen) return false;
  if (snap.state.retryKeys && !snap.state.retryKeys.every((k) => keys.has(k))) return false;
  for (const k of [
    ...Object.keys(snap.state.results),
    ...Object.keys(snap.state.picks),
    ...Object.keys(snap.state.sched),
    ...snap.state.extra,
  ])
    if (!keys.has(k)) return false;
  return true;
}
