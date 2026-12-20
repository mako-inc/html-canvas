import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer } from '../lib/server.mjs';
import { writeDemo } from '../examples/sidebar/index.mjs';
import { readPortable } from '../lib/portable.mjs';

async function openBoard(t, demo = false, { locale = 'zh-CN', lang } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-e2e-'));
  const root = join(dir, 'prototypes');
  const errors = [];
  let server, browser;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  if (demo) await writeDemo(root);
  server = await startServer({ root, port: 0, lang });
  browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(server.url);
  const fetchBoard = async () => (await fetch(new URL('/api/board', server.url))).json();
  return { page, root, dir, fetchBoard };
}

async function visibleFrames(page, count) {
  await page.waitForFunction(n => document.querySelectorAll('iframe').length === n, count);
  const frames = page.locator('iframe');
  await frames.first().waitFor({ state: 'visible' });
  await page.evaluate(() => document.fonts.ready);
  for (const frame of await frames.all()) {
    assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
  }
  return frames;
}

async function exportPage(page, path) {
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: /导出/ }).first().click();
  await (await downloaded).saveAs(path);
  return readPortable(await readFile(path, 'utf8'));
}

test('the example fits on the canvas and the search field really filters rows', async t => {
  const { page } = await openBoard(t, true);
  const frames = await visibleFrames(page, 14);
  for (const frame of await frames.all()) {
    const { x, y, width, height } = await frame.boundingBox();
    assert.ok(x >= -1 && y >= -1 && x + width <= 1441 && y + height <= 961);
  }
  const sample = frames.first();
  const box = await sample.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const field = sample.contentFrame().locator('input');
  await page.locator('#viewer').waitFor({ state: 'visible' });
  await field.fill('收藏');
  assert.equal(await sample.contentFrame().locator('.row:visible').count(), 1);
});

test('the final journal works inside an exported board with the network off', async t => {
  const { page, dir } = await openBoard(t, true);
  await visibleFrames(page, 14);
  const file = join(dir, 'journal.html');
  await exportPage(page, file);
  const requests = [];
  page.on('request', req => { if (/^https?:/.test(req.url())) requests.push(req.url()); });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(file).href);
  await visibleFrames(page, 14);
  const frame = page.locator('[data-id="final.html"] iframe');
  const box = await frame.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.locator('#viewer').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#viewer-page').innerText(), '14 / 14');
  const journal = frame.contentFrame();
  await journal.locator('#cover img').waitFor();
  const sources = await journal.locator('img').evaluateAll(async images => {
    await Promise.all(images.map(img => img.decode()));
    return new Set(images.filter(img => img.naturalWidth > 0).map(img => img.currentSrc)).size;
  });
  assert.equal(sources, 5);
  const search = journal.getByRole('searchbox');
  await search.fill('伊豆');
  assert.equal(await journal.locator('#posts .entry').count(), 1);
  await journal.locator('#posts [data-open="coast"]').click();
  await journal.locator('#story p').first().waitFor();
  assert.match(await journal.locator('#story').innerText(), /灯塔/);
  await journal.locator('#save [data-save="coast"]').click();
  await journal.locator('#back').click();
  await journal.locator('[data-group="saved"]').click();
  assert.equal(await journal.locator('#posts .entry').count(), 3);
  await journal.getByRole('button', { name: '列表', exact: true }).click();
  assert.equal(await journal.locator('#posts.list [data-save="coast"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#viewer-prev').click();
  await page.locator('[data-id="03-整体侧边栏/D.html"].is-live').waitFor();
  await page.locator('#viewer-next').click();
  await search.press('Escape');
  await page.locator('#viewer').waitFor({ state: 'hidden' });
  assert.deepEqual(requests, []);
});

test('a saved file joins an open board, stays isolated, and survives two offline exports', async t => {
  const { page, root, dir, fetchBoard } = await openBoard(t);
  const source = `<title>First &amp; $&amp; &lt;img&gt;</title>
    <script>try { parent.document.title = "unsafe" } catch {}</script>
    <button onclick="this.textContent='clicked'">Try</button>`;
  await writeFile(join(root, 'A.html'), source);
  await visibleFrames(page, 1);
  assert.notEqual(await page.title(), 'unsafe');
  const files = page.locator('input[type="file"]');
  await files.setInputFiles({ name: 'B.html', mimeType: 'text/html', buffer: Buffer.from('<title>Second</title>') });
  await visibleFrames(page, 2);
  assert.equal((await fetchBoard()).frames.length, 2);
  const first = join(dir, 'first.html');
  const data = await exportPage(page, first);
  assert.equal(data.frames.find(f => f.id === 'A.html').html, source);
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(first).href);
  await visibleFrames(page, 2);
  await files.setInputFiles({ name: 'C.html', mimeType: 'text/html', buffer: Buffer.from('<title>Offline</title><meta name="canvas-description" content="A > B"><meta name="canvas-width" content="375">') });
  await visibleFrames(page, 3);
  const second = join(dir, 'second.html');
  const edited = await exportPage(page, second);
  assert.equal(edited.frames.length, 3);
  assert.equal(edited.frames.find(f => f.id === 'C.html').description, 'A > B');
  assert.equal(edited.frames.find(f => f.id === 'C.html').width, 375);
  assert.equal(edited.frames.find(f => f.id === 'A.html').html, source);
  await page.goto(pathToFileURL(second).href);
  await visibleFrames(page, 3);
  assert.equal((await fetchBoard()).frames.length, 2, 'offline changes are separate from the live board');
});

const apiSave = page => page.waitForResponse(res => res.url().endsWith('/api/update') && res.status() === 200);

test('decisions, comments and manual layout survive reload; cancelling a draft never writes an empty note', async t => {
  const { page, root, fetchBoard } = await openBoard(t);
  await writeFile(join(root, 'A.html'), '<title>A</title><button>Try</button>');
  await visibleFrames(page, 1);
  const frame = page.locator('.frame').first();
  const saved = apiSave(page);
  await frame.locator('.chip-adopt').click();
  await saved;
  await frame.locator('.chip-note').click();
  await frame.locator('.frame-view').click();
  const input = page.locator('#note-input');
  await input.fill('取消这个草稿');
  await input.press('Escape');
  await frame.locator('.chip-note').click();
  const box = await frame.locator('.frame-view').boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.6);
  const note = '保留蓝色，位置不变';
  await input.fill(note);
  const posted = apiSave(page);
  await page.locator('#note-save').click();
  await posted;
  assert.equal(await frame.locator('.note-text').innerText(), note);
  const header = await frame.locator('.frame-title').boundingBox();
  const moved = apiSave(page);
  await page.mouse.move(header.x + 14, header.y + 8);
  await page.mouse.down();
  await page.mouse.move(header.x + 115, header.y + 40, { steps: 6 });
  await page.mouse.up();
  await moved;
  const [before] = (await fetchBoard()).frames;
  assert.equal(before.status, 'adopt');
  assert.equal(before.notes.length, 1);
  assert.ok(Math.abs(before.notes[0].x - 0.25) < 0.01);
  assert.ok(Math.abs(before.notes[0].y - 0.6) < 0.01);
  assert.ok(before.x > 100);
  assert.ok((await readFile(join(root,'.html-canvas/feedback.md'), 'utf8')).includes(note));
  await page.reload();
  await visibleFrames(page, 1);
  assert.equal(await frame.locator('.chip-adopt').getAttribute('aria-pressed'), 'true');
  await frame.locator('.pin').click();
  await frame.getByRole('button', { name: '编辑' }).click();
  await input.fill('改成红色');
  const edited = apiSave(page);
  await input.press('Enter');
  await edited;
  assert.equal((await fetchBoard()).frames[0].notes[0].text, '改成红色');
  await frame.locator('.note-text').click();
  const deleted = apiSave(page);
  await frame.getByRole('button', { name: '删除' }).click();
  await deleted;
  const reset = apiSave(page);
  await page.locator('#tool-reset').click();
  await reset;
  const [after] = (await fetchBoard()).frames;
  assert.deepEqual(after.notes, []);
  assert.equal(after.x, null);
  assert.equal(after.y, null);
});

