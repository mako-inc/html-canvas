import { createServer } from 'node:http';
import { lstat, mkdir, readFile, readdir, readlink, realpath, stat, symlink, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { isAbsolute, join, resolve } from 'node:path';
import { createBoard, send, sendError, securityHeaders } from './server.mjs';
import { problem } from './review.mjs';
import { pickText } from './hub-text.mjs';
import { messageLanguage, t } from './i18n.mjs';

const messageText = key => t(messageLanguage(), key);

// A board name is one path segment that is safe in a URL path and a file name.
export const validName = name => typeof name === 'string' && name.length <= 100 &&
  /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name);

export const boardPath = name => '/b/' + encodeURIComponent(name) + '/';

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/* ------------------------------ registration ------------------------------ */

export async function addBoard(root, name, folder, { force = false } = {}) {
  if (!validName(name)) throw problem(400, 'Board names use letters, digits, ".", "_" and "-", and start with a letter or digit.');
  const target = resolve(folder);
  const info = await stat(target).catch(() => null);
  if (!info?.isDirectory()) throw problem(400, 'Not a folder: ' + target);
  await mkdir(root, { recursive: true });
  const link = join(root, name);
  const existing = await lstat(link).catch(() => null);
  if (existing) {
    if (!existing.isSymbolicLink()) throw problem(409, link + ' exists and is not a link.');
    if (!force) {
      if (await readlink(link) === target) return { name, target, link };
      throw problem(409, name + ' is already registered. Use --force to point it at ' + target);
    }
    await unlink(link);
  }
  await symlink(target, link, 'dir');
  return { name, target, link };
}

export async function removeBoard(root, name) {
  if (!validName(name)) throw problem(400, 'Unknown board ' + name);
  const link = join(root, name);
  const existing = await lstat(link).catch(() => null);
  if (!existing) throw problem(404, 'Unknown board ' + name);
  if (!existing.isSymbolicLink()) throw problem(409, link + ' is not a link; remove it by hand.');
  await unlink(link);
}

