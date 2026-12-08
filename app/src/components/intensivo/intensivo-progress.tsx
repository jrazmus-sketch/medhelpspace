import Link from "next/link";
import { ArrowRight, CalendarClock, ListChecks } from "lucide-react";
import { examCountdown } from "@/lib/access/intensivo";
import { diffDaysKey } from "@/lib/br-date";
import { d60Duration, d60Position, type D60ItemKind } from "@/lib/medhelp60/cronograma";
import { nextActivities, progressSummary } from "@/lib/medhelp60/intensivo-load";
import type { D60Loaded } from "@/lib/medhelp60/cronograma-server";

// MedHelp 60D independente, Etapa 4 — time to the exam and progress of the 60D-only student, read from the schedule that
// already exists (the ticks of the cronograma): the home shows it with the next activities, the 60D page shows it above the
// schedule. A confirmed exam date gives a countdown; an unconfirmed one says so and shows no number (Karina: "respeitando a
// confirmação da data oficial").

const KIND_LABEL: Record<D60ItemKind, string> = {
  formula: "Fórmula MedHelp",
  memore: "MemoreCards",
  sim: "Simulados 100Q",
  "sim-correcao": "Correções",
};

export function IntensivoProgress({
  d60,
  examKey,
  examConfirmed,
  showNext = false,
}: {
  d60: D60Loaded;
  /** The turma's exam day (Brasília day key). */
  examKey: string | null;
  examConfirmed: boolean;
  /** The next unticked activities (the home). */
  showNext?: boolean;
}) {
  const { cronograma, checked, todayKey } = d60;
  const summary = progressSummary(cronograma, checked);
  const pos = d60Position(cronograma, todayKey);
  const exam = examCountdown(examKey ?? cronograma.examKey, examConfirmed, diffDaysKey, todayKey);
  const phase =
    pos.phase === "week" ? `Semana ${pos.week} de ${cronograma.weeks.length}`
      : pos.phase === "last-days" ? "Últimos dias antes da prova"
      : pos.phase === "before" ? "O período ainda não começou"
      : "Período encerrado";
  const next = showNext ? nextActivities(cronograma, checked, todayKey, 3) : [];
  const kinds = (Object.keys(KIND_LABEL) as D60ItemKind[]).filter((k) => summary.byKind[k].total > 0);

  return (
    <section aria-labelledby="progresso-60d" className="rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        <ListChecks className="h-4 w-4 text-brand" aria-hidden="true" />
        <h2 id="progresso-60d">Seu progresso</h2>
      </div>

      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        {/* Time to the exam */}
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" /> Até a prova
          </div>
          {exam.kind === "days" ? (
            <>
              <p className="mt-1 text-3xl font-semibold leading-none tracking-tight text-brand tabular-nums">
                {exam.days.toLocaleString("pt-BR")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{exam.days === 1 ? "dia" : "dias"} · {exam.dateLabel}</p>
            </>
          ) : exam.kind === "done" ? (
            <p className="mt-1 text-sm font-semibold text-foreground">Prova realizada</p>
          ) : (
            <>
              <p className="mt-1 text-sm font-semibold text-foreground">Data oficial a confirmar</p>
              <p className="mt-1 text-xs leading-snug text-muted-foreground">
                A contagem aparece quando a banca confirmar a data. O cronograma usa a data estimada.
              </p>
            </>
          )}
        </div>

        {/* Where the student is in the schedule */}
        <div>
          <div className="text-xs font-semibold text-muted-foreground">Cronograma</div>
          <p className="mt-1 text-base font-semibold leading-snug text-foreground">{phase}</p>
        </div>

        {/* Ticks */}
        <div>
          <div className="text-xs font-semibold text-muted-foreground">Atividades concluídas</div>
          <p className="mt-1 text-base font-semibold leading-snug text-foreground tabular-nums">
            {summary.done} de {summary.total}
          </p>
        </div>
      </div>

      <div
        role="progressbar"
        aria-label="Progresso do cronograma"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={summary.pct}
        className="mt-4 h-2.5 overflow-hidden rounded-full bg-surface-2"
      >
        <div className="h-full rounded-full bg-brand" style={{ width: `${summary.pct}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {summary.pct}% do cronograma concluído
        {summary.pendingMaterials > 0
          ? ` · ${summary.pendingMaterials} ${summary.pendingMaterials === 1 ? "material ainda não entregue" : "materiais ainda não entregues"}`
          : ""}
      </p>

      {kinds.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Progresso por tipo de atividade">
          {kinds.map((k) => (
            <li key={k} className="rounded-full border border-border bg-surface-2 px-3 py-1 text-xs text-muted-foreground">
              {KIND_LABEL[k]}: <span className="font-semibold text-foreground tabular-nums">{summary.byKind[k].done}/{summary.byKind[k].total}</span>
            </li>
          ))}
        </ul>
      )}

      {showNext && (
        <div className="mt-5 border-t border-border pt-4">
          <h3 className="text-[13px] font-bold text-foreground">Próximas atividades</h3>
          {next.length === 0 ? (
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted-foreground">
              {pos.phase === "over"
                ? "O período do cronograma terminou."
                : "Você concluiu tudo o que estava previsto até agora. Veja o cronograma completo no MedHelp 60D."}
            </p>
          ) : (
            <ul className="mt-2 flex flex-col">
              {next.map((i) => (
                <li key={i.key} className="flex items-center gap-3 border-t border-border py-2 first:border-t-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">{i.title}</p>
                    <p className="mt-0.5 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">
                      {KIND_LABEL[i.kind]} · cerca de {d60Duration(i.minutes)}
                    </p>
                  </div>
                  {i.href && (
                    <Link
                      href={i.href}
                      aria-label={`Abrir ${KIND_LABEL[i.kind]}: ${i.title}`}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1 px-2 text-sm font-semibold text-brand"
                    >
                      Abrir <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
