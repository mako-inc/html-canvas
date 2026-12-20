// Rebuild the README from the files that the CLI actually serves. Requires
// Chrome, cwebp and zip. No fonts, services or artwork are fetched at render time.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, copyFile, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { writeDemo } from '../examples/sidebar/index.mjs';
import { buildPortable } from '../lib/portable.mjs';
import { createStore } from '../lib/store.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'html-canvas-docs-'));
const folder = join(temporary, '山岚手记');
// Match Chrome's native screen scale to Playwright's viewport scale. Otherwise
// some headless builds lay out sandboxed srcdoc frames at half their CSS size.
const scale = 2;
let browser;
const output = join(project, 'docs');

async function open(file, width, height, query = '') {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale, offline: true, locale: 'zh-CN' });
  page.setDefaultTimeout(8000);
  await page.goto(pathToFileURL(file).href + query);
  return page;
}

async function ready(page, total) {
  await page.waitForFunction(n => document.querySelectorAll('iframe[srcdoc]').length === n, total);
  if (page.frames().length !== total + 1) throw new Error('Unexpected number of frames');
  for (const frame of page.frames()) {
    if (frame !== page.mainFrame()) {
      await frame.locator('button').first().waitFor({ state: 'attached' });
      const element = await frame.frameElement();
      const expected = await element.evaluate(el => [el.clientWidth, el.clientHeight]);
      const actual = await frame.evaluate(() => [innerWidth, innerHeight]);
      if (expected.some((n, i) => Math.abs(n - actual[i]) > 1)) {
        throw new Error('Frame size mismatch. Expected ' + expected.join('×') + ', got ' + actual.join('×'));
      }
    }
    await frame.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, image => image.decode()));
    });
  }
}

async function cover(board, lang) {
  const page = await open(join(project, 'scripts/readme/cover.html'), 1280, 942, '?' + lang);
  const fragments = ['#draft', '#search iframe', '#rows iframe', '#panel iframe', '#final'];
  const selected = board.frames.filter(f => f.status === 'adopt');
  if (selected.map(f => f.id.split('/').at(-1)).join() !== 'B.html,B.html,D.html,final.html') {
    throw new Error('Update the cover to match the current picks');
  }
  selected.unshift(board.frames.find(f => f.id === 'base.html'));
  for (const [i, selector] of fragments.entries()) {
    await page.locator(selector).evaluate((frame, html) => { frame.srcdoc = html; }, selected[i].html);
  }
  await ready(page, fragments.length);
  const screenshot = await page.screenshot();
  const dest = join(output, 'cover-' + lang + '.webp');
  execFileSync('cwebp', ['-quiet', '-q', '91', '-sharp_yuv', '-m', '6', '-o', dest, '--', '-'], { input: screenshot });
  await page.close();
}

async function offlinePack(board) {
  const files = ['HTML-Canvas.html', 'Blank.html', 'Shanlan.html', 'LICENSE'];
  const blank = { name: '原型画布', revision: '', frames: [] };
  await writeFile(join(temporary, files[0]), await buildPortable(board));
  await writeFile(join(temporary, files[1]), await buildPortable(blank));
  await copyFile(join(folder, 'final.html'), join(temporary, files[2]));
  await copyFile(join(project, 'LICENSE'), join(temporary, files[3]));
  // Set stable dates and omit machine-specific metadata from the archive.
  const timestamp = Date.UTC(2026, 11, 19) / 1000;
  for (const file of files) await utimes(join(temporary, file), timestamp, timestamp);
  execFileSync('zip', ['-Xq9', 'html-canvas.zip', ...files], { cwd: temporary, env: { ...process.env, TZ: 'UTC' } });
  await copyFile(join(temporary, 'html-canvas.zip'), join(output, 'html-canvas.zip'));
  return join(temporary, files[0]);
}

try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--force-device-scale-factor=' + scale] });
  await mkdir(output, { recursive: true });
  await writeDemo(folder);
  const board = await createStore(folder).read();
  const demo = await offlinePack(board);
  for (const lang of ['en', 'zh']) await cover(board, lang);
  const page = await open(demo, 1520, 940);
  await ready(page, board.frames.length);
  await page.screenshot({ path: join(output, 'sidebar.png') });
  await page.close();
  console.log('Rendered the README covers, full board and offline examples in docs/');
} finally {
  await browser?.close();
  await rm(temporary, {recursive: true, force: true});
}
