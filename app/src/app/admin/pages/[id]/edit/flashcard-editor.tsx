"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { ChevronDown, ChevronUp, ArrowUp, ArrowDown, Trash2, Plus, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { DraftCard, DraftGroup } from "@/lib/content-drafts/shared";
import { toDraftDeck, type DeckDraft } from "@/lib/content-drafts/deck";
import type { DeckGroupRow, FlashcardRow } from "./page";

export { toDraftDeck, type DeckDraft };

/**
 * Flashcards deck editor (Etapa 4, Karina 2026-12-12). It edits the page's DRAFT: nothing reaches the students until
 * "Salvar e publicar" (content_flashcard_draft_publish), which keeps every card's id (study records, Revisão, the free
 * deck), moves removed cards to the retirados deck instead of deleting them, and regenerates the AudioCards texts.
 *  - The name of an existing group is the topic's name (navigation names follow topics.name): shown, not edited.
 *  - A new group gets its name here.
 *  - The cards of the free deck (free_flashcard_deck, 50 ids frozen) cannot be removed.
 * Without a draft (a retirados deck) the editor only shows the cards.
 */

type CardState = DraftCard & { uid: string; open: boolean };

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
}

let uidSeq = 0;
const nextUid = () => `c${++uidSeq}`;

export function FlashcardEditor({
  initial,
  groups: publishedGroups,
  freeCardIds,
  initialDraft = null,
  onChange,
  readOnly = false,
}: {
  initial: FlashcardRow[];
  groups: DeckGroupRow[];
  freeCardIds: number[];
  initialDraft?: DeckDraft | null;
  onChange?: (deck: DeckDraft) => void;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const published = useMemo(() => toDraftDeck(initial, publishedGroups), [initial, publishedGroups]);
  const start = initialDraft ?? published;
  const [groups, setGroups] = useState<DraftGroup[]>(start.groups);
  const [cards, setCards] = useState<CardState[]>(() => start.cards.map((c) => ({ ...c, uid: nextUid(), open: false })));
  const free = useMemo(() => new Set(freeCardIds), [freeCardIds]);
  const existingKeys = useMemo(() => new Set(published.groups.map((g) => g.key)), [published]);

  // Cards in display order: group by group, in the list's order inside each group (position = that order).
  const ordered = useMemo(() => groups.flatMap((g) => cards.filter((c) => c.group_key === g.key)), [groups, cards]);

  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  useEffect(() => {
    onChangeRef.current?.({
      groups,
      cards: ordered.map(({ uid: _u, open: _o, ...c }) => ({
        ...c,
        image_url: c.image_url ? c.image_url : null,
        tip: c.tip ? c.tip : null,
      })),
    });
  }, [groups, ordered]);

  const publishedIds = useMemo(() => new Set(published.cards.map((c) => c.id as number)), [published]);
  const keptIds = new Set(cards.map((c) => c.id).filter((id): id is number => id != null));
  const retiredCount = [...publishedIds].filter((id) => !keptIds.has(id)).length;

  function patch(uid: string, p: Partial<CardState>) {
    setCards((prev) => prev.map((c) => (c.uid === uid ? { ...c, ...p } : c)));
  }
  function addCard(groupKey: string) {
    setCards((prev) => [
      ...prev,
      { id: null, group_key: groupKey, text: "", answer: "", image_url: null, tip: null, uid: nextUid(), open: true },
    ]);
  }
  function addGroup() {
    let n = 1;
    const keys = new Set(groups.map((g) => g.key));
    while (keys.has(`n${n}`)) n++;
    setGroups((prev) => [...prev, { id: null, key: `n${n}`, label: "" }]);
  }
  function removeNewGroup(key: string) {
    if (existingKeys.has(key) || cards.some((c) => c.group_key === key)) return;
    setGroups((prev) => prev.filter((g) => g.key !== key));
  }
  function removeCard(uid: string) {
    setCards((prev) => prev.filter((c) => c.uid !== uid || (c.id != null && free.has(c.id))));
  }
  /** Up / down inside the card's group. */
  function move(uid: string, dir: -1 | 1) {
    setCards((prev) => {
      const i = prev.findIndex((c) => c.uid === uid);
      if (i < 0) return prev;
      const key = prev[i].group_key;
      let j = i + dir;
      while (j >= 0 && j < prev.length && prev[j].group_key !== key) j += dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }
  /** To another group: the card goes to the end of it. */
  function moveToGroup(uid: string, key: string) {
    setCards((prev) => {
      const card = prev.find((c) => c.uid === uid);
      if (!card || card.group_key === key) return prev;
      return [...prev.filter((c) => c.uid !== uid), { ...card, group_key: key }];
    });
  }

  const groupName = (g: DraftGroup, i: number) => (g.label.trim() ? stripHtml(g.label) : t("flashcardEditor.group", { n: i + 1 }));

  return (
    <div className="rounded-xl border border-border bg-surface-1" data-testid="flashcard-editor">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t("flashcardEditor.title")}</h2>
        <span className="text-xs text-muted-foreground">
          {t("flashcardEditor.countSummary", { cards: cards.length, groups: groups.length })}
        </span>
      </div>

      {readOnly && <p className="border-b border-border px-5 py-3 text-sm text-muted-foreground">{t("flashcardEditor.readOnly")}</p>}
      {!readOnly && retiredCount > 0 && (
        <p className="border-b border-border bg-surface-2/40 px-5 py-3 text-sm" data-testid="flashcard-retired-note">
          {t("flashcardEditor.retiredNote", { count: retiredCount })}
        </p>
      )}

      {cards.length === 0 && groups.length === 0 && (
        <div className="px-5 py-6 text-center text-sm text-muted-foreground">{t("flashcardEditor.empty")}</div>
      )}

      {groups.map((g, gi) => {
        const inGroup = ordered.filter((c) => c.group_key === g.key);
        const isNew = !existingKeys.has(g.key);
        return (
          <div key={g.key} className="border-b border-border" data-testid="flashcard-group">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-surface-2/40 px-5 py-3">
              {isNew && !readOnly ? (
                <>
                  <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("flashcardEditor.newGroupBadge")}
                  </span>
                  <input
                    type="text"
                    value={g.label}
                    onChange={(e) => setGroups((prev) => prev.map((x) => (x.key === g.key ? { ...x, label: e.target.value } : x)))}
                    placeholder={t("flashcardEditor.newGroupLabel")}
                    aria-label={t("flashcardEditor.newGroupLabel")}
                    className="min-h-11 min-w-0 flex-1 rounded border border-border bg-background px-2 text-base outline-none focus:border-brand/60 sm:text-sm"
                  />
                  {inGroup.length === 0 && (
                    <button
                      type="button"
                      onClick={() => removeNewGroup(g.key)}
                      className="inline-flex min-h-11 items-center rounded px-2 text-sm text-destructive hover:bg-destructive/10"
                    >
                      {t("flashcardEditor.removeNewGroup")}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 break-words text-sm font-semibold">{groupName(g, gi)}</span>
                  {!readOnly && (
                    <span className="text-xs text-muted-foreground" title={t("flashcardEditor.groupReadOnlyHint")}>
                      {t("flashcardEditor.groupReadOnly")}
                    </span>
                  )}
                </>
              )}
            </div>

            {inGroup.map((card, ci) => {
              const locked = card.id != null && free.has(card.id);
              return (
                <div key={card.uid} className="space-y-3 border-t border-border px-3 py-3 sm:px-5" data-testid="flashcard-card">
                  <div className="flex items-center gap-1">
                    <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{ci + 1}</span>
                    <span className="min-w-0 flex-1 truncate pl-1 text-sm">
                      {card.text ? stripHtml(card.text).slice(0, 80) : <span className="italic text-muted-foreground">{t("flashcardEditor.noQuestion")}</span>}
                    </span>
                    {locked && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={t("flashcardEditor.freeDeckLocked")}>
                        <Lock className="h-3.5 w-3.5" aria-hidden />
                        <span className="hidden sm:inline">{t("flashcardEditor.freeDeckBadge")}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => patch(card.uid, { open: !card.open })}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={card.open ? t("flashcardEditor.collapse") : t("flashcardEditor.expand")}
                    >
                      {card.open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    {!readOnly && (
                      <>
                        <button
                          type="button"
                          onClick={() => move(card.uid, -1)}
                          disabled={ci === 0}
                          className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded", ci === 0 ? "opacity-25" : "text-muted-foreground hover:bg-accent hover:text-foreground")}
                          aria-label={t("flashcardEditor.moveUp")}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => move(card.uid, 1)}
                          disabled={ci === inGroup.length - 1}
                          className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded", ci === inGroup.length - 1 ? "opacity-25" : "text-muted-foreground hover:bg-accent hover:text-foreground")}
                          aria-label={t("flashcardEditor.moveDown")}
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeCard(card.uid)}
                          disabled={locked}
                          className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded", locked ? "opacity-25" : "text-destructive hover:bg-destructive/10")}
                          aria-label={locked ? t("flashcardEditor.freeDeckLocked") : card.id != null ? t("flashcardEditor.retire") : t("flashcardEditor.delete")}
                          title={locked ? t("flashcardEditor.freeDeckLocked") : card.id != null ? t("flashcardEditor.retire") : t("flashcardEditor.delete")}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    )}
                  </div>

                  {card.open && (
                    <div className="space-y-3 sm:pl-7">
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium">{t("flashcardEditor.front")}</label>
                        {readOnly ? (
                          <div className="rounded-lg border border-border p-3 text-sm">{stripHtml(card.text)}</div>
                        ) : (
                          <RichTextEditor content={card.text} onChange={(html) => patch(card.uid, { text: html })} placeholder={t("flashcardEditor.frontPlaceholder")} minHeight="80px" />
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium">{t("flashcardEditor.back")}</label>
                        {readOnly ? (
                          <div className="rounded-lg border border-border p-3 text-sm">{stripHtml(card.answer)}</div>
                        ) : (
                          <RichTextEditor content={card.answer} onChange={(html) => patch(card.uid, { answer: html })} placeholder={t("flashcardEditor.backPlaceholder")} minHeight="80px" />
                        )}
                      </div>
                      {!readOnly && (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">{t("flashcardEditor.imageUrl")}</label>
                            <input
                              type="text"
                              value={card.image_url ?? ""}
                              onChange={(e) => patch(card.uid, { image_url: e.target.value })}
                              placeholder="https://…"
                              className="min-h-11 w-full rounded-lg border border-border bg-background px-3 font-mono text-base outline-none focus:border-brand/60 sm:text-xs"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-sm font-medium">{t("flashcardEditor.tip")}</label>
                            <input
                              type="text"
                              value={card.tip ?? ""}
                              onChange={(e) => patch(card.uid, { tip: e.target.value })}
                              placeholder={t("flashcardEditor.tipPlaceholder")}
                              className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base outline-none focus:border-brand/60 sm:text-sm"
                            />
                          </div>
                          {groups.length > 1 && (
                            <div className="space-y-1.5 sm:col-span-2">
                              <label className="text-sm font-medium">{t("flashcardEditor.moveToGroup")}</label>
                              <select
                                value={card.group_key}
                                onChange={(e) => moveToGroup(card.uid, e.target.value)}
                                className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base sm:text-sm"
                              >
                                {groups.map((x, xi) => (
                                  <option key={x.key} value={x.key}>
                                    {groupName(x, xi)}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {!readOnly && (
              <div className="px-5 py-3">
                <button
                  type="button"
                  onClick={() => addCard(g.key)}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-dashed border-border px-4 text-sm text-muted-foreground hover:border-brand/50 hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("flashcardEditor.addCard")}
                </button>
              </div>
            )}
          </div>
        );
      })}

      {!readOnly && (
        <div className="px-5 py-4">
          <button
            type="button"
            onClick={addGroup}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-dashed border-border px-4 text-sm text-muted-foreground hover:border-brand/50 hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("flashcardEditor.newGroup")}
          </button>
        </div>
      )}
    </div>
  );
}
