import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { addBoard, startHub } from '../lib/hub.mjs';
import { changesSince, parseWebhook, snapshot } from '../lib/notify.mjs';

const bin = fileURLToPath(new URL('../bin/html-canvas.mjs', import.meta.url));
const run = (args, env = {}) => promisify(execFile)(process.execPath, [bin, ...args], { env: { ...process.env, ...env } });

// A stand-in for the Orca webhook: it records each request and answers with `reply`.
export async function fakeWebhook(t) {
  const calls = [];
  const hook = { calls, reply: 200, delay: 0 };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ method: req.method, path: req.url, headers: req.headers, body: JSON.parse(body) });
    setTimeout(() => { res.writeHead(hook.reply, { 'content-type': 'application/json' }); res.end('{}'); }, hook.delay);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  hook.url = `http://127.0.0.1:${server.address().port}/webhook/s3cret-token-wxyz`;
  return hook;
}

async function setup(t, { item, cooldown = 10000, webhookTimeout } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-notify-'));
  const root = join(dir, 'boards');
  const folder = join(dir, 'work', 'prototypes', 'search');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'A.html'), '<title>A</title><p>a</p>');
  await writeFile(join(folder, 'B.html'), '<title>B</title><p>b</p>');
  await addBoard(root, 'search', folder, { item });
  const config = JSON.parse(await readFile(join(root, '.hub.json'), 'utf8').catch(() => '{}'));
  await writeFile(join(root, '.hub.json'), JSON.stringify({ ...config, url: 'https://canvas.example.com/' }));
  const hub = await startHub({ root, port: 0, lang: 'ko', cooldown, webhookTimeout });
  t.after(async () => {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = hub.url;
  const api = url + '/b/search/api/';
  const json = (path, body, headers = {}) => fetch(url + path, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: url, ...headers }, body: JSON.stringify(body) });
  const post = (headers = {}) => json('/b/search/api/agent', {}, headers);
  const status = async () => (await fetch(api + 'agent')).json();
  const setWebhook = async value => {
    const res = await json('/api/settings', { webhook: value });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()).webhook;
  };
  async function save(changes) {
    const board = await (await fetch(api + 'board')).json();
    const res = await fetch(api + 'update', { method: 'POST', headers: { 'content-type': 'application/json', origin: url },
      body: JSON.stringify({ revision: board.revision, changes }) });
    assert.equal(res.status, 200, await res.clone().text());
  }
  return { dir, root, folder, url, json, post, status, save, setWebhook };
}

const tricky = `$(touch /tmp/pwned) "; rm -rf ~ '\`id\`' <script>`;

test('the webhook URL is kept in a private file and never read back', async t => {
  const { root, url, json, setWebhook } = await setup(t);
  const hook = await fakeWebhook(t);
  assert.deepEqual((await (await fetch(url + '/api/settings')).json()).webhook, { set: false, last4: null });
  assert.match(await (await fetch(url + '/')).text(), /id="settings-toggle"/);
  assert.deepEqual(await setWebhook(hook.url), { set: true, last4: 'wxyz' });
  const file = join(root, '.hub-secrets.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).webhook, hook.url);
  for (const path of ['/', '/api/settings', '/api/boards']) {
    assert.ok(!(await (await fetch(url + path)).text()).includes('s3cret'), path);
  }
  assert.match(await (await fetch(url + '/', { headers: { 'accept-language': 'ko' } })).text(), /설정되어 있어요 · 끝 wxyz/);
  for (const bad of ['ftp://x', 'http://example.com/hook', 'https://user:pw@example.com/', 'nope', 42]) {
    const res = await json('/api/settings', { webhook: bad });
    assert.equal(res.status, 400, String(bad));
  }
  assert.equal((await json('/api/settings', { webhook: 'https://x.example/' }, { origin: 'https://evil.example.org' })).status, 403);
  assert.equal((await fetch(url + '/api/settings', { method: 'POST', headers: { origin: url, 'content-type': 'text/plain' }, body: '{"webhook":null}' })).status, 415);
  assert.deepEqual(await setWebhook(null), { set: false, last4: null });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).webhook, undefined);
});

