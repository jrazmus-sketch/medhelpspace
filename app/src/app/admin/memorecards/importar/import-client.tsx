"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { unzip } from "fflate";
import { ArrowLeft, Upload } from "lucide-react";
import {
  MAX_DRAFT_CARDS,
  MAX_IMAGE_BYTES,
  UPLOAD_ERROR_KEY,
  sniffImageMime,
  type MemorecardDraftCard,
} from "@/lib/memorecards-drafts-shared";
import { MAX_ZIP_BYTES, MAX_ZIP_IMAGES, layoutOfZip, type ZipFolder } from "@/lib/import/memorecards-zip";
import {
  analyzeMemorecardsZip,
  recordMemorecardsImport,
  type MemorecardsFolderAnalysis,
} from "@/actions/importacao-memorecards";
import { saveMemorecardDraft, uploadMemorecardDraftImage } from "@/actions/memorecard-drafts";

// Importação I6 (Karina 2026-12-13, test environment). The .zip is opened HERE, in the browser: each image is checked
// (real WebP / PNG / JPEG, ≤ 10 MB), measured and hashed; the server only receives the list, matches the folders to
// existing themes and compares with the published cards. "Criar rascunhos" sends only the NEW images (protected
// bucket) and saves each theme's list as its draft; nothing published changes.

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const btnGhost = `${btn} border border-border hover:bg-accent`;
const warnText = "text-amber-700 dark:text-amber-300";

type LocalImage = { order: number; filename: string; sha256: string; width: number; height: number; bytes: Uint8Array; mime: string; url: string };
type LocalFolder = { layout: ZipFolder; images: LocalImage[]; badFiles: string[] };
type FileInfo = { name: string; size: number; sha256: string };
type ThemeOutcome = { folder: string; topicId: number; title: string; ok: boolean; error?: string };

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));

async function measure(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const size = { width: bmp.width, height: bmp.height };
    bmp.close();
    return size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null;
  }
}

function unzipAsync(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => unzip(data, (err, out) => (err ? reject(err) : resolve(out))));
}

const writable = (a: MemorecardsFolderAnalysis | undefined, local: LocalFolder | undefined) =>
  !!a && !!local && (a.state === "novo" || a.state === "alterado") && local.layout.issues.length === 0 && local.badFiles.length === 0;

