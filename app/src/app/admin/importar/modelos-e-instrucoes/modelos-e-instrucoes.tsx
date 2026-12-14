"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { ArrowLeft, Download, Table2, Upload } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isLessonResource } from "@/lib/import/licoes/recursos";
import {
  DOWNLOAD_KINDS,
  GENERAL_GUIDE_DOWNLOAD,
  MODELOS_KEYS,
  MODELOS_RESOURCES,
  THEMES_DOWNLOAD,
  ZIP_IMPORTS,
  ZIP_TREES,
  type ModelosResource,
} from "@/lib/import/modelos-catalogo";

// Modelos e instruções de importação (Karina 2026-12-14, item 6). Every number and file name on this page comes from
// lib/import/modelos-catalogo.ts, which reads the importers' own constants; the words are importacao.modelos.* in the
// admin locale files. Mobile first: stacked cards, no wide tables, buttons at least 44 px tall.

const DOWNLOAD_BASE = "/admin/importar/modelos/";

function btnClass(variant: "default" | "outline") {
  return cn(buttonVariants({ variant }), "h-auto min-h-11 gap-2 whitespace-normal px-3.5 py-2 text-center");
}

function DownloadLink({ name, label, variant = "outline" }: { name: string; label: string; variant?: "default" | "outline" }) {
  return (
    <a className={btnClass(variant)} href={`${DOWNLOAD_BASE}${name}`} download>
      <Download className="h-4 w-4" aria-hidden />
      {label}
    </a>
  );
}

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="scroll-mt-4 text-xl font-semibold">
      {children}
    </h2>
  );
}

