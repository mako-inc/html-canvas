import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { envLang, languages, normalize, parseLang, t } from '../lib/i18n.mjs';
import { feedback } from '../lib/review.mjs';
import { buildPortable, portableLang, readPortable } from '../lib/portable.mjs';
import { createStore } from '../lib/store.mjs';
import { startServer } from '../lib/server.mjs';

const bin = fileURLToPath(new URL('../bin/html-canvas.mjs', import.meta.url));
const run = (args, env = {}) => promisify(execFile)(process.execPath, [bin, ...args], {
  env: { ...process.env, LC_ALL: '', LC_MESSAGES: '', LANG: 'en_US.UTF-8', ...env },
});

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-i18n-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const board = {
  name: 'Sidebar', revision: '1',
  frames: [
    { id: '01-Search/B.html', title: 'B', status: 'adopt', parents: ['base.html'], notes: [{ id: 'n', x: 0.23, y: 0.71, text: 'Bigger' }] },
    { id: 'C.html', title: 'C', status: 'reject', notes: [] },
    { id: 'D.html', title: 'D', status: 'keep', notes: [] },
  ],
};

test('every language has the same complete, inert string table', async () => {
  const source = await readFile(new URL('../web/i18n.js', import.meta.url), 'utf8');
  assert.equal(/<\/script/i.test(source), false);
  assert.equal(source.includes('<' + '!--'), false);
  assert.equal(/(^|\n)\s*(import|export)\s/.test(source), false);
  assert.deepEqual(languages, ['ko', 'en', 'zh-CN']);
  const sandbox = {};
  (await import('node:vm')).runInNewContext(source, sandbox);
  const { messages } = sandbox.__CANVAS_I18N__;
  const keys = Object.keys(messages.en).sort();
  for (const lang of languages) {
    assert.deepEqual(Object.keys(messages[lang]).sort(), keys, lang + ' has every key');
    for (const key of keys) {
      const value = messages[lang][key];
      const forms = typeof value === 'object' ? Object.values(value) : [value];
      for (const form of forms) {
        assert.ok(form.trim(), lang + ' ' + key);
        const wanted = JSON.stringify(messages.en[key]).match(/\{\w+\}/g) || [];
        for (const name of new Set(wanted)) assert.ok(form.includes(name), `${lang} ${key} keeps ${name}`);
      }
    }
  }
  // Korean UI text uses polite sentences, never terse noun endings.
  for (const [key, value] of Object.entries(messages.ko)) {
    assert.equal(/((?<!다)음|[됨함임])\.?$/.test(String(value)), false, 'ko ' + key);
  }
});

test('browser and system language tags map to Korean, Chinese or English', () => {
  assert.equal(normalize('ko-KR'), 'ko');
  assert.equal(normalize('zh-TW'), 'zh-CN');
  assert.equal(normalize('zh_CN.UTF-8'), 'zh-CN');
  assert.equal(normalize('en-GB'), 'en');
  assert.equal(normalize('fr-FR'), null);
  assert.equal(parseLang('ko'), 'ko');
  assert.equal(parseLang('zh-cn'), 'zh-CN');
  assert.equal(parseLang('EN'), 'en');
  assert.throws(() => parseLang('fr'), /ko\|en\|zh-CN/);
  assert.throws(() => parseLang(undefined), /--lang/);
  assert.equal(envLang({ LANG: 'ko_KR.UTF-8' }), 'ko');
  assert.equal(envLang({ LC_ALL: 'zh_CN.UTF-8', LANG: 'ko_KR.UTF-8' }), 'zh-CN');
  assert.equal(envLang({ LANG: 'C' }), 'en');
  assert.equal(envLang({ LANG: 'de_DE.UTF-8' }), 'en');
  assert.equal(t('en', 'import.done', { count: 1 }), 'Imported 1 file');
  assert.equal(t('en', 'import.done', { count: 3 }), 'Imported 3 files');
  assert.equal(t('ko', 'import.done', { count: 3 }), '파일 3개를 가져왔습니다');
});