test('a note dragged while another save lands keeps its new coordinates', async t => {
  const { page, root, fetchBoard } = await openBoard(t);
  await writeFile(join(root, 'A.html'), '<title>A</title><button>Try</button>');
  await visibleFrames(page, 1);
  const seed = await fetchBoard();
  const seeded = await fetch(new URL('/api/update', page.url()), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: seed.revision, changes: [{ id: 'A.html', notes: [{ id: 'pin-1', x: 0.2, y: 0.2, text: '移动我' }] }] })
  });
  assert.equal(seeded.status, 200);
  await page.reload();
  await visibleFrames(page, 1);
  const frame = page.locator('.frame').first();
  const note = frame.locator('.note');
  await note.waitFor({ state: 'visible' });
  const box = await note.boundingBox();
  const queued = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/update', async route => {
    queued.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const statusSaved = page.waitForResponse(res => res.url().endsWith('/api/update') && res.status() === 200);
  await frame.locator('.chip-adopt').click();
  await queued.promise;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 120, start.y + 70, { steps: 6 });
  release.resolve();
  await statusSaved;
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 120)));
  const movedSave = apiSave(page);
  await page.mouse.up();
  await movedSave;
  const [saved] = (await fetchBoard()).frames;
  assert.equal(saved.status, 'adopt');
  assert.ok(saved.notes[0].x > 0.27, 'dragged x was committed: ' + saved.notes[0].x);
  assert.ok(saved.notes[0].y > 0.27, 'dragged y was committed: ' + saved.notes[0].y);
});

test('a refresh deferred by a pan runs when the pointer returns', async t => {
  const { page, root } = await openBoard(t);
  await writeFile(join(root, 'A.html'), '<title>A</title>');
  await visibleFrames(page, 1);
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', () => { window.__sse = (window.__sse || 0) + 1; });
      }
    };
  });
  await page.reload();
  await visibleFrames(page, 1);
  await page.waitForFunction(() => (window.__sse || 0) > 0);
  const base = await page.evaluate(() => window.__sse);
  const point = await page.evaluate(() => {
    for (let y = 100; y < innerHeight - 80; y += 30) {
      for (let x = 80; x < innerWidth - 80; x += 30) {
        if (document.elementFromPoint(x, y) === document.getElementById('stage')) return { x, y };
      }
    }
    return null;
  });
  assert.ok(point, 'an empty canvas point exists');
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 16, point.y + 12, { steps: 2 });
  const before = await (await fetch(new URL('/api/board', page.url()))).json();
  const response = await fetch(new URL('/api/import', page.url()), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: [{ name: 'B.html', html: '<title>B</title>' }] })
  });
  assert.equal(response.status, 200);
  assert.notEqual((await response.json()).revision, before.revision);
  await page.waitForFunction(n => (window.__sse || 0) > n, base);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 60)));
  await page.mouse.up();
  await visibleFrames(page, 2);
});

test('the canvas is a compositing layer only mid-gesture, so zoomed frames repaint sharp', async t => {
  const { page, root } = await openBoard(t);
  await writeFile(join(root, 'A.html'), '<meta name="canvas-width" content="1280"><meta name="canvas-height" content="800"><title>A</title><p>text</p>');
  await visibleFrames(page, 1);
  const hint = () => page.evaluate(() => getComputedStyle(document.getElementById('world')).willChange);
  // A layer kept promoted is stretched as a bitmap when zoomed (blurry in Safari/WKWebView).
  assert.equal(await hint(), 'auto');
  const point = await page.evaluate(() => {
    for (let y = 100; y < innerHeight - 80; y += 30) {
      for (let x = 80; x < innerWidth - 80; x += 30) {
        if (document.elementFromPoint(x, y) === document.getElementById('stage')) return { x, y };
      }
    }
    return null;
  });
  assert.ok(point, 'an empty canvas point exists');
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, -200);
  await page.waitForFunction(() => getComputedStyle(document.getElementById('world')).willChange === 'transform');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('world')).willChange === 'auto');
  // One by one: the camera jumps without a gesture and the layer stays unpromoted.
  await page.locator('.frame .frame-view').first().dblclick();
  await page.waitForFunction(() => document.body.classList.contains('is-viewing'));
  assert.equal(await hint(), 'auto');
});

test('a conflict between two tabs never overwrites the earlier save without a choice', { timeout: 18000 }, async t => {
  const { page, root, fetchBoard } = await openBoard(t);
  await writeFile(join(root, 'review.html'), '<title>One</title><p>Choice</p>');
  await visibleFrames(page, 1);
  const other = await page.context().newPage();
  other.setDefaultTimeout(6000);
  await other.goto(page.url());
  await visibleFrames(other, 1);
  const queued = Promise.withResolvers();
  const resume = Promise.withResolvers();
  await page.route('**/api/update', async route => {
    queued.resolve();
    await resume.promise;
    await route.continue();
  }, { times: 1 });
  await page.locator('.chip-reject').click();
  await queued.promise;
  const saved = apiSave(other);
  await other.locator('.chip-adopt').click();
  await saved;
  resume.resolve();
  await page.locator('#conflict').waitFor({ state: 'visible' });
  assert.equal((await fetchBoard()).frames[0].status, 'adopt');
  await page.locator('#conflict-remote').click();
  await page.locator('.chip-adopt[aria-pressed="true"]').waitFor();
  assert.equal((await fetchBoard()).frames[0].status, 'adopt');
});

test('Escape exits from inside an isolated prototype and returns to the previous view', async t => {
  const { page } = await openBoard(t, true);
  const frames = await visibleFrames(page, 14);
  const frame = frames.first();
  const box = await frame.boundingBox();
  const before = await page.locator('#world').evaluate(el => el.style.transform);
  await page.mouse.dblclick(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.locator('#viewer').waitFor({ state: 'visible' });
  assert.ok((await frame.boundingBox()).width > box.width);
  const field = frame.contentFrame().locator('input');
  await field.fill('收藏');
  await field.press('Escape');
  await page.locator('#viewer').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#world').evaluate(el => el.style.transform), before);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => [...document.querySelectorAll('.frame')].every(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }));
  for (const id of ['#toolbar', '#strip']) {
    const rect = await page.locator(id).boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 390);
  }
});

test('small-screen review lets a reader choose a version and return a pinned comment offline', async t => {
  const { page, dir } = await openBoard(t, true);
  await visibleFrames(page, 14);
  const first = join(dir, 'demo.html');
  await exportPage(page, first);
  const phone = await page.context().browser().newPage({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'zh-CN',
  });
  phone.setDefaultTimeout(6000);
  await phone.context().setOffline(true);
  await phone.goto(pathToFileURL(first).href);
  await phone.tap('#review-start');
  assert.equal(await phone.locator('#viewer-page').innerText(), '1 / 14');
  await phone.tap('#viewer-next');
  await phone.tap('#viewer-actions [data-status=adopt]');
  await phone.tap('#viewer-note');
  await phone.locator('.is-live .frame-view').tap();
  await phone.fill('#note-input', '手机上把搜索按钮放大');
  await phone.tap('#note-save');
  await phone.tap('#viewer-back');
  const data = await exportPage(phone, join(dir, 'returned.html'));
  const choice = data.frames.find(f => f.id === '01-搜索手记/A.html');
  assert.equal(choice.status, 'adopt');
  assert.equal(choice.notes[0].text, '手机上把搜索按钮放大');
  await phone.close();
});

