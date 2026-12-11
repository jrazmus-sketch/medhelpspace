// "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): her title and text, word for word.
export const KEY_UPDATED_TITLE = "Gabarito atualizado";
export const KEY_UPDATED_TEXT =
  "O gabarito desta questão foi atualizado após a sua resposta. O resultado original foi preservado. Consulte o gabarito e o comentário atualizados.";

// "Questão anulada pelo Inep" (Karina 2026-12-11): her title; the text is ours, proposed to her in the report.
export const ANNULLED_TITLE = "Questão anulada pelo Inep";
export const ANNULLED_TEXT =
  "Esta questão foi anulada pelo Inep após a sua resposta. O resultado original foi preservado. Consulte o comentário atualizado.";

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

/** The letters of the current correct alternatives (positional, as the student sees them). */
export function currentKeyLetters(answers: { correct: boolean }[]): string {
  return answers
    .map((a, i) => (a.correct ? String.fromCharCode(65 + i) : null))
    .filter((l): l is string => l != null)
    .join(", ");
}
