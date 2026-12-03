import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  boundaryPassed, EXPECTED_CHANGE_MAX_LATE_MS, EXPECTED_CHANGE_POLL_MS, expectedChangeBoundary, expectedChangeLate,
  isPriceStale, nextBoundary, refreshRequested,
} from "@/lib/catalog/price-boundaries";

// Launch of 05/12/2026 00h00 Brasília (Karina 2026-11-30/01-12, item 12): prices, instalments, the
// four products, texts, benefit lists, coupons, e-mail texts and funnel settings become public
// TOGETHER — one database operation (launch_0512_apply), nothing left to the clock — and the cached
// pages are told before (an announced instant) and after (a request token).

const require_ = createRequire(import.meta.url);
const ROOT = path.join(process.cwd(), "..");
const DIR = path.join(ROOT, "scripts", "lancamento-0512");
const read = (...p: string[]) => readFileSync(path.join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const at = (iso: string) => Date.parse(iso);
const T = "2026-12-05T03:00:00.000Z";

// ── the pages: announced instant + request token ─────────────────────────────────────────────────

test("an announced change is a boundary like any other until its instant", () => {
  assert.equal(expectedChangeBoundary(T, at("2026-12-04T12:00:00Z")), T);
  assert.equal(nextBoundary([expectedChangeBoundary(T, at(T) - 1)], at(T) - 1), T);
  assert.equal(isPriceStale(T, at(T)), true, "every cached or open page comes back at the instant");
  assert.equal(expectedChangeBoundary(null, at(T)), null);
  assert.equal(expectedChangeBoundary("garbage", at(T)), null);
});

test("while the announced change is late, a page is valid only for a short while — it keeps asking", () => {
  const now = at(T) + 4_000;
  const b = expectedChangeBoundary(T, now);
  assert.equal(b, new Date(now + EXPECTED_CHANGE_POLL_MS).toISOString());
  assert.equal(expectedChangeLate(T, now - 1_000, now), false, "rebuilt a second ago: not again yet");
  assert.equal(expectedChangeLate(T, now - EXPECTED_CHANGE_POLL_MS, now), true, "rebuilt long enough ago: again");
  assert.equal(expectedChangeLate(T, NaN, now), true);
  assert.equal(expectedChangeLate(T, at(T) - 60_000, at(T) - 1), false, "before the instant nothing is late");
});

test("a forgotten announcement stops mattering: no endless polling", () => {
  const late = at(T) + EXPECTED_CHANGE_MAX_LATE_MS + 1;
  assert.equal(expectedChangeBoundary(T, late), null);
  assert.equal(expectedChangeLate(T, at(T), late), false);
  assert.ok(EXPECTED_CHANGE_MAX_LATE_MS <= 65 * 60 * 1000);
  // An open page keeps asking through the scheduled launch's whole attempt window (00h00–00h59) and its last commit.
  assert.ok(EXPECTED_CHANGE_MAX_LATE_MS >= 61 * 60 * 1000);
});

test("the operation's request is a token, seen only once committed — no clock comparison to miss it", () => {
  assert.equal(refreshRequested("lancamento-0512 2026-12-05T03:00:00.412Z", null), true);
  assert.equal(refreshRequested("lancamento-0512 2026-12-05T03:00:00.412Z", "catalogo 2026-12-03T10:00:00.000Z"), true);
  assert.equal(refreshRequested("lancamento-0512 2026-12-05T03:00:00.412Z", "lancamento-0512 2026-12-05T03:00:00.412Z"), false, "honoured once");
  assert.equal(refreshRequested("", null), false);
  assert.equal(refreshRequested(null, "x"), false);
});

test("the launch instant itself is claimed once, like a price boundary", () => {
  // loadPriceInstants hands both the instant and (when late) the short boundary to boundaryPassed.
  const instants = (now: number) => [T, expectedChangeBoundary(T, now)];
  assert.equal(boundaryPassed(instants(at(T) + 1500), at(T) - 3_600_000, at(T) + 1500), true);
  assert.equal(boundaryPassed(instants(at(T) + 3000), at(T) + 1500, at(T) + 3000), false);
});

test("price-sync reads the announcement and the request, and records the request it honoured", () => {
  const s = src("lib/catalog/price-sync.ts");
  for (const key of ["storefront_change_expected_at", "storefront_refresh_request", "storefront_refresh_done", "storefront_synced_at"]) assert.ok(s.includes(`"${key}"`), key);
  assert.match(s, /refreshRequested\(settings\[REQUEST_KEY\], settings\[REQUEST_DONE_KEY\]\)/);
  assert.match(s, /expectedChangeLate\(settings\[EXPECTED_KEY\], since, nowMs\)/);
  assert.match(s, /boundaryPassed\(instants, since, nowMs\)/);
  assert.match(s, /if \(requested\) rows\.push\(\{ key: REQUEST_DONE_KEY/);
  // Still nothing a visitor sends: the action takes no argument.
  assert.match(src("actions/storefront-sync.ts"), /export async function syncStorefrontPrices\(\): Promise</);
});

// ── the configuration ────────────────────────────────────────────────────────────────────────────

const C = require_(path.join(DIR, "config.js"));

test("the four approved regular prices and their 12x instalments", () => {
  const by = Object.fromEntries(C.PRODUCTS.map((p: { slug: string }) => [p.slug, p]));
  assert.deepEqual(C.PRODUCTS.map((p: { slug: string }) => p.slug), ["revalida-2027-1", "revalida-20272", "revalida-2028-1", "revalida-plus-2027-2-2028-1"]);
  assert.deepEqual(C.PRODUCTS.map((p: { price_cents: number }) => p.price_cents), [189700, 209700, 249700, 299700]);
  assert.deepEqual(C.PRODUCTS.map((p: { installment_cents: number }) => p.installment_cents), [19620, 21688, 25825, 30997]);
  assert.deepEqual(C.PRODUCTS.map((p: { before_cents: number | null }) => p.before_cents), [299700, 399700, null, null]);
  assert.equal(by["revalida-plus-2027-2-2028-1"].first_cohort, "revalida-20272");
  assert.equal(by["revalida-plus-2027-2-2028-1"].second_cohort, "revalida-2028-1");
  assert.equal(by["revalida-plus-2027-2-2028-1"].tagline, "Uma preparação. Duas oportunidades.");
  assert.equal(by["revalida-plus-2027-2-2028-1"].d60_text.split("\n").length, 2, "one MedHelp 60D line per cycle");
  assert.equal(C.LAUNCH_AT, "2026-12-04T16:00:00.000Z", "04/12 13h00 Brasília (Karina 2026-12-03)");
  assert.equal(C.PRICE_HEADLINE, "parcelado");
  assert.equal(C.HEADLINE_INSTALLMENTS, 12);
  assert.equal(C.PAY_TOTAL_TEXT, null, "no third line");
});

test("turma 2028.1: internal dates only, and its 'quando' text never names a month", () => {
  assert.equal(C.NEW_COHORT.test_date, "2028-04-23");
  assert.equal(C.NEW_COHORT.date_confirmed, false);
  assert.equal(C.NEW_COHORT.membership_ends_at, "2028-04-25T00:00:00.000Z");
  assert.doesNotMatch(C.NEW_COHORT.funnel_when_label, /janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro/i);
  const all = JSON.stringify([C.SITE_CONTENT, C.BENEFITS, C.PRODUCTS]);
  assert.doesNotMatch(all, /23\/04|abril de 2028|2028-04/, "the estimated exam date is in no public text");
});

test("the buy button reads the same on the sales page and on the store; no promotional wording anywhere", () => {
  assert.equal(C.SITE_CONTENT["loja.card.cta"], "Comprar Agora");
  assert.equal(C.SITE_CONTENT["pricing.cta"], "Comprar Agora →");
  const all = JSON.stringify([C.SITE_CONTENT, C.BENEFITS, C.PRODUCTS.map((p: { tagline: string | null; access_text: string; d60_text: string }) => [p.tagline, p.access_text, p.d60_text])]);
  assert.doesNotMatch(all, /% ?off|desconto|promo|black|cupom|sem juros|nova fase/i);
  assert.equal(C.ACTIVE_COUPON, "FLASH5");
  assert.deepEqual(C.FUNNEL_SETTINGS, { funnel_welcome_coupon_code: "", funnel_recovery_coupon_code: "", funnel_undecided_coupon_code: "", funnel_flashcards_coupon_code: "FLASH5" });
});

test("the configuration is the approved preview, word for word", (t) => {
  const preview = path.join(ROOT, "parsed", "karina-2026-11-29", "lancamento-0512", "local-preview-data.js");
  if (!existsSync(preview)) return t.skip("the preview configuration lives in the gitignored parsed/ folder");
  const text = readFileSync(preview, "utf8");
  const block = text.slice(text.indexOf("const SITE_CONTENT"), text.indexOf("function assertLocal"));
  const P = new Function(`${block}; return { SITE_CONTENT, PAY_TOTAL_TEXT, PRODUCTS, BENEFITS, BENEFIT_SURFACES, QUOTES };`)();
  for (const [k, v] of Object.entries(P.SITE_CONTENT)) assert.equal(C.SITE_CONTENT[k], v, k);
  assert.deepEqual(C.BENEFITS, P.BENEFITS);
  assert.deepEqual(C.BENEFIT_SURFACES, P.BENEFIT_SURFACES);
  assert.equal(C.PAY_TOTAL_TEXT, P.PAY_TOTAL_TEXT);
  assert.deepEqual(
    C.PRODUCTS.map((p: { slug: string; tagline: string | null; access_text: string; d60_text: string }) => ({ slug: p.slug, tagline: p.tagline, access_text: p.access_text, d60_text: p.d60_text })),
    P.PRODUCTS,
  );
  assert.deepEqual(
    C.PRODUCTS.map((p: { price_cents: number; installment_cents: number; installment_total_cents: number }) => [p.price_cents, 12, p.installment_cents, p.installment_total_cents]),
    P.QUOTES,
    "PagBank's answers of 30/11/2026",
  );
});

// ── the patch and the launch function ────────────────────────────────────────────────────────────

const G = require_(path.join(DIR, "gerar-patch.js"));
const PATCH = read("schema-patch-lancamento-0512.sql");

test("schema-patch-lancamento-0512.sql is what the generator builds from the template and the coupon files", () => {
  assert.equal(PATCH, G.build(), "run: node scripts/lancamento-0512/gerar-patch.js");
});

test("the coupon patch and its rollback run inside the launch functions verbatim, statement by statement", () => {
  for (const [file, fn] of [["schema-patch-cupons-lancamento-2026-12-05.sql", "launch_0512_coupons"], ["schema-patch-cupons-lancamento-2026-12-05-rollback.sql", "launch_0512_coupons_undo"]]) {
    const statements: string[] = G.splitSql(read(file));
    assert.ok(statements.length >= 10, `${file}: ${statements.length} statements`);
    const start = PATCH.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}()`);
    const body = PATCH.slice(start, PATCH.indexOf(`END $${fn}$;`, start));
    let from = 0;
    for (const st of statements) {
      const i = body.indexOf(st, from);
      assert.ok(i >= 0, `${fn}: a statement of ${file} is missing or out of order: ${st.slice(0, 60)}`);
      from = i + st.length;
    }
    assert.equal(body.match(/EXECUTE \$lc_\d+\$/g)?.length, statements.length);
  }
  // The splitter keeps a DO block and a dollar-quoted text with ";" inside in one piece.
  assert.deepEqual(G.splitSql("SELECT 1; DO $$ BEGIN PERFORM 1; END $$; SELECT $t$a;b$t$, 'c;d' -- x;y\n;"), ["SELECT 1", "DO $$ BEGIN PERFORM 1; END $$", "SELECT $t$a;b$t$, 'c;d' -- x;y"]);
});

test("installing the patch changes nothing: it only creates one table and functions, all server-only", () => {
  const outside = PATCH.replace(/AS \$(\w+)\$[\s\S]*?\$\1\$;/g, "AS …;"); // drop the function bodies
  assert.doesNotMatch(outside, /\b(INSERT INTO|UPDATE|DELETE FROM|ALTER TABLE (?!public\.commercial_launches)|DROP)\b/);
  assert.match(outside, /CREATE TABLE IF NOT EXISTS public\.commercial_launches/);
  assert.match(outside, /ALTER TABLE public\.commercial_launches ENABLE ROW LEVEL SECURITY/);
  for (const fn of ["launch_0512_apply(boolean, text)", "launch_0512_undo(boolean, text)", "launch_0512_check()", "launch_0512_preconditions()", "launch_0512_coupons()", "launch_0512_coupons_undo()"]) {
    assert.ok(outside.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated, service_role;`), fn);
  }
});

