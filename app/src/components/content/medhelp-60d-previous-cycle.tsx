import { History } from "lucide-react";
import type { D60CycleHistory } from "@/lib/medhelp60/cycle-shared";

// The record of a Revalida Plus student's FIRST MedHelp 60D cycle, shown on the 60D page after the
// passage to the second edition (Karina 2026-11-25 §7: the two cycles are kept apart and the first
// stays available for consultation). Read-only; closed by default so it never competes with the
// current cycle's schedule.
export function Medhelp60PreviousCycle({ history }: { history: D60CycleHistory }) {
  const { checklist: c, simulados } = history;
  const nothing = c.total === 0 && simulados.length === 0;
  return (
    <details
      className="mt-6 rounded-[var(--radius)] px-4 py-3"
      style={{ background: "var(--surface-1)", boxShadow: "inset 0 0 0 1px var(--surface-2)" }}
    >
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold text-foreground">
        <History aria-hidden="true" size={18} strokeWidth={1.8} style={{ color: "var(--brand)" }} />
        Registro do MedHelp 60D anterior{history.cohortName ? ` — ${history.cohortName}` : ""}
      </summary>
      <div className="space-y-3 pb-2 pt-1 text-sm leading-relaxed text-muted-foreground">
        <p>
          Este é o registro do seu primeiro ciclo do MedHelp 60D. Ele fica guardado como você deixou. O ciclo atual
          começa em branco e não altera estes números.
        </p>
        {nothing ? (
          <p>Nenhum item foi marcado e nenhum Simulado 100Q foi respondido naquele ciclo.</p>
        ) : (
          <>
            <div>
              <p className="font-semibold text-foreground">Checklist — {c.total} {c.total === 1 ? "item marcado" : "itens marcados"}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                <li>Fórmula MedHelp: {c.formula}</li>
                <li>MemoreCards: {c.memore}</li>
                <li>Simulados 100Q: {c.simulados}</li>
                <li>Correções de simulado: {c.correcoes}</li>
              </ul>
            </div>
            {simulados.length > 0 && (
              <div>
                <p className="font-semibold text-foreground">Simulados 100Q respondidos</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {simulados.map((s) => (
                    <li key={s.title}>
                      {s.title}: {s.answered} de {s.total} questões respondidas ·{" "}
                      <span className="tabular-nums">{s.correct}</span> {s.correct === 1 ? "acerto" : "acertos"} (
                      {s.answered > 0 ? Math.round((s.correct / s.answered) * 100) : 0}%)
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}
