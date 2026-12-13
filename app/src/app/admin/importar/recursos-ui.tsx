"use client";

// Importação I4 / I5 — pieces shared by the Pegada INEP / Mini Simulados / Simulados 100Q, Flashcards and AudioCards
// panels (Karina 2026-12-13). The official-questions screen keeps its own copies (importar-client.tsx) so that screen
// is not touched beyond the resource select.

import { createContext } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { CircleAlert, Download, Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { safe } from "@/lib/sanitize";
import { IMPORT_IMAGE_SCHEME } from "@/lib/import/questoes-oficiais";
import type { DocxDocument, DocxImage, DocxParagraph } from "@/lib/import/docx-reader";

// Every importable resource, in the order the select lists them (I1 questions, I4 simulados, I2/I3 lessons, I5 cards and
// audio, I6 MemoreCards — whose .zip import lives on the MemoreCards page).
export const RESOURCE_KEYS = [
  "questoes_oficiais", "pegada_inep", "mini_simulados", "simulados_100q",
  "resumos", "revalida_up", "formula", "paginas_60d", "medvoice",
  "flashcards", "audiocards", "memorecards",
] as const;
const LESSON_KEYS = new Set<string>(["resumos", "revalida_up", "formula", "paginas_60d", "medvoice"]);
export type ResourceKey = (typeof RESOURCE_KEYS)[number];

export const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50";
export const btnPrimary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
export const btnGhost = `${btn} border border-border hover:bg-accent`;
export const warnText = "text-amber-700 dark:text-amber-300";
export const selectCls = "min-h-11 w-full rounded-lg border border-input bg-background px-3";

export type ItemStatus = "novo" | "alterado" | "sem_alteracoes" | "conferencia" | "erro";
export const STATUS_ORDER: ItemStatus[] = ["novo", "alterado", "sem_alteracoes", "conferencia", "erro"];
export const STATUS_CLASS: Record<ItemStatus, string> = {
  novo: "border-brand text-brand-text",
  alterado: "border-foreground/40 text-foreground",
  sem_alteracoes: "border-border text-muted-foreground",
  conferencia: `border-amber-600 ${warnText}`,
  erro: "border-destructive text-destructive",
};

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function base64Of(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Every image of the document, by hash (paragraphs and table cells). */
export function imagesOf(doc: DocxDocument): Map<string, DocxImage> {
  const out = new Map<string, DocxImage>();
  const para = (p: DocxParagraph) => {
    for (const im of p.images) out.set(im.sha256, im);
  };
  for (const b of doc.blocks) {
    if (b.kind === "p") para(b);
    else for (const r of b.rows) for (const c of r.cells) for (const p of c.paragraphs) para(p);
  }
  return out;
}

// ── the figures of the file being imported, shown in the comparison before anything is stored ──

export const FiguresContext = createContext<Map<string, DocxImage>>(new Map());
const PLACEHOLDER_SRC_RE = new RegExp(`${IMPORT_IMAGE_SCHEME}([0-9a-zA-Z]+)`, "g");

export function figureDataUrl(all: Map<string, DocxImage>, sha: string): string {
  const im = all.get(sha);
  return im?.bytes ? `data:${im.contentType};base64,${base64Of(im.bytes)}` : "";
}

/** A placeholder of the file's figure becomes the figure itself (comparison only; never sent anywhere). */
export function withFigures(html: string, all: Map<string, DocxImage>): string {
  return html.replace(PLACEHOLDER_SRC_RE, (_m, sha: string) => figureDataUrl(all, sha));
}

/** Sanitized HTML, rendered with the student page's own classes. */
export function Html({ html, className }: { html: string; className?: string }) {
  const props = { ["dangerously" + "SetInnerHTML"]: { __html: safe(html) } } as React.HTMLAttributes<HTMLDivElement>;
  return <div className={className} {...props} />;
}

// ── texts ──

const TOKEN_PARAMS = ["format", "where", "role", "what", "block"];

/**
 * Translates an issue: `importacao.<ns>.issues.<CODE>`; the params named format / where / role / what / block carry a
 * token ("stem"), translated first from the resource's own tokens, then from the official-questions ones.
 */
export function useIssueText(ns: string) {
  const { t } = useTranslation();
  return (code: string, params?: Record<string, string | number>) => {
    const p: Record<string, string | number> = { ...(params ?? {}) };
    for (const k of TOKEN_PARAMS) {
      const v = p[k];
      if (typeof v === "string") {
        const shared = t(`importacao.tokens.${k}.${v}`, { defaultValue: v });
        p[k] = t(`importacao.${ns}.tokens.${k}.${v}`, { defaultValue: shared });
      }
    }
    if (typeof p.text === "string" && (p.text === "[table]" || p.text === "[image]")) p.text = t(`importacao.tokens.where.${p.text}`, { defaultValue: p.text });
    return t(`importacao.${ns}.issues.${code}`, { ...p, defaultValue: code });
  };
}

export function IssueIcon({ severity }: { severity: "erro" | "conferencia" | "info" }) {
  return severity === "erro" ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : severity === "conferencia" ? <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />;
}

export function IssueLines({ issues, text }: { issues: { severity: "erro" | "conferencia" | "info"; issue: { code: string; params?: Record<string, string | number> } }[]; text: (code: string, params?: Record<string, string | number>) => string }) {
  if (issues.length === 0) return null;
  return (
    <ul className="space-y-0.5 text-sm">
      {issues.map((i, k) => (
        <li key={k} className={cn("flex gap-1.5", i.severity === "erro" ? "text-destructive" : i.severity === "conferencia" ? warnText : "text-muted-foreground")}>
          <IssueIcon severity={i.severity} />
          <span className="break-words">{text(i.issue.code, i.issue.params)}</span>
        </li>
      ))}
    </ul>
  );
}

export function StatusBadge({ status }: { status: ItemStatus }) {
  const { t } = useTranslation();
  return <span className={cn("rounded-full border px-2.5 py-1 text-xs font-medium", STATUS_CLASS[status])}>{t(`importacao.status.${status}`)}</span>;
}

/** The resource list. The official questions are the screen's own; the other resources are the panels of this folder. */
export function ResourceSelect({ value, onChange }: { value: ResourceKey; onChange: (r: ResourceKey) => void }) {
  const { t } = useTranslation();
  return (
    <label className="space-y-1 text-sm">
      <span className="font-medium">{t("importacao.resource")}</span>
      <select className={selectCls} value={value} onChange={(e) => onChange(e.target.value as ResourceKey)}>
        {RESOURCE_KEYS.map((k) => (
          <option key={k} value={k}>{LESSON_KEYS.has(k) ? t(`importacaoLicoes.resources.${k}`) : t(`importacao.recursos.${k}`)}</option>
        ))}
      </select>
      <span className="block text-xs text-muted-foreground">
        {LESSON_KEYS.has(value) ? t(`importacaoLicoes.resourceHint.${value}`) : t(`importacao.recursos.hint.${value}`)}
      </span>
    </label>
  );
}

/** "Modelos e orientações" of a resource: the files come from /admin/importar/modelos/<name>. */
export function DownloadsBox({ ns, files, version, templateId }: { ns: string; files: readonly { name: string; kind: string }[]; version: number; templateId: string }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-sm font-medium">{t("importacao.downloads.title")}</p>
      <div className="flex flex-wrap gap-2">
        {files.map((f) => (
          <a key={f.name} className={btnGhost} href={`/admin/importar/modelos/${f.name}`} download>
            <Download className="h-4 w-4" />
            {t(`importacao.${ns}.downloads.${f.kind}`)}
          </a>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("importacao.recursos.templateVersion", { template: templateId, version })}</p>
    </div>
  );
}

export type HistoryRow = { id: number; createdAt: string; fileName: string; mode: "individual" | "lote"; status: string; pages: number; published: number; drafts: number; resource: string };
