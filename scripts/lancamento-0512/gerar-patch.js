#!/usr/bin/env node
// Builds schema-patch-lancamento-0512.sql (repo root) from:
//   - lancamento-0512.template.sql                               the table and the launch functions
//   - schema-patch-cupons-lancamento-2026-12-05.sql              → launch_0512_coupons()
//   - schema-patch-cupons-lancamento-2026-12-05-rollback.sql     → launch_0512_coupons_undo()
//
// The two coupon files stay the single source of the coupon / e-mail change: each of their
// statements becomes one EXECUTE inside a plpgsql function, in the same order, untouched — so the
// launch operation, called by hand or by a scheduler, runs exactly the audited patch.
//
//   node scripts/lancamento-0512/gerar-patch.js            writes the file
//   node scripts/lancamento-0512/gerar-patch.js --check    exits 1 when the file on disk is out of date
//
// Writes a local file only; touches no database.

"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const TEMPLATE = path.join(__dirname, "lancamento-0512.template.sql");
const COUPONS = path.join(ROOT, "schema-patch-cupons-lancamento-2026-12-05.sql");
const COUPONS_UNDO = path.join(ROOT, "schema-patch-cupons-lancamento-2026-12-05-rollback.sql");
const OUT = path.join(ROOT, "schema-patch-lancamento-0512.sql");

/** Split a SQL script into its top-level statements (no trailing ";"), respecting '…', $tag$…$tag$ and -- comments. */
function splitSql(sql) {
  const out = [];
  let cur = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i);
      const end = nl === -1 ? sql.length : nl;
      cur += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      for (;;) {
        const q = sql.indexOf("'", j);
        if (q === -1) throw new Error("unterminated string literal");
        if (sql[q + 1] === "'") { j = q + 2; continue; }
        j = q + 1;
        break;
      }
      cur += sql.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "$") {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 80));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        if (close === -1) throw new Error(`unterminated dollar quote ${m[0]}`);
        cur += sql.slice(i, close + m[0].length);
        i = close + m[0].length;
        continue;
      }
    }
    if (ch === ";") {
      if (stripComments(cur).trim() !== "") out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (stripComments(cur).trim() !== "") out.push(cur.trim());
  return out;
}

function stripComments(s) {
  return s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
}

/** A plpgsql function whose body runs each statement of `file`, in order, through EXECUTE. */
function functionFrom(name, file, comment) {
  const statements = splitSql(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  const tagOf = (n) => `$lc_${String(n).padStart(2, "0")}$`;
  const body = statements.map((st, n) => {
    const tag = tagOf(n + 1);
    if (st.includes(tag) || st.includes(`$${name}$`)) throw new Error(`${path.basename(file)}: statement ${n + 1} contains the quoting tag`);
    return `  EXECUTE ${tag}\n${st}\n${tag};`;
  });
  return [
    `-- ${comment}`,
    `-- ${statements.length} statements of ${path.basename(file)}, verbatim, in order.`,
    `CREATE OR REPLACE FUNCTION public.${name}()`,
    `RETURNS void`,
    `LANGUAGE plpgsql SET search_path TO 'public' AS $${name}$`,
    `BEGIN`,
    ...body,
    `END $${name}$;`,
  ].join("\n");
}

function build() {
  const template = fs.readFileSync(TEMPLATE, "utf8").replace(/\r\n/g, "\n");
  const marker = "--@@COUPON_FUNCTIONS@@";
  if (!template.includes(marker)) throw new Error("template has no coupon marker");
  const coupons = [
    functionFrom("launch_0512_coupons", COUPONS, "The coupon / funnel / e-mail change of the launch (Karina 2026-11-30 §2; audit approved 01/12)."),
    "",
    functionFrom("launch_0512_coupons_undo", COUPONS_UNDO, "Its rollback."),
  ].join("\n");
  return template.replace(marker, () => coupons); // a function: the SQL is full of "$"
}

module.exports = { splitSql, build, OUT };

if (require.main === module) {
  const sql = build();
  if (process.argv.includes("--check")) {
    const disk = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") : "";
    if (disk !== sql) { console.error("schema-patch-lancamento-0512.sql is OUT OF DATE — run gerar-patch.js"); process.exit(1); }
    console.log("schema-patch-lancamento-0512.sql is up to date.");
  } else {
    fs.writeFileSync(OUT, sql);
    console.log(`wrote ${path.relative(ROOT, OUT)} (${sql.length} bytes)`);
  }
}
