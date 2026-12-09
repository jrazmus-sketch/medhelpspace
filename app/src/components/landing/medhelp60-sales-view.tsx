import Link from "next/link";
import { CalendarClock, Check, Lock, ShieldCheck, Unlock } from "lucide-react";
import { AnnouncementBar } from "@/components/landing/announcement-bar";
import { LandingNav } from "@/components/landing/landing-nav";
import { LandingFooter } from "@/components/landing/landing-footer";
import { WhatsAppButton } from "@/components/marketing/whatsapp-button";
import { SiteText } from "@/components/landing/site-text";
import { LivePrice, PriceSync } from "@/components/landing/price-sync";
import { formatBrDate } from "@/lib/catalog/medhelp60-sales";
import { medhelp60PriceLines } from "@/lib/catalog/medhelp60-moment";
import type { CohortProduct } from "@/types/supabase";

// MedHelp 60D independente — its own sales page (Karina 2026-12-08, Etapa 4 §4). The public page
// (/medhelp-60d) and the admin preview (/previa/medhelp-60d) render THIS with their own data, so what is
// previewed is what is published. It presents ONLY the intensive (never the full preparation or the
// two-edition product). The price block is the product's own moment wording (lib/catalog/medhelp60-moment.ts: pre-sale /
// launch / regular, editable per product), so it can never disagree with the store and the checkout. Every
// other text is a site text (inline-editable, drafts in the preview). The layout follows her concept
// ("A contagem regressiva começou."). The hero header is the single "PREPARAÇÃO INTENSIVA" in every moment, with no
// mention of the edital (Karina 2026-12-09: the edital still gates the launch internally, but the commercial text never
// names it). Her final wording of 2026-12-09 (§3.2, §3.4, §3.5, §4) is in the fallbacks below, word for word; the price
// block shows, in this order: the moment's label, the price "à vista", the instalment, the total, the access, the release
// date (only once official), the end of the special condition and "Após a campanha: …" — every number from the loader.

const PAGE_RADIAL =
  "radial-gradient(ellipse 150% 100% at 50% -8%, #160a34 0%, #0b0620 44%, #030109 100%)";

const RESOURCES = [
  { key: "formula", name: "Fórmula MedHelp", desc: "Condutas clínicas, decisões estratégicas e pontos-chave para a prova." },
  { key: "memorecards", name: "MemoreCards", desc: "Revisão visual de alta fixação dos conteúdos essenciais." },
  { key: "simulados", name: "Simulados 100Q", desc: "7 simulados completos, totalizando 700 questões para treinamento de desempenho." },
  { key: "audiocards", name: "AudioCards", desc: "Flashcards em áudio para memorização e revisão onde estiver." },
  { key: "revisao", name: "Revisão espaçada", desc: "Memorização inteligente com revisões programadas dos conteúdos elegíveis." },
  { key: "cronograma", name: "Cronograma estratégico", desc: "Oito semanas de revisão direcionada, organizadas por prioridade de cobrança no Revalida." },
] as const;

