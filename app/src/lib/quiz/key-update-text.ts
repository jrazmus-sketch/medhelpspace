// "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): her title and text, word for word.
export const KEY_UPDATED_TITLE = "Gabarito atualizado";
export const KEY_UPDATED_TEXT =
  "O gabarito desta questão foi atualizado após a sua resposta. O resultado original foi preservado. Consulte o gabarito e o comentário atualizados.";

// "Questão anulada pelo Inep" (Karina 2026-12-11): her title and, since her 11/12 16h53 e-mail (1a266aad9229ad6d), her
// text, word for word. Shown ONLY to a student who answered before the annulment was registered on the platform; a
// question already registered as annulled when the student answered keeps the usual presentation, without it.
export const ANNULLED_TITLE = "Questão anulada pelo Inep";
export const ANNULLED_TEXT =
  "A informação de anulação desta questão foi atualizada na plataforma após a sua resposta. Seu resultado anterior foi preservado. Consulte o comentário atualizado.";

/**
 * Which notice a student sees on a question, from the question's logged changes (oldest first) and the time of the
 * student's first answer: "annulled" when the last annulment-related change after the answer annulled it (it is
 * still annulled); otherwise "key" with the key of the first key change after the answer; otherwise none.
 */
export function pickNotice(
  changes: { at: number; previous: string; kind: string }[],
  answeredAt: number,
): { previous: string; kind: "key" | "annulled" } | null {
  const later = changes.filter((c) => c.at > answeredAt);
  const annulment = later.filter((c) => c.kind === "anulacao_inep" || c.kind === "anulacao_revertida").at(-1);
  if (annulment?.kind === "anulacao_inep") return { previous: "", kind: "annulled" };
  const keyChange = later.find((c) => c.kind === "correcao_cadastro" || c.kind === "retificacao_inep");
  return keyChange ? { previous: keyChange.previous, kind: "key" } : null;
}

/**
 * The notice for one record when the same official question has copies on other pages (Karina 2026-12-11): `changes`
 * holds the record's own changes plus the annulments logged on its copies. A key change counts only after an answer
 * to this very record (`ownAnswerAt`); an annulment, after an answer to any copy (`firstCopyAnswerAt`, the earliest).
 * The annulment notice wins over a key change.
 */
export function pickNoticeForCopies(
  changes: { at: number; previous: string; kind: string }[],
  ownAnswerAt: number | null,
  firstCopyAnswerAt: number | null,
): { previous: string; kind: "key" | "annulled" } | null {
  const isAnnulment = (c: { kind: string }) => c.kind === "anulacao_inep" || c.kind === "anulacao_revertida";
  const annul = firstCopyAnswerAt != null ? pickNotice(changes.filter(isAnnulment), firstCopyAnswerAt) : null;
  if (annul) return annul;
  return ownAnswerAt != null ? pickNotice(changes.filter((c) => !isAnnulment(c)), ownAnswerAt) : null;
}

/** The letters of the current correct alternatives (positional, as the student sees them). */
export function currentKeyLetters(answers: { correct: boolean }[]): string {
  return answers
    .map((a, i) => (a.correct ? String.fromCharCode(65 + i) : null))
    .filter((l): l is string => l != null)
    .join(", ");
}
