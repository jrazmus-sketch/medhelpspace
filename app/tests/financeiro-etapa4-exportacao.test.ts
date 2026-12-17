import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import {
  CHECKLIST_NAME,
  GIB,
  MAX_VOLUME_BYTES,
  VolumeWriter,
  buildChecklist,
  fetchVerified,
  planVolumes,
  sha256Hex,
  volumeFileName,
  type Sink,
} from "@/lib/financeiro/export-zip";

// Financeiro v3 — Etapa 4 (Karina 2026-12-16), plan v3 items 12 and 12.1: the package is assembled in the browser,
// written as it is built, split into volumes, every original checked by SHA-256, expired links renewed, a file that
// still fails is listed and the package finished anyway.

function memory(): Sink & { bytes: () => Uint8Array; closed: boolean; aborted: boolean } {
  const parts: Uint8Array[] = [];
  const s = {
    closed: false,
    aborted: false,
    write: async (c: Uint8Array) => {
      parts.push(c);
    },
    close: async () => {
      s.closed = true;
    },
    abort: async () => {
      s.aborted = true;
    },
    bytes: () => {
      const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return out;
    },
  };
  return s;
}

const bytes = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);

test("Etapa 4: volumes respect the size limit, keep the order and never come out empty", () => {
  const items = [100, 200, 300, 400, 500].map((size, i) => ({ path: `f${i}.pdf`, size }));
  const v = planVolumes(items, 1200);
  assert.deepEqual(v.flat(), [0, 1, 2, 3, 4]);
  assert.ok(v.length > 1);
  for (const vol of v) assert.ok(vol.length > 0);
  assert.deepEqual(planVolumes(items, 100 * GIB), [[0, 1, 2, 3, 4]], "one volume when everything fits");
  assert.deepEqual(planVolumes([{ path: "big.pdf", size: 5000 }, { path: "a.pdf", size: 1 }], 1000), [[0], [1]], "an item above the limit gets its own volume");
  assert.deepEqual(planVolumes([], 1000), [[]]);
  assert.deepEqual(planVolumes(items, 100 * GIB, 2), [[0, 1], [2, 3], [4]], "entry limit");
});

test("Etapa 4: a volume never passes the no-ZIP64 limit, whatever is asked", () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ path: `f${i}.pdf`, size: GIB }));
  const v = planVolumes(items, 10 * GIB);
  assert.ok(MAX_VOLUME_BYTES < 4 * GIB);
  for (const vol of v) assert.ok(vol.length * GIB <= MAX_VOLUME_BYTES);
});

test("Etapa 4: volume names are numbered only when there is more than one", () => {
  assert.equal(volumeFileName("MedHelpSpace_Contabilidade_2027-01_v2.zip", 0, 1), "MedHelpSpace_Contabilidade_2027-01_v2.zip");
  assert.equal(volumeFileName("MedHelpSpace_Contabilidade_2027-01_v2.zip", 1, 3), "MedHelpSpace_Contabilidade_2027-01_v2_parte2-de-3.zip");
});

