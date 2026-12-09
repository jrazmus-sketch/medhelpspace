// MedHelp 60D independente — ETAPA 7: data for screenshots of /admin/upgrade-60d on the LOCAL database only.
//
//   node scripts/60d-etapa7-dados-locais.js            creates the data (refuses if it already exists)
//   node scripts/60d-etapa7-dados-locais.js --remover  removes everything it created
//
// Reads app/.env.development.local and refuses any Supabase URL or database that is not this machine. No PagBank call,
// no e-mail. Two inactive turmas of its own (never on the store), one 60D product each (draft, sale not authorized),
// paid internal-test 60D orders written directly (the sale guard is off for those inserts only), and five students
// (password devpass1234). Upgrades and the undo are done by dev@local.test (super_admin) through the real database
// functions; one upgraded student then has the 60D order refunded through revoke_membership_for_order().
// Remove this data before running scripts/60d-etapa7-cenarios.js (its in-transaction rollback refuses while
// upgrades are recorded).

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");
const { createClient } = require("@supabase/supabase-js");

const root = path.join(__dirname, "..");
const env = {};
for (const line of fs.readFileSync(path.join(root, "app", ".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].replace(/^"|"$/g, "");
}
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL || "";
const DB_URL = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(SUPABASE_URL)) {
  console.error("Refused: the Supabase URL is not local. This script never runs on production.");
  process.exit(2);
}

const PREFIX = "zz-60d-et7-";
const PASSWORD = "devpass1234";
const STUDENTS = ["antes", "durante", "upgrade", "desfeito", "estorno"];
const emailOf = (tag) => `${PREFIX}${tag}@local.test`;

const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
const admin = createClient(SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

async function remove() {
  const users = await sql`select id from auth.users where email like ${PREFIX + "%@local.test"}`;
  const ids = users.map((u) => u.id);
  const cohorts = (await sql`select id from cohorts where slug like ${PREFIX + "%"}`).map((c) => c.id);
  await sql.begin(async (tx) => {
    if (ids.length) {
      await tx`delete from medhelp60_upgrades where user_id = any(${ids}::uuid[])`;
      await tx`delete from admin_audit_log where target_user_id = any(${ids}::uuid[])`;
      await tx`delete from medhelp60_checks where user_id = any(${ids}::uuid[])`;
      await tx`delete from module_access_releases where user_id = any(${ids}::uuid[])`;
      await tx`delete from user_cohort_memberships where user_id = any(${ids}::uuid[])`;
      await tx`delete from orders where user_id = any(${ids}::uuid[])`;
    }
    if (cohorts.length) {
      await tx`delete from revalida_products where first_cohort_id = any(${cohorts}::smallint[])`;
      await tx`delete from cohort_module_access where cohort_id = any(${cohorts}::smallint[])`;
      await tx`delete from cohorts where id = any(${cohorts}::smallint[])`;
    }
  });
  for (const id of ids) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw new Error(`deleteUser: ${error.message}`);
  }
  console.log(`removed: ${ids.length} students, ${cohorts.length} turmas`);
}

async function create() {
  const [exists] = await sql`select count(*)::int n from cohorts where slug like ${PREFIX + "%"}`;
  if (exists.n > 0) throw new Error("the Etapa 7 local data already exists — run with --remover first");
  const [dev] = await sql`select id from profiles where email = 'dev@local.test' and role = 'super_admin'`;
  if (!dev) throw new Error("dev@local.test (super_admin) not found on the local database");

  // Students first (Auth admin API: real accounts that can sign in on localhost).
  const uid = {};
  for (const tag of STUDENTS) {
    const { data, error } = await admin.auth.admin.createUser({ email: emailOf(tag), password: PASSWORD, email_confirm: true });
    if (error || !data.user) throw new Error(`createUser ${tag}: ${error && error.message}`);
    uid[tag] = data.user.id;
  }

  await sql.begin(async (tx) => {
    for (const tag of STUDENTS) {
      await tx`insert into profiles (id, email) values (${uid[tag]}, ${emailOf(tag)}) on conflict (id) do nothing`;
      await tx`update profiles set display_name = ${"Aluno teste Etapa 7 — " + tag} where id = ${uid[tag]}`;
    }
    // A = exam in 90 days (60D opens in 30: "antes da abertura"); B = exam in 30 days (60D open: "durante o acesso").
    const turma = async (name, exam) => {
      const [c] = await tx`
        insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
        values (${PREFIX + name}, ${"Teste Etapa 7 — " + name}, (br_today() + ${exam}::int), true,
                now() - interval '200 days', now() + (${exam + 2}::int * interval '1 day'), false)
        returning id`;
      await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
               select ${c.id}, medhelp60_module_id(), (br_today() + ${exam}::int - 60)
               on conflict (cohort_id, content_module_id) do update set unlock_date = excluded.unlock_date`;
      const [p] = await tx`insert into revalida_products ${tx({
        slug: `${PREFIX}60d-${name}`, kind: "medhelp_60d", name: `MedHelp 60D — teste Etapa 7 ${name}`,
        first_cohort_id: c.id, price_cents: 109700, status: "draft",
      })} returning id`;
      return { cohort: c.id, product: p.id };
    };
    const A = await turma("edicao-a", 90);
    const B = await turma("edicao-b", 30);

    // Paid internal-test 60D orders, written as the checkout would have written them while on sale.
    await tx`alter table orders disable trigger orders_medhelp60_guard_trg`;
    const buy = async (tag, t) => {
      const [o] = await tx`insert into orders ${tx({
        user_id: uid[tag], cohort_id: t.cohort, product_id: t.product, amount_cents: 89700, base_amount_cents: 89700,
        payment_method: "pix", status: "paid", internal_test: true, product_snapshot: { v: 1, product: { id: t.product, kind: "medhelp_60d" } },
      })} returning id`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uid[tag], cohort_id: t.cohort, source_order_id: o.id })}`;
      return o.id;
    };
    await buy("antes", A);
    await buy("durante", B);
    await buy("upgrade", B);
    await buy("desfeito", A);
    const oRefund = await buy("estorno", B);
    await tx`alter table orders enable trigger orders_medhelp60_guard_trg`;

    // Some cronograma ticks of the upgraded student (kept by the upgrade; shown in the MedHelp 60D record).
    await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key)
             select ${uid.upgrade}, ${B.cohort}, k from medhelp60_edition_items e,
                    jsonb_array_elements_text(e.item_keys) with ordinality as x(k, n)
              where k like 'formula:%' order by n limit 2`;

    const up = (tag, t, reason) =>
      tx`select admin_upgrade_medhelp60_to_completo(${uid[tag]}::uuid, ${t.cohort}::smallint, ${dev.id}::uuid, ${reason}, null)`;
    await up("upgrade", B, "Teste local da Etapa 7: upgrade durante o acesso.");
    await up("desfeito", A, "Teste local da Etapa 7: upgrade antes da abertura.");
    await tx`select admin_undo_medhelp60_upgrade(${uid.desfeito}::uuid, ${A.cohort}::smallint, ${dev.id}::uuid, ${"Teste local da Etapa 7: desfazer."})`;
    await up("estorno", B, "Teste local da Etapa 7: upgrade seguido de estorno do pedido do 60D.");
    await tx`update orders set status = 'refunded' where id = ${oRefund}`;
    await tx`select revoke_membership_for_order(${oRefund}::uuid)`;
  });

  const rows = await sql`select split_part(u.email, '@', 1) aluno, m.access_level, x.status upgrade
                           from auth.users u
                           left join user_cohort_memberships m on m.user_id = u.id
                           left join medhelp60_upgrades x on x.user_id = u.id
                          where u.email like ${PREFIX + "%@local.test"} order by 1`;
  for (const r of rows) console.log(`${r.aluno}: level ${r.access_level ?? "(no enrollment)"}, upgrade ${r.upgrade ?? "-"}`);
  console.log(`created. Sign in as dev@local.test and open /admin/upgrade-60d. Students' password: ${PASSWORD}`);
}

(async () => {
  try {
    if (process.argv.includes("--remover")) await remove();
    else await create();
  } catch (e) {
    console.error(String(e && e.message ? e.message : e));
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
})();
