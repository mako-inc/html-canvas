import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { problem, safe } from './review.mjs';
import { t } from './i18n.mjs';

// The hub keeps these files in the boards root (all written 0600):
// .hub.json          {"url": ..., "boards": {"<name>": {"item": 12, "title": "..."}}}
// .hub-secrets.json  {"webhook": "https://...", "statusToken": "..."}  (never read back over HTTP)
// .hub-sent.json     {"<name>": {"at": ISO, "frames": {"<id>": {"status": ..., "notes": {"<note id>": text}}}}}
// .hub-seen.json     {"<name>": ISO}  when the owner last had each board open
// .hub-trail.json    {"<name>": [send, ...]}  what happened to each send, newest first (see below)

export function parseItem(value) {
  if (!/^[1-9]\d{0,8}$/.test(String(value ?? ''))) throw problem(400, 'Expected --item <positive number>.');
  return Number(value);
}

const record = value => !!value && typeof value === 'object' && !Array.isArray(value);

async function readJSONFile(path) {
  try {
    const value = JSON.parse(await readFile(path, 'utf8'));
    return record(value) ? value : {};
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw problem(422, path + ' is not valid JSON.');
  }
}

async function writeJSONFile(path, value) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
    await chmod(path, 0o600);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}

const configPath = root => join(root, '.hub.json');
const secretsPath = root => join(root, '.hub-secrets.json');
const sentPath = root => join(root, '.hub-sent.json');
export const readConfig = root => readJSONFile(configPath(root));

export function boardSettings(config, name) {
  const entry = record(config.boards) && record(config.boards[name]) ? config.boards[name] : {};
  let item = null;
  try { item = entry.item == null ? null : parseItem(entry.item); } catch {}
  return { item };
}

// The name shown for a board: "title" in .hub.json, otherwise the board name.
export function boardTitle(config, name) {
  const entry = record(config.boards) && record(config.boards[name]) ? config.boards[name] : {};
  return typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim().slice(0, 200) : name;
}

// Set or clear (null) one board's Orca item; `undefined` only removes the entry.
export async function updateSettings(root, name, item) {
  const config = await readConfig(root);
  const boards = record(config.boards) ? { ...config.boards } : {};
  const had = Object.hasOwn(boards, name);
  if (item == null) delete boards[name];
  else boards[name] = { ...(record(boards[name]) ? boards[name] : {}), item };
  if (had || item != null) await writeJSONFile(configPath(root), { ...config, boards });
  return boardSettings({ boards }, name);
}

/* --------------------------------- webhook -------------------------------- */

// https anywhere; plain http only to this computer.
export function parseWebhook(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); } catch { throw problem(400, 'error.webhookInvalid'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || url.username || url.password ||
      url.href.length > 2048) throw problem(400, 'error.webhookInvalid');
  return url.href;
}

export async function readWebhook(root) {
  const value = (await readJSONFile(secretsPath(root))).webhook;
  try { return value ? parseWebhook(value) : null; } catch { return null; }
}

export async function writeWebhook(root, value) {
  const secrets = await readJSONFile(secretsPath(root));
  if (value === null) delete secrets.webhook;
  else secrets.webhook = parseWebhook(value);
  await writeJSONFile(secretsPath(root), secrets);
}

// The token an agent on this computer sends with POST .../api/agent/status.
// Made on first use and kept next to the webhook URL.
export async function statusToken(root) {
  const secrets = await readJSONFile(secretsPath(root));
  if (typeof secrets.statusToken === 'string' && secrets.statusToken.length >= 32) return secrets.statusToken;
  secrets.statusToken = randomBytes(24).toString('base64url');
  await writeJSONFile(secretsPath(root), secrets);
  return secrets.statusToken;
}

// What the hub page may show: whether a URL is set and its last four characters.
export const describeWebhook = url => url ? { set: true, last4: url.slice(-4) } : { set: false, last4: null };

export async function readSent(root, name) {
  const all = await readJSONFile(sentPath(root));
  return record(all[name]) ? all[name] : null;
}

export async function writeSent(root, name, value) {
  const all = await readJSONFile(sentPath(root));
  if (value === null) {
    if (!(name in all)) return;
    delete all[name];
  } else all[name] = value;
  await writeJSONFile(sentPath(root), all);
}

