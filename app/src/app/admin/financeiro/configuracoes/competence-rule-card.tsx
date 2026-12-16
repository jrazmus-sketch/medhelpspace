"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { setCompetenceRule } from "@/actions/financeiro-receitas";
import { formatDateTimeBR } from "@/lib/br-date";
import type { SettingView } from "@/lib/financeiro/view-types";
import { COMPETENCE_RULES, readCompetenceRule } from "@/lib/financeiro/view-types-etapa23";
import { BTN_PRIMARY, ErrorAlert, FIELD, FormField, Spinner, errorText } from "../_components/ui";

/**
 * The revenue-recognition rule confirmed with the accountant (plan v3 items 4 and 21). Until it is recorded here the
 * platform suggests no competence at all: the rule is never presumed. The note says who confirmed it and when.
 */
export function CompetenceRuleCard({ setting }: { setting: SettingView | undefined }) {
  const { t } = useTranslation();
  const router = useRouter();
  const current = readCompetenceRule(setting?.value);
  const [rule, setRule] = useState<string>(current ?? "");
  const [note, setNote] = useState(setting?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (note.trim().length < 3) return setError(errorText(t, "reason_required"));
    setBusy(true);
    setError(null);
    try {
      const res = await setCompetenceRule(rule || null, note.trim());
      if (!res.ok) return setError(errorText(t, res.error));
      toast.success(t("financeiro.competenceRule.saved"));
      router.refresh();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="fin-set-competenceRule" className="space-y-4 rounded-xl border border-border bg-surface-1 p-4 sm:p-5 xl:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="fin-set-competenceRule" className="text-base font-semibold text-foreground">
            {t("financeiro.competenceRule.title")}
          </h2>
          <p className="max-w-3xl text-sm text-muted-foreground">{t("financeiro.competenceRule.hint")}</p>
        </div>
        {current ? (
          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300">
            {t(`financeiro.competenceRule.option.${current}`)}
          </span>
        ) : (
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900/30 dark:text-amber-300">
            {t("financeiro.competenceRule.awaiting")}
          </span>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {setting ? t("financeiro.settings.lastChange", { name: setting.updatedByName, date: formatDateTimeBR(setting.updatedAt) }) : t("financeiro.settings.neverSet")}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("financeiro.competenceRule.ruleLabel")} required>
          <select className={FIELD} value={rule} onChange={(e) => setRule(e.target.value)} disabled={busy}>
            <option value="">{t("financeiro.competenceRule.option.none")}</option>
            {COMPETENCE_RULES.map((r) => (
              <option key={r} value={r}>
                {t(`financeiro.competenceRule.option.${r}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("financeiro.competenceRule.noteLabel")} required hint={t("financeiro.competenceRule.noteHint")}>
          <input className={FIELD} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} disabled={busy} placeholder={t("financeiro.competenceRule.notePlaceholder")} />
        </FormField>
      </div>

      {error && <ErrorAlert>{error}</ErrorAlert>}
      <button type="button" className={BTN_PRIMARY} onClick={save} disabled={busy}>
        {busy && <Spinner />}
        {t("common.save")}
      </button>
    </section>
  );
}
