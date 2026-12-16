"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertTriangle, Check, FileUp, X } from "lucide-react";
import { finishDocumentUpload, startDocumentUpload } from "@/actions/financeiro";
import { ALLOWED_CONTENT_TYPES, DOC_TYPES, MAX_FILE_BYTES, type LinkEntityType } from "@/lib/financeiro/rules";
import { fmtBytes } from "./format";
import { BTN_PRIMARY, BTN_SECONDARY, FIELD, FormField, ModalShell, Spinner, errorText } from "./ui";

// Upload of one or several files into the document centre. The browser sends each file STRAIGHT to the private
// storage on a one-file address the server issued (startDocumentUpload), then asks the server to check it — its real
// type from the first bytes, its size, its SHA-256 — and register it (finishDocumentUpload). A refused file is
// removed from the storage by the server and never registered.

export const ACCEPT = ".pdf,.xml,.jpg,.jpeg,.png";
const EXT_TYPES: Record<string, string> = { pdf: "application/pdf", xml: "application/xml", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };

const extOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
const baseName = (name: string) => name.replace(/\.[a-z0-9]+$/i, "").trim() || name;

/** The type sent with the upload: what the browser says when the bucket accepts it, else the one the extension implies. */
export function contentTypeFor(file: File): string {
  if ((ALLOWED_CONTENT_TYPES as readonly string[]).includes(file.type) || file.type === "text/xml") return file.type;
  return EXT_TYPES[extOf(file.name)] ?? (file.type || "application/octet-stream");
}

/** What can be refused before any upload: wrong extension, empty, or above the limit. */
export function precheck(file: File): "bad_type" | "too_large" | "file_missing" | null {
  if (!EXT_TYPES[extOf(file.name)]) return "bad_type";
  if (file.size === 0) return "file_missing";
  if (file.size > MAX_FILE_BYTES) return "too_large";
  return null;
}

