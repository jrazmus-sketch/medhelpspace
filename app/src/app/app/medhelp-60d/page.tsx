import { Hourglass, Lock } from "lucide-react";
import { requireMemberArea } from "@/lib/membership-gate";
import { getAccessScope } from "@/lib/access/viewer-access";
import { IntensivoMedhelp60Page } from "@/components/intensivo/intensivo-page";
import { get60dAccess } from "@/lib/medhelp-60d";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { VoltarButton } from "@/components/layout/voltar-button";
import { Medhelp60Accordion } from "@/components/content/medhelp-60d-accordion";
import { Medhelp60NextCycle } from "@/components/content/medhelp-60d-next-cycle";
import { Coachmark } from "@/components/onboarding/coachmark";
import { Medhelp60Cronograma } from "@/components/content/medhelp-60d-cronograma";
import { loadD60 } from "@/lib/medhelp60/cronograma-server";
import { getAuthUser } from "@/lib/viewer";
import { loadPreviousD60Cycle } from "@/lib/medhelp60/cycle";
import { Medhelp60PreviousCycle } from "@/components/content/medhelp-60d-previous-cycle";

export const metadata = { title: "MedHelp 60D" };

export default async function Medhelp60dPage({
  searchParams,
}: {
  searchParams?: Promise<{ fora?: string }>;
}) {
  await requireMemberArea();
  // MedHelp 60D independente (Etapa 4): a 60D-only student has their own page (the six resources, progress, schedule with
  // "Ajustar disponibilidade de estudo"; the waiting state before the opening). A regular or Plus student keeps the page below.
  if ((await getAccessScope()) === "medhelp60") {
    const fora = (await searchParams)?.fora;
    return <IntensivoMedhelp60Page fora={fora === "aguarde" ? "aguarde" : fora === "1" ? "fora" : null} />;
  }
  const { unlocked, daysUntilUnlock, nextCycle } = await get60dAccess();
  // The schedule is read only for whoever has the module open (the gate above decides).
  const viewer = await getAuthUser();
  const user = unlocked ? viewer : null;
  const d60 = user ? await loadD60(user.id) : null;
  // A Revalida Plus student after the passage: the first cycle's record stays available, also while
  // the second cycle is still closed.
  const previousCycle = viewer ? await loadPreviousD60Cycle(viewer.id).catch(() => null) : null;

  return (
    <div style={{ maxWidth: 880, margin: "0 auto" }} className="px-[10px] sm:px-8 pt-7 pb-16">
      <div className="mb-2">
        <VoltarButton fallbackHref="/app" />
      </div>
      <Breadcrumbs className="mb-6" />

      {/* ── HERO ── */}
      <header className="mb-8">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span
            aria-hidden="true"
            className="flex items-center justify-center rounded-[var(--radius)]"
            style={{
              width: 44,
              height: 44,
              background: "color-mix(in srgb, var(--brand) 12%, transparent)",
              color: "var(--brand)",
            }}
          >
            <Hourglass size={24} strokeWidth={1.8} />
          </span>
          <h1 className="text-3xl font-bold leading-tight">MedHelp 60D</h1>
        </div>
        <p className="mt-3 max-w-prose text-sm text-muted-foreground">
          Revisão intensiva para os últimos 60 dias antes da prova.
        </p>
      </header>

      <Coachmark coachKey="medhelp-60d" className="mb-6 mt-0" />

      {unlocked ? (
        <>
          <Medhelp60Accordion />
          {d60 && (
            <Medhelp60Cronograma
              cronograma={d60.cronograma}
              checked={d60.checked}
              todayKey={d60.todayKey}
              weeklyMinutes={d60.weeklyMinutes}
              dailyMinutes={d60.dailyMinutes}
              studyDays={d60.studyDays}
              examConfirmed={d60.examConfirmed}
              preview={d60.preview}
            />
          )}
        </>
      ) : nextCycle ? (
        <Medhelp60NextCycle
          cohortName={nextCycle.cohortName}
          unlockDateLabel={nextCycle.unlockDateLabel}
        />
      ) : (
        <LockedNotice daysUntilUnlock={daysUntilUnlock} />
      )}
      {previousCycle && <Medhelp60PreviousCycle history={previousCycle} />}
    </div>
  );
}

function LockedNotice({ daysUntilUnlock }: { daysUntilUnlock: number | null }) {
  return (
    <div
      className="flex flex-col items-center gap-4 rounded-[var(--radius)] px-6 py-14 text-center"
      style={{ background: "var(--surface-1)", boxShadow: "inset 0 0 0 1px var(--surface-2)" }}
    >
      <span
        aria-hidden="true"
        className="flex items-center justify-center rounded-full"
        style={{
          width: 56,
          height: 56,
          background: "var(--surface-2)",
          color: "var(--muted-foreground)",
        }}
      >
        <Lock size={26} strokeWidth={1.8} />
      </span>
      <h2 className="text-lg font-semibold text-foreground">Ainda não liberado</h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        {daysUntilUnlock != null && daysUntilUnlock > 0 ? (
          <>
            O MedHelp 60D abre nos últimos 60 dias antes da sua prova. Faltam{" "}
            <strong className="font-semibold text-foreground tabular-nums">
              {daysUntilUnlock.toLocaleString("pt-BR")}
            </strong>{" "}
            {daysUntilUnlock === 1 ? "dia" : "dias"} para a liberação.
          </>
        ) : (
          <>
            O MedHelp 60D abre automaticamente nos últimos 60 dias antes da sua prova. Volte mais
            perto da data.
          </>
        )}
      </p>
    </div>
  );
}
