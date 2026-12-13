#!/usr/bin/env node
'use strict';
/**
 * Isolated TEST storage for MedVoice audio uploads (Karina 2026-12-10, preview final checks item 1) and for the
 * MemoreCards images copied at publication (Karina 2026-12-12, preview Etapa 7).
 *
 * Stands in for the Bunny storage zone + CDN in the test environment, so the full upload path of the editor
 * (upload → draft → preview → cancel / publish → version restore) runs end to end without ever writing a file to the
 * production storage zone. It speaks the two calls the app makes:
 *   PUT  /<zone>/<path>   with header AccessKey  → stores the file (401 without the right key)  (= Bunny Storage API)
 *   GET  /<zone>/<path>                           → serves the file, with Range support            (= the CDN)
 * Like the CDN, it never lists a folder. Every request is logged (time, method, path, status) to the log file.
 *
 *   node scripts/armazenamento-teste-audio.js [--port 5480] [--dir <folder>] [--key <access key>]
 * Then start the test app with
 *   BUNNY_STORAGE_ENDPOINT=http://127.0.0.1:5480/teste  BUNNY_CDN_BASE=http://127.0.0.1:5480/teste
 *   BUNNY_STORAGE_PASSWORD=<the same key>
 * (process environment wins over the .env files, so production's values are never read for uploads).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const PORT = Number(arg('--port', '5480'));
const DIR = path.resolve(arg('--dir', path.join(__dirname, '..', 'parsed', 'armazenamento-teste-audio')));
const KEY = arg('--key', 'chave-de-teste-local');
const LOG = path.join(DIR, 'requests.log');
fs.mkdirSync(DIR, { recursive: true });

const TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', webm: 'audio/webm',
  // MemoreCards images (preview Etapa 7) and official-question images (importação I1)
  webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
};
const log = (req, status, extra = '') =>
  fs.appendFileSync(LOG, `${new Date().toISOString()} ${req.method} ${req.url} ${status}${extra ? ` ${extra}` : ''}\n`);

function target(url) {
  const rel = decodeURIComponent(url.split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(DIR, 'files', rel);
  if (!full.startsWith(path.join(DIR, 'files') + path.sep)) return null; // no ../ escape
  return full;
}

http.createServer((req, res) => {
  const file = target(req.url);
  if (!file) { res.writeHead(400).end(); log(req, 400); return; }
  if (req.method === 'PUT') {
    if (req.headers.accesskey !== KEY) { res.writeHead(401).end(); log(req, 401); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const out = fs.createWriteStream(file);
    req.pipe(out);
    out.on('finish', () => { res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"HttpCode":201,"Message":"File uploaded."}'); log(req, 201, `${fs.statSync(file).size}B`); });
    out.on('error', () => { res.writeHead(500).end(); log(req, 500); });
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); log(req, 404); return; }
    const size = fs.statSync(file).size;
    const type = TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') res.end(); else fs.createReadStream(file, { start, end }).pipe(res);
      log(req, 206);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': size });
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
    log(req, 200);
    return;
  }
  res.writeHead(405).end(); log(req, 405);
}).listen(PORT, '127.0.0.1', () => console.log(`test audio storage on http://127.0.0.1:${PORT} → ${DIR}`));
