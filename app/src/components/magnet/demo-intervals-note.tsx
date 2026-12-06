// The free Flashcards (public demo and the 50 free cards) show the four buttons with the interval above
// each one, but nothing is scheduled for a lead: the note says so, discreetly, right below the buttons.
// Karina's text, word for word (e-mail 2026-12-06 21:47Z, item 2) — do not reword.
export const DEMO_INTERVALS_TITLE = "Experimente a revisão espaçada";
export const DEMO_INTERVALS_TEXT =
  "Os intervalos acima demonstram como funciona a revisão espaçada na preparação completa da MedHelpSpace Revalida, em que seus Flashcards retornam automaticamente nas datas programadas.";

export function DemoIntervalsNote({ className = "" }: { className?: string }) {
  return (
    <p className={`mx-auto max-w-md text-center text-xs leading-snug text-muted-foreground ${className}`}>
      <span className="font-semibold text-foreground">{DEMO_INTERVALS_TITLE}</span>
      <br />
      {DEMO_INTERVALS_TEXT}
    </p>
  );
}
