"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { dbError } from "@/lib/financeiro/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import { isDateKey } from "@/lib/financeiro/rules";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadSales } from "@/lib/financeiro/revenue";
import { parseEdiFile, type EdiExtract } from "@/lib/financeiro/pagbank-edi";

// Financeiro v3 — Etapa 5: PagBank EDI import and the review of divergences (plan v3 item 14). The file is read and
// checked here, never trusted from the browser; only its normalized financial lines are written (by the database
// function fin_pagbank_import, in one transaction). Orders, payments, enrollments and access are never changed.

type Fail = { ok: false; error: string; line?: number };
const fail = (error: string, line?: number): Fail => (line ? { ok: false, error, line } : { ok: false, error });

const MAX_CHARS = 20 * 1024 * 1024;
const EXTRACTS: EdiExtract[] = ["transacional", "financeiro"];

export interface PagbankPreview {
  ok: true;
  extract: EdiExtract;
  layout: string;
  simulated: boolean;
  rowsRead: number;
  movements: number;
  matched: number;
  firstDay: string | null;
  lastDay: string | null;
  ignored: { code: string; count: number }[];
}

async function parseFor(text: unknown, fileName: unknown, extract: unknown) {
  if (typeof text !== "string" || typeof fileName !== "string" || !fileName.trim()) return fail("pagbank_layout_unknown");
  if (text.length > MAX_CHARS) return fail("pagbank_too_large");
  const forced = EXTRACTS.includes(extract as EdiExtract) ? (extract as EdiExtract) : null;
  const known = new Set((await loadSales()).map((s) => s.key));
  const r = parseEdiFile(text, fileName.trim().slice(0, 255), known, forced);
  if (!r.ok) return fail(r.code, r.line);
  // Simulated test data never goes into the production database.
  if (r.simulated && process.env.VERCEL_ENV === "production") return fail("pagbank_simulated_in_production");
  return r;
}

const countIgnored = (xs: { code: string }[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x.code, (m.get(x.code) ?? 0) + 1);
  return [...m].map(([code, count]) => ({ code, count }));
};

/** Reads the file and says what it contains, without writing anything. */
export async function previewPagbankFile(text: string, fileName: string, extract: string | null): Promise<PagbankPreview | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const r = await parseFor(text, fileName, extract);
  if (!r.ok) return r;
  return {
    ok: true,
    extract: r.extract,
    layout: r.layout,
    simulated: r.simulated,
    rowsRead: r.rowsRead,
    movements: r.movements.length,
    matched: r.movements.filter((m) => m.sale_key).length,
    firstDay: r.firstDay,
    lastDay: r.lastDay,
    ignored: countIgnored(r.ignored),
  };
}

/** Imports the file for the period it covers (typed in: a day without movement has no line in the EDI). */
export async function importPagbankFile(input: {
  text: string;
  fileName: string;
  extract: string | null;
  from: string;
  to: string;
}): Promise<{ ok: true; importId: number; new: number; updated: number; unchanged: number; ignored: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const today = todayKeyBR();
  if (!isDateKey(input?.from) || !isDateKey(input?.to) || input.from > input.to || input.to > today) return fail("pagbank_period_invalid");
  const r = await parseFor(input.text, input.fileName, input.extract);
  if (!r.ok) return r;
  if (!r.movements.length) return fail("pagbank_no_movements");
  if (r.movements.some((m) => m.event_date < input.from || m.event_date > input.to)) return fail("pagbank_outside_period");
  const sha256 = createHash("sha256").update(input.text, "utf8").digest("hex");
  const { data, error } = await createAdminClient().rpc("fin_pagbank_import", {
    p_import: {
      sha256,
      file_name: input.fileName.trim().slice(0, 255),
      layout: r.layout,
      extract: r.extract,
      period_from: input.from,
      period_to: input.to,
      rows_read: r.rowsRead,
      rows_ignored: r.ignored.length,
      simulated: r.simulated,
    },
    p_movements: r.movements,
    p_actor: ctx.userId,
  });
  if (error) return fail(dbError(error));
  const res = data as { import_id: number; new: number; updated: number; unchanged: number };
  revalidatePath("/admin/financeiro", "layout");
  return { ok: true, importId: res.import_id, new: res.new, updated: res.updated, unchanged: res.unchanged, ignored: r.ignored.length };
}

const KEY_RE = /^(sem_pedido:[A-Za-z0-9_-]{1,120}|sem_transacao:(revalida|clinact):[A-Za-z0-9_-]{1,80}|valor:(revalida|clinact):[A-Za-z0-9_-]{1,80}:-?\d{1,12})$/;

/** Marks a divergence as checked, with the note (or changes the note). The database trigger writes the audit line. */
export async function reviewDivergence(key: string, note: string): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (typeof key !== "string" || !KEY_RE.test(key)) return fail("selection_invalid");
  const text = typeof note === "string" ? note.trim().slice(0, 1000) : "";
  if (text.length < 3) return fail("reason_required");
  const admin = createAdminClient();
  const { data: existing } = await admin.from("fin_pagbank_reviews").select("id").eq("divergence_key", key).maybeSingle();
  const { error } = existing
    ? await admin.from("fin_pagbank_reviews").update({ note: text, updated_by: ctx.userId }).eq("id", existing.id)
    : await admin.from("fin_pagbank_reviews").insert({ divergence_key: key, note: text, created_by: ctx.userId, updated_by: ctx.userId });
  if (error) return fail(dbError(error));
  revalidatePath("/admin/financeiro", "layout");
  return { ok: true };
}
