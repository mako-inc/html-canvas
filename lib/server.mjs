import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createStore, maxImport, maxState } from './store.mjs';
import { buildPortable, withLang } from './portable.mjs';
import { problem } from './review.mjs';
import { messageLanguage, t } from './i18n.mjs';

const runtimeDir = () => process.env.HTML_CANVAS_RUNTIME_DIR || join(tmpdir(), 'html-canvas-servers');
const registryPath = realRoot => join(runtimeDir(), createHash('sha256').update(realRoot).digest('hex') + '.json');

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function writeRegistry(path, entry) {
  await mkdir(runtimeDir(), { recursive: true, mode: 0o700 });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(entry) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function removeRegistry(path, expectedUrl) {
  try {
    const entry = JSON.parse(await readFile(path, 'utf8'));
    if (entry?.pid === process.pid && entry.url === expectedUrl) {
      await rm(path, { force: true });
    }
  } catch {}
}

export async function findRunningServer(root) {
  let realRoot;
  try { realRoot = await realpath(root); }
  catch { return null; }
  const path = registryPath(realRoot);
  let entry;
  try { entry = JSON.parse(await readFile(path, 'utf8')); }
  catch { return null; }
  const valid = typeof entry?.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(entry.url)
    && entry.root === realRoot && Number.isInteger(entry.pid) && entry.pid > 0;
  if (!valid || !isProcessAlive(entry.pid)) {
    await rm(path, { force: true }).catch(() => {});
    return null;
  }
  try {
    const res = await fetch(entry.url + '/api/board', { signal: AbortSignal.timeout(800) });
    if (res.status === 200) {
      const board = await res.json();
      if (board && typeof board === 'object' && typeof board.revision === 'string' && Array.isArray(board.frames)) {
        return entry;
      }
    } else {
      await res.body?.cancel?.();
    }
  } catch {}
  await rm(path, { force: true }).catch(() => {});
  return null;
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/i18n.js', ['i18n.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);

// The viewer page with the board's JSON in a data block (not run as script).
// The viewer reads it instead of asking api/board; without it, it asks.
const runtimeTag = '<script src="i18n.js"></script>';
export function withBoard(page, board) {
  if (!board) return page;
  const json = JSON.stringify(board).replace(/</g, '\\u003c');
  return page.replace(runtimeTag, () => '<script type="application/json" id="board-data">' + json + '</script>\n' + runtimeTag);
}

export function send(res, code, content, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' });
  res.end(type === 'application/json' ? JSON.stringify(content) : content);
}

export async function readJSON(req, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw problem(415, 'Expected application/json');
  }
  const chunks = [];
  let bytes = 0;
  if (Number(req.headers['content-length']) > limit) throw problem(413, 'Request too large');
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) { req.resume(); throw problem(413, 'Request too large'); }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw problem(400, 'Invalid JSON'); }
}

export function securityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
}

// Review errors carry a code from web/i18n.js so each viewer can translate them.
export function sendError(res, err) {
  if (res.headersSent) return res.destroy();
  if (!err.status) console.error('HTML Canvas:', err.message);
  const body = err.status ? { error: err.message, code: err.code, params: err.params }
    : { error: t(messageLanguage(), 'error.io'), code: 'error.io' };
  send(res, err.status ?? 500, body);
}

// One board folder: the viewer assets and the JSON API, without host checks.
// `route` is the path relative to where the board is mounted ("/", "/api/board", ...).
// lang is the viewer's default before the reviewer picks one. feedbackLang
// sets .html-canvas/feedback.md and falls back to lang.
// decorate rewrites the viewer page (the hub adds its board list).
export async function createBoard(realRoot, { watchIdle = true, lang, feedbackLang = lang, decorate = page => page } = {}) {
  const store = createStore(realRoot, { lang: feedbackLang });
  const clients = new Set();
  let revision = (await store.refresh()).revision;

  function announce(board) {
    if (revision !== board.revision) {
      revision = board.revision;
      for (const client of clients) client.write('data: ' + revision + '\n\n');
    }
    return board;
  }

  async function handle(req, res, route) {
    const { method, headers } = req;
    if (method === 'GET' || method === 'HEAD') {
      if (assets.has(route)) {
        const [file, type] = assets.get(route);
        const content = await readFile(new URL('../web/' + file, import.meta.url), route === '/' ? 'utf8' : undefined);
        if (route !== '/') return send(res, 200, content, type);
        // The board comes with the page, so its first paint already shows it.
        const board = await store.refresh().then(announce, () => null);
        return send(res, 200, decorate(withBoard(withLang(content, lang), board)), type);
      }
      if (route === '/favicon.ico') return res.writeHead(204).end();
      if (route === '/api/board') {
        const board = announce(await store.refresh());
        const tag = '"' + board.revision + '"';
        res.setHeader('ETag', tag);
        if (headers['if-none-match'] === tag) return res.writeHead(304).end();
        return send(res, 200, board);
      }
      if (route === '/api/events' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
        res.write('data: ' + revision + '\n\n');
        clients.add(res);
        res.on('close', () => clients.delete(res));
        return;
      }
      if (route === '/api/export') {
        const snapshot = await buildPortable(await store.read(), { lang });
        res.setHeader('Content-Disposition', 'attachment; filename="review.html"');
        return send(res, 200, snapshot, 'text/html');
      }
    } else if (method === 'POST') {
      if (route === '/api/update') {
        return send(res, 200, announce(await store.update(await readJSON(req, maxState))));
      }
      if (route === '/api/import') {
        const payload = await readJSON(req, maxImport);
        return send(res, 200, announce(await store.import(payload?.files)));
      }
    } else throw problem(405, 'Unsupported method');
    throw problem(404, 'Not found');
  }

  // Directory scans also see atomic editor saves and renames on every platform.
  // Avoid overlapping scans and avoid rereading unchanged HTML. A hub skips the
  // scan while nobody is watching; requests still refresh on demand.
  let busy = false, lastError = '';
  const timer = setInterval(async () => {
    if (busy || (!watchIdle && !clients.size)) return;
    busy = true;
    try {
      announce(await store.refresh());
      lastError = '';
    } catch (err) {
      if (lastError !== err.message) console.error('HTML Canvas:', err.message);
      lastError = err.message;
    } finally { busy = false; }
  }, 850);
  timer.unref?.();

  return {
    realRoot,
    handle,
    refresh: async () => announce(await store.refresh()),
    close() {
      clearInterval(timer);
      for (const client of clients) client.end();
    },
  };
}

export async function startServer({ root, port = 0, lang, feedbackLang = lang }) {
  await mkdir(root, { recursive: true });
  const realRoot = await realpath(root);
  const board = await createBoard(realRoot, { lang, feedbackLang });
  let url;

  async function handle(req, res) {
    securityHeaders(res);
    const { method, headers } = req;
    const route = req.url.split('?')[0];
    if ('http://' + headers.host !== url ||
        (headers.origin !== undefined && headers.origin !== url) ||
        (headers['sec-fetch-site'] === 'cross-site' && (route !== '/' || method !== 'GET'))) throw problem(403, 'Local access only');
    return board.handle(req, res, route);
  }

  const server = createServer((req, res) => handle(req, res).catch(err => sendError(res, err)));
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port;
  const regPath = registryPath(realRoot);
  try {
    await writeRegistry(regPath, { pid: process.pid, root: realRoot, url, startedAt: new Date().toISOString() });
  } catch {}

  async function close() {
    board.close();
    await new Promise(resolve => server.close(resolve));
    await removeRegistry(regPath, url);
  }
  return { url, close };
}
