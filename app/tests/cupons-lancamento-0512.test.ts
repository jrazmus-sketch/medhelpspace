import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  buildFunnelConfig,
  FUNNEL_SETTING_KEYS,
  UNDECIDED,
  type FunnelCohortRow,
  type FunnelCouponRow,
} from "@/lib/cohorts/funnel-config-shared";
import { offeredCoupon, pausedCouponCohorts, templateMentionsCoupon } from "@/lib/cohort-promotions-shared";
import { EMAIL_TEMPLATE_DEFAULTS, DEFAULT_EMAIL_SETTINGS, renderEmail, sampleVarsFor } from "@/lib/email-render";

// Launch of the new regular prices, 05/12/2026 (Karina 2026-11-30, section 2): every discount coupon
// is deactivated except FLASH5, which is advertised ONLY in the communications of the 50 free
// Flashcards. No other automatic e-mail, page or funnel may show a coupon, a percentage or a discount.

const DEACTIVATED = ["BEMVINDO10", "REVALIDA10", "VOLTA10", "BLACK10+", "REVALIDA5", "VOLTA5", "R2026", "R2027", "R2027.2"];
const FLASHCARDS_COUPON_TEMPLATES = ["lead-fc-d2", "lead-fc-d5", "lead-fc-finish-2"];

const SRC = join(process.cwd(), "src");
const ROOT = join(process.cwd(), "..");
const read = (...p: string[]) => readFileSync(join(...p), "utf8");

const row = (o: Partial<FunnelCohortRow> & { slug: string }): FunnelCohortRow => ({
  name: o.slug,
  test_date: null,
  date_confirmed: false,
  active: true,
  is_for_sale: true,
  display_order: 0,
  sale_ends_at: null,
  funnel_when_label: null,
  ...o,
});
const coupon = (o: Partial<FunnelCouponRow> & { code: string }): FunnelCouponRow => ({
  discount_type: "percent",
  discount_value: 10,
  active: true,
  archived_at: null,
  starts_at: null,
  expires_at: null,
  applies_to_cohort_slugs: null,
  ...o,
});

const NOW = "2026-12-05T03:00:00.000Z";
const TODAY = "2026-12-05";
const COHORTS = [
  row({ slug: "revalida-2027-1", name: "Revalida 2027.1", test_date: "2027-04-25", display_order: 1 }),
  row({ slug: "revalida-20272", name: "Revalida 2027.2", test_date: "2027-09-12", display_order: 2 }),
  row({ slug: "revalida-2028-1", name: "Revalida 2028.1", test_date: "2028-04-23", display_order: 3 }),
];
const TWO = ["revalida-2027-1", "revalida-20272"];
// The coupons table as the patch leaves it.
const COUPONS_AFTER = [
  coupon({ code: "BEMVINDO10", active: false, applies_to_cohort_slugs: TWO }),
  coupon({ code: "REVALIDA10", active: false, applies_to_cohort_slugs: TWO }),
  coupon({ code: "VOLTA10", active: false, applies_to_cohort_slugs: TWO }),
  coupon({ code: "BLACK10+", active: false, applies_to_cohort_slugs: TWO, expires_at: "2026-11-30T02:59:00.000Z" }),
  coupon({ code: "FLASH5", discount_value: 5 }),
];
const SETTINGS_AFTER = {
  default_cohort_slug: "revalida-2027-1",
  [FUNNEL_SETTING_KEYS.welcomeCoupon]: "",
  [FUNNEL_SETTING_KEYS.recoveryCoupon]: "",
  [FUNNEL_SETTING_KEYS.undecidedCoupon]: "",
  [FUNNEL_SETTING_KEYS.flashcardsCoupon]: "FLASH5",
};
const after = () =>
  buildFunnelConfig({ cohorts: COHORTS, settings: SETTINGS_AFTER, coupons: COUPONS_AFTER, nowIso: NOW, today: TODAY });

