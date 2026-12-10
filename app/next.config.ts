import type { NextConfig } from "next";

// medhelpspace.com.br/<path> → homepage with that network's UTMs (see redirects()).
const SOCIAL_SHORT_LINKS = [
  { path: "/instagram", source: "instagram", medium: "organic_social" },
  { path: "/tiktok", source: "tiktok", medium: "organic_social" },
  { path: "/youtube", source: "youtube", medium: "organic_video" },
] as const;

// Addresses of the retired free "Simulado Gratuito de 100 Questões" (site owner, 2026-12-10):
// the landing and its sub-pages (/prova, /resultado, /acesso, /turma), the two short
// aliases that used to be REWRITES, and the one-click turma link of the old e-mails.
// Every one of them redirects to the Revalida sales page (see redirects()).
const RETIRED_SIMULADO_PATHS = [
  "/simulado-revalida",
  "/simulado-revalida/:path*",
  "/simulado",
  "/simulado-gratis",
  "/api/leads/turma",
] as const;

const nextConfig: NextConfig = {
  turbopack: {
    root: __dirname,
  },
  experimental: {
    // Admin lesson-audio uploads route through a server action.
    // A typical 1h MP3 at 128 kbps is ~55 MB, so allow generous headroom.
    serverActions: {
      bodySizeLimit: "100mb",
    },
  },
  async headers() {
    return [
      {
        // Any page that opens another — on this site or elsewhere — tells it only
        // our DOMAIN, never the path or query it came from (Karina 2026-11-09).
        // Browsers already did that across sites; this extends it to our own
        // pages, so a student page or clinical-case address can never ride along
        // as "previous page" (document.referrer) into a page the Meta Pixel is on.
        // Nothing on the site needs the full internal referrer: the first-touch
        // cookie and the funnels only read EXTERNAL referrers, and the Meta
        // checkout context names its page explicitly.
        source: "/:path*",
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      },
    ];
  },
  async redirects() {
    return [
      {
        // Free magnet renamed /simulado-honesto → /questoes-revalida (2026-07-01).
        // Keeps live Google Ads clicks, already-sent drip-email links, and indexed
        // SEO URLs working. `:path*` also covers /simulado-honesto/resultado?lead=…
        // (the durable result link in every funnel email). Query strings are
        // preserved automatically.
        source: "/simulado-honesto/:path*",
        destination: "/questoes-revalida/:path*",
        permanent: true,
      },
      // Retired free simulado → Revalida sales page. TEMPORARY (307) on purpose: a
      // permanent (308) redirect is cached by browsers for good and cannot be undone.
      // Switch to permanent only on an explicit go. The separate 15-question free test
      // (/questoes-revalida) is NOT affected.
      ...RETIRED_SIMULADO_PATHS.map((source) => ({
        source,
        destination: "/revalida",
        permanent: false,
      })),
      // Short links for the social profiles (Karina 2026-10-12): the bio shows a clean
      // URL, GA4 + the first-touch cookie still get the UTMs from the landing URL.
      // TEMPORARY (307) on purpose — she wants to change the UTMs later without a
      // browser-cached permanent redirect pinning the old ones.
      ...SOCIAL_SHORT_LINKS.map(({ path, source, medium }) => ({
        source: path,
        destination: `/?utm_source=${source}&utm_medium=${medium}&utm_campaign=perfil_revalida`,
        permanent: false,
      })),
    ];
  },
};

export default nextConfig;
