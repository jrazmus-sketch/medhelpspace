import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { getScopedPageSiblings } from "@/lib/access/scoped-siblings";
import { safe } from "@/lib/sanitize";
import { todayKeyBR, toDateKeyBR } from "@/lib/br-date";
import { formulaRereadOffered } from "@/lib/review/memorecard-reread";
import { examAheadFor, getFormulaRereadDue } from "@/lib/review/queries";
import { formulaPageMode, reviewSessionFrom, type ReviewSessionInfo } from "@/lib/review/review-mode";
import { ReviewModeBar } from "./review-mode";
import { ScrollToTopOnMount } from "./scroll-to-top";
import { TocPanel } from "./toc-panel";
import { PageCompleteFooter } from "./page-complete-footer";
import { FormulaReviewFooter } from "./formula-review-footer";
import { EditableText } from "@/components/admin/editable-text";
import { Coachmark } from "@/components/onboarding/coachmark";
import type { PreviewContent } from "@/lib/content-drafts/preview-content";
import { overlayLessons } from "@/lib/content-drafts/quick-edit";
import type { DraftPayload } from "@/lib/content-drafts/shared";

interface TocEntry {
  id: string;
  text: string;
  level: 2 | 3;
}

const HEADING_RE = /<h([23])[^>]*>(.*?)<\/h\1>/gi;
const TAG_RE = /<[^>]+>/g;
const INLINE_PURPLE_RE = /style="[^"]*color\s*:\s*#b046e9[^"]*"/gi;

function stripTags(html: string): string {
  return html.replace(TAG_RE, "");
}

function slugify(text: string, seen: Map<string, number>): string {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  const count = seen.get(raw) ?? 0;
  seen.set(raw, count + 1);
  return count === 0 ? raw : `${raw}-${count}`;
}

function extractToc(html: string): TocEntry[] {
  const entries: TocEntry[] = [];
  const seen = new Map<string, number>();
  let m: RegExpExecArray | null;
  HEADING_RE.lastIndex = 0;
  while ((m = HEADING_RE.exec(html)) !== null) {
    const level = parseInt(m[1], 10) as 2 | 3;
    const text = stripTags(m[2]);
    entries.push({ id: slugify(text, seen), text, level });
  }
  return entries;
}

function injectHeadingIds(html: string): string {
  const seen = new Map<string, number>();
  return html.replace(/<h([23])([^>]*)>(.*?)<\/h\1>/gi, (_, lvl, attrs, inner) => {
    const text = stripTags(inner);
    const id = slugify(text, seen);
    return `<h${lvl}${attrs} id="${id}">${inner}</h${lvl}>`;
  });
}

function processHtml(html: string): string {
  let out = injectHeadingIds(html);
  out = out.replace(INLINE_PURPLE_RE, 'class="prose-brand-color"');
  return out;
}

