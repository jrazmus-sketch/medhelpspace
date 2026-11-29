"use client";

import { useState, useTransition } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { saleWindowFromDays, saleWindowToDays, saleWindowLabel } from "@/lib/cohort-sale";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmModal } from "@/components/admin/confirm-modal";
import {
  createCohort,
  updateCohort,
  softDeleteCohort,
  reactivateCohort,
  setCohortForSale,
} from "@/actions/admin";
import {
  CohortFunnelLabel,
  ArchivedCohorts,
  type ArchivedCohort,
  DeleteCohortButton,
  FunnelSettingsCard,
  type FunnelSettings,
} from "./cohort-extras";

type CohortRow = {
  id: number;
  slug: string;
  name: string;
  test_date: string;
  date_confirmed: boolean;
  membership_starts_at: string;
  membership_ends_at: string;
  member_count: number;
  active: boolean;
  price_cents: number | null;
  sale_price_cents: number | null;
  sale_price_starts_at: string | null;
  sale_price_ends_at: string | null;
  sale_badge_label: string | null;
  is_for_sale: boolean;
  display_order: number;
  sale_ends_at: string | null;
  funnel_when_label: string | null;
  /** What the funnels show when funnel_when_label is empty. */
  funnel_when_derived: string;
};

type ContentModule = { id: number; name: string; unlock_offset_days: number };
type ModuleAccess = { cohort_id: number; content_module_id: number; is_manual_override: boolean };

interface Props {
  rows: CohortRow[];
  modules: ContentModule[];
  access: ModuleAccess[];
  funnel: {
    settings: FunnelSettings;
    resolvedDefault: string;
    coupons: { code: string; label: string; allTurmas: boolean }[];
  };
  /** Where the store reads prices from. After the switch to "produtos" the commercial fields here no longer act. */
  catalogSource?: "turmas" | "produtos";
  /** Permanent deletion is super_admin only. */
  canDelete: boolean;
  /** Turmas removed from the register whose history still points at them. */
  archived: ArchivedCohort[];
  /** Revalida Plus passages whose turma's access is over but that cannot happen yet. */
  waitingPassages: { cohortName: string; nextCohortName: string; reason: string; students: number }[];
}

const fmt = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("pt-BR");
};

function subtractDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() - days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * The access end that keeps the same distance from the exam when the exam date moves
 * (exam 25/04 with access to 27/04, exam moved to 10/05 → 12/05). Days in the calendar, no clock.
 */
function shiftedAccessEnd(oldTest: string, oldEnd: string, newTest: string): string | null {
  const key = (s: string) => s.slice(0, 10);
  const ms = (k: string) => Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)));
  if (!/^\d{4}-\d{2}-\d{2}/.test(oldTest) || !/^\d{4}-\d{2}-\d{2}/.test(oldEnd) || !/^\d{4}-\d{2}-\d{2}$/.test(newTest)) return null;
  const gap = ms(key(oldEnd)) - ms(key(oldTest));
  return new Date(ms(newTest) + gap).toISOString().slice(0, 10);
}

