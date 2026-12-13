import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { getSpecialtyAccent } from "@/components/content/specialty-icon";
import { ChevronRight, Check } from "lucide-react";
import Link from "next/link";
import { EditableText } from "@/components/admin/editable-text";
import { isAlphabeticalHubView, sortTopics } from "@/lib/topic-order";

type TargetPage = {
  id: number;
  slug: string;
  type: string;
  status: string;
  specialty: { slug: string } | null;
};

type NavItemRow = {
  id: number;
  label: string;
  position: number;
  target_page: TargetPage | null;
};

type QuizStats = {
  total: number;          // total questions on the page
  attempted: number;      // distinct questions the user has answered at least once
  correctLatest: number;  // of those, how many were correct on the *most recent* attempt
  /** Of `attempted`, those whose latest answer counts in the performance (an annulled answer does not). */
  validLatest?: number;
};

// Card target types that record progress via lesson_completions (one "Concluir
// leitura" / per-section completion each). h5p-quiz is excluded — those cards
// surface accuracy via QuizMeta instead.
const LESSON_TYPES = new Set(["plain-content", "text-lesson", "audio-lesson"]);

export async function BlurbNavHubRenderer({ pageId }: { pageId: number }) {
  const admin = createAdminClient();

  // The hub's own view decides the order of its cards: topic lists are alphabetical, the mini
  // simulados keep their sequence (lib/topic-order.ts).
  const [{ data: hub }, { data: items }] = await Promise.all([
    admin.from("pages").select("view").eq("id", pageId).maybeSingle(),
    admin
    .from("nav_items")
    .select(
      "id, label, position, target_page:pages!target_page_id(id, slug, type, status, specialty:specialties!specialty_id(slug))",
    )
    .eq("source_page_id", pageId)
    .not("target_page_id", "is", null)
    .order("position"),
  ]);

  // A card whose target was taken out of the published set (e.g. Cirurgia Geral ›
  // Trauma Raquimedular, R5 2026-11-16) is hidden instead of leading to a 404.
  const published = ((items ?? []) as unknown as NavItemRow[]).filter(
    (r) => r.target_page == null || r.target_page.status === "publish",
  );
  // Alphabetical by the name on the card (Karina 2026-11-29); the stored position is not changed.
  const rows = isAlphabeticalHubView((hub?.view as string | null | undefined) ?? null)
    ? sortTopics(published, (r) => r.label)
    : published;
  if (rows.length === 0) {
    return <p className="text-muted-foreground text-sm">Conteúdo em preparação.</p>;
  }

  const quizPageIds = rows
    .map((r) => r.target_page)
    .filter((p): p is TargetPage => p !== null && p.type === "h5p-quiz")
    .map((p) => p.id);

  const lessonPageIds = rows
    .map((r) => r.target_page)
    .filter((p): p is TargetPage => p !== null && LESSON_TYPES.has(p.type))
    .map((p) => p.id);

  const [quizStatsByPage, completedPageIds] = await Promise.all([
    loadQuizStats(quizPageIds),
    loadCompletedLessonPages(lessonPageIds),
  ]);

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 sm:gap-4">
      {rows.map((item) => {
        const page = item.target_page;
        const href = page
          ? page.specialty
            ? `/app/${page.specialty.slug}/${page.slug}`
            : `/app/${page.slug}`
          : null;
        const accent = getSpecialtyAccent(page?.specialty?.slug);
        const stats = page && quizPageIds.includes(page.id) ? quizStatsByPage.get(page.id) : undefined;
        const completed = page ? completedPageIds.has(page.id) : false;

        return (
          <TopicCard
            key={item.id}
            editable={{ table: "nav_items", id: item.id, field: "label" }}
            label={item.label}
            href={href}
            accent={accent}
            stats={stats}
            completed={completed}
          />
        );
      })}
    </div>
  );
}

// ── Card ──────────────────────────────────────────────────────────────────────

