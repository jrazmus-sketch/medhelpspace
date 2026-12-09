import { Hourglass, Info } from "lucide-react";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { VoltarButton } from "@/components/layout/voltar-button";
import { Coachmark } from "@/components/onboarding/coachmark";
import { Medhelp60PreviousCycle } from "@/components/content/medhelp-60d-previous-cycle";
import { INTENSIVO_TAGLINE } from "@/lib/access/intensivo";
import { getAuthUser } from "@/lib/viewer";
import { loadPreviousD60Cycle } from "@/lib/medhelp60/cycle";
import { loadIntensivoContext } from "@/lib/medhelp60/intensivo-server";
import { IntensivoPresalePage } from "./intensivo-presale";
import { IntensivoProgress } from "./intensivo-progress";
import { IntensivoResourceCards } from "./intensivo-resource-cards";
import { IntensivoSchedule } from "./intensivo-schedule";

// /app/medhelp-60d for a student whose only enrollment is the MedHelp 60D (Etapa 4). The page of a regular or Revalida
// Plus student (the three cards, "Ajustar no Meu Plano", the schedule) is untouched: app/medhelp-60d/page.tsx hands a
// 60D-only viewer to this component and keeps its own body for everyone else.
//
//   before the opening: the pre-sale state (presentation, opening date, the resources locked), nothing opens
//   after the opening:  the six resources (Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards, Revisão, cronograma),
//                       time to the exam and progress, and the schedule with "Ajustar disponibilidade de estudo"

export async function IntensivoMedhelp60Page({ fora = null }: { fora?: "fora" | "aguarde" | null }) {
  const ctx = await loadIntensivoContext();
  const viewer = ctx.opened ? await getAuthUser() : null;
  const previousCycle = viewer ? await loadPreviousD60Cycle(viewer.id).catch(() => null) : null;

  return (
    <div style={{ maxWidth: 880, margin: "0 auto" }} className="px-[10px] sm:px-8 pt-7 pb-16">
      <div className="mb-2">
        <VoltarButton fallbackHref="/app" />
      </div>
      <Breadcrumbs className="mb-6" crumbs={[{ label: "Início", href: "/app" }, { label: "MedHelp 60D" }]} />

      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span
            aria-hidden="true"
            className="flex h-11 w-11 items-center justify-center rounded-[var(--radius)] bg-brand/10 text-brand"
          >
            <Hourglass size={24} strokeWidth={1.8} />
          </span>
          <h1 className="text-3xl font-bold leading-tight">MedHelp 60D</h1>
        </div>
        <p className="mt-3 max-w-prose text-sm text-muted-foreground">{INTENSIVO_TAGLINE}</p>
        {ctx.cohortName && <p className="mt-1 text-[13px] text-muted-foreground">Edição: {ctx.cohortName}</p>}
      </header>

      {/* Sent here by a gate: ?fora=1 a page that is not part of the intensivo (before or after the opening);
          ?fora=aguarde an intensivo page that is not open yet. */}
      {fora && (
        <p
          role="status"
          className="mb-6 flex items-start gap-2 rounded-xl border border-border bg-surface-1 px-4 py-3 text-[13.5px] leading-relaxed text-foreground"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
          <span>
            {fora === "aguarde" && !ctx.opened
              ? "Esse conteúdo ainda não está aberto: o MedHelp 60D abre na data indicada abaixo."
              : "Esse conteúdo não faz parte do MedHelp 60D. Estes são os conteúdos do seu intensivo."}
          </span>
        </p>
      )}

      {ctx.opened ? (
        <div className="space-y-8">
          <Coachmark coachKey="medhelp-60d" className="mb-0 mt-0" />
          <IntensivoResourceCards mode="open" />
          {ctx.d60 ? (
            <>
              <IntensivoProgress d60={ctx.d60} examKey={ctx.examKey} examConfirmed={ctx.examConfirmed} />
              <IntensivoSchedule
                cronograma={ctx.d60.cronograma}
                checked={ctx.d60.checked}
                todayKey={ctx.d60.todayKey}
                examConfirmed={ctx.d60.examConfirmed}
                preview={ctx.d60.preview}
                availability={ctx.availability}
              />
            </>
          ) : (
            <p id="cronograma-60d" className="rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
              O cronograma aparece aqui assim que a data da prova da sua edição estiver cadastrada.
            </p>
          )}
          {previousCycle && <Medhelp60PreviousCycle history={previousCycle} />}
        </div>
      ) : (
        <IntensivoPresalePage ctx={ctx} />
      )}
    </div>
  );
}
