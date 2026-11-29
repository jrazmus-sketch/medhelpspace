"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { discardBenefitsDraft, publishBenefits, saveBenefitsDraft } from "@/actions/benefits-admin";
import {
  BENEFIT_SURFACES, MAX_BENEFIT_LINES, MAX_BENEFIT_TEXT, benefitsFor, draftProblems, stageRows,
  type BenefitDraftLine, type BenefitKind, type BenefitRow, type BenefitSurface,
} from "@/lib/catalog/benefits-shared";

type ProductOption = { id: number; name: string; kind: BenefitKind };
type Line = BenefitDraftLine & { uid: number };

const scopeValue = (l: BenefitDraftLine) => (l.product_id != null ? `p:${l.product_id}` : l.kind ? `k:${l.kind}` : "all");

let nextUid = 1;
const toLines = (rows: BenefitRow[]): Line[] =>
  rows.map((r) => ({ uid: nextUid++, text: r.text, visible: r.visible, kind: r.kind, product_id: r.product_id }));

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold disabled:opacity-50";
const iconBtn = "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-foreground disabled:opacity-40";

export function BeneficiosClient({ rows, products, source }: { rows: BenefitRow[]; products: ProductOption[]; source: "turmas" | "produtos" }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [surface, setSurface] = useState<BenefitSurface>("sales");
  const hasDraft = (s: BenefitSurface) => rows.some((r) => r.surface === s && r.stage === "draft");
  const initial = useMemo(
    () => Object.fromEntries(BENEFIT_SURFACES.map((s) => [s, toLines(stageRows(rows, s, true))])) as Record<BenefitSurface, Line[]>,
    [rows],
  );
  const [lists, setLists] = useState(initial);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [previewProduct, setPreviewProduct] = useState<number | null>(products[0]?.id ?? null);

  const lines = lists[surface];
  const change = (next: Line[]) => {
    setLists((all) => ({ ...all, [surface]: next }));
    setDirty((d) => ({ ...d, [surface]: true }));
    setMessage(null);
  };
  const patch = (uid: number, over: Partial<Line>) => change(lines.map((l) => (l.uid === uid ? { ...l, ...over } : l)));
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= lines.length) return;
    const next = [...lines];
    [next[i], next[j]] = [next[j], next[i]];
    change(next);
  };
  const setScope = (uid: number, value: string) => {
    if (value === "all") patch(uid, { kind: null, product_id: null });
    else if (value.startsWith("k:")) patch(uid, { kind: value.slice(2) as BenefitKind, product_id: null });
    else patch(uid, { kind: null, product_id: Number(value.slice(2)) });
  };

  const problems = draftProblems(lines, surface);
  const payload = lines.map(({ text, visible, kind, product_id }) => ({ text, visible, kind, product_id }));
  const fail = (error: string) => setMessage({ kind: "error", text: t(`catalog.benefits.errors.${error}`) });

  const save = () =>
    start(async () => {
      const r = await saveBenefitsDraft(surface, payload);
      if (!r.ok) return fail(r.error);
      setDirty((d) => ({ ...d, [surface]: false }));
      setMessage({ kind: "ok", text: t("catalog.benefits.savedDraft") });
      router.refresh();
    });
  const publish = () => {
    if (!window.confirm(t("catalog.benefits.confirmPublish"))) return;
    start(async () => {
      if (dirty[surface] || !hasDraft(surface)) {
        const s = await saveBenefitsDraft(surface, payload);
        if (!s.ok) return fail(s.error);
      }
      const r = await publishBenefits(surface);
      if (!r.ok) return fail(r.error);
      setDirty((d) => ({ ...d, [surface]: false }));
      setMessage({ kind: "ok", text: t(source === "produtos" ? "catalog.benefits.publishedLive" : "catalog.benefits.publishedWaiting") });
      router.refresh();
    });
  };
  const discard = () => {
    if (!window.confirm(t("catalog.benefits.confirmDiscard"))) return;
    start(async () => {
      const r = await discardBenefitsDraft(surface);
      if (!r.ok) return fail(r.error);
      const published = toLines(stageRows(rows.filter((x) => x.stage === "published"), surface, false));
      setLists((all) => ({ ...all, [surface]: published }));
      setDirty((d) => ({ ...d, [surface]: false }));
      setMessage({ kind: "ok", text: t("catalog.benefits.discarded") });
      router.refresh();
    });
  };

  // What the card will list for the product chosen, from the lines as they are on screen now.
  const previewTarget = products.find((p) => p.id === previewProduct) ?? null;
  const asRows: BenefitRow[] = lines.map((l, i) => ({ surface, stage: "draft", position: i, text: l.text, visible: l.visible, kind: l.kind, product_id: l.product_id }));
  const previewLines =
    surface === "store_60d"
      ? asRows.filter((r) => r.visible && r.text.trim() !== "").map((r) => r.text.trim())
      : previewTarget
        ? benefitsFor(asRows, surface, { productId: previewTarget.id, productKind: previewTarget.kind }, true)
        : [];
  const previewHref = surface === "sales" ? "/previa/revalida" : "/previa/loja";

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <div>
        <a href="/admin/produtos" className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline">{t("catalog.benefits.back")}</a>
        <h1 className="mt-2 text-2xl font-bold">{t("catalog.benefits.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("catalog.benefits.intro")}</p>
      </div>

      {source === "turmas" && (
        <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">{t("catalog.benefits.notInUse")}</p>
      )}

      <div className="flex flex-wrap gap-2" role="tablist">
        {BENEFIT_SURFACES.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={surface === s}
            onClick={() => { setSurface(s); setMessage(null); }}
            className={btn + " " + (surface === s ? "bg-primary text-primary-foreground" : "border border-border text-foreground")}
          >
            {t(`catalog.benefits.surface.${s}`)}
            {(hasDraft(s) || dirty[s]) && <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">{t("catalog.benefits.draftTag")}</span>}
          </button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t(`catalog.benefits.surfaceHelp.${surface}`)}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {lines.map((l, i) => (
            <div key={l.uid} className={"flex flex-col gap-2 rounded-lg border border-border p-3 " + (l.visible ? "" : "opacity-60")}>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-muted-foreground">{t("catalog.benefits.line", { n: i + 1 })}</span>
                <input
                  className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm"
                  value={l.text}
                  maxLength={MAX_BENEFIT_TEXT}
                  onChange={(e) => patch(l.uid, { text: e.target.value })}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {surface !== "store_60d" && (
                  <label className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-xs font-semibold text-muted-foreground">{t("catalog.benefits.scope")}</span>
                    <select
                      className="min-h-11 w-full rounded-lg border border-border bg-background px-2 text-sm"
                      value={scopeValue(l)}
                      onChange={(e) => setScope(l.uid, e.target.value)}
                    >
                      <option value="all">{t("catalog.benefits.scopeAll")}</option>
                      <option value="k:revalida">{t("catalog.benefits.scopeSingle")}</option>
                      <option value="k:revalida_plus">{t("catalog.benefits.scopePlus")}</option>
                      {products.map((p) => (
                        <option key={p.id} value={`p:${p.id}`}>{t("catalog.benefits.scopeProduct", { name: p.name })}</option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="flex gap-2 self-end">
                  <button type="button" className={iconBtn} disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("catalog.benefits.moveUp")}><ArrowUp size={18} /></button>
                  <button type="button" className={iconBtn} disabled={i === lines.length - 1} onClick={() => move(i, 1)} aria-label={t("catalog.benefits.moveDown")}><ArrowDown size={18} /></button>
                  <button type="button" className={iconBtn} onClick={() => patch(l.uid, { visible: !l.visible })} aria-label={t(l.visible ? "catalog.benefits.hide" : "catalog.benefits.show")} title={t(l.visible ? "catalog.benefits.hide" : "catalog.benefits.show")}>
                    {l.visible ? <Eye size={18} /> : <EyeOff size={18} />}
                  </button>
                  <button type="button" className={iconBtn} onClick={() => { if (window.confirm(t("catalog.benefits.confirmDelete"))) change(lines.filter((x) => x.uid !== l.uid)); }} aria-label={t("catalog.benefits.delete")}><Trash2 size={18} /></button>
                </div>
              </div>
              {!l.visible && <p className="text-xs text-muted-foreground">{t("catalog.benefits.hiddenNote")}</p>}
            </div>
          ))}
          <button
            type="button"
            className={btn + " self-start border border-border text-foreground"}
            disabled={lines.length >= MAX_BENEFIT_LINES}
            onClick={() => change([...lines, { uid: nextUid++, text: "", visible: true, kind: null, product_id: null }])}
          >
            <Plus size={18} /> {t("catalog.benefits.add")}
          </button>

          {problems.length > 0 && (
            <ul className="rounded-lg bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">
              {problems.map((p) => <li key={p}>{t(`catalog.benefits.problems.${p}`)}</li>)}
            </ul>
          )}
          {message && (
            <p role="status" className={"rounded-lg p-3 text-sm " + (message.kind === "ok" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-red-500/10 text-red-700 dark:text-red-300")}>
              {message.text}
            </p>
          )}

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <button type="button" className={btn + " border border-border text-foreground"} disabled={pending || problems.length > 0 || !dirty[surface]} onClick={save}>{t("catalog.benefits.saveDraft")}</button>
            <a href={previewHref} target="_blank" rel="noreferrer" className={btn + " border border-border text-foreground"}>{t("catalog.benefits.openPreview")}</a>
            <button type="button" className={btn + " bg-primary text-primary-foreground"} disabled={pending || problems.length > 0 || (!dirty[surface] && !hasDraft(surface))} onClick={publish}>{t("catalog.benefits.publish")}</button>
            <button type="button" className={btn + " border border-border text-foreground"} disabled={pending || (!hasDraft(surface) && !dirty[surface])} onClick={discard}>{t("catalog.benefits.discard")}</button>
          </div>
          <p className="text-xs text-muted-foreground">{t("catalog.benefits.previewHint")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("catalog.benefits.previewTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {surface !== "store_60d" && (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-muted-foreground">{t("catalog.benefits.previewProduct")}</span>
              <select className="min-h-11 w-full rounded-lg border border-border bg-background px-2 text-sm sm:max-w-sm" value={previewProduct ?? ""} onChange={(e) => setPreviewProduct(Number(e.target.value))}>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          {previewLines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("catalog.benefits.previewEmpty")}</p>
          ) : (
            <ul className="flex flex-col gap-1.5 text-sm">
              {previewLines.map((text, i) => <li key={`${i}-${text}`}>✓ {text}</li>)}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
