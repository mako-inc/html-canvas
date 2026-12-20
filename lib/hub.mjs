import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { lstat, mkdir, readFile, readdir, readlink, realpath, stat, symlink, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { isAbsolute, join, resolve } from 'node:path';
import { createBoard, readJSON, send, sendError, securityHeaders } from './server.mjs';
import { feedback, problem } from './review.mjs';
import { boardSettings, boardTitle, changesSince, deliver, describeWebhook, newFeedback, noteUpdated, parseItem, readConfig,
  readSeen, readSent, readTrail, readWebhook, reportStatus, snapshot, startSend, statusToken, updateSettings,
  updateTrail, writeSeen, writeSent, writeWebhook } from './notify.mjs';
import { pickText } from './hub-text.mjs';
import { messageLanguage, t } from './i18n.mjs';

const messageText = key => t(messageLanguage(), key);

// A board name is one path segment that is safe in a URL path and a file name.
export const validName = name => typeof name === 'string' && name.length <= 100 &&
  /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name);

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export const boardPath = name => '/b/' + encodeURIComponent(name) + '/';

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/* ------------------------------ registration ------------------------------ */

// item is the Orca item a board belongs to, kept in <root>/.hub.json.
export async function addBoard(root, name, folder, { force = false, item } = {}) {
  if (!validName(name)) throw problem(400, 'Board names use letters, digits, ".", "_" and "-", and start with a letter or digit.');
  if (item != null) item = parseItem(item);
  const linked = await linkFolder(root, name, folder, force);
  const settings = item != null ? await updateSettings(root, name, item) : boardSettings(await readConfig(root), name);
  return { ...linked, ...settings };
}

// Change a registered board's Orca item; null clears it.
export async function setBoard(root, name, { item } = {}) {
  if (!validName(name) || !(await lstat(join(root, name)).catch(() => null))) throw problem(404, 'Unknown board ' + name);
  if (item === undefined) throw problem(400, 'Nothing to change. Use --item N or --no-item.');
  return { name, ...await updateSettings(root, name, item === null ? null : parseItem(item)) };
}

async function linkFolder(root, name, folder, force) {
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
  await updateSettings(root, name, null);
  await writeSent(root, name, null);
  await writeSeen(root, { [name]: null });
  await updateTrail(root, name, () => null);
}