test('an offline blank board accepts files and returns plain feedback even without clipboard access', async t => {
  const { page, dir } = await openBoard(t);
  const file = join(dir, 'blank.html');
  await page.locator('#empty-import').waitFor();
  await exportPage(page, file);
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(file).href);
  assert.equal(await page.locator('#minimap').isVisible(), false);
  const opened = page.waitForEvent('filechooser');
  await page.locator('#empty-import').click();
  const input = await opened;
  await input.setFiles(['A.html', 'B.html'].map(name => ({
    name, mimeType: 'text/html', buffer: Buffer.from('<title>Internal title</title><p>Do not copy this</p>')
  })));
  await visibleFrames(page, 2);
  await page.locator('.chip-adopt').first().click();
  await page.locator('.chip-note').first().click();
  await page.locator('.frame-view').first().click();
  await page.fill('#note-input', '让标题更明显');
  await page.click('#note-save');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async text => { window.__copied = text; } }
    });
  });
  await page.click('#copy-feedback');
  const text = await page.evaluate(() => window.__copied);
  assert.match(text, /采纳 · A.html/);
  assert.match(text, /保留 · B.html/);
  assert.match(text, /从左 50%，从上 50%.*让标题更明显/);
  assert.doesNotMatch(text, /Internal title|Do not copy/);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('blocked'); };
  });
  await page.click('#copy-feedback');
  await page.locator('#feedback-dialog').waitFor();
  assert.equal(await page.inputValue('#feedback-text'), text);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#strip-mode').isEnabled());
  const download = page.waitForEvent('download');
  await page.click('#strip-mode');
  const output = join(dir, 'returned.html');
  await (await download).saveAs(output);
  assert.equal(readPortable(await readFile(output, 'utf8')).frames[0].notes[0].text, '让标题更明显');
  assert.ok(await page.locator('#strip-mode').isDisabled());
});

test('a new file inserted before the active page leaves the prototype centered and interactive', async t => {
  const { page, root } = await openBoard(t);
  await writeFile(join(root, 'B.html'), '<input aria-label="Name">');
  await visibleFrames(page, 1);
  await page.locator('#review-start').click();
  const preview = page.locator('.is-live iframe');
  const field = preview.contentFrame().getByLabel('Name');
  await field.fill('keep me');
  await writeFile(join(root, 'A.html'), '<title>A</title>');
  await page.waitForFunction(() => document.querySelectorAll('iframe').length === 2);
  const box = await preview.boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 720) < 4, 'the camera followed the existing selection');
  assert.equal(await field.inputValue(), 'keep me');
  await rm(join(root, 'B.html'));
  await page.locator('#viewer').waitFor({ state: 'hidden' });
  await visibleFrames(page, 1);
});

test('notes toggle hides sticky bubbles while keeping pins visible, and clicking a pin restores them', async t => {
  const { page } = await openBoard(t, true);
  await visibleFrames(page, 14);
  const notes = page.locator('.note');
  const pins = page.locator('.pin');
  assert.equal(await notes.count(), 3);
  assert.equal(await pins.count(), 3);
  assert.equal(await notes.first().isVisible(), true);

  await page.locator('#tool-notes').click();
  assert.equal(await page.locator('#tool-notes').getAttribute('aria-pressed'), 'true');
  assert.equal(await notes.first().isVisible(), false);
  assert.equal(await pins.first().isVisible(), true);

  await page.keyboard.press('n');
  assert.equal(await page.locator('#tool-notes').getAttribute('aria-pressed'), 'false');
  assert.equal(await notes.first().isVisible(), true);

  await page.keyboard.press('N');
  assert.equal(await page.locator('#tool-notes').getAttribute('aria-pressed'), 'true');
  for (const note of await notes.all()) assert.equal(await note.isVisible(), false);
  for (const pin of await pins.all()) assert.equal(await pin.isVisible(), true);

  const targetFrame = page.locator('[data-id="01-搜索手记/B.html"]');
  await targetFrame.locator('.pin').click();
  assert.equal(await page.locator('#tool-notes').getAttribute('aria-pressed'), 'false');
  assert.equal(await targetFrame.locator('.note').isVisible(), true);
  assert.equal(await targetFrame.locator('.note.is-selected').count(), 1);
});

test('Escape handled inside a prototype closes its modal before exiting the viewer', async t => {
  const { page, root } = await openBoard(t);
  await writeFile(join(root, 'modal.html'), `<!doctype html>
<html>
<head><title>Modal Demo</title></head>
<body>
  <button id="open" type="button">打开弹窗</button>
  <div id="modal" hidden>
    <p>内部弹窗</p>
    <button id="close" type="button">关闭</button>
  </div>
  <script>
    const open = document.getElementById('open');
    const modal = document.getElementById('modal');
    const close = document.getElementById('close');
    open.addEventListener('click', () => { modal.hidden = false; close.focus(); });
    close.addEventListener('click', () => { modal.hidden = true; open.focus(); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !modal.hidden) {
        e.preventDefault();
        modal.hidden = true;
        open.focus();
      }
    });
  </script>
</body>
</html>`);
  const frames = await visibleFrames(page, 1);
  const frame = frames.first();
  const box = await frame.boundingBox();
  await page.mouse.dblclick(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.locator('#viewer').waitFor({ state: 'visible' });

  const inner = frame.contentFrame();
  await inner.locator('#open').click();
  await inner.locator('#modal').waitFor({ state: 'visible' });

  await page.keyboard.press('Escape');
  await inner.locator('#modal').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#viewer').isVisible(), true, 'first Escape only closes the inner modal');

  await page.keyboard.press('Escape');
  await page.locator('#viewer').waitFor({ state: 'hidden' });
});

test('a board opened through the hub saves decisions and notes into its linked folder and refreshes live', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-hub-e2e-'));
  const folder = join(dir, 'worker', 'prototypes', 'search');
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await (await import('node:fs/promises')).mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'A.html'), '<title>A</title><button>Try</button>');
  await addBoard(join(dir, 'boards'), 'search', folder);
  hub = await startHub({ root: join(dir, 'boards'), port: 0 });
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(hub.url);
  await page.getByRole('link', { name: 'search' }).click();
  assert.equal(new URL(page.url()).pathname, '/b/search/');
  await visibleFrames(page, 1);
  const frame = page.locator('.frame').first();
  const saved = page.waitForResponse(res => res.url().endsWith('/b/search/api/update') && res.status() === 200);
  await frame.locator('.chip-adopt').click();
  await saved;
  await frame.locator('.chip-note').click();
  await frame.locator('.frame-view').click();
  await page.locator('#note-input').fill('허브에서 남긴 댓글');
  const posted = apiSave(page);
  await page.locator('#note-save').click();
  await posted;
  const state = JSON.parse(await readFile(join(folder, '.html-canvas', 'state.json'), 'utf8'));
  assert.equal(state.frames['A.html'].status, 'adopt');
  assert.ok((await readFile(join(folder, '.html-canvas', 'feedback.md'), 'utf8')).includes('허브에서 남긴 댓글'));
  await writeFile(join(folder, 'B.html'), '<title>B</title><p>new</p>');
  await visibleFrames(page, 2);
});

