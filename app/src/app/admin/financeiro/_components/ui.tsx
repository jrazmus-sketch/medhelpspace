"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import "@/lib/i18n";
import { AlertTriangle, Loader2, X } from "lucide-react";
import type { DocumentState, PartnerState, PaymentState } from "@/lib/financeiro/rules";

// Shared building blocks of the Financeiro screens (same look as the Notas Fiscais and Vínculos screens: bordered
// cards, 44px tap targets, bottom-sheet dialogs on a phone). Colors are semantic tokens (brand / destructive /
// muted); the theme has no success or warning token, so "ok" and "attention" use the Tailwind emerald and amber
// ramps with explicit dark variants — the same choice the Notas Fiscais badges make.

export type ActionResult = { ok: true } | { ok: false; error: string };

export const FIELD =
  "min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-brand focus:ring-1 focus:ring-brand disabled:cursor-not-allowed disabled:bg-surface-1 disabled:text-muted-foreground";
export const BTN = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_PRIMARY = `${BTN} bg-brand text-brand-fg hover:opacity-90`;
export const BTN_SECONDARY = `${BTN} border border-border text-foreground hover:bg-accent`;
export const BTN_DANGER = `${BTN} bg-destructive text-white hover:opacity-90`;
export const LINK_BTN = "inline-flex min-h-11 items-center gap-1 text-sm font-medium text-brand-text hover:underline disabled:opacity-50";

/** Translates an error code returned by a server action; anything unknown falls back to a generic message. */
export function errorText(t: TFunction, code: string | null | undefined): string {
  return t(`financeiro.errors.${code ?? "unknown"}`, { defaultValue: t("financeiro.errors.unknown") });
}

// ── Dialog shell ────────────────────────────────────────────────────────────────────────────────────────────

const openModals: object[] = [];
let scrollLocks = 0;
let scrollBefore = "";