test('a press posts new and full feedback as JSON to the webhook', async t => {
  const { setWebhook, post, status, save } = await setup(t, { item: 7 });
  const hook = await fakeWebhook(t);
  assert.deepEqual(await status(), { item: 7, pending: 0, sentAt: null, trail: [] });
  const nothing = await post();
  assert.equal(nothing.status, 409);
  assert.equal((await nothing.json()).code, 'error.agentNothing');
  await save([{ id: 'A.html', status: 'adopt', notes: [{ id: 'n1', x: 0.25, y: 0.5, text: tricky }] }]);
  assert.equal((await status()).pending, 2);

  const unset = await post();
  assert.equal(unset.status, 409);
  assert.equal((await unset.json()).code, 'error.agentNoWebhook');
  await setWebhook(hook.url);

  const res = await post();
  assert.equal(res.status, 200, await res.clone().text());
  const sent = await res.json();
  assert.equal(sent.pending, 0);
  assert.equal(hook.calls.length, 1);
  const [call] = hook.calls;
  assert.equal(call.method, 'POST');
  assert.equal(call.path, '/webhook/s3cret-token-wxyz');
  assert.match(call.headers['content-type'], /^application\/json/);
  const body = call.body;
  assert.deepEqual(Object.keys(body).sort(), ['board', 'feedback', 'item', 'new_feedback', 'sent_at', 'url']);
  assert.equal(body.board, 'search');
  assert.equal(body.url, 'https://canvas.example.com/b/search/');
  assert.equal(body.item, 7);
  assert.equal(body.sent_at, sent.sentAt);
  assert.match(body.new_feedback, /^- 결정: 채택 \[adopt\] · `A\.html`\n- 새 메모 · `A\.html` \(25%, 50%\) \$\(touch/);
  assert.ok(body.new_feedback.includes('&lt;script&gt;'), 'note text is escaped like feedback.md');
  assert.match(body.feedback, /^# search\n[\s\S]*## 채택 \[adopt\] · `A\.html`/);
  const after = await status();
  assert.deepEqual({ ...after, trail: undefined }, { item: 7, pending: 0, sentAt: sent.sentAt, trail: undefined });
  assert.deepEqual(after.trail, [{ at: sent.sentAt, steps: [{ state: 'sent', at: sent.sentAt }] }]);

  // Something new within the cooldown is refused.
  await save([{ id: 'B.html', status: 'reject' }]);
  const soon = await post();
  assert.equal(soon.status, 429);
  assert.equal((await soon.json()).code, 'error.agentTooSoon');
  assert.equal(hook.calls.length, 1);
});

test('only what changed since the last send is new, and everything is attached', async t => {
  const { setWebhook, post, status, save } = await setup(t, { cooldown: 0 });
  const hook = await fakeWebhook(t);
  await setWebhook(hook.url);
  await save([{ id: 'A.html', status: 'adopt', notes: [{ id: 'n1', x: 0.1, y: 0.1, text: 'first' }] }]);
  assert.equal((await post()).status, 200);
  await save([{ id: 'A.html', notes: [{ id: 'n1', x: 0.1, y: 0.1, text: 'first, edited' }, { id: 'n2', x: 0.2, y: 0.2, text: 'second' }] },
    { id: 'B.html', status: 'reject' }]);
  assert.equal((await status()).pending, 3);
  assert.equal((await post()).status, 200);
  const { body } = hook.calls[1];
  assert.equal(body.item, null);
  assert.equal(body.new_feedback, [
    '- 고친 메모 · `A.html` (10%, 10%) first, edited',
    '- 새 메모 · `A.html` (20%, 20%) second',
    '- 결정: 제외 [reject] · `B.html`', ''].join('\n'));
  assert.match(body.feedback, /채택 \[adopt\][\s\S]*first, edited[\s\S]*second[\s\S]*제외 \[reject\]/);
  await save([{ id: 'A.html', notes: [{ id: 'n2', x: 0.2, y: 0.2, text: 'second' }] }]);
  assert.equal((await status()).pending, 1);
});

test('a refusing, slow or unreachable webhook reports an error without the URL and keeps the feedback new', async t => {
  const { setWebhook, post, status, save } = await setup(t, { cooldown: 0, webhookTimeout: 300 });
  const hook = await fakeWebhook(t);
  await setWebhook(hook.url);
  await save([{ id: 'A.html', status: 'adopt' }]);
  hook.reply = 500;
  let res = await post();
  assert.equal(res.status, 502);
  let error = await res.json();
  assert.equal(error.code, 'error.agentRefused');
  assert.equal(error.params.status, 500);
  hook.reply = 200;
  hook.delay = 1000;
  res = await post();
  assert.equal((await res.json()).code, 'error.agentTimeout');
  hook.delay = 0;
  await setWebhook('http://127.0.0.1:9/closed');
  res = await post();
  error = await res.json();
  assert.equal(error.code, 'error.agentUnreachable');
  assert.ok(!JSON.stringify(error).includes('127.0.0.1:9'));
  assert.equal((await status()).pending, 1);
  await setWebhook(hook.url);
  assert.equal((await post()).status, 200);
});

test('sending goes through the hub checks and only for registered boards', async t => {
  const { url, setWebhook, post, save } = await setup(t, { cooldown: 0 });
  const hook = await fakeWebhook(t);
  hook.delay = 100;
  await setWebhook(hook.url);
  await save([{ id: 'A.html', status: 'adopt' }]);
  assert.equal((await post({ origin: 'https://evil.example.org' })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'content-type': 'text/plain' })).status, 415);
  for (const name of ['nope', '..%2Fsearch', '.hub.json', '.hub-secrets.json']) {
    const res = await fetch(url + '/b/' + name + '/api/agent', { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: '{}' });
    assert.equal(res.status, 404, name);
  }
  assert.equal((await fetch(url + '/b/search/api/agent', { method: 'DELETE', headers: { origin: url } })).status, 405);
  // Two presses at once send one request.
  const results = await Promise.all([post(), post()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 429]);
  assert.equal(hook.calls.length, 1);
});

