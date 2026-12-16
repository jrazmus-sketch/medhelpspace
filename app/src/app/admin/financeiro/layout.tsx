import type { ReactNode } from "react";
import { FinanceiroShell } from "./_components/financeiro-shell";

export const metadata = { title: "Gestão financeira" };

// Financeiro v3 (Karina 2026-12-16). The access check (super_admin / billing_admin) lives in every page, not here:
// a layout is not re-rendered when the administrator moves between its pages.
export default function FinanceiroLayout({ children }: { children: ReactNode }) {
  return <FinanceiroShell>{children}</FinanceiroShell>;
}
