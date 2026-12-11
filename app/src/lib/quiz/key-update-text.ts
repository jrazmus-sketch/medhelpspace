// "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): her title and text, word for word.
export const KEY_UPDATED_TITLE = "Gabarito atualizado";
export const KEY_UPDATED_TEXT =
  "O gabarito desta questão foi atualizado após a sua resposta. O resultado original foi preservado. Consulte o gabarito e o comentário atualizados.";

/** The letters of the current correct alternatives (positional, as the student sees them). */
export function currentKeyLetters(answers: { correct: boolean }[]): string {
  return answers
    .map((a, i) => (a.correct ? String.fromCharCode(65 + i) : null))
    .filter((l): l is string => l != null)
    .join(", ");
}
