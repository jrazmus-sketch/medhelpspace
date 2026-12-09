// MedHelp 60D independente — reversal safety (Karina 2026-12-09, §8): what the CODE NOW ON PRODUCTION (main) does on a
// database that already holds every 60D patch AND paid 60D enrollments, compared with the branch code. LOCAL ONLY.
//
//   node scripts/60d-reversao-codigo-antigo.js --criar              students + turmas on the LOCAL database
//   node scripts/60d-reversao-codigo-antigo.js --sondar 3001 <label> sign each student in and record every route
//                                                                   (writes scripts/out/60d-reversao-<label>.json)
//   node scripts/60d-reversao-codigo-antigo.js --comparar a b       compare two recordings
//   node scripts/60d-reversao-codigo-antigo.js --remover            removes everything it created
//
// Reads app/.env.development.local and refuses any Supabase URL that is not this machine. No PagBank call, no e-mail.
// Two inactive turmas of its own (never on the store), each with an official exam date: E1 = MedHelp 60D open (exam in
// 30 days), E2 = MedHelp 60D still to open (exam in 90 days). Students (password devpass1234):
//   aberto     — 60D independente of E1 (paid internal-test 60D order), module open
//   aguardando — 60D independente of E2, module not open yet
//   regular    — full preparation of E1 (administrative grant), the control

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");
const { createClient } = require("@supabase/supabase-js");
const { createServerClient } = require("@supabase/ssr");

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

const PREFIX = "zz-60d-rev-";
const PASSWORD = "devpass1234";
const STUDENTS = ["aberto", "aguardando", "regular"];
const emailOf = (tag) => `${PREFIX}${tag}@local.test`;
// One route of each kind: the 60D's own pages (in scope), full-preparation pages (out of scope), the member tools.
const ROUTES = [
  "/app",
  "/app/medhelp-60d",
  "/app/cardiologia/cardiologia-formula",          // Fórmula — in the 60D scope
  "/app/cardiologia/cardiologia-memorecards",      // MemoreCards — in the 60D scope
  "/app/cardiologia/cardiologia-audiocards",       // AudioCards — in the 60D scope
  "/app/cirurgia-geral/hemorragia-digestiva",      // Questões — full preparation only
  "/app/emergencia/emergencia-resumos",            // Resumos — full preparation only
  "/app/cirurgia-geral/abdome-agudo-obstrutivo-revalida-up", // Revalida Up — full preparation only
  "/app/cardiologia/cardiologia-simulados",        // Simulados page — full preparation only
  "/app/reumatologia/esclerose-sistemica",         // plain content — full preparation only
  "/app/dermatologia",                             // specialty hub
  "/app/estudo-por-questoes",
  "/app/simulados-100q",
  "/app/revalida-up",
  "/app/memorecards",
  "/app/revisao",
  "/app/plano",
  "/app/relatorio",
  "/app/buscar?q=cardiologia",
];

