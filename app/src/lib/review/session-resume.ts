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

import type { ReviewMode } from "@/lib/review/queries";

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
};

export const FRESH_STATE: SessionState = {
  idx: 0,
  results: {},
  picks: {},
  done: false,
  retryKeys: null,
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

/** "Refazer as erradas": the wrong ones start again (their results and picks are cleared so they can be recorded anew). */
export function startRetry(state: SessionState, wrongKeys: string[]): SessionState {
  const results = { ...state.results };
  const picks = { ...state.picks };
  for (const k of wrongKeys) {
    delete results[k];
    delete picks[k];
  }
  return { idx: 0, results, picks, done: false, retryKeys: wrongKeys };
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
  return {
    v: 1,
    id: { mode, page: page as number | null },
    savedAt: o.savedAt,
    pendingReturn: o.pendingReturn,
    state: { idx: st.idx as number, results, picks, done: st.done, retryKeys },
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
  const deckLen = snap.state.retryKeys
    ? saved.keys.filter((k) => snap.state.retryKeys!.includes(k)).length
    : saved.keys.length;
  if (deckLen === 0 || snap.state.idx >= deckLen) return false;
  if (snap.state.retryKeys && !snap.state.retryKeys.every((k) => keys.has(k))) return false;
  for (const k of [...Object.keys(snap.state.results), ...Object.keys(snap.state.picks)])
    if (!keys.has(k)) return false;
  return true;
}
