"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Loader2 } from "lucide-react";
import { RESOURCES, STATUSES, buildQuery, defaultSituacao, type Resource, type SituacaoFiltro, type VinculoFilters } from "@/lib/vinculos-materiais";

export type SpecialtyOption = { id: number; name: string };
export type TopicOption = { id: number; name: string; specialtyId: number };

const CONTROL = "min-h-11 w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand disabled:opacity-60";

/** The filters are the URL: a change navigates, and the server filters (nothing is filtered in the browser). */
export function FiltrosVinculos({ filters, specialties, topics }: { filters: VinculoFilters; specialties: SpecialtyOption[]; topics: TopicOption[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const go = (changes: Partial<VinculoFilters>) => {
    const next: VinculoFilters = { ...filters, ...changes, pg: 1, historico: filters.historico };
    // someone who has not chosen a situation keeps the default of the new filter (a chosen topic shows everything linked to it)
    if ("tema" in changes && filters.situacao === defaultSituacao(filters.tema)) next.situacao = defaultSituacao(next.tema);
    startTransition(() => router.push(`/admin/vinculos${buildQuery(next)}`));
  };

  const scopedTopics = filters.especialidade != null ? topics.filter((x) => x.specialtyId === filters.especialidade) : [];
  const isDefault =
    filters.recurso == null && filters.especialidade == null && filters.tema == null && filters.importacao == null && filters.situacao === "nao_vinculados";

  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface-1 p-3 sm:p-4" aria-label={t("vinculos.filters.title")}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-sm font-medium">
          <span>{t("vinculos.filters.resource")}</span>
          <select className={CONTROL} value={filters.recurso ?? ""} onChange={(e) => go({ recurso: (e.target.value || null) as Resource | null })}>
            <option value="">{t("vinculos.filters.allResources")}</option>
            {RESOURCES.map((r) => (
              <option key={r} value={r}>{t(`vinculos.resources.${r}`)}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm font-medium">
          <span>{t("vinculos.filters.specialty")}</span>
          <select
            className={CONTROL}
            value={filters.especialidade ?? ""}
            onChange={(e) => go({ especialidade: e.target.value ? Number(e.target.value) : null, tema: null })}
          >
            <option value="">{t("vinculos.filters.allSpecialties")}</option>
            {specialties.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm font-medium">
          <span>{t("vinculos.filters.topic")}</span>
          <select
            className={CONTROL}
            value={filters.tema ?? ""}
            disabled={filters.especialidade == null}
            onChange={(e) => go({ tema: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">{filters.especialidade == null ? t("vinculos.filters.pickSpecialtyFirst") : t("vinculos.filters.allTopics")}</option>
            {scopedTopics.map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm font-medium">
          <span>{t("vinculos.filters.situation")}</span>
          <select className={CONTROL} value={filters.situacao} onChange={(e) => go({ situacao: e.target.value as SituacaoFiltro })}>
            <option value="nao_vinculados">{t("vinculos.filters.situationAttention")}</option>
            <option value="todos">{t("vinculos.filters.situationAll")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{t(`vinculos.status.${s}`)}</option>
            ))}
          </select>
        </label>
      </div>

      {filters.importacao != null && (
        <p className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-2 text-sm">
          <span className="min-w-0 break-words">{t("vinculos.filters.importFilter", { id: filters.importacao })}</span>
          <Link
            href={`/admin/vinculos${buildQuery(filters, { importacao: null, pg: 1 })}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 font-medium hover:bg-accent"
          >
            {t("vinculos.filters.clearImport")}
          </Link>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {!isDefault && (
          <Link href="/admin/vinculos" className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-medium hover:bg-accent">
            {t("vinculos.filters.clear")}
          </Link>
        )}
        {pending && <Loader2 className="h-5 w-5 animate-spin" aria-label={t("common.loading")} />}
      </div>
    </section>
  );
}
