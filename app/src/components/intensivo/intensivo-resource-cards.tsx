import Link from "next/link";
import {
  Brain, CalendarDays, ChevronRight, ClipboardCheck, FlaskConical, Headphones, Lock, RotateCcw, type LucideIcon,
} from "lucide-react";
import { INTENSIVO_RESOURCES, type IntensivoResourceKey } from "@/lib/access/intensivo";

// The six resources of the MedHelp 60D independente (Etapa 4). Two states, one list:
//   "locked": before the opening (the waiting screen and the 60D page) — nothing is a link, nothing opens, AudioCards included
//   "open":   after the opening — every card is a link inside the scope of a 60D-only student (lib/access/intensivo.ts)
// Semantic colour tokens only; every row is at least 44px tall and the text wraps (375px wide screens).

const ICONS: Record<IntensivoResourceKey, LucideIcon> = {
  formula: FlaskConical,
  memorecards: Brain,
  simulados: ClipboardCheck,
  audiocards: Headphones,
  revisao: RotateCcw,
  cronograma: CalendarDays,
};

export function IntensivoResourceCards({
  mode,
  openingLabel,
  keys,
}: {
  mode: "locked" | "open";
  /** Locked mode: when it opens, e.g. "24 de fevereiro de 2027" (already worded as an estimate when it is one). */
  openingLabel?: string | null;
  /** Only these resources, in the list's order (default: all six). */
  keys?: readonly IntensivoResourceKey[];
}) {
  const list = INTENSIVO_RESOURCES.filter((r) => !keys || keys.includes(r.key));
  return (
    <ul className="grid gap-3 sm:grid-cols-2" aria-label="Recursos do MedHelp 60D">
      {list.map((r) => {
        const Icon = ICONS[r.key];
        const inner = (
          <>
            <span
              aria-hidden="true"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand"
            >
              <Icon className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-bold leading-snug text-foreground">{r.title}</span>
              <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">{r.subtitle}</span>
              {mode === "locked" && (
                <>
                  <span className="mt-1.5 block text-[13px] leading-relaxed text-muted-foreground">{r.description}</span>
                  <span className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-muted-foreground">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    {openingLabel ? `Abre em ${openingLabel}` : "Abre automaticamente"}
                  </span>
                </>
              )}
            </span>
            {mode === "open" && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
          </>
        );
        const base =
          "flex items-start gap-3 rounded-xl border border-border bg-surface-1 p-4 text-left";
        return (
          <li key={r.key}>
            {mode === "locked" ? (
              <div className={`${base} opacity-90`} aria-disabled="true">
                {inner}
              </div>
            ) : r.href.startsWith("#") ? (
              <a
                href={r.href}
                className={`${base} min-h-[64px] items-center transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50`}
              >
                {inner}
              </a>
            ) : (
              <Link
                href={r.href}
                className={`${base} min-h-[64px] items-center transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50`}
              >
                {inner}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
