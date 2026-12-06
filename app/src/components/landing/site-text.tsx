"use client";

import { createContext, useContext, type ReactNode } from "react";
import { EditableText } from "@/components/admin/editable-text";

// One editable landing string as fetched from `site_content`.
export type SiteContentRow = { id: number; value: string };
export type SiteContentMap = Record<string, SiteContentRow>;

const Ctx = createContext<SiteContentMap>({});

// Seeds the map for the whole landing tree. The landing page (server component)
// fetches `site_content` once and wraps its children in this provider; every
// <SiteText> below reads from it. Children are rendered by the server and passed
// through, so this client boundary doesn't pull the sections client-side beyond
// what they already are.
export function SiteContentProvider({
  rows,
  children,
}: {
  rows: SiteContentMap;
  children: ReactNode;
}) {
  return <Ctx.Provider value={rows}>{children}</Ctx.Provider>;
}

/**
 * The staff preview (/previa/*) only: an inline edit made under this context is saved as a DRAFT of the
 * site_content key (Karina 2026-12-05) instead of live. Null everywhere else — the public pages keep
 * saving immediately, as before. Provided by components/admin/site-draft-provider.tsx.
 */
export type SiteDraftEditor = {
  save: (key: string, value: string) => Promise<void>;
  /** Toast shown after a draft save. */
  savedMessage: string;
  /** False = the preview shows the published texts only: nothing is editable there. */
  editable: boolean;
};
export const SiteDraftContext = createContext<SiteDraftEditor | null>(null);

/** The whole site_content map, for components that read a row as data (e.g. an image URL). */
export function useSiteContent(): SiteContentMap {
  return useContext(Ctx);
}

type Props = {
  /** Stable key into `site_content` (e.g. "hero.headline"). */
  k: string;
  /** Text shown when the row isn't seeded yet — keep in sync with the SQL seed. */
  fallback: string;
  className?: string;
  /** Wrapper tag. Use "span" inside <p>/<h1>/<li> to stay valid HTML. Default span. */
  as?: "span" | "div";
  /** Render a <textarea> in edit mode for longer copy (paragraphs, FAQ answers). */
  multiline?: boolean;
  /**
   * Live values to substitute for `{token}` placeholders in the copy. The stored
   * text keeps the token (so it stays editable and self-updating); only the
   * displayed text is substituted. E.g. `vars={{ flashcards: "5.280" }}` turns
   * "{flashcards} cartões..." into "5.280 cartões..." on screen.
   */
  vars?: Record<string, string | number>;
  /**
   * Emit a leading space unless the copy already starts with one or with
   * punctuation. For tail segments that sit right after an inline accent span:
   * the tail may be a bare "." (no space wanted) or a real word ("e comentadas."
   * — space wanted), and only the editor knows which. A hardcoded {" "} in the
   * page would print "inéditas ." for the first case; no space at all glues the
   * word on ("inéditase comentadas") and gives it no place to wrap. Editors
   * can't solve it themselves — updateScalarField trims plain text on save, so a
   * space typed into the field never survives.
   */
  autoSpace?: boolean;
};

// Replace `{token}` occurrences with vars[token]; unknown tokens are left as-is.
function interpolate(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, key) => (key in vars ? String(vars[key]) : m));
}

// A single piece of editable landing copy. When the row exists it renders an
// inline-editable field (active only for admins in edit mode on desktop, via
// EditableText); otherwise it renders the fallback as plain, non-editable text.
export function SiteText({
  k,
  fallback,
  className,
  as = "span",
  multiline,
  vars,
  autoSpace,
}: Props) {
  const map = useContext(Ctx);
  const draft = useContext(SiteDraftContext);
  const row = map[k];

  // Raw text is the source of truth (kept editable, with tokens); the displayed
  // text has tokens substituted for their live values.
  const raw = (row?.value || fallback) ?? "";
  const display = interpolate(raw, vars);

  // Rendered outside the editable field, so edit mode still seeds/saves the
  // stored text verbatim.
  const lead = autoSpace && !/^[\s.,;:!?)\]}%…»]/.test(display) ? " " : null;

  if (!row) {
    const Tag = as;
    return (
      <>
        {lead}
        <Tag className={className}>{display}</Tag>
      </>
    );
  }

  return (
    <>
      {lead}
      <EditableText
        variant="plain"
        table="site_content"
        id={row.id}
        field="value"
        value={display}
        editValue={raw}
        as={as}
        className={className}
        multiline={multiline}
        {...(draft ? { onSave: (v: string) => draft.save(k, v), savedMessage: draft.savedMessage, readOnly: !draft.editable } : {})}
      />
    </>
  );
}
