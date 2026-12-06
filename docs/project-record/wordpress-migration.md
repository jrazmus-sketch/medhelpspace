# WordPress migration record (history)

> Moved here word for word from `CLAUDE.md` on 2026-12-05, so that the always-loaded file stays short. Nothing below was reworded. The only new lines are this note, the headings marked "(heading added)", and any other blockquote that starts with "Note added".
>
> **What is here:** the 2026 import from the old WordPress + Divi + H5P site: what the project was, the page taxonomy, the parser rules, what was left behind, and the original status tracker.
>
> **When to read it:** rarely. The migration is finished and the site is live. Open this when you need to know why imported content looks the way it does, or before re-running `parser.py`.
>
> **Adding to it:** put a new dated entry in the same style as the ones here (what changed, who decided it and when, commit, patch file, tests). `CLAUDE.md` gets a line only for a rule every session must follow.

## What this project is

Migrating medhelpspace.com.br — a Brazilian Portuguese medical exam prep
membership site for the Revalida licensing exam — from WordPress to a new stack.

Current stack: WordPress + Divi + WooCommerce + PagBank + PMPro + H5P +
ZoomSounds on IONOS shared hosting (US-based, serving Brazilian audience).
Target stack: **Next.js 16 App Router + Supabase** (confirmed). App lives in `app/` subfolder.

Working directory: `C:\Users\jrazm\claudebuilds\medhelpspace\`
Source data: UpdraftPlus database backup (`*.gz` file in this folder).
Content language: Brazilian Portuguese. Preserve all original text exactly.

## Project files

| File | Purpose |
|---|---|
| `db.sql` | UpdraftPlus dump, 136 MB, decompressed from the `.gz` backup |
| `page-inventory.csv` | Output of `build_inventory.py` — one row per page with type classification |
| `build_inventory.py` | Streams `db.sql`, classifies every page, writes the CSV |

## Page type taxonomy (verified via inventory)

| Type | Count | Description |
|------|-------|-------------|
| `plain-content` | 473 | Heading + `[et_pb_text]` modules, narrative content |
| `text-lesson` | 220 | Toggle-based lessons with prose body (203 `-simulados` + 17 MedVoice) |
| `h5p-quiz` | 204 | H5P embeds via `[h5p id=N]` shortcode OR `<iframe data-content-id=N>` |
| `blurb-nav-hub` | 63 | Topic hub pages using `et_pb_blurb` card grids with `post_link_url_page` |
| `skip` | 14 | WooCommerce, PMPro, mhs-dashboard, shop listing — NOT migrated |
| `audio-lesson` | 1 | cardiologia-medvoice (id 3606), has `[zoomsounds_player]` shortcode |
| `navigation-toggle` | 1 | Toggle bodies containing only `<a>` links |
| `unclassified` | 1 | Home page — OUT OF SCOPE (rebuild natively) |

## Decisions locked in: migration era (heading added)

- **Orphaned H5P refs** (relacoes-uterofetais, rotura-prematura-de-membranas,
  tohchs — H5P IDs 176, 177, 163 don't exist in `wp_h5p_contents`):
  migrate as **drafts**, flagged in notes for content team review.
- **Incomplete blurb-nav-hubs** (14 OB-GYN + Pediatrics hubs with empty
  `link_option_url`): migrate as **drafts**, flagged for content team.
- **Home page**: out of scope. Rebuild natively in new stack.
- **WooCommerce/PMPro/dashboard (14 pages)**: skip entirely; rebuild natively.
- **Audio storage**: keep Bunny CDN (`medhelpspace.b-cdn.net`). Don't move files.

## H5P routing, from the end of the Schema section (heading added)

**H5P routing** (library_id only): all 209 H5P rows are one of two library types:
- `library_id = 15` (H5P.QuestionSet) → `quiz_questions` rows
- `library_id = 35` (H5P.CoursePresentation):
  - slides contain H5P.Dialogcards → `flashcard_items` rows (all *-flashcards pages)
  - slides contain H5P.AdvancedText / H5P.Image → `presentation_slides` rows (all *-memorecards pages)

## Parser rules (for content extraction)

### Universal cleanup
- HTML entity decode: `&#8221;` → `"`, `&#8243;` → `"`, etc.
- Strip Divi attribute soup: `_builder_version`, `_module_preset`,
  `global_colors_info`, `border_radii`, `box_shadow_*`, `custom_padding`,
  `hover_enabled`, `sticky_enabled`, etc. Keep ONLY structurally meaningful
  attributes (e.g. toggle `title`, blurb `post_link_url_page`).