/* ---------------------------------- seen ---------------------------------- */

const seenPath = root => join(root, '.hub-seen.json');
const isoTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

// { name: ISO } for every board with a valid time.
export async function readSeen(root) {
  const all = await readJSONFile(seenPath(root)).catch(() => ({}));
  const seen = {};
  for (const [name, at] of Object.entries(all)) if (isoTime(at)) seen[name] = new Date(at).toISOString();
  return seen;
}

// Apply { name: ISO | null } in one write. With fill, only boards without a
// time get one. Returns the times as stored.
export async function writeSeen(root, changes, { fill = false } = {}) {
  const all = await readSeen(root);
  let dirty = false;
  for (const [name, at] of Object.entries(changes)) {
    if (at === null) {
      if (name in all) { delete all[name]; dirty = true; }
    } else if (isoTime(at) && !(fill && name in all)) {
      const value = new Date(at).toISOString();
      if (all[name] !== value) { all[name] = value; dirty = true; }
    }
  }
  if (dirty) await writeJSONFile(seenPath(root), all);
  return all;
}

/* ---------------------------------- trail --------------------------------- */

// Each "Send to agent" press that reached the webhook starts a send:
//   { "at": ISO (= sent_at in the webhook payload), "steps": [step, ...] }
// and every later event adds a step, oldest first:
//   { "state": "sent" | "received" | "routed" | "skipped" | "updated", "at": ISO,
//     "text"?: "what the agent said", "frames"?: ["<id>", ...] (updated only) }
// sent is written by the hub when the webhook accepts the POST; received,
// routed and skipped come from the agent (`html-canvas hub status`); updated
// is written by the hub when prototype files change after the send.
export const reportStates = ['received', 'routed', 'skipped'];
export const trailLimit = 10;
const trailStates = new Set(['sent', ...reportStates, 'updated']);
const trailPath = root => join(root, '.hub-trail.json');
const maxText = 500;

function cleanSend(value) {
  if (!record(value) || !isoTime(value.at) || !Array.isArray(value.steps)) return null;
  const steps = value.steps.filter(s => record(s) && trailStates.has(s.state) && isoTime(s.at)).map(s => ({
    state: s.state, at: new Date(s.at).toISOString(),
    ...(typeof s.text === 'string' && s.text.trim() ? { text: s.text.trim().slice(0, maxText) } : {}),
    ...(Array.isArray(s.frames) ? { frames: s.frames.filter(f => typeof f === 'string').slice(0, 200) } : {}),
  }));
  return { at: new Date(value.at).toISOString(), steps };
}

export async function readTrail(root, name) {
  const all = await readJSONFile(trailPath(root)).catch(() => ({}));
  return Array.isArray(all[name]) ? all[name].map(cleanSend).filter(Boolean).slice(0, trailLimit) : [];
}

// The hub and the CLI both write the trail: hold a lock folder while one of
// them reads, changes and replaces the file. A lock older than 10s is stale.
async function withTrailLock(root, task) {
  const lock = trailPath(root) + '.lock';
  for (let tries = 0; ; tries++) {
    try { await mkdir(lock); break; }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 10000) { await rmdir(lock).catch(() => {}); continue; }
      if (tries > 100) throw problem(409, 'error.busy');
      await sleep(20);
    }
  }
  try { return await task(); }
  finally { await rmdir(lock).catch(() => {}); }
}

// change(sends) returns the new list for the board (null removes it).
export function updateTrail(root, name, change) {
  return withTrailLock(root, async () => {
    const all = await readJSONFile(trailPath(root));
    const before = Array.isArray(all[name]) ? all[name].map(cleanSend).filter(Boolean) : [];
    const after = change(before.map(s => ({ ...s, steps: [...s.steps] })));
    if (after === null) {
      if (!(name in all)) return [];
      delete all[name];
    } else all[name] = after.slice(0, trailLimit);
    await writeJSONFile(trailPath(root), all);
    return after === null ? [] : all[name];
  });
}

export const startSend = (root, name, at) =>
  updateTrail(root, name, sends => [{ at, steps: [{ state: 'sent', at }] }, ...sends.filter(s => s.at !== at)]);