/** Sends a file to a signed upload address; true when the storage accepted it. */
export async function putToSignedUrl(signedUrl: string, file: File): Promise<boolean> {
  try {
    const res = await fetch(signedUrl, {
      method: "PUT",
      body: file,
      headers: { "content-type": contentTypeFor(file), "x-upsert": "false" },
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface UploadContext {
  /** What the files are for, shown under the title (e.g. "DES-2027-0012 · Hospedagem"). */
  heading?: string;
  link?: { entityType: LinkEntityType; entityId: string } | null;
  docType?: string;
  supplierName?: string | null;
  /** YYYY-MM */
  competenceMonth?: string | null;
  referenceDate?: string | null;
}

interface Item {
  key: string;
  file: File;
  state: "fila" | "enviando" | "ok" | "erro";
  error?: string;
  /** A server-side failure can be tried again; a refused file (type, size) cannot. */
  retry?: boolean;
  sameFileAs?: { code: string; versionNo: number }[];
}

let seq = 0;

export function UploadDialog({ ctx, suppliers, onClose }: { ctx: UploadContext; suppliers: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const router = useRouter();
  const supplierListId = useId();
  const inputId = useId();
  const [items, setItems] = useState<Item[]>([]);
  const [docType, setDocType] = useState(ctx.docType ?? "");
  const [referenceDate, setReferenceDate] = useState(ctx.referenceDate ?? "");
  const [competence, setCompetence] = useState(ctx.competenceMonth ?? "");
  const [supplier, setSupplier] = useState(ctx.supplierName ?? "");
  const [title, setTitle] = useState("");
  const [running, setRunning] = useState(false);
  const [dragging, setDragging] = useState(false);

  const queued = items.filter((i) => i.state === "fila" || (i.state === "erro" && i.retry));
  const sent = items.filter((i) => i.state === "ok").length;
  const single = items.filter((i) => i.state !== "erro" || i.retry).length === 1;
  const finished = items.length > 0 && !running && queued.length === 0;

  function addFiles(list: FileList | File[]) {
    const added: Item[] = Array.from(list).map((file) => {
      const refused = precheck(file);
      return refused
        ? { key: `f${++seq}`, file, state: "erro", error: refused, retry: false }
        : { key: `f${++seq}`, file, state: "fila" };
    });
    setItems((prev) => [...prev, ...added]);
  }

  const patch = (key: string, p: Partial<Item>) => setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...p } : i)));

  async function sendOne(item: Item) {
    patch(item.key, { state: "enviando", error: undefined });
    const fail = (error: string, retry = true) => patch(item.key, { state: "erro", error, retry });
    try {
      const started = await startDocumentUpload({
        kind: "novo",
        title: single && title.trim() ? title.trim() : baseName(item.file.name),
        docType,
        referenceDate: referenceDate || null,
        competenceMonth: competence || null,
        supplierName: supplier.trim() || null,
        link: ctx.link ?? null,
      });
      if (!started.ok) return fail(started.error);
      if (!(await putToSignedUrl(started.signedUrl, item.file))) return fail("upload_failed");
      const done = await finishDocumentUpload(started.path, item.file.name);
      if (!done.ok) return fail(done.error, done.error !== "bad_type" && done.error !== "too_large" && done.error !== "file_missing");
      patch(item.key, { state: "ok", sameFileAs: done.sameFileAs });
    } catch {
      fail("upload_failed");
    }
  }

  async function run() {
    if (!docType || running) return;
    setRunning(true);
    for (const item of queued) await sendOne(item);
    setRunning(false);
    router.refresh();
  }

  const canSend = !!docType && queued.length > 0 && !running;

  return (
    <ModalShell
      title={t("financeiro.upload.title")}
      subtitle={ctx.heading}
      onClose={onClose}
      busy={running}
      size="xl"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={running}>
            {finished ? t("financeiro.upload.done") : t("common.cancel")}
          </button>
          {!finished || queued.length > 0 ? (
            <button type="button" className={BTN_PRIMARY} onClick={run} disabled={!canSend}>
              {running && <Spinner />}
              {running ? t("financeiro.upload.sending") : t("financeiro.upload.send", { count: queued.length })}
            </button>
          ) : null}
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.upload.hint")}</p>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!running && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
        className={`rounded-xl border-2 border-dashed p-4 text-center ${dragging ? "border-brand bg-brand/5" : "border-border"}`}
      >
        <input
          type="file"
          multiple
          accept={ACCEPT}
          disabled={running}
          className="peer sr-only"
          id={inputId}
          onChange={(e) => {
            if (e.target.files?.length) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <label
          htmlFor={inputId}
          className={`${BTN_SECONDARY} cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-ring ${running ? "pointer-events-none opacity-50" : ""}`}
        >
          <FileUp className="h-4 w-4" />
          {t("financeiro.upload.choose")}
        </label>
        <p className="mt-2 text-xs text-muted-foreground">{t("financeiro.upload.accepted")}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("financeiro.upload.docType")} required>
          <select className={FIELD} value={docType} onChange={(e) => setDocType(e.target.value)} disabled={running}>
            <option value="">{t("financeiro.common.select")}</option>
            {DOC_TYPES.map((d) => (
              <option key={d} value={d}>
                {t(`financeiro.docType.${d}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("financeiro.upload.supplier")}>
          <input className={FIELD} list={supplierListId} value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={160} disabled={running} />
        </FormField>
        <FormField label={t("financeiro.upload.referenceDate")}>
          <input type="date" className={FIELD} value={referenceDate} onChange={(e) => setReferenceDate(e.target.value)} disabled={running} />
        </FormField>
        <FormField label={t("financeiro.upload.competence")}>
          <input type="month" className={FIELD} value={competence} onChange={(e) => setCompetence(e.target.value)} disabled={running} />
        </FormField>
        {single && (
          <FormField label={t("financeiro.upload.docTitle")} hint={t("financeiro.upload.docTitleHint")} className="sm:col-span-2">
            <input className={FIELD} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} disabled={running} />
          </FormField>
        )}
      </div>
      <datalist id={supplierListId}>
        {suppliers.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      {items.length > 0 && (
        <ul className="space-y-2" aria-live="polite" aria-label={t("financeiro.upload.files")}>
          {items.map((i) => (
            <li key={i.key} className="rounded-lg border border-border bg-surface-1 p-3">
              <div className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0">
                  {i.state === "enviando" && <Spinner />}
                  {i.state === "ok" && <Check className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-label={t("financeiro.upload.stateOk")} />}
                  {i.state === "erro" && <AlertTriangle className="h-4 w-4 text-destructive" aria-label={t("financeiro.upload.stateError")} />}
                  {i.state === "fila" && <FileUp className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-all text-sm font-medium text-foreground">{i.file.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {fmtBytes(i.file.size)} · {t(`financeiro.upload.state.${i.state}`)}
                  </p>
                  {i.state === "erro" && i.error && <p className="mt-1 text-sm text-destructive">{errorText(t, i.error)}</p>}
                  {i.state === "ok" && i.sameFileAs && i.sameFileAs.length > 0 && (
                    <p className="mt-1 text-sm text-amber-900 dark:text-amber-300">
                      {t("financeiro.upload.sameFile", { codes: [...new Set(i.sameFileAs.map((s) => s.code).filter(Boolean))].join(", ") })}
                    </p>
                  )}
                </div>
                {(i.state === "fila" || i.state === "erro") && !running && (
                  <button
                    type="button"
                    onClick={() => setItems((prev) => prev.filter((x) => x.key !== i.key))}
                    aria-label={t("financeiro.upload.removeFile", { name: i.file.name })}
                    className="-mr-2 -mt-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-accent"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {finished && <p className="text-sm text-muted-foreground">{t("financeiro.upload.summary", { sent, total: items.length })}</p>}
    </ModalShell>
  );
}
