import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAccessScope } from "@/lib/access/viewer-access";
import { isMedhelp60ScopePage } from "@/lib/access/content-scope";
import { medhelp60IndexOf, type ScopedPageFacts } from "@/lib/access/intensivo";
import { getPageSiblings, type PageSiblingsResult } from "@/lib/page-siblings";

// "Back to…" and "next topic" at the end of a content page, for a 60D-only student (MedHelp 60D independente, Etapa 4).
//
// getPageSiblings() answers from the page's specialty and its hub card: "← Voltar para Cardiologia" leads to the
// specialty's all-content hub, which a 60D-only student cannot open, and the "next" card may be a page outside their
// scope. For them the answer is narrowed to what their scope holds: back goes to the hub of the same resource when
// that hub is in scope, else to the resource's own index (Fórmula MedHelp, AudioCards, Simulados 100Q) or the MedHelp 60D
// page; a next topic is offered only when that page is in scope too. Every other viewer — full, staff, anyone — gets
// getPageSiblings() unchanged.

type PageFacts = ScopedPageFacts;

async function factsOfSlug(slug: string | null): Promise<(PageFacts & { status: string | null }) | null> {
  if (!slug) return null;
  const { data } = await createAdminClient()
    .from("pages")
    .select("status, view, content_module_id, track:tracks!track_id(slug)")
    .eq("slug", slug)
    .maybeSingle();
  if (!data) return null;
  const track = (data as { track?: { slug: string } | { slug: string }[] | null }).track;
  const trackSlug = Array.isArray(track) ? track[0]?.slug ?? null : track?.slug ?? null;
  return {
    status: (data.status as string | null) ?? null,
    view: (data.view as string | null) ?? null,
    content_module_id: (data.content_module_id as number | null) ?? null,
    track_slug: trackSlug,
  };
}

const lastSegment = (href: string | null): string | null => (href ? href.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? null : null);

export async function getScopedPageSiblings(pageId: number): Promise<PageSiblingsResult> {
  const siblings = await getPageSiblings(pageId);
  if ((await getAccessScope()) !== "medhelp60") return siblings;

  const { data: self } = await createAdminClient()
    .from("pages")
    .select("view, content_module_id, track:tracks!track_id(slug)")
    .eq("id", pageId)
    .maybeSingle();
  const selfTrack = (self as { track?: { slug: string } | { slug: string }[] | null } | null)?.track;
  const facts: PageFacts = {
    view: (self?.view as string | null) ?? null,
    content_module_id: (self?.content_module_id as number | null) ?? null,
    track_slug: Array.isArray(selfTrack) ? selfTrack[0]?.slug ?? null : selfTrack?.slug ?? null,
  };
  const index = medhelp60IndexOf(facts);

  // A Simulado 100Q has no hub card: its index is the Simulados 100Q page, and there is no "next" to offer.
  const isSim100 = index.href === "/app/simulados-100q";
  const hub = isSim100 ? null : await factsOfSlug(lastSegment(siblings.hubHref));
  const hubInScope = !!hub && isMedhelp60ScopePage(hub);
  const next = siblings.nextHref ? await factsOfSlug(lastSegment(siblings.nextHref)) : null;
  const nextInScope = !!next && isMedhelp60ScopePage(next);

  return {
    nextHref: nextInScope ? siblings.nextHref : null,
    nextTitle: nextInScope ? siblings.nextTitle : null,
    specialtyHref: hubInScope && siblings.hubHref ? siblings.hubHref : index.href,
    specialtyName: hubInScope && siblings.hubName ? siblings.hubName : index.name,
    hubHref: hubInScope ? siblings.hubHref : index.href,
    hubName: hubInScope ? siblings.hubName : index.name,
  };
}