const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
const admin = createClient(SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

async function remove() {
  const ids = (await sql`select id from auth.users where email like ${PREFIX + "%@local.test"}`).map((u) => u.id);
  const cohorts = (await sql`select id from cohorts where slug like ${PREFIX + "%"}`).map((c) => c.id);
  await sql.begin(async (tx) => {
    if (ids.length) {
      for (const t of ["medhelp60_checks", "module_access_releases", "lesson_completions", "lesson_progress", "review_schedule", "study_plans"])
        await tx.unsafe(`delete from ${t} where user_id = any($1::uuid[])`, [ids]);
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
  if (exists.n > 0) throw new Error("the reversal data already exists — run with --remover first");
  const uid = {};
  for (const tag of STUDENTS) {
    const { data, error } = await admin.auth.admin.createUser({ email: emailOf(tag), password: PASSWORD, email_confirm: true });
    if (error || !data.user) throw new Error(`createUser ${tag}: ${error && error.message}`);
    uid[tag] = data.user.id;
  }
  await sql.begin(async (tx) => {
    for (const tag of STUDENTS) {
      await tx`insert into profiles (id, email) values (${uid[tag]}, ${emailOf(tag)}) on conflict (id) do nothing`;
      await tx`update profiles set display_name = ${"Aluno teste reversão — " + tag} where id = ${uid[tag]}`;
    }
    const turma = async (name, exam) => {
      const [c] = await tx`
        insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
        values (${PREFIX + name}, ${"Teste reversão — " + name}, (br_today() + ${exam}::int), true,
                now() - interval '200 days', now() + (${exam + 2}::int * interval '1 day'), false)
        returning id`;
      await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
               select ${c.id}, medhelp60_module_id(), (br_today() + ${exam}::int - 60)
               on conflict (cohort_id, content_module_id) do update set unlock_date = excluded.unlock_date`;
      const [p] = await tx`insert into revalida_products ${tx({
        slug: `${PREFIX}60d-${name}`, kind: "medhelp_60d", name: `MedHelp 60D — teste reversão ${name}`,
        first_cohort_id: c.id, price_cents: 109700, status: "draft",
      })} returning id`;
      return { cohort: c.id, product: p.id };
    };
    const E1 = await turma("e1-aberto", 30);
    const E2 = await turma("e2-aguardando", 90);
    // Paid internal-test 60D orders, written as the checkout writes them while on sale (the guard off for these inserts).
    await tx`alter table orders disable trigger orders_medhelp60_guard_trg`;
    const buy = async (tag, t) => {
      const [o] = await tx`insert into orders ${tx({
        user_id: uid[tag], cohort_id: t.cohort, product_id: t.product, amount_cents: 89700, base_amount_cents: 89700,
        payment_method: "pix", status: "paid", internal_test: true, product_snapshot: { v: 1, product: { id: t.product, kind: "medhelp_60d" } },
      })} returning id`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uid[tag], cohort_id: t.cohort, source_order_id: o.id })}`;
    };
    await buy("aberto", E1);
    await buy("aguardando", E2);
    await tx`alter table orders enable trigger orders_medhelp60_guard_trg`;
    await tx`insert into user_cohort_memberships ${tx({ user_id: uid.regular, cohort_id: E1.cohort, access_level: "completo" })}`;
  });
  const rows = await sql`select split_part(u.email, '@', 1) aluno, m.access_level from auth.users u
                           join user_cohort_memberships m on m.user_id = u.id where u.email like ${PREFIX + "%@local.test"} order by 1`;
  for (const r of rows) console.log(`${r.aluno}: ${r.access_level}`);
}

/** Signs in through @supabase/ssr itself, so the cookies are exactly the ones the browser would carry. */
async function cookieFor(tag) {
  const jar = new Map();
  const client = createServerClient(SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { error } = await client.auth.signInWithPassword({ email: emailOf(tag), password: PASSWORD });
  if (error) throw new Error(`sign in ${tag}: ${error.message}`);
  return [...jar].map(([n, v]) => `${n}=${v}`).join("; ");
}

const MARKERS = {
  "fora=aguarde": /fora=aguarde/,
  "fora=1": /fora=1/,
  "não faz parte": /não faz parte/i,
  "ainda não está aberto": /ainda não está aberto/i,
  "acesso encerrado": /acesso encerrado/i,
  "assine / matricule": /(Garanta sua vaga|Matricule-se|Assine agora|Conheça os planos)/i,
};

async function probe(port, label) {
  const out = { label, at: new Date().toISOString(), students: {} };
  for (const tag of STUDENTS) {
    const cookie = await cookieFor(tag);
    out.students[tag] = {};
    for (const route of ROUTES) {
      let r;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          r = await fetch(`http://localhost:${port}${route}`, { headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(240_000) });
          break;
        } catch (e) {
          if (attempt === 2) throw e;
        }
      }
      const body = r.status === 200 ? await r.text() : "";
      const title = (body.match(/<title>([^<]*)<\/title>/) || [])[1] || null;
      const h1 = ((body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || "").replace(/<[^>]+>/g, "").trim().slice(0, 80) || null;
      const marks = Object.entries(MARKERS).filter(([, re]) => re.test(body)).map(([k]) => k);
      const loc = r.headers.get("location");
      out.students[tag][route] = { status: r.status, location: loc ? loc.replace(/^https?:\/\/[^/]+/, "") : null, title, h1, marks };
      console.log(`${label} ${tag.padEnd(10)} ${String(r.status)} ${route}${loc ? " → " + out.students[tag][route].location : ""}${h1 ? "  [" + h1 + "]" : ""}${marks.length ? "  {" + marks.join(", ") + "}" : ""}`);
    }
  }
  const dir = path.join(root, "scripts", "out");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `60d-reversao-${label}.json`), JSON.stringify(out, null, 2));
}

function compare(a, b) {
  const A = JSON.parse(fs.readFileSync(path.join(root, "scripts", "out", `60d-reversao-${a}.json`), "utf8"));
  const B = JSON.parse(fs.readFileSync(path.join(root, "scripts", "out", `60d-reversao-${b}.json`), "utf8"));
  const show = (x) => `${x.status}${x.location ? " → " + x.location : ""}${x.marks.length ? " {" + x.marks.join(", ") + "}" : ""}`;
  let diffs = 0;
  for (const tag of STUDENTS) {
    for (const route of ROUTES) {
      const x = A.students[tag][route];
      const y = B.students[tag][route];
      const same = x.status === y.status && x.location === y.location && x.marks.join() === y.marks.join();
      if (!same) diffs++;
      console.log(`${same ? "same" : "DIFF"} ${tag.padEnd(10)} ${route}: ${a} ${show(x)}${same ? "" : `  |  ${b} ${show(y)}`}`);
    }
  }
  console.log(`\n${diffs} difference(s)`);
}

(async () => {
  try {
    const argv = process.argv.slice(2);
    if (argv.includes("--remover")) await remove();
    else if (argv.includes("--criar")) await create();
    else if (argv.includes("--sondar")) await probe(argv[argv.indexOf("--sondar") + 1], argv[argv.indexOf("--sondar") + 2]);
    else if (argv.includes("--comparar")) compare(argv[argv.indexOf("--comparar") + 1], argv[argv.indexOf("--comparar") + 2]);
    else console.log("use --criar | --sondar <port> <label> | --comparar <a> <b> | --remover");
  } catch (e) {
    console.error(String(e && e.message ? e.message : e));
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
})();