test('in the hub a board list sits on the left, marks boards with new prototypes and keeps its state across boards', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const { mkdir, utimes } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-lnb-e2e-'));
  const root = join(dir, 'boards');
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const folders = {};
  const old = new Date(Date.now() - 3 * 3600e3);
  for (const name of ['search', 'nav']) {
    folders[name] = join(dir, name);
    await mkdir(folders[name], { recursive: true });
    await writeFile(join(folders[name], 'A.html'), '<title>A</title><p>' + name + '</p>');
    await addBoard(root, name, folders[name]);
  }
  await utimes(join(folders.nav, 'A.html'), old, old);
  hub = await startHub({ root, port: 0, lang: 'ko' });
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR' })).newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  const items = () => page.locator('.lnb-item').evaluateAll(nodes => nodes.map(n => ({
    name: n.dataset.board, current: n.getAttribute('aria-current') === 'page', unread: !!n.querySelector('.lnb-dot'),
    meta: n.querySelector('.lnb-meta').textContent,
  })));

  await page.goto(hub.url + '/b/search/');
  await visibleFrames(page, 1);
  await page.locator('#lnb').getByRole('link', { name: /nav/ }).waitFor();
  assert.equal(await page.locator('#lnb').getAttribute('aria-label'), '보드 목록');
  // Most recently changed first; the first visit takes everything as read.
  assert.deepEqual(await items(), [
    { name: 'search', current: true, unread: false, meta: '방금 · 시안 1' },
    { name: 'nav', current: false, unread: false, meta: '3시간 전 · 시안 1' },
  ]);
  // The hub now keeps what was seen: this board as opened, the other taken over from the first visit.
  const seen = await page.evaluate(() => fetch('/api/boards').then(r => r.json()));
  assert.ok(seen.every(b => typeof b.seenAt === 'string' && b.unread === false));
  assert.equal(await page.evaluate(() => localStorage.getItem('html-canvas.seen.moved')), '1');
  // The fitted canvas starts right of the list, and the strip moves beside it.
  const list = await page.locator('#lnb').boundingBox();
  assert.deepEqual([list.x, list.width], [14, 240]);
  assert.ok((await page.locator('.frame').first().boundingBox()).x >= 254);
  assert.ok((await page.locator('#strip').boundingBox()).x >= 254);

  // A prototype added to another board shows a blue dot there, also on the hub page.
  await writeFile(join(folders.nav, 'B.html'), '<title>B</title>');
  await page.reload();
  await page.locator('.lnb-item[data-board="nav"] .lnb-dot').waitFor();
  assert.deepEqual((await items()).map(i => [i.name, i.unread]), [['nav', true], ['search', false]]);
  await page.goto(hub.url + '/');
  assert.equal(await page.locator('tr[data-board="nav"] .unread').isVisible(), true);
  assert.equal(await page.locator('tr[data-board="search"] .unread').isVisible(), false);

  // Collapse with the shortcut, then open the other board from the list: still collapsed, now read.
  await page.goto(hub.url + '/b/search/');
  await visibleFrames(page, 1);
  await page.locator('.lnb-item[data-board="nav"] .lnb-dot').waitFor();
  await page.keyboard.press('[');
  await page.waitForFunction(() => document.getElementById('lnb').offsetWidth === 44);
  assert.equal(await page.locator('.lnb-toggle').getAttribute('aria-label'), '목록 펼치기');
  await page.locator('.lnb-item[data-board="nav"]').click();
  await page.waitForURL(/\/b\/nav\/$/);
  await visibleFrames(page, 2);
  await page.locator('.lnb-item[aria-current="page"][data-board="nav"]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('lnb-collapsed')), true);
  assert.equal(await page.locator('.lnb-dot').count(), 0);
  await page.keyboard.press('ControlOrMeta+Backslash');
  await page.waitForFunction(() => document.getElementById('lnb').offsetWidth === 240);

  // One by one, the prototype is centred in the space beside the list.
  await page.getByRole('button', { name: /한 장씩/ }).click();
  await page.locator('#viewer').waitFor({ state: 'visible' });
  const view = await page.locator('.frame.is-live .frame-view').boundingBox();
  assert.ok(view.x > 254);
  assert.ok(Math.abs(view.x + view.width / 2 - (254 + (1280 - 254) / 2)) < 3);
  const bar = await page.locator('#viewer').boundingBox();
  assert.ok(bar.x > 254);
  // Typing [ in a note never toggles the list.
  await page.locator('#viewer-note').click();
  await page.locator('.frame.is-live .frame-view').click();
  await page.locator('#note-input').pressSequentially('a[');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('lnb-collapsed')), false);
  await page.keyboard.press('Escape');
  await page.goto(hub.url + '/');
  assert.equal(await page.locator('tr[data-board="nav"] .unread').isVisible(), false);
});

test('moving between hub boards shows the next board whole: hidden until its frames load, with the list from the first paint', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const { mkdir } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-switch-e2e-'));
  const root = join(dir, 'boards');
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  for (const [name, count] of [['search', 1], ['nav', 3]]) {
    await mkdir(join(dir, name), { recursive: true });
    for (let i = 0; i < count; i++) {
      await writeFile(join(dir, name, 'P' + i + '.html'), '<title>P' + i + '</title><body style="background:#123"><p>' + name + '</p></body>');
    }
    await addBoard(root, name, join(dir, name));
  }
  hub = await startHub({ root, port: 0, lang: 'ko' });
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR' })).newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  // What the page holds at the moment it is first shown.
  await page.addInitScript(() => {
    const loaded = new Set();
    document.addEventListener('load', e => { if (e.target.tagName === 'IFRAME') loaded.add(e.target); }, true);
    new MutationObserver(() => {
      const root = document.documentElement;
      if (!root || window.__shown || root.classList.contains('is-booting') || !document.getElementById('world')) return;
      const frames = [...document.querySelectorAll('.frame iframe[srcdoc]')];
      window.__shown = {
        items: document.querySelectorAll('.lnb-item').length,
        current: document.querySelector('.lnb-item[aria-current="page"]')?.dataset.board,
        frames: frames.length,
        loaded: frames.filter(f => loaded.has(f)).length,
        willChange: getComputedStyle(document.getElementById('world')).willChange,
      };
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  const asked = [];
  page.on('request', req => { if (/\/api\/board$/.test(new URL(req.url()).pathname)) asked.push(req.url()); });

  await page.goto(hub.url + '/b/search/');
  await page.waitForFunction(() => window.__shown);
  await page.locator('.lnb-item[data-board="nav"]').waitFor();
  // The hub is slow to list the boards on the next page: the list still shows from its first paint.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/boards', async route => { await held; await route.continue(); });
  await page.locator('.lnb-item[data-board="nav"]').click();
  await page.waitForURL(/\/b\/nav\/$/);
  await page.waitForFunction(() => window.__shown);
  const shown = await page.evaluate(() => window.__shown);
  release();
  assert.deepEqual(shown, { items: 2, current: 'nav', frames: 3, loaded: 3, willChange: 'auto' });
  // The board came with the page.
  assert.deepEqual(asked, []);
  // A view transition holds the board before until this one is shown, then ends.
  await page.waitForFunction(() => !window.__canvasTransition);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-booting')), false);
});

test('a browser hands its old seen list to the hub once, and another browser sees the same dots', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const { mkdir, utimes } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-seen-e2e-'));
  const root = join(dir, 'boards');
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const old = new Date('2026-01-02T03:04:05Z');
  const newer = new Date('2026-02-02T03:04:05Z');
  for (const [name, when] of [['seen-old', old], ['changed', newer], ['fresh', newer]]) {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, 'A.html'), '<title>A</title>');
    await utimes(join(dir, name, 'A.html'), when, when);
    await addBoard(root, name, join(dir, name));
  }
  hub = await startHub({ root, port: 0, lang: 'en' });
  browser = await chromium.launch({ channel: 'chrome' });
  // This browser saw "seen-old" and "changed" before "changed" got a new prototype.
  const before = JSON.stringify({ boards: { 'seen-old': old.toISOString(), changed: old.toISOString() } });
  const first = await (await browser.newContext()).newPage();
  first.on('pageerror', e => errors.push(e.message));
  await first.addInitScript(value => {
    try { if (!localStorage.getItem('html-canvas.seen')) localStorage.setItem('html-canvas.seen', value); } catch {}
  }, before);
  await first.goto(hub.url + '/');
  await first.waitForFunction(() => localStorage.getItem('html-canvas.seen.moved') === '1');
  await first.waitForFunction(() => !document.querySelector('tr[data-board="seen-old"] .unread:not([hidden])'));
  const list = await (await fetch(hub.url + '/api/boards')).json();
  assert.deepEqual(list.map(b => [b.name, b.seenAt, b.unread]), [
    ['changed', old.toISOString(), true],
    ['fresh', newer.toISOString(), false],
    ['seen-old', old.toISOString(), false],
  ]);
  // A second browser with nothing stored shows the hub's dots and hands nothing over.
  const second = await (await browser.newContext()).newPage();
  second.on('pageerror', e => errors.push(e.message));
  await second.goto(hub.url + '/');
  await second.waitForFunction(() => localStorage.getItem('html-canvas.seen.moved') === '1');
  const dots = () => second.locator('tr[data-board]').evaluateAll(rows =>
    rows.map(r => [r.dataset.board, !r.querySelector('.unread').hidden]));
  assert.deepEqual(await dots(), [['changed', true], ['fresh', false], ['seen-old', false]]);
  // Opening the board in one browser clears it for the other.
  await first.goto(hub.url + '/b/changed/');
  await first.locator('.lnb-item[aria-current="page"][data-board="changed"]').waitFor();
  await second.reload();
  assert.deepEqual(await dots(), [['changed', false], ['fresh', false], ['seen-old', false]]);
});

