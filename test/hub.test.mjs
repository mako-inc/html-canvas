import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readlink, rm, writeFile, lstat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { addBoard, listBoards, removeBoard, startHub } from '../lib/hub.mjs';
import { startServer } from '../lib/server.mjs';
import { utimes } from 'node:fs/promises';

const bin = fileURLToPath(new URL('../bin/html-canvas.mjs', import.meta.url));
const run = (args, env = {}) => promisify(execFile)(process.execPath, [bin, ...args], { env: { ...process.env, ...env } });

async function setup(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-hub-'));
  const root = join(dir, 'boards');
  const alpha = join(dir, 'work-a', 'prototypes', 'search');
  const beta = join(dir, 'work-b', 'prototypes', 'nav');
  await mkdir(alpha, { recursive: true });
  await mkdir(beta, { recursive: true });
  await writeFile(join(alpha, 'A.html'), '<title>A</title><p>a</p>');
  await writeFile(join(alpha, 'B.html'), '<title>B</title><p>b</p>');
  await writeFile(join(beta, 'only.html'), '<p>only</p>');
  await addBoard(root, 'search', alpha);
  await addBoard(root, 'nav', beta);
  const hub = await startHub({ root, port: 0, ...options });
  t.after(async () => {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, root, alpha, beta, url: hub.url };
}

const raw = (url, headers) => new Promise((resolve, reject) => {
  request(url, { headers }, res => {
    let body = '';
    res.on('data', c => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject).end();
});

test('the hub lists boards and serves each viewer under /b/<name>/', async t => {
  const { url } = await setup(t);
  const list = await (await fetch(url + '/api/boards')).json();
  assert.deepEqual(list.map(b => [b.name, b.frames, b.decisions, b.notes, b.missing]),
    [['nav', 1, 0, 0, false], ['search', 2, 0, 0, false]]);
  assert.ok(list.every(b => typeof b.updated === 'string'));
  const page = await (await fetch(url + '/', { headers: { 'accept-language': 'ko-KR' } })).text();
  assert.match(page, /href="\/b\/search\/"/);
  assert.match(page, /캔버스 보드/);
  const redirect = await fetch(url + '/b/search', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/b/search/');
  // ?embed=1 (and ?lang=) survive the trailing-slash redirect.
  const embedded = await fetch(url + '/b/search?embed=1&lang=ko', { redirect: 'manual' });
  assert.equal(embedded.status, 308);
  assert.equal(embedded.headers.get('location'), '/b/search/?embed=1&lang=ko');
  const viewer = await (await fetch(url + '/b/search/')).text();
  assert.match(viewer, /<script src="app.js"><\/script>/);
  assert.equal((await fetch(url + '/b/search/app.js')).status, 200);
  const board = await (await fetch(url + '/b/search/api/board')).json();
  assert.deepEqual(board.frames.map(f => f.id), ['A.html', 'B.html']);
  // The page carries the board, so the viewer draws it without asking api/board first.
  // Its "<" are escaped: a prototype's </script> never ends the data block.
  const data = viewer.match(/<script type="application\/json" id="board-data">(.*?)<\/script>/s)?.[1];
  assert.ok(data && !data.includes('<'));
  assert.deepEqual(JSON.parse(data), board);
  for (const path of ['/b/search/A.html', '/b/search/.html-canvas/state.json', '/b/nope/', '/b/..%2F/', '/package.json']) {
    assert.equal((await fetch(url + path)).status, 404, path);
  }
});

test('decisions and notes saved through the hub land in the linked folder', async t => {
  const { url, alpha } = await setup(t);
  const board = await (await fetch(url + '/b/search/api/board')).json();
  const res = await fetch(url + '/b/search/api/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify({ revision: board.revision, changes: [{ id: 'A.html', status: 'adopt', notes: [{ id: 'n1', x: 0.5, y: 0.5, text: '이 버튼 유지' }] }] }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const state = JSON.parse(await readFile(join(alpha, '.html-canvas', 'state.json'), 'utf8'));
  assert.equal(state.frames['A.html'].status, 'adopt');
  assert.match(await readFile(join(alpha, '.html-canvas', 'feedback.md'), 'utf8'), /이 버튼 유지/);
  const [search] = (await (await fetch(url + '/api/boards')).json()).filter(b => b.name === 'search');
  assert.deepEqual([search.decisions, search.notes], [1, 1]);
  const { stdout } = await run(['feedback', alpha]);
  assert.match(stdout, /이 버튼 유지/);
});

test('updated (= changed) follows prototype files only, while decisions still move modified', async t => {
  const { url, alpha } = await setup(t);
  const old = new Date('2026-01-02T03:04:05Z');
  for (const file of ['A.html', 'B.html']) await utimes(join(alpha, file), old, old);
  const find = async () => (await (await fetch(url + '/api/boards')).json()).find(b => b.name === 'search');
  const before = await find();
  assert.equal(typeof before.changed, 'string');
  assert.equal(before.adopted, 0);
  const board = await (await fetch(url + '/b/search/api/board')).json();
  await fetch(url + '/b/search/api/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify({ revision: board.revision, changes: [{ id: 'A.html', status: 'adopt', notes: [{ id: 'n1', x: 0.5, y: 0.5, text: 'keep' }] }] }),
  });
  const decided = await find();
  assert.equal(decided.changed, before.changed, 'a decision or a note is not a new prototype');
  assert.equal(decided.updated, decided.changed);
  assert.ok(decided.modified > decided.changed);
  assert.deepEqual([decided.adopted, decided.decisions], [1, 1]);
  await writeFile(join(alpha, 'C.html'), '<title>C</title>');
  await utimes(join(alpha, 'C.html'), old, old);
  const added = await find();
  assert.ok(added.changed > before.changed, 'a new file counts even with an old modification time');
  const later = new Date(Date.parse(added.changed) + 60000);
  await utimes(join(alpha, 'B.html'), later, later);
  assert.ok((await find()).changed > added.changed, 'an edited file counts');
});

test('only the hub adds the board list; a standalone viewer and an export do not', async t => {
  const { url, dir, alpha } = await setup(t);
  const viewer = await (await fetch(url + '/b/search/')).text();
  assert.match(viewer, /<link rel="stylesheet" href="\/hub\/lnb.css">/);
  assert.match(viewer, /<script src="\/hub\/lnb.js" defer><\/script>/);
  for (const [path, type] of [['/hub/lnb.js', 'text/javascript'], ['/hub/lnb.css', 'text/css']]) {
    const res = await fetch(url + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), new RegExp(type));
  }
  const page = await (await fetch(url + '/')).text();
  assert.match(page, /<script src="\/hub\/lnb.js" defer>/);
  // Never opened yet, so the hub marks it new.
  assert.match(page, /<tr data-board="search" data-changed="[^"]+"><td><span class="unread" title="New prototypes"><\/span>/);
  const exported = await (await fetch(url + '/b/search/api/export')).text();
  assert.doesNotMatch(exported, /hub\/lnb\./);
  const alone = await startServer({ root: alpha, port: 0 });
  t.after(() => alone.close());
  assert.doesNotMatch(await (await fetch(alone.url + '/')).text(), /hub\/lnb\./);
  assert.equal((await fetch(alone.url + '/hub/lnb.js')).status, 404);
});

test('a board whose folder disappeared is listed as missing and the hub keeps serving', async t => {
  const { url, beta } = await setup(t);
  await (await fetch(url + '/b/nav/api/board')).json();
  await rm(beta, { recursive: true, force: true });
  const list = await (await fetch(url + '/api/boards')).json();
  assert.deepEqual(list.map(b => [b.name, b.missing]), [['nav', true], ['search', false]]);
  assert.match(await (await fetch(url + '/', { headers: { 'Accept-Language': 'ko-KR,ko;q=0.9' } })).text(), /누락/);
  assert.match(await (await fetch(url + '/')).text(), /Missing/);
  assert.equal((await fetch(url + '/b/nav/')).status, 404);
  assert.match(await (await fetch(url + '/b/nav/')).text(), /href="\/"/);
  // Inside another app the missing page has no link back to the hub list.
  const embedded = await fetch(url + '/b/nav/?embed=1');
  assert.equal(embedded.status, 404);
  assert.doesNotMatch(await embedded.text(), /href=/);
  assert.equal((await fetch(url + '/b/nav/api/board')).status, 404);
  assert.equal((await fetch(url + '/b/search/api/board')).status, 200);
});

test('only allowed hosts and origins reach the hub', async t => {
  const { url } = await setup(t, { allowHosts: ['canvas.example.com'] });
  assert.equal((await raw(url + '/api/boards', { Host: 'evil.example.org' })).status, 403);
  assert.equal((await raw(url + '/api/boards', { Host: 'canvas.example.com' })).status, 200);
  const body = JSON.stringify({ base: '', changes: {} });
  for (const origin of ['https://evil.example.org', 'null']) {
    const res = await fetch(url + '/b/search/api/update', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body });
    assert.equal(res.status, 403);
  }
  const crossPage = await raw(url + '/b/search/', { Host: 'canvas.example.com', 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(crossPage.status, 200);
  const crossApi = await raw(url + '/b/search/api/board', { Host: 'canvas.example.com', 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(crossApi.status, 403);
  const tunneled = await new Promise((resolve, reject) => {
    const req = request(url + '/b/search/api/update', { method: 'POST', headers: {
      Host: 'canvas.example.com', Origin: 'https://canvas.example.com', 'Content-Type': 'application/json',
    } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(JSON.stringify({ base: 'stale', changes: {} }));
  });
  assert.notEqual(tunneled, 403);
});

test('hub add, list and rm manage links and print the board URL', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-hubcli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'boards');
  const folder = join(dir, 'proto');
  await mkdir(folder);
  const added = await run(['hub', 'add', 'demo-1', folder, '--root', root]);
  assert.equal(added.stdout.split('\n')[0], 'http://127.0.0.1:8792/b/demo-1/');
  assert.equal(await readlink(join(root, 'demo-1')), folder);
  await writeFile(join(root, '.hub.json'), JSON.stringify({ url: 'https://canvas.example.com/' }));
  const listed = await run(['hub', 'list'], { HTML_CANVAS_HUB_ROOT: root });
  assert.equal(listed.stdout.trim(), ['demo-1', 'https://canvas.example.com/b/demo-1/', folder].join('\t'));
  await assert.rejects(run(['hub', 'add', 'demo-1', dir, '--root', root]), /already registered/);
  await assert.rejects(run(['hub', 'add', '../x', folder, '--root', root]), /Board names/);
  await run(['hub', 'rm', 'demo-1', '--root', root]);
  assert.equal(await lstat(join(root, 'demo-1')).catch(() => null), null);
  assert.deepEqual(await listBoards(root), []);
  await assert.rejects(removeBoard(root, 'demo-1'), /Unknown board/);
});

test('the hub page follows ?lang=, then --lang, then the browser language', async t => {
  const page = async (url, accept) => (await fetch(url, accept ? { headers: { 'Accept-Language': accept } } : {})).text();
  const { url } = await setup(t);
  assert.match(await page(url + '/', 'ko-KR,ko;q=0.9,en;q=0.8'), /<html lang="ko">[\s\S]*<h1>캔버스 보드<\/h1>/);
  assert.match(await page(url + '/', 'zh-TW,zh;q=0.9'), /<html lang="zh-CN">[\s\S]*<h1>画布列表<\/h1>/);
  assert.match(await page(url + '/', 'fr-FR,fr;q=0.9'), /<html lang="en">[\s\S]*<h1>Canvas boards<\/h1>/);
  assert.match(await page(url + '/?lang=zh-CN', 'ko-KR'), /<h1>画布列表<\/h1>/);
  assert.match(await page(url + '/b/none/', 'ko-KR'), /보드를 찾을 수 없습니다/);
  // The viewer under /b/<name>/ gets no default without --lang, so it follows the browser.
  assert.match(await page(url + '/b/search/'), /<meta name="canvas-lang" content="">/);

  const fixed = await setup(t, { lang: 'ko' });
  assert.match(await page(fixed.url + '/', 'en-US'), /<h1>캔버스 보드<\/h1>/);
  assert.match(await page(fixed.url + '/?lang=en', 'en-US'), /<h1>Canvas boards<\/h1>/);
  assert.match(await page(fixed.url + '/b/search/'), /<meta name="canvas-lang" content="ko">/);
  const res = await fetch(fixed.url + '/b/search/api/update', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 'old', changes: [{ id: 'A.html', status: 'adopt' }] }),
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'error.stale');
  const board = await (await fetch(fixed.url + '/b/search/api/board')).json();
  await fetch(fixed.url + '/b/search/api/update', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: board.revision, changes: [{ id: 'A.html', status: 'adopt' }] }),
  });
  assert.match(await readFile(join(fixed.alpha, '.html-canvas', 'feedback.md'), 'utf8'), /^## 채택 \[adopt\] · `A\.html`$/m);
});

test('hub --lang is accepted by the CLI and rejected when unsupported', async () => {
  assert.match((await run(['--help'])).stdout, /hub \[boards-root\].*--lang/);
  await assert.rejects(run(['hub', '--lang', 'fr', '--port', '0']), /--lang ko\|en\|zh-CN/);
});

const post = (url, body, headers = {}) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});

