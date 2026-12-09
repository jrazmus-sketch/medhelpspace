"use client";

/**
 * Meu Plano — today's activities grouped by topic (visual proposal, Karina 2026-11-30, item 2).
 *
 * Presentation only. The list it receives is the plan's (derive.ts): same activities, same order, same minutes,
 * same links. It only puts a topic's activities under one heading (lib/study-plan/group-day.ts), shows the status
 * of each, and keeps a long day short on screen ("Mostrar as outras…"). Every activity stays the same link to its
 * player, where progress is recorded as before — nothing here records or marks anything.
 *
 * "Concluídas hoje" (`ConcluidasHoje`) is a SEPARATE approval item: it is rendered only when `showDoneToday` is
 * true, and removing it is deleting that component and its one call.
 */
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  ClipboardList, ScrollText, Headphones, Layers, Sparkles, ChevronRight, ChevronDown,
  Target, FileStack, Check, CircleDashed, Circle,
} from "lucide-react";
import type { DoneTodayItem, PlanItem } from "@/lib/study-plan/derive";
import {
  groupDay, visibleSplit, hiddenSummary, rowLabel, rowDetail,
  type DayBlock, type TopicBlock,
} from "@/lib/study-plan/group-day";
import { planUnitsOf, withPlanContext } from "@/lib/study-plan/plan-context";

type IconType = React.ComponentType<{ size?: number; className?: string; style?: React.CSSProperties; "aria-hidden"?: boolean }>;

export const ICON_MAP: Record<PlanItem["iconHint"], IconType> = {
  quiz: ClipboardList,
  simulado: FileStack,
  lesson: ScrollText,
  audio: Headphones,
  flashcards: Layers,
  memorecards: Sparkles,
  revalida_up: Target,
};

export const ITEM_COLOR: Record<PlanItem["iconHint"], string> = {
  quiz: "var(--c-questoes)",
  simulado: "var(--plan-c-simulado)",
  lesson: "var(--c-resumos)",
  audio: "var(--c-medvoice)",
  flashcards: "var(--plan-c-flashcards)",
  memorecards: "var(--plan-c-memorecards)",
  revalida_up: "var(--c-revalida)",
};

const META: React.CSSProperties = { color: "var(--plan-meta-fg)" };

// ── Status ────────────────────────────────────────────────────────────────────

type Status = "pending" | "in_progress" | "done";

const STATUS_TEXT: Record<Status, string> = {
  pending: "Pendente",
  in_progress: "Em andamento",
  done: "Concluída",
};

/** Text + icon, never colour alone. */
export function StatusPill({ status }: { status: Status }) {
  const Icon = status === "done" ? Check : status === "in_progress" ? CircleDashed : Circle;
  const tone = status === "done" ? "done" : status === "in_progress" ? "progress" : "pending";
  return (
    <span
      style={{
        display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0,
        padding: "2px 8px", borderRadius: 999, fontSize: 14, fontWeight: 600, lineHeight: 1.35,
        color: `var(--plan-${tone}-fg)`, background: `var(--plan-${tone}-bg)`, whiteSpace: "nowrap",
      }}
    >
      <Icon size={12} aria-hidden />
      {STATUS_TEXT[status]}
    </span>
  );
}

// ── The list ──────────────────────────────────────────────────────────────────

