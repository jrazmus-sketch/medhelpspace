# Simulado test suite

Checks over the MedHelp 60D "Simulados 100Q" section. The free 100-question funnel
(`/simulado-revalida`) and its suites (`pages`, `actions`, `report`, `emails`,
`prod-smoke`) were retired on 2026-12-10; its addresses now redirect to `/revalida`
(see `app/next.config.ts` and `app/tests/simulado-gratuito-retirado.test.ts`).

Plain Node scripts — no test framework — because they assert against a running app
and a real database rather than mocks.

```bash
node tests/simulado/run-all.js              # everything
node tests/simulado/medhelp-60d.test.js     # one suite
```

## Prerequisites

- Dev server on **:3001** (`cd app && npx next dev -p 3001`)
- The **local** Supabase stack up (`npx supabase start`) — `npm run dev` reads
  `app/.env.development.local`, which points there

Overridable: `TEST_BASE`, `DATABASE_URL`.

They never touch production.

## The suites

| Suite | Covers |
|---|---|
| `medhelp-60d.test.js` | The seven 60D pages, Simulado 3's content, non-leakage into the public catalogue, renderer routing |

## The invariant these exist to protect

- **The 60D simulados never appear in the public catalogue**, and a 60D simulado
  renders as a quiz rather than as memorecards (that one *was* a live bug).

## Harness notes worth knowing

- **Assertions run against rendered HTML, not source.** That is what caught
  `site_content` rows silently overriding component fallbacks and keeping false
  product claims live.
- Strip React's `<!-- -->` text-node separators before substring matching.
- Prefer exact matches over substrings for content assertions: several temas are
  prefixes of others and substring matching reported a leak that wasn't real.
- After deploying, production can serve the previous build for a minute or two.
  Poll for a marker unique to the new build with a cache-buster before concluding
  anything failed.
