/**
 * MedVoice › Outros (Karina 2026-12-09): four separate sets — Oftalmologia, Ortopedia, Otorrinolaringologia,
 * Urologia — reached through one "Outros MedVoice" page, as in Questões and Resumos. The four area pages are
 * MedVoice track pages whose parent is the Outros MedVoice page. Every place that picks "the specialty's track page"
 * must skip a page nested inside another one, or the MedVoice hub loses its accordion (one entry per specialty),
 * the Outros card on /app/outros opens an area instead of the Outros page, and the area page's breadcrumb
 * treats it as the specialty hub.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { topLevelHubs } from "../src/lib/hub-nesting";

const src = (f: string) => readFileSync(path.join(process.cwd(), "src", f), "utf8");

test("the four area pages are not listed next to the Outros MedVoice page", () => {
  const rows = [
    { id: 3606, slug: "cardiologia-medvoice", specialty_id: 1, parent_id: 2985 },
    { id: 9001, slug: "outros-medvoice", specialty_id: 18, parent_id: 2985 },
    { id: 9002, slug: "oftalmologia-medvoice", specialty_id: 18, parent_id: 9001 },
    { id: 9003, slug: "ortopedia-medvoice", specialty_id: 18, parent_id: 9001 },
    { id: 9004, slug: "otorrinolaringologia-medvoice", specialty_id: 18, parent_id: 9001 },
    { id: 9005, slug: "urologia-medvoice", specialty_id: 18, parent_id: 9001 },
  ];
  assert.deepEqual(topLevelHubs(rows).map((r) => r.slug), ["cardiologia-medvoice", "outros-medvoice"]);
  // Today's data (no nesting) is unchanged.
  assert.equal(topLevelHubs(rows.slice(0, 2)).length, 2);
});

test("track hub keeps one entry per specialty (nested track pages skipped)", () => {
  const s = src("components/content/track-hub-renderer.tsx");
  assert.match(s, /\.select\("id, slug, title, specialty_id, parent_id"\)/);
  assert.match(s, /const pages = topLevelHubs\(\(trackPages \?\? \[\]\)\.filter\(\(p\) => p\.specialty_id != null\)\);/);
});

test("the specialty page links its own track page, not a nested one", () => {
  const s = src("app/app/[specialty]/page.tsx");
  assert.match(s, /\.select\("id, slug, title, track_id, parent_id"\)/);
  assert.match(s, /topLevelHubs\(\(trackPagesRaw \?\? \[\]\)\.filter\(p => p\.track_id === track\.id\)\)\[0\]/);
});

test("breadcrumb: findSpecialtyHub returns the top track page; a nested page is a leaf", () => {
  const b = src("lib/breadcrumbs.ts");
  const track = b.slice(b.indexOf("if (args.track_id != null)"), b.indexOf("if (args.view != null)"));
  assert.match(track, /topLevelHubs\(data \?\? \[\]\)\[0\]/);
  assert.doesNotMatch(track, /\.limit\(1\)/);
  const p = (src("app/app/[specialty]/[slug]/page.tsx") + src("components/content/content-page-view.tsx"));
  assert.match(p, /\(page\.track_id != null && !nestedTrack\)/);
  assert.match(p, /parent\.track_id === page\.track_id && parent\.specialty_id === page\.specialty_id/);
});
