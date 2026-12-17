"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";

// The sections of the module.
const TABS: { href: string; labelKey: string; exact?: boolean }[] = [
  { href: "/admin/financeiro", labelKey: "financeiro.tabs.overview", exact: true },
  { href: "/admin/financeiro/despesas", labelKey: "financeiro.tabs.expenses" },
  { href: "/admin/financeiro/documentos", labelKey: "financeiro.tabs.documents" },
  { href: "/admin/financeiro/receitas", labelKey: "financeiro.tabs.revenue" },
  { href: "/admin/financeiro/tributos", labelKey: "financeiro.tabs.taxes" },
  { href: "/admin/financeiro/notas-fiscais", labelKey: "financeiro.tabs.invoices" },
  { href: "/admin/financeiro/socia", labelKey: "financeiro.tabs.partner" },
  { href: "/admin/financeiro/pagbank", labelKey: "financeiro.tabs.pagbank" },
  { href: "/admin/financeiro/fechamento", labelKey: "financeiro.tabs.closing" },
  { href: "/admin/financeiro/exportar", labelKey: "financeiro.tabs.export" },
  { href: "/admin/financeiro/configuracoes", labelKey: "financeiro.tabs.settings" },
];

export function FinanceiroShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const pathname = usePathname();
  return (
    <div className="space-y-6">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-foreground">{t("financeiro.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("financeiro.subtitle")}</p>
      </div>

      <nav aria-label={t("financeiro.title")} className="-mx-1 overflow-x-auto border-b border-border">
        <ul className="flex min-w-max gap-1 px-1">
          {TABS.map((tab) => {
            const active = tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
            return (
              <li key={tab.href}>
                <Link
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-4 text-sm font-medium transition-colors ${
                    active ? "border-brand text-brand-text" : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(tab.labelKey)}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {children}
    </div>
  );
}
