"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { BookOpen } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MODELOS_PAGE_PATH } from "@/lib/import/modelos-catalogo";

/** The prominent link to "Modelos e instruções de importação", at the top of the importer and of the MemoreCards importer. */
export function ModelosLink({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={cn("flex flex-col gap-3 rounded-xl border border-brand bg-surface-1 p-4 sm:flex-row sm:items-center sm:justify-between", className)} data-testid="modelos-link">
      <div className="min-w-0">
        <p className="font-semibold">{t("importacao.modelos.link.title")}</p>
        <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">{t("importacao.modelos.link.text")}</p>
      </div>
      <Link href={MODELOS_PAGE_PATH} className={cn(buttonVariants({ variant: "default" }), "h-auto min-h-11 shrink-0 gap-2 whitespace-normal px-3.5 py-2 text-center")}>
        <BookOpen className="h-4 w-4" aria-hidden />
        {t("importacao.modelos.link.open")}
      </Link>
    </div>
  );
}
