"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { syncStorefrontPrices } from "@/actions/storefront-sync";
import { isPriceStale, waitFor } from "@/lib/catalog/price-boundaries";

// Keeps the prices of a cached public page in step with the checkout (Karina 2026-11-29).
// The page is rendered with `validUntil`: the next instant a price can change by the clock (a
// campaign starting or ending, sales closing…). When that instant arrives — while the page is open,
// or because the visitor opened a copy rendered before it — the price blocks are hidden for the
// moment it takes to fetch the page again, so an outdated price is never left on screen.

const StaleContext = createContext(false);

export function PriceSync({ validUntil, children }: { validUntil: string | null; children: ReactNode }) {
  const router = useRouter();
  const [stale, setStale] = useState(false);
  const running = useRef(false);
  const attemptedFor = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let giveUp: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const refresh = async () => {
      // One attempt per rendered copy: if the page comes back with the same `validUntil` (the
      // refresh failed), the prices are shown again rather than hidden for good — the checkout
      // always charges the price of the moment and says so when it differs.
      if (running.current || attemptedFor.current === validUntil) return;
      running.current = true;
      attemptedFor.current = validUntil;
      setStale(true);
      giveUp = setTimeout(() => { if (!cancelled) setStale(false); }, 8000);
      try {
        await syncStorefrontPrices();
        router.refresh();
      } catch {
        if (!cancelled) setStale(false);
      } finally {
        running.current = false;
      }
    };
    const check = () => {
      if (cancelled) return;
      if (isPriceStale(validUntil, Date.now())) {
        if (attemptedFor.current !== validUntil) void refresh();
        return;
      }
      setStale(false);
      const wait = waitFor(validUntil, Date.now());
      if (wait != null) timer = setTimeout(check, wait);
    };
    check();
    const onVisible = () => { if (document.visibilityState === "visible") { if (timer) clearTimeout(timer); check(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (giveUp) clearTimeout(giveUp);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // A fresh render brings a later `validUntil`: the effect runs again and the prices come back.
  }, [validUntil, router]);

  return <StaleContext.Provider value={stale}>{children}</StaleContext.Provider>;
}

/** True while the prices on this page are being brought up to date. */
export function usePricesUpdating(): boolean {
  return useContext(StaleContext);
}

/**
 * A price block. While the page's prices are being refreshed it shows a short notice in place of
 * the numbers, keeping roughly the same height so the card does not jump.
 */
export function LivePrice({
  children,
  className,
  fallback,
}: {
  children: ReactNode;
  className?: string;
  /** What to show instead while updating; `null` shows nothing (e.g. a strip). Default: a short notice. */
  fallback?: ReactNode;
}) {
  const updating = usePricesUpdating();
  if (!updating) return <>{children}</>;
  if (fallback !== undefined) return <>{fallback}</>;
  return (
    <div className={className} role="status" aria-live="polite" style={{ minHeight: "5.5rem" }}>
      <span className="text-sm opacity-70">Atualizando o valor…</span>
    </div>
  );
}
