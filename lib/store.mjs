import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseFrame, isPortable } from './frame.mjs';
import { applyChanges, feedback, parseState, problem } from './review.mjs';

const MiB = 1024 * 1024;
const maxFile = 8 * MiB;
const maxBoard = 64 * MiB;
export const maxState = 4 * MiB;
export const maxImport = 96 * MiB;
const hash = data => createHash('sha256').update(data).digest('hex');
const htmlName = name => !name.startsWith('.') && /\.html?$/i.test(name);
const compare = new Intl.Collator('en', { numeric: true });
const skippedDirs = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'coverage', '__pycache__']);
const stamp = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');

async function info(path) {
  try { return await lstat(path); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

async function safeDirectory(path, create) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  const stat = await info(path);
  if (stat && !stat.isDirectory()) throw problem(422, 'error.folderNotPlain');
  return !!stat;
}

async function read(path, limit, prototype = false) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw problem(422, 'error.regularFileOnly');
    if (stat.size > limit && prototype) {
      const prefix = Buffer.alloc(128);
      await file.read(prefix, 0, prefix.length, 0);
      if (isPortable(prefix.toString())) return null;
    }
    if (stat.size > limit) throw problem(413, 'error.fileTooLarge', { name: basename(path) });
    const text = await file.readFile('utf8');
    return prototype && isPortable(text) ? null : text;
  } finally { await file.close(); }
}

async function atomicWrite(path, data) {
  const target = await info(path);
  if (target && !target.isFile()) throw problem(422, 'error.specialFile');
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

// Two CLI processes can watch the same directory. Hold one folder-wide lock,
// then check the revision again inside it before replacing its state.
async function commit(dir, task) {
  const lock = join(dir, '.saving');
  try {
    const existing = await info(lock);
    // A process killed while saving can leave one empty lock directory.
    if (existing?.isDirectory() && Date.now() - existing.mtimeMs > 120000) await rmdir(lock);
    await mkdir(lock, { mode: 0o700 });
  } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'ENOENT') throw problem(409, 'error.busy');
    throw err;
  }
  try { return await task(); }
  finally { await rmdir(lock); }
}

// Walk ordinary files only. Unchanged frames keep their parsed data between scans.
async function scan(root, cache) {
  const records = new Map();
  let bytes = 0;
  async function walk(dir, prefix) {
    const items = await readdir(dir, { withFileTypes: true });
    for (const item of items) {
      if (item.name.startsWith('.') || /[\\\u0000-\u001f\u007f]/.test(item.name)) continue;
      const path = join(dir, item.name);
      const id = prefix + item.name;
      if (item.isDirectory()) {
        if (!skippedDirs.has(item.name) && (await info(path))?.isDirectory()) await walk(path, id + '/');
        continue;
      }
      if (!item.isFile() || !htmlName(item.name)) continue;
      const stat = await info(path);
      if (!stat?.isFile()) continue;
      let record = cache.get(id);
      const key = stamp(stat);
      if (record?.key !== key) {
        const html = await read(path, maxFile, true);
        record = html === null ? { key } : { key, frame: parseFrame(id, html), digest: hash(html) };
      }
      if (record.frame) {
        bytes += stat.size;
        if (bytes > maxBoard) throw problem(413, 'error.boardTooLarge');
      }
      records.set(id, record);
    }
  }
  await walk(root, '');
  const entries = [...records.values()].filter(r => r.frame)
    .sort((a, b) => compare.compare(a.frame.id, b.frame.id) || a.frame.id.localeCompare(b.frame.id));
  return { records, entries, bytes };
}

async function importFiles(root, files, existingBytes) {
  if (!Array.isArray(files) || !files.length || files.length > 256) throw problem(400, 'error.importCount');
  let bytes = existingBytes;
  const names = new Set();
  for (const file of files) {
    const { name, html } = file ?? {};
    if (typeof name !== 'string' || !htmlName(name) || /[\\/:\u0000-\u001f]/.test(name) ||
        typeof html !== 'string' || isPortable(html)) throw problem(400, 'error.importInvalid');
    const size = Buffer.byteLength(html);
    bytes += size;
    if (size > maxFile || bytes > maxBoard) throw problem(413, 'error.importTooLarge');
    if (names.has(name) || await info(join(root, name))) throw problem(409, 'error.exists', { name });
    names.add(name);
  }
  // First stage the complete batch, then link into place with no overwrite.
  const stage = await mkdtemp(join(root, '.import-'));
  const created = [];
  try {
    for (const { name, html } of files) await writeFile(join(stage, name), html, { flag: 'wx' });
    for (const name of names) {
      await link(join(stage, name), join(root, name));
      created.push(name);
    }
  } catch (err) {
    for (const name of created) {
      const target = join(root, name);
      const original = await lstat(join(stage, name));
      const current = await info(target);
      if (current?.dev === original.dev && current.ino === original.ino) await unlink(target);
    }
    if (err.code === 'EEXIST') throw problem(409, 'error.nameConflict');
    throw err;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

export function createStore(root, { lang } = {}) {
  const dir = join(root, '.html-canvas');
  const statePath = join(dir, 'state.json');
  const feedbackPath = join(dir, 'feedback.md');
  let cache = new Map();
  let lastFeedback;
  let queue = Promise.resolve();

  async function snapshot() {
    const folder = await safeDirectory(dir, false);
    const file = folder && await info(statePath);
    if (file && !file.isFile()) throw problem(422, 'error.stateNotFile');
    const raw = file ? await read(statePath, maxState) : null;
    const state = parseState(raw);
    const { records, entries, bytes } = await scan(root, cache);
    cache = records;
    const revision = hash(JSON.stringify([raw, entries.map(r => [r.frame.id, r.digest])]));
    const frames = entries.map(({ frame }) => ({ ...frame, ...state[frame.id] }));
    const board = { name: basename(root), revision, frames };
    return { board, state, bytes, saved: !!file };
  }

  async function refresh() {
    const { board, saved } = await snapshot();
    if (saved && lastFeedback !== board.revision) {
      await atomicWrite(feedbackPath, feedback(board, lang));
      lastFeedback = board.revision;
    }
    return board;
  }

  // A compare-and-write must observe all previous requests, including failed ones.
  function serialize(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  return {
    read: () => serialize(async () => (await snapshot()).board),
    refresh: () => serialize(refresh),
    update: patch => serialize(async () => {
      const { board, state } = await snapshot();
      const frames = applyChanges(board, state, patch);
      const data = JSON.stringify({ version: 1, frames }, null, 2) + '\n';
      if (Buffer.byteLength(data) > maxState) throw problem(413, 'error.stateTooLarge');
      await safeDirectory(dir, true);
      return commit(dir, async () => {
        const latest = await snapshot();
        if (latest.board.revision !== board.revision) throw problem(409, 'error.stale');
        const target = await info(feedbackPath);
        if (target && !target.isFile()) throw problem(422, 'error.feedbackNotFile');
        await atomicWrite(statePath, data);
        return refresh();
      });
    }),
    import: files => serialize(async () => {
      const { bytes } = await snapshot();
      await importFiles(root, files, bytes);
      return refresh();
    }),
  };
}