export function Medhelp60SalesView({
  products,
  whatsappPublished,
  preview,
  priceValidUntil,
}: {
  /** The MedHelp 60D products on sale (one per edition); the page is not rendered without one. */
  products: CohortProduct[];
  whatsappPublished: boolean;
  /** The admin preview bar; null on the public page. */
  preview?: React.ReactNode;
  /** The next instant a price on this page can change by the clock; null = none ahead. */
  priceValidUntil?: string | null;
}) {
  // "Acesso programado" while any offered edition still waits for its opening: the page never announces
  // immediate access to a buyer who would wait (also after an exam postponement).
  const scheduled = products.some((p) => p.medhelp60?.accessScheduled !== false);
  return (
    <PriceSync validUntil={priceValidUntil ?? null}>
      <div className="relative min-h-screen overflow-x-clip" style={{ background: PAGE_RADIAL }}>
        {preview}
        <AnnouncementBar immediateAccess={!scheduled} />
        <LandingNav embedded />

        <main className="relative px-5 py-14 md:px-8 md:py-20">
          <div className="relative mx-auto max-w-5xl">
            {/* ── Hero ── */}
            <header className="mx-auto max-w-3xl text-center">
              <p
                className="text-sm font-semibold uppercase tracking-[0.22em]"
                style={{ fontFamily: "var(--font-geist-mono)", color: "var(--brand-text)" }}
              >
                {/* One header in all three moments, no mention of the edital (Karina 2026-12-09). */}
                <SiteText as="span" k="m60v.hero.eyebrow" fallback="PREPARAÇÃO INTENSIVA" />
              </p>
              <h1
                className="mt-4 text-4xl font-black tracking-tight text-foreground sm:text-5xl md:text-6xl"
                style={{ fontFamily: "var(--font-bricolage)" }}
              >
                <SiteText as="span" k="m60v.hero.title" fallback="MedHelp 60D" />
              </h1>
              <p className="mt-4 text-xl font-semibold text-foreground sm:text-2xl">
                <SiteText as="span" k="m60v.hero.headline" fallback="A contagem regressiva começou." />
              </p>
              <p className="mx-auto mt-3 max-w-xl text-base text-foreground/70 sm:text-lg">
                <SiteText as="span" multiline k="m60v.hero.body" fallback="Preparação estratégica para a reta final do Revalida INEP." />
              </p>
            </header>

            {/* ── Price, one card per edition on sale ── */}
            <section aria-label="Condições" className={products.length > 1 ? "mt-12 grid gap-6 md:grid-cols-2" : "mx-auto mt-12 max-w-xl"}>
              {products.map((p) => (
                <PriceCard key={p.slug} product={p} />
              ))}
            </section>

            {/* ── What is included ── */}
            <section className="mt-20" aria-labelledby="m60v-incluso">
              <h2
                id="m60v-incluso"
                className="text-center text-2xl font-extrabold text-foreground sm:text-3xl"
                style={{ fontFamily: "var(--font-bricolage)" }}
              >
                <SiteText as="span" k="m60v.included.title" fallback="O que está incluído" />
              </h2>
              <p className="mx-auto mt-3 max-w-2xl text-center text-base text-foreground/70">
                <SiteText
                  as="span"
                  multiline
                  k="m60v.included.body"
                  fallback="Uma metodologia integrada para revisar, fixar e treinar nos últimos 60 dias antes da prova."
                />
              </p>
              <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {RESOURCES.map((r) => (
                  <li key={r.key} className="rounded-2xl border border-brand/20 bg-white/[0.03] p-5">
                    <p className="flex items-center gap-2 text-base font-bold text-foreground">
                      <Check className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                      <SiteText as="span" k={`m60v.item.${r.key}.name`} fallback={r.name} />
                    </p>
                    <p className="mt-2 text-sm text-foreground/70">
                      <SiteText as="span" k={`m60v.item.${r.key}.desc`} fallback={r.desc} />
                    </p>
                  </li>
                ))}
              </ul>
            </section>

            {/* ── How access works ── */}
            <section className="mt-20" aria-labelledby="m60v-acesso">
              <h2
                id="m60v-acesso"
                className="text-center text-2xl font-extrabold text-foreground sm:text-3xl"
                style={{ fontFamily: "var(--font-bricolage)" }}
              >
                <SiteText as="span" k="m60v.access.title" fallback="Como funciona o acesso" />
              </h2>
              <ol className="mx-auto mt-8 grid max-w-4xl gap-4 md:grid-cols-3">
                <Step n={1}>
                  <SiteText as="span" k="m60v.access.step1" fallback="Você conclui a compra com Pix ou cartão de crédito." />
                </Step>
                <Step n={2}>
                  {scheduled ? (
                    <SiteText
                      as="span"
                      k="m60v.access.step2.presale"
                      fallback="O acesso é programado: o MedHelp 60D é liberado automaticamente 60 dias antes da prova."
                    />
                  ) : (
                    <SiteText as="span" k="m60v.access.step2.open" fallback="O acesso é imediato após a confirmação do pagamento." />
                  )}
                </Step>
                <Step n={3}>
                  <SiteText
                    as="span"
                    k="m60v.access.step3"
                    fallback="Revise, fixe os conhecimentos essenciais e treine com todos os recursos do intensivo até o dia da prova."
                  />
                </Step>
              </ol>
            </section>

            {/* ── Closing call ── */}
            <section className="mt-20 text-center" aria-labelledby="m60v-fechamento">
              <h2
                id="m60v-fechamento"
                className="text-3xl font-black tracking-tight sm:text-4xl"
                style={{ fontFamily: "var(--font-bricolage)", color: "var(--brand-text)" }}
              >
                <SiteText as="span" k="m60v.closing.title" fallback="Revise. Fixe. Treine." />
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-base text-foreground/70 sm:text-lg">
                <SiteText
                  as="span"
                  multiline
                  k="m60v.closing.body"
                  fallback="Transforme os últimos dias de preparação em estudo estratégico e direcionado."
                />
              </p>
              <div className="mt-6 flex flex-col items-center gap-3">
                {products.map((p) => (
                  <BuyButton key={p.slug} product={p} withEdition={products.length > 1} />
                ))}
              </div>
            </section>
          </div>
        </main>

        <LandingFooter />
        {/* Fades out while it would cover the price card (Karina 2026-12-09: it hid "Acesso imediato" on phones). */}
        <WhatsAppButton product="revalida" published={whatsappPublished} avoidSelector="[data-wa-avoid]" />
      </div>
    </PriceSync>
  );
}