export function MemorecardsImportClient() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<null | "reading" | "analyzing" | "writing">(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<FileInfo | null>(null);
  const [folders, setFolders] = useState<LocalFolder[]>([]);
  const [loose, setLoose] = useState<string[]>([]);
  const [analysis, setAnalysis] = useState<MemorecardsFolderAnalysis[] | null>(null);
  const [previous, setPrevious] = useState<{ id: number; createdAt: string }[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<string>("");
  const [outcomes, setOutcomes] = useState<ThemeOutcome[] | null>(null);
  const [importId, setImportId] = useState<number | null>(null);
  const urls = useRef<string[]>([]);

  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  function reset() {
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current = [];
    setFile(null);
    setFolders([]);
    setLoose([]);
    setAnalysis(null);
    setPrevious([]);
    setSelected(new Set());
    setOutcomes(null);
    setImportId(null);
    setError(null);
    setProgress("");
  }

  async function onFile(f: File | undefined) {
    reset();
    if (!f) return;
    if (!/\.zip$/i.test(f.name)) return setError(t("memorecardsAdmin.import.errorNotZip"));
    if (f.size > MAX_ZIP_BYTES) return setError(t("memorecardsAdmin.import.errorZipTooLarge"));
    setBusy("reading");
    try {
      const data = new Uint8Array(await f.arrayBuffer());
      const info: FileInfo = { name: f.name, size: f.size, sha256: await sha256(data) };
      let entries: Record<string, Uint8Array>;
      try {
        entries = await unzipAsync(data);
      } catch {
        setBusy(null);
        return setError(t("memorecardsAdmin.import.errorBadZip"));
      }
      const layout = layoutOfZip(Object.entries(entries).map(([path, bytes]) => ({ path, size: bytes.length })), MAX_DRAFT_CARDS);
      const total = layout.folders.reduce((n, fo) => n + fo.images.length, 0);
      if (total === 0) {
        setBusy(null);
        setLoose(layout.looseFiles);
        return setError(t("memorecardsAdmin.import.errorNoImages"));
      }
      if (total > MAX_ZIP_IMAGES) {
        setBusy(null);
        return setError(t("memorecardsAdmin.import.errorTooManyImages", { count: total, max: MAX_ZIP_IMAGES }));
      }
      const local: LocalFolder[] = [];
      let done = 0;
      for (const fo of layout.folders) {
        const images: LocalImage[] = [];
        const badFiles: string[] = [];
        for (const im of fo.images) {
          done += 1;
          setProgress(t("memorecardsAdmin.import.readingProgress", { done, total }));
          const bytes = entries[im.path];
          const mime = sniffImageMime(bytes);
          const blob = mime ? new Blob([bytes as BlobPart], { type: mime }) : null;
          const size = blob && bytes.length <= MAX_IMAGE_BYTES ? await measure(blob) : null;
          if (!mime || !blob || !size) {
            badFiles.push(im.filename);
            continue;
          }
          const url = URL.createObjectURL(blob);
          urls.current.push(url);
          images.push({ order: im.order, filename: im.filename, sha256: await sha256(bytes), ...size, bytes, mime, url });
        }
        local.push({ layout: fo, images, badFiles });
      }
      setFile(info);
      setFolders(local);
      setLoose(layout.looseFiles);
      setProgress("");
      setBusy("analyzing");
      const analyzable = local.filter((l) => l.images.length > 0);
      const res = analyzable.length
        ? await analyzeMemorecardsZip({
            fileSha256: info.sha256,
            folders: analyzable.map((l) => ({
              name: l.layout.name,
              images: l.images.map(({ order, filename, sha256: s, width, height }) => ({ order, filename, sha256: s, width, height })),
            })),
          })
        : { ok: true as const, folders: [] as MemorecardsFolderAnalysis[], previousImports: [] as { id: number; createdAt: string }[] };
      if (!res.ok) {
        setBusy(null);
        return setError(t(`memorecardsAdmin.import.error_${res.error}`));
      }
      setAnalysis(res.folders);
      setPrevious(res.previousImports);
      const byName = new Map(local.map((l) => [l.layout.name, l]));
      setSelected(new Set(res.folders.filter((a) => writable(a, byName.get(a.folder))).map((a) => a.folder)));
    } catch {
      setError(t("memorecardsAdmin.import.error_FAILED"));
    }
    setBusy(null);
  }

  async function createDrafts() {
    if (!file || !analysis) return;
    const byName = new Map(folders.map((l) => [l.layout.name, l]));
    const chosen = analysis.filter((a) => selected.has(a.folder) && writable(a, byName.get(a.folder)));
    if (chosen.length === 0) return;
    setBusy("writing");
    setError(null);
    const results: ThemeOutcome[] = [];
    for (const [i, a] of chosen.entries()) {
      if (a.state !== "novo" && a.state !== "alterado") continue;
      const local = byName.get(a.folder)!;
      setProgress(t("memorecardsAdmin.import.writingProgress", { done: i + 1, total: chosen.length, theme: a.theme.title }));
      const cards: MemorecardDraftCard[] = [];
      let failed: string | undefined;
      for (const c of a.cards) {
        if (c.kind === "kept") {
          cards.push({ image_url: c.image_url, width: c.width, height: c.height });
          continue;
        }
        const im = local.images.find((x) => x.sha256 === c.sha256 && x.filename === c.filename);
        if (!im) {
          failed = t("memorecardsAdmin.errorFailed");
          break;
        }
        const fd = new FormData();
        fd.set("topicId", String(a.theme.id));
        fd.set("width", String(im.width));
        fd.set("height", String(im.height));
        fd.set("file", new File([im.bytes as BlobPart], im.filename, { type: im.mime }));
        const up = await uploadMemorecardDraftImage(fd);
        if (!up.ok) {
          failed = `${im.filename}: ${t(`memorecardsAdmin.${UPLOAD_ERROR_KEY[up.error]}`)}`;
          break;
        }
        cards.push(up.card);
      }
      if (!failed) {
        const saved = await saveMemorecardDraft(a.theme.id, cards, 0);
        if (!saved.ok) failed = saved.error === "DRAFT_CHANGED" ? t("memorecardsAdmin.import.errorDraftAppeared") : t("memorecardsAdmin.errorFailed");
      }
      results.push({ folder: a.folder, topicId: a.theme.id, title: a.theme.title, ok: !failed, error: failed });
    }
    const created = results.filter((r) => r.ok);
    if (created.length > 0) {
      const rec = await recordMemorecardsImport({
        fileName: file.name,
        fileSha256: file.sha256,
        fileSize: file.size,
        skipped: folders.length - created.length,
        themes: created.map((r) => {
          const a = analysis.find((x) => x.folder === r.folder);
          const n = a && (a.state === "novo" || a.state === "alterado") ? a : null;
          return { topicId: r.topicId, folder: r.folder, kept: n?.kept ?? 0, added: n?.added ?? 0, removed: n?.removed ?? 0 };
        }),
      });
      if (rec.ok) setImportId(rec.importId);
    }
    setOutcomes(results);
    setProgress("");
    setBusy(null);
  }

  const byName = new Map(folders.map((l) => [l.layout.name, l]));
  const ready = analysis?.filter((a) => selected.has(a.folder) && writable(a, byName.get(a.folder))).length ?? 0;
  const noImageFolders = folders.filter((l) => l.images.length === 0);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <Link href="/admin/memorecards" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" aria-hidden /> {t("memorecardsAdmin.backToList")}
        </Link>
        <h1 className="text-2xl font-bold">{t("memorecardsAdmin.import.title")}</h1>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("memorecardsAdmin.import.intro")}</p>
        <ul className="mt-2 max-w-prose list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>{t("memorecardsAdmin.import.ruleFolder")}</li>
          <li>{t("memorecardsAdmin.import.ruleOrder")}</li>
          <li>{t("memorecardsAdmin.import.ruleDraft")}</li>
        </ul>
      </div>

      <label className={`${btnGhost} cursor-pointer`} data-testid="zip-input-label">
        <Upload className="h-4 w-4" aria-hidden />
        {t("memorecardsAdmin.import.chooseZip")}
        <input
          type="file"
          accept=".zip,application/zip"
          className="sr-only"
          disabled={busy !== null}
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </label>

      {busy && (
        <p className="text-sm text-muted-foreground" role="status">
          {progress || t(`memorecardsAdmin.import.busy_${busy}`)}
        </p>
      )}
      {error && <p className={`text-sm ${warnText}`} role="alert">{error}</p>}

      {file && analysis && !outcomes && (
        <section className="space-y-3">
          <p className="break-words text-sm">
            <span className="font-medium">{file.name}</span> ·{" "}
            {t("memorecardsAdmin.import.summary", { folders: folders.length, ready: analysis.filter((a) => writable(a, byName.get(a.folder))).length })}
          </p>
          {previous.length > 0 && (
            <p className={`text-sm ${warnText}`}>
              {t("memorecardsAdmin.import.previous", { ids: previous.map((p) => `#${p.id}`).join(", ") })}
            </p>
          )}
          {loose.length > 0 && <p className={`break-words text-sm ${warnText}`}>{t("memorecardsAdmin.import.looseFiles", { files: loose.slice(0, 10).join(", ") })}</p>}
          {noImageFolders.map((l) => (
            <FolderIssues key={l.layout.name} local={l} title={l.layout.name} />
          ))}

          <ul className="space-y-3">
            {analysis.map((a) => {
              const local = byName.get(a.folder);
              const canWrite = writable(a, local);
              return (
                <li key={a.folder} className="rounded-xl border border-border bg-surface-1 p-3 sm:p-4" data-testid="zip-folder">
                  <div className="flex flex-wrap items-start gap-3">
                    <label className="-my-2.5 -ml-2.5 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      aria-label={t("memorecardsAdmin.import.selectAria", { folder: a.folder })}
                      disabled={!canWrite || busy !== null}
                      checked={canWrite && selected.has(a.folder)}
                      onChange={(e) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(a.folder);
                          else n.delete(a.folder);
                          return n;
                        })
                      }
                    />
                    </label>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="break-words font-semibold">
                        {a.folder}
                        {"theme" in a && a.theme.title !== a.folder && (
                          <span className="font-normal text-muted-foreground"> → {a.theme.title}</span>
                        )}
                      </p>
                      <p className="text-sm">
                        <StateBadge state={local && (local.layout.issues.length > 0 || local.badFiles.length > 0) ? "conferencia" : a.state} />
                        <span className="ml-2 text-muted-foreground">{detailLine(a, t)}</span>
                      </p>
                      {a.state === "ambiguo" && (
                        <p className={`text-sm ${warnText}`}>{t("memorecardsAdmin.import.ambiguous", { themes: a.themes.map((x) => `${x.title} (#${x.id})`).join(", ") })}</p>
                      )}
                      {a.state === "sem_tema" && <p className={`text-sm ${warnText}`}>{t("memorecardsAdmin.import.noTheme")}</p>}
                      {a.state === "rascunho_em_andamento" && (
                        <p className={`text-sm ${warnText}`}>
                          {t("memorecardsAdmin.import.draftOpen")}{" "}
                          <Link className="underline" href={`/admin/memorecards/${a.theme.id}`}>{t("memorecardsAdmin.import.openEditor")}</Link>
                        </p>
                      )}
                      {"themeStatus" in a && a.themeStatus !== "publish" && (
                        <p className="text-xs text-muted-foreground">{t("memorecardsAdmin.themeNotPublished")}</p>
                      )}
                      {local && <FolderIssues local={local} />}
                    </div>
                  </div>
                  {"cards" in a && local && (
                    <ol className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label={t("memorecardsAdmin.import.sequenceAria", { folder: a.folder })}>
                      {a.cards.map((c, i) => {
                        const src = c.kind === "kept" ? c.image_url : local.images.find((x) => x.sha256 === c.sha256 && x.filename === c.filename)?.url;
                        return (
                          <li key={`${c.filename}-${i}`} className="w-20 shrink-0 text-center">
                            {src && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={src} alt="" className="h-24 w-20 rounded-md border border-border bg-surface-2 object-contain" loading="lazy" />
                            )}
                            <span className="mt-1 block text-xs tabular-nums">{i + 1}</span>
                            <span className={`block text-xs ${c.kind === "new" ? "font-medium text-brand-text" : "text-muted-foreground"}`}>
                              {c.kind === "new" ? t("memorecardsAdmin.badgeNew") : t("memorecardsAdmin.badgePublished")}
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-border bg-background py-3">
            <button type="button" className={btnPrimary} disabled={ready === 0 || busy !== null} onClick={() => void createDrafts()}>
              {t("memorecardsAdmin.import.createDrafts", { count: ready })}
            </button>
            <button type="button" className={btnGhost} disabled={busy !== null} onClick={reset}>
              {t("memorecardsAdmin.cancel")}
            </button>
            <p className="basis-full text-xs text-muted-foreground">{t("memorecardsAdmin.import.createHint")}</p>
          </div>
        </section>
      )}

      {outcomes && (
        <section className="space-y-3" data-testid="zip-outcomes">
          <h2 className="text-lg font-semibold">{t("memorecardsAdmin.import.doneTitle")}</h2>
          {importId != null && <p className="text-sm text-muted-foreground">{t("memorecardsAdmin.import.logged", { id: importId })}</p>}
          <ul className="divide-y divide-border rounded-xl border border-border">
            {outcomes.map((o) => (
              <li key={o.folder} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words font-medium">{o.title}</span>
                {o.ok ? (
                  <>
                    <Link className={btnGhost} href={`/admin/memorecards/${o.topicId}`}>{t("memorecardsAdmin.import.openEditor")}</Link>
                    <Link className={btnGhost} href={`/admin/memorecards/${o.topicId}/previa`}>{t("memorecardsAdmin.preview")}</Link>
                  </>
                ) : (
                  <span className={`basis-full ${warnText}`}>{o.error}</span>
                )}
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted-foreground">{t("memorecardsAdmin.import.doneHint")}</p>
          <button type="button" className={btnGhost} onClick={reset}>{t("memorecardsAdmin.import.another")}</button>
        </section>
      )}
    </div>
  );
}

type T = ReturnType<typeof useTranslation>["t"];

function detailLine(a: MemorecardsFolderAnalysis, t: T): string {
  if ("cards" in a) {
    return t("memorecardsAdmin.import.counts", { cards: a.cards.length, published: a.publishedCount, kept: a.kept, added: a.added, removed: a.removed });
  }
  if (a.state === "rascunho_em_andamento") return t("memorecardsAdmin.cardCount", { count: a.publishedCount });
  return "";
}

function StateBadge({ state }: { state: string }) {
  const { t } = useTranslation();
  const tone =
    state === "novo" || state === "alterado"
      ? "bg-brand-muted text-brand-text"
      : state === "sem_alteracoes"
        ? "bg-surface-2 text-muted-foreground"
        : "bg-surface-2 text-amber-700 dark:text-amber-300";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{t(`memorecardsAdmin.import.state_${state}`)}</span>;
}

function FolderIssues({ local, title }: { local: LocalFolder; title?: string }) {
  const { t } = useTranslation();
  const lines = [
    ...local.layout.issues.map((i) => t(`memorecardsAdmin.import.issue_${i.code}`, { files: i.files.slice(0, 8).join(", "), max: MAX_DRAFT_CARDS })),
    ...(local.badFiles.length ? [t("memorecardsAdmin.import.issue_BAD_IMAGE", { files: local.badFiles.slice(0, 8).join(", ") })] : []),
  ];
  if (lines.length === 0 && !title) return null;
  return (
    <div className={title ? "rounded-xl border border-border bg-surface-1 p-3 text-sm" : "text-sm"}>
      {title && (
        <p className="break-words font-semibold">
          {title} <StateBadge state="conferencia" />
        </p>
      )}
      {lines.map((l) => (
        <p key={l} className={`break-words ${warnText}`}>{l}</p>
      ))}
      {title && lines.length === 0 && <p className={warnText}>{t("memorecardsAdmin.import.issue_EMPTY")}</p>}
    </div>
  );
}