export function TopicCard({
  editable,
  label,
  href,
  accent,
  stats,
  completed,
}: {
  /** When set, the label is inline-editable in admin edit mode. Omit for a
   *  plain (non-editable) label — e.g. Revalida Up topics, which derive their
   *  card label from pages.title rather than a nav_items row. */
  editable?: { table: "nav_items" | "pages"; id: number; field: string };
  label: string;
  href: string | null;
  accent: string;
  stats?: QuizStats | undefined;
  completed?: boolean;
}) {
  const inner = (
    <>
      <span
        aria-hidden="true"
        className="absolute left-0 top-0 bottom-0 w-[3px] rounded-l-xl transition-[width] duration-150 group-hover:w-1"
        style={{ background: accent }}
      />
      <div className="flex h-full flex-col justify-between gap-3 pl-4 pr-3 py-3.5 sm:py-4">
        <div className="flex items-start justify-between gap-2">
          {editable ? (
            <EditableText
              variant="plain"
              table={editable.table}
              id={editable.id}
              field={editable.field}
              value={label}
              className="min-w-0 font-medium leading-snug break-words hyphens-auto text-foreground group-hover:text-brand transition-colors"
            />
          ) : (
            <span className="min-w-0 font-medium leading-snug break-words hyphens-auto text-foreground group-hover:text-brand transition-colors">
              {label}
            </span>
          )}
          {href && (
            <ChevronRight
              size={16}
              strokeWidth={2}
              className="mt-0.5 shrink-0 text-muted-foreground/60 transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand"
            />
          )}
        </div>
        {stats && <QuizMeta stats={stats} />}
        {completed && !stats && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-brand">
            <Check size={12} strokeWidth={3} aria-hidden="true" />
            Concluído
          </span>
        )}
      </div>
    </>
  );

  const wrapperClass =
    "group relative flex flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10 transition-all duration-150 hover:-translate-y-px hover:ring-foreground/20 hover:shadow-sm";

  if (!href) {
    return (
      <div className={wrapperClass + " opacity-60"} aria-disabled="true">
        {inner}
      </div>
    );
  }

  return (
    <Link href={href} className={wrapperClass}>
      {inner}
    </Link>
  );
}

function QuizMeta({ stats }: { stats: QuizStats }) {
  const { total, attempted, correctLatest } = stats;
  // Studied vs valid (Karina 2026-12-11): a question last answered while annulled is answered, never right or wrong.
  const valid = stats.validLatest ?? attempted;
  const pct = valid > 0 ? Math.round((correctLatest / valid) * 100) : null;
  // Completion (how many of the topic's questions you've answered) is a separate
  // axis from accuracy (how many of *those* you got right). Surface both, always.
  const isComplete = total > 0 && attempted >= total;
  const completionPct = total > 0 ? Math.round((attempted / total) * 100) : 0;

  return (
    <div className="flex flex-col gap-1.5 text-[11px] tabular-nums">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {/* Completion — always shown so an untouched topic reads as 0/N, not blank */}
        {isComplete ? (
          <span className="inline-flex items-center gap-1 font-medium text-brand">
            <Check size={12} strokeWidth={3} aria-hidden="true" />
            Concluído
          </span>
        ) : (
          <span className="text-muted-foreground">
            {attempted}/{total} respondidas
          </span>
        )}
        {/* Accuracy — labeled so it can't be mistaken for completion */}
        {pct !== null && (
          <span
            className={
              "rounded-full px-1.5 py-0.5 font-medium " +
              (pct >= 70
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : pct >= 50
                  ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  : "bg-rose-500/10 text-rose-700 dark:text-rose-300")
            }
            title={`${correctLatest} de ${valid} corretas no último teste`}
          >
            {pct}% acertos
          </span>
        )}
      </div>
      {/* Visual completion bar — language-free reinforcement of attempted/total */}
      <div
        className="h-1 w-full overflow-hidden rounded-full bg-foreground/10"
        aria-hidden="true"
      >
        <div
          className="h-full rounded-full bg-brand transition-[width] duration-300"
          style={{ width: `${completionPct}%` }}
        />
      </div>
    </div>
  );
}

