"use client";

import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertTriangle, Ban, CheckCircle2, Clock, HelpCircle, Unlink, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Status } from "@/lib/vinculos-materiais";

// The situation of a material in the link check. Technical pending items (waiting for a link, inconsistent links) are
// the loud ones — amber and red, bold; the pedagogical decisions use the brand colour; an intentional exception is
// quiet. Every situation also carries an icon, so the colour is never the only signal.
const LOOK: Record<Status, { icon: LucideIcon; tone: string }> = {
  vinculado: { icon: CheckCircle2, tone: "border-green-600/30 bg-green-500/10 text-green-800 dark:text-green-300" },
  aguardando_vinculacao: { icon: AlertTriangle, tone: "border-amber-600/60 bg-amber-500/20 font-semibold text-amber-900 dark:text-amber-200" },
  vinculo_inconsistente: { icon: Unlink, tone: "border-red-600/60 bg-red-500/15 font-semibold text-red-900 dark:text-red-200" },
  sem_tema: { icon: HelpCircle, tone: "border-brand/40 bg-brand/10 text-brand-text" },
  aguardando_decisao: { icon: Clock, tone: "border-brand/40 bg-brand/10 text-brand-text" },
  excecao_intencional: { icon: Ban, tone: "border-border bg-muted text-foreground" },
};

export function MaterialStatusBadge({ status, className }: { status: Status; className?: string }) {
  const { t } = useTranslation();
  const { icon: Icon, tone } = LOOK[status];
  return (
    <span className={cn("inline-flex w-fit max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs", tone, className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="break-words">{t(`vinculos.status.${status}`)}</span>
    </span>
  );
}
