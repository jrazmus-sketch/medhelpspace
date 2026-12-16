"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Archive, Download, ExternalLink, Link2, Unlink } from "lucide-react";
import {
  archiveDocument,
  finishDocumentUpload,
  linkDocument,
  startDocumentUpload,
  unlinkDocument,
  updateDocument,
} from "@/actions/financeiro";
import { formatDateTimeBR } from "@/lib/br-date";
import { DOC_TYPES, formatCents } from "@/lib/financeiro/rules";
import type { DocumentLinkView, DocumentView, ExpenseOption } from "@/lib/financeiro/view-types";
import { EM_DASH, fmtBytes, fmtDate, searchKey, shortHash } from "../_components/format";
import { precheck, putToSignedUrl } from "../_components/upload-dialog";
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  ErrorAlert,
  FIELD,
  FormField,
  LINK_BTN,
  ModalShell,
  ReasonDialog,
  Spinner,
  WarningNote,
  errorText,
} from "../_components/ui";

const SECTION = "space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0";
const H3 = "text-xs font-semibold uppercase tracking-wide text-muted-foreground";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={SECTION}>
      <h3 className={H3}>{title}</h3>
      {children}
    </section>
  );
}

/** "Ver" and "Baixar" for one stored version: plain links to the route that checks the role and redirects to a 5-minute private address. */
export function VersionLinks({ versionId }: { versionId: number }) {
  const { t } = useTranslation();
  const href = `/api/admin/financeiro/documentos/${versionId}`;
  return (
    <div className="flex flex-wrap items-center gap-x-4">
      <a href={`${href}?modo=ver`} target="_blank" rel="noopener" className={LINK_BTN}>
        <ExternalLink className="h-3.5 w-3.5" />
        {t("financeiro.documents.detail.view")}
      </a>
      <a href={`${href}?modo=baixar`} target="_blank" rel="noopener" className={LINK_BTN}>
        <Download className="h-3.5 w-3.5" />
        {t("financeiro.documents.detail.download")}
      </a>
    </div>
  );
}

