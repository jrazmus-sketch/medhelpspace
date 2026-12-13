"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { getDraftAudiocardPreview, getDraftKeyChanges, publishContentDraft } from "@/actions/content-drafts";
import type {
  AudiocardTextPreview,
  ContentSnapshot,
  FlashcardChangeKind,
  DraftPageMeta,
  KeyAlternative,
  KeyChange,
  KeyChangeKind,
  KeyCopy,
  KeyDecision,
  SnapshotChange,
} from "@/lib/content-drafts/shared";
import { keyDecisionKey } from "@/lib/content-drafts/shared";
import { cn } from "@/lib/utils";

const FIELD_KEYS: Record<keyof DraftPageMeta, string> = {
  title: "fieldTitle",
  slug: "fieldSlug",
  status: "fieldStatus",
  specialty_id: "fieldSpecialty",
  track_id: "fieldTrack",
  view: "fieldView",
  content_module_id: "fieldModule",
  notes: "fieldNotes",
};

const QUESTION_FIELD_KEYS = {
  question: "fieldQuestion",
  answers: "fieldAnswers",
  media_url: "fieldMedia",
  explanation_html: "fieldExplanation",
  annulled: "fieldAnnulled",
} as const;

type DecisionState = { mode: "same" | "new"; kind: KeyChangeKind | ""; reason: string };

function keyLabel(key: KeyAlternative[]): string {
  return key
    .map((k) => {
      const text = k.text.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
      // Many alternatives carry their letter in the text ("(B) …"): it is not repeated.
      return text.startsWith(`(${k.letter})`) ? text : `${k.letter}) ${text}`;
    })
    .join(" · ");
}

