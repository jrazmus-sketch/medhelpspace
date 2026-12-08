"use client";

import { useRef, useState, useTransition } from "react";
import { Check, Calendar, Plus, Trash2 } from "lucide-react";
import {
  setDailyMinutes, setStudyTimeReduction, setAvailableDays, setRecurringOffDays, addPause, removePause,
} from "@/actions/study-plan";
import { availabilityLine, formatDuration } from "@/lib/study-plan/availability";
import { useAutosave, type SaveStatus } from "@/lib/use-autosave";
import { DailyTimeFields } from "./daily-time-fields";

// The availability editor of Meu Plano (days + hours + pauses + recurring off), moved out of plano-client.tsx in
// MedHelp 60D independente Etapa 4 so the MedHelp 60D page of a 60D-only student shows THE SAME component without
// loading the whole Meu Plano screen. In Meu Plano it renders and saves exactly as before (variant "plano").

const DAY_LABELS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export type PauseRow = { id: number; pause_from: string; pause_until: string; reason: string | null };

/** The fields of the plan preferences the availability editor reads. */
export type AvailabilityPrefs = {
  daily_minutes: number;
  available_days: number;
  recurring_off_days: number;
  temp_daily_minutes: number | null;
  temp_daily_until: string | null;
};

/** What the editor reports when the student changes something: minutes per study day and the study-day mask (off days already removed). */
export type AvailabilityValues = { dailyMinutes: number; studyMask: number };

// ── Availability editor (days + hours + pauses + recurring off) ──────────────


export function AvailabilityEditor({
  prefs, pauses = [], variant = "plano", onAvailabilityChange,
}: {
  prefs: AvailabilityPrefs;
  pauses?: PauseRow[];
  /**
   * "plano" (default): the editor of Meu Plano, exactly as it always was. "medhelp60": the same editor inside the MedHelp 60D
   * page of a 60D-only student (Etapa 4) — only the three fields the 60D schedule reads (time per study day, study days,
   * recurring days off). Pauses and the shorter-day period shape the daily plan of Meu Plano, which that student does not have.
   */
  variant?: "plano" | "medhelp60";
  /** Called at once with the new availability when the student changes it (the 60D page re-reads its load comparison). */
  onAvailabilityChange?: (v: AvailabilityValues) => void;
}) {
  // Each control changes on screen at once and saves in the background — never
  // locked while the plan re-renders (see lib/use-autosave.ts).
  const daily = useAutosave<number>(prefs.daily_minutes, (m) => setDailyMinutes(m), 800);
  const days = useAutosave(prefs.available_days, (m) => setAvailableDays(m));
  const offDays = useAutosave(prefs.recurring_off_days, (m) => setRecurringOffDays(m));
  // The study days the plan uses: the selected ones minus the recurring days off.
  const studyMask = days.value & ~offDays.value;
  const offRemoves = (days.value & offDays.value) !== 0;
  const live = useRef({ daily: prefs.daily_minutes, days: prefs.available_days, off: prefs.recurring_off_days });
  function push(patch: Partial<typeof live.current>) {
    live.current = { ...live.current, ...patch };
    onAvailabilityChange?.({ dailyMinutes: live.current.daily, studyMask: live.current.days & ~live.current.off });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {/* Time per study day (Karina 2026-11-18): typed in hours and minutes; the
          weekly total is calculated and only shown in the summary below. */}
      <div>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>Quanto tempo você pode estudar por dia?</span>
          <SaveNote status={daily.status} />
        </div>
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 10, lineHeight: 1.5 }}>
          Informe o tempo de cada dia de estudo. O total da semana é calculado automaticamente.
        </p>
        <DailyTimeFields idPrefix="plano-tempo" minutes={prefs.daily_minutes} onChange={(m) => { daily.setValue(m); push({ daily: m }); }} />
      </div>

      {/* Study days */}
      <DayToggles
        label="Dias de estudo"
        mask={days.value}
        onToggle={(bit) => { days.setValue((m) => m ^ bit); push({ days: live.current.days ^ bit }); }}
        color="var(--brand)"
        status={days.status}
      />

      {/* The weekly total, calculated — the same numbers the plan uses. */}
      <p
        role="status"
        style={{
          margin: 0, padding: "12px 14px", fontSize: 13, lineHeight: 1.5,
          background: "color-mix(in srgb, var(--brand) 8%, transparent)",
          borderRadius: "var(--radius-sm)",
        }}
      >
        <strong>Sua disponibilidade:</strong> {availabilityLine(daily.value, studyMask)}
        {offRemoves ? " (dias de folga recorrente já descontados)" : ""}
      </p>

      {/* Recurring off-days (plantão) */}
      <DayToggles
        label="Folga recorrente (plantão)"
        description="Dias da semana que você normalmente não consegue estudar (ex: dias de plantão 24h)."
        mask={offDays.value}
        onToggle={(bit) => { offDays.setValue((m) => m ^ bit); push({ off: live.current.off ^ bit }); }}
        color="#f59e0b"
        status={offDays.status}
      />

      {variant === "plano" && (
        <>
          {/* Date-range pauses */}
          <DateRangePauses pauses={pauses} />

          {/* A shorter study day for a period */}
          <StudyTimeReductionEditor
            baseMinutes={daily.value}
            reducedMinutes={prefs.temp_daily_minutes}
            reducedUntil={prefs.temp_daily_until}
          />
        </>
      )}
    </div>
  );
}