async function viewerText(page) {
  return page.evaluate(() => ({
    lang: document.documentElement.lang,
    start: document.getElementById('review-start').textContent,
    copy: document.querySelector('#copy-feedback span').textContent,
    chips: [...document.querySelectorAll('.frame')].slice(0, 1)
      .flatMap(frame => [...frame.querySelectorAll('.chip')].map(chip => chip.textContent)),
    counts: document.getElementById('strip-counts').textContent,
    help: document.querySelector('[data-i18n-rich="help.zoom"]').innerHTML,
    title: document.title,
  }));
}

test('the viewer follows the browser language: Korean, Chinese, otherwise English', async t => {
  for (const [locale, expected] of [
    ['ko-KR', { lang: 'ko', start: '한 장씩 보기 →', chips: ['채택', '제외', '보류', '메모'], copy: '피드백 복사' }],
    ['zh-CN', { lang: 'zh-CN', start: '逐张看 →', chips: ['采纳', '弃用', '保留', '批注'], copy: '复制反馈' }],
    ['fr-FR', { lang: 'en', start: 'Review one by one →', chips: ['Adopt', 'Reject', 'Keep', 'Note'], copy: 'Copy feedback' }],
  ]) {
    await t.test(locale, async t => {
      const { page } = await openBoard(t, true, { locale });
      await visibleFrames(page, 14);
      const text = await viewerText(page);
      assert.equal(text.lang, expected.lang);
      assert.equal(text.start, expected.start);
      assert.equal(text.copy, expected.copy);
      assert.deepEqual(text.chips, expected.chips);
      assert.match(text.help, /^<b>/, 'help keeps bold labels without parsing HTML');
    });
  }
});

test('a language picked in the menu applies at once, survives reload and beats --lang', async t => {
  const { page } = await openBoard(t, true, { locale: 'en-US', lang: 'ko' });
  await visibleFrames(page, 14);
  assert.equal((await viewerText(page)).lang, 'ko', '--lang sets the default');
  await page.click('#tool-lang');
  const items = page.getByRole('menuitemradio');
  assert.deepEqual(await items.allTextContents(), ['한국어', 'English', '简体中文']);
  assert.equal(await page.getByRole('menuitemradio', { name: '한국어' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('menuitemradio', { name: '简体中文' }).click();
  assert.equal(await page.locator('#lang-menu').isHidden(), true);
  let text = await viewerText(page);
  assert.equal(text.lang, 'zh-CN');
  assert.deepEqual(text.chips, ['采纳', '弃用', '保留', '批注']);
  assert.match(text.counts, /采纳 4/);
  assert.match(text.title, /HTML 画布$/);
  assert.equal(await page.getAttribute('#tool-notes', 'aria-label'), '隐藏批注');
  await page.reload();
  await visibleFrames(page, 14);
  text = await viewerText(page);
  assert.equal(text.lang, 'zh-CN', 'the choice is remembered');
  await page.goto(page.url() + '?lang=en');
  await visibleFrames(page, 14);
  assert.equal((await viewerText(page)).lang, 'en', '?lang= overrides for one visit');
});

test('a Korean export opens offline in Korean and copies Korean feedback', async t => {
  const { page, dir } = await openBoard(t, false, { locale: 'en-US', lang: 'ko' });
  await page.locator('#empty-import').waitFor();
  assert.equal(await page.textContent('#empty-title'), 'HTML 프로토타입을 여기에 끌어 놓으세요');
  const file = join(dir, 'blank.html');
  const downloaded = page.waitForEvent('download');
  await page.click('#tool-export');
  await (await downloaded).saveAs(file);
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(file).href);
  await page.locator('#empty-import').waitFor();
  assert.equal((await viewerText(page)).lang, 'ko');
  const opened = page.waitForEvent('filechooser');
  await page.locator('#empty-import').click();
  await (await opened).setFiles([{ name: 'A.html', mimeType: 'text/html', buffer: Buffer.from('<title>A</title>') }]);
  await visibleFrames(page, 1);
  assert.equal(await page.textContent('#strip-mode'), '사본 저장 ↓');
  await page.locator('.chip-adopt').first().click();
  await page.locator('.chip-note').first().click();
  await page.locator('.frame-view').first().click();
  assert.equal(await page.getAttribute('#note-input', 'placeholder'), '의견을 적어 주세요…');
  await page.fill('#note-input', '제목을 더 크게');
  await page.getByRole('button', { name: '메모 저장' }).click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async text => { window.__copied = text; } }
    });
  });
  await page.getByRole('button', { name: '피드백 복사' }).click();
  const copied = await page.evaluate(() => window.__copied);
  assert.match(copied, /검토 피드백/);
  assert.match(copied, /^채택 · A\.html$/m);
  assert.match(copied, /왼쪽에서 50%, 위에서 50%: 제목을 더 크게/);
  assert.equal(await page.textContent('#toast'), '피드백을 복사했습니다. AI에게 붙여 넣으세요.');
});

