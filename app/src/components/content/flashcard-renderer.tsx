import { sortTopicsByArea } from "@/lib/topic-order";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { todayKeyBR } from "@/lib/br-date";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { getPageSiblings } from "@/lib/page-siblings";
import { getAudiocardsSlugForSpecialty } from "@/lib/audiocards/discovery";
import { FlashcardPlayer } from "./flashcard-player";
import type { CardGroup } from "./flashcard-player";
import { FlashcardHub } from "./flashcard-hub";
import { flashcardGroupSlug } from "@/lib/flashcard-group-slug";
import { isMastered, scheduleFromRow, type CardSchedule } from "@/lib/review/flashcard-anki";
import type { CategoryCardData } from "./flashcard-hub";
import type { PreviewContent } from "@/lib/content-drafts/preview-content";
import { previewRouteFor, type DraftPayload } from "@/lib/content-drafts/shared";
import { overlayCards } from "@/lib/content-drafts/quick-edit";

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
}

// Stable, shareable per-group identifier for the ?grupo= deep link (shared with the
// study plan, which deep-links a topic to its group); collisions are disambiguated
// below by appending the group position so two groups never share a slug.
const slugifyLabel = flashcardGroupSlug;

export async function FlashcardRenderer({
  pageId,
  specialtySlug,
  pageSlug,
  grupo,
  planUnits = null,
  preview,
  draftView,
}: {
  pageId: number;
  specialtySlug: string;
  pageSlug: string;
  grupo?: string;
  /** `?plano=N` — opened from Meu Plano with N cards of the group scheduled today (lib/study-plan/plan-context.ts). */
  planUnits?: number | null;
  /**
   * Content preview of a deck draft (Etapa 4, Karina 2026-12-12): the draft's groups and cards instead of the
   * published rows. Nobody's study record is read, and the player records nothing (PreviewModeProvider).
   */
  preview?: PreviewContent;
  /** Edição rápida ON with the deck's draft open (administrator only): the cards show the draft's front / back. */
  draftView?: DraftPayload;
}) {
  const supabase = createAdminClient();
  const deck = preview?.deck;
  const { data: publishedCards } = deck
    ? { data: deckPreviewRows(deck) }
    : await supabase
        .from("flashcard_items")
        .select("id, group_id, group_position, group_label, position, text, answer, image_url, tip")
        .eq("page_id", pageId)
        .order("group_position")
        .order("position");
  const cards = publishedCards && !deck ? overlayCards(publishedCards, draftView) : publishedCards;

  if (!cards || cards.length === 0) {
    return <p className="text-muted-foreground text-sm">Conteúdo em preparação.</p>;
  }

  // Fetch SM-2 progress + attempt history for these cards so we can (a) resurface
  // due cards first inside the player and (b) show per-category stats on the grid.
  const progressByCard = new Map<number, { due_date: string; repetitions: number }>();
  // Full schedule per card — the four buttons show the next interval computed from it.
  const scheduleByCard = new Map<number, CardSchedule>();
  const latestResultByCard = new Map<number, "correct" | "incorrect">();
  let dueTodayCount = 0;
  // Brazilian calendar day — must match the SM-2 due dates written by
  // lib/review/sm2.ts and the counts in lib/review/queries.ts, or the player
  // releases cards a day early every evening.
  const todayKey = todayKeyBR();

  if (deck) {
    // Preview: every card is shown as new (no study record is read).
    dueTodayCount = cards.length;
  } else if (!USE_MOCK_DATA) {
    try {
      const userClient = await createClient();
      const { data: { user } } = await userClient.auth.getUser();
      if (user) {
        const cardIds = cards.map((c) => c.id);
        // SM-2 state now lives in the unified review_schedule (flashcard_progress
        // is frozen); read it back so due cards still resurface first.
        const [{ data: progress }, { data: attempts }] = await Promise.all([
          userClient
            .from("review_schedule")
            .select("item_id, due_date, repetitions, interval_days, ease_factor, lapses")
            .eq("user_id", user.id)
            .eq("item_type", "flashcard")
            .in("item_id", cardIds),
          userClient
            .from("flashcard_attempts")
            // Column is `attempted_at` (NOT created_at). Selecting/ordering by a
            // non-existent column makes PostgREST return null → the per-group
            // accuracy stats silently went empty in prod. Fixed.
            .select("flashcard_item_id, result, attempted_at")
            .eq("user_id", user.id)
            .in("flashcard_item_id", cardIds)
            .order("attempted_at", { ascending: false }),
        ]);
        for (const p of progress ?? []) {
          progressByCard.set(p.item_id as number, {
            due_date: p.due_date as string,
            repetitions: p.repetitions as number,
          });
          const sc = scheduleFromRow(p);
          if (sc) scheduleByCard.set(p.item_id as number, sc);
        }
        // DESC order means the first row seen per card is the latest attempt.
        for (const a of attempts ?? []) {
          const cid = a.flashcard_item_id as number;
          if (!latestResultByCard.has(cid)) {
            latestResultByCard.set(cid, a.result as "correct" | "incorrect");
          }
        }
        // Count: due-today = either no progress yet (new) OR due_date <= today
        for (const c of cards) {
          const prog = progressByCard.get(c.id);
          if (!prog || prog.due_date <= todayKey) dueTodayCount++;
        }
      }
    } catch {
      // Non-critical — falls back to original order
    }
  } else {
    dueTodayCount = cards.length;
  }

  // Sort cards within each group:
  //   - new cards (no progress) first (in original order)
  //   - then due-today cards (oldest due_date first)
  //   - then future-due cards (mastered, sorted by due_date asc)
  function cardSortKey(cardId: number, originalIdx: number): [number, string, number] {
    const prog = progressByCard.get(cardId);
    if (!prog) return [0, "", originalIdx]; // new
    if (prog.due_date <= todayKey) return [1, prog.due_date, originalIdx]; // due
    return [2, prog.due_date, originalIdx]; // future-due
  }

  // Single source: each group's stable id (Meu Plano links open a group by id — R4b) and the optional
  // area shown above its name (e.g. "Ortopedia" inside Outros). Absent before the patches → no area.
  const groupIdByPosition = new Map<number, number>();
  for (const card of cards) {
    const gid = (card as { group_id?: number | null }).group_id;
    if (gid != null && !groupIdByPosition.has(card.group_position)) groupIdByPosition.set(card.group_position, gid);
  }
  const areaByGroupId = new Map<number, string>();
  if (!USE_MOCK_DATA && groupIdByPosition.size > 0) {
    const { data: groupRows } = await supabase
      .from("flashcard_groups")
      .select("id, area")
      .in("id", [...groupIdByPosition.values()]);
    for (const g of (groupRows ?? []) as { id: number; area?: string | null }[]) {
      if (g.area) areaByGroupId.set(g.id, g.area);
    }
  }
  const areaOf = (position: number): string | null => {
    const gid = groupIdByPosition.get(position);
    return gid != null ? areaByGroupId.get(gid) ?? null : null;
  };

  const groupMap = new Map<number, CardGroup>();
  for (const card of cards) {
    if (!groupMap.has(card.group_position)) {
      groupMap.set(card.group_position, {
        position: card.group_position,
        label: card.group_label ? stripTags(card.group_label) : null,
        cards: [],
      });
    }
    groupMap.get(card.group_position)!.cards.push({
      id: card.id,
      text: card.text,
      answer: card.answer,
      image_url: card.image_url ?? null,
      tip: card.tip ?? null,
    });
  }

  // Sort cards within each group by SM-2 priority
  for (const group of groupMap.values()) {
    const indexed = group.cards.map((c, i) => ({ card: c, key: cardSortKey(c.id, i) }));
    indexed.sort((a, b) => {
      if (a.key[0] !== b.key[0]) return a.key[0] - b.key[0];
      if (a.key[1] !== b.key[1]) return a.key[1].localeCompare(b.key[1]);
      return a.key[2] - b.key[2];
    });
    group.cards = indexed.map((i) => i.card);
  }

  const byPosition = Array.from(groupMap.values()).sort((a, b) => a.position - b.position);

  // Assign a unique slug to every group (for the ?grupo= deep link) — in the STORED order, so an
  // address never changes because of how the list is shown.
  const slugByPosition = new Map<number, string>();
  const groupBySlug = new Map<string, CardGroup>();
  for (const g of byPosition) {
    let slug = slugifyLabel(g.label, g.position);
    if (groupBySlug.has(slug)) slug = `${slug}-${g.position}`;
    slugByPosition.set(g.position, slug);
    groupBySlug.set(slug, g);
  }

  // The deck lists its topics in alphabetical order, areas first when the deck has them (Outros) —
  // Karina 2026-11-29. Shown order only: group_position is not changed (the free deck reads it).
  const groups = sortTopicsByArea(byPosition, (g) => areaOf(g.position), (g) => g.label);

  // In the preview, the group links stay inside the preview route.
  const basePath = deck ? previewRouteFor(pageId) : `/app/${specialtySlug}/${pageSlug}`;
  const siblings = await getPageSiblings(pageId);

  // Per-group due-today + accuracy (used both on the grid and the in-player header).
  function groupDue(g: CardGroup): number {
    if (USE_MOCK_DATA || deck) return g.cards.length;
    let n = 0;
    for (const c of g.cards) {
      const prog = progressByCard.get(c.id);
      if (!prog || prog.due_date <= todayKey) n++;
    }
    return n;
  }
  function groupMastered(g: CardGroup): number {
    return g.cards.filter((c) => isMastered(scheduleByCard.get(c.id))).length;
  }
  function groupAccuracy(g: CardGroup): { answered: number; correctLatest: number } {
    let answered = 0;
    let correctLatest = 0;
    for (const c of g.cards) {
      const r = latestResultByCard.get(c.id);
      if (r) {
        answered++;
        if (r === "correct") correctLatest++;
      }
    }
    return { answered, correctLatest };
  }

  // Resolve the active group: single-group decks skip the grid; otherwise a valid
  // ?grupo= slug selects its category. No ?grupo= → the grid.
  // ?grupo= is either the group's slug (hub cards, shareable) or its stable id (Meu Plano links, R4b).
  const byId = (value: string): CardGroup | null => {
    if (!/^\d+$/.test(value)) return null;
    const id = Number(value);
    for (const g of groups) if (groupIdByPosition.get(g.position) === id) return g;
    return null;
  };
  const selectedGroup =
    groups.length === 1 ? groups[0] : grupo ? groupBySlug.get(grupo) ?? byId(grupo) : null;

  // A ?grupo= that names no group of this deck (e.g. a Meu Plano topic whose group was renamed or does not
  // exist) must NOT silently open the whole deck — Karina 2026-11-13: say there are no Flashcards linked to
  // the topic, and let the student choose to browse the deck.
  if (!selectedGroup && grupo && groups.length > 1) {
    return (
      <div className="space-y-4 rounded-xl border border-border bg-surface-1 p-5">
        <p className="text-base font-medium text-foreground">Ainda não há Flashcards vinculados a este tema.</p>
        <p className="text-sm text-muted-foreground">
          O tema que você abriu não tem um grupo de Flashcards correspondente neste baralho.
        </p>
        <a
          href={basePath}
          className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium text-foreground hover:bg-accent"
        >
          Ver todos os grupos de Flashcards
        </a>
      </div>
    );
  }

  // ── Grid view (multi-category deck, no/invalid ?grupo=) ─────────────────────────
  if (!selectedGroup) {
    const categories: CategoryCardData[] = groups.map((g) => {
      const acc = groupAccuracy(g);
      return {
        slug: slugByPosition.get(g.position)!,
        label: g.label ?? `Grupo ${g.position}`,
        area: areaOf(g.position),
        total: g.cards.length,
        due: groupDue(g),
        answered: acc.answered,
        correctLatest: acc.correctLatest,
      };
    });

    return (
      <FlashcardHub
        basePath={basePath}
        specialtySlug={specialtySlug}
        categories={categories}
        dueTodayCount={dueTodayCount}
        totalCards={cards.length}
        masteredCount={cards.filter((c) => isMastered(scheduleByCard.get(c.id))).length}
      />
    );
  }

  // ── Player view (single category) ───────────────────────────────────────────────
  const idx = groups.indexOf(selectedGroup);
  const nextGroup = groups.length > 1 && idx < groups.length - 1 ? groups[idx + 1] : null;
  const hasGrid = groups.length > 1;

  // Passive AudioCards nudge for the deck-done summary: the same cards in audio,
  // for the specialty just studied. Reaches AROUND the flashcard loop — never a
  // plan task, never a review item. Null when this specialty has no audiocards page.
  const { data: pageRow } = await supabase.from("pages").select("specialty_id").eq("id", pageId).single();
  const audiocardsSlug = await getAudiocardsSlugForSpecialty((pageRow?.specialty_id as number | null) ?? null);
  const audiocardsHref = audiocardsSlug ? `/app/${specialtySlug}/${audiocardsSlug}` : null;

  return (
    <FlashcardPlayer
      groups={[selectedGroup]}
      pageId={pageId}
      dueTodayCount={groupDue(selectedGroup)}
      totalCards={selectedGroup.cards.length}
      masteredCount={groupMastered(selectedGroup)}
      schedules={Object.fromEntries(
        selectedGroup.cards.flatMap((c) => {
          const sc = scheduleByCard.get(c.id);
          return sc ? [[c.id, sc] as const] : [];
        }),
      )}
      today={todayKey}
      gridHref={hasGrid ? basePath : null}
      nextCategoryHref={
        nextGroup ? `${basePath}?grupo=${encodeURIComponent(slugByPosition.get(nextGroup.position)!)}` : null
      }
      nextCategoryName={nextGroup?.label ?? null}
      nextDeckHref={siblings.nextHref}
      nextDeckTitle={siblings.nextTitle}
      specialtyHref={siblings.specialtyHref}
      specialtyName={siblings.specialtyName}
      audiocardsHref={audiocardsHref}
      // A plan visit is always ONE group (the plan links a topic's own group).
      planVisit={planUnits != null && grupo ? { target: planUnits } : null}
    />
  );
}

/**
 * A deck draft as flashcard_items rows: group position = the group's order in the draft, card position = its order
 * inside the group. Cards added in the draft get negative ids (no row exists; the preview never writes).
 */
function deckPreviewRows(deck: NonNullable<PreviewContent["deck"]>) {
  const rows: {
    id: number;
    group_id: number | null;
    group_position: number;
    group_label: string | null;
    position: number;
    text: string;
    answer: string;
    image_url: string | null;
    tip: string | null;
  }[] = [];
  let tmp = 0;
  deck.groups.forEach((g, gi) => {
    let pos = 0;
    for (const c of deck.cards) {
      if (c.group_key !== g.key) continue;
      pos += 1;
      rows.push({
        id: c.id ?? --tmp,
        group_id: g.id,
        group_position: gi + 1,
        group_label: g.label || null,
        position: pos,
        text: c.text,
        answer: c.answer,
        image_url: c.image_url,
        tip: c.tip,
      });
    }
  });
  return rows;
}
