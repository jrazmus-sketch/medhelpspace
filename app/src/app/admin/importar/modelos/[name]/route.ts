import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import { classificationLine } from "@/lib/import/analise-questoes";
import { lessonTemplateFile } from "@/lib/import/licoes/modelos-arquivos";

// Importação I1 (Karina 2026-12-11, point 1): the Word templates, the filled examples and the filling guide are
// downloaded on the import screen itself, as in ClinAct; the list of areas, specialties and topics is generated
// from the platform's own classification on every download, so it is never out of date. The examples carry real
// question content: content admins only (never a public file).
const FILES: Record<string, string> = {
  "modelo-individual": "modelo-questoes-oficiais-individual-v2.docx",
  "modelo-lote": "modelo-questoes-oficiais-lote-v2.docx",
  "exemplo-individual": "exemplo-questoes-oficiais-individual-v2.docx",
  "exemplo-lote": "exemplo-questoes-oficiais-lote-v2.docx",
  guia: "guia-questoes-oficiais-v2.docx",
};
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function csvCell(v: string | number | null | undefined): string {
  const s = v == null ? "" : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!["super_admin", "content_admin"].includes((profile?.role as string) ?? "")) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const { name } = await params;
  if (name === "temas") {
    const admin = createAdminClient();
    const { data: topics } = await admin
      .from("topics")
      .select("id, name, source_page_id, specialty:specialties(name, group_label, display_order), page:pages!topics_source_page_id_fkey(title, slug, status)")
      .order("id")
      .range(0, 1999);
    type Row = {
      name: string;
      specialty: { name: string; group_label: string | null; display_order: number } | null;
      page: { title: string; slug: string; status: string } | null;
    };
    const rows = ((topics ?? []) as unknown as Row[])
      .map((t) => ({
        area: t.specialty?.group_label ?? "",
        specialty: t.specialty?.name ?? "",
        topic: t.name,
        line: classificationLine({ name: t.name, specialty: t.specialty?.name ?? null, area: t.specialty?.group_label ?? null }),
        page: t.page ? `${t.page.title} (${t.page.slug})` : "",
        pageStatus: t.page ? (t.page.status === "publish" ? "publicada" : "não publicada") : "sem página de Questões",
      }))
      .sort((a, b) => `${a.area}|${a.specialty}|${a.topic}`.localeCompare(`${b.area}|${b.specialty}|${b.topic}`, "pt-BR"));
    const header = ["Área", "Especialidade", "Tema", "Linha de classificação (copiar no Word)", "Página de Questões", "Situação da página"];
    const body = [header, ...rows.map((r) => [r.area, r.specialty, r.topic, r.line, r.page, r.pageStatus])]
      .map((cols) => cols.map(csvCell).join(";"))
      .join("\r\n");
    const today = todayKeyBR();
    return new NextResponse("﻿" + body + "\r\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="medhelpspace-areas-especialidades-temas-${today}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }

  // I2 + I3: the lesson resources' templates ("licoes-<recurso>-<tipo>")
  const file = FILES[name] ?? lessonTemplateFile(name);
  if (!file) return new NextResponse("Not found", { status: 404 });
  const bytes = await readFile(path.join(process.cwd(), "src", "content", "importacao", file));
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": DOCX,
      "Content-Disposition": `attachment; filename="${file}"`,
      "Cache-Control": "no-store",
    },
  });
}
