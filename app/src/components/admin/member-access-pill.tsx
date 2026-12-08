"use client";

import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import type { MemberListRow } from "@/lib/admin/member-detail";

// The access level of an enrollment (MedHelp 60D independente, Etapa 2), shared by the members table, the mobile cards
// and the detail drawer. "Sem nível de acesso" is highlighted: such an enrollment gives no access at all, so nobody
// should be left on it by mistake.
const STYLE: Record<NonNullable<MemberListRow["accessKind"]>, string> = {
  completo: "bg-surface-2 text-muted-foreground",
  medhelp_60d: "bg-brand/15 text-brand",
  none: "bg-red-500/15 text-red-700 ring-1 ring-red-500/40 dark:text-red-400",
};

const KEY: Record<NonNullable<MemberListRow["accessKind"]>, string> = {
  completo: "members.access.completo",
  medhelp_60d: "members.access.medhelp60d",
  none: "members.access.none",
};

export function AccessLevelPill({ kind }: { kind: MemberListRow["accessKind"] }) {
  const { t } = useTranslation();
  if (!kind) return null;
  return (
    <span
      data-access-kind={kind}
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${STYLE[kind]}`}
    >
      {t(KEY[kind])}
    </span>
  );
}
