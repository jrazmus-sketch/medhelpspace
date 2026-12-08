import Link from "next/link";
import { BadgeCheck, CalendarClock, LifeBuoy } from "lucide-react";
import {
  INTENSIVO_ACCESS_GUIDANCE, INTENSIVO_NAME, INTENSIVO_PRESENTATION, INTENSIVO_TAGLINE,
  accessEndStatement, longDateBR, openingStatement, shortDateBR,
} from "@/lib/access/intensivo";
import { diffDaysKey } from "@/lib/br-date";
import type { IntensivoContext } from "@/lib/medhelp60/intensivo-server";
import { IntensivoResourceCards } from "./intensivo-resource-cards";

// MedHelp 60D independente, Etapa 4 — the waiting state, before the opening. The home of a 60D-only student shows all of
// it (enrollment confirmed, product, edition, presentation, resources, opening, access guidance, support); the MedHelp 60D
// page shows the same state without the enrollment and access blocks ("pre-sale state: presentation + opening date,
// nothing openable"). Nothing here is a link into the contracted content: it is all locked until the opening, AudioCards
// included.

/** The opening date, as the student reads it. Exam days are never published as confirmed while the board has not confirmed. */
function OpeningCard({ ctx }: { ctx: IntensivoContext }) {
  const opening = openingStatement(ctx.unlockKey, ctx.examConfirmed);
  // A countdown leaks the guessed exam date, so it only appears once the exam is confirmed (same rule as get60dAccess).
  const daysLeft =
    ctx.examConfirmed && ctx.unlockKey ? Math.max(0, diffDaysKey(ctx.todayKey, ctx.unlockKey.slice(0, 10))) : null;
  return (
    <section
      aria-labelledby="abertura-60d"
      className="rounded-xl border border-border bg-surface-1 p-4 sm:p-5"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        <CalendarClock className="h-4 w-4 text-brand" aria-hidden="true" />
        <h2 id="abertura-60d">Abertura do conteúdo</h2>
      </div>
      {opening ? (
        <>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xl font-bold leading-tight text-foreground sm:text-2xl">
            <span>{opening.dateLabel}</span>
            {opening.estimated && (
              <span className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-xs font-semibold text-muted-foreground">
                data estimada
              </span>
            )}
          </p>
          {daysLeft != null && daysLeft > 0 && (
            <p className="mt-1 text-sm font-semibold text-foreground">
              Faltam <span className="tabular-nums">{daysLeft.toLocaleString("pt-BR")}</span> {daysLeft === 1 ? "dia" : "dias"}.
            </p>
          )}
          <p className="mt-2 max-w-prose text-[13.5px] leading-relaxed text-muted-foreground">{opening.note}</p>
        </>
      ) : (
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          A data de abertura ainda será definida. Assim que for, ela aparece aqui.
        </p>
      )}
      <p className="mt-2 max-w-prose text-[13.5px] leading-relaxed text-muted-foreground">
        A liberação é automática: na data de abertura, os conteúdos abrem sozinhos.
      </p>
    </section>
  );
}

/** The home of a 60D-only student before the opening. */
export function IntensivoPresaleHome({ ctx }: { ctx: IntensivoContext }) {
  const opening = openingStatement(ctx.unlockKey, ctx.examConfirmed);
  const short = shortDateBR(ctx.unlockKey);
  const openingLabel = short ? (opening?.estimated ? `${short} (data estimada)` : short) : null;
  const joined = longDateBR(ctx.joinedOn);
  return (
    <div className="space-y-6">
      {/* Enrollment confirmation + product + edition */}
      <section aria-labelledby="matricula-60d" className="rounded-xl border border-border bg-surface-1 p-4 sm:p-6">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-brand">
          <BadgeCheck className="h-4 w-4" aria-hidden="true" />
          Matrícula confirmada
        </div>
        <h1 id="matricula-60d" className="mt-2 text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl">
          {INTENSIVO_NAME}
        </h1>
        <p className="mt-1 text-sm font-medium text-foreground/90">{INTENSIVO_TAGLINE}</p>
        <dl className="mt-3 flex flex-col gap-1 text-[13.5px] text-muted-foreground sm:flex-row sm:flex-wrap sm:gap-x-6">
          {ctx.cohortName && (
            <div className="flex gap-1.5">
              <dt className="font-semibold text-foreground">Edição:</dt>
              <dd>{ctx.cohortName}</dd>
            </div>
          )}
          {joined && (
            <div className="flex gap-1.5">
              <dt className="font-semibold text-foreground">Matrícula em:</dt>
              <dd>{joined}</dd>
            </div>
          )}
        </dl>
        <p className="mt-3 max-w-prose text-[14px] leading-relaxed text-muted-foreground">{INTENSIVO_PRESENTATION}</p>
      </section>

      <OpeningCard ctx={ctx} />

      <section aria-labelledby="inclui-60d">
        <h2 id="inclui-60d" className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          O que está incluído
        </h2>
        <IntensivoResourceCards mode="locked" openingLabel={openingLabel} />
      </section>

      <section aria-labelledby="acesso-60d" className="rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
        <h2 id="acesso-60d" className="text-[15px] font-bold text-foreground">Orientações de acesso</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13.5px] leading-relaxed text-muted-foreground">
          {INTENSIVO_ACCESS_GUIDANCE.map((g) => <li key={g}>{g}</li>)}
          <li>{accessEndStatement(ctx.accessEndsOn, ctx.examConfirmed)}</li>
        </ul>
        <Link
          href="/suporte"
          className="mt-3 flex min-h-11 items-center gap-2 text-[13.5px] leading-relaxed text-muted-foreground"
        >
          <LifeBuoy className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
          <span>
            Dúvidas sobre o acesso? Fale com o <span className="font-semibold text-brand underline underline-offset-2">suporte</span>.
          </span>
        </Link>
      </section>
    </div>
  );
}

/** The MedHelp 60D page before the opening: the presentation, the opening date and the locked resources. Nothing opens. */
export function IntensivoPresalePage({ ctx }: { ctx: IntensivoContext }) {
  const opening = openingStatement(ctx.unlockKey, ctx.examConfirmed);
  const short = shortDateBR(ctx.unlockKey);
  const openingLabel = short ? (opening?.estimated ? `${short} (data estimada)` : short) : null;
  return (
    <div className="space-y-6">
      <p className="max-w-prose text-[14px] leading-relaxed text-muted-foreground">{INTENSIVO_PRESENTATION}</p>
      <OpeningCard ctx={ctx} />
      <section aria-labelledby="inclui-60d-pagina">
        <h2 id="inclui-60d-pagina" className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          O que está incluído
        </h2>
        <IntensivoResourceCards mode="locked" openingLabel={openingLabel} />
      </section>
    </div>
  );
}