export function ModalShell({
  title,
  subtitle,
  onClose,
  busy = false,
  size = "lg",
  children,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  size?: "md" | "lg" | "xl" | "2xl";
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  useEffect(() => {
    closeRef.current = onClose;
    busyRef.current = busy;
  });
  // Escape closes the TOP dialog (unless a save is running); the page behind does not scroll meanwhile.
  useEffect(() => {
    const token = {};
    openModals.push(token);
    // A counter, not a value saved per dialog: nested dialogs may close in any order, and the page may scroll again
    // only when the last one is gone.
    if (scrollLocks++ === 0) scrollBefore = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openModals[openModals.length - 1] === token && !busyRef.current) closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    // A field that asked for focus (a reason box) keeps it; otherwise the dialog itself takes it.
    if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus();
    return () => {
      const i = openModals.indexOf(token);
      if (i >= 0) openModals.splice(i, 1);
      if (--scrollLocks === 0) document.body.style.overflow = scrollBefore;
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const width = { md: "max-w-md", lg: "max-w-lg", xl: "max-w-2xl", "2xl": "max-w-4xl" }[size];
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div
        ref={panelRef}
        tabIndex={-1}
        className={`flex max-h-[92vh] w-full min-w-0 ${width} flex-col rounded-t-xl bg-card text-card-foreground shadow-xl outline-none sm:rounded-xl`}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 id={titleId} className="break-words text-lg font-semibold">
              {title}
            </h2>
            {subtitle && <div className="break-words text-sm text-muted-foreground">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t("common.close")}
            className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-accent disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-4 py-3 sm:px-5">{footer}</div>}
      </div>
    </div>
  );
}

export function FormField({ label, hint, required, children, className }: { label: string; hint?: string; required?: boolean; children: ReactNode; className?: string }) {
  return (
    <label className={`block space-y-1 text-sm font-medium ${className ?? ""}`}>
      <span>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </span>
      {children}
      {hint && <span className="block text-xs font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function ErrorAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export function WarningNote({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-100 p-3 text-sm text-amber-950 dark:bg-amber-900/20 dark:text-amber-100">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-border px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export function Spinner() {
  return <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />;
}

// ── Badges ──────────────────────────────────────────────────────────────────────────────────────────────────

const BADGE = "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap";
const OK = "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300";
const ATTENTION = "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-300";
const DANGER = "bg-destructive/10 text-destructive";
const BRAND = "bg-brand/10 text-brand-text";
const NEUTRAL = "bg-muted text-foreground";
const FADED = "bg-muted text-muted-foreground";

const PAYMENT_CLASS: Record<PaymentState, string> = {
  paga: OK,
  paga_pela_socia: BRAND,
  a_pagar: NEUTRAL,
  vence_7_dias: ATTENTION,
  vencida: DANGER,
  prevista: "border border-dashed border-border text-muted-foreground",
  cancelada: `${FADED} line-through`,
};
const DOCUMENT_CLASS: Record<DocumentState, string> = {
  ok: OK,
  pendente: ATTENTION,
  nao_aplicavel: FADED,
  cancelada: FADED,
};
const PARTNER_CLASS: Record<PartnerState, string> = {
  aguardando_documentacao: ATTENTION,
  aguardando_confirmacao: BRAND,
  reembolsavel: OK,
  reembolsado_parcial: BRAND,
  reembolsado: FADED,
};

export function PaymentBadge({ state }: { state: PaymentState }) {
  const { t } = useTranslation();
  return <span className={`${BADGE} ${PAYMENT_CLASS[state] ?? NEUTRAL}`}>{t(`financeiro.paymentState.${state}`)}</span>;
}

export function DocumentBadge({ state, count }: { state: DocumentState; count: number }) {
  const { t } = useTranslation();
  return (
    <span className={`${BADGE} ${DOCUMENT_CLASS[state] ?? NEUTRAL}`}>
      {t(`financeiro.documentState.${state}`)}
      {state === "ok" && count > 0 ? ` (${count})` : ""}
    </span>
  );
}

export function PartnerBadge({ state }: { state: PartnerState }) {
  const { t } = useTranslation();
  return <span className={`${BADGE} ${PARTNER_CLASS[state] ?? NEUTRAL}`}>{t(`financeiro.partnerState.${state}`)}</span>;
}

export type Tone = "ok" | "attention" | "danger" | "brand" | "neutral" | "faded" | "dashed";
const TONE_CLASS: Record<Tone, string> = {
  ok: OK,
  attention: ATTENTION,
  danger: DANGER,
  brand: BRAND,
  neutral: NEUTRAL,
  faded: FADED,
  dashed: "border border-dashed border-border text-muted-foreground",
};

/** A small status pill for the Etapa 2 and 3 screens (tax situation, refund kind, competence state, ...). */
export function ToneBadge({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`${BADGE} ${TONE_CLASS[tone]}`}>
      {children}
    </span>
  );
}

export function FundingLabel({ source }: { source: "empresa" | "socia" }) {
  const { t } = useTranslation();
  return source === "socia" ? (
    <span className={`${BADGE} ${BRAND}`}>{t("financeiro.funding.socia")}</span>
  ) : (
    <span className="text-sm text-foreground">{t("financeiro.funding.empresa")}</span>
  );
}

// ── Segmented filter ────────────────────────────────────────────────────────────────────────────────────────

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</p>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={`min-h-11 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
              value === o.value ? "border-brand bg-brand/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            {o.label}
            {o.count !== undefined && <span className="ml-1.5 text-xs opacity-70">{o.count}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

// ── Reason prompt ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * One reason, typed, before an action that must keep its why (cancel an expense, mark "documento não aplicável",
 * end a recurrence, remove a link, archive a document). Needs at least 3 characters, like the server.
 */
export function ReasonDialog({
  title,
  subtitle,
  description,
  label,
  placeholder,
  confirmLabel,
  destructive = false,
  onConfirm,
  onClose,
  onDone,
}: {
  title: string;
  subtitle?: ReactNode;
  description?: string;
  label: string;
  placeholder?: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: (reason: string) => Promise<ActionResult>;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = reason.trim().length >= 3;

  async function submit() {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    let res: ActionResult;
    try {
      res = await onConfirm(reason.trim());
    } catch {
      res = { ok: false, error: "unknown" };
    }
    setBusy(false);
    if (!res.ok) {
      setError(errorText(t, res.error));
      return;
    }
    onDone();
  }

  return (
    <ModalShell
      title={title}
      subtitle={subtitle}
      onClose={onClose}
      busy={busy}
      size="md"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={destructive ? BTN_DANGER : BTN_PRIMARY} onClick={submit} disabled={!valid || busy}>
            {busy && <Spinner />}
            {confirmLabel}
          </button>
        </>
      }
    >
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      <FormField label={label} required hint={t("financeiro.common.reasonHint")}>
        <textarea
          className={`${FIELD} min-h-24`}
          rows={3}
          maxLength={500}
          value={reason}
          placeholder={placeholder}
          onChange={(e) => setReason(e.target.value)}
          disabled={busy}
          autoFocus
        />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

/** Shown by a server page when a Financeiro table could not be read (never an empty list that reads as "nothing"). */
export function LoadError({ what }: { what: "expenses" | "documents" | "partner" | "settings" | "revenue" | "taxes" | "invoices" | "exports" | "closing" | "dashboard" | "pagbank" }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4">
      <p role="alert" className="font-medium text-foreground">
        {t("financeiro.loadError.title", { what: t(`financeiro.loadError.what.${what}`) })}
      </p>
      <p className="text-sm text-muted-foreground">{t("financeiro.loadError.hint")}</p>
    </div>
  );
}
