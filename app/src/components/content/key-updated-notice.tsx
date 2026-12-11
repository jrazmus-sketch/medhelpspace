// "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): shown on a question whose answer key was corrected in the same
// record after the student's own answer. Her title and text, word for word. The earlier result is kept as it was
// (nothing is recalculated); the line below tells the key of the earlier answer from the current one.
// An official question annulled by Inep after the answer shows "Questão anulada pelo Inep" instead (Karina 2026-12-11).
import { ANNULLED_TEXT, ANNULLED_TITLE, currentKeyLetters, KEY_UPDATED_TEXT, KEY_UPDATED_TITLE } from "@/lib/quiz/key-update-text";

export { ANNULLED_TITLE, KEY_UPDATED_TITLE };

export function noticeTitle(kind: "key" | "annulled" | undefined): string {
  return kind === "annulled" ? ANNULLED_TITLE : KEY_UPDATED_TITLE;
}

export function KeyUpdatedNotice({
  previous,
  answers,
  kind = "key",
  className = "",
}: {
  kind?: "key" | "annulled";
  /** The key letters in force at the student's earlier answer. */
  previous: string;
  answers: { correct: boolean }[];
  className?: string;
}) {
  const current = currentKeyLetters(answers);
  if (kind === "annulled") {
    return (
      <div role="note" className={`rounded-lg border border-brand/30 bg-brand/5 px-4 py-3 text-sm ${className}`}>
        <p className="font-semibold text-foreground">{ANNULLED_TITLE}</p>
        <p className="mt-1 text-foreground">{ANNULLED_TEXT}</p>
      </div>
    );
  }
  return (
    <div role="note" className={`rounded-lg border border-brand/30 bg-brand/5 px-4 py-3 text-sm ${className}`}>
      <p className="font-semibold text-foreground">{KEY_UPDATED_TITLE}</p>
      <p className="mt-1 text-foreground">{KEY_UPDATED_TEXT}</p>
      {previous && current && (
        <p className="mt-1 text-muted-foreground">
          Gabarito na sua resposta anterior: {previous} · Gabarito atual: {current}
        </p>
      )}
    </div>
  );
}
