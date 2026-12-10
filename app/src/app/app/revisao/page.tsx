import Link from "next/link";
import { ArrowRight, Layers, CalendarCheck, RotateCcw, ClipboardList, Target, Brain } from "lucide-react";
import { getReviewCounts, getWeakAreaForReview, getMemorecardRereadDue, getFormulaRereadDue } from "@/lib/review/queries";
import { FormulaRereadList } from "./formula-reread-list";
import { Coachmark } from "@/components/onboarding/coachmark";
import { getAuthUser } from "@/lib/viewer";
import { requireMemberArea } from "@/lib/membership-gate";
import { getAccessScope } from "@/lib/access/viewer-access";
import { get60dAccess } from "@/lib/medhelp-60d";
import { FLASHCARD_RATINGS, RATING_META } from "@/lib/review/flashcard-anki";

export const metadata = { title: "Revisão" };

export default async function RevisaoHubPage() {
  await requireMemberArea();
  // A 60D-only student's Revisão holds only what their scope allows (the counters and lists below filter by it).
  const only60d = (await getAccessScope()) === "medhelp60";
  const user = await getAuthUser();
  // Before the MedHelp 60D opens for the viewer, the tip explains only what the turma can use (Karina 2026-12-09).
  const d60Closed = !(await get60dAccess()).unlocked;

  const [counts, weakArea, rereadDecks, formulaRereads] = user
    ? await Promise.all([
        getReviewCounts(user.id),
        getWeakAreaForReview(user.id),
        getMemorecardRereadDue(user.id),
        getFormulaRereadDue(user.id),
      ])
    : [
        { dueTotal: 0, dueFlashcards: 0, dueQuiz: 0, wrongTotal: 0 },
        { count: 0, names: [], specialtyIds: [] },
        [],
        [],
      ];
  const due = counts.dueTotal;
  const estMin = Math.max(1, Math.min(30, Math.ceil(due * 0.5)));

  const breakdown = [
    counts.dueQuiz > 0 ? `${counts.dueQuiz} ${counts.dueQuiz === 1 ? "questão" : "questões"}` : null,
    counts.dueFlashcards > 0 ? `${counts.dueFlashcards} flashcards` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mx-auto max-w-3xl px-[10px] sm:px-6 pt-7 pb-16">
      <header className="mb-6">
        <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
          Revisão
        </p>
        <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
          Mantenha o que já estudou fresco
        </h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          A revisão usa repetição espaçada: cada item volta no momento certo para fixar na memória.
          Quanto mais você acerta, mais espaçado ele fica.
        </p>
      </header>

      <Coachmark coachKey="revisao" d60Closed={d60Closed} />

      {due > 0 ? (
        <Link
          href="/app/revisao/sessao"
          className="group block rounded-2xl bg-brand p-6 text-brand-fg transition-opacity hover:opacity-95"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest opacity-80">
                <CalendarCheck className="h-3.5 w-3.5" />
                Revisar hoje
              </div>
              <div className="mt-2 text-3xl font-black tabular-nums">
                {due} <span className="text-lg font-medium opacity-80">{due === 1 ? "item" : "itens"}</span>
              </div>
              <div className="mt-1 text-sm opacity-80">
                {breakdown ? `${breakdown} · ` : ""}~{estMin} min
              </div>
            </div>
            <ArrowRight className="h-6 w-6 shrink-0 transition-transform group-hover:translate-x-1" />
          </div>
        </Link>
      ) : (
        <div className="rounded-2xl border border-border bg-surface-1 p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-surface-2">
            <CalendarCheck className="h-6 w-6 text-brand" />
          </div>
          <p className="mt-3 font-semibold text-foreground">Nada para revisar hoje</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {only60d
              ? "Você está em dia. As páginas da Fórmula MedHelp que você marcar para revisar, os MemoreCards que concluir e as questões erradas dos Simulados 100Q que selecionar voltam aqui na hora certa."
              : "Você está em dia. Resolva questões e flashcards — eles voltam aqui para revisão na hora certa."}
          </p>
          <Link
            href={only60d ? "/app/medhelp-60d" : "/app/estudo-por-questoes"}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand"
          >
            <ClipboardList className="h-4 w-4" />
            {only60d ? "Ir para o MedHelp 60D" : "Estudar questões"}
          </Link>
        </div>
      )}

      {/* Other modes */}
      {counts.wrongTotal > 0 && (
        <Link
          href="/app/revisao/sessao?mode=wrong"
          className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-1 p-4 transition-colors hover:border-brand/40"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-2 text-brand">
              <RotateCcw className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-semibold text-foreground">Só as que errei</p>
              <p className="text-xs text-muted-foreground">
                {counts.wrongTotal} {counts.wrongTotal === 1 ? "item" : "itens"} para recuperar
              </p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Link>
      )}

      {weakArea.count > 0 && (
        <Link
          href="/app/revisao/sessao?mode=weak"
          className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-1 p-4 transition-colors hover:border-brand/40"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-2 text-brand">
              <Target className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">Pontos fracos</p>
              <p className="truncate text-xs text-muted-foreground">
                {weakArea.names.length > 0 ? weakArea.names.join(" · ") : "Suas especialidades mais fracas"}
              </p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Link>
      )}

      {rereadDecks.length > 0 && (
        <div className="mt-3 rounded-xl border border-border bg-surface-1 p-4">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-2 text-brand">
              <Brain className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-semibold text-foreground">Reler memorecards</p>
              <p className="text-xs text-muted-foreground">
                {rereadDecks.length} {rereadDecks.length === 1 ? "conjunto" : "conjuntos"} para revisitar
              </p>
            </div>
          </div>
          {/* In the order "Próxima revisão" follows (lib/review/review-mode.ts). Each link opens the theme in
              review mode: "Concluir revisão" on its last card, never "Próximo tema". */}
          <div className="mt-3 flex flex-col divide-y divide-border">
            {rereadDecks.slice(0, 5).map((d) => (
              <RereadLink key={d.pageId} href={d.href} title={d.title} />
            ))}
          </div>
          {rereadDecks.length > 5 && (
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center text-sm font-medium text-brand underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
                <span className="group-open:hidden">Ver todos ({rereadDecks.length})</span>
                <span className="hidden group-open:inline">Mostrar menos</span>
              </summary>
              <div className="flex flex-col divide-y divide-border border-t border-border">
                {rereadDecks.slice(5).map((d) => (
                  <RereadLink key={d.pageId} href={d.href} title={d.title} />
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* Fórmula MedHelp pages the student chose to review ("Quero revisar", Karina 2026-11-19). */}
      <FormulaRereadList items={formulaRereads} />

      {/* How it works */}
      <div className="mt-8 rounded-xl border border-border bg-surface-1 p-5">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          Como funciona
        </p>
        <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
          <li className="flex gap-2">
            <span className="text-brand">•</span> Acertou → o item demora mais para voltar.
          </li>
          <li className="flex gap-2">
            <span className="text-brand">•</span> Errou → ele volta já no dia seguinte (e entra em
            “só as que errei”).
          </li>
          {!only60d && (
          <li className="flex gap-2">
            <span className="text-brand">•</span>
            <span>
              Nos flashcards, você escolhe um dos quatro botões, e acima de cada um aparece quando o
              cartão volta. Só De novo conta como erro:
              <span className="mt-1.5 block space-y-1">
                {FLASHCARD_RATINGS.map((r) => (
                  <span key={r} className="block">
                    <strong className="font-semibold text-foreground">{RATING_META[r].label}:</strong>{" "}
                    {RATING_META[r].meaning}
                  </span>
                ))}
              </span>
            </span>
          </li>
          )}
          <li className="flex gap-2">
            <span className="text-brand">•</span>{" "}
            {only60d
              ? "Só aparecem aqui os itens do MedHelp 60D que você escolheu revisar ou que já concluiu."
              : "Só aparecem aqui questões e flashcards que você já estudou."}
          </li>
        </ul>
      </div>

      {!only60d && (
      <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Layers className="h-3.5 w-3.5" />
        Questões e flashcards são intercalados na sessão para fixar melhor.
      </p>
      )}
    </div>
  );
}

function RereadLink({ href, title }: { href: string; title: string }) {
  return (
    <Link
      href={href}
      className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm text-foreground transition-colors hover:text-brand"
    >
      <span className="truncate">{title}</span>
      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </Link>
  );
}
