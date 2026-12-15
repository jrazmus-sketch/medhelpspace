"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { clearReviewIndication, setReviewIndication } from "@/actions/vinculos-materiais";
import { indicationPending, type QuestionIndication, type TopicIndication } from "@/lib/vinculos-materiais";

const FIELD = "min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand disabled:opacity-60";
const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-50";

/**
 * The Resumo Revisão indicates when a topic has more than one (Karina 2026-12-15): chosen for pedagogical relevance,
 * never by the order the Resumos were linked. The choice is always the person's: nothing is pre-selected for a topic
 * without an indication, and a topic without one only gets a warning (Revisão then keeps the first Resumo linked).
 */
function TopicRow({ item }: { item: TopicIndication }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [pageId, setPageId] = useState(item.indicated ? String(item.indicated.pageId) : "");
  const [justification, setJustification] = useState(item.indicated?.justification ?? "");
  const [error, setError] = useState<string | null>(null);
  const pendingWarn = indicationPending(item);
  const changed = pageId !== (item.indicated ? String(item.indicated.pageId) : "") || justification !== (item.indicated?.justification ?? "");

  const save = () => {
    setError(null);
    startTransition(async () => {
      const res = await setReviewIndication({ scope: "tema", targetId: item.topicId, pageId: Number(pageId), justification });
      if (!res.ok) {
        setError(t(`vinculos.errors.${res.error}`));
        return;
      }
      toast.success(t("vinculos.indications.saved"));
      router.refresh();
    });
  };

  return (
    <li className={`space-y-2 p-3 ${pendingWarn ? "bg-amber-500/5" : ""}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="min-w-0 break-words font-medium">{item.label}</h3>
        {pendingWarn && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/25 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            {t("vinculos.indications.pending")}
          </span>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] md:items-end">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("vinculos.indications.resumo")}</span>
          <select className={FIELD} value={pageId} onChange={(e) => setPageId(e.target.value)} disabled={pending}>
            <option value="">{t("vinculos.indications.pick")}</option>
            {item.resumos.map((r) => (
              <option key={r.pageId} value={r.pageId}>{r.title}</option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("vinculos.indications.justification")}</span>
          <textarea className={`${FIELD} min-h-11`} rows={2} maxLength={2000} value={justification} onChange={(e) => setJustification(e.target.value)} disabled={pending} />
        </label>
        <button type="button" className={btn} onClick={save} disabled={pending || !pageId || !justification.trim() || !changed}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("vinculos.indications.save")}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </li>
  );
}

function QuestionRow({ item }: { item: QuestionIndication }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const remove = () => {
    setError(null);
    startTransition(async () => {
      const res = await clearReviewIndication({ scope: "questao", targetId: item.examQuestionId, reason });
      if (!res.ok) {
        setError(t(`vinculos.errors.${res.error}`));
        return;
      }
      toast.success(t("vinculos.indications.removed"));
      router.refresh();
    });
  };

  return (
    <li className={`space-y-2 p-3 text-sm ${item.ok ? "" : "bg-amber-500/5"}`}>
      <p className="min-w-0 break-words">
        <span className="font-medium">{item.label}</span> → {item.pageTitle}
      </p>
      <p className="min-w-0 break-words text-muted-foreground">{item.justification}</p>
      {!item.ok && <p className="font-medium">{t("vinculos.indications.inconsistent")}</p>}
      {removing ? (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto_auto] md:items-end">
          <label className="block space-y-1">
            <span className="font-medium">{t("vinculos.indications.reason")}</span>
            <textarea className={`${FIELD} min-h-11`} rows={2} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} disabled={pending} />
          </label>
          <button type="button" className={btn} onClick={remove} disabled={pending || !reason.trim()}>
            {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {t("vinculos.indications.confirmRemove")}
          </button>
          <button type="button" className={btn} onClick={() => setRemoving(false)} disabled={pending}>{t("vinculos.indications.cancel")}</button>
        </div>
      ) : (
        <button type="button" className={btn} onClick={() => setRemoving(true)}>{t("vinculos.indications.remove")}</button>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </li>
  );
}

export function IndicacoesRevisao({ topics, questions }: { topics: TopicIndication[]; questions: QuestionIndication[] }) {
  const { t } = useTranslation();
  const pending = topics.filter(indicationPending).length;
  return (
    <section className="space-y-3" aria-labelledby="indicacoes-title">
      <h2 id="indicacoes-title" className="text-lg font-semibold">{t("vinculos.indications.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("vinculos.indications.intro")}</p>
      {pending > 0 && (
        <p role="status" className="flex gap-2 rounded-xl border border-amber-600/60 bg-amber-500/15 p-3 text-sm font-medium">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{t("vinculos.indications.pendingBanner", { count: pending })}</span>
        </p>
      )}
      {topics.length === 0 ? (
        <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">{t("vinculos.indications.noTopics")}</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {topics.map((x) => <TopicRow key={x.topicId} item={x} />)}
        </ul>
      )}
      <h3 className="font-semibold">{t("vinculos.indications.questionsTitle")}</h3>
      {questions.length === 0 ? (
        <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">{t("vinculos.indications.noQuestions")}</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {questions.map((x) => <QuestionRow key={x.examQuestionId} item={x} />)}
        </ul>
      )}
    </section>
  );
}