- Strip Notion paste artifacts: `<!-- notionvc: ... -->`.
- Strip empty `<a>` wrapper tags around images.
- Strip `wp-image-NNNN` classes from img tags.
- Strip emoji and stethoscope bullet-point images (decorative only;
  replace at render time in new app).
- Trim whitespace on toggle titles. Title-case inconsistent titles
  (some are ALL CAPS, some lowercase, some Title Case).

### Per-type rules
- **text-lesson with mixed-toggle-types**: distinguish content toggles
  (prose inside) from nav-link toggles (only `<a>` tags inside). Strip
  nav-link toggles during extraction; they're page-level navigation, not
  lesson content. Use the `RE_LINK_ONLY` pattern: `^\s*(<a\b[^>]*>.*?</a>\s*)*\s*$`.
- **audio-lesson**: ZoomSounds shortcode is `[zoomsounds_player ... source="URL"]`
  — attribute is `source=`, not `src=`. Audio is per-toggle: one shortcode lives
  inside each toggle body. Extract the URL from each toggle's raw content, assign to
  `lessons.audio_url` for that toggle, and strip the shortcode from `body_html` before
  cleanup so only the transcript remains.
- **h5p-quiz**: handle both `[h5p id="N"]` shortcode AND `<iframe
  data-content-id="N">` patterns. Both resolve to `wp_h5p_contents.id`.
  Parse the `parameters` JSON column for question content.
- **blurb-nav-hub**: extract `post_link_url_page` from each `[et_pb_blurb]`.
  Blurb card page links are encoded as `@ET-DC@<base64>@` in
  `_dynamic_attributes="link_option_url"` — not literal URLs. Decode at
  parse time. The decoded JSON is `{"dynamic":true,"content":"post_link_url_page",
  "settings":{"post_id":"NNNN"}}` — use `settings.post_id` directly as the WP
  post ID (no slug lookup needed). If empty, flag as incomplete (the 14 draft hubs).
- **flashcard_items schema**: `text` = front/prompt side (H5P `dialogs[].text`);
  `answer` = back/answer side (H5P `dialogs[].answer`); `group_position` = slide
  index within CoursePresentation; `position` = card index within the slide.
- **All internal links**: resolve URLs/slugs to target `pages.id`
  (foreign key) instead of storing URLs. Survives any future URL changes.
- **Bare-slug hrefs in body_html**: `RE_A_HREF` only resolves full
  `https://medhelpspace.com.br/...` URLs. Relative hrefs like
  `<a href="some-slug">` are left as-is. One known instance: page_id=261
  (`objetivas-comentadas`) body contains a bare-slug link to
  `manejo-inicial-do-desconforto-respiratorio-no-recem-nascido`. The new
  app's link renderer must handle bare-slug hrefs by looking them up in
  `pages.slug`.

### Slug deduplication: WordPress vs. flat schema

**Problem**: WordPress enforces slug uniqueness per parent (full URL path),
not globally. Two pages under different parents can share the same `post_name`.
Supabase uses a flat `pages.slug` column with a unique constraint, so these
collide on import.

**Affected pages** (patched directly in `parsed/pages.sql`; do NOT re-run
parser without adding `SLUG_OVERRIDES` — see below):