function DayToggles({
  label, description, mask, onToggle, color, status,
}: {
  label: string;
  description?: string;
  mask: number;
  onToggle: (bit: number) => void;
  color: string;
  status: SaveStatus;
}) {
  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginBottom: description ? 4 : 8 }}>
        <label style={{ fontSize: 13, fontWeight: 600 }}>{label}</label>
        <SaveNote status={status} />
      </div>
      {description && (
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 8 }}>{description}</p>
      )}
      <div style={{ display: "flex", gap: 6 }}>
        {DAY_LABELS.map((d, i) => {
          const bit = 1 << i;
          const active = (mask & bit) !== 0;
          return (
            <button
              key={i}
              type="button"
              aria-pressed={active}
              onClick={() => onToggle(bit)}
              className="min-h-11"
              style={{
                flex: 1, minWidth: 0, padding: "10px 0",
                borderRadius: "var(--radius-sm)",
                border: active ? `1px solid ${color}` : "1px solid var(--surface-2)",
                background: active ? `color-mix(in srgb, ${color} 15%, transparent)` : "transparent",
                color: active ? color : "var(--muted-foreground)",
                fontSize: 12, fontWeight: active ? 700 : 500,
                cursor: "pointer",
              }}
            >
              {d}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** "Salvando… / Salvo / não foi possível salvar" next to a setting. */
export function SaveNote({ status }: { status: SaveStatus }) {
  if (status === "idle") return null;
  const text =
    status === "saving" ? "Salvando…" : status === "saved" ? "Salvo" : "Não foi possível salvar. Tente de novo.";
  const color = status === "error" ? "var(--destructive)" : status === "saved" ? "var(--brand)" : "var(--muted-foreground)";
  return (
    <span role="status" aria-live="polite" style={{ fontSize: 11, color, display: "inline-flex", alignItems: "center", gap: 3, whiteSpace: "nowrap" }}>
      {status === "saved" && <Check size={10} />}
      {text}
    </span>
  );
}

function DateRangePauses({ pauses }: { pauses: PauseRow[] }) {
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();

  function submit() {
    if (!from || !until) return;
    startTransition(async () => {
      await addPause(from, until, reason || null);
      setAdding(false); setFrom(""); setUntil(""); setReason("");
    });
  }

  return (
    <div>
      <label style={{ fontSize: 13, fontWeight: 600, marginBottom: 4, display: "block" }}>
        Períodos sem estudo
      </label>
      <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 12 }}>
        Férias, viagens, semanas de prova na faculdade. O plano reorganiza automaticamente.
      </p>

      {pauses.length === 0 && !adding && (
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", fontStyle: "italic", marginBottom: 10 }}>
          Nenhum período cadastrado.
        </p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {pauses.map((p) => (
          <div key={p.id} style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "10px 14px",
            background: "var(--background)",
            border: "1px solid var(--surface-2)",
            borderRadius: "var(--radius-sm)",
          }}>
            <Calendar size={14} style={{ color: "var(--muted-foreground)" }} />
            <span style={{ fontSize: 13, flex: 1 }}>
              {formatDate(p.pause_from)} → {formatDate(p.pause_until)}
              {p.reason && <span style={{ marginLeft: 8, color: "var(--muted-foreground)", fontSize: 12 }}>· {p.reason}</span>}
            </span>
            <button
              onClick={() => startTransition(() => removePause(p.id))}
              disabled={pending}
              aria-label="Remover"
              style={{ background: "transparent", border: "none", color: "var(--muted-foreground)", cursor: "pointer", padding: 4 }}
              className="hover:text-destructive"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>

      {adding ? (
        <div style={{
          marginTop: 12, padding: 14,
          background: "var(--background)",
          border: "1px solid var(--surface-2)",
          borderRadius: "var(--radius-sm)",
        }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
            <div>
              <label style={{ fontSize: 11, fontWeight: 600, color: "var(--muted-foreground)", marginBottom: 4, display: "block" }}>De</label>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={inputStyle} />
            </div>
            <div>
              <label style={{ fontSize: 11, fontWeight: 600, color: "var(--muted-foreground)", marginBottom: 4, display: "block" }}>Até</label>
              <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} style={inputStyle} />
            </div>
          </div>
          <input
            type="text" value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="Motivo (opcional): Férias, plantão semana cheia…"
            style={{ ...inputStyle, marginBottom: 10 }}
          />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button onClick={() => setAdding(false)} disabled={pending} style={btnGhostStyle}>Cancelar</button>
            <button onClick={submit} disabled={pending || !from || !until} style={btnPrimaryStyle}>Adicionar</button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setAdding(true)}
          style={{
            marginTop: 10,
            display: "inline-flex", alignItems: "center", gap: 6,
            padding: "8px 14px", borderRadius: "var(--radius-sm)",
            border: "1px dashed var(--surface-2)", background: "transparent",
            fontSize: 13, color: "var(--muted-foreground)", cursor: "pointer",
          }}
          className="hover:border-brand/40 hover:text-foreground"
        >
          <Plus size={14} /> Adicionar período
        </button>
      )}
    </div>
  );
}

/**
 * "Reduzir o tempo de estudo por um período": a shorter study day up to a date,
 * in the same hours-and-minutes field. It replaces the old Leve/Padrão/Intenso levels —
 * there is one time setting now, the daily one (Karina 2026-11-18).
 */
function StudyTimeReductionEditor({
  baseMinutes, reducedMinutes, reducedUntil,
}: {
  baseMinutes: number;
  reducedMinutes: number | null;
  reducedUntil: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const active = reducedMinutes != null && reducedUntil != null;
  const [show, setShow] = useState(active);
  // Suggested: half of the regular time, in steps of 5 minutes.
  const suggested = Math.max(10, Math.round(baseMinutes / 2 / 5) * 5);
  // null while what is typed is not a valid time — "Aplicar" then stays off.
  const [minutes, setMinutes] = useState<number | null>(reducedMinutes ?? suggested);
  const [until, setUntil] = useState<string>(reducedUntil ?? "");
  const valid = minutes != null && minutes < baseMinutes && until !== "";

  if (!show) {
    // Nothing shorter than the minimum to offer.
    if (baseMinutes <= 10) return null;
    return (
      <div>
        <button
          type="button"
          onClick={() => setShow(true)}
          className="min-h-11 hover:text-foreground"
          style={{
            fontSize: 13, color: "var(--muted-foreground)", textAlign: "left",
            background: "transparent", border: "none", cursor: "pointer", padding: 0,
            textDecoration: "underline",
          }}
        >
          Reduzir o tempo de estudo por um período (semana corrida, prova na faculdade…)
        </button>
      </div>
    );
  }

  return (
    <div>
      <span style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>
        Reduzir o tempo de estudo por um período
      </span>
      <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 10, lineHeight: 1.5 }}>
        {active
          ? `Tempo reduzido para ${formatDuration(reducedMinutes)} por dia de estudo até ${formatDateLong(reducedUntil)}. Depois, o plano volta a ${formatDuration(baseMinutes)} por dia.`
          : `Até a data escolhida, o plano usa o tempo reduzido. Depois, volta a ${formatDuration(baseMinutes)} por dia de estudo.`}
      </p>
      <div style={{
        padding: 14, background: "var(--background)",
        border: "1px solid var(--surface-2)", borderRadius: "var(--radius-sm)",
      }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted-foreground)", marginBottom: 6, display: "block" }}>
          Tempo por dia de estudo nesse período
        </span>
        <DailyTimeFields
          idPrefix="plano-tempo-reduzido"
          minutes={minutes ?? suggested}
          onChange={setMinutes}
          onInvalid={() => setMinutes(null)}
          shortcuts={false}
          maxMinutes={baseMinutes - 1}
          maxMessage={`Informe um tempo menor que o seu tempo diário (${formatDuration(baseMinutes)}).`}
        />
        <label htmlFor="plano-tempo-reduzido-ate" style={{ fontSize: 12, fontWeight: 600, color: "var(--muted-foreground)", margin: "12px 0 6px", display: "block" }}>
          Até
        </label>
        <input
          id="plano-tempo-reduzido-ate"
          type="date"
          value={until}
          onChange={(e) => setUntil(e.target.value)}
          className="min-h-11"
          style={{ ...inputStyle, fontSize: 16, maxWidth: 220, marginBottom: 12 }}
        />
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={() => {
              startTransition(async () => {
                await setStudyTimeReduction(null, null);
                setShow(false);
              });
            }}
            disabled={pending}
            className="min-h-11"
            style={btnGhostStyle}
          >
            {active ? "Remover" : "Cancelar"}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!valid || minutes == null) return;
              startTransition(() => setStudyTimeReduction(minutes, until));
            }}
            disabled={pending || !valid}
            className="min-h-11"
            style={{ ...btnPrimaryStyle, opacity: pending || !valid ? 0.5 : 1 }}
          >
            Aplicar
          </button>
        </div>
      </div>
    </div>
  );
}


// ── Style helpers ─────────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "8px 12px",
  borderRadius: "var(--radius-sm)",
  border: "1px solid var(--surface-2)",
  background: "var(--background)",
  color: "var(--foreground)",
  fontSize: 13,
  outline: "none",
};
const btnPrimaryStyle: React.CSSProperties = {
  padding: "8px 16px",
  borderRadius: "var(--radius-sm)",
  background: "var(--brand)",
  color: "var(--brand-fg)",
  border: "none",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};
const btnGhostStyle: React.CSSProperties = {
  padding: "8px 16px",
  borderRadius: "var(--radius-sm)",
  background: "transparent",
  color: "var(--muted-foreground)",
  border: "1px solid var(--surface-2)",
  fontSize: 13,
  cursor: "pointer",
};

// ── Tiny utils ────────────────────────────────────────────────────────────────

/** "30 de novembro" — for a sentence (the short form ends in a period: "30 de nov."). */
function formatDateLong(dateKey: string): string {
  return new Date(dateKey + "T12:00:00").toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
}

function formatDate(dateKey: string): string {
  return new Date(dateKey + "T12:00:00").toLocaleDateString("pt-BR", {
    day: "numeric", month: "short",
  });
}
