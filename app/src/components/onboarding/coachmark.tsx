"use client";

import { useState } from "react";
import Link from "next/link";
import { Lightbulb, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { tipBody, tipFor, type CoachKey } from "@/lib/onboarding/tips";
import { useOnboarding } from "@/providers/onboarding-provider";
import { TipText } from "./tip-text";

/**
 * An inline, dismissable onboarding hint anchored in the flow of a section.
 * Renders nothing once the user closes it (X) or if the walkthrough is already
 * dismissed — and nothing until the store hydrates, to avoid a flash of
 * already-seen tips. Inline (not floating) on purpose: it reflows naturally and
 * never collides with the fixed mobile bottom nav.
 */
export function Coachmark({
  coachKey,
  className,
  hideReviewNote = false,
  d60Closed = false,
}: {
  coachKey: CoachKey;
  className?: string;
  /** Leave out the Revisão line (Meu Plano in the MedHelp 60D period puts no Revisão on the day). */
  hideReviewNote?: boolean;
  /** The MedHelp 60D is closed for the viewer: a tip with a 60D-closed variant shows it (lib/onboarding/tips.ts). */
  d60Closed?: boolean;
}) {
  const { ready, isDismissed, dismiss, restore, scope } = useOnboarding();
  // A 60D-only student reads the variant of the tips that differ for them (and its own site_content rows); everyone
  // else reads the regular tip and `onboarding.<tip>.*`, exactly as before.
  const { tip, prefix } = tipFor(coachKey, scope);
  // Closed on THIS visit: a one-line note says where the tip lives now (Karina 2026-11-19 — a closed tip must not
  // look gone for good). Gone on the next visit; the tip stays closed until the student restores it.
  const [justClosed, setJustClosed] = useState(false);

  if (!tip || !ready) return null;
  if (isDismissed(coachKey)) {
    if (!justClosed) return null;
    return (
      <p
        role="status"
        className={cn(
          "my-4 flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg px-3 py-2 text-[12.5px] leading-relaxed text-muted-foreground ring-1 ring-border",
          className,
        )}
      >
        <Lightbulb className="h-3.5 w-3.5 shrink-0 text-brand" strokeWidth={2} aria-hidden />
        <span>
          Dica fechada. Você pode reabri-la em{" "}
          <Link href="/app/comecar" className="font-semibold text-brand underline-offset-2 hover:underline">
            Dicas
          </Link>
          , no topo da tela.
        </span>
        <button
          type="button"
          onClick={() => {
            restore(coachKey);
            setJustClosed(false);
          }}
          className="inline-flex min-h-[32px] items-center font-semibold text-foreground underline-offset-2 hover:underline"
        >
          Desfazer
        </button>
      </p>
    );
  }

  return (
    <aside
      role="note"
      className={cn(
        "relative my-4 rounded-xl bg-brand/5 p-4 pr-11 ring-1 ring-brand/20 sm:p-5 sm:pr-12",
        className,
      )}
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <Lightbulb className="h-4 w-4 shrink-0 text-brand" strokeWidth={2} />
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-brand">
          Dica rápida
        </span>
      </div>

      <p className="text-[14px] font-semibold leading-snug text-foreground">
        <TipText k={`${prefix}.${coachKey}.title`} fallback={tip.title} />
      </p>
      <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
        <TipText {...tipBody(tip, prefix, d60Closed)} multiline />
      </p>

      {tip.section && (
        <div className="mt-3 border-t border-brand/15 pt-3">
          <p className="text-[13.5px] font-semibold leading-snug text-foreground">
            <TipText k={`${prefix}.${coachKey}.${tip.section.field}.title`} fallback={tip.section.title} />
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            <TipText k={`${prefix}.${coachKey}.${tip.section.field}.body`} fallback={tip.section.body} multiline />
          </p>
        </div>
      )}

      {tip.reviewNote && !hideReviewNote && (
        <p className="mt-2.5 flex items-start gap-2 rounded-lg bg-brand/10 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/85">
          <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" strokeWidth={2} />
          <TipText as="span" k={`${prefix}.${coachKey}.review`} fallback={tip.reviewNote} multiline />
        </p>
      )}

      <button
        type="button"
        onClick={() => {
          setJustClosed(true);
          dismiss(coachKey);
        }}
        aria-label="Fechar dica"
        className="absolute right-1.5 top-1.5 flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <X className="h-4 w-4" />
      </button>
    </aside>
  );
}