test('descriptions wrap to the card, fold only when very long, and stay whole in the viewer and an export', async t => {
  const { page, root, dir } = await openBoard(t, false, { locale: 'ko-KR', lang: 'ko' });
  const page_ = (title, extra) => `<title>${title}</title><meta name="canvas-width" content="600"><meta name="canvas-height" content="510">${extra}`;
  const short = '짧은 설명.';
  const medium = '버튼 셋을 같은 크기의 박스 없는 아이콘으로, 제목은 신호등 옆 왼쪽에 굵게, 설정도 같은 줄(‹ 설정). 대가: 글자 라벨이 없어 처음엔 툴팁에 기대야 함. 줄 중간이 잘리면 안 됩니다.';
  const long = Array.from({ length: 16 }, (_, i) => `${i + 1}번째 문장은 프레임 폭에 맞춰 줄바꿈되어야 하고 끝까지 읽을 수 있어야 합니다.`).join(' ');
  await writeFile(join(root, 'base.html'), page_('Base', `<meta name="canvas-description" content="${short}">`));
  await writeFile(join(root, 'A.html'), page_('A', `<meta name="canvas-parent" content="base.html"><meta name="canvas-description" content="${medium}">`));
  await writeFile(join(root, 'B.html'), page_('B', `<meta name="canvas-parent" content="base.html"><meta name="canvas-description" content="${long}">`));
  await writeFile(join(root, 'C.html'), page_('C', `<meta name="canvas-parent" content="A.html"><meta name="canvas-description" content="${medium}">`));
  await visibleFrames(page, 4);

  const check = async label => page.evaluate(label => {
    const out = { cards: {}, overlaps: [] };
    const frames = [...document.querySelectorAll('.frame')];
    for (const frame of frames) {
      const text = frame.querySelector('.frame-desc-text');
      const desc = frame.querySelector('.frame-desc');
      const more = frame.querySelector('.frame-desc-more');
      const lineH = parseFloat(getComputedStyle(text).lineHeight);
      // Every shown line is whole: the block ends exactly on a line boundary.
      if (Math.abs(text.clientHeight / lineH - Math.round(text.clientHeight / lineH)) > 0.01) {
        throw new Error(`${label}: ${frame.dataset.id} shows a partial line`);
      }
      if (desc.scrollHeight > desc.clientHeight + 1) throw new Error(`${label}: ${frame.dataset.id} overflows its block`);
      out.cards[frame.dataset.id] = {
        lines: Math.round(text.clientHeight / lineH), full: Math.round(text.scrollHeight / lineH),
        more: more.hidden ? null : more.textContent, height: frame.offsetHeight
      };
    }
    const rect = f => ({ x: f.offsetLeft, y: f.offsetTop, w: f.offsetWidth, h: f.offsetHeight, id: f.dataset.id });
    const boxes = frames.map(rect);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.overlaps.push(a.id + ' x ' + b.id);
      }
    }
    // The branch arrow into a child lands on its top edge or its side, never inside a description.
    return out;
  }, label);

  let state = await check('collapsed');
  assert.deepEqual(state.overlaps, []);
  assert.equal(state.cards['base.html'].lines, 1);
  assert.ok(state.cards['A.html'].lines >= 3, 'a medium description wraps to all of its lines');
  assert.equal(state.cards['A.html'].lines, state.cards['A.html'].full, 'nothing of a medium description is hidden');
  assert.equal(state.cards['A.html'].more, null);
  assert.equal(state.cards['B.html'].lines, 4, 'a very long description folds to a few whole lines');
  assert.ok(state.cards['B.html'].full > 7);
  assert.equal(state.cards['B.html'].more, '더 보기');

  // Zoomed out, the cards still never overlap and the folded text stays whole.
  for (let i = 0; i < 4; i++) await page.click('#zoom-out');
  assert.deepEqual((await check('zoomed out')).overlaps, []);

  const before = state.cards['B.html'].height;
  await page.locator('[data-id="B.html"] .frame-desc-more').click();
  state = await check('expanded');
  assert.deepEqual(state.overlaps, [], 'opening a long description pushes the cards below it');
  assert.equal(state.cards['B.html'].lines, state.cards['B.html'].full);
  assert.equal(state.cards['B.html'].more, '접기');
  assert.ok(state.cards['B.html'].height > before);
  await page.locator('[data-id="B.html"] .frame-desc-more').click();
  assert.equal((await check('folded again')).cards['B.html'].height, before);

  // One by one, the caption below the prototype shows the same text.
  await page.click('#review-start');
  const caption = page.locator('#viewer-desc');
  await caption.waitFor();
  while (!(await page.locator('[data-id="B.html"].is-live').count())) await page.click('#viewer-next');
  assert.equal(await page.textContent('#viewer-desc-text'), long);
  assert.equal(await page.textContent('#viewer-desc-more'), '더 보기');
  await page.click('#viewer-desc-more');
  const shown = await page.evaluate(() => {
    const text = document.getElementById('viewer-desc-text');
    const box = document.getElementById('viewer-desc');
    const view = document.querySelector('.frame.is-live .frame-view').getBoundingClientRect();
    return { whole: text.scrollHeight <= text.clientHeight + 1, viewBottom: view.bottom, captionTop: box.getBoundingClientRect().top };
  });
  assert.ok(shown.whole, 'the expanded caption shows every line');
  assert.ok(shown.viewBottom <= shown.captionTop, 'the caption never covers the prototype');
  await page.click('#viewer-back');
  await caption.waitFor({ state: 'hidden' });

  // An exported review lays the descriptions out the same way.
  const file = join(dir, 'review.html');
  const downloaded = page.waitForEvent('download');
  await page.click('#tool-export');
  await (await downloaded).saveAs(file);
  await page.goto(pathToFileURL(file).href);
  await visibleFrames(page, 4);
  const exported = await check('exported');
  assert.deepEqual(exported.overlaps, []);
  assert.equal(exported.cards['A.html'].lines, exported.cards['A.html'].full);
  assert.equal(exported.cards['B.html'].more, '더 보기');
});

