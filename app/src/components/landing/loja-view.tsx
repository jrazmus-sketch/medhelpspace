import Link from "next/link";
import { AnnouncementBar } from "@/components/landing/announcement-bar";
import { LandingNav } from "@/components/landing/landing-nav";
import { LandingFooter } from "@/components/landing/landing-footer";
import { WhatsAppButton } from "@/components/marketing/whatsapp-button";
import { TrackedLink } from "@/components/analytics/tracked-link";
import { SiteText } from "@/components/landing/site-text";
import { Check, Lock, Unlock, Clock, CalendarClock } from "lucide-react";
import { PromoBanner, type PromoBannerData } from "@/components/landing/promo-banner";
import { ownTailStart, type StorefrontBenefits } from "@/lib/catalog/benefits-shared";
import { LivePrice, PriceSync } from "@/components/landing/price-sync";
import { getCohortTiming, sixtyDayNoticeLines } from "@/lib/cohort-timing";
import type { CohortProduct } from "@/types/supabase";

// `key` is the site_content suffix (loja.included.<key>) — deliberately decoupled
// from array order. The live DB rows were seeded positionally (…​.0 through …​.8),
// so keeping each item's original numeric key preserves its DB binding (and any
// inline edits, e.g. the .3 row now reads "Revalida Up" in prod) even as we
// reorder or insert new lines. New items get a stable slug key instead of a index;
// seed it (seed-loja-flashcards-line.sql) to make it inline-editable.
const INCLUDED: { key: string; text: string }[] = [
  { key: "0", text: "Estudo por Questões — questões oficiais + simulados comentados" },
  { key: "1", text: "Resumos Narrativos — casos clínicos com raciocínio e conduta" },
  { key: "2", text: "MedVoice — treinamento de decisão em áudios curtos" },
  { key: "3", text: "Revalida Up — mini-resumos: padrão + decisão treinada" },
  { key: "flashcards", text: "Flashcards — revisão ativa por especialidade com repetição espaçada" },
  { key: "4", text: "Audiocards — flashcards em áudio com o que já caiu" },
  { key: "5", text: "Guia de estudos completo" },
  { key: "6", text: "Acesso em celular, tablet e computador" },
  { key: "7", text: "Tema claro e escuro" },
  { key: "8", text: "Atualizações contínuas" },
];

const INCLUDED_60D = [
  "Fórmula MedHelp — atalhos de prova, macetes e mnemônicos",
  "MemoreCards — cards visuais de alta fixação por especialidade",
  "Simulados completos (100 questões) para treinar o dia da prova",
];

// The /loja page now sits in the same purple-dark "ECG world" as the hero
// (hero-section.tsx) instead of on flat black. Anchored at the top so the
// heading rests in a pool of brand light and the page sinks toward near-black.
const PAGE_RADIAL =
  "radial-gradient(ellipse 150% 100% at 50% -8%, #160a34 0%, #0b0620 44%, #030109 100%)";

/**
 * The store, as a view: the public page (/loja) and the admin preview (/previa/loja) render THIS
 * with their own data, so what is previewed is what is published.
 * `benefits` = the lists from the catalog (sales_benefits); null = the page's own lists (the store
 * still reads the turmas).
 */