export function DocumentDetailDialog({
  doc,
  expenses,
  suppliers,
  onClose,
}: {
  doc: DocumentView;
  expenses: ExpenseOption[];
  suppliers: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const listId = useId();
  const archived = doc.status === "arquivado";

  // ── Metadata ──
  const [title, setTitle] = useState(doc.title);
  const [docType, setDocType] = useState(doc.docType);
  const [referenceDate, setReferenceDate] = useState(doc.referenceDate ?? "");
  const [competence, setCompetence] = useState(doc.competenceMonth ?? "");
  const [supplier, setSupplier] = useState(doc.supplierName ?? "");
  const [notes, setNotes] = useState(doc.notes ?? "");
  const dirty =
    title !== doc.title ||
    docType !== doc.docType ||
    referenceDate !== (doc.referenceDate ?? "") ||
    competence !== (doc.competenceMonth ?? "") ||
    supplier !== (doc.supplierName ?? "") ||
    notes !== (doc.notes ?? "");

  const [busy, setBusy] = useState<null | "meta" | "replace" | "link">(null);
  const [error, setError] = useState<string | null>(null);

  // ── Replace file ──
  const [file, setFile] = useState<File | null>(null);
  const [replaceReason, setReplaceReason] = useState("");
  const fileId = useId();

  // ── Links ──
  const [search, setSearch] = useState("");
  const [unlinking, setUnlinking] = useState<DocumentLinkView | null>(null);
  const [archiving, setArchiving] = useState(false);

  const activeLinks = doc.links.filter((l) => !l.removedAt);
  const removedLinks = doc.links.filter((l) => l.removedAt);
  const current = doc.versions.find((v) => v.versionNo === doc.currentVersion) ?? doc.versions[0];

  const matches = useMemo(() => {
    const needle = searchKey(search.trim());
    if (needle.length < 2) return [];
    const linked = new Set(doc.links.filter((l) => !l.removedAt && l.entityType === "despesa").map((l) => l.entityId));
    return expenses
      .filter((e) => !linked.has(String(e.id)) && searchKey(`${e.code} ${e.description} ${e.supplierName ?? ""}`).includes(needle))
      .slice(0, 8);
  }, [search, expenses, doc.links]);

  async function guarded(kind: "meta" | "replace" | "link", work: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await work();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(null);
    }
  }

  const saveMeta = () =>
    guarded("meta", async () => {
      const res = await updateDocument({
        id: doc.id,
        title: title.trim(),
        docType,
        referenceDate: referenceDate || null,
        competenceMonth: competence || null,
        supplierName: supplier.trim() || null,
        notes: notes.trim() || null,
      });
      if (!res.ok) return setError(errorText(t, res.error));
      toast.success(t("financeiro.documents.detail.metaSaved"));
      router.refresh();
    });

  const replace = () =>
    guarded("replace", async () => {
      if (!file) return;
      const refused = precheck(file);
      if (refused) return setError(errorText(t, refused));
      if (replaceReason.trim().length < 3) return setError(errorText(t, "reason_required"));
      const started = await startDocumentUpload({ kind: "versao", documentId: doc.id, replaceReason: replaceReason.trim() });
      if (!started.ok) return setError(errorText(t, started.error));
      if (!(await putToSignedUrl(started.signedUrl, file))) return setError(errorText(t, "upload_failed"));
      const done = await finishDocumentUpload(started.path, file.name);
      if (!done.ok) return setError(errorText(t, done.error));
      toast.success(t("financeiro.documents.detail.replaced", { version: done.versionNo }));
      if (done.sameFileAs.length > 0) {
        toast.warning(t("financeiro.upload.sameFile", { codes: [...new Set(done.sameFileAs.map((s) => s.code).filter(Boolean))].join(", ") }));
      }
      setFile(null);
      setReplaceReason("");
      router.refresh();
    });

  const linkExpense = (e: ExpenseOption) =>
    guarded("link", async () => {
      const res = await linkDocument(doc.id, "despesa", String(e.id));
      if (!res.ok) return setError(errorText(t, res.error));
      toast.success(t("financeiro.documents.detail.linked", { code: e.code }));
      setSearch("");
      router.refresh();
    });

  const working = busy !== null;
  return (
    <>
      <ModalShell
        title={`${doc.code} · ${doc.title}`}
        subtitle={
          <span>
            {t(`financeiro.docType.${doc.docType}`, { defaultValue: doc.docType })} · {t("financeiro.documents.versionShort", { n: doc.currentVersion })} ·{" "}
            <span className={archived ? "font-medium text-destructive" : ""}>{archived ? t("financeiro.documents.status.arquivado") : t("financeiro.documents.status.ativo")}</span>
          </span>
        }
        onClose={onClose}
        busy={working}
        size="2xl"
        footer={
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={working}>
            {t("common.close")}
          </button>
        }
      >
        {error && <ErrorAlert>{error}</ErrorAlert>}

        {archived && (
          <WarningNote>
            <p className="font-medium">{t("financeiro.documents.detail.archivedNote")}</p>
            {doc.archiveReason && <p className="mt-1">{t("financeiro.documents.detail.archivedReason", { reason: doc.archiveReason })}</p>}
          </WarningNote>
        )}

        {current && (
          <Section title={t("financeiro.documents.detail.currentFile")}>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-1 p-3">
              <div className="min-w-0">
                <p className="break-all text-sm font-medium text-foreground">{current.originalFilename}</p>
                <p className="text-xs text-muted-foreground">
                  {t("financeiro.documents.versionShort", { n: current.versionNo })} · {fmtBytes(current.sizeBytes)}
                </p>
              </div>
              <VersionLinks versionId={current.id} />
            </div>
          </Section>
        )}

        <Section title={t("financeiro.documents.detail.data")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={t("financeiro.documents.detail.title")} required className="sm:col-span-2">
              <input className={FIELD} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} disabled={working || archived} />
            </FormField>
            <FormField label={t("financeiro.documents.col.type")} required>
              <select className={FIELD} value={docType} onChange={(e) => setDocType(e.target.value)} disabled={working || archived}>
                {DOC_TYPES.map((d) => (
                  <option key={d} value={d}>
                    {t(`financeiro.docType.${d}`)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("financeiro.documents.col.supplier")}>
              <input className={FIELD} list={listId} value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={160} disabled={working || archived} />
            </FormField>
            <datalist id={listId}>
              {suppliers.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            <FormField label={t("financeiro.documents.col.referenceDate")}>
              <input type="date" className={FIELD} value={referenceDate} onChange={(e) => setReferenceDate(e.target.value)} disabled={working || archived} />
            </FormField>
            <FormField label={t("financeiro.documents.col.competence")}>
              <input type="month" className={FIELD} value={competence} onChange={(e) => setCompetence(e.target.value)} disabled={working || archived} />
            </FormField>
            <FormField label={t("financeiro.expenses.form.notes")} className="sm:col-span-2">
              <textarea className={`${FIELD} min-h-20`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={working || archived} />
            </FormField>
          </div>
          {!archived && (
            <button type="button" className={BTN_PRIMARY} onClick={saveMeta} disabled={working || !dirty || !title.trim()}>
              {busy === "meta" && <Spinner />}
              {t("financeiro.documents.detail.saveData")}
            </button>
          )}
          <p className="text-xs text-muted-foreground">
            {t("financeiro.documents.detail.lastChange", { name: doc.updatedByName, date: formatDateTimeBR(doc.updatedAt) })}
          </p>
        </Section>

        <Section title={t("financeiro.documents.detail.versions")}>
          <ul className="space-y-2">
            {doc.versions.map((v) => (
              <li key={v.id} className="rounded-lg border border-border bg-surface-1 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-foreground">
                    {t("financeiro.documents.versionShort", { n: v.versionNo })}
                    {v.versionNo === doc.currentVersion && <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand-text">{t("financeiro.documents.detail.currentBadge")}</span>}
                  </p>
                  <VersionLinks versionId={v.id} />
                </div>
                <dl className="mt-2 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.fileName")}</dt>
                    <dd className="break-all text-foreground">{v.originalFilename}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.fileType")}</dt>
                    <dd className="text-foreground">{v.contentType}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.size")}</dt>
                    <dd className="text-foreground">{fmtBytes(v.sizeBytes)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.uploadedBy")}</dt>
                    <dd className="text-foreground">{v.uploadedByName}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.uploadedAt")}</dt>
                    <dd className="text-foreground">{formatDateTimeBR(v.uploadedAt) || EM_DASH}</dd>
                  </div>
                  {v.replaceReason && (
                    <div className="sm:col-span-2">
                      <dt className="text-muted-foreground">{t("financeiro.documents.detail.replaceReason")}</dt>
                      <dd className="break-words text-foreground">{v.replaceReason}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.fingerprint")}</dt>
                    <dd className="font-mono text-foreground" title={v.sha256}>
                      {shortHash(v.sha256)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.documents.detail.backupAt")}</dt>
                    <dd className="text-foreground">{v.backupCopiedAt ? formatDateTimeBR(v.backupCopiedAt) : t("financeiro.documents.detail.backupPending")}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </Section>

        <Section title={t("financeiro.documents.detail.links")}>
          {activeLinks.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("financeiro.documents.detail.noLinks")}</p>
          ) : (
            <ul className="space-y-2">
              {activeLinks.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-1 p-3">
                  <div className="min-w-0">
                    {l.entityType === "despesa" ? (
                      <Link href={`/admin/financeiro/despesas?q=${encodeURIComponent(l.label)}`} className="text-sm font-medium text-brand-text hover:underline">
                        {l.label}
                      </Link>
                    ) : (
                      <p className="text-sm font-medium text-foreground">{l.label}</p>
                    )}
                    {l.detail && <p className="break-words text-xs text-muted-foreground">{l.detail}</p>}
                  </div>
                  {!archived && (
                    <button type="button" className={LINK_BTN} onClick={() => setUnlinking(l)} disabled={working}>
                      <Unlink className="h-3.5 w-3.5" />
                      {t("financeiro.documents.detail.unlink")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!archived && (
            <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
              <FormField label={t("financeiro.documents.detail.linkToExpense")} hint={t("financeiro.documents.detail.linkToExpenseHint")}>
                <input className={FIELD} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("financeiro.documents.detail.linkSearchPlaceholder")} disabled={working} />
              </FormField>
              {search.trim().length >= 2 && matches.length === 0 && <p className="text-sm text-muted-foreground">{t("financeiro.common.noResults")}</p>}
              {matches.length > 0 && (
                <ul className="space-y-1">
                  {matches.map((e) => (
                    <li key={e.id}>
                      <button
                        type="button"
                        onClick={() => linkExpense(e)}
                        disabled={working}
                        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50"
                      >
                        <span className="min-w-0">
                          <span className="font-medium text-foreground">{e.code}</span>
                          <span className="ml-2 break-words text-muted-foreground">{e.description}</span>
                          <span className="block text-xs text-muted-foreground">
                            {[e.supplierName, fmtDate(e.expenseDate), formatCents(e.amountCents)].filter(Boolean).join(" · ")}
                            {e.status === "cancelada" ? ` · ${t("financeiro.paymentState.cancelada")}` : ""}
                          </span>
                        </span>
                        {busy === "link" ? <Spinner /> : <Link2 className="h-4 w-4 shrink-0 text-brand-text" />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {removedLinks.length > 0 && (
            <details className="text-sm">
              <summary className="min-h-11 cursor-pointer py-2 text-muted-foreground">{t("financeiro.documents.detail.removedLinks", { count: removedLinks.length })}</summary>
              <ul className="space-y-1 pl-1">
                {removedLinks.map((l) => (
                  <li key={l.id} className="break-words text-xs text-muted-foreground">
                    <span className="font-medium">{l.label}</span> · {t("financeiro.documents.detail.removedOn", { date: formatDateTimeBR(l.removedAt) })}
                    {l.removedReason ? ` · ${l.removedReason}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Section>

        {!archived && (
          <Section title={t("financeiro.documents.detail.replace")}>
            <p className="text-sm text-muted-foreground">{t("financeiro.documents.detail.replaceHint")}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label={t("financeiro.documents.detail.newFile")}>
                <input
                  id={fileId}
                  type="file"
                  accept=".pdf,.xml,.jpg,.jpeg,.png"
                  className={`${FIELD} py-2 file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1 file:text-sm`}
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  disabled={working}
                />
              </FormField>
              <FormField label={t("financeiro.documents.detail.replaceReasonLabel")} required hint={t("financeiro.common.reasonHint")}>
                <input className={FIELD} value={replaceReason} onChange={(e) => setReplaceReason(e.target.value)} maxLength={500} disabled={working} />
              </FormField>
            </div>
            <button type="button" className={BTN_SECONDARY} onClick={replace} disabled={working || !file || replaceReason.trim().length < 3}>
              {busy === "replace" && <Spinner />}
              {busy === "replace" ? t("financeiro.upload.sending") : t("financeiro.documents.detail.replaceAction")}
            </button>
          </Section>
        )}

        {!archived && (
          <Section title={t("financeiro.documents.detail.archive")}>
            <p className="text-sm text-muted-foreground">{t("financeiro.documents.detail.archiveHint")}</p>
            <button type="button" className={BTN_SECONDARY} onClick={() => setArchiving(true)} disabled={working}>
              <Archive className="h-4 w-4" />
              {t("financeiro.documents.detail.archiveAction")}
            </button>
          </Section>
        )}

      </ModalShell>

      {unlinking && (
        <ReasonDialog
          title={t("financeiro.documents.detail.unlinkTitle")}
          subtitle={`${doc.code} → ${unlinking.label}`}
          description={t("financeiro.documents.detail.unlinkDescription")}
          label={t("financeiro.documents.detail.unlinkReason")}
          confirmLabel={t("financeiro.documents.detail.unlink")}
          destructive
          onConfirm={(reason) => unlinkDocument(unlinking.id, reason)}
          onClose={() => setUnlinking(null)}
          onDone={() => {
            setUnlinking(null);
            toast.success(t("financeiro.documents.detail.unlinked"));
            router.refresh();
          }}
        />
      )}
      {archiving && (
        <ReasonDialog
          title={t("financeiro.documents.detail.archiveTitle")}
          subtitle={`${doc.code} · ${doc.title}`}
          description={t("financeiro.documents.detail.archiveDescription")}
          label={t("financeiro.documents.detail.archiveReason")}
          confirmLabel={t("financeiro.documents.detail.archiveAction")}
          destructive
          onConfirm={(reason) => archiveDocument(doc.id, reason)}
          onClose={() => setArchiving(false)}
          onDone={() => {
            setArchiving(false);
            toast.success(t("financeiro.documents.detail.archived"));
            router.refresh();
          }}
        />
      )}
    </>
  );
}