// An agent's report on a send: the one sent at sentAt, or the latest.
export async function reportStatus(root, name, { state, text, sentAt } = {}) {
  if (!reportStates.includes(state)) throw problem(400, 'Expected --state ' + reportStates.join('|') + '.');
  if (text != null && typeof text !== 'string') throw problem(400, 'Expected text to be a string.');
  if (sentAt != null && !isoTime(sentAt)) throw problem(400, 'Expected --sent-at <ISO time from sent_at>.');
  const want = sentAt == null ? null : new Date(sentAt).toISOString();
  let found = null;
  await updateTrail(root, name, sends => {
    const send = want ? sends.find(s => s.at === want) : sends[0];
    if (!send) throw problem(404, want ? 'No send at ' + want + ' for ' + name + '.' : 'Nothing was sent from ' + name + ' yet.');
    const step = { state, at: new Date().toISOString(), ...(text && text.trim() ? { text: text.trim().slice(0, maxText) } : {}) };
    send.steps.push(step);
    found = { board: name, sentAt: send.at, ...step };
    return sends;
  });
  return found;
}

// Prototype files changed after the latest send: add (or widen) its updated step.
export function noteUpdated(root, name, sentAt, frames, at) {
  return updateTrail(root, name, sends => {
    const send = sends[0];
    if (!send || send.at !== sentAt) return sends;
    const step = send.steps.find(s => s.state === 'updated');
    if (step) {
      step.frames = [...new Set([...(step.frames || []), ...frames])];
      if (at > step.at) step.at = at;
    } else send.steps.push({ state: 'updated', at, frames });
    return sends;
  });
}

/* ------------------------------ what is new ------------------------------ */

// Decisions and notes as they stand, small enough to keep per board.
export function snapshot(board) {
  const frames = {};
  for (const frame of board.frames) {
    const notes = {};
    for (const note of frame.notes || []) notes[note.id] = note.text;
    if (frame.status !== 'keep' || Object.keys(notes).length) frames[frame.id] = { status: frame.status, notes };
  }
  return frames;
}

// Everything that differs from the last snapshot that was sent.
export function changesSince(board, sent) {
  const before = record(sent?.frames) ? sent.frames : {};
  const changes = [];
  for (const frame of board.frames) {
    const prev = record(before[frame.id]) ? before[frame.id] : {};
    const prevNotes = record(prev.notes) ? prev.notes : {};
    if (frame.status !== (prev.status || 'keep')) changes.push({ kind: 'decision', id: frame.id, status: frame.status });
    const seen = new Set();
    for (const note of frame.notes || []) {
      seen.add(note.id);
      if (!(note.id in prevNotes)) changes.push({ kind: 'noteNew', id: frame.id, note });
      else if (prevNotes[note.id] !== note.text) changes.push({ kind: 'noteEdited', id: frame.id, note });
    }
    for (const [noteId, text] of Object.entries(prevNotes)) {
      if (!seen.has(noteId)) changes.push({ kind: 'noteRemoved', id: frame.id, note: { text: String(text) } });
    }
  }
  return changes;
}

const code = id => '`' + safe(id).replaceAll('`', '&#96;') + '`';
const percent = n => Math.round(n * 100);

// The changes as Markdown list items, in the feedback language.
export function newFeedback(lang, changes) {
  return changes.map(change => {
    const id = code(change.id);
    if (change.kind === 'decision') {
      return '- ' + t(lang, 'agent.msgDecision', { label: t(lang, 'status.' + change.status), status: change.status, id });
    }
    const { note } = change;
    const params = { id, text: safe(note.text), x: percent(note.x ?? 0), y: percent(note.y ?? 0) };
    return '- ' + t(lang, 'agent.msg' + change.kind[0].toUpperCase() + change.kind.slice(1), params);
  }).join('\n') + '\n';
}

/* ------------------------------- delivery -------------------------------- */

// POST JSON to the webhook. Errors never include the URL.
export async function deliver(webhook, payload, { timeout = 10000 } = {}) {
  let res;
  try {
    res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'html-canvas-hub' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError';
    throw problem(502, timedOut ? 'error.agentTimeout' : 'error.agentUnreachable', { seconds: Math.round(timeout / 1000) });
  }
  await res.body?.cancel?.().catch(() => {});
  if (!res.ok) throw problem(502, 'error.agentRefused', { status: res.status });
}