export async function PlainContentRenderer({
  pageId,
  view,
  reviewMode = false,
  sessionReturn = null,
  preview,
  draftView,
}: {
  pageId: number;
  view?: string | null;
  /** Edição rápida ON (administrator): the draft's text over the published body; everything else as published. */
  draftView?: DraftPayload;
  /** Content preview (Karina 2026-12-10): the draft's body; nothing of the viewer is read or recorded. */
  preview?: PreviewContent;
  /** `?revisao=1` — a Fórmula MedHelp page opened from the Revisão page (lib/review/review-mode.ts). */
  reviewMode?: boolean;
  /**
   * `?revisao=sessao-…` — a RESUMO opened from "Revisar o resumo do tema" in a Revisão question session
   * (lib/review/session-resume.ts): `href` is the session to go back to. Only a Resumo honours it.
   */
  sessionReturn?: { href: string } | null;
}) {
  // view-specific wrapper: lets CSS color h3 brand-purple on the narrative
  // (resumos) and decision-rule (formula) page types without touching the
  // body HTML. New Markdown-authored content emits plain <h3>; legacy WP
  // content uses inline-color spans that processHtml already remaps.
  // "revalida-up" carries the CaiuNaProva exam-pattern style (✔ checklists,
  // PADRÃO DE PROVA callouts) — see .prose-caiunaprova in globals.css.
  const isCaiuNaProva = view === "revalida-up";
  const wrapperClass =
    view === "resumos"
      ? "prose-content prose-resumo min-w-0 flex-1"
      : view === "formula"
        ? "prose-content prose-formula min-w-0 flex-1"
        : isCaiuNaProva
          ? "prose-content prose-caiunaprova min-w-0 flex-1"
          : "prose-content min-w-0 flex-1";
  const supabase = createAdminClient();
  const { data: publishedLessons } = preview
    ? { data: preview.lessons.slice(0, 1) }
    : await supabase
        .from("lessons")
        .select("id, title, body_html")
        .eq("page_id", pageId)
        .order("position")
        .limit(1);
  const lessons = publishedLessons && draftView ? overlayLessons(publishedLessons, draftView) : publishedLessons;

  const lesson = lessons?.[0];
  const body = lesson?.body_html ?? "";

  if (!lesson || !body) {
    return <p className="text-muted-foreground text-sm">Conteúdo em preparação.</p>;
  }

  const toc = extractToc(body);
  const html = processHtml(body);
  // CaiuNaProva pages have many short numbered headings — a TOC sidebar would
  // clutter the deliberately linear exam-pattern layout, so suppress it there.
  const showToc = toc.length >= 3 && !isCaiuNaProva;

  // Completion footer — one read per page, so we mark the page's single lesson
  // row done. Reuses lesson_completions (feeds dashboard count + study-plan
  // progress, identical to text-lesson sections).
  let done = false;
  // Fórmula MedHelp (Karina 2026-11-19): the student's "Quero revisar" choice and whether a re-read is due today.
  let review: { chosen: boolean; rereadDue: boolean } | null = view === "formula" ? { chosen: false, rereadDue: false } : null;
  // Review mode (Karina 2026-12-04, split from the study mode 2026-12-06): the SAME page, opened from the Revisão
  // page (`?revisao=1`) for a Fórmula the student chose to review and that has a review to do (formulaPageMode).
  // Then the footer is FormulaReviewFooter — "Concluir revisão" (the only thing that records the re-read),
  // "Voltar à revisão", "Próxima revisão" — with no "Concluir leitura", "Quero revisar" or "Próximo tópico".
  // Every other way in gets the study footer, exactly as it was.
  let reviewSession: ReviewSessionInfo | null = null;
  // The preview shows the page as a student who has not studied it yet sees it: nothing of the viewer is read.
  if (!USE_MOCK_DATA && !preview) {
    try {
      const userClient = await createClient();
      const { data: { user } } = await userClient.auth.getUser();
      if (user) {
        const { data: completion } = await userClient
          .from("lesson_completions")
          .select("lesson_id")
          .eq("user_id", user.id)
          .eq("lesson_id", lesson.id)
          .maybeSingle();
        done = !!completion;
        if (review) {
          const { data: sched } = await userClient
            .from("review_schedule")
            .select("suspended, due_date, last_reviewed_at")
            .eq("user_id", user.id)
            .eq("item_type", "formula")
            .eq("item_id", pageId)
            .maybeSingle();
          if (sched && !sched.suspended) {
            const today = todayKeyBR();
            const due = toDateKeyBR(sched.due_date as string);
            review = { chosen: true, rereadDue: due <= today && formulaRereadOffered(due, today, await examAheadFor(user.id, today)) };
            const mode = formulaPageMode({
              reviewParam: reviewMode,
              enrolled: true,
              pendingNow: review.rereadDue,
              reviewedToday: toDateKeyBR(sched.last_reviewed_at as string | null) === today,
            });
            if (mode === "review") reviewSession = reviewSessionFrom(await getFormulaRereadDue(user.id), pageId);
          }
        }
      }
    } catch {
      // Non-critical — footer starts un-completed; the write still records.
    }
  }
  const siblings = await getScopedPageSiblings(pageId);

  // A Resumo reached from a missed question: the way back to the session, and nothing that leads to new content.
  const returnToReview = view === "resumos" && sessionReturn ? sessionReturn : null;

  return (
    <>
      {/* Quick tip of a Fórmula MedHelp page (Karina 2026-12-06): in STUDY mode, the tip that says how to include the
          page in the spaced review ("Quero revisar"); in REVIEW mode no tip — the page is already in the review. */}
      {view === "formula" && !reviewSession && <Coachmark coachKey="formula" />}
      {reviewSession && <ScrollToTopOnMount key={`topo-${pageId}`} />}
      {reviewSession && <ReviewModeBar className="mb-4" />}
      {returnToReview && <ReviewModeBar href={returnToReview.href} className="mb-4" />}
      <div className={showToc ? "flex gap-10" : undefined}>
        <EditableText
          as="div"
          variant="rich"
          table="lessons"
          id={lesson.id}
          field="body_html"
          readOnly={!!preview}
          className={wrapperClass}
          html={safe(html)}
          editHtml={body}
        />
        {showToc && <TocPanel entries={toc} />}
      </div>
      {reviewSession ? (
        <FormulaReviewFooter key={`revisao-${pageId}`} pageId={pageId} session={reviewSession} />
      ) : (
        <PageCompleteFooter
          key={`estudo-${pageId}`}
          lessonId={lesson.id}
          pageId={pageId}
          initialDone={done}
          backHref={siblings.hubHref ?? siblings.specialtyHref}
          backName={siblings.hubName ?? siblings.specialtyName}
          nextHref={siblings.nextHref}
          nextTitle={siblings.nextTitle}
          review={review}
          returnToReview={returnToReview}
        />
      )}
    </>
  );
}
