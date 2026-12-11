import { createAdminClient } from "@/lib/supabase/admin";
import { redirect } from "next/navigation";
import { requirePageAccess, requireMemberArea, mayPreviewDrafts } from "@/lib/membership-gate";
import { getAccessScope } from "@/lib/access/viewer-access";
import { getReviewItems, getPageReviewItems, type ReviewMode } from "@/lib/review/queries";
import { ReviewSession, SessionExitLink } from "@/components/content/review-session";
import { getAuthUser } from "@/lib/viewer";
import { loadKeyUpdateNotices } from "@/lib/quiz/key-update-notices";

export const metadata = { title: "Revisão — Sessão" };

export default async function RevisaoSessaoPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; page?: string }>;
}) {
  await requireMemberArea();
  const user = await getAuthUser();
  if (!user) redirect("/app/revisao");

  const { mode, page } = await searchParams;
  const pageId = page ? Number(page) : NaN;

  let items;
  let sessionMode: ReviewMode = "due";
  let sessionPage: number | null = null;
  let title: string;

  if (Number.isInteger(pageId) && pageId > 0) {
    // On-demand: review one completed page's items, regardless of due date.
    // `getPageReviewItems` reads via the service-role client (RLS bypassed) and
    // `page` is user-controlled, so we must enforce the SAME gating the
    // [specialty]/[slug] content route applies — otherwise a member could review
    // a draft or a still-locked MedHelp 60D page by guessing its id (IDOR).
    const admin = createAdminClient();
    const { data: pageRow } = await admin
      .from("pages")
      .select("id, status, content_module_id")
      .eq("id", pageId)
      .single();
    if (!pageRow) redirect("/app/revisao");
    // Drafts: admins may preview, members never (mirrors the content route).
    if (pageRow.status !== "publish" && !(await mayPreviewDrafts())) redirect("/app/revisao");
    // Membership + module gate (e.g. MedHelp 60D); admins bypass, locked → redirect. A 60D-only student: only a
    // page their scope names, and only once their MedHelp 60D is open (requirePageAccess).
    await requirePageAccess(pageRow);

    items = await getPageReviewItems(pageId, 60, user.id);
    sessionPage = pageId;
    title = "Revisar de novo";
  } else {
    // "Pontos fracos" needs the full question bank: it does not exist for a 60D-only student (falls back to "due").
    const only60d = (await getAccessScope()) === "medhelp60";
    sessionMode = mode === "wrong" ? "wrong" : mode === "weak" && !only60d ? "weak" : "due";
    items = await getReviewItems(user.id, sessionMode);
    title =
      sessionMode === "wrong"
        ? "Só as que errei"
        : sessionMode === "weak"
          ? "Pontos fracos"
          : "Revisão de hoje";
  }

  // "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): a question whose key was corrected after the student's own
  // answer carries the notice in the session too.
  const notices = await loadKeyUpdateNotices(items.filter((i) => i.kind === "quiz").map((i) => i.id));
  if (notices.length > 0) {
    const from = new Map(notices.map((n) => [n.id, n]));
    items = items.map((i) =>
      i.kind === "quiz" && from.has(i.id)
        ? { ...i, keyUpdatedFrom: from.get(i.id)!.previous, keyUpdatedKind: from.get(i.id)!.kind }
        : i,
    );
  }

  // Nothing to review: ReviewSession sends the student back to the Revisão — except on the return from a Resumo
  // opened with "Revisar o resumo do tema" after the LAST due item was answered. The server has nothing left to
  // send then, yet the student goes back to that answered question: the session saved in the tab decides.

  return (
    <div className="mx-auto max-w-2xl px-[10px] sm:px-6 pt-7 pb-16">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-lg font-bold tracking-tight text-foreground">{title}</h1>
        <SessionExitLink userId={user.id} />
      </div>
      <ReviewSession items={items} mode={sessionMode} page={sessionPage} userId={user.id} />
    </div>
  );
}