/** An AudioCard text as plain lines (paragraphs and line breaks kept), never as raw HTML. */
function plainText(html: string): string {
  return html
    .replace(/<\/(p|h[1-6]|li|div)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type PublishOutcome = "published" | "draft-changed";

/**
 * "Salvar e publicar" confirmation, shared by the Editor completo and the preview frame (Karina 2026-12-10).
 * Confirm → publish the draft at `revision`. When the published page changed after the draft began, nothing is
 * published: the changes are listed and only an explicit "Publicar meu rascunho mesmo assim" publishes over them.
 */
export function PublishDialog({
  pageId,
  revision,
  statusChange,
  removedTitles,
  questionPage = false,
  removedQuestions = 0,
  deckPage = false,
  retiredCards = 0,
  onClose,
  onDone,
}: {
  pageId: number;
  revision: number;
  /** The draft publishes or unpublishes the page as a whole (the existing status control). */
  statusChange: "publish" | "draft" | null;
  /** Lessons the draft removes (they go to retirados-*). */
  removedTitles: string[];
  /** Questões / Simulados page (Etapa 3): answer-key changes are confirmed here before publishing. */
  questionPage?: boolean;
  /** Questions the draft removes (answered ones go to the arquivo with their answers). */
  removedQuestions?: number;
  /** Flashcards deck (Etapa 4): the AudioCards texts the draft changes are shown, and the kind of change is asked. */
  deckPage?: boolean;
  /** Cards the draft removes (they go to the retirados deck, never deleted). */
  retiredCards?: number;
  onClose: () => void;
  onDone: (outcome: PublishOutcome) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changes, setChanges] = useState<SnapshotChange[] | null>(null);
  const [shownLive, setShownLive] = useState<ContentSnapshot | null>(null);
  // Answer-key changes (Karina 2026-12-10): every answered question whose key changes needs an explicit choice.
  const [keyChanges, setKeyChanges] = useState<KeyChange[] | null>(questionPage ? null : []);
  const [decisions, setDecisions] = useState<Record<string, DecisionState>>({});
  // Flashcards deck (Etapa 4): the AudioCards whose generated text changes, and the change-log kind (optional).
  const [audiocards, setAudiocards] = useState<AudiocardTextPreview[] | null>(deckPage ? null : []);
  const [changeKind, setChangeKind] = useState<FlashcardChangeKind>("nao_esclarecida");

  useEffect(() => {
    if (!deckPage) return;
    let live = true;
    void getDraftAudiocardPreview(pageId).then((r) => {
      if (!live) return;
      if (r.ok) setAudiocards(r.audiocards.filter((a) => a.changed));
      else {
        // The draft cannot be applied as it is: the publication would refuse it too — say why now.
        setAudiocards([]);
        setError(deckError(r.error, r.position));
      }
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckPage, pageId]);

  function deckError(code: string, position?: number, freePositions?: number[]): string {
    if (code === "FREE_DECK_CARD") return t("pageEdit.draft.errorFreeDeckCard", { list: (freePositions ?? []).join(", ") });
    if (code === "INVALID_CARD") return t("pageEdit.draft.errorInvalidCard", { position: position ?? 0 });
    if (code === "INVALID_GROUP") return t("pageEdit.draft.errorInvalidGroup", { position: position ?? 0 });
    if (code === "GROUP_REMOVED") return t("pageEdit.draft.errorGroupRemoved");
    return t("errors.generic");
  }

  useEffect(() => {
    if (!questionPage) return;
    let live = true;
    void getDraftKeyChanges(pageId).then((r) => {
      if (!live) return;
      if (r.ok) setKeyChanges(r.changes);
      else {
        setKeyChanges([]);
        setError(t("errors.generic"));
      }
    });
    return () => {
      live = false;
    };
  }, [questionPage, pageId, t]);

  // Karina 2026-12-11: every key change (answered or not) and every annulment needs a reason; an answered key
  // change also needs its option. A reminder lists what else to check when the key changes.
  const all = keyChanges ?? [];
  const keyRows = all.filter((c) => c.change !== "annulment");
  const answered = keyRows.filter((c) => c.answers_recorded > 0);
  const unanswered = keyRows.filter((c) => c.answers_recorded === 0);
  const annulments = all.filter((c) => c.change === "annulment");
  const blank: DecisionState = { mode: "same", kind: "", reason: "" };
  const decisionFor = (c: KeyChange): DecisionState => decisions[keyDecisionKey(c)] ?? blank;
  // A key correction of an official question reaches every copy (Karina 2026-12-11): a copy that cannot receive it
  // now (a draft open on its page, …) blocks the publication until it is resolved — never overwritten.
  const copiesBlocked = keyRows.some((c) => (c.copies ?? []).some((x) => x.blocked != null));
  // Karina 2026-12-13: only the key reaches the other copies, so the reminder also asks for their explanations.
  const hasCopies = keyRows.some((c) => (c.copies ?? []).length > 0);
  const decisionsComplete = all.every((c) => {
    const d = decisionFor(c);
    if (d.reason.trim() === "") return false;
    if (c.change === "annulment" || c.answers_recorded === 0) return true;
    return d.mode === "new" ? !c.official : d.kind !== "";
  });
  function setDecision(c: KeyChange, patch: Partial<DecisionState>) {
    const k = keyDecisionKey(c);
    setDecisions((prev) => ({ ...prev, [k]: { ...(prev[k] ?? blank), ...patch } }));
  }
  function keyDecisions(): Record<string, KeyDecision> | null {
    if (all.length === 0) return null;
    const out: Record<string, KeyDecision> = {};
    for (const c of all) {
      const d = decisionFor(c);
      const reason = d.reason.trim();
      out[keyDecisionKey(c)] =
        c.change !== "annulment" && c.answers_recorded > 0 && d.mode === "new"
          ? { mode: "new", reason }
          : c.change !== "annulment" && c.answers_recorded > 0
            ? { mode: "same", kind: d.kind as KeyChangeKind, reason }
            : { mode: "same", reason };
    }
    return out;
  }
  function copiesField(c: KeyChange) {
    const copies = c.copies ?? [];
    if (copies.length === 0) return null;
    const blockText: Record<NonNullable<KeyCopy["blocked"]>, string> = {
      draft: t("pageEdit.draft.keyCopyBlockedDraft"),
      same_page: t("pageEdit.draft.keyCopyBlockedSamePage"),
      alternatives: t("pageEdit.draft.keyCopyBlockedAlternatives"),
    };
    return (
      <div className="space-y-1.5 rounded-lg bg-surface-2 p-2.5" data-testid="key-copies">
        <p className="font-medium">{t("pageEdit.draft.keyCopiesTitle", { count: copies.length })}</p>
        <p className="text-muted-foreground">{t("pageEdit.draft.keyCopiesIntro")}</p>
        <ul className="space-y-1.5">
          {copies.map((x) => (
            <li key={x.question_id} className={cn("rounded-md border p-2", x.blocked ? "border-destructive/60" : "border-border")}>
              <span className="font-medium break-words">{x.page_title}</span>{" "}
              <span className="text-muted-foreground">
                · {x.page_status === "publish" ? t("pageEdit.draft.keyCopyPublished") : t("pageEdit.draft.keyCopyUnpublished")} ·{" "}
                {t("pageEdit.draft.keyCopyAnswers", { count: x.answers_recorded })}
              </span>
              {x.aligned && <span className="block text-muted-foreground">{t("pageEdit.draft.keyCopyAligned")}</span>}
              {x.blocked && <span className="block font-medium text-destructive">{blockText[x.blocked]}</span>}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  function reasonField(c: KeyChange) {
    const d = decisionFor(c);
    return (
      <label className="block">
        <span className="text-muted-foreground">{t("pageEdit.draft.keyReasonRequired")}</span>
        <textarea
          rows={2}
          value={d.reason}
          maxLength={500}
          required
          aria-invalid={d.reason.trim() === ""}
          placeholder={t("pageEdit.draft.keyReasonPlaceholder")}
          onChange={(e) => setDecision(c, { reason: e.target.value })}
          className="mt-1 w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm"
        />
      </label>
    );
  }

  async function publish(acceptLive: ContentSnapshot | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await publishContentDraft(pageId, revision, acceptLive, keyDecisions(), deckPage ? changeKind : null);
      if (res.ok) {
        onDone("published");
        return;
      }
      if (res.error === "BASE_CHANGED") {
        setChanges(res.changes);
        setShownLive(res.live);
        return;
      }
      if (res.error === "DRAFT_CHANGED" || res.error === "NO_DRAFT") {
        setError(t("pageEdit.draft.errorDraftChanged"));
        onDone("draft-changed");
        return;
      }
      if (res.error === "KEY_CHANGE_UNCONFIRMED") {
        // The list changed since the dialog opened (e.g. a new answer was recorded): show it again.
        setKeyChanges(res.keyChanges);
        setError(t("pageEdit.draft.keyNeedDecision"));
        return;
      }
      if (res.error === "KEY_COPIES_BLOCKED") {
        setError(t("pageEdit.draft.keyCopiesBlockedError", { pages: res.blocked.map((b) => b.page_title).join(", ") }));
        // Show which copies block, as they are now.
        const fresh = await getDraftKeyChanges(pageId);
        if (fresh.ok) setKeyChanges(fresh.changes);
        return;
      }
      if (res.error === "LETTER_MISMATCH") {
        setError(t("pageEdit.draft.errorLetterMismatch", { position: res.position, letters: res.letters.join(", ") }));
        return;
      }
      if (res.error === "OFFICIAL_ALTERNATIVES") {
        setError(t("pageEdit.draft.errorOfficialAlternatives", { position: res.position }));
        return;
      }
      if (res.error === "FREE_DECK_CARD") {
        setError(deckError(res.error, undefined, res.freePositions));
        return;
      }
      if (res.error === "INVALID_CARD" || res.error === "INVALID_GROUP") {
        setError(deckError(res.error, res.position));
        return;
      }
      if (res.error === "GROUP_REMOVED") {
        setError(deckError(res.error));
        return;
      }
      if (res.error === "SLUG_TAKEN") setError(t("pageEdit.slugTaken"));
      else if (res.error === "INVALID") setError(t("pageEdit.draft.errorInvalid"));
      else if (res.error === "INVALID_QUESTION") setError(t("pageEdit.draft.errorInvalidQuestion"));
      else if (res.error === "KEY_CHANGE_OFFICIAL_SAME_RECORD") setError(t("pageEdit.draft.keyOptionNewOfficial"));
      else setError(t("errors.generic"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setBusy(false);
    }
  }

  function describe(c: SnapshotChange): string {
    switch (c.kind) {
      case "page":
        return t("pageEdit.draft.changeField", {
          field: t(`pageEdit.draft.${FIELD_KEYS[c.field]}`),
          before: c.before,
          after: c.after,
        });
      case "lesson":
        if (c.field === "title") return t("pageEdit.draft.changeLessonTitle", { before: c.before, after: c.after });
        if (c.field === "audio_url") return t("pageEdit.draft.changeLessonAudio", { title: c.lessonTitle });
        return t("pageEdit.draft.changeLessonText", { title: c.lessonTitle });
      case "lesson-added":
        return t("pageEdit.draft.changeLessonAdded", { title: c.lessonTitle });
      case "lesson-removed":
        return t("pageEdit.draft.changeLessonRemoved", { title: c.lessonTitle });
      case "question":
        return t("pageEdit.draft.changeQuestion", {
          position: c.position,
          field: t(`pageEdit.draft.${QUESTION_FIELD_KEYS[c.field]}`),
        });
      case "question-added":
        return t("pageEdit.draft.changeQuestionAdded", { position: c.position });
      case "question-removed":
        return t("pageEdit.draft.changeQuestionRemoved", { position: c.position });
      case "card":
        return t("pageEdit.draft.changeCard", { group: c.groupLabel, field: t(`pageEdit.draft.cardField_${c.field}`) });
      case "card-added":
        return t("pageEdit.draft.changeCardAdded", { group: c.groupLabel });
      case "card-removed":
        return t("pageEdit.draft.changeCardRemoved", { group: c.groupLabel });
      case "group-added":
        return t("pageEdit.draft.changeGroupAdded", { label: c.label });
      case "order":
        return t(
          questionPage ? "pageEdit.draft.changeOrderQuestions" : deckPage ? "pageEdit.draft.changeOrderCards" : "pageEdit.draft.changeOrder",
        );
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-surface-1 p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {changes ? (
          <>
            <h3 className="text-base font-semibold">{t("pageEdit.draft.conflictTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.conflictBody")}</p>
            <ul className="mt-3 max-h-60 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
              {changes.map((c, i) => (
                <li key={i} className="break-words">{describe(c)}</li>
              ))}
            </ul>
            <p className="mt-3 text-sm font-medium">{t("pageEdit.draft.conflictWarn")}</p>
          </>
        ) : (
          <>
            <h3 className="text-base font-semibold">{t("pageEdit.draft.publishTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.publishBody")}</p>
            {statusChange && (
              <p className="mt-2 text-sm text-muted-foreground">
                {statusChange === "publish" ? t("pageEdit.confirmPublishBody") : t("pageEdit.confirmUnpublishBody")}
              </p>
            )}
            {removedTitles.length > 0 && (
              <>
                <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.publishRetired")}</p>
                <ul className="mt-1 list-disc pl-5 text-sm">
                  {removedTitles.map((title, i) => (
                    <li key={i} className="break-words">{title}</li>
                  ))}
                </ul>
              </>
            )}
            {removedQuestions > 0 && (
              <p className="mt-2 text-sm text-muted-foreground">
                {t("pageEdit.draft.questionsRemoved", { count: removedQuestions })}
              </p>
            )}
            {retiredCards > 0 && (
              <p className="mt-2 text-sm text-muted-foreground" data-testid="publish-retired-cards">
                {t("pageEdit.draft.cardsRetired", { count: retiredCards })}
              </p>
            )}
            {deckPage && (
              <div className="mt-4 space-y-3 text-sm" data-testid="deck-publish">
                {audiocards === null ? (
                  <p className="text-muted-foreground">{t("pageEdit.draft.audiocardsLoading")}</p>
                ) : audiocards.length === 0 ? (
                  <p className="text-muted-foreground">{t("pageEdit.draft.audiocardsNone")}</p>
                ) : (
                  <div className="space-y-1.5" data-testid="audiocards-changed">
                    <p className="font-medium">{t("pageEdit.draft.audiocardsChanged", { count: audiocards.length })}</p>
                    <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                      {audiocards.map((a) => (
                        <li key={a.group_id} className="break-words">
                          <details>
                            <summary className="min-h-11 cursor-pointer py-2">{a.label}</summary>
                            <p className="whitespace-pre-line rounded-lg bg-surface-2 p-2 text-foreground" data-testid="audiocard-draft-text">
                              {plainText(a.draft_html)}
                            </p>
                          </details>
                        </li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground">{t("pageEdit.draft.audiocardsAudioNote")}</p>
                  </div>
                )}
                <label className="block">
                  <span className="font-medium">{t("pageEdit.draft.cardKindLabel")}</span>
                  <select
                    value={changeKind}
                    onChange={(e) => setChangeKind(e.target.value as FlashcardChangeKind)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm"
                  >
                    <option value="nao_esclarecida">{t("pageEdit.draft.cardKindUnspecified")}</option>
                    <option value="editorial">{t("pageEdit.draft.cardKindEditorial")}</option>
                    <option value="clinica">{t("pageEdit.draft.cardKindClinical")}</option>
                  </select>
                  <span className="mt-1 block text-muted-foreground">{t("pageEdit.draft.cardKindHint")}</span>
                </label>
              </div>
            )}
            {questionPage && keyChanges === null && (
              <p className="mt-3 text-sm text-muted-foreground">{t("pageEdit.draft.keyLoading")}</p>
            )}
            {answered.length > 0 && (
              <div className="mt-4 space-y-3" data-testid="key-changes">
                <h4 className="text-sm font-semibold">{t("pageEdit.draft.keyTitle")}</h4>
                <p className="text-sm text-muted-foreground">{t("pageEdit.draft.keyIntro")}</p>
                {answered.map((c) => {
                  const d = decisionFor(c);
                  const name = `key-${c.question_id}`;
                  return (
                    <fieldset key={c.question_id} className="space-y-2 rounded-lg border border-border p-3 text-sm">
                      <legend className="px-1 font-medium">
                        {t("pageEdit.draft.keyQuestion", { position: c.position })}
                      </legend>
                      {c.question && <p className="line-clamp-2 text-muted-foreground">{c.question}</p>}
                      <dl className="space-y-1.5">
                        <div>
                          <dt className="text-muted-foreground">{t("pageEdit.draft.keyPrevious")}</dt>
                          <dd className="break-words">{keyLabel(c.previous_key)}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">{t("pageEdit.draft.keyNew")}</dt>
                          <dd className="break-words font-medium">{keyLabel(c.new_key)}</dd>
                        </div>
                        <div className="flex flex-wrap gap-x-2">
                          <dt className="text-muted-foreground">{t("pageEdit.draft.keyAnswersLabel")}:</dt>
                          <dd className="font-medium">
                            {c.answers_recorded}
                            {(c.copies?.length ?? 0) > 0 && c.answers_recorded_here != null && (
                              <span className="font-normal text-muted-foreground">
                                {" "}({t("pageEdit.draft.keyAnswersHere")}: {c.answers_recorded_here})
                              </span>
                            )}
                          </dd>
                        </div>
                      </dl>
                      {copiesField(c)}
                      <p>
                        <span className="font-medium">{t("pageEdit.draft.keyConsequencesLabel")}: </span>
                        <span className="text-muted-foreground">{t("pageEdit.draft.keyConsequences")}</span>
                      </p>
                      <p className="font-medium">{t("pageEdit.draft.keyOptions")}</p>
                      <label className="flex min-h-11 items-start gap-2">
                        <input
                          type="radio"
                          name={name}
                          className="mt-1"
                          checked={d.mode === "same"}
                          onChange={() => setDecision(c, { mode: "same" })}
                        />
                        <span>
                          <span className="font-medium">{t("pageEdit.draft.keyOptionSame")}</span>
                          <span className="block text-muted-foreground">{t("pageEdit.draft.keyOptionSameHint")}</span>
                        </span>
                      </label>
                      {d.mode === "same" && (
                        <select
                          aria-label={t("pageEdit.draft.keyKindLabel")}
                          value={d.kind}
                          onChange={(e) => setDecision(c, { kind: e.target.value as KeyChangeKind | "" })}
                          className="min-h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm"
                        >
                          <option value="">{t("pageEdit.draft.keyKindChoose")}</option>
                          <option value="correcao_cadastro">{t("pageEdit.draft.keyKindCadastro")}</option>
                          <option value="retificacao_inep">{t("pageEdit.draft.keyKindInep")}</option>
                        </select>
                      )}
                      <label className={cn("flex min-h-11 items-start gap-2", c.official && "opacity-60")}>
                        <input
                          type="radio"
                          name={name}
                          className="mt-1"
                          disabled={c.official}
                          checked={d.mode === "new"}
                          onChange={() => setDecision(c, { mode: "new" })}
                        />
                        <span>
                          <span className="font-medium">{t("pageEdit.draft.keyOptionNew")}</span>
                          <span className="block text-muted-foreground">
                            {c.official ? t("pageEdit.draft.keyOptionNewOfficial") : t("pageEdit.draft.keyOptionNewHint")}
                          </span>
                        </span>
                      </label>
                      {reasonField(c)}
                    </fieldset>
                  );
                })}
              </div>
            )}
            {unanswered.length > 0 && (
              <div className="mt-4 space-y-3" data-testid="key-changes-unanswered">
                <p className="text-sm text-muted-foreground">
                  {t("pageEdit.draft.keyUnanswered", { list: unanswered.map((c) => c.position).join(", ") })}
                </p>
                {unanswered.map((c) => (
                  <fieldset key={c.question_id} className="space-y-2 rounded-lg border border-border p-3 text-sm">
                    <legend className="px-1 font-medium">{t("pageEdit.draft.keyQuestion", { position: c.position })}</legend>
                    <dl className="space-y-1.5">
                      <div>
                        <dt className="text-muted-foreground">{t("pageEdit.draft.keyPrevious")}</dt>
                        <dd className="break-words">{keyLabel(c.previous_key)}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{t("pageEdit.draft.keyNew")}</dt>
                        <dd className="break-words font-medium">{keyLabel(c.new_key)}</dd>
                      </div>
                    </dl>
                    {copiesField(c)}
                    {reasonField(c)}
                  </fieldset>
                ))}
              </div>
            )}
            {annulments.length > 0 && (
              <div className="mt-4 space-y-3" data-testid="annulments">
                <h4 className="text-sm font-semibold">{t("pageEdit.draft.annulTitle")}</h4>
                {annulments.map((c) => (
                  <fieldset key={`a${c.question_id}`} className="space-y-2 rounded-lg border border-border p-3 text-sm">
                    <legend className="px-1 font-medium">{t("pageEdit.draft.keyQuestion", { position: c.position })}</legend>
                    {c.question && <p className="line-clamp-2 text-muted-foreground">{c.question}</p>}
                    <p className="font-medium">
                      {c.annulled ? t("pageEdit.draft.annulOn") : t("pageEdit.draft.annulOff")}
                    </p>
                    <div className="flex flex-wrap gap-x-2">
                      <span className="text-muted-foreground">{t("pageEdit.draft.keyAnswersLabel")}:</span>
                      <span className="font-medium">{c.answers_recorded}</span>
                    </div>
                    <p className="text-muted-foreground">{t("pageEdit.draft.annulConsequences")}</p>
                    {reasonField(c)}
                  </fieldset>
                ))}
              </div>
            )}
            {keyRows.length > 0 && (
              <div className="mt-4 rounded-lg border border-border bg-surface-2 p-3 text-sm" data-testid="key-reminder">
                <p className="font-medium">{t("pageEdit.draft.keyReminderTitle")}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                  {(hasCopies
                    ? (["Comment", "Wrong", "Feedback", "Pega", "Resumo", "Copies", "Refs"] as const)
                    : (["Comment", "Wrong", "Feedback", "Pega", "Resumo", "Refs"] as const)
                  ).map((k) => (
                    <li key={k}>{t(`pageEdit.draft.keyReminder${k}`)}</li>
                  ))}
                </ul>
              </div>
            )}
            {copiesBlocked && (
              <p className="mt-3 text-sm font-medium text-destructive" data-testid="key-copies-blocked">
                {t("pageEdit.draft.keyCopiesBlocked")}
              </p>
            )}
            {all.length > 0 && !decisionsComplete && (
              <p className="mt-3 text-sm font-medium">{t("pageEdit.draft.keyNeedDecision")}</p>
            )}
          </>
        )}
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
          >
            {changes ? t("pageEdit.draft.conflictBack") : t("pageEdit.draft.publishBack")}
          </button>
          <button
            type="button"
            disabled={busy || keyChanges === null || audiocards === null || !decisionsComplete || copiesBlocked}
            onClick={() => publish(changes ? shownLive : null)}
            className={cn(
              "inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-60",
              "bg-brand text-brand-fg",
            )}
          >
            {busy
              ? t("common.loading")
              : changes
                ? t("pageEdit.draft.conflictPublishAnyway")
                : t("pageEdit.draft.publishAction")}
          </button>
        </div>
      </div>
    </div>
  );
}