test('feedback is translated but decision keys, paths and positions stay machine-readable', () => {
  const pattern = /^## .+ \[(adopt|reject|keep)\] · `([^`]+)`$/gm;
  const outputs = Object.fromEntries(languages.map(lang => [lang, feedback(board, lang)]));
  for (const md of Object.values(outputs)) {
    assert.deepEqual([...md.matchAll(pattern)].map(m => [m[1], m[2]]),
      [['adopt', '01-Search/B.html'], ['reject', 'C.html'], ['keep', 'D.html']]);
    assert.match(md, /^- \(23%, 71%\) Bigger$/m);
  }
  assert.match(outputs.ko, /^## 채택 \[adopt\] · `01-Search\/B\.html`$/m);
  assert.match(outputs.ko, /^## 제외 \[reject\]/m);
  assert.match(outputs.ko, /^## 보류 \[keep\]/m);
  assert.match(outputs.ko, /^기반 버전: base\.html$/m);
  assert.match(outputs.ko, /메모 위치는 프레임 왼쪽 위를 기준으로/);
  assert.match(outputs.en, /^## Adopt \[adopt\]/m);
  assert.match(outputs.en, /^Based on base\.html$/m);
  assert.match(outputs['zh-CN'], /^## 采纳 \[adopt\]/m);
  assert.match(outputs['zh-CN'], /^基于 base\.html$/m);
  assert.equal(feedback(board), outputs['zh-CN'], 'library callers keep the original language');
});

test('feedback.md follows the chosen language and errors carry a code for the viewer', async t => {
  const root = await temp(t);
  await writeFile(join(root, 'A.html'), '<title>A</title>');
  const store = createStore(root, { lang: 'ko' });
  const { revision } = await store.read();
  await store.update({ revision, changes: [{ id: 'A.html', status: 'adopt' }] });
  const md = await readFile(join(root, '.html-canvas', 'feedback.md'), 'utf8');
  assert.match(md, /^## 채택 \[adopt\] · `A\.html`$/m);
  await assert.rejects(store.update({ revision: 'old', changes: [{ id: 'A.html', status: 'keep' }] }),
    err => err.status === 409 && err.code === 'error.stale');
});

test('the server sends a default language to the viewer and error codes to translate', async t => {
  const root = await temp(t);
  const server = await startServer({ root, port: 0, lang: 'ko' });
  t.after(() => server.close());
  const page = await (await fetch(server.url + '/')).text();
  assert.match(page, /<meta name="canvas-lang" content="ko">/);
  assert.match(page, /<script src="i18n\.js"><\/script>/);
  const script = await fetch(server.url + '/i18n.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  const res = await fetch(server.url + '/api/update', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 'x', changes: [{ id: 'nope.html', status: 'maybe' }] }),
  });
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.code, 'error.stale');
  assert.ok(body.error);
  const plain = await startServer({ root: join(root, 'plain'), port: 0 });
  t.after(() => plain.close());
  assert.match(await (await fetch(plain.url + '/')).text(), /<meta name="canvas-lang" content="">/);
});

test('exports remember their default language and inline the string table', async () => {
  const page = await buildPortable(board, { lang: 'ko' });
  assert.equal(portableLang(page), 'ko');
  assert.equal(page.includes('<script src="i18n.js">'), false);
  assert.match(page, /__CANVAS_I18N__/);
  assert.deepEqual(readPortable(page), board);
  assert.equal(portableLang(await buildPortable(board)), null);
});

test('the CLI accepts --lang for serve, export and feedback, and reads older Chinese reviews', async t => {
  const dir = await temp(t);
  const root = join(dir, 'prototypes');
  await mkdir(root);
  await writeFile(join(root, 'A.html'), '<title>A</title>');
  assert.match((await run(['--help'])).stdout, /--lang ko\|en\|zh-CN/);
  await assert.rejects(run(['feedback', root, '--lang', 'fr']), /--lang ko\|en\|zh-CN/);

  assert.match((await run(['feedback', root, '--lang', 'ko'])).stdout, /^## 보류 \[keep\] · `A\.html`$/m);
  assert.match((await run(['feedback', root, '--lang=zh-CN'])).stdout, /^## 保留 \[keep\]/m);
  assert.match((await run(['feedback', root])).stdout, /^## Keep \[keep\]/m);
  assert.match((await run(['feedback', root], { LANG: 'ko_KR.UTF-8' })).stdout, /^## 보류 \[keep\]/m);

  const korean = join(dir, 'korean.html');
  await run(['export', root, '--out', korean, '--lang', 'ko']);
  assert.equal(portableLang(await readFile(korean, 'utf8')), 'ko');
  assert.match((await run(['feedback', korean])).stdout, /^## 보류 \[keep\]/m, 'a snapshot keeps its language');
  assert.match((await run(['feedback', korean, '--lang', 'en'])).stdout, /^## Keep \[keep\]/m);

  const blank = join(dir, 'blank.html');
  await run(['export', '--blank', '--out', blank, '--lang', 'ko']);
  assert.equal(readPortable(await readFile(blank, 'utf8')).name, '프로토타입 캔버스');

  // test/fixtures/legacy-review.html was exported by the Chinese-only release (d14f248).
  const legacy = fileURLToPath(new URL('./fixtures/legacy-review.html', import.meta.url));
  assert.equal(portableLang(await readFile(legacy, 'utf8')), null);
  const ko = (await run(['feedback', legacy, '--lang', 'ko'])).stdout;
  assert.match(ko, /^## 채택 \[adopt\] · `01-搜索\/B\.html`$/m);
  assert.match(ko, /^기반 버전: base\.html$/m);
  assert.match(ko, /^- \(23%, 71%\) 放大搜索按钮$/m);
  assert.match(ko, /^## 제외 \[reject\] · `base\.html`$/m);
  const zh = (await run(['feedback', legacy], { LANG: 'zh_CN.UTF-8' })).stdout;
  assert.match(zh, /^## 采纳 \[adopt\] · `01-搜索\/B\.html`$/m);
  assert.match(zh, /^基于 base\.html$/m);
});
