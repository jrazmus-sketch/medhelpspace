"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { saveCategory } from "@/actions/financeiro";
import type { CategoryOption } from "@/lib/financeiro/view-types";
import { BTN_PRIMARY, BTN_SECONDARY, ErrorAlert, FIELD, FormField, ModalShell, Spinner, errorText } from "../_components/ui";

/**
 * The expense categories (plan v3 item 7: an initial list, editable). A category is never deleted: it is switched
 * off, and then it is no longer offered on a new expense but stays on the ones that already use it.
 */
export function CategoriesDialog({
  categories,
  onClose,
  onChanged,
}: {
  categories: CategoryOption[];
  onClose: () => void;
  /** Called after every successful change, so the page reloads the list. */
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [newName, setNewName] = useState("");
  const [busyId, setBusyId] = useState<number | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(id: number | "new", call: () => ReturnType<typeof saveCategory>, after?: () => void) {
    setBusyId(id);
    setError(null);
    try {
      const res = await call();
      if (!res.ok) {
        setError(errorText(t, res.error));
        return;
      }
      after?.();
      onChanged();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusyId(null);
    }
  }

  const rename = (c: CategoryOption) =>
    run(
      c.id,
      () => saveCategory({ id: c.id, name: (drafts[c.id] ?? c.name).trim(), active: c.active }),
      () => setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => Number(k) !== c.id))),
    );
  const toggle = (c: CategoryOption) => run(c.id, () => saveCategory({ id: c.id, name: c.name, active: !c.active }));
  const add = () =>
    run("new", () => saveCategory({ name: newName.trim() }), () => setNewName(""));

  const busy = busyId != null;
  return (
    <ModalShell
      title={t("financeiro.categories.title")}
      onClose={onClose}
      busy={busy}
      size="xl"
      footer={
        <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
          {t("common.close")}
        </button>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.categories.hint")}</p>
      {error && <ErrorAlert>{error}</ErrorAlert>}

      <ul className="space-y-2">
        {categories.map((c) => {
          const draft = drafts[c.id] ?? c.name;
          const changed = draft.trim() !== c.name;
          return (
            <li key={c.id} className="flex flex-col gap-2 rounded-lg border border-border bg-surface-1 p-3 sm:flex-row sm:items-center">
              <input
                className={`${FIELD} sm:flex-1 ${c.active ? "" : "text-muted-foreground"}`}
                value={draft}
                maxLength={120}
                aria-label={t("financeiro.categories.nameOf", { name: c.name })}
                onChange={(e) => setDrafts((d) => ({ ...d, [c.id]: e.target.value }))}
                disabled={busy}
              />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={BTN_SECONDARY} onClick={() => rename(c)} disabled={busy || !changed || !draft.trim()}>
                  {busyId === c.id && <Spinner />}
                  {t("common.save")}
                </button>
                <button type="button" className={BTN_SECONDARY} onClick={() => toggle(c)} disabled={busy}>
                  {c.active ? t("financeiro.categories.deactivate") : t("financeiro.categories.activate")}
                </button>
                <span className={`text-xs ${c.active ? "text-emerald-800 dark:text-emerald-300" : "text-muted-foreground"}`}>
                  {c.active ? t("financeiro.categories.active") : t("financeiro.categories.inactive")}
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="space-y-2 border-t border-border pt-4">
        <FormField label={t("financeiro.categories.newLabel")}>
          <input className={FIELD} value={newName} maxLength={120} onChange={(e) => setNewName(e.target.value)} disabled={busy} />
        </FormField>
        <button type="button" className={BTN_PRIMARY} onClick={add} disabled={busy || !newName.trim()}>
          {busyId === "new" && <Spinner />}
          {t("financeiro.categories.add")}
        </button>
      </div>
    </ModalShell>
  );
}