function toSlug(name: string) {
  return name
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// Maps server-thrown error codes to translated, user-facing strings.
function mapCohortError(e: unknown, t: (k: string) => string): string {
  const msg = e instanceof Error ? e.message : "";
  if (msg === "PRICE_REQUIRED_FOR_SALE") return t("cohorts.priceRequiredForSale");
  if (msg === "INVALID_PRICE") return t("cohorts.priceInvalid");
  if (msg === "INVALID_SALE_PRICE") return t("cohorts.salePriceInvalid");
  if (msg === "SALE_PRICE_NEEDS_BASE") return t("cohorts.salePriceNeedsBase");
  if (msg === "SALE_PRICE_ABOVE_BASE") return t("cohorts.salePriceAboveBase");
  if (msg === "INVALID_SALE_WINDOW") return t("cohorts.saleWindowInvalid");
  if (msg === "SALE_WINDOW_NEEDS_PRICE") return t("cohorts.saleWindowNeedsPrice");
  if (msg === "SALE_BADGE_TOO_LONG") return t("cohorts.saleBadgeTooLong");
  if (msg === "SLUG_TAKEN") return t("cohorts.slugTaken");
  if (msg === "END_BEFORE_START") return t("cohorts.startBeforeEnd");
  if (msg === "TEST_DATE_OUTSIDE_WINDOW") return t("cohorts.testDateOutsideWindow");
  if (msg === "Unauthorized") return t("errors.unauthorized");
  return t("errors.generic");
}

// Format centavos for the admin list, e.g. 399000 -> "R$ 3.990".
function fmtPrice(cents: number | null): string {
  if (cents == null) return "—";
  return `R$ ${(cents / 100).toLocaleString("pt-BR", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

interface EditState {
  name: string;
  test_date: string;
  date_confirmed: boolean;
  membership_starts_at: string;
  membership_ends_at: string;
  price: string;          // reais, converted to cents on save
  sale_price: string;     // reais; blank = no sale. Must be below `price`.
  // Campaign window as Brazilian DAYS (YYYY-MM-DD; blank = open): the promo starts at
  // 00:00 of the first day and ends after 23:59 of the last (lib/cohort-sale.ts).
  sale_first_day: string;
  sale_last_day: string;
  sale_badge: string;     // "BLACK FRIDAY"; blank = plain sale (struck price + −N%)
  is_for_sale: boolean;
  display_order: string;  // parsed to number on save
  sale_ends_at: string;   // YYYY-MM-DD or ""
}

interface ConfirmSave { cohortId: number; data: EditState }
interface ConfirmDeactivate { cohortId: number; name: string }

export function CohortsClient({ rows, modules, access, funnel, canDelete, archived, waitingPassages, catalogSource = "turmas" }: Props) {
  // Price, promotion, sale status, sale end and order belong to Produtos e campanhas once the store reads the catalog.
  const commerceLocked = catalogSource === "produtos";
  const { t } = useTranslation();
  const [isPending, startTransition] = useTransition();

  // Create form
  const [showForm, setShowForm] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [slugValue, setSlugValue] = useState("");

  // Edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editState, setEditState] = useState<EditState | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  // Confirmation modals
  const [confirmSave, setConfirmSave] = useState<ConfirmSave | null>(null);
  const [confirmDeactivate, setConfirmDeactivate] = useState<ConfirmDeactivate | null>(null);

  // Per-card error from the quick "À venda" toggle
  const [saleError, setSaleError] = useState<{ id: number; msg: string } | null>(null);

  function startEdit(row: CohortRow) {
    setEditingId(row.id);
    setEditError(null);
    setEditState({
      name: row.name,
      test_date: row.test_date.slice(0, 10),
      date_confirmed: row.date_confirmed,
      membership_starts_at: row.membership_starts_at.slice(0, 10),
      membership_ends_at: row.membership_ends_at.slice(0, 10),
      price: row.price_cents != null ? String(row.price_cents / 100) : "",
      sale_price: row.sale_price_cents != null ? String(row.sale_price_cents / 100) : "",
      ...saleWindowToDays(row.sale_price_starts_at, row.sale_price_ends_at),
      sale_badge: row.sale_badge_label ?? "",
      is_for_sale: row.is_for_sale,
      display_order: String(row.display_order ?? 0),
      sale_ends_at: row.sale_ends_at ? row.sale_ends_at.slice(0, 10) : "",
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditState(null);
    setEditError(null);
  }

  function validateEdit(state: EditState): string | null {
    const today = new Date().toISOString().split("T")[0];
    if (state.test_date <= today) return t("cohorts.testDateFuture");
    if (state.test_date <= state.membership_starts_at) return t("cohorts.testDateAfterStart");
    if (state.membership_starts_at >= state.membership_ends_at) return t("cohorts.startBeforeEnd");
    if (state.price.trim() && !(Number(state.price) >= 0)) return t("cohorts.priceInvalid");
    if (state.is_for_sale && !state.price.trim()) return t("cohorts.priceRequiredForSale");
    if (state.sale_price.trim()) {
      if (!(Number(state.sale_price) >= 0)) return t("cohorts.salePriceInvalid");
      if (!state.price.trim()) return t("cohorts.salePriceNeedsBase");
      if (Number(state.sale_price) >= Number(state.price)) return t("cohorts.salePriceAboveBase");
    }
    if ((state.sale_first_day || state.sale_last_day || state.sale_badge.trim()) && !state.sale_price.trim()) {
      return t("cohorts.saleWindowNeedsPrice");
    }
    if (state.sale_first_day && state.sale_last_day && state.sale_first_day > state.sale_last_day) {
      return t("cohorts.saleWindowInvalid");
    }
    return null;
  }

  function handleEditSave() {
    if (!editState || editingId === null) return;
    const err = validateEdit(editState);
    if (err) { setEditError(err); return; }
    setConfirmSave({ cohortId: editingId, data: editState });
  }

  function handleConfirmSave() {
    if (!confirmSave) return;
    const d = confirmSave.data;
    startTransition(async () => {
      try {
        const res = await updateCohort(confirmSave.cohortId, {
          name: d.name,
          test_date: d.test_date,
          date_confirmed: d.date_confirmed,
          membership_starts_at: d.membership_starts_at,
          membership_ends_at: d.membership_ends_at,
          price_cents: d.price.trim() ? Math.round(Number(d.price) * 100) : null,
          sale_price_cents: d.sale_price.trim() ? Math.round(Number(d.sale_price) * 100) : null,
          ...saleWindowFromDays(d.sale_first_day, d.sale_last_day),
          sale_badge_label: d.sale_badge.trim() || null,
          is_for_sale: d.is_for_sale,
          display_order: Number(d.display_order) || 0,
          sale_ends_at: d.sale_ends_at ? `${d.sale_ends_at}T23:59:59` : null,
        });
        // Errors come back as values (thrown messages are redacted in production).
        if (!res.ok) throw new Error(res.error);
        setConfirmSave(null);
        setEditingId(null);
        setEditState(null);
      } catch (e) {
        setConfirmSave(null);
        setEditError(mapCohortError(e, t));
      }
    });
  }

  function handleConfirmDeactivate() {
    if (!confirmDeactivate) return;
    startTransition(async () => {
      await softDeleteCohort(confirmDeactivate.cohortId);
      setConfirmDeactivate(null);
    });
  }

  function handleReactivate(cohortId: number) {
    startTransition(async () => {
      await reactivateCohort(cohortId);
    });
  }

  function handleToggleForSale(row: CohortRow) {
    setSaleError(null);
    startTransition(async () => {
      try {
        const res = await setCohortForSale(row.id, !row.is_for_sale);
        if (!res.ok) throw new Error(res.error);
      } catch (e) {
        setSaleError({ id: row.id, msg: mapCohortError(e, t) });
      }
    });
  }

  // Mirrors validateEdit's date rules, read from the create form's raw FormData.
  function validateCreateDates(formData: FormData): string | null {
    const today = new Date().toISOString().split("T")[0];
    const testDate = String(formData.get("test_date"));
    const startsAt = String(formData.get("membership_starts_at"));
    const endsAt = String(formData.get("membership_ends_at"));
    if (testDate <= today) return t("cohorts.testDateFuture");
    if (testDate <= startsAt) return t("cohorts.testDateAfterStart");
    if (startsAt >= endsAt) return t("cohorts.startBeforeEnd");
    if (testDate > endsAt) return t("cohorts.testDateOutsideWindow");
    return null;
  }

  function handleCreate(formData: FormData) {
    setCreateError(null);
    const dateErr = validateCreateDates(formData);
    if (dateErr) { setCreateError(dateErr); return; }
    startTransition(async () => {
      try {
        const res = await createCohort(formData);
        if (!res.ok) throw new Error(res.error);
        setShowForm(false);
        setSlugValue("");
      } catch (e) {
        setCreateError(mapCohortError(e, t));
      }
    });
  }

  // Cascade preview for save confirmation modal. The module-unlock cascade only
  // fires when the test date changes; for any other edit (price, sale price,
  // name, membership window) there's nothing to cascade, so showing the "0 rows /
  // will not change" preview is misleading. Fall back to a plain confirmation.
  function buildCascadePreview(cohortId: number, newTestDate: string) {
    const original = rows.find((r) => r.id === cohortId);
    const dateChanged = original ? newTestDate !== original.test_date.slice(0, 10) : true;
    if (!dateChanged) {
      return <p className="text-sm text-muted-foreground">{t("cohorts.saveConfirmSimple")}</p>;
    }

    const cohortAccess = access.filter((a) => a.cohort_id === cohortId);
    const autoRows = cohortAccess.filter((a) => !a.is_manual_override);
    const manualRows = cohortAccess.filter((a) => a.is_manual_override);
    return (
      <div className="space-y-3">
        <p>{t("cohorts.cascadeWillUpdate", { count: autoRows.length })}</p>
        {modules.map((mod) => {
          const acc = cohortAccess.find((a) => a.content_module_id === mod.id);
          const isOverridden = acc?.is_manual_override ?? false;
          const newDate = subtractDays(newTestDate, mod.unlock_offset_days);
          return (
            <div key={mod.id} className="rounded-lg bg-amber-500/10 border border-amber-500/20 px-3 py-2 text-xs">
              <span className="font-medium">{mod.name}:</span>{" "}
              {isOverridden ? (
                <span className="text-muted-foreground">{t("cohorts.manualOverrideSkip")}</span>
              ) : (
                <span>{t("cohorts.newUnlockDate")}: <strong>{fmt(newDate)}</strong></span>
              )}
            </div>
          );
        })}
        {manualRows.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("cohorts.manualOverrideNote", { count: manualRows.length })}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">{t("cohorts.title")}</h1>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
        >
          {showForm ? t("common.cancel") : `+ ${t("cohorts.create")}`}
        </button>
      </div>

      {commerceLocked && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
          <p className="font-medium">{t("cohorts.commerceMoved.title")}</p>
          <p className="mt-1">
            {t("cohorts.commerceMoved.body")}{" "}
            <a href="/admin/produtos" className="font-semibold underline">{t("cohorts.commerceMoved.link")}</a>
          </p>
        </div>
      )}

      {/* Create form */}
      {showForm && (
        <Card className="border-brand/20">
          <CardHeader>
            <CardTitle className="text-base">{t("cohorts.create")}</CardTitle>
          </CardHeader>
          <CardContent>
            <form action={handleCreate} className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.name")}</span>
                <input
                  name="name"
                  required
                  placeholder="Revalida 2027.2"
                  onChange={(e) => setSlugValue(toSlug(e.target.value))}
                  className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Slug</span>
                <input
                  name="slug"
                  required
                  placeholder="revalida-2027-2"
                  value={slugValue}
                  onChange={(e) => setSlugValue(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.testDate")}</span>
                <input name="test_date" type="date" required className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="flex items-start gap-2 sm:col-span-2">
                <input name="date_confirmed" type="checkbox" className="mt-0.5" />
                <span className="text-xs text-muted-foreground">
                  {t("cohorts.dateConfirmed")}
                  <br />
                  <span className="text-[11px] opacity-80">{t("cohorts.dateConfirmedHint")}</span>
                </span>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.startsAt")}</span>
                <input name="membership_starts_at" type="date" required className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.endsAt")}</span>
                <input name="membership_ends_at" type="date" required className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.price")}</span>
                <input name="price" type="number" min="0" step="0.01" placeholder={t("cohorts.pricePlaceholder")} className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.salePrice")}</span>
                <input name="sale_price" type="number" min="0" step="0.01" placeholder={t("cohorts.salePricePlaceholder")} className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.displayOrder")}</span>
                <input name="display_order" type="number" min="0" step="1" defaultValue="0" className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("cohorts.saleEndsAt")}</span>
                <input name="sale_ends_at" type="date" className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50" />
              </label>
              <label className="sm:col-span-2 flex items-center gap-2 text-sm">
                <input name="is_for_sale" type="checkbox" className="h-4 w-4 rounded border-border" />
                <span>{t("cohorts.forSale")}</span>
              </label>
              {createError && <p className="sm:col-span-2 text-sm text-red-500">{createError}</p>}
              <div className="sm:col-span-2 flex gap-3">
                <button type="submit" disabled={isPending} className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity disabled:opacity-50">
                  {isPending ? t("common.loading") : t("common.save")}
                </button>
                <button type="button" onClick={() => { setShowForm(false); setSlugValue(""); }}
                  className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
                  {t("common.cancel")}
                </button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {waitingPassages.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
          <p className="text-sm font-semibold text-amber-800 dark:text-amber-400">{t("cohorts.waitingPassages.title")}</p>
          {waitingPassages.map((w) => (
            <p key={`${w.cohortName}:${w.nextCohortName}:${w.reason}`} className="text-xs text-amber-700 dark:text-amber-500">
              {t(`cohorts.waitingPassages.${w.reason}`, { count: w.students, from: w.cohortName, to: w.nextCohortName })}
            </p>
          ))}
          <p className="text-xs text-amber-700 dark:text-amber-500">{t("cohorts.waitingPassages.hint")}</p>
        </div>
      )}

      {/* Cohort cards */}
      <div className="grid gap-4 sm:grid-cols-2">
        {rows.map((c) => {
          const isEditing = editingId === c.id;
          return (
            <Card key={c.id} className={["border-border/50 transition-opacity", !c.active ? "opacity-60" : ""].join(" ")}>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">{c.name}</CardTitle>
                    <p className="text-xs text-muted-foreground font-mono">{c.slug}</p>
                  </div>
                  {!c.active && (
                    <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted-foreground">
                      {t("cohorts.inactive")}
                    </span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {isEditing && editState ? (
                  /* Edit form */
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3">
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.name")}</span>
                        <input
                          type="text"
                          value={editState.name}
                          onChange={(e) => setEditState({ ...editState, name: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.testDate")}</span>
                        <input
                          type="date"
                          value={editState.test_date}
                          onChange={(e) => setEditState({ ...editState, test_date: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={editState.date_confirmed}
                          onChange={(e) => setEditState({ ...editState, date_confirmed: e.target.checked })}
                          className="mt-0.5"
                        />
                        <span className="text-xs text-muted-foreground">
                          {t("cohorts.dateConfirmed")}
                          <br />
                          <span className="text-[11px] opacity-80">{t("cohorts.dateConfirmedHint")}</span>
                        </span>
                      </label>
                      {/* Cascade preview when test_date differs from original */}
                      {editState.test_date && editState.test_date !== c.test_date.slice(0, 10) && modules.length > 0 && (
                        <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 p-3 space-y-1.5">
                          <p className="text-xs font-medium text-amber-800 dark:text-amber-400">
                            {t("cohorts.cascadePreview")}
                          </p>
                          {modules.map((mod) => {
                            const acc = access.find((a) => a.cohort_id === c.id && a.content_module_id === mod.id);
                            const isOverridden = acc?.is_manual_override ?? false;
                            const newDate = subtractDays(editState.test_date, mod.unlock_offset_days);
                            return (
                              <p key={mod.id} className="text-xs text-amber-700 dark:text-amber-500">
                                {mod.name}: {isOverridden
                                  ? t("cohorts.manualOverrideSkip")
                                  : <><strong>{fmt(newDate)}</strong></>}
                              </p>
                            );
                          })}
                          {/* The access end does not move by itself: it is suggested (same distance from the exam
                              as before) and she decides (Karina 2026-11-25 §10). */}
                          {(() => {
                            const suggested = shiftedAccessEnd(c.test_date, c.membership_ends_at, editState.test_date);
                            if (!suggested || suggested === editState.membership_ends_at) return null;
                            return (
                              <p className="text-xs text-amber-700 dark:text-amber-500">
                                {t("cohorts.suggestedAccessEnd", { date: fmt(suggested) })}{" "}
                                <button
                                  type="button"
                                  onClick={() => setEditState({ ...editState, membership_ends_at: suggested })}
                                  className="font-semibold underline underline-offset-2"
                                >
                                  {t("cohorts.useSuggestedAccessEnd")}
                                </button>
                              </p>
                            );
                          })()}
                        </div>
                      )}
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.startsAt")}</span>
                        <input
                          type="date"
                          value={editState.membership_starts_at}
                          onChange={(e) => setEditState({ ...editState, membership_starts_at: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.endsAt")}</span>
                        <input
                          type="date"
                          value={editState.membership_ends_at}
                          onChange={(e) => setEditState({ ...editState, membership_ends_at: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.price")}</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={editState.price}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, price: e.target.value })}
                          placeholder={t("cohorts.pricePlaceholder")}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.salePrice")}</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={editState.sale_price}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, sale_price: e.target.value })}
                          placeholder={t("cohorts.salePricePlaceholder")}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                        <span className="text-[11px] text-muted-foreground">{t("cohorts.salePriceHint")}</span>
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.saleFirstDay")}</span>
                        <input
                          type="date"
                          value={editState.sale_first_day}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, sale_first_day: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.saleLastDay")}</span>
                        <input
                          type="date"
                          value={editState.sale_last_day}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, sale_last_day: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                        <span className="text-[11px] text-muted-foreground">{t("cohorts.saleWindowHint")}</span>
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.saleBadgeLabel")}</span>
                        <input
                          type="text"
                          maxLength={40}
                          value={editState.sale_badge}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, sale_badge: e.target.value })}
                          placeholder="BLACK FRIDAY"
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                        <span className="text-[11px] text-muted-foreground">{t("cohorts.saleBadgeHint")}</span>
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.displayOrder")}</span>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={editState.display_order}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, display_order: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-muted-foreground">{t("cohorts.saleEndsAt")}</span>
                        <input
                          type="date"
                          value={editState.sale_ends_at}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, sale_ends_at: e.target.value })}
                          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
                        />
                      </label>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={editState.is_for_sale}
                          disabled={commerceLocked}
                          onChange={(e) => setEditState({ ...editState, is_for_sale: e.target.checked })}
                          className="h-4 w-4 rounded border-border"
                        />
                        <span>{t("cohorts.forSale")}</span>
                      </label>
                    </div>
                    {editError && <p className="text-sm text-red-500">{editError}</p>}
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={handleEditSave}
                        disabled={isPending}
                        className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-brand-fg hover:opacity-90 transition-opacity disabled:opacity-50"
                      >
                        {t("common.save")}
                      </button>
                      <button
                        onClick={cancelEdit}
                        className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {t("common.cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Display mode */
                  <>
                    <div className="space-y-2 text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{t("cohorts.testDate")}</span>
                        <span className="font-medium">
                          {fmt(c.test_date)}{" "}
                          <span
                            className={
                              c.date_confirmed
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-amber-600 dark:text-amber-400"
                            }
                          >
                            {c.date_confirmed ? t("cohorts.confirmedBadge") : t("cohorts.unconfirmedBadge")}
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{t("cohorts.startsAt")}</span>
                        <span>{fmt(c.membership_starts_at.slice(0, 10))}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{t("cohorts.endsAt")}</span>
                        <span>{fmt(c.membership_ends_at.slice(0, 10))}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{t("cohorts.price")}</span>
                        {c.sale_price_cents != null ? (
                          <span className="font-medium">
                            <span className="text-muted-foreground line-through mr-1.5">{fmtPrice(c.price_cents)}</span>
                            <span className="text-brand">{fmtPrice(c.sale_price_cents)}</span>
                            {(c.sale_badge_label || c.sale_price_starts_at || c.sale_price_ends_at) && (
                              <span className="mt-0.5 block text-right text-[11px] font-normal text-muted-foreground">
                                {[
                                  c.sale_badge_label,
                                  saleWindowLabel(c.sale_price_starts_at, c.sale_price_ends_at),
                                ].filter(Boolean).join(" · ")}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="font-medium">{fmtPrice(c.price_cents)}</span>
                        )}
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">{t("cohorts.forSale")}</span>
                        {c.is_for_sale ? (
                          <span className="rounded-full bg-brand/10 px-2 py-0.5 text-xs font-bold text-brand">
                            {t("cohorts.saleBadge")}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">{t("cohorts.notForSale")}</span>
                        )}
                      </div>
                      <div className="flex justify-between border-t border-border pt-2">
                        <span className="text-muted-foreground">{t("cohorts.memberCount")}</span>
                        <span className="font-bold text-brand">{c.member_count}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-1 border-t border-border flex-wrap">
                      {c.active ? (
                        <>
                          <button
                            onClick={() => startEdit(c)}
                            className="rounded-md px-3 py-1.5 text-xs font-medium border border-border text-muted-foreground hover:text-foreground hover:border-brand/40 transition-colors"
                          >
                            {t("common.edit")}
                          </button>
                          <Link
                            href={`/admin/cohorts/${c.id}/modules`}
                            className="rounded-md px-3 py-1.5 text-xs font-medium border border-border text-muted-foreground hover:text-foreground hover:border-brand/40 transition-colors"
                          >
                            {t("cohorts.modules")}
                          </Link>
                          <button
                            onClick={() => handleToggleForSale(c)}
                            disabled={isPending || commerceLocked || (!c.is_for_sale && c.price_cents == null)}
                            title={!c.is_for_sale && c.price_cents == null ? t("cohorts.needsPriceHint") : undefined}
                            className="rounded-md px-3 py-1.5 text-xs font-medium border border-border text-muted-foreground hover:text-foreground hover:border-brand/40 transition-colors disabled:opacity-50"
                          >
                            {c.is_for_sale ? t("cohorts.forSaleOff") : t("cohorts.forSaleOn")}
                          </button>
                          <button
                            onClick={() => setConfirmDeactivate({ cohortId: c.id, name: c.name })}
                            className="ml-auto rounded-md px-3 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors"
                          >
                            {t("common.deactivate")}
                          </button>
                          {canDelete && <DeleteCohortButton cohortId={c.id} name={c.name} />}
                        </>
                      ) : (
                        <>
                          <button
                            onClick={() => handleReactivate(c.id)}
                            disabled={isPending}
                            className="rounded-md px-3 py-1.5 text-xs font-medium bg-brand/10 text-brand hover:bg-brand/20 transition-colors disabled:opacity-50"
                          >
                            {t("common.activate")}
                          </button>
                          {canDelete && (
                            <span className="ml-auto">
                              <DeleteCohortButton cohortId={c.id} name={c.name} />
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    {c.active && (
                      <CohortFunnelLabel
                        key={`${c.id}:${c.funnel_when_label ?? ""}`}
                        cohortId={c.id}
                        value={c.funnel_when_label}
                        derived={c.funnel_when_derived}
                      />
                    )}
                    {saleError?.id === c.id && (
                      <p className="text-xs text-red-500">{saleError.msg}</p>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <FunnelSettingsCard
        settings={funnel.settings}
        resolvedDefault={funnel.resolvedDefault}
        cohorts={rows.filter((r) => r.active).map((r) => ({ slug: r.slug, name: r.name }))}
        coupons={funnel.coupons}
      />

      <ArchivedCohorts rows={archived} canRestore={canDelete} />

      {/* Save confirmation with cascade preview */}
      <ConfirmModal
        open={confirmSave !== null}
        title={t("cohorts.saveConfirmTitle")}
        description={confirmSave ? buildCascadePreview(confirmSave.cohortId, confirmSave.data.test_date) : ""}
        confirmLabel={t("common.save")}
        isPending={isPending}
        onConfirm={handleConfirmSave}
        onCancel={() => setConfirmSave(null)}
      />

      {/* Deactivate confirmation */}
      <ConfirmModal
        open={confirmDeactivate !== null}
        title={t("cohorts.deactivateTitle")}
        description={
          <p>{t("cohorts.deactivateDesc", { name: confirmDeactivate?.name ?? "" })}</p>
        }
        confirmLabel={t("common.deactivate")}
        destructive
        isPending={isPending}
        onConfirm={handleConfirmDeactivate}
        onCancel={() => setConfirmDeactivate(null)}
      />
    </div>
  );
}