export function TodayList({
  items,
  doneToday,
  showDoneToday,
}: {
  items: PlanItem[];
  doneToday: DoneTodayItem[];
  /** Separate approval item ("Concluídas hoje"). */
  showDoneToday: boolean;
}) {
  const blocks = groupDay(items);
  const split = visibleSplit(blocks);
  const [showRest, setShowRest] = useState(false);
  const firstHiddenRef = useRef<HTMLButtonElement>(null);
  const restId = useId();
  const rest = hiddenSummary(split.hidden);

  useEffect(() => {
    if (showRest) firstHiddenRef.current?.focus();
  }, [showRest]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {split.head.map((b, i) => <Block key={blockKey(b, i)} block={b} defaultOpen />)}

      {split.hidden.length > 0 && (
        <>
          {showRest && (
            <div id={restId} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {split.hidden.map((b, i) => (
                <Block key={blockKey(b, i)} block={b} defaultOpen={false} headerRef={i === 0 ? firstHiddenRef : undefined} />
              ))}
            </div>
          )}
          <button
            type="button"
            aria-expanded={showRest}
            aria-controls={restId}
            onClick={() => setShowRest((v) => !v)}
            className="min-h-11"
            style={{
              display: "flex", alignItems: "center", justifyContent: "center", gap: 8, width: "100%",
              padding: "10px 14px", borderRadius: "var(--radius)", cursor: "pointer",
              border: "1px dashed var(--border)", background: "var(--surface-1)",
              fontSize: 14, fontWeight: 600, color: "var(--brand-text, var(--brand))", textAlign: "center",
              overflowWrap: "anywhere",
            }}
          >
            {showRest
              ? "Mostrar menos"
              : `Mostrar as outras ${rest.activities} ${rest.activities === 1 ? "atividade" : "atividades"} (${rest.topics} ${rest.topics === 1 ? "tema" : "temas"} · ~${rest.minutes} min)`}
            <ChevronDown size={16} aria-hidden style={{ flexShrink: 0, transform: showRest ? "rotate(180deg)" : undefined }} />
          </button>
        </>
      )}

      {split.tail.map((b, i) => <Block key={blockKey(b, i)} block={b} defaultOpen />)}

      {showDoneToday && doneToday.length > 0 && <ConcluidasHoje items={doneToday} />}
    </div>
  );
}

function blockKey(b: DayBlock, i: number): string {
  return b.type === "topic" ? `t${b.topicId}` : `s${i}-${b.item.href}-${b.item.title}`;
}

function Block({
  block, defaultOpen, headerRef,
}: {
  block: DayBlock;
  defaultOpen: boolean;
  headerRef?: React.Ref<HTMLButtonElement>;
}) {
  if (block.type === "single") return <FixedBlock item={block.item} />;
  return <TopicGroup group={block} defaultOpen={defaultOpen} headerRef={headerRef} />;
}

// ── A topic and its activities ────────────────────────────────────────────────

