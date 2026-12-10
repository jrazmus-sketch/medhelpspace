// Revalida Up: one slide per theme also for pages saved by the full editor (Karina 2026-12-10, isolated fix).
// The editor saves dividers as <hr class="my-4 border-border">; the old split matched only a bare <hr>, so
// 6 production pages showed as a single long slide.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Revalida Up: a page saved by the full editor keeps one slide per theme (<hr class> and attributes accepted)", async () => {
  const { splitCaiuNaProva } = await import("@/lib/revalida-up-split");
  const seed =
    "<h2>CaiuNaProva – Tema</h2>\n<h3>① A</h3>\n<ul><li>a</li></ul>\n<blockquote><p>PA</p></blockquote>\n<hr>\n<h3>② B</h3>\n<ul><li>b</li></ul>\n<blockquote><p>PB</p></blockquote>\n<hr>";
  const editor =
    '<h2>CaiuNaProva – Tema</h2><h3>① A</h3><ul><li>a</li></ul><blockquote><p>PA</p></blockquote><hr class="my-4 border-border"><h3 style="color: x">② B</h3><ul><li>b</li></ul><blockquote class="q"><p>PB</p></blockquote><hr/>';
  for (const html of [seed, editor]) {
    const slides = splitCaiuNaProva(html);
    assert.equal(slides.length, 2);
    assert.match(slides[0].heading, /① A/);
    assert.match(slides[1].heading, /② B/);
    assert.match(slides[1].padrao ?? "", /PB/);
    assert.doesNotMatch(slides[1].clues, /<h3|<blockquote/);
    assert.doesNotMatch(slides[0].clues, /<h2/);
  }
  // <header>/<hra…> are not dividers
  assert.equal(splitCaiuNaProva("<h3>A</h3><p><header>x</header></p>").length, 1);
});

test("Revalida Up: the student page splits through the shared lib (no second, stricter copy)", () => {
  const src = readFileSync("src/components/content/revalida-up-renderer.tsx", "utf8");
  assert.match(src, /from "@\/lib\/revalida-up-split"/);
  assert.doesNotMatch(src, /split\(\/<hr\s\*/);
});