test('one by one, pins stay where they were left, open their comment, and new ones can be added and edited', async t => {
  const { page, root, fetchBoard } = await openBoard(t, false, { locale: 'ko-KR', lang: 'ko' });
  await writeFile(join(root, 'C.html'), '<title>C</title><meta name="canvas-width" content="600"><meta name="canvas-height" content="510"><button id="b" onclick="this.textContent=\'눌림\'" style="margin:200px">시안 버튼</button>');
  await visibleFrames(page, 1);
  const frame = page.locator('[data-id="C.html"]');
  const saved = apiSave(page);
  await frame.locator('.chip-note').click();
  const box = await frame.locator('.frame-view').boundingBox();
  await page.mouse.click(box.x + box.width * 0.05, box.y + box.height * 0.91);
  await page.fill('#note-input', '초기화 표시를 스위치로');
  await page.getByRole('button', { name: '메모 저장' }).click();
  await saved;

  // Where a pin sits, as a fraction of the prototype.
  const pinAt = index => page.evaluate(i => {
    const live = document.querySelector('[data-id="C.html"]');
    const pin = live.querySelectorAll('.pin')[i].getBoundingClientRect();
    const view = live.querySelector('.frame-view').getBoundingClientRect();
    return {
      x: (pin.x + pin.width / 2 - view.x) / view.width, y: (pin.y + pin.height / 2 - view.y) / view.height,
      visible: getComputedStyle(live.querySelectorAll('.pin')[i]).visibility === 'visible', size: pin.width
    };
  }, index);
  const onBoard = await pinAt(0);
  assert.ok(Math.abs(onBoard.x - 0.05) < 0.01 && Math.abs(onBoard.y - 0.91) < 0.01, 'the pin sits where it was clicked');

  await page.click('#review-start');
  await page.locator('[data-id="C.html"].is-live').waitFor();
  const viewed = await pinAt(0);
  assert.ok(viewed.visible, 'the pin shows while viewing one by one');
  assert.ok(Math.abs(viewed.x - onBoard.x) < 0.005 && Math.abs(viewed.y - onBoard.y) < 0.005, 'at the same place on the prototype');
  assert.ok(viewed.size < 20, 'at screen size, not magnified with the prototype');

  // The prototype still works, and a click on it never drops a pin by itself.
  const proto = page.frameLocator('[data-id="C.html"] iframe');
  await proto.locator('#b').click();
  assert.equal(await proto.locator('#b').textContent(), '눌림');
  assert.equal(await frame.locator('.pin').count(), 1);
  await page.locator('[data-id="C.html"].is-live').waitFor();

  await frame.locator('.pin').click();
  const bubble = frame.locator('.note.is-selected');
  await bubble.waitFor();
  assert.match(await bubble.textContent(), /초기화 표시를 스위치로/);
  await page.locator('[data-id="C.html"].is-live').waitFor();

  // Add a second pin from the viewer's note mode.
  const added = apiSave(page);
  await page.click('#viewer-note');
  const live = await frame.locator('.frame-view').boundingBox();
  await page.mouse.click(live.x + live.width * 0.7, live.y + live.height * 0.3);
  await page.fill('#note-input', '한 장씩 보기에서 남긴 메모');
  await page.getByRole('button', { name: '메모 저장' }).click();
  await added;
  assert.equal(await frame.locator('.pin').count(), 2);
  const second = await pinAt(1);
  assert.ok(second.visible && Math.abs(second.x - 0.7) < 0.01 && Math.abs(second.y - 0.3) < 0.01);

  // And edit it there.
  await frame.locator('.pin').nth(1).click();
  await frame.locator('.note.is-selected').getByRole('button', { name: '수정' }).click();
  const edited = apiSave(page);
  await page.fill('#note-input', '고친 메모');
  await page.getByRole('button', { name: '메모 저장' }).click();
  await edited;
  await page.locator('[data-id="C.html"].is-live').waitFor();
  const notes = (await fetchBoard()).frames[0].notes.map(n => n.text).sort();
  assert.deepEqual(notes, ['고친 메모', '초기화 표시를 스위치로']);
});

test('send to agent: set the webhook on the hub page, send from either view, and retry after a failure', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const { createServer } = await import('node:http');
  const fs = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-agent-e2e-'));
  const folder = join(dir, 'worker', 'prototypes', 'search');
  const calls = [];
  let reply = 200;
  const hook = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body));
    res.writeHead(reply).end();
  }).listen(0, '127.0.0.1');
  await new Promise(r => hook.once('listening', r));
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    hook.closeAllConnections();
    await new Promise(r => hook.close(r));
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await fs.mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'A.html'), '<title>A</title><p>a</p>');
  await writeFile(join(folder, 'B.html'), '<title>B</title><p>b</p>');
  await addBoard(join(dir, 'boards'), 'search', folder, { item: 5 });
  hub = await startHub({ root: join(dir, 'boards'), port: 0, lang: 'ko', cooldown: 0 });
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR' })).newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(hub.url + '/b/search/');
  await visibleFrames(page, 2);
  const tools = page.locator('#review-tools .agent');
  const button = tools.locator('.agent-send');
  await button.waitFor();
  assert.equal(await button.textContent(), '에이전트에게 보내기');
  assert.equal(await button.isDisabled(), true);

  const saved = apiSave(page);
  await page.locator('.frame').first().locator('.chip-adopt').click();
  await saved;
  await page.waitForFunction(() => document.querySelector('#review-tools .agent-count').textContent === '1');
  assert.equal(await button.getAttribute('aria-label'), '에이전트에게 보내기 · 새 피드백 1개');
  // No webhook yet: the press says where to set it.
  await button.click();
  await tools.locator('.agent-result.is-error').waitFor();
  assert.match(await tools.locator('.agent-result').textContent(), /보드 목록의 ⚙ 설정에서/);

  const list = await page.context().newPage();
  await list.goto(hub.url + '/');
  await list.click('#settings-toggle');
  await list.fill('#webhook', `http://127.0.0.1:${hook.address().port}/hook/abcd1234`);
  await list.click('#webhook-form button[type=submit]');
  await list.waitForFunction(() => document.getElementById('webhook-state').textContent.includes('끝 1234'));
  assert.equal(await list.inputValue('#webhook'), '');
  await list.reload();
  assert.match(await list.locator('#webhook-state').textContent(), /^설정되어 있어요 · 끝 1234$/);
  assert.ok(!(await list.content()).includes('abcd1234'));
  await list.close();

  await button.click();
  // In the board view the progress panel shows the result instead of a note under the button.
  await page.locator('#agent-panel .agent-step.is-done').waitFor();
  assert.equal(await page.locator('#agent-panel-state').textContent(), '보냈어요');
  assert.equal(await tools.locator('.agent-result').textContent(), '보냈어요');
  assert.equal(await tools.locator('.agent-result').isHidden(), true);
  assert.equal(await button.isDisabled(), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].board, 'search');
  assert.equal(calls[0].item, 5);

  // One by one: the same button sits in the viewer bar.
  await page.locator('#review-start').click();
  const bar = page.locator('#viewer .agent');
  await bar.waitFor();
  assert.equal(await bar.locator('.agent-send').isDisabled(), true);
  const next = apiSave(page);
  await page.click('#viewer-actions [data-status=reject]');
  await next;
  await page.waitForFunction(() => !document.querySelector('#viewer .agent-send').disabled);
  reply = 503;
  await bar.locator('.agent-send').click();
  await bar.locator('.agent-result.is-error').waitFor();
  assert.equal(await bar.locator('.agent-result').textContent(), '웹훅이 오류를 돌려줬어요 (503)');
  assert.equal(await bar.locator('.agent-label').textContent(), '다시 시도');
  reply = 200;
  await bar.locator('.agent-send').click();
  await bar.locator('.agent-result.is-ok').waitFor();
  assert.equal(await bar.locator('.agent-label').textContent(), '에이전트에게 보내기');
  assert.equal(calls.length, 3);
  assert.match(calls[2].new_feedback, /제외 \[reject\]/);
});

test('the send button stays hidden outside the hub', async t => {
  const { page } = await openBoard(t, true);
  await visibleFrames(page, 14);
  await page.waitForTimeout(600);
  assert.equal(await page.locator('[data-agent]').first().isHidden(), true);
  assert.equal(await page.locator('#viewer [data-agent]').isHidden(), true);
});

