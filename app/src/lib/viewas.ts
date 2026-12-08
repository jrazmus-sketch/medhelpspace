export const VIEWAS_COOKIE = "mhs-viewas";

export type ViewAsMode =
  | { type: "admin" }
  | { type: "unlocked" }
  // MedHelp 60D independente (Etapa 2): staff preview exactly what a 60D-only student sees and may open.
  | { type: "medhelp60" }
  | { type: "cohort"; slug: string };

export function parseViewAs(value: string | undefined): ViewAsMode {
  if (!value || value === "admin") return { type: "admin" };
  if (value === "unlocked") return { type: "unlocked" };
  if (value === "medhelp60") return { type: "medhelp60" };
  if (value.startsWith("cohort:")) return { type: "cohort", slug: value.slice(7) };
  return { type: "admin" };
}

/**
 * The values the view-as cookie may hold — setViewAs refuses anything else. A `cohort:<slug>` value is further
 * checked against the existing turmas by the server action.
 */
export function isViewAsValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value === "admin" || value === "unlocked" || value === "medhelp60") return true;
  return /^cohort:[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(value);
}