test("after the launch no funnel offers a code — except the 50 Flashcards, which offer FLASH5 on every turma", () => {
  const c = after();
  assert.deepEqual(c.welcome, {});
  assert.deepEqual(c.recovery, {});
  const flash = { code: "FLASH5", percent: 5 };
  assert.deepEqual(c.flashcards, {
    "revalida-2027-1": flash,
    "revalida-20272": flash,
    "revalida-2028-1": flash, // "elegibilidade nos produtos, incluindo as novas modalidades"
    [UNDECIDED]: flash,
  });
  // what each funnel hands its e-mails and pages
  const none = new Set<string>();
  for (const slug of [...COHORTS.map((x) => x.slug), UNDECIDED]) {
    assert.equal(offeredCoupon(c.welcome, slug, none), null, `simulado / questões: no coupon for ${slug}`);
    assert.equal(offeredCoupon(c.recovery, slug, none), null, `recovery: no coupon for ${slug}`);
    assert.deepEqual(offeredCoupon(c.flashcards, slug, none), flash);
  }
});

test("a deactivated coupon is never offered, even where a setting still names it", () => {
  // the coupons are switched off but the settings were (wrongly) left pointing at them
  const c = buildFunnelConfig({
    cohorts: COHORTS,
    settings: {
      [FUNNEL_SETTING_KEYS.welcomeCoupon]: "BEMVINDO10",
      [FUNNEL_SETTING_KEYS.recoveryCoupon]: "VOLTA10",
      [FUNNEL_SETTING_KEYS.undecidedCoupon]: "REVALIDA10",
      [FUNNEL_SETTING_KEYS.flashcardsCoupon]: "BEMVINDO10",
    },
    coupons: COUPONS_AFTER,
    nowIso: NOW,
    today: TODAY,
  });
  assert.deepEqual(c.welcome, {});
  assert.deepEqual(c.recovery, {});
  assert.deepEqual(c.flashcards, {});
  // and if she deactivates FLASH5 one day, the Flashcards funnel offers nothing either
  const off = buildFunnelConfig({
    cohorts: COHORTS,
    settings: SETTINGS_AFTER,
    coupons: COUPONS_AFTER.map((k) => (k.code === "FLASH5" ? { ...k, active: false } : k)),
    nowIso: NOW,
    today: TODAY,
  });
  assert.deepEqual(off.flashcards, {});
});

test("FLASH5 is not reachable from the simulado, questões or recovery funnels any more", () => {
  // Before: an undecided lead of ANY funnel was offered FLASH5 through the welcome table.
  const before = buildFunnelConfig({
    cohorts: COHORTS,
    settings: {
      [FUNNEL_SETTING_KEYS.welcomeCoupon]: "BEMVINDO10",
      [FUNNEL_SETTING_KEYS.recoveryCoupon]: "BEMVINDO10",
      [FUNNEL_SETTING_KEYS.undecidedCoupon]: "FLASH5",
    },
    coupons: [coupon({ code: "BEMVINDO10", applies_to_cohort_slugs: TWO }), coupon({ code: "FLASH5", discount_value: 5 })],
    nowIso: NOW,
    today: TODAY,
  });
  assert.deepEqual(before.welcome[UNDECIDED], { code: "FLASH5", percent: 5 });
  // Until the new setting exists the Flashcards funnel behaves exactly as it did (the code can be
  // published before the data patch).
  assert.deepEqual(before.flashcards, before.welcome);
  // After: no table but `flashcards` holds it.
  const c = after();
  const codes = (t: Record<string, { code: string }>) => Object.values(t).map((x) => x.code);
  assert.ok(!codes(c.welcome).includes("FLASH5"));
  assert.ok(!codes(c.recovery).includes("FLASH5"));
  assert.ok(codes(c.flashcards).every((x) => x === "FLASH5"));
});

