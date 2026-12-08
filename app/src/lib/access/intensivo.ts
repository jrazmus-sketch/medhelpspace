// MedHelp 60D independente, Etapa 4 (Karina 2026-12-08): the PURE half of the 60D-only student's interface — what the
// product is called, what it includes, how the opening date and the exam countdown are worded, and which menu item is lit.
// No imports from the server on purpose: the home, the 60D page, the menus and the tests all read this one file, so the
// resources, their order and their addresses are written once. Every address here is inside the scope of a 60D-only
// student (lib/access/content-scope.ts): a test checks it.
//
// Texts that Karina wrote are used as she sent them ("Preparação estratégica para a reta final do Revalida INEP.",
// "Ajustar disponibilidade de estudo", the AudioCards definition). The remaining sentences are plain descriptions
// of what the product holds, for her to read in the prints.

import { MEDHELP60_NAV, MEDHELP_60D_MODULE_ID } from "@/lib/access/content-scope";

/** The product, as Karina named it. */
export const INTENSIVO_NAME = "MedHelp 60D — Intensivo de Reta Final";
export const INTENSIVO_SHORT_NAME = "MedHelp 60D";
/** Her sentence from the commercial text of 2026-12-08, also the first line of the presentation. */
export const INTENSIVO_TAGLINE = "Preparação estratégica para a reta final do Revalida INEP.";

/** The exact wording of the link that opens the availability editor inside the 60D page (Karina 2026-12-08). */
export const AVAILABILITY_LINK_LABEL = "Ajustar disponibilidade de estudo";

export type IntensivoResourceKey = "formula" | "memorecards" | "simulados" | "audiocards" | "revisao" | "cronograma";

export type IntensivoResource = {
  key: IntensivoResourceKey;
  title: string;
  /** The short line under the title (the same sub-lines the 60D page cards already use). */
  subtitle: string;
  /** What it is, in one sentence, for the waiting screen. */
  description: string;
  /** Where it opens once the intensivo is open; the schedule is an anchor inside the 60D page. */
  href: string;
};

/**
 * The six resources of the intensivo, in the order of Karina's list (Etapa 4, "Experiência durante a pré-venda" and
 * "Página do MedHelp 60D independente"). Fórmula MedHelp, MemoreCards and Simulados 100Q are the three cards the
 * regular 60D page has; AudioCards, Revisão and the strategic schedule are the ones specific to the intensivo.
 */
export const INTENSIVO_RESOURCES: readonly IntensivoResource[] = [
  {
    key: "formula",
    title: "Fórmula MedHelp",
    subtitle: "Condutas Clínicas",
    description: "Condutas clínicas em formato visual e direto, tema por tema.",
    href: "/app/formula-medhelp",
  },
  {
    key: "memorecards",
    title: "MemoreCards",
    subtitle: "Alta Fixação",
    description: "Os pontos-chave de cada tema em cartões visuais, com releitura espaçada.",
    href: "/app/memorecards",
  },
  {
    key: "simulados",
    title: "Simulados 100Q",
    subtitle: "Performance INEP",
    description: "Sete simulados completos de 100 questões, no formato e no peso da 1ª etapa.",
    href: "/app/simulados-100q",
  },
  {
    key: "audiocards",
    title: "AudioCards",
    subtitle: "Revisão em áudio",
    // Karina 2026-12-08: a complementary resource of free use, not in the schedule and with no spaced-review mechanism.
    description: "Revisão em áudio, cartão por cartão. Recurso complementar de livre utilização, fora do cronograma.",
    href: "/app/audiocards",
  },
  {
    key: "revisao",
    title: "Revisão",
    subtitle: "Revisão espaçada",
    description: "O que você escolher da Fórmula MedHelp, os MemoreCards e as questões erradas dos Simulados 100Q voltam na hora certa.",
    href: "/app/revisao",
  },
  {
    key: "cronograma",
    title: "Cronograma estratégico",
    subtitle: "Oito semanas por prioridade",
    description: "Os 60 dias antes da prova em oito semanas, com os temas mais cobrados primeiro e o seu tempo de estudo.",
    href: "#cronograma-60d",
  },
];

/** The presentation of the MedHelp 60D on the waiting screen and on the 60D page before the opening. */
export const INTENSIVO_PRESENTATION =
  "O MedHelp 60D reúne os 60 dias finais antes da prova: a Fórmula MedHelp, os MemoreCards, sete Simulados 100Q e os " +
  "AudioCards, organizados em um cronograma de oito semanas, com a Revisão espaçada para fixar o que você escolher.";

/** Access guidance for the waiting screen (Karina's list: "Orientações de acesso"). The access end is added by accessEndStatement. */
export const INTENSIVO_ACCESS_GUIDANCE: readonly string[] = [
  "Entre sempre com o e-mail e a senha que você usou na compra.",
  "Os conteúdos abrem sozinhos na data de abertura. Não é preciso fazer nada.",
];

