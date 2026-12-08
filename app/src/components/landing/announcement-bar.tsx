const MSG_IMMEDIATE = "ACESSO IMEDIATO · GARANTIA INCONDICIONAL DE 7 DIAS · ";
// Without "Acesso imediato": a MedHelp 60D bought before its opening waits for it ("Acesso programado",
// Karina 2026-12-08), so a page offering one never announces immediate access.
const MSG_SCHEDULED = "GARANTIA INCONDICIONAL DE 7 DIAS · ";

export function AnnouncementBar({ immediateAccess = true }: { immediateAccess?: boolean } = {}) {
  const MSG = immediateAccess ? MSG_IMMEDIATE : MSG_SCHEDULED;
  return (
    <div className="relative z-50 overflow-hidden bg-[var(--brand)] py-2 text-xs font-semibold tracking-widest text-white">
      {/* Mobile: scrolling marquee */}
      <div className="flex md:hidden">
        <div className="lp-marquee-track whitespace-nowrap">
          <span className="px-4">{MSG}{MSG}</span>
          <span className="px-4" aria-hidden>{MSG}{MSG}</span>
        </div>
      </div>
      {/* Desktop: static centered */}
      <div className="hidden md:block text-center">{MSG}</div>
    </div>
  );
}