test("only the Flashcards funnel reads the Flashcards coupon", () => {
  const readers: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && /funnel\.flashcards\b(?!Coupon|Hint)/.test(readFileSync(p, "utf8"))) {
        readers.push(p.slice(SRC.length + 1).replace(/\\/g, "/"));
      }
    }
  };
  walk(SRC);
  assert.deepEqual(readers.sort(), ["app/api/cron/flashcards-drip/route.ts", "app/flashcards-revalida/acesso/page.tsx"]);
  // the other funnels keep reading the welcome / recovery tables, which the launch empties
  assert.match(read(SRC, "app/api/cron/simulado-drip/route.ts"), /offeredCoupon\(funnel\.welcome, slug,/);
  assert.match(read(SRC, "app/api/cron/lead-drip/route.ts"), /offeredCoupon\(funnel\.welcome, targetCohort,/);
  assert.match(read(SRC, "app/api/cron/lead-recovery/route.ts"), /offeredCoupon\(funnel\.recovery, cohort,/);
  assert.match(read(SRC, "app/simulado-revalida/resultado/page.tsx"), /offeredCoupon\(funnel\.welcome, cohort,/);
  assert.match(read(SRC, "app/questoes-revalida/resultado/page.tsx"), /funnel\.welcome\[reward\.cohort\]/);
  assert.match(read(SRC, "actions/leads.ts"), /offeredCoupon\(funnel\.welcome, cohort, pausedCoupons\)/);
});

const SENT_FIELDS = ["subject", "kicker", "headline", "body_html", "cta_label", "cta_href"] as const;
const sentText = (kind: string) => SENT_FIELDS.map((f) => EMAIL_TEMPLATE_DEFAULTS[kind][f]).join("\n");
const DISCOUNT_WORDS = /cupom|cupons|desconto|\d+ ?% ?(off|de desconto)|com \d+ ?%|% OFF/i;

test("no automatic e-mail outside the 50 Flashcards shows a coupon, a percentage or a discount", () => {
  const withCoupon = Object.keys(EMAIL_TEMPLATE_DEFAULTS).filter((k) => templateMentionsCoupon(EMAIL_TEMPLATE_DEFAULTS[k]));
  assert.deepEqual(withCoupon.sort(), [...FLASHCARDS_COUPON_TEMPLATES].sort());

  for (const [kind, t] of Object.entries(EMAIL_TEMPLATE_DEFAULTS)) {
    if (kind.startsWith("lead-fc-") || kind === "lead-final") continue; // lead-final: retired, never sent
    const text = sentText(kind);
    assert.ok(!/\{\{\s*coupon/.test(text), `${kind} uses a coupon variable`);
    assert.ok(!DISCOUNT_WORDS.test(text), `${kind} talks about a coupon or a discount`);
    for (const code of [...DEACTIVATED, "FLASH5"]) assert.ok(!text.includes(code), `${kind} names ${code}`);
    // the coupon variables are not even declared, so the editor refuses them
    if (kind.startsWith("lead-")) {
      assert.ok(!t.variables.some((v) => v.tag === "coupon" || v.tag === "couponPercent"), `${kind} declares a coupon variable`);
    }
  }
});

test("rendered with no coupon configured, every e-mail reads whole: no code, no empty offer, no dangling button", () => {
  for (const [kind, t] of Object.entries(EMAIL_TEMPLATE_DEFAULTS)) {
    if (kind.startsWith("lead-fc-") || kind === "lead-final" || kind.startsWith("admin-") || kind.startsWith("clinact-")) continue;
    // what the crons pass when the funnel offers nothing
    const vars = {
      ...sampleVarsFor(t),
      coupon: "",
      couponPercent: "",
      checkoutUrl: "https://medhelpspace.com.br/checkout?cohort=revalida-2027-1&email=a%40b.com",
    };
    const { subject, html } = renderEmail(t, DEFAULT_EMAIL_SETTINGS, vars);
    const visible = (subject + " " + html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
    for (const code of [...DEACTIVATED, "FLASH5"]) assert.ok(!visible.includes(code), `${kind} shows ${code}`);
    assert.ok(!/cupom|desconto/i.test(visible), `${kind} mentions a coupon`);
    assert.ok(!/cupom=/.test(html), `${kind} links to a checkout with a coupon`);
    // sentences the old texts would leave behind once the variable is empty
    assert.ok(!/ com →|de →|cupom de {2}|\(\s*\)| — de desconto|com\s+OFF/.test(visible), `${kind} has a dangling sentence`);
    // every regular button is still there with a real target
    if (t.cta_label) {
      assert.match(html, /<a href="https?:\/\/[^"]+" style="display:inline-block;padding:14px 28px/, `${kind} lost its button`);
    }
  }
});

test("the 50-Flashcards e-mails are the ones that carry FLASH5 — and only these three", () => {
  for (const kind of FLASHCARDS_COUPON_TEMPLATES) {
    const t = EMAIL_TEMPLATE_DEFAULTS[kind];
    const { subject, html } = renderEmail(t, DEFAULT_EMAIL_SETTINGS, {
      ...sampleVarsFor(t),
      coupon: "FLASH5",
      couponPercent: "5%",
      checkoutUrl: "https://medhelpspace.com.br/checkout?cohort=revalida-2027-1&cupom=FLASH5",
    });
    assert.ok(html.includes("FLASH5"), `${kind} shows the code`);
    assert.ok((subject + html).includes("5%"), `${kind} shows the percentage`);
    for (const code of DEACTIVATED) assert.ok(!html.includes(code), `${kind} names ${code}`);
  }
  // the other two Flashcards e-mails (access link, first reminder) carry no coupon
  for (const kind of ["lead-fc-access", "lead-fc-finish-1"]) {
    assert.ok(!templateMentionsCoupon(EMAIL_TEMPLATE_DEFAULTS[kind]));
    assert.ok(!DISCOUNT_WORDS.test(sentText(kind)));
  }
  // the sample the template editor previews is the only coupon an e-mail may show
  const src = read(SRC, "lib/email-render.ts");
  assert.match(src, /const SAMPLE_COUPON = \{ code: "FLASH5", percent: 5 \};/);
});

test("no deactivated code is written in the code a lead or a student can see", () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const rel = p.slice(SRC.length + 1).replace(/\\/g, "/");
      if (statSync(p).isDirectory()) {
        if (rel === "app/admin" || rel === "locales" || rel === "types") continue; // admin screens are not public
        walk(p);
      } else if (/\.(ts|tsx)$/.test(name)) {
        const lines = readFileSync(p, "utf8").split(/\r?\n/);
        lines.forEach((line, i) => {
          const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
          if (/BEMVINDO10|REVALIDA10|VOLTA10|BLACK10|REVALIDA5|VOLTA5|ULTIMA2026|RETA2026/.test(code)) hits.push(`${rel}:${i + 1}`);
        });
      }
    }
  };
  walk(SRC);
  assert.deepEqual(hits, []);
});

test("the free-funnel end screens say nothing about a discount when they have no coupon", () => {
  const fc = read(SRC, "components/magnet/flashcards-session.tsx");
  // the button used to read "Garantir minha vaga com desconto →" without a coupon
  assert.ok(!/: "desconto"\}/.test(fc));
  assert.match(fc, /Garantir minha vaga\{offer\.couponPercent \? ` com \$\{offer\.couponPercent\}% OFF` : ""\} →/);
  const sim = read(SRC, "components/magnet/simulado-report.tsx");
  assert.match(sim, /Garantir minha vaga\{offer\.couponPercent \? ` com \$\{offer\.couponPercent\}% OFF` : ""\} →/);
  // each coupon line / coupon button is rendered only when a coupon was handed in
  for (const src of [fc, sim]) {
    assert.match(src, /\{offer\.couponCode && offer\.couponPercent && \(/);
    assert.match(src, /\) : storeCoupon \? \(/);
    assert.match(src, /Conhecer a plataforma completa →/);
  }
  const reward = read(SRC, "components/magnet/magnet-reward.tsx");
  assert.match(reward, /\{welcome \? "Garantir meu desconto →" : "Quero começar agora →"\}/);
  assert.match(reward, /\{welcome && \(/);
  assert.match(reward, /if \(welcome\) p\.set\("cupom", welcome\.code\);/);
});

test("a deactivated coupon typed at the checkout is refused with the existing message", () => {
  const validate = read(SRC, "app/api/coupons/validate/route.ts");
  assert.match(validate, /COUPON_INACTIVE: "Cupom indisponível\."/);
  // preview AND redeem refuse it in the database (the charge route goes through redeem_coupon)
  const sql = read(ROOT, "schema-patch-catalogo-cupons.sql");
  assert.equal((sql.match(/IF NOT v_coupon\.active THEN RAISE EXCEPTION 'COUPON_INACTIVE'; END IF;/g) ?? []).length, 2);
  // the coupon field itself stays on the checkout
  assert.match(read(SRC, "app/checkout/checkout-client.tsx"), /\/api\/coupons\/validate/);
});

test("the data patch deactivates, never deletes or archives, and leaves FLASH5 and ambassador coupons alone", () => {
  const sql = read(ROOT, "schema-patch-cupons-lancamento-2026-12-05.sql");
  assert.match(
    sql,
    /UPDATE coupons c SET active = false\s+WHERE c\.active AND upper\(c\.code\) <> 'FLASH5'\s+AND NOT EXISTS \(SELECT 1 FROM ambassadors a WHERE a\.coupon_id = c\.id\);/,
  );
  assert.ok(!/DELETE FROM coupons|archived_at\s*=|DROP TABLE|TRUNCATE|ALTER TABLE (coupons|email_templates|site_settings) /i.test(sql));
  assert.ok(!/coupon_redemptions|UPDATE (orders|commissions|ambassadors)/i.test(sql.replace(/^--.*$/gm, "")));
  assert.match(sql, /SET LOCAL lock_timeout = '3s';/);
  assert.match(sql, /\('funnel_welcome_coupon_code', ''\),\s+\('funnel_recovery_coupon_code', ''\),\s+\('funnel_undecided_coupon_code', ''\),\s+\('funnel_flashcards_coupon_code', 'FLASH5'\)/);
  // the "Desativar" of Comercial → Cupons writes the same flag, and reactivation is the same switch
  const route = read(SRC, "app/api/admin/coupons/route.ts");
  assert.match(route, /if \(b\.active !== undefined\) patch\.active = !!b\.active;/);
  // the new e-mail texts in the patch carry no coupon
  const values = sql.slice(sql.indexOf("INSERT INTO _tpl VALUES"), sql.indexOf("DO $$", sql.indexOf("INSERT INTO _tpl VALUES")));
  assert.ok(values.length > 2000);
  assert.ok(!/\{\{\s*coupon|cupom|desconto|\d+ ?%/i.test(values.replace(/'--|Sem cupom/g, "")), "a new text in the patch mentions a coupon");
  for (const kind of ["lead-sim-d2", "lead-sim-d5", "lead-sim-sales-3", "lead-sim-sales-4"]) assert.ok(values.includes(`$t$${kind}$t$`));
  // rollback gives back only what the patch switched off
  const rb = read(ROOT, "schema-patch-cupons-lancamento-2026-12-05-rollback.sql");
  assert.match(rb, /WHERE k\.id = c\.id AND k\.active AND NOT c\.active AND c\.archived_at IS NULL;/);
});

test("a campaign that refuses FLASH5 pauses the Flashcards offer too", () => {
  const c = after();
  const paused = pausedCouponCohorts(
    [],
    { saleCohorts: new Set(["revalida-2028-1"]), combinableCodes: new Set<string>() },
    c,
  );
  assert.ok(paused.has("revalida-2028-1"));
  assert.ok(paused.has(UNDECIDED));
  assert.ok(!paused.has("revalida-2027-1"));
  assert.equal(offeredCoupon(c.flashcards, "revalida-2028-1", paused), null);
  assert.deepEqual(offeredCoupon(c.flashcards, "revalida-2027-1", paused), { code: "FLASH5", percent: 5 });
});

test("Turmas → funnel settings: the Flashcards coupon is its own field and is not written before it exists", () => {
  const action = read(SRC, "actions/cohort-admin.ts");
  assert.match(action, /\.\.\.\(input\.flashcardsCoupon != null\s+\? \{ \[FUNNEL_SETTING_KEYS\.flashcardsCoupon\]: input\.flashcardsCoupon\.trim\(\)\.toUpperCase\(\) \}/);
  const card = read(SRC, "app/admin/cohorts/cohort-extras.tsx");
  assert.match(card, /\{state\.flashcardsCoupon != null && \(/);
  for (const loc of ["pt-BR", "en"]) {
    const j = JSON.parse(read(SRC, `locales/admin/${loc}.json`));
    assert.ok(j.cohorts.funnel.flashcardsCoupon && j.cohorts.funnel.flashcardsHint);
  }
});