/**
 * The line about how long the access lasts. The access ends on the exam day (or the extension the admin set); while the
 * exam date is not confirmed that day is only a guess, so it is never printed (CLAUDE.md: exam dates are an internal
 * reference until confirmed) and the line says "a data da prova".
 */
export function accessEndStatement(accessEndsOn: string | null | undefined, examConfirmed: boolean): string {
  const label = longDateBR(accessEndsOn);
  return examConfirmed && label ? `Seu acesso vai até ${label}.` : "Seu acesso vai até a data da prova.";
}

/** "24 de fevereiro de 2027" from a Brasília day key. Empty when the key is not a day. */
export function longDateBR(key: string | null | undefined): string {
  if (!key || !/^\d{4}-\d{2}-\d{2}/.test(key)) return "";
  return new Date(`${key.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
}

/** "24/02/2027" from a Brasília day key (the short form of a locked card). Empty when the key is not a day. */
export function shortDateBR(key: string | null | undefined): string {
  if (!key || !/^\d{4}-\d{2}-\d{2}/.test(key)) return "";
  return new Date(`${key.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * The opening date as the waiting screen states it. While the exam date is not officially confirmed the opening is
 * only a forecast (it moves with the exam date), so it is worded as one — it is never published as confirmed
 * (CLAUDE.md: "Exam dates and months are an internal reference"). Null when the opening is unknown.
 */
export function openingStatement(unlockKey: string | null | undefined, examConfirmed: boolean): {
  dateLabel: string;
  estimated: boolean;
  note: string;
} | null {
  const dateLabel = longDateBR(unlockKey);
  if (!dateLabel) return null;
  return {
    dateLabel,
    estimated: !examConfirmed,
    note: examConfirmed
      ? "Data de abertura definida a partir da data oficial da prova."
      : "Data estimada: a prova ainda não foi confirmada oficialmente. Quando for, a abertura passa a seguir a data oficial.",
  };
}

/**
 * Time left until the exam. Only a CONFIRMED date gives a number (Karina: "respeitando a confirmação da data oficial");
 * an unconfirmed one says so and shows no countdown.
 */
export function examCountdown(
  examKey: string | null | undefined,
  confirmed: boolean,
  daysBetween: (fromKey: string, toKey: string) => number,
  todayKey: string,
): { kind: "days"; days: number; dateLabel: string } | { kind: "unconfirmed" } | { kind: "done" } | { kind: "unknown" } {
  if (!examKey) return { kind: "unknown" };
  if (!confirmed) return { kind: "unconfirmed" };
  const days = daysBetween(todayKey, examKey.slice(0, 10));
  if (days < 0) return { kind: "done" };
  return { kind: "days", days, dateLabel: longDateBR(examKey) };
}

/**
 * Which item of the 60D-only menu is lit. Início is lit only on /app and Revisão on the Revisão (or on a content page
 * opened from it); "MedHelp 60D" stays lit on every page of the intensivo — its own page and the sections it holds
 * (Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards, the content pages) — so the student always sees where they are.
 */
export function medhelp60NavActive(key: string, pathname: string, inReview: boolean): boolean {
  const link = MEDHELP60_NAV.find((l) => l.key === key);
  if (!link) return false;
  if (key === "inicio") return pathname === "/app";
  if (key === "revisao") return pathname.startsWith("/app/revisao") || inReview;
  if (key === "dicas") return pathname.startsWith("/app/comecar");
  // medhelp60: everything else under /app that is not one of the other three or the account pages
  if (inReview) return false;
  if (pathname === "/app" || pathname.startsWith("/app/revisao") || pathname.startsWith("/app/comecar")) return false;
  if (pathname.startsWith("/app/perfil") || pathname.startsWith("/app/configuracoes") || pathname.startsWith("/app/acesso-encerrado")) return false;
  return pathname.startsWith("/app/");
}

/** What decides which resource a content page belongs to. */
export type ScopedPageFacts = { view: string | null; content_module_id: number | null; track_slug: string | null };

/**
 * Which resource's own index a content page falls back to when a "back to…" link cannot lead to its specialty hub (a 60D-only
 * student has no specialty hubs): Simulados 100Q, AudioCards, Fórmula MedHelp, else the MedHelp 60D page. Every address is in scope.
 */
export function medhelp60IndexOf(p: ScopedPageFacts): { href: string; name: string } {
  if (p.view === "simulados" && p.content_module_id === MEDHELP_60D_MODULE_ID) return { href: "/app/simulados-100q", name: "Simulados 100Q" };
  if (p.track_slug === "audiocards") return { href: "/app/audiocards", name: "AudioCards" };
  if (p.view === "formula") return { href: "/app/formula-medhelp", name: "Fórmula MedHelp" };
  return { href: "/app/medhelp-60d", name: "MedHelp 60D" };
}
