"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "motion/react";
import { Check, Clock, Lock, Unlock, CalendarClock } from "lucide-react";
import type { CohortProduct } from "@/types/supabase";
import { getCohortTiming, sixtyDayNoticeLines } from "@/lib/cohort-timing";
import { SiteText } from "./site-text";
import { PromoBanner, type PromoBannerData } from "./promo-banner";
import { trackBuyClick, trackFreeSimulatorClick, trackTurmaSelect } from "@/lib/analytics/track";
import { ownTailStart, type StorefrontBenefits } from "@/lib/catalog/benefits-shared";
import { LivePrice } from "./price-sync";

// The generic 60D feature line states the rule ("liberado 60 dias antes"); the
// selected turma's live unlock status is shown separately below the price.
// `key` is the site_content suffix (pricing.included.<key>) — decoupled from array
// order so new lines can be inserted without shifting any existing key's binding
// (these render from fallbacks today; keeping stable keys keeps future edits safe).
const INCLUDED: { key: string; text: string }[] = [
  { key: "0", text: "Estudo por Questões" },
  { key: "1", text: "Resumos Narrativos" },
  { key: "2", text: "MedVoice" },
  { key: "3", text: "Revalida Up" },
  { key: "flashcards", text: "Flashcards" },
  { key: "4", text: "Audiocards" },
  { key: "5", text: "MedHelp 60D — liberado 60 dias antes" },
  { key: "6", text: "Acesso em celular, tablet e computador" },
  { key: "7", text: "Atualizações contínuas" },
];