export async function listBoards(root) {
  let items;
  try { items = await readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const config = await readConfig(root);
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
    boards.push({ name: item.name, target, missing: !ok, ...boardSettings(config, item.name) });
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
async function frameTimes(realRoot, board, known) {
  const now = Date.now();
  const times = new Map();
  for (const frame of board.frames) {
    const info = await lstat(join(realRoot, frame.id)).catch(() => null);
    if (!known.ids.has(frame.id)) known.ids.set(frame.id, known.primed ? now : 0);
    times.set(frame.id, Math.max(info?.mtimeMs || 0, known.ids.get(frame.id)));
  }
  known.primed = true;
  return times;
}

async function lastChanged(realRoot, board, known) {
  const latest = Math.max(0, ...(await frameTimes(realRoot, board, known)).values());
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

// The settings panel writes the webhook URL but never gets it back: the page
// only knows whether one is set and its last four characters.
function settingsPanel(text, webhook) {
  const state = webhook.set ? text.webhookSet.replace('{last4}', webhook.last4) : text.webhookUnset;
  return `<section id="settings" hidden>
<form id="webhook-form" autocomplete="off">
<label for="webhook">${escape(text.webhook)}</label>
<div class="row"><input id="webhook" name="webhook" type="text" inputmode="url" spellcheck="false" placeholder="https://…" required>
<button type="submit">${escape(text.save)}</button>
<button type="button" id="webhook-clear"${webhook.set ? '' : ' hidden'}>${escape(text.clear)}</button></div>
<p id="webhook-state" class="${webhook.set ? 'on' : ''}" role="status">${escape(state)}</p>
</form></section>
<script>(function(){
var T=${JSON.stringify({ set: text.webhookSet, unset: text.webhookUnset, saved: text.saved, cleared: text.cleared, failed: text.saveFailed }).replace(/</g, '\\u003c')};
var $=function(id){return document.getElementById(id)};
$('settings-toggle').onclick=function(){var p=$('settings');p.hidden=!p.hidden;this.setAttribute('aria-expanded',String(!p.hidden));if(!p.hidden)$('webhook').focus()};
function show(w,done){$('webhook-state').textContent=done+' · '+(w.set?T.set.replace('{last4}',w.last4):T.unset);$('webhook-state').className=w.set?'on':'';$('webhook-clear').hidden=!w.set}
function save(value,done){return fetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({webhook:value})})
.then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||r.status);return j})})
.then(function(j){$('webhook').value='';show(j.webhook,done)},function(e){$('webhook-state').textContent=T.failed.replace('{message}',e.message);$('webhook-state').className='err'})}
$('webhook-form').onsubmit=function(e){e.preventDefault();save($('webhook').value,T.saved)};
$('webhook-clear').onclick=function(){save(null,T.cleared)};
})()</script>`;
}

function hubPage(boards, text, webhook = { set: false }) {
  const time = new Intl.DateTimeFormat(text.lang, { dateStyle: 'medium', timeStyle: 'short' });
  const rows = boards.map(b => {
    const name = escape(b.name);
    if (b.missing || b.error) {
      const label = b.missing ? text.missing : text.error;
      const hint = b.missing ? text.missingHint : b.error;
      return `<tr class="off"><td>${name}</td><td colspan="4"><span class="tag" title="${escape(hint)}">${escape(label)}</span> <small>${escape(hint)}</small></td></tr>`;
    }
    const when = b.modified ? `<time datetime="${b.modified}">${escape(time.format(new Date(b.modified)))}</time>` : '—';
    const changed = b.changed ? ` data-changed="${escape(b.changed)}"` : '';
    return `<tr data-board="${name}"${changed}><td><span class="unread" title="${escape(text.unread)}"${b.unread ? '' : ' hidden'}></span>` +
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
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 20px}header h1{margin:0}
#settings-toggle{border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:8px;height:34px;padding:0 12px;font:inherit;font-size:13px;cursor:pointer}
#settings{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin:0 0 20px}
#settings label{display:block;font-size:13px;font-weight:600;margin-bottom:8px}
#settings .row{display:flex;gap:8px}#settings input{flex:1;min-width:0;height:34px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit;font-size:13px}
#settings button{height:34px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);font:inherit;font-size:13px;cursor:pointer}
#settings button[type=submit]{background:var(--accent);border-color:var(--accent);color:#fff}
#webhook-state{margin:8px 0 0;font-size:12px;color:var(--muted)}#webhook-state.on{color:#1e8e3e}#webhook-state.err{color:#d93025}
.empty{color:var(--muted)}
@media (max-width:560px){th:nth-child(2),td:nth-child(2){display:none}}
</style></head>
<body><script src="/hub/lnb.js" defer></script><script>try{var l=localStorage.getItem('html-canvas.lang');if(/^(ko|en|zh-CN)$/.test(l)&&l!==document.documentElement.lang&&!/[?&]lang=/.test(location.search))location.replace('?lang='+l)}catch(e){}</script><main><header><h1>${escape(text.title)}</h1><button type="button" id="settings-toggle" aria-expanded="false" aria-controls="settings">⚙ ${escape(text.settings)}</button></header>
${settingsPanel(text, webhook)}
${body}
</main></body></html>
`;
}

// Embedded in another app (?embed=1), the page has no link back to the hub list.
function missingPage(text, embed = false) {
  return `<!doctype html><html lang="${text.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escape(text.notFound)}</title></head><body style="font-family:sans-serif;padding:32px">` +
    `<p>${escape(text.notFound)}</p>${embed ? '' : `<p><a href="/">${escape(text.back)}</a></p>`}</body></html>`;
}

// Serve every board linked from `root` under /b/<name>/ and a list at /.
// Only 127.0.0.1 is bound; a tunnel in front of it supplies other host names.
// lang sets the hub page and the viewer default; feedbackLang sets feedback.md.
// cooldown and webhookTimeout (ms) control "Send to agent"; see sendToAgent below.
export async function startHub({ root, port = 8792, allowHosts = [], lang, feedbackLang = lang,
  cooldown = 10000, webhookTimeout = 10000 }) {
  await mkdir(root, { recursive: true });
  const boards = new Map(); // name -> { realRoot, board | promise }
  const hosts = new Set();
  const local = new Set(); // 127.0.0.1:<port> and localhost:<port>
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
      entry = { realRoot: real, known: { ids: new Map(), primed: false }, ready: createBoard(real, { watchIdle: false, lang, feedbackLang, decorate: withSidebar }) };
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

  const hubBase = config => String(config.url || process.env.HTML_CANVAS_HUB_URL || url).replace(/\/+$/, '');

  // When the prototype files of one board last changed (see lastChanged).
  async function changedAt(name, board) {
    return lastChanged(board.realRoot, await board.refresh(), boards.get(name).known);
  }

  // One entry per board. updated (= changed) counts prototype files only, so
  // the owner's own decisions and notes never make a board unread; modified
  // also counts them. unread: updated is later than seenAt, or never seen.
  async function describe() {
    const list = await listBoards(root);
    const names = new Set(list.map(b => b.name));
    for (const name of boards.keys()) if (!names.has(name)) drop(name);
    const [config, seen] = await Promise.all([readConfig(root), readSeen(root)]);
    const base = hubBase(config);
    return Promise.all(list.map(async item => {
      const seenAt = seen[item.name] ?? null;
      const entry = {
        name: item.name, title: boardTitle(config, item.name), path: boardPath(item.name),
        url: base + boardPath(item.name), item: item.item, missing: item.missing,
        updated: null, seenAt, unread: false,
      };
      if (item.missing) { drop(item.name); return entry; }
      try {
        const board = await open(item.name);
        if (!board) return { ...entry, missing: true };
        const current = await board.refresh();
        const changed = await lastChanged(board.realRoot, current, boards.get(item.name).known);
        return {
          ...entry, updated: changed, changed, modified: await lastModified(board.realRoot, current),
          unread: !!changed && (!seenAt || changed > seenAt), ...summarize(current),
        };
      } catch (err) {
        return { ...entry, error: err.status ? err.message : messageText('hub.readError') };
      }
    }));
  }

  // GET /api/boards answers 304 when nothing in the list changed: by ETag
  // (If-None-Match), or by ?since=<ISO> against the time the hub first saw
  // the current list (sent back as X-Boards-Changed).
  let listTag = null, listChangedAt = null;
  async function boardList() {
    const list = await describe();
    const body = JSON.stringify(list);
    const tag = '"' + createHash('sha256').update(body).digest('base64url').slice(0, 27) + '"';
    if (tag !== listTag) {
      // Strictly later than the last stamp, so ?since= never hides a change.
      const last = listChangedAt ? Date.parse(listChangedAt) : 0;
      listTag = tag;
      listChangedAt = new Date(Math.max(Date.now(), last + 1)).toISOString();
    }
    return { list, body, tag, changedAt: listChangedAt };
  }

  // Writes to .hub-seen.json run one at a time.
  let seenQueue = Promise.resolve();
  const updateSeen = (changes, options) => {
    const run = seenQueue.then(() => writeSeen(root, changes, options));
    seenQueue = run.catch(() => {});
    return run;
  };

  // Opening a board marks it read. The time is never earlier than the last
  // change, so a file stamped slightly ahead still counts as read.
  async function markSeen(name, board) {
    const updated = await changedAt(name, board);
    const now = new Date().toISOString();
    const at = updated && updated > now ? updated : now;
    const seen = await updateSeen({ [name]: at });
    return { name, seenAt: seen[name] ?? at, updated, unread: false };
  }

  // One-time import from a browser that tracked seen boards on its own:
  // { boards: { name: ISO } } fills only boards the hub has no time for.
  async function importSeen(body) {
    const given = body && typeof body === 'object' && body.boards;
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw problem(400, 'Expected {"boards": {"<name>": "<ISO time>"}}');
    const names = new Set((await listBoards(root)).map(b => b.name));
    const changes = {};
    for (const [name, at] of Object.entries(given)) {
      if (names.has(name) && typeof at === 'string' && Number.isFinite(Date.parse(at))) changes[name] = at;
    }
    const seen = await updateSeen(changes, { fill: true });
    return { seen: Object.fromEntries([...names].filter(n => n in seen).map(n => [n, seen[n]])) };
  }

  /* ----------------------------- send to agent ----------------------------- */

  const sending = new Map(); // name -> { busy, last }

  // The trail of the latest sends (see notify.mjs). Prototype files that
  // changed after the latest send become its "updated" step here, so a
  // board that was closed while a worker uploaded still shows it later.
  async function agentTrail(name, board, current) {
    let sends = await readTrail(root, name);
    const latest = sends[0];
    if (!latest) return sends;
    const since = Date.parse(latest.at);
    const times = await frameTimes(board.realRoot, current, boards.get(name).known);
    const fresh = [...times].filter(([, ms]) => ms > since);
    if (!fresh.length) return sends;
    const at = new Date(Math.max(...fresh.map(([, ms]) => ms))).toISOString();
    const step = latest.steps.find(s => s.state === 'updated');
    if (!step || at > step.at || fresh.some(([id]) => !step.frames?.includes(id))) {
      sends = await noteUpdated(root, name, latest.at, fresh.map(([id]) => id), at);
    }
    return sends;
  }

  async function agentStatus(name, board) {
    const settings = boardSettings(await readConfig(root), name);
    const sent = await readSent(root, name);
    const current = await board.refresh();
    const pending = changesSince(current, sent).length;
    return { ...settings, pending, sentAt: sent?.at ?? null, trail: await agentTrail(name, board, current) };
  }

  // An agent's report from this computer: POST /b/<name>/api/agent/status
  // with "Authorization: Bearer <statusToken from .hub-secrets.json>". Never
  // through the tunnel: requests that carry proxy headers are refused.
  async function statusReport(req, name) {
    const { headers } = req;
    const host = String(headers.host || '').toLowerCase();
    const proxied = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'forwarded', 'cf-access-jwt-assertion'].some(h => h in headers);
    if (proxied || !local.has(host)) throw problem(403, 'Status reports are accepted only from this computer.');
    const token = await statusToken(root);
    const given = String(headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!given || !safeEqual(given, token)) throw problem(401, 'Missing or wrong status token.');
    const body = await readJSON(req, 4096);
    if (!body || typeof body !== 'object') throw problem(400, 'Expected {"state": ..., "text": ..., "sent_at": ...}');
    return reportStatus(root, name, { state: body.state, text: body.text, sentAt: body.sent_at });
  }

  // One POST per press to the webhook in <root>/.hub-secrets.json: the changes
  // since the last send plus the full feedback. Only registered boards get
  // here, at most once per `cooldown` and never twice at once.
  async function sendToAgent(name, board) {
    const now = Date.now();
    const state = sending.get(name) || { busy: false, last: 0 };
    sending.set(name, state);
    const sent = await readSent(root, name);
    const last = Math.max(state.last, Date.parse(sent?.at ?? '') || 0);
    if (state.busy || now - last < cooldown) {
      throw problem(429, 'error.agentTooSoon', { seconds: Math.max(1, Math.ceil((cooldown - (now - last)) / 1000)) });
    }
    state.busy = true;
    try {
      const current = await board.refresh();
      const changes = changesSince(current, sent);
      if (!changes.length) throw problem(409, 'error.agentNothing');
      const webhook = await readWebhook(root);
      if (!webhook) throw problem(409, 'error.agentNoWebhook');
      const config = await readConfig(root);
      const { item } = boardSettings(config, name);
      const base = hubBase(config);
      const msgLang = feedbackLang || 'en';
      const at = new Date().toISOString();
      await deliver(webhook, {
        board: name, url: base + boardPath(name), item,
        new_feedback: newFeedback(msgLang, changes), feedback: feedback(current, msgLang), sent_at: at,
      }, { timeout: webhookTimeout });
      state.last = Date.parse(at);
      await writeSent(root, name, { at, frames: snapshot(current) });
      const trail = await startSend(root, name, at);
      return { item, pending: 0, sentAt: at, trail };
    } finally { state.busy = false; }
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
    const search = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const query = new URLSearchParams(search);
    const text = () => pickText({ query: query.get('lang'), lang, acceptLanguage: headers['accept-language'] });
    if (!allowed(headers, route, method)) throw problem(403, 'Host not allowed');
    if (route === '/api/settings') {
      if (method === 'POST') {
        const body = await readJSON(req, 4096);
        if (!body || typeof body !== 'object' || !('webhook' in body) ||
            (body.webhook !== null && typeof body.webhook !== 'string')) throw problem(400, 'error.webhookInvalid');
        await writeWebhook(root, body.webhook === null || !body.webhook.trim() ? null : body.webhook);
      } else if (method !== 'GET') throw problem(405, 'Unsupported method');
      return send(res, 200, { webhook: describeWebhook(await readWebhook(root)) });
    }
    if (route === '/api/seen') {
      if (method !== 'POST') throw problem(405, 'Unsupported method');
      return send(res, 200, await importSeen(await readJSON(req, 65536)));
    }
    if (route === '/api/boards') {
      if (method !== 'GET' && method !== 'HEAD') throw problem(405, 'Unsupported method');
      const { body, tag, changedAt } = await boardList();
      res.setHeader('ETag', tag);
      res.setHeader('X-Boards-Changed', changedAt);
      const since = Date.parse(new URLSearchParams(req.url.split('?')[1] || '').get('since') ?? '');
      const tags = String(headers['if-none-match'] || '').split(',').map(v => v.trim().replace(/^W\//, ''));
      if (tags.includes(tag) || tags.includes('*') || (Number.isFinite(since) && since >= Date.parse(changedAt))) {
        return res.writeHead(304).end();
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(body);
    }
    if (route === '/') {
      if (method !== 'GET' && method !== 'HEAD') throw problem(405, 'Unsupported method');
      return send(res, 200, hubPage(await describe(), text(), describeWebhook(await readWebhook(root))), 'text/html');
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
        return send(res, 404, missingPage(text(), query.get('embed') === '1'), 'text/html');
      }
      throw problem(404, 'Unknown board');
    }
    // Relative asset and API paths in the viewer need the trailing slash.
    // The query (?embed=1, ?lang=) carries over.
    if (match[2] === undefined) {
      res.writeHead(308, { Location: boardPath(name) + search });
      return res.end();
    }
    if (match[2] === '/api/seen') {
      if (method !== 'POST') throw problem(405, 'Unsupported method');
      await readJSON(req, 1024);
      return send(res, 200, await markSeen(name, board));
    }
    if (match[2] === '/api/agent/status') {
      if (method !== 'POST') throw problem(405, 'Unsupported method');
      return send(res, 200, await statusReport(req, name));
    }
    if (match[2] === '/api/agent') {
      if (method === 'GET') return send(res, 200, await agentStatus(name, board));
      if (method !== 'POST') throw problem(405, 'Unsupported method');
      await readJSON(req, 1024);
      return send(res, 200, await sendToAgent(name, board));
    }
    return board.handle(req, res, match[2]);
  }

  await statusToken(root); // made once, for agents that report over HTTP
  const server = createServer((req, res) => handle(req, res).catch(err => sendError(res, err)));
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const actual = server.address().port;
  url = 'http://127.0.0.1:' + actual;
  for (const host of ['127.0.0.1:' + actual, 'localhost:' + actual]) {
    hosts.add(host);
    local.add(host);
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
