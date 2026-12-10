// Read-only: for every Revalida Up page, slide count with the old bare-<hr> split vs the shared split
// (Karina 2026-12-10, isolated Revalida Up slide fix).
// Usage, from app/: node --import ./tests/helpers/alias-hook.mjs ../scripts/ru-slides-conferencia.ts <db-url> <out.json>
import postgres from "postgres";
import { writeFileSync } from "node:fs";
import { splitCaiuNaProva } from "@/lib/revalida-up-split";

function oldSplit(body: string) {
  const h2 = body.match(/<h2>[\s\S]*?<\/h2>/i);
  const rest = h2 ? body.slice((h2.index ?? 0) + h2[0].length) : body;
  return rest.split(/<hr\s*\/?>/i).map((c) => c.trim()).filter(Boolean)
    .map((chunk) => ({ heading: (chunk.match(/<h3>[\s\S]*?<\/h3>/i) ?? [""])[0], clues: chunk }))
    .filter((s) => s.heading || s.clues);
}

const [url, out] = process.argv.slice(2);
const sql = postgres(url, { max: 1, prepare: false });
const rows = await sql.begin("read only", (tx) => tx`
  select p.id, p.slug, p.status, (select l.body_html from lessons l where l.page_id = p.id order by l.position limit 1) as body
  from pages p where p.view = 'revalida-up' order by p.slug`);
const res = rows.map((r: any) => {
  const body = r.body ?? "";
  const h3 = (body.match(/<h3\b/gi) ?? []).length;
  const slides = splitCaiuNaProva(body);
  const o = oldSplit(body).length;
  return { id: r.id, slug: r.slug, status: r.status, h3, old: o, new: slides.length, changed: o !== slides.length, padrao: slides.filter((s) => s.padrao).length };
});
writeFileSync(out, JSON.stringify(res, null, 1));
const changed = res.filter((r) => r.changed);
console.log("pages", res.length, "published", res.filter((r) => r.status === "publish").length, "changed", changed.length);
for (const c of changed) console.log(" ", c.slug, c.status, "old", c.old, "new", c.new, "h3", c.h3, "padrao", c.padrao);
console.log("published pages where new count != h3 count:", res.filter((r) => r.status === "publish" && r.h3 && r.new !== r.h3).map((r) => `${r.slug} new=${r.new} h3=${r.h3}`).join("; ") || "none");
await sql.end();