test('agent progress: the panel follows each send, and new prototypes raise a flag and ribbons', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const { reportStatus } = await import('../lib/notify.mjs');
  const { createServer } = await import('node:http');
  const fs = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-trail-e2e-'));
  const root = join(dir, 'boards');
  const folder = join(dir, 'worker', 'prototypes', 'search');
  const hook = createServer((req, res) => { req.resume(); req.on('end', () => res.writeHead(200).end()); }).listen(0, '127.0.0.1');
  await new Promise(r => hook.once('listening', r));
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    hook.closeAllConnections();
    await new Promise(r => hook.close(r));
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await fs.mkdir(folder, { recursive: true });
  const old = new Date(Date.now() - 3600 * 1000);
  for (const name of ['A', 'B']) {
    await writeFile(join(folder, name + '.html'), `<title>${name}</title><p>${name}</p>`);
    await fs.utimes(join(folder, name + '.html'), old, old);
  }
  await addBoard(root, 'search', folder, { item: 5 });
  await writeFile(join(root, '.hub-secrets.json'), JSON.stringify({ webhook: `http://127.0.0.1:${hook.address().port}/hook` }));
  hub = await startHub({ root, port: 0, lang: 'ko', cooldown: 0 });
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR' })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(hub.url + '/b/search/');
  await visibleFrames(page, 2);
  assert.equal(await page.locator('#agent-panel').isHidden(), true, 'nothing sent yet');

  const saved = apiSave(page);
  await page.locator('.frame').first().locator('.chip-adopt').click();
  await saved;
  await page.waitForFunction(() => !document.querySelector('#review-tools .agent-send').disabled);
  await page.click('#review-tools .agent-send');
  const panel = page.locator('#agent-panel');
  await panel.locator('.agent-step.is-done').waitFor();
  const steps = () => panel.locator('.agent-steps').first().locator('.agent-step').evaluateAll(items =>
    items.map(li => li.className.replace('agent-step ', '') + ':' + li.firstChild.textContent));
  assert.deepEqual(await steps(), ['is-done:보냈어요', 'is-todo is-now:에이전트가 받았어요', 'is-todo:워커에게 넘겼어요', 'is-todo:새 시안이 올라왔어요']);
  assert.equal(await panel.evaluate(p => p.classList.contains('is-live')), true);

  // The agent reports; the panel picks it up on reload (and by polling while open).
  await reportStatus(root, 'search', { state: 'received' });
  await reportStatus(root, 'search', { state: 'routed', text: 'hello 워커' });
  await page.reload();
  await visibleFrames(page, 2);
  await panel.locator('.agent-said').waitFor();
  assert.equal(await panel.locator('.agent-said').textContent(), 'hello 워커');
  assert.deepEqual((await steps()).slice(0, 3), ['is-done:보냈어요', 'is-done:에이전트가 받았어요', 'is-done:워커에게 넘겼어요']);

  // A worker uploads a new prototype while the board is open.
  await writeFile(join(folder, 'C.html'), '<title>C</title><p>new</p>');
  await page.locator('#fresh-flag').waitFor();
  assert.equal(await page.locator('#fresh-flag-text').textContent(), '새 시안이 올라왔어요 · 1개');
  const fresh = page.locator('.frame.is-fresh');
  assert.equal(await fresh.count(), 1);
  assert.equal(await fresh.getAttribute('data-id'), 'C.html');
  await panel.locator('.agent-step.is-updated').waitFor();
  assert.match(await panel.locator('.agent-step.is-updated').textContent(), /^새 시안이 올라왔어요 · 1개C/);
  assert.equal(await panel.evaluate(p => p.classList.contains('is-live')), false);

  await page.click('#fresh-flag-go');
  assert.equal(await page.locator('#fresh-flag').isHidden(), true);
  await fresh.locator('.frame-bar').click();
  assert.equal(await page.locator('.frame.is-fresh').count(), 0);

  // The panel folds and stays folded.
  await page.click('#agent-panel-toggle');
  assert.equal(await page.locator('#agent-panel-body').isHidden(), true);
  await page.reload();
  await visibleFrames(page, 3);
  await panel.waitFor();
  assert.equal(await page.locator('#agent-panel-body').isHidden(), true);
  assert.equal(await page.locator('#agent-panel-state').textContent(), '새 시안이 올라왔어요 · 1개');
  assert.equal(await page.locator('#fresh-flag').isHidden(), true, 'an update is announced once per browser');
});

test('embedded with ?embed=1 a board has no board list, still records it as read, and keeps every review tool', async t => {
  const { addBoard, startHub } = await import('../lib/hub.mjs');
  const { createServer } = await import('node:http');
  const fs = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'html-canvas-embed-e2e-'));
  const root = join(dir, 'boards');
  const hook = createServer((req, res) => { req.resume(); req.on('end', () => res.writeHead(200).end()); }).listen(0, '127.0.0.1');
  await new Promise(r => hook.once('listening', r));
  const errors = [];
  let hub, browser;
  t.after(async () => {
    await browser?.close();
    await hub?.close();
    hook.closeAllConnections();
    await new Promise(r => hook.close(r));
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const folder = join(dir, 'search');
  const old = new Date(Date.now() - 3600 * 1000);
  for (const name of ['search', 'nav']) {
    await fs.mkdir(join(dir, name), { recursive: true });
    for (const file of ['A', 'B']) {
      await writeFile(join(dir, name, file + '.html'), `<title>${file}</title><p>${name} ${file}</p>`);
      await fs.utimes(join(dir, name, file + '.html'), old, old);
    }
    await addBoard(root, name, join(dir, name));
  }
  await writeFile(join(root, '.hub-secrets.json'), JSON.stringify({ webhook: `http://127.0.0.1:${hook.address().port}/hook` }));
  hub = await startHub({ root, port: 0, lang: 'ko', cooldown: 0 });
  const boards = async () => Object.fromEntries((await (await fetch(hub.url + '/api/boards')).json()).map(b => [b.name, b]));
  assert.equal((await boards()).search.unread, true, 'never opened');

  browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR' })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  // Without the trailing slash the redirect keeps the parameter.
  await page.goto(hub.url + '/b/search?embed=1');
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/b/search/?embed=1');
  await visibleFrames(page, 2);

  // Opening it embedded still marks it read for every browser and the menu bar app.
  for (let i = 0; i < 50 && (await boards()).search.unread; i++) await new Promise(r => setTimeout(r, 100));
  const seen = (await boards()).search;
  assert.equal(seen.unread, false);
  assert.equal(typeof seen.seenAt, 'string');
  assert.equal((await boards()).nav.unread, true, 'other boards are untouched');

  // No list, no toggle, and the canvas and floating chrome use the whole width.
  assert.equal(await page.locator('#lnb, .lnb-toggle').count(), 0);
  const html = await page.evaluate(() => [...document.documentElement.classList]);
  assert.ok(html.includes('is-embed'));
  assert.ok(!html.includes('has-lnb'));
  assert.ok((await page.locator('#strip').boundingBox()).x < 30);
  assert.ok((await page.locator('.frame').first().boundingBox()).x < 254);
  await page.keyboard.press('[');
  await page.keyboard.press('ControlOrMeta+Backslash');
  assert.equal(await page.locator('#lnb').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('lnb-collapsed')), false);

  // Decisions, "send to agent" and its progress panel work as in the hub.
  const saved = apiSave(page);
  await page.locator('.frame').first().locator('.chip-adopt').click();
  await saved;
  await page.waitForFunction(() => !document.querySelector('#review-tools .agent-send').disabled);
  await page.click('#review-tools .agent-send');
  await page.locator('#agent-panel .agent-step.is-done').waitFor();
  const state = JSON.parse(await readFile(join(folder, '.html-canvas', 'state.json'), 'utf8'));
  assert.equal(state.frames['A.html'].status, 'adopt');

  // A new prototype raises the banner, and stays read because the board is on screen.
  await writeFile(join(folder, 'C.html'), '<title>C</title><p>new</p>');
  await page.locator('#fresh-flag').waitFor();
  await visibleFrames(page, 3);
  for (let i = 0; i < 50 && (await boards()).search.unread; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal((await boards()).search.unread, false);

  // One by one: centred in the whole window, address unchanged.
  await page.getByRole('button', { name: /한 장씩/ }).click();
  await page.locator('#viewer').waitFor({ state: 'visible' });
  const view = await page.locator('.frame.is-live .frame-view').boundingBox();
  assert.ok(Math.abs(view.x + view.width / 2 - 1280 / 2) < 3);
  assert.equal(new URL(page.url()).search, '?embed=1');
  assert.equal(await page.locator('#viewer .agent-send').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#lnb').count(), 0);
});
