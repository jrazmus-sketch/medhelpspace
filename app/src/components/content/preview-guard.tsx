"use client";

import { useEffect } from "react";
import { toast } from "sonner";

export const PREVIEW_BLOCKED_EVENT = "mhs:preview-blocked";
const BLOCKED_MESSAGE = "Na pré-visualização, os links para outras páginas ficam desativados.";

/**
 * Content preview (Karina 2026-12-10). Keeps the preview a closed room:
 *  - a link that leaves this page (menu, breadcrumb, "Próximo tópico", the mobile player's back button) does not
 *    navigate — the frame would otherwise show a published page as if it were the preview. Links that stay on this
 *    page (`?s=` lesson switch, `#` anchors) work as on the real page;
 *  - no request is posted to /api from here (visit tracking, quiz attempts, tips): the client half of "the preview
 *    records nothing"; the Server Actions refuse on the server (lib/content-drafts/preview-request.ts).
 */
export function PreviewGuard() {
  // Phones and tablets draw no scrollbar beside the page: in the Celular/Tablet frames a desktop
  // scrollbar would take ~15px of the width the student actually has.
  useEffect(() => {
    if (window.innerWidth >= 1024) return;
    const root = document.documentElement;
    const before = root.style.scrollbarWidth;
    root.style.scrollbarWidth = "none";
    return () => {
      root.style.scrollbarWidth = before;
    };
  }, []);

  useEffect(() => {
    const blocked = () => toast.info(BLOCKED_MESSAGE, { id: "previa-link" });

    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const url = new URL(a.href, window.location.href);
      const staysHere = url.origin === window.location.origin && url.pathname === window.location.pathname && a.target !== "_blank";
      if (staysHere) return;
      e.preventDefault();
      e.stopPropagation();
      blocked();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener(PREVIEW_BLOCKED_EVENT, blocked);

    const realFetch = window.fetch;
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(raw, window.location.href).pathname;
      if (method !== "GET" && method !== "HEAD" && path.startsWith("/api/")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: false, preview: true }), { status: 200 }));
      }
      return realFetch(input, init);
    };

    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(PREVIEW_BLOCKED_EVENT, blocked);
      window.fetch = realFetch;
    };
  }, []);
  return null;
}