function PriceCard({ product: p }: { product: CohortProduct }) {
  const scheduled = p.medhelp60?.accessScheduled !== false;
  const edition = p.firstEdition?.name ?? p.name;
  // The opening date is published only once the exam date is official: before that, "60 dias antes da prova".
  const opening = scheduled && p.dateConfirmed ? formatBrDate(p.unlock60dDate) : null;
  // Her §4 lines, every number from the product's price in force and PagBank's answer for it.
  const lines = medhelp60PriceLines({ priceCents: p.priceCents, installment: p.installment ?? null });
  return (
    <div
      data-wa-avoid
      className="relative rounded-[20px] p-px"
      style={{
        background:
          "linear-gradient(155deg, rgba(192,132,232,0.85) 0%, rgba(122,29,145,0.30) 42%, rgba(192,132,232,0.55) 100%)",
      }}
    >
      <div
        className="flex h-full flex-col rounded-[18.5px] p-6 text-center sm:p-8"
        style={{ background: "linear-gradient(180deg, rgba(24,13,46,0.94) 0%, rgba(12,7,24,0.96) 100%)" }}
      >
        <p className="text-sm font-medium text-foreground/70">
          <SiteText as="span" k="m60v.card.edition" fallback="Edição" /> {edition}
        </p>
        <LivePrice className="text-foreground">
          <div className="mt-5">
            {p.saleBadgeLabel && (
              <p className="text-base font-medium text-foreground/75" style={{ color: "var(--brand-text)" }}>
                {p.saleBadgeLabel}
              </p>
            )}
            <p
              className="mt-2 flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 font-black tracking-tight"
              style={{ fontFamily: "var(--font-bricolage)", color: "var(--brand-text)" }}
            >
              <span className="whitespace-nowrap text-4xl min-[400px]:text-5xl sm:text-6xl">{lines.cashValue}</span>{" "}
              <span className="text-xl sm:text-2xl">{lines.cashSuffix}</span>
            </p>
            {lines.card ? (
              <>
                <p className="mt-3 text-lg text-foreground">{lines.card}</p>
                {lines.total && <p className="mt-1 text-base text-foreground/70">{lines.total}</p>}
              </>
            ) : (
              <p className="mt-3 text-base text-foreground/70">
                <SiteText as="span" k="m60v.card.installments" fallback="ou parcele em até 12x no cartão" />
              </p>
            )}
          </div>
        </LivePrice>

        <div className="mt-6 border-t border-brand/20 pt-5 text-left">
          <p className="flex items-center gap-2 text-lg font-bold text-foreground">
            {scheduled ? <Lock className="h-5 w-5 shrink-0 text-brand" aria-hidden /> : <Unlock className="h-5 w-5 shrink-0 text-brand" aria-hidden />}
            {p.accessText}
          </p>
          {opening && (
            <p className="mt-2 flex items-center gap-2 text-base text-foreground/80">
              <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
              <span>
                <SiteText as="span" k="m60v.card.opening" fallback="Liberação em" /> {opening}.
              </span>
            </p>
          )}
          {p.priceNote && <p className="mt-2 text-base text-foreground/70">{p.priceNote}</p>}
        </div>

        <div className="mt-auto pt-7">
          <BuyButton product={p} />
          <p className="mt-4 flex items-center justify-center gap-2 text-sm text-foreground/60">
            <ShieldCheck className="h-4 w-4 shrink-0 text-brand" aria-hidden />
            <SiteText as="span" k="loja.trust.guarantee" fallback="Garantia incondicional de 7 dias" />
          </p>
          <p className="mt-1 text-sm text-foreground/60">
            <SiteText as="span" k="loja.trust.secure" fallback="Pagamento 100% seguro · PagBank" />
          </p>
        </div>
      </div>
    </div>
  );
}

function BuyButton({ product: p, withEdition = false }: { product: CohortProduct; withEdition?: boolean }) {
  return (
    <Link
      href={`/checkout?cohort=${encodeURIComponent(p.slug)}`}
      className="inline-flex min-h-12 w-full max-w-sm items-center justify-center rounded-xl bg-brand px-6 text-base font-bold text-white transition-opacity hover:opacity-90"
    >
      {p.ctaText?.trim() || "Comprar agora"}
      {withEdition && p.firstEdition?.name ? ` — ${p.firstEdition.name}` : ""}
    </Link>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3 rounded-2xl border border-brand/20 bg-white/[0.03] p-5 text-left text-base text-foreground/80">
      <span
        aria-hidden
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-brand/50 text-sm font-bold"
        style={{ color: "var(--brand-text)", fontFamily: "var(--font-geist-mono)" }}
      >
        {n}
      </span>
      <span>{children}</span>
    </li>
  );
}