function ResourceCard({ r }: { r: ModelosResource }) {
  const { t } = useTranslation();
  const base = `importacao.modelos.resources.items.${r.key}`;
  const files = DOWNLOAD_KINDS.filter((k) => r.files[k]);
  return (
    <li id={`recurso-${r.key}`} className="scroll-mt-4 space-y-3 rounded-xl border border-border bg-surface-1 p-4" data-testid="modelos-resource" data-resource={r.key}>
      <div className="space-y-1">
        <h3 className="break-words text-lg font-semibold">{isLessonResource(r.key) ? t(`importacaoLicoes.resources.${r.key}`) : t(`importacao.recursos.${r.key}`)}</h3>
        <p className="text-sm">
          <span className="inline-block rounded-full border border-border px-2.5 py-0.5 text-xs">{t(`importacao.modelos.resources.format.${r.format}`)}</span>
          {r.template && (
            <span className="ml-2 text-xs text-muted-foreground">
              {t("importacao.recursos.templateVersion", { template: r.template.id, version: r.template.version })}
            </span>
          )}
        </p>
      </div>
      <dl className="space-y-3 text-sm">
        {MODELOS_KEYS.fields.map((f) => (
          <div key={f}>
            <dt className="font-medium">{t(`importacao.modelos.resources.labels.${f}`)}</dt>
            <dd className="mt-0.5 max-w-prose break-words leading-relaxed">{t(`${base}.${f}`, r.limits)}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-sm font-medium">{t("importacao.modelos.resources.labels.files")}</p>
        {files.length ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {files.map((k) => (
              <DownloadLink key={k} name={r.files[k] as string} label={t(`importacao.downloads.${k}`)} />
            ))}
          </div>
        ) : (
          <p className="max-w-prose text-sm text-muted-foreground">{t("importacao.modelos.resources.noFiles")}</p>
        )}
        <div>
          <Link href={r.href} className={btnClass("outline")}>
            <Upload className="h-4 w-4" aria-hidden />
            {r.key === "memorecards" ? t("importacao.modelos.resources.openMemorecards") : t("importacao.modelos.resources.open")}
          </Link>
        </div>
      </div>
    </li>
  );
}

function ZipBlock({ zip }: { zip: (typeof ZIP_IMPORTS)[number] }) {
  const { t } = useTranslation();
  const limits = MODELOS_RESOURCES.find((r) => r.key === zip)?.limits ?? {};
  return (
    <li className="space-y-3 rounded-xl border border-border bg-surface-1 p-4" data-testid="modelos-zip" data-zip={zip}>
      <h3 className="text-lg font-semibold">{t(`importacao.modelos.zip.${zip}.title`)}</h3>
      <div>
        <p className="text-sm font-medium">{t("importacao.modelos.zip.structure")}</p>
        <pre className="mt-1 max-w-full overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs leading-relaxed">{ZIP_TREES[zip]}</pre>
      </div>
      <div>
        <p className="text-sm font-medium">{t("importacao.modelos.zip.rulesTitle")}</p>
        <ul className="mt-1 max-w-prose list-disc space-y-1.5 pl-5 text-sm leading-relaxed">
          {MODELOS_KEYS.zipRules[zip].map((k) => (
            <li key={k} className="break-words">
              {t(`importacao.modelos.zip.${zip}.rules.${k}`, limits)}
            </li>
          ))}
        </ul>
      </div>
    </li>
  );
}

function BulletList({ prefix, keys, values }: { prefix: string; keys: readonly string[]; values?: Record<string, number> }) {
  const { t } = useTranslation();
  return (
    <ul className="max-w-prose list-disc space-y-2 pl-5 text-sm leading-relaxed">
      {keys.map((k) => (
        <li key={k} className="break-words">
          {t(`${prefix}.${k}`, values)}
        </li>
      ))}
    </ul>
  );
}

export function ModelosEInstrucoes() {
  const { t } = useTranslation();
  const imageMb = MODELOS_RESOURCES[0].limits.mb;
  return (
    <div className="mx-auto max-w-4xl space-y-8" data-testid="modelos-page">
      <header className="space-y-3">
        <Link href="/admin/importar" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" aria-hidden /> {t("importacao.modelos.back")}
        </Link>
        <h1 className="text-2xl font-bold">{t("importacao.modelos.title")}</h1>
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{t("importacao.modelos.subtitle")}</p>
      </header>

      <section className="space-y-3 rounded-xl border border-brand bg-surface-1 p-4" aria-labelledby="modelos-quick">
        <h2 id="modelos-quick" className="text-lg font-semibold">
          {t("importacao.modelos.quick.title")}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <DownloadLink name={GENERAL_GUIDE_DOWNLOAD} label={t("importacao.modelos.quick.guide")} variant="default" />
            <p className="text-sm text-muted-foreground">{t("importacao.modelos.quick.guideNote")}</p>
          </div>
          <div className="space-y-2">
            <a className={btnClass("outline")} href={`${DOWNLOAD_BASE}${THEMES_DOWNLOAD}`} download>
              <Table2 className="h-4 w-4" aria-hidden />
              {t("importacao.modelos.quick.themes")}
            </a>
            <p className="text-sm text-muted-foreground">{t("importacao.modelos.quick.themesNote")}</p>
          </div>
        </div>
        <nav aria-label={t("importacao.modelos.quick.toc")} className="border-t border-border pt-3">
          <p className="text-sm font-medium">{t("importacao.modelos.quick.toc")}</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {MODELOS_KEYS.jump.map((k) => (
              <li key={k}>
                <a href={`#${k}`} className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm hover:bg-accent">
                  {t(`importacao.modelos.quick.jump.${k}`)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </section>

      <section className="space-y-3">
        <H2 id="flow">{t("importacao.modelos.flow.title")}</H2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.flow.intro")}</p>
        <ol className="max-w-prose list-decimal space-y-2 pl-5 text-sm leading-relaxed">
          {MODELOS_KEYS.steps.map((k) => (
            <li key={k} className="break-words">
              {t(`importacao.modelos.flow.steps.${k}`)}
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-3">
        <H2 id="identify">{t("importacao.modelos.identify.title")}</H2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.identify.intro")}</p>
        <BulletList prefix="importacao.modelos.identify.points" keys={MODELOS_KEYS.identify} />
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.identify.themes")}</p>
        <div>
          <a className={btnClass("outline")} href={`${DOWNLOAD_BASE}${THEMES_DOWNLOAD}`} download>
            <Table2 className="h-4 w-4" aria-hidden />
            {t("importacao.downloads.temas")}
          </a>
        </div>
      </section>

      <section className="space-y-3">
        <H2 id="resources">{t("importacao.modelos.resources.title")}</H2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.resources.intro")}</p>
        <ul className="space-y-4">
          {MODELOS_RESOURCES.map((r) => (
            <ResourceCard key={r.key} r={r} />
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <H2 id="zip">{t("importacao.modelos.zip.title")}</H2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.zip.intro")}</p>
        <ul className="space-y-4">
          {ZIP_IMPORTS.map((z) => (
            <ZipBlock key={z} zip={z} />
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <H2 id="naming">{t("importacao.modelos.naming.title")}</H2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.naming.intro")}</p>
        <dl className="space-y-3 rounded-xl border border-border bg-surface-1 p-4 text-sm">
          {MODELOS_KEYS.naming.map((k) => (
            <div key={k}>
              <dt className="font-medium">{t(`importacao.modelos.naming.rows.${k}.label`)}</dt>
              <dd className="mt-0.5 max-w-prose break-words leading-relaxed">{t(`importacao.modelos.naming.rows.${k}.text`, { mb: imageMb })}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="space-y-3">
        <H2 id="modes">{t("importacao.modelos.modes.title")}</H2>
        <BulletList prefix="importacao.modelos.modes.points" keys={MODELOS_KEYS.modes} />
      </section>

      <section className="space-y-3">
        <H2 id="divergences">{t("importacao.modelos.divergences.title")}</H2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.divergences.intro")}</p>
        <dl className="space-y-2 rounded-xl border border-border bg-surface-1 p-4 text-sm">
          {MODELOS_KEYS.statuses.map((k) => (
            <div key={k}>
              <dt className="font-medium">{t(`importacao.status.${k}`)}</dt>
              <dd className="max-w-prose break-words leading-relaxed">{t(`importacao.modelos.divergences.status.${k}`)}</dd>
            </div>
          ))}
        </dl>
        <BulletList prefix="importacao.modelos.divergences.points" keys={MODELOS_KEYS.divergences} />
      </section>

      <section className="space-y-3">
        <H2 id="publish">{t("importacao.modelos.publish.title")}</H2>
        <BulletList prefix="importacao.modelos.publish.points" keys={MODELOS_KEYS.publish} />
        <h3 className="pt-2 text-lg font-semibold">{t("importacao.modelos.publish.revertTitle")}</h3>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.publish.revertIntro")}</p>
        <BulletList prefix="importacao.modelos.publish.revert" keys={MODELOS_KEYS.revert} />
      </section>

      <footer className="space-y-3 rounded-xl border border-border bg-surface-1 p-4">
        <h2 className="text-lg font-semibold">{t("importacao.modelos.footer.title")}</h2>
        <p className="max-w-prose text-sm leading-relaxed">{t("importacao.modelos.footer.text")}</p>
        <div>
          <DownloadLink name={GENERAL_GUIDE_DOWNLOAD} label={t("importacao.modelos.quick.guide")} variant="default" />
        </div>
      </footer>
    </div>
  );
}

