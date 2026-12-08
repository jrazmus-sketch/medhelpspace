"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, SlidersHorizontal } from "lucide-react";
import { Medhelp60Cronograma } from "@/components/content/medhelp-60d-cronograma";
import {
  AvailabilityEditor, type AvailabilityPrefs, type AvailabilityValues,
} from "@/app/app/plano/availability-editor";
import { AVAILABILITY_LINK_LABEL } from "@/lib/access/intensivo";
import { countDays } from "@/lib/study-plan/availability";
import { d60Duration, type D60Cronograma } from "@/lib/medhelp60/cronograma";
import { availabilityFit, type AvailabilityFit } from "@/lib/medhelp60/intensivo-load";

// MedHelp 60D independente, Etapa 4 — the schedule of a 60D-only student with its availability editor. The editor is the
// one Meu Plano uses (same component, same storage: study_plans), shown inside the 60D page under "Ajustar disponibilidade
// de estudo". There is no second planning system: the comparison of the weekly load with the student's time is the
// schedule's own rule (lib/medhelp60/intensivo-load.ts → weekExceeds), and it re-reads at once when the student changes
// something, before the save finishes.

/** "Na semana 3" / "Nas semanas 3, 4 e 5". */
function weekList(weeks: number[]): string {
  if (weeks.length <= 1) return `Na semana ${weeks[0]}`;
  const head = weeks.slice(0, -1).join(", ");
  return `Nas semanas ${head} e ${weeks[weeks.length - 1]}`;
}

function FitNote({ fit, cronograma }: { fit: AvailabilityFit; cronograma: D60Cronograma }) {
  const heaviest = fit.heaviest;
  const tone = fit.fits ? "ok" : "warn";
  return (
    <p
      role="status"
      aria-live="polite"
      className="mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] leading-relaxed text-foreground"
      style={{
        background:
          tone === "ok"
            ? "color-mix(in srgb, var(--brand) 8%, transparent)"
            : "color-mix(in srgb, #f59e0b 14%, transparent)",
        boxShadow:
          tone === "ok"
            ? "inset 0 0 0 1px color-mix(in srgb, var(--brand) 25%, transparent)"
            : "inset 0 0 0 1px color-mix(in srgb, #f59e0b 40%, transparent)",
      }}
    >
      {tone === "ok" ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
      ) : (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span>
        {fit.noStudyDay ? (
          <>Nenhum dia de estudo selecionado. Escolha ao menos um dia para comparar o seu tempo com a carga das semanas.</>
        ) : fit.fits ? (
          <>
            Seu tempo semanal ({d60Duration(fit.weeklyMinutes)}) cobre a carga estimada das {cronograma.weeks.length} semanas
            {heaviest ? <>: a mais pesada, a semana {heaviest.week}, pede cerca de {d60Duration(heaviest.minutes)}.</> : "."}
          </>
        ) : (
          <>
            {weekList(fit.overWeeks)}, a carga estimada é maior que o seu tempo de estudo semanal ({d60Duration(fit.weeklyMinutes)}).
            {heaviest ? <> A semana mais pesada, a semana {heaviest.week}, pede cerca de {d60Duration(heaviest.minutes)}.</> : null}{" "}
            Nenhuma atividade foi retirada do cronograma: aumente sua disponibilidade ou escolha o que concluir primeiro.
          </>
        )}
      </span>
    </p>
  );
}

export function IntensivoSchedule({
  cronograma, checked, todayKey, examConfirmed, preview, availability,
}: {
  cronograma: D60Cronograma;
  checked: string[];
  todayKey: string;
  examConfirmed: boolean;
  preview: boolean;
  availability: AvailabilityPrefs;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<AvailabilityValues>({
    dailyMinutes: availability.daily_minutes,
    studyMask: availability.available_days & ~availability.recurring_off_days,
  });
  const studyDays = countDays(values.studyMask);
  const weeklyMinutes = values.dailyMinutes * studyDays;
  const fit = availabilityFit(cronograma, weeklyMinutes);

  const slot = (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="disponibilidade-60d"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 items-center gap-2 font-semibold underline"
        style={{ color: "var(--brand-text, var(--brand))" }}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        {AVAILABILITY_LINK_LABEL}
        {open ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
      </button>
      {open && (
        <div
          id="disponibilidade-60d"
          className="mt-2 rounded-lg border border-border bg-background p-3 sm:p-4"
        >
          <AvailabilityEditor
            prefs={availability}
            variant="medhelp60"
            onAvailabilityChange={(v) => setValues(v)}
          />
        </div>
      )}
      <FitNote fit={fit} cronograma={cronograma} />
      <p className="mt-1 text-xs text-muted-foreground">
        Os tempos são estimativas. Sua disponibilidade fica salva e o cronograma compara, semana a semana, a carga com o seu tempo.
      </p>
    </div>
  );

  return (
    <Medhelp60Cronograma
      cronograma={cronograma}
      checked={checked}
      todayKey={todayKey}
      weeklyMinutes={weeklyMinutes}
      dailyMinutes={values.dailyMinutes}
      studyDays={studyDays}
      examConfirmed={examConfirmed}
      preview={preview}
      availabilitySlot={slot}
    />
  );
}