test("Etapa 4: the streamed ZIP opens and every original comes out byte for byte (accented folder names included)", async () => {
  const sink = memory();
  const w = new VolumeWriter(sink);
  const pdf = bytes(70_000, 7);
  const csv = new TextEncoder().encode("a;b\r\n1;2\r\n".repeat(500));
  await w.add("02 Despesas/Documentos/DES-2027-0001_DOC-1_v1_fatura.pdf", pdf);
  await w.add("06 Movimentações da sócia/Movimentações da sócia - Saldo atual.csv", csv);
  await w.add(CHECKLIST_NAME, buildChecklist([{ path: "x.pdf", volume: "p.zip", record: "DES-1", sha256: "ab", size: 1, status: "Incluído" }]));
  await w.finish();
  assert.equal(sink.closed, true);
  const out = unzipSync(sink.bytes());
  assert.deepEqual(out["02 Despesas/Documentos/DES-2027-0001_DOC-1_v1_fatura.pdf"], pdf);
  assert.deepEqual(out["06 Movimentações da sócia/Movimentações da sócia - Saldo atual.csv"], csv);
  assert.deepEqual([...out[CHECKLIST_NAME].slice(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM, so Excel in Brazil reads the accents");
  const checklist = strFromU8(out[CHECKLIST_NAME]).replace(/^\uFEFF/, "");
  assert.match(checklist, /^Arquivo;Volume;Identificação;Impressão digital \(SHA-256\);Tamanho \(bytes\);Situação/);
  assert.equal(w.entries, 3);
  assert.equal(w.bytes, sink.bytes().length);
});

test("Etapa 4: a write error stops the volume and is reported", async () => {
  const sink = memory();
  sink.write = async () => {
    throw new Error("disco cheio");
  };
  const w = new VolumeWriter(sink);
  await assert.rejects(w.add("a.pdf", bytes(10)), /disco cheio/);
  await w.abort();
  assert.equal(sink.aborted, true);
});

const okResponse = (data: Uint8Array) => ({ ok: true, status: 200, arrayBuffer: async () => data.slice().buffer }) as unknown as Response;
const statusResponse = (status: number) => ({ ok: false, status, arrayBuffer: async () => new ArrayBuffer(0) }) as unknown as Response;

test("Etapa 4: an expired link (403) is renewed and the file is checked by SHA-256", async () => {
  const data = bytes(5000);
  const sha = await sha256Hex(data);
  let links = 0;
  const responses = [statusResponse(403), okResponse(data)];
  const r = await fetchVerified(sha, {
    getUrl: async () => `https://x/${++links}`,
    fetchFn: (async () => responses.shift()!) as typeof fetch,
    sleep: async () => {},
  });
  assert.equal(r.ok, true);
  assert.equal(links, 2, "a new link for the second attempt");
});

test("Etapa 4: a file whose fingerprint does not match is never accepted", async () => {
  const r = await fetchVerified("0".repeat(64), {
    getUrl: async () => "https://x",
    fetchFn: (async () => okResponse(bytes(10))) as typeof fetch,
    sleep: async () => {},
  });
  assert.deepEqual(r, { ok: false, reason: "hash" });
});

test("Etapa 4: network failures are retried 4 times, then reported (the package goes on)", async () => {
  let calls = 0;
  const waits: number[] = [];
  const r = await fetchVerified("x", {
    getUrl: async () => "https://x",
    fetchFn: (async () => {
      calls++;
      throw new TypeError("Failed to fetch");
    }) as typeof fetch,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(r, { ok: false, reason: "download" });
  assert.equal(calls, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test("Etapa 4: a refused link is reported as such; a stop request ends at once", async () => {
  assert.deepEqual(await fetchVerified("x", { getUrl: async () => null, sleep: async () => {} }), { ok: false, reason: "link" });
  const c = new AbortController();
  c.abort();
  assert.deepEqual(await fetchVerified("x", { getUrl: async () => "https://x", signal: c.signal }), { ok: false, reason: "cancelled" });
});

const client = readFileSync(path.join(process.cwd(), "src", "app", "admin", "financeiro", "exportar", "exportar-client.tsx"), "utf8");
const action = readFileSync(path.join(process.cwd(), "src", "actions", "financeiro-exportacao.ts"), "utf8");
const page = readFileSync(path.join(process.cwd(), "src", "app", "admin", "financeiro", "exportar", "page.tsx"), "utf8");

test("Etapa 4: the page checks the Financeiro role on the server", () => {
  assert.match(page, /const ctx = await getFinanceCtx\(\);\s*if \(!ctx\) redirect\("\/admin"\);/);
});

test("Etapa 4: every original gets its own fresh link through the package (only files of that package are served)", () => {
  assert.match(client, /exportFileUrl\(pkg\.packageId, it\.versionId\)/);
  assert.match(action, /if \(!v \|\| !Object\.values\(files\)\.includes\(v\.sha256 as string\)\) return fail\("not_found"\);/);
  assert.match(action, /if \(!pkg \|\| pkg\.status !== "preparado"\) return fail\("not_found"\);/);
});

test("Etapa 4: the folder is asked for before anything else is awaited, and the checklist goes in the last volume", () => {
  const gen = client.slice(client.indexOf("async function generate()"));
  assert.ok(gen.indexOf("pickFolder()") < gen.indexOf("exportFileUrl"));
  assert.match(gen, /if \(v === plan\.length - 1\) await writer\.add\(CHECKLIST_NAME, buildChecklist\(rows\)\);/);
});

test("Etapa 4: failed files are downloaded individually through the audited document route, with a plain <a>", () => {
  assert.match(client, /<a href=\{`\/api\/admin\/financeiro\/documentos\/\$\{f\.versionId\}\?modo=baixar`\}/);
});
