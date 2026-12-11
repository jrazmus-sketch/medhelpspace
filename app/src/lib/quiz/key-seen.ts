// The answer key a student saw when answering (Karina 2026-12-11): an answer sent while the page still showed a key
// that was corrected since (a key change or an annulment published during an open simulado) is not recorded under
// the new key. Same rule as quiz_answer_key_changed in the database: the key changed when the correct texts differ
// AND (another letter is correct, or a previously correct text is still there marked wrong). Reordering the
// alternatives (even when that rewrites the letter written at the start of their text, "(B) …") or fixing the wording
// of the correct one in place is not a change. Pure: client and server.

export type KeySeen = { letters: string[]; texts: string[] };

type Answer = { text: string; correct: boolean };

/** Mirror of quiz_answer_text_core: the text without the letter written at its start. */
export function textCore(text: string): string {
  return (text ?? "").replace(/^((?:<[^>]*>|&nbsp;|\s)*)\(([A-J])\)/, "$1").trim();
}

export function keySeenOf(answers: Answer[]): KeySeen {
  const letters: string[] = [];
  const texts: string[] = [];
  answers.forEach((a, i) => {
    if (a.correct) {
      letters.push(String.fromCharCode(65 + i));
      texts.push(textCore(a.text));
    }
  });
  return { letters, texts };
}

const sameSet = (a: string[], b: string[]) => {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

export function keyChangedSince(seen: KeySeen, current: Answer[]): boolean {
  const now = keySeenOf(current);
  if (sameSet(seen.texts, now.texts)) return false;
  if (!sameSet(seen.letters, now.letters)) return true;
  return current.some((a) => !a.correct && seen.texts.includes(textCore(a.text)));
}
