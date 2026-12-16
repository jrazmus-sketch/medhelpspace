"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { FileText } from "lucide-react";
import type { AttachedDocView } from "@/lib/financeiro/view-types-etapa23";

/**
 * The documents attached to a movement, as small links to the document centre (filtered by the document code, where
 * the file can be opened, replaced or archived). Shows "Sem documento" when there is none.
 */
export function AttachedDocs({ docs, emptyLabel }: { docs: AttachedDocView[]; emptyLabel?: boolean }) {
  const { t } = useTranslation();
  if (docs.length === 0) {
    return emptyLabel ? <span className="text-xs text-muted-foreground">{t("financeiro.attached.none")}</span> : null;
  }
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t("financeiro.attached.label")}>
      {docs.map((d) => (
        <li key={d.linkId}>
          <Link
            href={`/admin/financeiro/documentos?q=${encodeURIComponent(d.code)}`}
            title={d.title}
            className="inline-flex min-h-11 max-w-full sm:min-h-8 items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
          >
            <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {d.code} · {t(`financeiro.docType.${d.docType}`, { defaultValue: d.docType })}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
