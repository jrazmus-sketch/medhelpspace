import Link from "next/link";
import { ArrowRight, Hourglass, RotateCcw } from "lucide-react";
import { Coachmark } from "@/components/onboarding/coachmark";
import { WelcomeCard } from "@/components/onboarding/welcome-card";
import { NotificationStrip } from "@/components/dashboard/notification-strip";
import { hourBR } from "@/lib/br-date";
import { INTENSIVO_NAME, INTENSIVO_TAGLINE } from "@/lib/access/intensivo";
import { loadIntensivoContext, type IntensivoContext } from "@/lib/medhelp60/intensivo-server";
import { IntensivoPresaleHome } from "./intensivo-presale";
import { IntensivoProgress } from "./intensivo-progress";

// The home (/app) of a student whose only enrollment is the MedHelp 60D (Etapa 4). The regular dashboard is the full
// preparation's home and is untouched: /app/page.tsx hands a 60D-only viewer to this component before it does anything else.

function greetingFor(hour: number): string {
  if (hour >= 5 && hour < 12) return "Bom dia";
  if (hour >= 12 && hour < 18) return "Boa tarde";
  return "Boa noite";
}

function Greeting({ ctx }: { ctx: IntensivoContext }) {
  const greeting = greetingFor(hourBR());
  return (
    <p className="mb-3 text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
      <span className="text-foreground">{ctx.firstName ? `${greeting}, ${ctx.firstName}` : greeting}</span>
      {ctx.cohortName && (
        <>
          <span aria-hidden="true" className="mx-2 opacity-40">·</span>
          <span>{ctx.cohortName}</span>
        </>
      )}
    </p>
  );
}

/** After the opening: welcome, time to the exam, progress from the schedule's ticks, and the way into the MedHelp 60D and the Revisão. */
function IntensivoHomeOpen({ ctx }: { ctx: IntensivoContext }) {
  return (
    <div className="space-y-4">
      <Greeting ctx={ctx} />
      <header className="mb-1">
        <h1 className="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl">{INTENSIVO_NAME}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{INTENSIVO_TAGLINE}</p>
      </header>

      <WelcomeCard />
      {/* Points at the progress block below. */}
      <Coachmark coachKey="progresso" />
      <NotificationStrip />

      {ctx.d60 ? (
        <IntensivoProgress d60={ctx.d60} examKey={ctx.examKey} examConfirmed={ctx.examConfirmed} showNext />
      ) : (
        <p className="rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
          O cronograma aparece aqui assim que a data da prova da sua edição estiver cadastrada.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Link
          href="/app/medhelp-60d"
          className="flex min-h-[72px] items-center gap-3 rounded-xl border border-brand/40 bg-brand/10 p-4 transition-colors hover:bg-brand/15 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand text-brand-fg">
            <Hourglass className="h-5 w-5" strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-bold text-foreground">Abrir o MedHelp 60D</span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">
              Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards e o cronograma
            </span>
          </span>
          <ArrowRight className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
        </Link>
        <Link
          href="/app/revisao"
          className="flex min-h-[72px] items-center gap-3 rounded-xl border border-border bg-surface-1 p-4 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <RotateCcw className="h-5 w-5" strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-bold text-foreground">Ir para a Revisão</span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">
              O que você escolheu revisar volta na hora certa
            </span>
          </span>
          <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

/** The whole /app page of a 60D-only student: the waiting state before the opening, the home after it. */
export async function IntensivoHome() {
  const ctx = await loadIntensivoContext();
  return (
    <div className="mx-auto max-w-3xl px-[10px] pt-5 pb-16 sm:px-6 sm:pt-8 sm:pb-20">
      {ctx.opened ? (
        <IntensivoHomeOpen ctx={ctx} />
      ) : (
        <>
          <Greeting ctx={ctx} />
          <IntensivoPresaleHome ctx={ctx} />
        </>
      )}
    </div>
  );
}
