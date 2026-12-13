"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Loader2 } from "lucide-react";

/**
 * The confirmation every MemoreCards action that replaces published content asks for. Buttons are 44px tall (the
 * generic ConfirmModal's are not); Escape cancels; the cancel button takes the focus, so Enter never confirms by
 * accident.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busyLabel,
  destructive = false,
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  destructive?: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-background/80 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mc-dialog-title"
        className="max-h-[90svh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-xl border border-border bg-background p-5 shadow-xl sm:rounded-xl sm:p-6"
      >
        <h3 id="mc-dialog-title" className="text-base font-semibold">
          {title}
        </h3>
        <div className="space-y-2 text-sm text-muted-foreground">{children}</div>
        {error && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:opacity-50"
          >
            {t("memorecardsAdmin.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={
              "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-60 " +
              (destructive ? "border border-destructive text-destructive hover:bg-destructive/10" : "bg-brand text-brand-fg")
            }
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
