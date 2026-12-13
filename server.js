// Zero-dependency server:  node server.js   (or: npm start)
//   PORT=3000  SHEET_ID=...  SHEET_GID=...  OFFLINE=1  node server.js
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildQuestions } from './lib/parse.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 3000;
const SHEET_ID = process.env.SHEET_ID || '1KWdg_yIMp46XJD22jHwHNGvJXleG8KOgGDrFJazYbYw';
const SHEET_GID = process.env.SHEET_GID; // optional; default = first tab
const OFFLINE = process.env.OFFLINE === '1';
const CACHE_TTL_MS = 60_000;

const sheetUrl = () =>
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv` + (SHEET_GID ? `&gid=${SHEET_GID}` : '');

let memo = null; // { at, payload }

async function fetchLive() {
  const res = await fetch(sheetUrl(), { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  const looksLikeHtml = /^\s*</.test(text);
  if (!res.ok || looksLikeHtml) {
    throw new Error(
      `Google returned ${res.status}${looksLikeHtml ? ' (a login/HTML page, is the sheet shared as "Anyone with the link can view"?)' : ''}`,
    );
  }
  return text;
}

async function loadCsv(force) {
  const errors = [];
  if (!OFFLINE) {
    try {
      const text = await fetchLive();
      await mkdir(DATA, { recursive: true });
      await writeFile(path.join(DATA, 'cache.csv'), text);
      return { source: 'live', text, errors };
    } catch (e) { errors.push(`Live fetch failed: ${e.message}${e.cause?.code ? " (" + e.cause.code + ")" : ""}`); }
  }
  const cache = path.join(DATA, 'cache.csv');
  if (existsSync(cache)) return { source: 'cache', text: await readFile(cache, 'utf8'), errors };
  return { source: 'fallback', text: await readFile(path.join(DATA, 'fallback.csv'), 'utf8'), errors };
}

async function getQuestions(force) {
  if (!force && memo && Date.now() - memo.at < CACHE_TTL_MS) return memo.payload;
  const { source, text, errors } = await loadCsv(force);
  const { questions, stats } = buildQuestions(text);
  const payload = { source, errors, fetchedAt: new Date().toISOString(), sheetUrl: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`, stats, questions };
  memo = { at: Date.now(), payload };
  return payload;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/questions') {
      const payload = await getQuestions(url.searchParams.has('refresh'));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(payload));
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') { res.writeHead(404); return res.end('Not found'); }
    console.error(e);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: String(e.message || e) }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Question trainer running →  http://localhost:${PORT}\n  Sheet: ${sheetUrl()}${OFFLINE ? '   (OFFLINE mode)' : ''}\n`);
});
