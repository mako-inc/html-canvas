import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { addBoard, removeBoard, startHub } from '../lib/hub.mjs';
import { readTrail, reportStatus, startSend, trailLimit } from '../lib/notify.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';

async function fakeWebhook(t) {
  const server = createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  return { url: `http://127.0.0.1:${server.address().port}/hook` };
}

const bin = fileURLToPath(new URL('../bin/html-canvas.mjs', import.meta.url));
const run = (args, env = {}) => promisify(execFile)(process.execPath, [bin, ...args], { env: { ...process.env, ...env } });

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-trail-'));
  const root = join(dir, 'boards');
  const folder = join(dir, 'work', 'search');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'A.html'), '<title>A</title><p>a</p>');
  // Older than any send, so only files written in the test count as new.
  const old = new Date(Date.now() - 3600 * 1000);
  await utimes(join(folder, 'A.html'), old, old);
  await addBoard(root, 'search', folder, { item: 3 });
  const hub = await startHub({ root, port: 0, lang: 'ko', cooldown: 0 });
  t.after(async () => { await hub.close(); await rm(dir, { recursive: true, force: true }); });
  const url = hub.url;
  const hook = await fakeWebhook(t);
  const post = (path, body, headers = {}) => fetch(url + path, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  await post('/api/settings', { webhook: hook.url }, { origin: url });
  const status = async () => (await fetch(url + '/b/search/api/agent')).json();
  async function send() {
    const board = await (await fetch(url + '/b/search/api/board')).json();
    const note = { id: 'n' + Math.random().toString(36).slice(2), x: 0.1, y: 0.1, text: 'more air' };
    await post('/b/search/api/update', { revision: board.revision, changes: [{ id: 'A.html', notes: [note] }] }, { origin: url });
    const res = await post('/b/search/api/agent', {}, { origin: url });
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  }
  return { dir, root, folder, url, hook, post, status, send };
}

test('a send starts a trail that the agent and new files fill in', async t => {
  const { root, folder, status, send } = await setup(t);
  const sent = await send();
  assert.deepEqual(sent.trail, [{ at: sent.sentAt, steps: [{ state: 'sent', at: sent.sentAt }] }]);

  const { stdout } = await run(['hub', 'status', 'search', '--root', root, '--state', 'received']);
  assert.match(stdout, /^search\treceived\tsent /);
  await run(['hub', 'status', 'search', '--root', root, '--state', 'routed', '--text', 'hello 워커', '--sent-at', sent.sentAt]);
  let [latest] = (await status()).trail;
  assert.deepEqual(latest.steps.map(s => [s.state, s.text]), [['sent', undefined], ['received', undefined], ['routed', 'hello 워커']]);

  await writeFile(join(folder, 'A2.html'), '<title>A2</title><p>new</p>');
  [latest] = (await status()).trail;
  const updated = latest.steps.at(-1);
  assert.equal(updated.state, 'updated');
  assert.deepEqual(updated.frames, ['A2.html']);
  assert.ok(updated.at > sent.sentAt);

  // A second file widens the same step; the file on disk keeps it after a restart.
  await writeFile(join(folder, 'A.html'), '<title>A</title><p>a, again</p>');
  [latest] = (await status()).trail;
  assert.deepEqual(latest.steps.filter(s => s.state === 'updated').map(s => [...s.frames].sort()), [['A.html', 'A2.html']]);
  assert.equal((await stat(join(root, '.hub-trail.json'))).mode & 0o777, 0o600);
  assert.deepEqual((await readTrail(root, 'search'))[0], latest);
});

test('skipped carries the reason, and the CLI refuses what it cannot record', async t => {
  const { root, status, send } = await setup(t);
  await assert.rejects(run(['hub', 'status', 'search', '--root', root, '--state', 'received']), /Nothing was sent from search yet/);
  const sent = await send();
  await assert.rejects(run(['hub', 'status', 'search', '--root', root, '--state', 'done']), /--state received\|routed\|skipped/);
  await assert.rejects(run(['hub', 'status', 'nope', '--root', root, '--state', 'received']), /Unknown board nope/);
  await assert.rejects(run(['hub', 'status', 'search', '--root', root, '--state', 'received', '--sent-at', '2020-01-01T00:00:00.000Z']), /No send at/);
  await run(['hub', 'status', 'search', '--root', root, '--state', 'skipped', '--text', '이미 반영된 결정이에요']);
  const [latest] = (await status()).trail;
  assert.equal(latest.at, sent.sentAt);
  assert.deepEqual(latest.steps.at(-1).text, '이미 반영된 결정이에요');
  assert.equal(latest.steps.at(-1).state, 'skipped');
});

test('the status endpoint takes reports only from this computer with the token', async t => {
  const { root, url, post, status, send } = await setup(t);
  await send();
  const token = JSON.parse(await readFile(join(root, '.hub-secrets.json'), 'utf8')).statusToken;
  assert.ok(token.length >= 32);
  const path = '/b/search/api/agent/status';
  const auth = { authorization: 'Bearer ' + token };
  assert.equal((await post(path, { state: 'received' })).status, 401);
  assert.equal((await post(path, { state: 'received' }, { authorization: 'Bearer wrong' })).status, 401);
  for (const header of ['cf-connecting-ip', 'x-forwarded-for', 'cf-access-jwt-assertion']) {
    assert.equal((await post(path, { state: 'received' }, { ...auth, [header]: '1.2.3.4' })).status, 403, header);
  }
  assert.equal((await post(path, { state: 'nope' }, auth)).status, 400);
  const res = await post(path, { state: 'received', text: '받았어요' }, auth);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await res.json()).state, 'received');
  assert.equal((await status()).trail[0].steps.at(-1).text, '받았어요');
  // Never readable over HTTP.
  for (const p of ['/', '/api/boards', '/api/settings', '/b/search/api/agent']) {
    assert.ok(!(await (await fetch(url + p)).text()).includes(token), p);
  }
});

test('the trail keeps the latest sends and goes away with the board', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-trail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'boards');
  const folder = join(dir, 'f');
  await mkdir(folder, { recursive: true });
  await addBoard(root, 'x', folder);
  for (let i = 0; i < trailLimit + 3; i++) await startSend(root, 'x', new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString());
  const trail = await readTrail(root, 'x');
  assert.equal(trail.length, trailLimit);
  assert.equal(trail[0].at, new Date(Date.UTC(2026, 0, 1, 0, trailLimit + 2)).toISOString());
  await Promise.all([1, 2, 3].map(n => reportStatus(root, 'x', { state: 'received', text: 'r' + n })));
  assert.equal((await readTrail(root, 'x'))[0].steps.length, 4, 'concurrent reports all land');
  await removeBoard(root, 'x');
  assert.deepEqual(await readTrail(root, 'x'), []);
});