export function LojaView({
  cohorts,
  promo,
  whatsappPublished,
  benefits = null,
  preview = null,
  priceValidUntil = null,
}: {
  cohorts: CohortProduct[];
  promo: PromoBannerData | null;
  whatsappPublished: boolean;
  benefits?: StorefrontBenefits | null;
  /** Shown above everything on the preview page; null on the public page. */
  preview?: React.ReactNode;
  /** The next instant a price on this page can change by the clock (lib/catalog/price-sync.ts); null = none ahead. */
  priceValidUntil?: string | null;
}) {
  const included60d = benefits ? benefits.store60d : INCLUDED_60D;
  // A Revalida Plus: where the lines only it has begin (after the resources every option shares).
  const plusOwnFrom = (cohort: CohortProduct) =>
    benefits && cohort.secondEdition
      ? ownTailStart(benefits.store[cohort.slug] ?? [], cohorts.filter((c) => !c.secondEdition).map((c) => benefits.store[c.slug] ?? []))
      : null;
  return (
    <PriceSync validUntil={priceValidUntil}>
    <div
      className="relative min-h-screen overflow-x-clip"
      style={{ background: PAGE_RADIAL }}
    >
      {preview}
      <AnnouncementBar immediateAccess={!cohorts.some((c) => c.medhelp60?.accessScheduled)} />
      <LandingNav embedded />

      <main className="relative px-5 py-16 md:px-8 md:py-24">
        {/* Decorative atmosphere — scoped to <main> so the tilted "floor" grid
            lands behind the 60D note (above the opaque footer). All pointer-
            events-none / aria-hidden; content below paints on top of it. */}
        <LojaAtmosphere />

        <div className="relative mx-auto max-w-5xl">

          {/* Header */}
          <div className="loja-rise mb-14 text-center" style={{ animationDelay: "40ms" }}>
            <Link
              href="/revalida"
              className="mb-6 inline-flex items-center gap-1.5 text-sm text-foreground/40 transition-colors hover:text-foreground"
            >
              ← Voltar
            </Link>
            <h1
              className="text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl md:text-5xl"
              style={{ fontFamily: "var(--font-bricolage)" }}
            >
              <SiteText as="span" k="loja.title" fallback="Comece sua preparação." />
            </h1>
            <p className="mt-4 text-base text-foreground/55 sm:text-lg">
              {cohorts.length === 0 ? (
                <SiteText
                  as="span"
                  multiline
                  k="loja.subhead_closed"
                  fallback="As inscrições para a próxima turma abrem em breve."
                />
              ) : (
                <SiteText
                  as="span"
                  multiline
                  k="loja.subhead"
                  fallback="Escolha a turma da sua prova. Acesso imediato ao sistema completo."
                />
              )}
            </p>
          </div>

          {cohorts.length === 0 ? (
            /* Empty state — no turma currently for sale */
            <div
              className="loja-rise mx-auto max-w-md rounded-2xl border border-brand/20 bg-[rgba(16,9,32,0.75)] p-8 text-center shadow-lg backdrop-blur-sm"
              style={{ animationDelay: "120ms" }}
            >
              <div className="mb-3 text-3xl">🔔</div>
              <h2
                className="text-xl font-bold text-foreground"
                style={{ fontFamily: "var(--font-bricolage)" }}
              >
                <SiteText as="span" k="loja.soon.title" fallback="Inscrições abertas em breve" />
              </h2>
              <p className="mt-2 text-sm text-foreground/55">
                <SiteText
                  as="span"
                  multiline
                  k="loja.soon.body"
                  fallback="Estamos preparando a próxima turma. Volte em breve para garantir sua vaga."
                />
              </p>
            </div>
          ) : (
            <>
              {/* Launch condition — above the cards, which stay identical. */}
              {promo && (
                <div className="loja-rise mb-8 md:mb-10" style={{ animationDelay: "80ms" }}>
                  <LivePrice fallback={null}>
                    <PromoBanner promo={promo} />
                  </LivePrice>
                </div>
              )}

              {/* Cohort cards */}
              <div
                className={
                  cohorts.length === 1
                    ? "loja-rise mx-auto max-w-md"
                    : cohorts.length === 3
                      ? // Three options: one row of three on a wide screen (never two and an orphan).
                        "loja-rise grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-8 lg:grid-cols-3 lg:gap-6"
                      : // Two or four: pairs — four options read as a 2 × 2 grid of identical cards.
                        "loja-rise grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-8"
                }
                style={{ animationDelay: "120ms" }}
              >
                {cohorts.map((cohort) => (
                  <CohortCard key={cohort.slug} cohort={cohort} benefits={benefits ? (benefits.store[cohort.slug] ?? []) : null} ownFrom={plusOwnFrom(cohort)} />
                ))}
              </div>

              {/* Trust signals */}
              <div
                className="loja-rise mt-10 flex flex-col items-center gap-4 sm:flex-row sm:justify-center sm:gap-8"
                style={{ animationDelay: "240ms" }}
              >
                {/* "Acesso imediato" is not true for a MedHelp 60D bought before its opening ("Acesso
                    programado", Karina 2026-12-08): with such a card on the page the line is left out and
                    each card states its own access. */}
                {!cohorts.some((c) => c.medhelp60?.accessScheduled) && (
                  <div className="flex items-center gap-2 text-sm text-foreground/50">
                    <Check className="h-4 w-4 text-brand" />
                    <SiteText as="span" k="loja.trust.access" fallback="Acesso imediato após confirmação" />
                  </div>
                )}
                <div className="flex items-center gap-2 text-sm text-foreground/50">
                  <Check className="h-4 w-4 text-brand" />
                  <SiteText as="span" k="loja.trust.guarantee" fallback="Garantia incondicional de 7 dias" />
                </div>
                <div className="flex items-center gap-2 text-sm text-foreground/50">
                  <Lock className="h-4 w-4 text-brand" />
                  <SiteText as="span" k="loja.trust.secure" fallback="Pagamento 100% seguro · PagBank" />
                </div>
              </div>

              {/* 60D panel — same premium treatment as the cohort cards (glow +
                  gradient hairline border) so it reads as part of the offer, not a
                  footnote. Item list becomes a 3-up grid on desktop, stacked on
                  mobile. */}
              <div className="loja-rise relative mt-12" style={{ animationDelay: "340ms" }}>
                {/* Soft glow pool behind the panel */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute -inset-3 rounded-[2rem]"
                  style={{
                    background:
                      "radial-gradient(60% 60% at 50% 30%, rgba(168,96,224,0.16), transparent 70%)",
                    filter: "blur(32px)",
                  }}
                />
                {/* Gradient hairline border */}
                <div
                  className="relative rounded-[22px] p-[1.5px] shadow-[0_24px_70px_-28px_rgba(0,0,0,0.8)]"
                  style={{
                    background:
                      "linear-gradient(155deg, rgba(192,132,232,0.75) 0%, rgba(122,29,145,0.25) 46%, rgba(192,132,232,0.5) 100%)",
                  }}
                >
                  <div
                    className="relative overflow-hidden rounded-[20.5px] p-6 backdrop-blur-sm md:p-8"
                    style={{
                      background:
                        "linear-gradient(180deg, rgba(24,13,46,0.94) 0%, rgba(12,7,24,0.96) 100%)",
                    }}
                  >
                    {/* Corner light bloom */}
                    <div
                      aria-hidden
                      className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full"
                      style={{
                        background:
                          "radial-gradient(circle, rgba(192,132,232,0.20), transparent 70%)",
                      }}
                    />

                    {/* Header */}
                    <div className="relative mb-4 flex items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-brand/40 bg-brand/10 text-brand shadow-[0_0_22px_-4px_rgba(192,132,232,0.55)]">
                        <Unlock className="h-5 w-5" />
                      </span>
                      <div>
                        <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.18em] text-brand/70">
                          Fase final do sistema
                        </span>
                        <h3
                          className="text-lg font-bold leading-tight text-foreground"
                          style={{ fontFamily: "var(--font-bricolage)" }}
                        >
                          <SiteText as="span" k="loja.60d.title" fallback="MedHelp 60D — já incluso em todas as turmas" />
                        </h3>
                      </div>
                    </div>

                    <p className="relative mb-5 text-sm text-foreground/60 sm:text-base">
                      <SiteText
                        as="span"
                        multiline
                        k="loja.60d.body"
                        fallback="A fase final do sistema é liberada automaticamente 60 dias antes da sua prova. Você não precisa fazer nada — o acesso abre na hora certa."
                      />
                    </p>

                    <ul className="relative grid gap-2.5 sm:grid-cols-3">
                      {included60d.map((item, i) => (
                        <li
                          key={item}
                          className="flex items-start gap-2 rounded-xl border border-brand/15 bg-white/[0.02] p-3 text-sm text-foreground/70"
                        >
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                          <SiteText as="span" k={`loja.60d.item.${i}`} fallback={item} />
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </>
          )}

        </div>
      </main>

      <LandingFooter />
      <WhatsAppButton product="revalida" published={whatsappPublished} />
    </div>
    </PriceSync>
  );
}

/* ── Decorative atmosphere ─────────────────────────────────────────────────
   Two purely-visual layers: a soft brand pool behind the heading, and a
   perspective-tilted grid "floor" receding into the dark at the bottom of the
   content — the same grid texture as the hero's ECG plane, so /loja reads as
   part of the same world. */
function LojaAtmosphere() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {/* Top brand pool — sits behind "Comece sua preparação" */}
      <div
        className="absolute left-1/2 top-0 h-[440px] w-[860px] max-w-[140vw] -translate-x-1/2"
        style={{
          background:
            "radial-gradient(ellipse at 50% 0%, rgba(122,29,145,0.26), rgba(122,29,145,0.08) 45%, transparent 70%)",
        }}
      />
      {/* Perspective "floor" grid — lifted from the hero ECG plane, tilted to
          recede toward a horizon and masked to fade upward into the dark. */}
      <div
        className="absolute inset-x-0 bottom-0 h-[360px]"
        style={{
          backgroundImage: [
            "linear-gradient(rgba(150,110,230,0.16) 1px, transparent 1px)",
            "linear-gradient(90deg, rgba(150,110,230,0.16) 1px, transparent 1px)",
          ].join(", "),
          backgroundSize: "64px 64px, 64px 64px",
          transform: "perspective(520px) rotateX(64deg)",
          transformOrigin: "bottom center",
          maskImage: "linear-gradient(to top, black 0%, black 10%, transparent 82%)",
          WebkitMaskImage: "linear-gradient(to top, black 0%, black 10%, transparent 82%)",
        }}
      />
    </div>
  );
}

function CohortCard({ cohort, benefits, ownFrom = null }: { cohort: CohortProduct; benefits: string[] | null; ownFrom?: number | null }) {
  // Cards differ only by the cohort's real exam timing: a closer prova means less
  // study time, which is why that turma is priced lower and shows a countdown.
  // No "popular/recomendado" badges and no fake scarcity — honest information by
  // exam date, not a sales ranking. Every decorative treatment below (glow pool,
  // gradient border) is IDENTICAL per card so neither turma reads as promoted
  // over the other.
  const timing = getCohortTiming(cohort);
  // THIS card's turma only — "…antes da prova de 2027.1" on the 2027.1 card, "…de 2027.2"
  // on the 2027.2 card; never both in one card (Karina 2026-11-06, third reply).
  // A catalog product carries its own name ("Revalida Plus 2027"); the 60D line names the TURMA.
  const sixtyDay = sixtyDayNoticeLines([{ ...cohort, name: cohort.firstEdition?.name ?? cohort.name }])[0];
  // The discount seal: the campaign's own wording when the catalog gives one ("30% de desconto").
  const namedSeal = cohort.discountText ?? (cohort.discountPercent != null ? `${cohort.discountPercent}% OFF` : null);
  const plainSeal = cohort.discountText ?? (cohort.discountPercent != null ? `−${cohort.discountPercent}%` : null);
  const inst = cohort.installment ?? null;
  return (
    // h-full down the whole wrapper chain so both grid cards stay equal height
    // and their "Comprar Agora" CTAs bottom-align (via flex-1 body + mt-auto).
    <div className="relative h-full">
      {/* Twin glow pool — one soft, equal halo behind each card */}
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-4 rounded-[2rem]"
        style={{
          background:
            "radial-gradient(62% 55% at 50% 42%, rgba(168,96,224,0.22), rgba(122,29,145,0.10) 46%, transparent 72%)",
          filter: "blur(30px)",
        }}
      />

      {/* Gradient hairline border — a lit edge instead of a flat brand stroke */}
      <div
        className="relative h-full rounded-[20px] p-[1.5px] shadow-[0_24px_70px_-24px_rgba(0,0,0,0.75)]"
        style={{
          background:
            "linear-gradient(155deg, rgba(192,132,232,0.85) 0%, rgba(122,29,145,0.30) 42%, rgba(192,132,232,0.55) 100%)",
        }}
      >
        {/* Inner panel — frosted dark-purple so a hint of the glow/atmosphere
            shows through, keeping the card part of the scene. */}
        <div
          className="relative flex h-full flex-col rounded-[18.5px] backdrop-blur-sm"
          style={{
            background:
              "linear-gradient(180deg, rgba(24,13,46,0.92) 0%, rgba(12,7,24,0.94) 100%)",
          }}
        >
          <div className="px-6 py-5 border-b border-brand/20">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-widest text-brand/60">
                {/* A Revalida Plus is not one turma: its card says what it is. */}
                {cohort.secondEdition ? <SiteText as="span" k="loja.card.plus" fallback="Duas edições consecutivas" /> : cohort.productKind === "medhelp_60d" ? <SiteText as="span" k="loja.card.medhelp60" fallback="Intensivo" /> : <SiteText as="span" k="loja.card.turma" fallback="Turma" />}
              </span>
              {timing.examChip && (
                <span
                  className={
                    timing.examChip.urgent
                      ? "inline-flex shrink-0 items-center gap-1.5 rounded-full bg-brand/20 px-3 py-1 text-[11px] font-semibold text-[#f2e4ff] ring-1 ring-inset ring-brand/45"
                      : "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-foreground/45"
                  }
                >
                  <Clock className="h-3 w-3 shrink-0" />
                  {timing.examChip.text}
                </span>
              )}
            </div>
            <h2
              className="break-words text-2xl font-extrabold text-foreground"
              style={{ fontFamily: "var(--font-bricolage)" }}
            >
              {cohort.name}
            </h2>
            {cohort.tagline && <p className="mt-1.5 text-sm text-foreground/60">{cohort.tagline}</p>}
            {cohort.description && <p className="mt-1.5 text-sm text-foreground/60">{cohort.description}</p>}
            {/* Revalida Plus: the two editions contracted, by name. */}
            {cohort.secondEdition && cohort.firstEdition && (
              <p className="mt-1.5 text-sm font-medium text-foreground/70">
                {cohort.firstEdition.name} + {cohort.secondEdition.name}
              </p>
            )}
            {/* Access term: this is exam-cycle access, not lifetime — it closes on
                the day of the prova. Kept generic (no date) per product decision. */}
            <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-foreground/45">
              <CalendarClock className="h-3.5 w-3.5 shrink-0" />
              {/* The product's own access text when it has one (Revalida Plus: "Acesso contínuo até…"). */}
              {cohort.accessText ? <span>{cohort.accessText}</span> : <SiteText as="span" k="loja.card.validity" fallback="Válido até a data da prova" />}
            </p>
          </div>

          <div className="flex flex-1 flex-col gap-6 p-6">
            {/* The price is hidden for a moment while it is being brought up to date (price-sync.tsx). */}
            <LivePrice className="text-foreground">
            <div>
              {/* Named campaign (Black Friday): campaign in lilac + "50% OFF" seal, the
                  normal price struck through, then the promotional price — same block as
                  the sales page (components/landing/pricing-cta.tsx). */}
              {/* MedHelp 60D: its label is shown in every moment, also the regular one ("Investimento"). */}
              {(cohort.isOnSale || cohort.productKind === "medhelp_60d") && cohort.saleBadgeLabel ? (
                <>
                  <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span
                      className="text-sm font-semibold uppercase tracking-[0.28em]"
                      style={{ fontFamily: "var(--font-geist-mono)", color: "var(--brand-text)" }}
                    >
                      {cohort.saleBadgeLabel}
                    </span>
                    {namedSeal && (
                      <span
                        className="inline-flex items-center rounded-full px-3 py-0.5 text-sm font-bold text-foreground"
                        style={{ border: "1.5px solid var(--brand-text)" }}
                      >
                        {namedSeal}
                      </span>
                    )}
                  </div>
                  {/* The struck-through regular price — a catalog product may hide it. */}
                  {cohort.compareAtPriceLabel && (
                    <div className="mb-1 text-lg font-semibold text-foreground/45 line-through">
                      <span className="sr-only">De </span>
                      {cohort.compareAtPriceLabel}
                      <span className="sr-only"> por</span>
                    </div>
                  )}
                </>
              ) : cohort.isOnSale && (cohort.compareAtPriceLabel || plainSeal) && (
                <div className="mb-1 flex items-center gap-2.5">
                  {cohort.compareAtPriceLabel && (
                    <span className="text-lg font-medium text-foreground/40 line-through">
                      {cohort.compareAtPriceLabel}
                    </span>
                  )}
                  {plainSeal && (
                    <span className="inline-flex items-center rounded-full bg-brand px-2 py-0.5 text-[11px] font-bold text-white">
                      {plainSeal}
                    </span>
                  )}
                </div>
              )}
              {inst ? (
                // The instalment leads ("12x de R$ 196,20"), the price right below with its cents — the
                // same block as the sales page. The value is PagBank's own for this price, never price ÷ 12.
                <>
                  <div
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-extrabold tracking-tight text-foreground"
                    style={{ fontFamily: "var(--font-bricolage)" }}
                  >
                    {inst.headlineBefore && <span className="text-xl">{inst.headlineBefore}</span>}
                    <span className="text-4xl">{inst.headlineValue}</span>
                    {inst.headlineAfter && <span className="text-xl">{inst.headlineAfter}</span>}
                  </div>
                  <p className="mt-1.5 text-base font-medium text-foreground/65">{inst.below}</p>
                  {inst.total && <p className="mt-1 text-xs text-foreground/45">{inst.total}</p>}
                </>
              ) : (
                <>
              <div className="text-4xl font-extrabold tracking-tight text-foreground" style={{ fontFamily: "var(--font-bricolage)" }}>
                {cohort.priceLabel}
              </div>
              <p className="mt-1 text-sm text-foreground/45">
                <SiteText as="span" k="loja.card.installments" fallback="ou parcele em até 12x no cartão" />
              </p>
                </>
              )}
              {cohort.isOnSale && cohort.savingsLabel && !cohort.saleBadgeLabel && (
                <p className="mt-1 text-sm font-semibold text-brand">{cohort.savingsLabel}</p>
              )}
              {cohort.priceNote && <p className="mt-1 text-sm text-foreground/60">{cohort.priceNote}</p>}
              {/* The campaign's own note ("Válido até 20/01"), written in Produtos e campanhas. */}
              {cohort.isOnSale && cohort.campaignNote && (
                <p className="mt-1 text-sm text-foreground/60">{cohort.campaignNote}</p>
              )}
            </div>
            </LivePrice>

            <IncludedList sixtyDay={cohort.productKind === "medhelp_60d" ? null : sixtyDay} benefits={benefits} ownFrom={ownFrom} ownSixtyDayLines={cohort.sixtyDayLines ?? []} />

            <TrackedLink
              href={`/checkout?cohort=${cohort.slug}`}
              event="click_buy_now"
              params={{ location: "loja", turma: cohort.slug }}
              aria-label={`Comprar ${cohort.name}`}
              className="mt-auto block w-full rounded-xl bg-brand py-3.5 text-center text-base font-bold text-white shadow-md shadow-brand/30 transition-all hover:bg-brand/85 hover:-translate-y-0.5 active:scale-95"
            >
              {cohort.ctaText ? <span>{cohort.ctaText}</span> : <SiteText as="span" k="loja.card.cta" fallback="Comprar Agora" />}
            </TrackedLink>
          </div>
        </div>
      </div>
    </div>
  );
}

function IncludedList({
  sixtyDay,
  benefits,
  ownFrom = null,
  ownSixtyDayLines,
}: {
  /** null = no computed MedHelp 60D line (the MedHelp 60D card itself: its price block states its access). */
  sixtyDay: { text: string; unlocked: boolean } | null;
  benefits: string[] | null;
  /** Index of the first line only this product has (a Revalida Plus), or null: a small label goes before it. */
  ownFrom?: number | null;
  /** MedHelp 60D lines written for this product (one per cycle); empty = the line computed from the turma. */
  ownSixtyDayLines: string[];
}) {
  return (
    // The list takes the free height of the card and the MedHelp 60D line(s) sit at its foot, right
    // above the button: in a row of cards of different lengths the 60D line and the button line up,
    // and the spare room falls after the list. Cards with equal lists look exactly as before
    // (the 4px spacer + gap = the 12px the 60D line used to keep with mt-1).
    <ul className="flex flex-1 flex-col gap-2">
      {benefits
        ? benefits.flatMap((text, i) => [
            i === ownFrom ? (
              <li key="plus-own" className="mt-2 border-t border-brand/20 pt-3 text-xs font-bold uppercase tracking-widest" style={{ color: "var(--brand-text)" }}>
                <SiteText as="span" k="loja.card.plus.own" fallback="Diferenciais do Revalida Plus" />
              </li>
            ) : null,
            <li key={`${i}-${text}`} className="flex items-start gap-2 text-sm text-foreground/65">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
              <span>{text}</span>
            </li>,
          ])
        : INCLUDED.map((item) => (
            <li key={item.key} className="flex items-start gap-2 text-sm text-foreground/65">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
              <SiteText as="span" k={`loja.included.${item.key}`} fallback={item.text} />
            </li>
          ))}
      <li aria-hidden role="presentation" className="-mt-2 h-1 shrink-0" />
      {/* The product's own MedHelp 60D lines when it has them (a Revalida Plus lists its two cycles);
          otherwise the status computed for THIS card's turma, below. */}
      {ownSixtyDayLines.map((line, i) => (
        <li
          key={`${i}-${line}`}
          className={`${i === 0 ? "mt-auto" : "mt-1"} flex items-start gap-2 rounded-lg border border-brand/20 bg-brand/5 px-3 py-2 text-sm font-medium`}
          style={{ color: "var(--brand-text)" }}
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          {line}
        </li>
      ))}
      {ownSixtyDayLines.length === 0 && sixtyDay && (
        <>
      {/* MedHelp 60D status for THIS card's turma (computed, not editable): "…liberado 60 dias
          antes da prova de 2027.1" while the exam date is unconfirmed, the live countdown once
          it is. Text in the "BLACK FRIDAY" lilac (--brand-text); box and padlock unchanged. */}
      <li
        className={
          sixtyDay.unlocked
            ? "mt-auto flex items-start gap-2 rounded-lg border border-brand/30 bg-brand/10 px-3 py-2 text-sm font-semibold"
            : "mt-auto flex items-start gap-2 rounded-lg border border-brand/20 bg-brand/5 px-3 py-2 text-sm font-medium"
        }
        style={{ color: "var(--brand-text)" }}
      >
        {sixtyDay.unlocked ? (
          <Unlock className="mt-0.5 h-4 w-4 shrink-0" />
        ) : (
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
        )}
        {sixtyDay.text}
      </li>
        </>
      )}
    </ul>
  );
}
