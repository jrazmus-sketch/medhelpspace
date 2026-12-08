"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, Calendar, Hourglass, RotateCcw, Lightbulb, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { getStudyTypeFromPathname } from "@/lib/page-type";
import { MobileEstudarSheet } from "@/components/layout/mobile-estudar-sheet";
import { useReviewNav } from "@/components/layout/use-review-nav";
import { MEDHELP60_NAV, type AccessScope } from "@/lib/access/content-scope";

// Bottom nav is a quick-action surface. Início + Plano are core destinations;
// "Estudar" opens a bottom sheet of the six content types (the mobile twin of
// the desktop dropdown); MedHelp 60D takes the far-right slot once unlocked.
// Search, notifications, theme, and profile/settings all live in the top
// header (visible on mobile too), so none of them are duplicated here.
function NavCell({
  href, label, Icon, active, badge = 0,
}: { href: string; label: string; Icon: LucideIcon; active: boolean; badge?: number }) {
  return (
    <Link
      href={href}
      className={cn(
        "relative flex flex-1 flex-col items-center justify-center gap-[3px] transition-colors",
        active ? "text-brand" : "text-muted-foreground",
      )}
    >
      <span className="relative">
        <Icon size={19} strokeWidth={active ? 2 : 1.6} />
        {badge > 0 && (
          <span className="absolute -right-2 -top-1.5 inline-flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-brand px-1 text-[9px] font-semibold tabular-nums text-brand-fg">
            {badge > 9 ? "9+" : badge}
          </span>
        )}
      </span>
      <span style={{ fontSize: 9.5, fontWeight: active ? 600 : 400, letterSpacing: ".03em" }}>
        {label}
      </span>
    </Link>
  );
}

// A 60D-only student (MedHelp 60D independente, Etapa 2) gets the four destinations of MEDHELP60_NAV and no "Estudar"
// sheet: Início, MedHelp 60D (always visible, also before the opening), Revisão, Dicas.
const MEDHELP60_ICONS: Record<string, LucideIcon> = {
  inicio: Home,
  medhelp60: Hourglass,
  revisao: RotateCcw,
  dicas: Lightbulb,
};

export function MobileNav({
  show60d = false,
  reviewDueCount = 0,
  scope = "full",
}: { show60d?: boolean; reviewDueCount?: number; scope?: AccessScope } = {}) {
  const pathname = usePathname();
  // A content page opened from the Revisão (?revisao=…) lights "Revisão", not "Estudar" (Karina 2026-12-06).
  const inReview = useReviewNav(pathname);
  const currentType = inReview ? null : getStudyTypeFromPathname(pathname);

  if (scope === "medhelp60") {
    return (
      <nav
        className="fixed bottom-0 left-0 right-0 z-50 lg:hidden"
        style={{
          background: "var(--background)",
          borderTop: "1px solid rgba(255,255,255,0.06)",
          backdropFilter: "blur(12px)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div className="flex h-14 items-stretch">
          {MEDHELP60_NAV.map((link) => (
            <NavCell
              key={link.key}
              href={link.href}
              label={link.label}
              Icon={MEDHELP60_ICONS[link.key]}
              active={
                (link.exact ? pathname === link.href : pathname.startsWith(link.href)) ||
                (inReview && link.key === "revisao")
              }
              badge={link.key === "revisao" ? reviewDueCount : 0}
            />
          ))}
        </div>
      </nav>
    );
  }

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-50 lg:hidden"
      style={{
        background: "var(--background)",
        borderTop: "1px solid rgba(255,255,255,0.06)",
        backdropFilter: "blur(12px)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <div className="flex h-14 items-stretch">
        <NavCell href="/app" label="Início" Icon={Home} active={pathname === "/app"} />
        <NavCell href="/app/plano" label="Plano" Icon={Calendar} active={pathname.startsWith("/app/plano")} />
        <NavCell href="/app/revisao" label="Revisão" Icon={RotateCcw} active={pathname.startsWith("/app/revisao") || inReview} badge={reviewDueCount} />
        <MobileEstudarSheet currentType={currentType} />
        {show60d && (
          <NavCell
            href="/app/medhelp-60d"
            label="60D"
            Icon={Hourglass}
            active={pathname.startsWith("/app/medhelp-60d")}
          />
        )}
      </div>
    </nav>
  );
}
