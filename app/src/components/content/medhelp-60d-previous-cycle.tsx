import { History } from "lucide-react";
import type { D60CycleHistory } from "@/lib/medhelp60/cycle-shared";

// The record of a Revalida Plus student's FIRST MedHelp 60D cycle, shown on the 60D page after the
// passage to the second edition (Karina 2026-11-25 §7: the two cycles are kept apart and the first
// stays available for consultation). Read-only; closed by default so it never competes with the
// current cycle's schedule.
export function Medhelp60PreviousCycle({ history }: { history: D60CycleHistory }) {
  const { checklist: c, checklistTotals: t, simulados } = history;
  const nothing = c.total === 0 && simulados.length === 0 && !t;
  const of = (ticked: number, total: number | undefined) => (total == null ? `${ticked}` : `${ticked} de ${total}`);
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
              <p className="font-semibold text-foreground">
                Checklist —{" "}
                {t
                  ? `${c.total} de ${t.total} ${t.total === 1 ? "item marcado" : "itens marcados"}`
                  : `${c.total} ${c.total === 1 ? "item marcado" : "itens marcados"}`}
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 tabular-nums">
                <li>Fórmula MedHelp: {of(c.formula, t?.formula)}</li>
                <li>MemoreCards: {of(c.memore, t?.memore)}</li>
                <li>Simulados 100Q: {of(c.simulados, t?.simulados)}</li>
                <li>Correções de simulado: {of(c.correcoes, t?.correcoes)}</li>
              </ul>
              {t && (
                <p className="mt-1">
                  Os totais são os daquela edição, registrados no encerramento do ciclo. Eles não mudam quando os
                  materiais do MedHelp 60D são atualizados depois.
                </p>
              )}
            </div>
            {simulados.length > 0 && (
              <div>
                <p className="font-semibold text-foreground">Simulados 100Q respondidos</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {simulados.map((s) => (
                    <li key={s.title}>
                      {s.title}: {s.answered} de {s.total} questões respondidas ·{" "}
                      <span className="tabular-nums">{s.correct}</span> {s.correct === 1 ? "acerto" : "acertos"}
                      {/* Annulled answers: answered, out of the percentage (Karina 2026-12-11). */}
                      {s.answered - (s.annulled ?? 0) > 0
                        ? ` (${Math.round((s.correct / (s.answered - (s.annulled ?? 0))) * 100)}%)`
                        : ""}
                      {(s.annulled ?? 0) > 0 ? ` · ${s.annulled} ${s.annulled === 1 ? "anulada" : "anuladas"}, sem acerto ou erro` : ""}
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