test("the launch: one call, refused before its instant, idempotent, bounded locks, post-conditions or nothing", () => {
  const a = PATCH.slice(PATCH.indexOf("CREATE OR REPLACE FUNCTION public.launch_0512_apply"), PATCH.indexOf("END $launch_apply$;"));
  assert.match(a, /set_config\('lock_timeout', '3s', true\)/);
  assert.match(a, /FROM commercial_launches WHERE slug = 'lancamento-0512' FOR UPDATE/, "a manual and a scheduled call queue on one row");
  assert.match(a, /'status', 'already_applied'/);
  assert.match(a, /clock_timestamp\(\) < l\.launch_at AND NOT COALESCE\(p_force, false\)[\s\S]*LAUNCH_TOO_EARLY/);
  assert.match(a, /FROM launch_0512_preconditions\(\) x;\s*IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'LAUNCH_PRECONDITION/);
  assert.match(a, /PERFORM launch_0512_coupons\(\);/);
  assert.match(a, /FROM launch_0512_check\(\) k WHERE NOT k\.ok;\s*IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'LAUNCH_POSTCONDITION_FAILED/);
  assert.doesNotMatch(a, /\bCOMMIT\b|\bROLLBACK\b/, "it runs in the caller's transaction: everything or nothing");
  // Nothing is left to the clock: the launch clears every programmed field instead of setting one.
  assert.match(a, /sale_starts_at = NULL, sale_ends_at = NULL,\s*next_price_cents = NULL, next_price_at = NULL/);
  assert.doesNotMatch(a, /next_price_at = [^N]/);
  // The pages: the announcement goes, the request token is the last write before the checks.
  assert.match(a, /DELETE FROM site_settings WHERE key = 'storefront_change_expected_at'/);
  assert.match(a, /'storefront_refresh_request', 'lancamento-0512 '/);
  assert.match(a, /INSERT INTO admin_audit_log[\s\S]*'commercial_launch_apply'/);
});

test("the post-conditions name every part of her item 12", () => {
  const c = PATCH.slice(PATCH.indexOf("CREATE OR REPLACE FUNCTION public.launch_0512_check"), PATCH.indexOf("END $launch_check$;"));
  for (const needle of [
    "product_on_sale(r.id, v_now)", "product_offer(r.id, v_now)", "sale_terms_for_slug(r.slug)", "installment_quotes",
    "no campaign in force or programmed", "no automatic price or sale change left pending", "the only active coupon is",
    "no automatic e-mail outside the Flashcards funnel shows a coupon", "benefit list", "'text ' || v_key",
    "exactly the four products on sale", "names no month", "funnel_settings",
  ]) assert.ok(c.includes(needle), needle);
});

// ── the scripts' guards ──────────────────────────────────────────────────────────────────────────

const STEPS = ["1-preparar.js", "1-desfazer.js", "2-trocar-para-catalogo.js", "2-desfazer.js", "3-lancar.js", "3-desfazer.js", "3-agendar.js"];
const run = (file: string, ...args: string[]) => spawnSync(process.execPath, [path.join(DIR, file), ...args], { encoding: "utf8" });
const REMOTE = "postgresql://postgres:x@db.example.invalid:5432/postgres";

test("no step runs without --db, and none reads app/.env.local", () => {
  for (const f of [...STEPS, "lib.js", "snapshot.js"]) {
    const s = readFileSync(path.join(DIR, f), "utf8");
    assert.doesNotMatch(s, /DATABASE_URL|dotenv|loadEnv|readFileSync\([^)]*\.env/, f);
  }
  for (const f of STEPS) {
    const r = run(f);
    assert.equal(r.status, 2, f);
    assert.match(r.stderr, /--db <postgres url> is required/);
  }
});

test("a database that is not on this machine is refused without --i-have-authorization — before any connection", () => {
  for (const f of STEPS) {
    const r = run(f, "--db", REMOTE, "--apply");
    assert.equal(r.status, 2, f);
    assert.match(r.stderr, /REFUSED: db\.example\.invalid is not a local database/);
  }
});

test("a dry run (apply and roll back) is a rehearsal: never on a remote database, even with the authorization", () => {
  for (const f of STEPS) {
    const r = run(f, "--db", REMOTE, "--i-have-authorization");
    assert.equal(r.status, 2, f);
    assert.match(r.stderr, /dry run .* LOCAL \/ rehearsal copy only/);
  }
});

test("--force (ignore the launch instant) exists for rehearsals only", () => {
  const r = run("3-lancar.js", "--db", REMOTE, "--i-have-authorization", "--apply", "--force");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--force ignores the launch instant .* LOCAL only/);
});

test("the rehearsal helpers work on the local database only, with no flag to lift it", () => {
  for (const f of ["0-local-estado-producao.js", "ensaio-falhas.js"]) {
    const s = readFileSync(path.join(DIR, f), "utf8");
    assert.match(s, /const DB = "postgresql:\/\/postgres:postgres@127\.0\.0\.1:55322\/postgres";/, f);
    assert.doesNotMatch(s, /i-have-authorization|process\.env|parseArgs/, f);
  }
});

test("steps 1 and 2 prove, inside their transaction, that the public offer did not change", () => {
  const one = readFileSync(path.join(DIR, "1-preparar.js"), "utf8");
  assert.match(one, /const before = await L\.publicOffer\(tx\);/);
  assert.match(one, /THE PUBLIC OFFER CHANGED/);
  assert.match(one, /NOT INVISIBLE/);
  assert.match(one, /active: true, is_for_sale: false/, "the new turma is created not for sale");
  assert.doesNotMatch(one, /status: "published"|status = 'published'/, "step 1 publishes nothing");
  const two = readFileSync(path.join(DIR, "2-trocar-para-catalogo.js"), "utf8");
  assert.match(two, /catalog_switch_to_products/);
  assert.match(two, /THE PUBLIC OFFER WOULD CHANGE — switch undone/);
  for (const field of ["price_headline", "tagline", "access_text", "d60_text", "price_note", "cta_text", "description", "next_price_at", "sale_starts_at", "pay_total_text"]) assert.ok(two.includes(field), `pristine: ${field}`);
});
