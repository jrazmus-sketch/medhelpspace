// Importação I6 — MemoreCards .zip: folder = existing theme (never created), file name = order, identical images keep
// their published address.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { layoutOfZip, matchTheme, planTheme, themeKey } from "@/lib/import/memorecards-zip";

const e = (path: string, size = 10) => ({ path, size });
const img = (order: number, sha: string) => ({ order, filename: `${String(order).padStart(2, "0")}.webp`, sha256: sha.repeat(64).slice(0, 64), width: 800, height: 1200 });
const pub = (url: string, sha: string | null) => ({ image_url: url, width: 800, height: 1200, sha256: sha ? sha.repeat(64).slice(0, 64) : null });

describe("MemoreCards zip import (I6)", () => {
  it("groups by folder and orders by the number in the file name, not alphabetically", () => {
    const l = layoutOfZip([e("Cirrose/10.webp"), e("Cirrose/2.webp"), e("Cirrose/01.webp"), e("Asma/1-capa.png")], 100);
    assert.deepEqual(l.folders.map((f) => f.name), ["Asma", "Cirrose"]);
    assert.deepEqual(l.folders[1].images.map((i) => i.order), [1, 2, 10]);
    assert.equal(l.folders[1].issues.length, 0);
  });

  it("skips one common outer folder and ignores system files", () => {
    const l = layoutOfZip([e("MemoreCards/"), e("MemoreCards/Cirrose/01.webp"), e("MemoreCards/Asma/01.webp"), e("__MACOSX/MemoreCards/Asma/._01.webp"), e("MemoreCards/Asma/.DS_Store")], 100);
    assert.deepEqual(l.folders.map((f) => f.name), ["Asma", "Cirrose"]);
    assert.equal(l.looseFiles.length, 0);
  });

  it("flags files without order, duplicate orders, non-images, sub-folders and too many cards", () => {
    const l = layoutOfZip([e("T/capa.webp"), e("T/01.webp"), e("T/1.png"), e("T/02.pdf"), e("T/extra/03.webp"), e("solto.webp")], 1);
    const codes = l.folders[0].issues.map((i) => i.code).sort();
    assert.deepEqual(codes, ["DUPLICATE_ORDER", "NOT_IMAGE", "NO_ORDER", "TOO_DEEP", "TOO_MANY"]);
    assert.deepEqual(l.looseFiles, ["solto.webp"]);
  });

  it("matches a folder only to an existing theme by name (case and spacing aside), never creating one", () => {
    const themes = [{ id: 1, title: "Cirrose" }, { id: 2, title: "Asma" }, { id: 3, title: "Asma" }];
    assert.deepEqual(matchTheme("  cirrose ", themes), { kind: "found", theme: themes[0] });
    assert.equal(matchTheme("Asma", themes).kind, "ambiguous");
    assert.equal(matchTheme("Cirrose Hepática", themes).kind, "none");
    // accents are part of the name
    assert.notEqual(themeKey("Hepatite"), themeKey("Hépatite"));
  });

  it("keeps the published address of identical images and marks the rest as new", () => {
    const p = planTheme([img(1, "a"), img(2, "x"), img(3, "c")], [pub("u/a", "a"), pub("u/b", "b"), pub("u/c", "c")]);
    assert.equal(p.status, "alterado");
    assert.deepEqual(p.cards.map((c) => c.kind), ["kept", "new", "kept"]);
    assert.equal(p.cards[0].kind === "kept" && p.cards[0].image_url, "u/a");
    assert.deepEqual([p.kept, p.added, p.removed], [2, 1, 1]);
  });

  it("same images in the same order = no changes; a new order = changed; no published cards = new", () => {
    const published = [pub("u/a", "a"), pub("u/b", "b")];
    assert.equal(planTheme([img(1, "a"), img(2, "b")], published).status, "sem_alteracoes");
    assert.equal(planTheme([img(1, "b"), img(2, "a")], published).status, "alterado");
    assert.equal(planTheme([img(1, "a")], published).status, "alterado");
    assert.equal(planTheme([img(1, "a")], []).status, "novo");
  });

  it("a published image whose bytes could not be read is never assumed identical", () => {
    const p = planTheme([img(1, "a")], [pub("u/a", null)]);
    assert.equal(p.cards[0].kind, "new");
    assert.equal(p.status, "alterado");
  });
});

import { isOwnCdnUrl } from "@/lib/import/cdn-proprio";
describe("own CDN check used by every importer", () => {
  it("reads the public zone and the configured zone, nothing else", () => {
    assert.equal(isOwnCdnUrl("https://medhelpspace.b-cdn.net/images/a.webp", "http://127.0.0.1:5480/teste"), true);
    assert.equal(isOwnCdnUrl("http://127.0.0.1:5480/teste/images/a.webp", "http://127.0.0.1:5480/teste"), true);
    assert.equal(isOwnCdnUrl("https://evil.example/images/a.webp", "http://127.0.0.1:5480/teste"), false);
    assert.equal(isOwnCdnUrl("file:///etc/passwd", undefined), false);
    assert.equal(isOwnCdnUrl("https://medhelpspace.b-cdn.net.evil.example/a.webp", undefined), false);
  });
});