function TopicGroup({
  group, defaultOpen, headerRef,
}: {
  group: TopicBlock;
  defaultOpen: boolean;
  headerRef?: React.Ref<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const n = group.items.length;
  return (
    <div style={{ background: "var(--surface-1)", border: "1px solid var(--surface-2)", borderRadius: "var(--radius)" }}>
      <button
        ref={headerRef}
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        className="min-h-11"
        style={{
          display: "flex", alignItems: "flex-start", gap: 10, width: "100%", padding: "12px 14px",
          background: "transparent", border: "none", cursor: "pointer", textAlign: "left", color: "inherit",
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-.01em", lineHeight: 1.35, overflowWrap: "anywhere" }}>
            {group.title}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 8px", marginTop: 4 }}>
            <StatusPill status={group.status} />
            <span style={{ ...META, fontSize: 14, lineHeight: 1.4, overflowWrap: "anywhere" }}>
              {group.specialtyName ? `${group.specialtyName} · ` : ""}
              {n} {n === 1 ? "atividade" : "atividades"} · ~{group.minutes} min
            </span>
          </div>
        </div>
        <ChevronDown
          size={18}
          aria-hidden
          style={{ ...META, flexShrink: 0, marginTop: 3, transition: "transform .15s", transform: open ? "rotate(180deg)" : undefined }}
        />
      </button>
      {open && (
        <ul id={bodyId} style={{ listStyle: "none", margin: 0, padding: "0 6px 6px", display: "flex", flexDirection: "column", gap: 2 }}>
          {group.items.map((item, i) => (
            <li key={`${item.href}-${i}`}>
              <ActivityRow item={item} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One activity: the same link the card had, to the same player — carrying `?plano=<scheduled amount>` so the
 * player offers "Concluir e voltar ao Meu Plano" once the scheduled part is done (Karina 2026-12-09).
 */
function ActivityRow({ item }: { item: PlanItem }) {
  const Icon = ICON_MAP[item.iconHint];
  const color = ITEM_COLOR[item.iconHint];
  const detail = rowDetail(item);
  return (
    <Link
      href={withPlanContext(item.href, planUnitsOf(item))}
      className="min-h-12 hover:bg-[var(--surface-2)] transition-colors"
      style={{
        display: "flex", alignItems: "center", gap: 10, padding: "8px 8px",
        borderRadius: "var(--radius-sm, var(--radius))", textDecoration: "none", color: "inherit",
        borderTop: "1px solid var(--surface-2)",
      }}
    >
      <div
        style={{
          width: 32, height: 32, borderRadius: 7, flexShrink: 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          background: `color-mix(in srgb, ${color} 15%, transparent)`, color,
        }}
      >
        <Icon size={16} aria-hidden />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 8px" }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{rowLabel(item)}</span>
          {item.status === "in_progress" && <StatusPill status="in_progress" />}
        </div>
        {detail && (
          <div style={{ ...META, fontSize: 14, lineHeight: 1.4, marginTop: 2, overflowWrap: "anywhere" }}>
            {detail}
          </div>
        )}
      </div>
      <span style={{ fontSize: 14, fontWeight: 600, flexShrink: 0, whiteSpace: "nowrap" }}>~{item.estimatedMinutes} min</span>
      <ChevronRight size={16} aria-hidden style={{ ...META, flexShrink: 0 }} />
    </Link>
  );
}

// ── Fixed blocks (MedHelp 60D, Revisão, mini simulados) — the card they always had ─

function FixedBlock({ item }: { item: PlanItem }) {
  const Icon = ICON_MAP[item.iconHint];
  const color = ITEM_COLOR[item.iconHint];
  return (
    <div>
      <Link
        href={item.href}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "16px 18px",
          background: "var(--surface-1)",
          border: "1px solid var(--surface-2)",
          borderRadius: "var(--radius)",
          textDecoration: "none",
          transition: "border-color 0.15s, background 0.15s",
        }}
      >
        <div
          style={{
            width: 40, height: 40, borderRadius: 8, flexShrink: 0,
            display: "flex", alignItems: "center", justifyContent: "center",
            background: `color-mix(in srgb, ${color} 15%, transparent)`,
            color,
          }}
        >
          <Icon size={18} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-.01em", overflowWrap: "anywhere" }}>
            {item.title}
          </div>
          {item.lines ? (
            // Mini simulado / 60D block: total estimated time, today's part when it is
            // split between days, and the action — each on its own line.
            <div style={{ ...META, fontSize: 14, marginTop: 3, lineHeight: 1.5, overflowWrap: "anywhere" }}>
              {item.lines.map((line, j) => (
                <div key={j}>{line}</div>
              ))}
              {item.cta && (
                <div style={{ marginTop: 4, fontSize: 14, fontWeight: 600, color: "var(--brand-text, var(--brand))" }}>
                  {item.cta}
                </div>
              )}
            </div>
          ) : (
            <div style={{ ...META, fontSize: 14, marginTop: 3, lineHeight: 1.4, overflowWrap: "anywhere" }}>
              {item.subtitle} · ~{item.estimatedMinutes} min
            </div>
          )}
        </div>
        <ChevronRight size={16} style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
      </Link>
      {/* A second way out, outside the card (a link cannot hold another link). */}
      {item.secondary && (
        <Link
          href={item.secondary.href}
          className="min-h-11"
          style={{
            display: "inline-flex", alignItems: "center", padding: "0 6px", marginTop: 2,
            fontSize: 14, fontWeight: 600, color: "var(--brand-text, var(--brand))", textDecoration: "underline",
          }}
        >
          {item.secondary.label}
        </Link>
      )}
    </div>
  );
}

// ── "Concluídas hoje" — SEPARATE approval item ───────────────────────────────

const DONE_LABEL: Record<DoneTodayItem["kind"], string> = {
  quiz: "Questões",
  revalida_up: "Revalida Up",
  flashcards: "Flashcards",
  audio: "MedVoice",
};

export function ConcluidasHoje({ items }: { items: DoneTodayItem[] }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <div style={{ marginTop: 4, background: "var(--surface-1)", border: "1px solid var(--surface-2)", borderRadius: "var(--radius)" }}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        className="min-h-11"
        style={{
          display: "flex", alignItems: "center", gap: 10, width: "100%", padding: "12px 14px",
          background: "transparent", border: "none", cursor: "pointer", textAlign: "left", color: "inherit",
        }}
      >
        <Check size={18} aria-hidden style={{ color: "var(--plan-done-fg)", flexShrink: 0 }} />
        <span style={{ flex: 1, fontSize: 15, fontWeight: 700 }}>Concluídas hoje ({items.length})</span>
        <ChevronDown size={18} aria-hidden style={{ ...META, flexShrink: 0, transform: open ? "rotate(180deg)" : undefined }} />
      </button>
      {open && (
        <ul id={bodyId} style={{ listStyle: "none", margin: 0, padding: "0 6px 6px", display: "flex", flexDirection: "column", gap: 2 }}>
          {items.map((d) => (
            <li key={`${d.kind}-${d.topicId}-${d.href}`}>
              <Link
                href={d.href}
                className="min-h-12 hover:bg-[var(--surface-2)] transition-colors"
                style={{
                  display: "flex", alignItems: "center", gap: 10, padding: "8px 8px",
                  borderRadius: "var(--radius-sm, var(--radius))", textDecoration: "none", color: "inherit",
                  borderTop: "1px solid var(--surface-2)",
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{d.title}</div>
                  <div style={{ ...META, fontSize: 14, lineHeight: 1.4, marginTop: 2, overflowWrap: "anywhere" }}>
                    {d.specialtyName} · {DONE_LABEL[d.kind]}
                  </div>
                </div>
                <StatusPill status="done" />
                <ChevronRight size={16} aria-hidden style={{ ...META, flexShrink: 0 }} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Phone: the day's numbers stay reachable after the summary scrolls away ────

/**
 * A slim bar under the site header, shown on phones/tablets (below lg) only while the day's summary is above the
 * screen and the list is still on it. Two links: back to the summary, down to the forecast.
 */
export function StickyDayBar({
  summaryId, listId, remainingMinutes, showForecastLink,
}: {
  summaryId: string;
  listId: string;
  remainingMinutes: number;
  showForecastLink: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [top, setTop] = useState(56);
  useEffect(() => {
    const summary = document.getElementById(summaryId);
    const list = document.getElementById(listId);
    if (!summary || !list) return;
    const measure = () => {
      const header = document.querySelector("header")?.closest(".sticky") as HTMLElement | null;
      const bottom = header ? header.getBoundingClientRect().bottom : 56;
      setTop(Math.max(0, Math.round(bottom)));
      const s = summary.getBoundingClientRect();
      const l = list.getBoundingClientRect();
      setVisible(s.bottom < bottom && l.bottom > bottom + 60);
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [summaryId, listId]);
  if (!visible) return null;
  return (
    <div
      className="lg:hidden"
      style={{
        position: "fixed", top, left: 0, right: 0, zIndex: 40,
        background: "var(--background)", borderBottom: "1px solid var(--border)",
      }}
    >
      <div
        className="mx-auto max-w-3xl px-4 sm:px-6"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 48 }}
      >
        <a
          href={`#${summaryId}`}
          className="min-h-11"
          style={{ display: "inline-flex", alignItems: "center", fontSize: 14, fontWeight: 600, color: "inherit", textDecoration: "none" }}
        >
          Restante para hoje: ~{remainingMinutes} min
        </a>
        {showForecastLink && (
          <a
            href="#previsao"
            className="min-h-11"
            style={{
              display: "inline-flex", alignItems: "center", fontSize: 14, fontWeight: 600,
              color: "var(--brand-text, var(--brand))", textDecoration: "underline", whiteSpace: "nowrap",
            }}
          >
            Previsão ↓
          </a>
        )}
      </div>
    </div>
  );
}
