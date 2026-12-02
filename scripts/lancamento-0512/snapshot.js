#!/usr/bin/env node
// READ-ONLY: saves the state fingerprint (every table the launch steps can touch) and the public
// offer of a database to a JSON file, and prints the offer. With two files, compares them.
//
//   node scripts/lancamento-0512/snapshot.js --db <url> --out <file.json> [--i-have-authorization]
//   node scripts/lancamento-0512/snapshot.js --comparar <a.json> <b.json>     exit 1 when they differ

"use strict";
const fs = require("fs");
const L = require("./lib");

async function main() {
  const i = process.argv.indexOf("--comparar");
  if (i !== -1) {
    const [a, b] = [process.argv[i + 1], process.argv[i + 2]].map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
    const f = L.compareFingerprints(a.fingerprint, b.fingerprint, "state");
    const o = L.compareOffers(a.offer, b.offer, "public offer");
    process.exit(f && o ? 0 : 1);
  }
  const args = L.parseArgs();
  const { url } = L.resolveMode({ ...args, flags: new Set([...args.flags, "verificar"]) }, { name: "snapshot" });
  const sql = L.connect(url);
  try {
    let out;
    await sql.begin("read only", async (tx) => { out = { fingerprint: await L.fingerprint(tx), offer: await L.publicOffer(tx) }; });
    if (args.values.out) fs.writeFileSync(args.values.out, JSON.stringify(L.stable(out), null, 1));
    L.printOffer(out.offer, `snapshot${args.values.out ? " → " + args.values.out : ""}`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