// ── Data: fully-completed lesson pages ───────────────────────────────────────
// A lesson-bearing target page counts as "Concluído" only when every one of its
// lessons is in lesson_completions (plain-content = 1 lesson, so a single
// "Concluir leitura" finishes it; text/audio lessons need all sections).
async function loadCompletedLessonPages(pageIds: number[]): Promise<Set<number>> {
  const done = new Set<number>();
  if (pageIds.length === 0 || USE_MOCK_DATA) return done;

  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return done;

    const admin = createAdminClient();
    const [{ data: lessons }, { data: completions }] = await Promise.all([
      admin.from("lessons").select("page_id").in("page_id", pageIds),
      admin
        .from("lesson_completions")
        .select("page_id")
        .eq("user_id", user.id)
        .in("page_id", pageIds),
    ]);

    const totalByPage = new Map<number, number>();
    for (const l of lessons ?? []) {
      const pid = l.page_id as number;
      totalByPage.set(pid, (totalByPage.get(pid) ?? 0) + 1);
    }
    const doneByPage = new Map<number, number>();
    for (const c of completions ?? []) {
      const pid = c.page_id as number;
      doneByPage.set(pid, (doneByPage.get(pid) ?? 0) + 1);
    }
    for (const [pid, total] of totalByPage) {
      if (total > 0 && (doneByPage.get(pid) ?? 0) >= total) done.add(pid);
    }
  } catch {
    // Non-fatal — cards just render without the completed badge.
  }

  return done;
}

// ── Data: quiz stats per page ────────────────────────────────────────────────

// Reads every row of a query in PAGE-sized slices (PostgREST returns at most 1000 per
// request and says nothing when it cuts). The query must have a stable ORDER BY.
async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export async function loadQuizStats(
  quizPageIds: number[],
  // `since`: count only answers given from this moment on — the MedHelp 60D Simulados 100Q of a
  // Revalida Plus student in the second cycle start blank (lib/medhelp60/cycle.ts). Absent = all.
  opts: { since?: string | null } = {},
): Promise<Map<number, QuizStats>> {
  const out = new Map<number, QuizStats>();
  if (quizPageIds.length === 0) return out;

  const admin = createAdminClient();
  // Total questions per quiz page (always needed). Paginated: PostgREST caps a response
  // at 1000 rows WITHOUT an error, and one GERAL collection alone holds 950 questions
  // (Questões Pegada INEP) — a student's attempts on it pass 1000 on the first retry.
  let questions: { id: number; page_id: number }[];
  try {
    questions = await fetchAllRows<{ id: number; page_id: number }>((from, to) =>
      admin.from("quiz_questions").select("id, page_id").in("page_id", quizPageIds).order("id").range(from, to),
    );
  } catch {
    return out; // Non-fatal — cards render without stats, as before.
  }

  const totalsByPage = new Map<number, number>();
  for (const q of questions) {
    const pid = q.page_id as number;
    totalsByPage.set(pid, (totalsByPage.get(pid) ?? 0) + 1);
  }
  for (const [pid, total] of totalsByPage) {
    out.set(pid, { total, attempted: 0, correctLatest: 0 });
  }

  // User attempts — only when authenticated and not in mock mode.
  if (USE_MOCK_DATA) return out;

  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return out;

    const attempts = await fetchAllRows<{ page_id: number; question_id: number; is_correct: boolean | null; created_at: string }>(
      (from, to) =>
        admin
          .from("quiz_attempts")
          .select("page_id, question_id, is_correct, created_at")
          .eq("user_id", user.id)
          .in("page_id", quizPageIds)
          .gte("created_at", opts.since ?? "1970-01-01T00:00:00Z")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to),
    );

    // Per-page: latest is_correct value per question_id (DESC order means first wins).
    const latestByPage = new Map<number, Map<number, boolean | null>>();
    for (const a of attempts ?? []) {
      const pid = a.page_id as number;
      const qid = a.question_id as number;
      let bucket = latestByPage.get(pid);
      if (!bucket) {
        bucket = new Map();
        latestByPage.set(pid, bucket);
      }
      if (!bucket.has(qid)) bucket.set(qid, a.is_correct ?? null);
    }

    for (const [pid, bucket] of latestByPage) {
      const existing = out.get(pid);
      if (!existing) continue;
      let correct = 0;
      let valid = 0;
      for (const ok of bucket.values()) {
        if (ok === true) correct++;
        if (ok !== null) valid++;
      }
      existing.attempted = bucket.size;
      existing.correctLatest = correct;
      existing.validLatest = valid;
    }
  } catch {
    // Non-fatal — cards just render without attempt data.
  }

  return out;
}