export function PricingCTA({
  cohorts,
  promo = null,
  benefits = null,
}: {
  cohorts: CohortProduct[];
  /** Open launch condition, if any — shown above the card (lib/cohort-promotions). */
  promo?: PromoBannerData | null;
  /** The lists from the catalog (sales_benefits); null = this card's own list (the store still reads the turmas). */
  benefits?: StorefrontBenefits | null;
}) {
  const ref = useRef<HTMLElement>(null);
  // The choice is kept by the product's SLUG, never by its place in the list or by its id: the list
  // can grow while the page is open (products opening at the launch instant), and a Revalida Plus
  // shares the id of its first turma with that turma's own product.
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const cohort = cohorts.find((c) => c.slug === selectedSlug) ?? cohorts[0];
  // More than two options, or a Revalida Plus among them: the options become a list of rows, each
  // with its own price, instead of the row of short buttons two turmas fit in.
  const optionList = cohorts.length > 2 || cohorts.some((c) => c.secondEdition);
  const inst = cohort?.installment ?? null;
  // Date-driven copy for the selected turma; recomputed client-side each render
  // so the countdown / 60D status is always current (the page itself is ISR).
  const timing = cohort ? getCohortTiming(cohort) : null;
  // Only the SELECTED turma's 60D line — never both (Karina 2026-11-06, second reply).
  // A catalog product carries its own name ("Revalida Plus 2027"); the 60D line names the TURMA.
  const sixtyDay = cohort ? sixtyDayNoticeLines([{ ...cohort, name: cohort.firstEdition?.name ?? cohort.name }])[0] : null;
  // The discount seal: the campaign's own wording when the catalog gives one ("30% de desconto").
  const namedSeal = cohort ? (cohort.discountText ?? (cohort.discountPercent != null ? `${cohort.discountPercent}% OFF` : null)) : null;
  const plainSeal = cohort ? (cohort.discountText ?? (cohort.discountPercent != null ? `−${cohort.discountPercent}%` : null)) : null;
  const catalogLines = cohort && benefits ? (benefits.sales[cohort.slug] ?? []) : null;
  const ownSixtyDayLines = cohort?.sixtyDayLines ?? [];
  // A Revalida Plus: where the lines only it has begin (after the resources every option shares).
  const plusOwnFrom =
    cohort?.secondEdition && catalogLines && benefits
      ? ownTailStart(catalogLines, cohorts.filter((c) => !c.secondEdition).map((c) => benefits.sales[c.slug] ?? []))
      : null;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          el.classList.add("lp-cin-visible");
          obs.disconnect();
        }
      },
      { threshold: 0.1 },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // No cohorts on sale → "coming soon" instead of an empty card.
  if (cohorts.length === 0) {
    return (
      <section
        id="precos"
        className="relative overflow-hidden px-5 py-24 md:px-8 md:py-32"
        style={{ background: "var(--lp-base)", borderTop: "1px solid var(--lp-border)" }}
      >
        <div className="relative mx-auto max-w-xl text-center">
          <div
            className="mb-8 text-sm uppercase tracking-[0.25em]"
            style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg-25)" }}
          >
            <SiteText as="span" k="pricing.soon.eyebrow" fallback="Inscrições" />
          </div>
          <h2
            className="text-[clamp(2.2rem,5vw,3.5rem)] font-black leading-[1.05] tracking-[-0.03em]"
            style={{ fontFamily: "var(--font-bricolage)", color: "var(--lp-fg)" }}
          >
            <SiteText as="span" k="pricing.soon.headline" fallback="Inscrições abertas em breve" />
          </h2>
          <p className="mt-4 text-base" style={{ color: "var(--lp-fg-40)" }}>
            <SiteText as="span" multiline k="pricing.soon.body" fallback="Estamos preparando a próxima turma. Volte em breve para garantir sua vaga." />
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      ref={ref}
      id="precos"
      className="lp-cin-block relative overflow-hidden px-5 py-24 md:px-8 md:py-32"
      style={{ background: "var(--lp-base)", borderTop: "1px solid var(--lp-border)" }}
    >
      {/* Brand glow */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background: "radial-gradient(ellipse 60% 40% at 50% 100%, var(--lp-glow), transparent 60%)",
        }}
      />

      <div className="relative mx-auto max-w-xl">
        {/* Header */}
        <div className="mb-10 text-center">
          <div
            className="mb-8 text-sm uppercase tracking-[0.25em]"
            style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg-25)" }}
          >
            <SiteText as="span" k="pricing.eyebrow" fallback="Comece sua preparação" />
          </div>
          <h2
            className="text-[clamp(2.8rem,6vw,5rem)] font-black leading-[1.0] tracking-[-0.03em]"
            style={{ fontFamily: "var(--font-bricolage)", color: "var(--lp-fg)" }}
          >
            <SiteText as="span" k="pricing.headline" fallback="Escolha sua turma." />
          </h2>
          <p className="mt-4 text-base" style={{ color: "var(--lp-fg-40)" }}>
            <SiteText as="span" multiline k="pricing.subhead" fallback="O sistema é o mesmo — a turma define o seu calendário de preparação." />
          </p>
        </div>

        {promo && <LivePrice fallback={null}><PromoBanner promo={promo} stacked className="mb-6" /></LivePrice>}

        {/* Single card */}
        <div
          className="rounded-2xl p-6 md:p-8"
          style={{ border: "1px solid var(--lp-border)", background: "var(--lp-fg-05)" }}
        >
          {/* Cohort selector — only when there's a choice to make */}
          {cohorts.length > 1 && (
            <div className="mb-6">
              <div
                className="mb-3 text-[10px] uppercase tracking-[0.2em]"
                style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg-25)" }}
              >
                <SiteText as="span" k="pricing.cohortPrompt" fallback="Qual é a sua prova?" />
              </div>
              {optionList ? (
                <div role="radiogroup" aria-label="Opções de preparação" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {cohorts.map((c) => {
                    const on = c.slug === cohort.slug;
                    return (
                      <button
                        key={c.slug}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => {
                          setSelectedSlug(c.slug);
                          trackTurmaSelect(c.slug);
                        }}
                        className="flex min-h-[60px] w-full min-w-0 flex-col items-start justify-center gap-1 rounded-lg px-4 py-2.5 text-left transition-all"
                        style={
                          on
                            ? { background: "var(--brand)", border: "1px solid transparent", color: "var(--brand-fg)", boxShadow: "0 0 20px var(--lp-glow)" }
                            : { background: "var(--lp-fg-05)", border: "1px solid var(--lp-border)", color: "var(--lp-fg-55)" }
                        }
                      >
                        {/* Name and price only, so the options are the same height; what a Revalida Plus
                            is appears right below once it is chosen. */}
                        <span className="w-full min-w-0 break-words text-sm font-semibold">{c.name}</span>
                        {/* Each option's own price — hidden for the moment the prices are being brought up to date. */}
                        <LivePrice fallback={null}>
                          <span className="text-xs font-medium" style={{ opacity: on ? 0.9 : 0.8 }}>
                            {c.installment ? c.installment.headline : c.priceLabel}
                          </span>
                        </LivePrice>
                      </button>
                    );
                  })}
                </div>
              ) : (
              <div className="flex flex-wrap gap-2">
                {cohorts.map((c) => (
                  <button
                    key={c.slug}
                    onClick={() => {
                      setSelectedSlug(c.slug);
                      trackTurmaSelect(c.slug);
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold transition-all"
                    style={
                      c.slug === cohort.slug
                        ? {
                            background: "var(--brand)",
                            color: "#ffffff",
                            boxShadow: "0 0 20px var(--lp-glow)",
                          }
                        : {
                            background: "var(--lp-fg-05)",
                            border: "1px solid var(--lp-border)",
                            color: "var(--lp-fg-40)",
                          }
                    }
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              )}
            </div>
          )}

          {/* Exam countdown chip for the selected turma (urgent = brand-tinted) */}
          {timing?.examChip && (
            <div className="mb-3">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold"
                style={
                  timing.examChip.urgent
                    ? { background: "var(--lp-glow)", color: "var(--brand)" }
                    : { border: "1px solid var(--lp-border)", color: "var(--lp-fg-40)" }
                }
              >
                <Clock className="h-3 w-3" />
                {timing.examChip.text}
              </span>
            </div>
          )}

          {/* Price — animates on cohort switch. On sale: struck-through original +
              badge above the discounted price (which becomes the big number). */}
          {/* Hidden for a moment while the price is being brought up to date (price-sync.tsx). */}
          <LivePrice>
          <div className="mb-1 overflow-hidden">
            <AnimatePresence mode="wait">
              <motion.div
                key={cohort.slug}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
              >
                {cohort.isOnSale && cohort.saleBadgeLabel ? (
                  // A named campaign (Black Friday, Karina 2026-11-02): the campaign in lilac
                  // + an outlined "50% OFF" seal, then the normal price struck through in grey,
                  // then the promotional price as the big number. Ends with the window
                  // (lib/cohort-sale.ts) — the card is back to normal on its own.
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
                          className="inline-flex items-center rounded-full px-3 py-0.5 text-sm font-bold"
                          style={{
                            border: "1.5px solid var(--brand-text)",
                            color: "var(--lp-fg)",
                            boxShadow: "0 0 18px var(--lp-glow)",
                          }}
                        >
                          {namedSeal}
                        </span>
                      )}
                    </div>
                    {/* The struck-through regular price — a catalog product may hide it. */}
                    {cohort.compareAtPriceLabel && (
                      <div
                        className="mb-1 text-lg font-semibold line-through"
                        style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg-40)" }}
                      >
                        <span className="sr-only">De </span>
                        {cohort.compareAtPriceLabel}
                        <span className="sr-only"> por</span>
                      </div>
                    )}
                  </>
                ) : cohort.isOnSale && (cohort.compareAtPriceLabel || plainSeal) && (
                  <div className="mb-1.5 flex items-center gap-2.5">
                    {cohort.compareAtPriceLabel && (
                      <span
                        className="text-lg font-medium line-through"
                        style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg-25)" }}
                      >
                        {cohort.compareAtPriceLabel}
                      </span>
                    )}
                    {plainSeal && (
                      <span
                        className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold"
                        style={{ background: "var(--brand)", color: "#ffffff" }}
                      >
                        {plainSeal}
                      </span>
                    )}
                  </div>
                )}
                {/* A Revalida Plus: what it is, before the number. */}
                {cohort.secondEdition && (
                  <div className="mb-3">
                    <span
                      className="inline-flex items-center rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em]"
                      style={{ border: "1px solid var(--brand-text)", color: "var(--brand-text)" }}
                    >
                      <SiteText as="span" k="pricing.plus.label" fallback="Duas edições consecutivas" />
                    </span>
                    {/* What it is comes before what it costs: its line, then the two editions by name. */}
                    {cohort.tagline && (
                      <div className="mt-3 text-base font-semibold" style={{ color: "var(--lp-fg)" }}>{cohort.tagline}</div>
                    )}
                    {cohort.firstEdition && (
                      <div className="mt-1 text-sm font-medium" style={{ color: "var(--lp-fg-55)" }}>
                        {cohort.firstEdition.name} + {cohort.secondEdition.name}
                      </div>
                    )}
                  </div>
                )}
                {inst ? (
                  // The instalment leads ("12x de R$ 196,20"), the price sits right below, with its cents
                  // (Karina 2026-11-30 §4). The value is PagBank's own for this price — never price ÷ 12.
                  <>
                    <div
                      className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 font-bold leading-none tracking-[-0.03em]"
                      style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg)" }}
                    >
                      {/* A space of the mono face is a whole cell: pulled in (per span — word-spacing in em
                          is inherited as a fixed length) so "R$ 309,97" reads as one amount. */}
                      {inst.headlineBefore && <span className="text-xl md:text-2xl" style={{ wordSpacing: "-0.2em" }}>{inst.headlineBefore}</span>}
                      <span className="text-[clamp(2.1rem,6vw,3.5rem)]" style={{ wordSpacing: "-0.32em" }}>{inst.headlineValue}</span>
                      {inst.headlineAfter && <span className="text-xl md:text-2xl" style={{ wordSpacing: "-0.2em" }}>{inst.headlineAfter}</span>}
                    </div>
                    <div className="mt-2.5 text-base font-medium" style={{ color: "var(--lp-fg-55)" }}>{inst.below}</div>
                    {inst.total && <div className="mt-1 text-xs" style={{ color: "var(--lp-fg-40)" }}>{inst.total}</div>}
                  </>
                ) : (
                <div
                  className="text-[clamp(2.8rem,6vw,4rem)] font-bold leading-none tracking-[-0.03em]"
                  style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg)" }}
                >
                  {cohort.priceLabel}
                </div>
                )}
                {/* Catalog only: the campaign's note, the product's line and, for a Revalida Plus, its two editions. */}
                {cohort.isOnSale && cohort.campaignNote && (
                  <div className="mt-2 text-sm" style={{ color: "var(--lp-fg-55)" }}>{cohort.campaignNote}</div>
                )}
                {cohort.priceNote && (
                  <div className="mt-2 text-sm" style={{ color: "var(--lp-fg-55)" }}>{cohort.priceNote}</div>
                )}
                {cohort.description && (
                  <div className="mt-2 text-sm" style={{ color: "var(--lp-fg-55)" }}>{cohort.description}</div>
                )}
                {/* A Revalida Plus says its line above the price (with its two editions). */}
                {cohort.tagline && !cohort.secondEdition && (
                  <div className="mt-2 text-sm" style={{ color: "var(--lp-fg-55)" }}>{cohort.tagline}</div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
          </LivePrice>
          {/* The generic line only where no instalment is named above it. */}
          {!inst && (
          <div className="mb-1.5 text-xs" style={{ color: "var(--lp-fg-25)" }}>
            <SiteText as="span" k="pricing.installments" fallback="ou parcele em até 12x no cartão" />
          </div>
          )}
          {/* Access term: exam-cycle access (closes on the day of the prova), not
              lifetime. Generic wording, no date — matches the /loja card. */}
          {/* Under an instalment headline the payment lines end in a small one: a little air before this. */}
          <div className={`${inst ? "mt-4 " : ""}mb-5 flex items-center gap-1.5 text-xs font-medium`} style={{ color: "var(--lp-fg-40)" }}>
            <CalendarClock className="h-3.5 w-3.5 flex-shrink-0" />
            {cohort.accessText ? <span>{cohort.accessText}</span> : <SiteText as="span" k="pricing.validity" fallback="Válido até a data da prova" />}
          </div>

          {/* MedHelp 60D status for the SELECTED turma only — "…antes da prova de 2027.1" with
              2027.1 selected, "…de 2027.2" with 2027.2; never both together (Karina 2026-11-06).
              Text in the "BLACK FRIDAY" lilac (--brand-text); box and padlock unchanged. */}
          {/* The product's own MedHelp 60D lines when it has them (a Revalida Plus lists its two cycles). */}
          {ownSixtyDayLines.length > 0 && (
            <div className="mb-8 flex flex-col gap-3">
              {ownSixtyDayLines.map((line, i) => (
                <span
                  key={`${i}-${line}`}
                  className="inline-flex items-center gap-2 self-start rounded-lg px-3 py-1.5 text-sm font-semibold"
                  style={{ border: "1px solid color-mix(in srgb, var(--brand) 30%, transparent)", background: "var(--lp-glow)", color: "var(--brand-text)" }}
                >
                  <Lock className="h-4 w-4 shrink-0" />
                  {line}
                </span>
              ))}
            </div>
          )}
          {ownSixtyDayLines.length === 0 && sixtyDay && (
            <div className="mb-8 flex flex-col gap-3">
              <span
                className="inline-flex items-center gap-2 self-start rounded-lg px-3 py-1.5 text-sm font-semibold"
                style={{
                  border: "1px solid color-mix(in srgb, var(--brand) 30%, transparent)",
                  background: "var(--lp-glow)",
                  color: "var(--brand-text)",
                }}
              >
                {sixtyDay.unlocked ? (
                  <Unlock className="h-4 w-4 shrink-0" />
                ) : (
                  <Lock className="h-4 w-4 shrink-0" />
                )}
                {sixtyDay.text}
              </span>
            </div>
          )}

          {/* Feature list */}
          <ul className="mb-8 flex flex-col gap-2.5">
            {catalogLines
              ? catalogLines.flatMap((text, i) => [
                  i === plusOwnFrom ? (
                    <li
                      key="plus-own"
                      className="mt-2.5 border-t pt-4 text-[10px] uppercase tracking-[0.2em]"
                      style={{ fontFamily: "var(--font-geist-mono)", borderColor: "var(--lp-border)", color: "var(--brand-text)" }}
                    >
                      <SiteText as="span" k="pricing.plus.own" fallback="Diferenciais do Revalida Plus" />
                    </li>
                  ) : null,
                  <li key={`${i}-${text}`} className="flex items-start gap-2.5 text-sm" style={{ color: "var(--lp-fg-55)" }}>
                    <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" style={{ color: "var(--brand)" }} />
                    <span>{text}</span>
                  </li>,
                ])
              : INCLUDED.map((item) => (
                  <li key={item.key} className="flex items-start gap-2.5 text-sm" style={{ color: "var(--lp-fg-55)" }}>
                    <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" style={{ color: "var(--brand)" }} />
                    <SiteText as="span" k={`pricing.included.${item.key}`} fallback={item.text} />
                  </li>
                ))}
          </ul>

          {/* CTA */}
          <Link
            href={`/checkout?cohort=${cohort.slug}`}
            onClick={() => trackBuyClick("pricing", cohort.slug)}
            className="block w-full rounded-xl py-4 text-center text-base font-bold text-white transition-all hover:opacity-85 active:scale-95"
            style={{
              background: "var(--brand)",
              boxShadow: "0 0 32px var(--lp-glow)",
            }}
          >
            {cohort.ctaText ? <span>{cohort.ctaText}</span> : <SiteText as="span" k="pricing.cta" fallback="Comprar Agora →" />}
          </Link>
        </div>

        {/* Trust signals */}
        <div
          className="mt-6 flex flex-wrap items-center justify-center gap-x-8 gap-y-2 text-[11px]"
          style={{ fontFamily: "var(--font-geist-mono)", color: "var(--lp-fg-25)" }}
        >
          <SiteText as="span" k="pricing.trust1" fallback="✓ Acesso imediato" />
          <SiteText as="span" k="pricing.trust2" fallback="✓ Garantia incondicional de 7 dias" />
          <SiteText as="span" k="pricing.trust3" fallback="✓ Pagamento 100% seguro · PagBank" />
        </div>

        {/* Free-questions door — lower-commitment downsell for visitors who reach
            pricing but aren't ready to buy. Ghost styling so it never competes with
            the primary "Comprar Agora" CTA above. Relocated from the removed
            TransparencyBand; utm_medium=pricing_downsell tags this placement. */}
        <div className="mt-10 border-t pt-8 text-center" style={{ borderColor: "var(--lp-border)" }}>
          <Link
            href="/questoes-revalida?utm_source=site&utm_medium=pricing_downsell&utm_campaign=home"
            onClick={() => trackFreeSimulatorClick("pricing_downsell")}
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border px-6 py-3 text-sm font-semibold transition-all hover:-translate-y-px active:scale-95"
            style={{ borderColor: "var(--lp-border)", color: "var(--lp-fg-55)", background: "var(--lp-fg-05)" }}
          >
            <SiteText as="span" k="pricing.free_cta" fallback="Prefere testar antes? Faça 15 questões grátis →" />
          </Link>
          <p className="mt-3 text-xs" style={{ color: "var(--lp-fg-40)" }}>
            <SiteText as="span" k="pricing.free_cta_sub" fallback="Questões comentadas da 1ª etapa. As 5 primeiras sem nem pedir e-mail." />
          </p>
        </div>
      </div>
    </section>
  );
}