export async function listBoards(root) {
  let items;
  try { items = await readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const boards = [];
  for (const item of items) {
    if (!validName(item.name) || !(item.isSymbolicLink() || item.isDirectory())) continue;
    const link = join(root, item.name);
    let target = link;
    if (item.isSymbolicLink()) {
      target = await readlink(link);
      if (!isAbsolute(target)) target = resolve(root, target);
    }
    const real = await realpath(link).catch(() => null);
    const ok = real && (await stat(real).catch(() => null))?.isDirectory();
    boards.push({ name: item.name, target, missing: !ok });
  }
  return boards.sort((a, b) => a.name.localeCompare(b.name));
}

/* --------------------------------- server --------------------------------- */

// The board list on the left of a board exists only in the hub. Standalone
// servers and exported reviews never load these files.
const hubAssets = new Map([
  ['/hub/lnb.js', ['lnb.js', 'text/javascript']],
  ['/hub/lnb.css', ['lnb.css', 'text/css']],
]);

export function withSidebar(page) {
  return page.replace('</head>', () => '<link rel="stylesheet" href="/hub/lnb.css">\n' +
    '<script src="/hub/lnb.js" defer></script>\n</head>');
}

async function lastModified(realRoot, board) {
  const paths = [join(realRoot, '.html-canvas', 'state.json'), ...board.frames.map(f => join(realRoot, f.id))];
  let latest = 0;
  for (const path of paths) {
    const info = await lstat(path).catch(() => null);
    if (info && info.mtimeMs > latest) latest = info.mtimeMs;
  }
  return latest ? new Date(latest).toISOString() : null;
}

// When a prototype file was last added or changed. Decisions and notes the
// reviewer saves live in state.json and do not count. A file that appears
// after the hub first listed the board counts from when the hub saw it, so a
// copy that kept an old modification time is still new.
async function lastChanged(realRoot, board, seen) {
  const now = Date.now();
  let latest = 0;
  for (const frame of board.frames) {
    const info = await lstat(join(realRoot, frame.id)).catch(() => null);
    if (!seen.ids.has(frame.id)) seen.ids.set(frame.id, seen.primed ? now : 0);
    latest = Math.max(latest, info?.mtimeMs || 0, seen.ids.get(frame.id));
  }
  seen.primed = true;
  return latest ? new Date(latest).toISOString() : null;
}

export function summarize(board) {
  let decisions = 0, adopted = 0, notes = 0;
  for (const frame of board.frames) {
    if (frame.status === 'adopt' || frame.status === 'reject') decisions++;
    if (frame.status === 'adopt') adopted++;
    notes += frame.notes?.length || 0;
  }
  return { frames: board.frames.length, decisions, adopted, notes };
}

function hubPage(boards, text) {
  const time = new Intl.DateTimeFormat(text.lang, { dateStyle: 'medium', timeStyle: 'short' });
  const rows = boards.map(b => {
    const name = escape(b.name);
    if (b.missing || b.error) {
      const label = b.missing ? text.missing : text.error;
      const hint = b.missing ? text.missingHint : b.error;
      return `<tr class="off"><td>${name}</td><td colspan="4"><span class="tag" title="${escape(hint)}">${escape(label)}</span> <small>${escape(hint)}</small></td></tr>`;
    }
    const when = b.updated ? `<time datetime="${b.updated}">${escape(time.format(new Date(b.updated)))}</time>` : '—';
    const changed = b.changed ? ` data-changed="${escape(b.changed)}"` : '';
    return `<tr data-board="${name}"${changed}><td><span class="unread" title="${escape(text.unread)}" hidden></span>` +
      `<a href="${escape(boardPath(b.name))}">${name}</a></td><td>${when}</td>` +
      `<td class="n">${b.frames}</td><td class="n">${b.decisions}</td><td class="n">${b.notes}</td></tr>`;
  }).join('\n');
  const body = boards.length
    ? `<table><thead><tr><th>${escape(text.name)}</th><th>${escape(text.updated)}</th><th class="n">${escape(text.frames)}</th>` +
      `<th class="n">${escape(text.decisions)}</th><th class="n">${escape(text.notes)}</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p class="empty">${escape(text.empty)}</p>`;
  return `<!doctype html>
<html lang="${text.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(text.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f6f6f4;--fg:#1d1d1f;--muted:#6e6e73;--line:#e3e3e0;--card:#fff;--accent:#0a66d8}
@media (prefers-color-scheme:dark){:root{--bg:#161617;--fg:#f2f2f2;--muted:#9a9aa0;--line:#2e2e31;--card:#1f1f21;--accent:#5aa2ff}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Segoe UI",sans-serif}
main{max-width:880px;margin:0 auto;padding:32px 16px}
h1{font-size:22px;margin:0 0 20px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{padding:12px 14px;text-align:left;border-bottom:1px solid var(--line)}
th{font-size:12px;font-weight:600;color:var(--muted)}
tr:last-child td{border-bottom:0}
.n{text-align:right;font-variant-numeric:tabular-nums}
a{color:var(--accent);font-weight:600;text-decoration:none}a:hover{text-decoration:underline}
.off td{color:var(--muted)}
.unread{display:inline-block;width:8px;height:8px;margin:0 8px 1px -2px;border-radius:50%;background:#2f6fec;vertical-align:middle}.unread[hidden]{display:none}
.tag{display:inline-block;padding:1px 8px;border-radius:99px;background:#d93025;color:#fff;font-size:12px;font-weight:600}
small{color:var(--muted)}
.empty{color:var(--muted)}
@media (max-width:560px){th:nth-child(2),td:nth-child(2){display:none}}
</style></head>
<body><script src="/hub/lnb.js" defer></script><script>try{var l=localStorage.getItem('html-canvas.lang');if(/^(ko|en|zh-CN)$/.test(l)&&l!==document.documentElement.lang&&!/[?&]lang=/.test(location.search))location.replace('?lang='+l)}catch(e){}</script><main><h1>${escape(text.title)}</h1>
${body}
</main></body></html>
`;
}

function missingPage(text) {
  return `<!doctype html><html lang="${text.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escape(text.notFound)}</title></head><body style="font-family:sans-serif;padding:32px">` +
    `<p>${escape(text.notFound)}</p><p><a href="/">${escape(text.back)}</a></p></body></html>`;
}

// Serve every board linked from `root` under /b/<name>/ and a list at /.
// Only 127.0.0.1 is bound; a tunnel in front of it supplies other host names.
// lang sets the hub page and the viewer default; feedbackLang sets feedback.md.
export async function startHub({ root, port = 8792, allowHosts = [], lang, feedbackLang = lang }) {
  await mkdir(root, { recursive: true });
  const boards = new Map(); // name -> { realRoot, board | promise }
  const hosts = new Set();
  const origins = new Set();
  let url;

  async function open(name) {
    if (!validName(name)) return null;
    const link = join(root, name);
    const info = await lstat(link).catch(() => null);
    if (!info || !(info.isSymbolicLink() || info.isDirectory())) return drop(name);
    const real = await realpath(link).catch(() => null);
    if (!real || !(await stat(real).catch(() => null))?.isDirectory()) return drop(name);
    let entry = boards.get(name);
    if (entry && entry.realRoot !== real) { drop(name); entry = null; }
    if (!entry) {
      entry = { realRoot: real, seen: { ids: new Map(), primed: false }, ready: createBoard(real, { watchIdle: false, lang, feedbackLang, decorate: withSidebar }) };
      boards.set(name, entry);
      entry.ready.catch(() => { if (boards.get(name) === entry) boards.delete(name); });
    }
    return entry.ready;
  }

  function drop(name) {
    const entry = boards.get(name);
    if (entry) {
      boards.delete(name);
      entry.ready.then(board => board.close(), () => {});
    }
    return null;
  }

  async function describe() {
    const list = await listBoards(root);
    const known = new Set(list.map(b => b.name));
    for (const name of boards.keys()) if (!known.has(name)) drop(name);
    return Promise.all(list.map(async item => {
      const base = { name: item.name, path: boardPath(item.name), missing: item.missing };
      if (item.missing) { drop(item.name); return base; }
      try {
        const board = await open(item.name);
        if (!board) return { ...base, missing: true };
        const current = await board.refresh();
        return {
          ...base, updated: await lastModified(board.realRoot, current),
          changed: await lastChanged(board.realRoot, current, boards.get(item.name).seen), ...summarize(current),
        };
      } catch (err) {
        return { ...base, error: err.status ? err.message : messageText('hub.readError') };
      }
    }));
  }

  function allowed(headers, route, method) {
    const host = String(headers.host || '').toLowerCase();
    if (!hosts.has(host)) return false;
    if (headers.origin !== undefined && !origins.has(headers.origin.toLowerCase())) return false;
    // Top-level navigations may arrive from a login page on another site.
    const page = method === 'GET' && (route === '/' || /^\/b\/[^/]+\/?$/.test(route));
    return headers['sec-fetch-site'] !== 'cross-site' || page;
  }

  async function handle(req, res) {
    securityHeaders(res);
    const { method, headers } = req;
    const route = req.url.split('?')[0];
    const text = () => pickText({ query: new URLSearchParams(req.url.split('?')[1] || '').get('lang'), lang, acceptLanguage: headers['accept-language'] });
    if (!allowed(headers, route, method)) throw problem(403, 'Host not allowed');
    if (route === '/' || route === '/api/boards') {
      if (method !== 'GET' && method !== 'HEAD') throw problem(405, 'Unsupported method');
      const list = await describe();
      if (route === '/api/boards') return send(res, 200, list);
      return send(res, 200, hubPage(list, text()), 'text/html');
    }
    if (route === '/favicon.ico') return res.writeHead(204).end();
    if (hubAssets.has(route) && (method === 'GET' || method === 'HEAD')) {
      const [file, type] = hubAssets.get(route);
      return send(res, 200, await readFile(new URL('../web/' + file, import.meta.url)), type);
    }
    const match = route.match(/^\/b\/([^/]+)(\/.*)?$/);
    if (!match) throw problem(404, 'Not found');
    let name;
    try { name = decodeURIComponent(match[1]); } catch { throw problem(404, 'Not found'); }
    const board = await open(name);
    if (!board) {
      if (match[2] === undefined || match[2] === '/') {
        return send(res, 404, missingPage(text()), 'text/html');
      }
      throw problem(404, 'Unknown board');
    }
    // Relative asset and API paths in the viewer need the trailing slash.
    if (match[2] === undefined) {
      res.writeHead(308, { Location: boardPath(name) });
      return res.end();
    }
    return board.handle(req, res, match[2]);
  }

  const server = createServer((req, res) => handle(req, res).catch(err => sendError(res, err)));
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const actual = server.address().port;
  url = 'http://127.0.0.1:' + actual;
  for (const host of ['127.0.0.1:' + actual, 'localhost:' + actual]) {
    hosts.add(host);
    origins.add('http://' + host);
  }
  for (const raw of allowHosts) {
    const host = String(raw).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!host) continue;
    hosts.add(host);
    origins.add('https://' + host);
    origins.add('http://' + host);
  }

  async function close() {
    for (const name of [...boards.keys()]) drop(name);
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
  return { url, close };
}