test('/api/boards carries updated, seenAt, unread, url, title and item, and opening a board marks it read', async t => {
  const { url, root, alpha } = await setup(t);
  await writeFile(join(root, '.hub.json'), JSON.stringify({
    url: 'https://canvas.example.com/', boards: { search: { item: 7, title: '검색 시안' } },
  }));
  const old = new Date('2026-01-02T03:04:05Z');
  for (const file of ['A.html', 'B.html']) await utimes(join(alpha, file), old, old);
  const find = async () => (await (await fetch(url + '/api/boards')).json()).find(b => b.name === 'search');
  const first = await find();
  assert.deepEqual([first.title, first.item, first.url, first.path], ['검색 시안', 7, 'https://canvas.example.com/b/search/', '/b/search/']);
  assert.equal(first.updated, old.toISOString());
  assert.equal(first.seenAt, null);
  assert.equal(first.unread, true, 'a board never opened is unread');
  const nav = (await (await fetch(url + '/api/boards')).json()).find(b => b.name === 'nav');
  assert.deepEqual([nav.title, nav.item, nav.url], ['nav', null, 'https://canvas.example.com/b/nav/']);

  const seen = await post(url + '/b/search/api/seen', {});
  assert.equal(seen.status, 200);
  const marked = await seen.json();
  assert.equal(marked.unread, false);
  assert.ok(marked.seenAt >= first.updated);
  const after = await find();
  assert.equal(after.seenAt, marked.seenAt);
  assert.equal(after.unread, false);
  const file = join(root, '.hub-seen.json');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { search: marked.seenAt });
  assert.equal((await lstat(file)).mode & 0o777, 0o600);

  // The owner's own decision is not new; a changed prototype is.
  const board = await (await fetch(url + '/b/search/api/board')).json();
  await post(url + '/b/search/api/update', { revision: board.revision, changes: [{ id: 'A.html', status: 'adopt' }] }, { origin: url });
  assert.equal((await find()).unread, false);
  const later = new Date(Math.ceil(Date.parse(marked.seenAt) / 1000) * 1000 + 60000);
  await utimes(join(alpha, 'B.html'), later, later);
  const changed = await find();
  assert.deepEqual([changed.updated, changed.unread], [later.toISOString(), true]);
  // A file stamped ahead of the clock is still read once the board is opened.
  const again = await (await post(url + '/b/search/api/seen', {})).json();
  assert.equal(again.seenAt, later.toISOString());
  assert.equal((await find()).unread, false);
});

