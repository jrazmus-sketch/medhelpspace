// Importação I6 — MemoreCards (Karina 2026-12-13, test environment): a .zip of images where the FOLDER is the theme
// and the FILE NAME is the order ("Cirrose/01.webp", "Cirrose/02.webp"…). Pure functions, shared by the browser
// (reading the .zip) and the server (matching themes, comparing with the published cards).
//  - A folder is matched to an EXISTING Revalida Up theme by its name only; nothing is ever created ("Não crie
//    automaticamente novos temas, especialidades ou classificações sem minha aprovação"). No match, or more than one,
//    puts the folder in "precisa de conferência".
//  - The result is a DRAFT of the theme (preview Etapa 7): sequence and preview before "Publicar e substituir", and the
//    version history keeps every earlier set for restoration.

export const MAX_ZIP_BYTES = 200 * 1024 * 1024;
export const MAX_ZIP_IMAGES = 2000;
const IMAGE_EXT = /\.(webp|png|jpe?g)$/i;
const IGNORED = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\._/i;

export type ZipEntry = { path: string; size: number };

export type ZipFolderIssue =
  | "NOT_IMAGE"          // a file that is not .webp / .png / .jpg
  | "NO_ORDER"           // the file name does not start with a number
  | "DUPLICATE_ORDER"    // two files with the same number
  | "TOO_DEEP"           // a sub-folder inside the theme folder
  | "TOO_MANY";          // more cards than a draft holds

export type ZipImage = { path: string; filename: string; order: number; size: number };
export type ZipFolder = { name: string; images: ZipImage[]; issues: { code: ZipFolderIssue; files: string[] }[] };
export type ZipLayout = { folders: ZipFolder[]; looseFiles: string[] };

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Groups the .zip entries by theme folder. One common outer folder ("MemoreCards/Cirrose/01.webp") is allowed and
 * skipped. Directory entries and system files (__MACOSX, .DS_Store, Thumbs.db) are ignored.
 */
export function layoutOfZip(entries: ZipEntry[], maxCards: number): ZipLayout {
  const files = entries
    .map((e) => ({ path: e.path.replace(/\\/g, "/").replace(/^\/+/, ""), size: e.size }))
    .filter((e) => e.path && !e.path.endsWith("/") && !IGNORED.test(e.path));
  const parts = files.map((f) => f.path.split("/"));
  const firsts = new Set(parts.map((p) => p[0]));
  const strip = parts.length > 0 && firsts.size === 1 && parts.every((p) => p.length >= 3);
  const byFolder = new Map<string, { rel: string[]; path: string; size: number }[]>();
  const looseFiles: string[] = [];
  files.forEach((f, i) => {
    const rel = strip ? parts[i].slice(1) : parts[i];
    if (rel.length < 2) {
      looseFiles.push(f.path);
      return;
    }
    const name = rel[0].normalize("NFC").trim();
    const list = byFolder.get(name) ?? [];
    list.push({ rel: rel.slice(1), path: f.path, size: f.size });
    byFolder.set(name, list);
  });

  const folders: ZipFolder[] = [];
  for (const [name, list] of byFolder) {
    const issues = new Map<ZipFolderIssue, string[]>();
    const flag = (code: ZipFolderIssue, file: string) => issues.set(code, [...(issues.get(code) ?? []), file]);
    const images: ZipImage[] = [];
    for (const f of list) {
      const filename = baseName(f.path);
      if (f.rel.length > 1) flag("TOO_DEEP", f.rel.join("/"));
      else if (!IMAGE_EXT.test(filename)) flag("NOT_IMAGE", filename);
      else {
        const m = /^\s*(\d{1,4})(?!\d)/.exec(filename);
        if (!m) flag("NO_ORDER", filename);
        else images.push({ path: f.path, filename, order: Number(m[1]), size: f.size });
      }
    }
    images.sort((a, b) => a.order - b.order || a.filename.localeCompare(b.filename));
    for (let i = 1; i < images.length; i++) {
      if (images[i].order === images[i - 1].order) {
        flag("DUPLICATE_ORDER", images[i - 1].filename);
        flag("DUPLICATE_ORDER", images[i].filename);
      }
    }
    if (images.length > maxCards) flag("TOO_MANY", String(images.length));
    folders.push({
      name,
      images,
      issues: [...issues].map(([code, fs]) => ({ code, files: [...new Set(fs)] })),
    });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  return { folders, looseFiles };
}

/** How a folder name is compared with a theme's name: accents and case kept apart from spacing only. */
export function themeKey(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");
}

export type ThemeOption = { id: number; title: string };
export type ThemeMatch = { kind: "found"; theme: ThemeOption } | { kind: "none" } | { kind: "ambiguous"; themes: ThemeOption[] };

/** The existing theme whose name is the folder's name (case and spacing aside). Never a guess, never a new theme. */
export function matchTheme(folderName: string, themes: ThemeOption[]): ThemeMatch {
  const key = themeKey(folderName);
  const hits = themes.filter((t) => themeKey(t.title) === key);
  if (hits.length === 1) return { kind: "found", theme: hits[0] };
  if (hits.length > 1) return { kind: "ambiguous", themes: hits };
  return { kind: "none" };
}

export type PlannedCard =
  | { kind: "kept"; order: number; filename: string; image_url: string; width: number; height: number }
  | { kind: "new"; order: number; filename: string; sha256: string; width: number; height: number };

export type ThemePlanStatus = "novo" | "alterado" | "sem_alteracoes";

/**
 * The theme's new card list from the folder's images, in file-name order. An image identical (same bytes) to a
 * published card keeps that card's address (no new file); any other image is new and goes to protected storage.
 * "sem_alteracoes": the same images in the same order as published — nothing to do.
 */
export function planTheme(
  images: { order: number; filename: string; sha256: string; width: number; height: number }[],
  published: { image_url: string; width: number; height: number; sha256: string | null }[],
): { status: ThemePlanStatus; cards: PlannedCard[]; kept: number; added: number; removed: number } {
  const byHash = new Map<string, (typeof published)[number]>();
  for (const p of published) if (p.sha256 && !byHash.has(p.sha256)) byHash.set(p.sha256, p);
  const cards: PlannedCard[] = images.map((im) => {
    const hit = byHash.get(im.sha256);
    return hit
      ? { kind: "kept", order: im.order, filename: im.filename, image_url: hit.image_url, width: hit.width, height: hit.height }
      : { kind: "new", order: im.order, filename: im.filename, sha256: im.sha256, width: im.width, height: im.height };
  });
  const keptUrls = new Set(cards.flatMap((c) => (c.kind === "kept" ? [c.image_url] : [])));
  const kept = cards.filter((c) => c.kind === "kept").length;
  const added = cards.length - kept;
  const removed = published.filter((p) => !keptUrls.has(p.image_url)).length;
  const same =
    published.length > 0 &&
    cards.length === published.length &&
    cards.every((c, i) => c.kind === "kept" && c.image_url === published[i].image_url);
  const status: ThemePlanStatus = published.length === 0 ? "novo" : same ? "sem_alteracoes" : "alterado";
  return { status, cards, kept, added, removed };
}