test('hub add, set and list keep the Orca item in .hub.json', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-notifycli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'boards');
  const folder = join(dir, 'proto');
  await mkdir(folder);
  await mkdir(root);
  await writeFile(join(root, '.hub.json'), JSON.stringify({ url: 'https://canvas.example.com' }));
  const added = await run(['hub', 'add', 'demo', folder, '--root', root, '--item', '12']);
  assert.equal(added.stdout.trim().split('\n')[2], 'item 12');
  assert.deepEqual(JSON.parse(await readFile(join(root, '.hub.json'), 'utf8')),
    { url: 'https://canvas.example.com', boards: { demo: { item: 12 } } });
  // Registering the same folder again keeps the item.
  await run(['hub', 'add', 'demo', folder, '--root', root]);
  assert.match((await run(['hub', 'list', '--root', root])).stdout, /\titem 12\n$/);
  assert.equal((await run(['hub', 'set', 'demo', '--no-item', '--root', root])).stdout.trim(), 'no item');
  assert.equal((await run(['hub', 'list', '--root', root])).stdout.split('\t').length, 3);
  assert.equal((await run(['hub', 'set', 'demo', '--item', '3', '--root', root])).stdout.trim(), 'item 3');
  for (const bad of ['0', 'x', '-1']) {
    await assert.rejects(run(['hub', 'set', 'demo', '--item', bad, '--root', root]), /Expected --item/, bad);
  }
  await assert.rejects(run(['hub', 'set', 'demo', '--root', root]), /Nothing to change/);
  await assert.rejects(run(['hub', 'set', 'other', '--item', '3', '--root', root]), /Unknown board/);
  await assert.rejects(run(['hub', 'add', 'x', folder, '--root', root, '--notify', 'bot:Bella']), /Unexpected argument --notify/);
  await run(['hub', 'rm', 'demo', '--root', root]);
  assert.deepEqual(JSON.parse(await readFile(join(root, '.hub.json'), 'utf8')), { url: 'https://canvas.example.com', boards: {} });
});

test('changes compare decisions and notes with the last snapshot', () => {
  const board = { frames: [
    { id: 'A.html', status: 'adopt', notes: [{ id: 'n1', x: 0, y: 0, text: 'a' }] },
    { id: 'B.html', status: 'keep', notes: [] },
  ] };
  assert.deepEqual(changesSince(board, null).map(c => c.kind), ['decision', 'noteNew']);
  const sent = { frames: snapshot(board) };
  assert.deepEqual(sent.frames, { 'A.html': { status: 'adopt', notes: { n1: 'a' } } });
  assert.deepEqual(changesSince(board, sent), []);
  board.frames[0].status = 'keep';
  board.frames[0].notes = [];
  assert.deepEqual(changesSince(board, sent).map(c => c.kind), ['decision', 'noteRemoved']);
  assert.equal(parseWebhook('https://hooks.example.com/x'), 'https://hooks.example.com/x');
  assert.equal(parseWebhook('http://localhost:8080/x'), 'http://localhost:8080/x');
});