test('seen is checked like any other write and needs JSON', async t => {
  const { url } = await setup(t, { allowHosts: ['canvas.example.com'] });
  assert.equal((await post(url + '/b/search/api/seen', {}, { origin: 'https://evil.example.org' })).status, 403);
  assert.equal((await post(url + '/api/seen', { boards: {} }, { origin: 'https://evil.example.org' })).status, 403);
  assert.equal((await fetch(url + '/b/search/api/seen', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(url + '/b/search/api/seen')).status, 405);
  assert.equal((await post(url + '/b/nope/api/seen', {})).status, 404);
  assert.equal((await post(url + '/api/seen', { boards: [] })).status, 400);
  assert.equal((await post(url + '/b/search/api/seen', {}, { origin: 'https://canvas.example.com' })).status, 200);
});

test('a browser hands its old seen list over once; the hub keeps times it already has', async t => {
  const { url, root } = await setup(t);
  const res = await post(url + '/api/seen', { boards: { search: '2026-03-01T00:00:00.000Z', ghost: '2026-03-01T00:00:00Z', nav: 'soon' } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { seen: { search: '2026-03-01T00:00:00.000Z' } });
  const again = await (await post(url + '/api/seen', { boards: { search: '2026-05-01T00:00:00Z', nav: '2026-05-01T00:00:00Z' } })).json();
  assert.deepEqual(again.seen, { nav: '2026-05-01T00:00:00.000Z', search: '2026-03-01T00:00:00.000Z' });
  await removeBoard(root, 'nav');
  assert.deepEqual(JSON.parse(await readFile(join(root, '.hub-seen.json'), 'utf8')), { search: '2026-03-01T00:00:00.000Z' });
});

test('/api/boards answers 304 while nothing changed, by ETag or by since', async t => {
  const { url, alpha } = await setup(t);
  const first = await fetch(url + '/api/boards');
  const tag = first.headers.get('etag');
  const changedAt = first.headers.get('x-boards-changed');
  assert.match(tag, /^"[\w-]+"$/);
  assert.ok(Number.isFinite(Date.parse(changedAt)));
  await first.json();
  const same = await fetch(url + '/api/boards', { headers: { 'If-None-Match': tag } });
  assert.equal(same.status, 304);
  assert.equal(same.headers.get('etag'), tag);
  assert.equal((await fetch(url + '/api/boards?since=' + encodeURIComponent(changedAt))).status, 304);
  assert.equal((await fetch(url + '/api/boards?since=2000-01-01T00:00:00Z')).status, 200);
  assert.equal((await fetch(url + '/api/boards?since=nonsense')).status, 200);

  await post(url + '/b/search/api/seen', {});
  const seen = await fetch(url + '/api/boards', { headers: { 'If-None-Match': tag } });
  assert.equal(seen.status, 200, 'a new seen time is a change');
  const tag2 = seen.headers.get('etag');
  assert.notEqual(tag2, tag);
  assert.ok(seen.headers.get('x-boards-changed') >= changedAt);
  await seen.json();

  await writeFile(join(alpha, 'C.html'), '<p>c</p>');
  const added = await fetch(url + '/api/boards?since=' + encodeURIComponent(seen.headers.get('x-boards-changed')));
  assert.equal(added.status, 200, 'a new prototype is a change');
  assert.ok((await added.json()).find(b => b.name === 'search').unread);
  assert.equal((await fetch(url + '/api/boards', { headers: { 'If-None-Match': added.headers.get('etag') } })).status, 304);
});