| WP id | Original `post_name` | Disambiguated slug | Parent | Type |
|-------|---------------------|-------------------|--------|------|
| 1450 | `manejo-inicial-do-desconforto-respiratorio-no-recem-nascido` | `…-quiz` | `objetivas-comentadas` | `h5p-quiz` |
| 3589 | `manejo-inicial-do-desconforto-respiratorio-no-recem-nascido` | `…-formula` | `formula-medhelp` | `plain-content` |
| 5279 | `neoplasias-do-sistema-nervoso` | `neoplasias-do-sistema-nervoso-resumos` | `neurologia-resumos` | `plain-content` |
| 5274 | `neoplasias-do-sistema-nervoso` | *(unchanged — canonical)* | `neurologia` | `plain-content` |

**Suffix convention**: append the page's `view` field value — `-quiz`,
`-formula`, `-resumos`, `-simulados`, `-hub` — to the non-canonical copy.
For id=5279 the title already said "Resumos" so `-resumos` was the natural choice.

**If the parser is ever re-run**, add this dict before the content-parsing loop
and substitute `SLUG_OVERRIDES.get(pid, slug)` when building `rows_pages`:

```python
SLUG_OVERRIDES = {
    "1450": "manejo-inicial-do-desconforto-respiratorio-no-recem-nascido-quiz",
    "3589": "manejo-inicial-do-desconforto-respiratorio-no-recem-nascido-formula",
    "5279": "neoplasias-do-sistema-nervoso-resumos",
}
```

## SQL parser gotcha

UpdraftPlus lines end with `); \n` (space before `\n`). Always use
`.rstrip()`, not `.rstrip("\n")`, or the INSERT buffer never flushes.

## Things explicitly NOT to migrate

- Divi inline styles (rebuild semantically in new theme)
- WordPress media library classes
- Emoji + bullet-point image decorations
- WooCommerce checkout/cart/account pages
- PMPro account/billing pages
- Dashboard pages with `[mhs_welcome_bar]` / `[mhs_updates_ticker]`
- The custom updates ticker plugin (rebuild as React component)

## Status tracker

- [x] Recon complete (page type universe identified)
- [x] Inventory CSV generated (`page-inventory.csv`)
- [x] Migration decisions made
- [x] Schema design finalized (schema.sql + schema-design.md — pending final team review)
- [x] Parser implemented (`parser.py` — smoke + full run; output in `parsed/`)
- [x] H5P content extracted
- [x] Migration dry run
- [x] Migration to target Supabase project
- [x] MedVoice audio URLs populated (156 lessons, all 17 specialties)

### Frontend phases

- [x] Phase A — Auth, routing, dashboard (server component; shows display_name, cohort badge, specialty grid, 60D countdown)
- [x] Phase B — Plain-content renderer (`PlainContentRenderer` + `TocPanel`; auto-TOC at 3+ headings)
- [x] Phase C — Text-lesson renderer (`TextLessonRenderer` + `LessonSidebar`; sidebar nav, "Próxima seção" button)
- [x] Phase C.5 — Audio player in TextLessonRenderer (`<audio>` per section when `audio_url` set)
- [x] Phase D — H5P quiz player (one question at a time, scoring, retry wrong answers; quiz images populated)
- [x] Phase E — Flashcard player (flip interaction, self-assessment, keyboard shortcuts, attempt tracking, retry mode)
- [x] Phase F — Memorecards carousel (presentation_slides; 7 broken image refs accepted as unmigratable legacy)
- [ ] Phase G — Audiocards section (same as MedVoice once files uploaded; blocked on Bunny CDN uploads)
- [x] Phase H — Blurb-nav-hub renderer (63 hub pages; verified on /app/cardiologia and track hubs)
- [x] Admin panel — Phase I complete: dashboard, members (role mgmt, password reset, session revoke), cohorts (edit, cascade preview, soft delete), module unlock date overrides, audit log, stub pages for content editors
