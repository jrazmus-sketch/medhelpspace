import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  revalidaUpHeadingSubject,
  revalidaUpHeadingToShow,
  revalidaUpInternalHeading,
  revalidaUpTitleTheme,
} from "@/lib/revalida-up-heading";

// Karina 2026-11-30 (Q6): the navigation name of a Revalida Up page is the main theme of the classification;
// the internal heading "CaiuNaProva – …" names the specific subject and stays visible in the default (slides)
// reading mode — without duplicated titles and without changing how the slides work.

const body = (h2: string) => `<h2>${h2}</h2><h3>① Crise álgica</h3><ul><li>✔ dor</li></ul><blockquote>PADRÃO</blockquote><hr>`;

test("the internal heading is the first <h2> of the text, as plain text", () => {
  assert.equal(revalidaUpInternalHeading(body("CaiuNaProva – Doença Falciforme")), "CaiuNaProva – Doença Falciforme");
  assert.equal(revalidaUpInternalHeading('<h2 class="x">CaiuNaProva &ndash; <strong>HIV/Aids</strong></h2><h2>outro</h2>'), "CaiuNaProva – HIV/Aids");
  assert.equal(revalidaUpInternalHeading("<h3>① sem título</h3><ul></ul>"), null);
  assert.equal(revalidaUpInternalHeading("<h2>  </h2>"), null);
  assert.equal(revalidaUpInternalHeading(null), null);
  assert.equal(revalidaUpInternalHeading(""), null);
});

test("series name and resource name are taken off before comparing", () => {
  assert.equal(revalidaUpHeadingSubject("CaiuNaProva – Doença Falciforme"), "Doença Falciforme");
  assert.equal(revalidaUpHeadingSubject("CaiuNaProva - SUS – Histórico, Princípios e Diretrizes"), "SUS – Histórico, Princípios e Diretrizes");
  assert.equal(revalidaUpHeadingSubject("Caiu na Prova: Sepse"), "Sepse");
  assert.equal(revalidaUpTitleTheme("Anemia Falciforme Revalida Up"), "Anemia Falciforme");
  assert.equal(revalidaUpTitleTheme("Sepse Revalida UP "), "Sepse");
});

test("her case: main theme in the title, specific subject shown above the slides", () => {
  assert.equal(
    revalidaUpHeadingToShow(body("CaiuNaProva – Doença Falciforme"), "Anemia Falciforme Revalida Up"),
    "CaiuNaProva – Doença Falciforme",
  );
  assert.equal(
    revalidaUpHeadingToShow(body("CaiuNaProva – Colelitíase e Complicações Biliares"), "Doenças Hepatobiliares Revalida Up"),
    "CaiuNaProva – Colelitíase e Complicações Biliares",
  );
  // a different wording of the theme is still a different title: it is shown
  assert.equal(
    revalidaUpHeadingToShow(body("CaiuNaProva – Hérnias da Parede Abdominal"), "Hérnias Revalida Up"),
    "CaiuNaProva – Hérnias da Parede Abdominal",
  );
});

test("no duplicated title: a heading that only repeats the page title is not shown", () => {
  assert.equal(revalidaUpHeadingToShow(body("CaiuNaProva – Dislipidemias"), "Dislipidemias Revalida Up"), null);
  // accents and capitals do not make it another title
  assert.equal(revalidaUpHeadingToShow(body("CaiuNaProva – DOENCA DE CHAGAS"), "Doença de Chagas Revalida Up"), null);
  // neither does punctuation
  assert.equal(
    revalidaUpHeadingToShow(body("CaiuNaProva – SUS – Histórico, Princípios e Diretrizes"), "SUS: Histórico, Princípios e Diretrizes Revalida Up"),
    null,
  );
  assert.equal(revalidaUpHeadingToShow(body("CaiuNaProva – Úlceras Genitais - IST"), "Úlceras Genitais – IST Revalida Up"), null);
});

test("nothing to show when the text has no heading or the heading has no subject", () => {
  assert.equal(revalidaUpHeadingToShow("<h3>① x</h3>", "Sepse Revalida Up"), null);
  assert.equal(revalidaUpHeadingToShow(body("CaiuNaProva –"), "Sepse Revalida Up"), null);
  assert.equal(revalidaUpHeadingToShow(null, "Sepse Revalida Up"), null);
  // a missing page title never hides the heading
  assert.equal(revalidaUpHeadingToShow(body("CaiuNaProva – Sepse"), null), "CaiuNaProva – Sepse");
});

test("the slides print it above the deck; the slides themselves and 'Ver tudo' are untouched", () => {
  const dir = path.join(process.cwd(), "src", "components", "content");
  const renderer = readFileSync(path.join(dir, "revalida-up-renderer.tsx"), "utf8");
  const slides = readFileSync(path.join(dir, "revalida-up-slides.tsx"), "utf8");
  assert.match(renderer, /internalHeading=\{revalidaUpHeadingToShow\(body, /);
  // still dropped from the slides: one insight = one slide
  const split = readFileSync(path.join(process.cwd(), "src", "lib", "revalida-up-split.ts"), "utf8");
  assert.match(split, /const rest = h2 \? body\.slice/);
  assert.match(slides, /\{internalHeading && \(/);
  // rendered as text (never as HTML) and only in the slides branch, before the progress line
  const at = slides.indexOf("{internalHeading && (");
  assert.ok(at > slides.indexOf('mode === "full" ?') && at < slides.indexOf("{/* Progress */}"));
  assert.ok(at > slides.indexOf("<FinishRow"), "after the 'Ver tudo' branch");
  // semantic tokens only
  const block = slides.slice(at, slides.indexOf("{/* Progress */}"));
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgb\(|text-(?:purple|gray|slate|zinc|neutral)-/);
});
