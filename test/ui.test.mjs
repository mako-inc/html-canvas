import { test as it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeDemo } from '../examples/sidebar/index.mjs';
import { createStore } from '../lib/store.mjs';


await import('../web/app.js');
const api = globalThis.__CANVAS_INTERNALS__;
const { constants: C } = api;

const rectsOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function assertNoOverlap(L) {
  for (let i = 0; i < L.items.length; i++) {
    for (let j = i + 1; j < L.items.length; j++) {
      const a = L.items[i], b = L.items[j];
      const ra = { x: a.x, y: a.y, w: a.w, h: a.cardH };
      const rb = { x: b.x, y: b.y, w: b.w, h: b.cardH };
      assert.equal(rectsOverlap(ra, rb), false, a.id + ' overlaps ' + b.id);
    }
  }
  for (const head of L.heads) {
    const band = { x: head.x, y: head.y, w: 24 + 10 + head.title.length * 24, h: 34 };
    for (const item of L.items) {
      const r = { x: item.x, y: item.y, w: item.w, h: item.cardH };
      assert.equal(rectsOverlap(band, r), false, 'group title overlaps ' + item.id);
    }
  }
  for (const item of L.items) {
    assert.ok(item.x >= 0 && item.y >= 0, item.id + ' starts inside the board');
    assert.ok(item.x + item.w <= L.width && item.y + item.cardH <= L.height, item.id + ' fits the board');
  }
}

function frame(id, extra = {}) {
  return Object.assign({
    id, title: id, group: id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '',
    html: '<!doctype html><p>' + id + '</p>', width: 1280, height: 800,
    parent: null, description: '一句话理由', status: 'keep', x: null, y: null, notes: []
  }, extra);
}

it('viewer sources stay portable and inert', async () => {
  const [js, css, html] = await Promise.all([
    readFile(new URL('../web/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../web/style.css', import.meta.url), 'utf8'),
    readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  ]);
  assert.equal(/<\/script/i.test(js), false, 'no literal script end tag in app.js');
  assert.equal(js.includes('<' + '!--'), false, 'no comment opener in app.js');
  assert.equal(/<\/style/i.test(css), false, 'no style end tag in style.css');
  assert.equal(html.split('<link rel="stylesheet" href="style.css">').length - 1, 1);
  assert.equal(html.split('<script src="app.js"></script>').length - 1, 1);
  assert.ok(html.indexOf('<script src="app.js"></script>') > html.indexOf('id="stage"'));
  assert.equal(/https?:\/\//.test(html + css), false, 'no remote assets');
  assert.equal(/(^|\n)\s*(import|export)\s/.test(js), false, 'no module syntax');
  assert.equal(/require\(/.test(js), false, 'no require');
});

async function demo(t) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeDemo(root);
  return createStore(root).read();
}

it('display size keeps small frames native and scales ordinary pages', () => {
  assert.deepEqual(api.displaySize(320, 620), { w: 320, h: 620, nw: 320, nh: 620, scale: 1 });
  assert.deepEqual(api.displaySize(360, 470), { w: 360, h: 470, nw: 360, nh: 470, scale: 1 });
  const big = api.displaySize(1280, 800);
  assert.equal(big.w, 640);
  assert.equal(big.h, 400);
  assert.ok(big.scale < 1);
  const tall = api.displaySize(400, 3000);
  assert.ok(tall.h <= C.DISPLAY_MAX_H && tall.w <= C.DISPLAY_MAX_W);
});

it('group titles drop numeric prefixes', () => {
  assert.deepEqual(api.splitGroup('01-Search'), { number: 1, title: 'Search' });
  assert.deepEqual(api.splitGroup('02_列表与图标'), { number: 2, title: '列表与图标' });
  assert.deepEqual(api.splitGroup('3 侧边栏'), { number: 3, title: '侧边栏' });
  assert.deepEqual(api.splitGroup('plain'), { number: null, title: 'plain' });
  assert.deepEqual(api.splitGroup(''), { number: null, title: '' });
});

it('the bundled demo lays out without overlap', async t => {
  const board = await demo(t);
  assert.equal(board.frames.length, 14);
  const base = board.frames.find(f => f.id === 'base.html');
  assert.equal(base.width, 320);
  assert.equal(base.height, 620);
  assert.equal(base.group, '');
  const groups = new Map();
  for (const f of board.frames) {
    if (f.id === 'base.html' || f.id === 'final.html') continue;
    assert.equal(f.parent, 'base.html');
    assert.equal(f.width, 340);
    if (!groups.has(f.group)) groups.set(f.group, []);
    groups.get(f.group).push(f);
  }
  assert.deepEqual([...groups.keys()], ['01-搜索手记', '02-列表与图标', '03-整体侧边栏']);
  assert.deepEqual([...groups.values()].map(g => g.length), [4, 4, 4]);
  assert.deepEqual([...groups.values()].map(g => g[0].height), [208, 208, 492]);
  for (const f of board.frames) {
    assert.ok(f.description.length > 0 && f.description.length <= 45, f.id + ' caption length');
  }
  assert.equal(board.frames.filter(f => f.status === 'adopt').length, 4);
  assert.equal(board.frames.filter(f => f.status === 'reject').length, 1);
  assert.equal(board.frames.filter(f => f.status === 'keep').length, 9);
  assert.equal(board.frames.reduce((n, f) => n + f.notes.length, 0), 3);

  const L = api.computeLayout(board.frames);
  assertNoOverlap(L);
  assert.deepEqual(L.heads.map(h => [h.number, h.title]), [[1, '搜索手记'], [2, '列表与图标'], [3, '整体侧边栏']]);
  assert.equal(L.items.filter(i => i.anchorId).length, 1);
  const baseBox = L.byId.get('base.html');
  assert.equal(baseBox.x, C.PAD);
  for (const item of L.items) {
    if (item.id === 'base.html') continue;
    assert.ok(item.x >= baseBox.x + baseBox.w + C.GUTTER - 1, item.id + ' sits right of the base');
  }
  const rawFinal = board.frames.find(f => f.id === 'final.html');
  assert.equal(rawFinal.x, null);
  assert.equal(rawFinal.y, null);
  const final = L.byId.get('final.html');
  const finalParents = ['01-搜索手记/B.html', '02-列表与图标/B.html', '03-整体侧边栏/D.html'];
  assert.deepEqual(final.parentIds, finalParents);
  assert.equal(final.depth, 2);
  assert.deepEqual([final.nw, final.nh], [1180, 780]);
  for (const pid of finalParents) {
    const panel = L.byId.get(pid);
    assert.ok(final.x > panel.x + panel.w, 'the finished page sits beyond ' + pid);
  }
  assert.equal(L.wires.filter(w => w.arrow).length, 15);
  for (const w of L.wires) {
    if (w.d) assert.match(w.d, /^[MVHQLZC0-9\-. ]+$/);
  }
  assert.ok(L.width > 1900 && L.height > 1300 && L.height < L.width, 'board is wide and vertically compact');
});

it('fit on load keeps every card clear of the floating chrome', async t => {
  const L = api.computeLayout((await demo(t)).frames);
  for (const [vw, vh] of [[1440, 900], [1280, 800], [1600, 1000], [1024, 768]]) {
    const chrome = [
      { x: 14, y: 14, w: 320, h: 38 },
      { x: 14, y: vh - 54, w: 320, h: 40 },
      { x: vw - 226, y: vh - 158, w: 212, h: 144 }
    ];
    const cam = api.bestFit(L.width, L.height, vw, vh, L.items, chrome);
    assert.ok(cam.scale > 0.35, 'readable scale at ' + vw + 'x' + vh);
    for (const item of L.items) {
      const r = {
        x: item.x * cam.scale + cam.x, y: item.y * cam.scale + cam.y,
        w: item.w * cam.scale, h: item.cardH * cam.scale
      };
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= vw && r.y + r.h <= vh, item.id + ' visible at ' + vw);
      for (const c of chrome) {
        assert.equal(rectsOverlap(r, c), false, item.id + ' under chrome at ' + vw + 'x' + vh);
      }
    }
  }
});

it('ordinary 1280x800 files group sensibly', () => {
  const frames = [
    frame('base.html', { width: 1280, height: 800 }),
    frame('01-home/A.html', { parent: 'base.html' }),
    frame('01-home/B.html', { parent: 'base.html' }),
    frame('02-detail/A.html', { parent: 'base.html' }),
    frame('02-detail/B.html', { parent: 'base.html' }),
    frame('02-detail/C.html', { parent: 'base.html' })
  ];
  const L = api.computeLayout(frames);
  assertNoOverlap(L);
  assert.deepEqual(L.heads.map(h => h.title), ['home', 'detail']);
  assert.equal(L.items.filter(i => i.w === 640).length, 6);
  assert.equal(L.wires.filter(w => w.arrow).length, 5);
  const rowY = new Set(L.items.filter(i => i.id !== 'base.html').map(i => i.y));
  assert.equal(rowY.size, 3, 'two desktop screens per row');
});

it('frames without a parent still group, with no branches', () => {
  const frames = ['a.html', 'b.html', '01-x/c.html', '01-x/d.html'].map(id => frame(id));
  const L = api.computeLayout(frames);
  assertNoOverlap(L);
  assert.equal(L.wires.length, 0);
  assert.deepEqual(L.heads.map(h => h.title), ['x']);
  assert.equal(L.items.filter(i => i.w === 640).length, 4);
});

it('deeper relationships and cycles stay safe', () => {
  const deep = api.computeLayout([
    frame('base.html', { width: 360, height: 200 }),
    frame('01-a/A.html', { parent: 'base.html', width: 360, height: 200 }),
    frame('02-b/B.html', { parent: '01-a/A.html', group: '02-b', width: 360, height: 200 })
  ]);
  assertNoOverlap(deep);
  assert.ok(deep.wires.some(w => w.d && w.d.includes('Q')), 'elbow wire for the grandchild');
  const cyclic = api.computeLayout([
    frame('a.html', { parent: 'b.html', width: 360, height: 200 }),
    frame('b.html', { parent: 'a.html', width: 360, height: 200 })
  ]);
  assertNoOverlap(cyclic);
  const orphan = api.computeLayout([frame('a.html', { parent: 'missing.html', width: 360, height: 200 })]);
  assertNoOverlap(orphan);
  assert.equal(api.computeLayout([]).items.length, 0);
});

it('persisted positions win and wires follow', () => {
  const frames = [
    frame('base.html', { width: 320, height: 200 }),
    frame('01-a/A.html', { parent: 'base.html', width: 360, height: 200, x: 900, y: 600 }),
    frame('01-a/B.html', { parent: 'base.html', width: 360, height: 200 })
  ];
  const L = api.computeLayout(frames);
  const moved = L.byId.get('01-a/A.html');
  assert.deepEqual([moved.x, moved.y], [900, 600]);
  assertNoOverlap(L);
  assert.ok(L.width >= 900 + 360);
  const reset = api.computeLayout(frames.map(f => (f.id === '01-a/A.html' ? { ...f, x: null, y: null } : f)));
  assert.notEqual(reset.byId.get('01-a/A.html').x, 900);
});

it('zoom keeps the world point under the cursor', () => {
  const cam = { x: 120, y: -40, scale: 0.6 };
  const next = api.zoomAt(cam, 700, 300, 1.4);
  const wx = (700 - cam.x) / cam.scale, wy = (300 - cam.y) / cam.scale;
  assert.ok(Math.abs((700 - next.x) / next.scale - wx) < 1e-9);
  assert.ok(Math.abs((300 - next.y) / next.scale - wy) < 1e-9);
  assert.equal(api.zoomAt(cam, 0, 0, 99).scale, C.ZOOM_MAX);
  assert.equal(api.zoomAt(cam, 0, 0, 0.0001).scale, C.ZOOM_MIN);
  const fit = api.fitCamera(2000, 1400, 1440, 900);
  assert.ok(fit.scale <= 1 && 2000 * fit.scale <= 1440 && 1400 * fit.scale <= 900);
  const roomy = api.bestFit(2000, 1400, 1440, 900);
  const tight = api.fitCamera(2000, 1400, 1440, 900, C.FIT_PADS[1]);
  assert.ok(roomy.scale >= tight.scale, 'never worse than the minimap-safe padding');
  assert.ok(2000 * roomy.scale + roomy.x <= 1440 && 1400 * roomy.scale + roomy.y <= 900);
});

it('sticky notes stay inside their card', () => {
  const inside = api.placeNote(40, 60, 168, 60, 360, 284);
  assert.ok(inside.left >= 0 && inside.top >= 0 && inside.left + 168 <= 360 && inside.top + 60 <= 284);
  const edge = api.placeNote(350, 10, 168, 60, 360, 284);
  assert.ok(edge.left + 168 <= 360 && edge.top >= 0);
  const tiny = api.placeNote(10, 10, 168, 60, 120, 90);
  assert.equal(tiny.left, (120 - 168) / 2);
  assert.ok(Math.abs(tiny.ax - 10) < 1e-9);
});

it('standalone snapshot re-saves edited boards safely', () => {
  const board = { name: 'X', revision: 'r', frames: [frame('a.html', { html: '<p>1 < 2 </' + 'script>' })] };
  const tpl = '<!doctype html><!-- html-canvas:standalone --><html><body>' +
    '<script id="canvas-data" type="application/json">{"old":true}</' + 'script>' +
    '<script id="canvas-runtime">runtime</' + 'script></body></html>';
  const out = api.serializeStandalone(tpl, board);
  const open = '<script id="canvas-data" type="application/json">';
  const start = out.indexOf(open) + open.length;
  const end = out.indexOf('<' + '/script>', start);
  const data = out.slice(start, end);
  assert.equal(data.includes('<'), false, 'every < is escaped');
  assert.deepEqual(JSON.parse(data), board);
  assert.ok(out.startsWith('<!doctype html><!-- html-canvas:standalone -->'));
  assert.ok(out.includes('<script id="canvas-runtime">runtime</' + 'script>'));
  assert.equal(api.serializeStandalone('no data block', board), null);
  assert.equal(api.serializeStandalone(null, board), null);
  assert.equal(api.escapeForScript('a<b'), 'a\\u003cb');
});

it('a conflict blocks overwriting until the reviewer explicitly chooses their own edits', async () => {
  const calls = [];
  let revision = 'r1';
  let local = { name: 'T', revision, frames: [frame('a.html'), frame('b.html')] };
  let conflicts = 0, choose;
  const errors = [];
  const saver = api.createSaver({
    auto: false,
    getRevision: () => revision,
    post: async (payload) => {
      calls.push(JSON.parse(JSON.stringify(payload)));
      if (calls.length === 1) { const err = new Error('stale'); err.status = 409; throw err; }
      revision = 'r2';
      return { name: 'T', revision, frames: local.frames.map(f => ({ ...f, ...payload.changes.find(c => c.id === f.id) })) };
    },
    reload: async () => ({ name: 'T', revision: 'r2', frames: [frame('a.html', { description: '别人改的' }), frame('b.html')] }),
    apply: board => {
      local = board;
      revision = board.revision;
    },
    onConflict: (_, resolve) => { conflicts++; choose = resolve; },
    onError: (err) => errors.push(err)
  });

  saver.mark('a.html', { status: 'adopt' });
  saver.mark('a.html', { x: 10, y: 20 });
  saver.mark('b.html', { notes: [{ id: 'n1', x: 0.5, y: 0.5, text: '好' }] });
  assert.equal(saver.isBusy(), true);
  assert.equal(await saver.flush(), false);
  assert.equal(calls.length, 1);
  assert.equal(conflicts, 1);
  assert.ok(saver.isBusy());
  await choose(true);
  assert.equal(calls.length, 2, 'retried once after the conflict');
  assert.deepEqual(calls[0].changes, [
    { id: 'a.html', status: 'adopt', x: 10, y: 20 },
    { id: 'b.html', notes: [{ id: 'n1', x: 0.5, y: 0.5, text: '好' }] }
  ]);
  assert.equal(calls[0].revision, 'r1');
  assert.equal(calls[1].revision, 'r2', 'retry uses the reloaded revision');
  assert.equal(local.frames[0].status, 'adopt');
  assert.equal(local.frames[0].description, '别人改的', 'other edits are kept');
  assert.equal(saver.isBusy(), false);
  assert.equal(errors.length, 0);
});

it('a failed save keeps the edits for the next attempt', async () => {
  let attempts = 0;
  const saver = api.createSaver({
    auto: false,
    getRevision: () => 'r1',
    post: async () => { attempts++; const err = new Error('offline'); err.status = 500; throw err; },
    reload: async () => { throw new Error('unreachable'); },
    apply: () => {},
    onConflict: () => {},
    onError: () => {}
  });
  saver.mark('a.html', { status: 'reject' });
  assert.equal(await saver.flush(), false);
  assert.equal(attempts, 1);
  assert.deepEqual([...saver.dirty.entries()], [['a.html', { status: 'reject' }]]);
});

it('frames and notes are normalized defensively', () => {
  const f = api.normalizeFrame({ id: 'a.html', status: 'nope', x: '12', y: '', notes: [{ text: 'ok', x: 4, y: -1 }, { text: '' }] }, 0);
  assert.equal(f.status, 'keep');
  assert.deepEqual([f.x, f.y], [12, null]);
  assert.equal(f.notes.length, 1);
  assert.deepEqual([f.notes[0].x, f.notes[0].y], [1, 0]);
  assert.ok(f.notes[0].id);
  assert.equal(api.normalizeFrame(null, 3).id, 'frame-3');
  assert.deepEqual(api.normalizeFrame({ id: 'm.html', parent: 'a.html, b.html，c.html, a.html,  ' }, 0).parents, ['a.html', 'b.html', 'c.html']);
  assert.equal(api.normalizeFrame({ id: 'm.html', parent: 'a.html, b.html' }, 0).parent, 'a.html');
  assert.deepEqual(api.normalizeFrame({ id: 'm.html', parents: ['x.html', ' y.html ', 'x.html', '', null] }, 0).parents, ['x.html', 'y.html']);
  assert.deepEqual(api.normalizeFrame({ id: 'm.html', parents: [], parent: 'fallback.html' }, 0).parents, ['fallback.html']);
  assert.deepEqual(api.normalizeFrame({ id: 'm.html' }, 0).parents, []);
  const ids = new Set(Array.from({ length: 500 }, () => api.newNoteId()));
  assert.equal(ids.size, 500);
});

it('multi-parent convergence lays out in a right column with spread entry arrows', () => {
  const frames = [frame('base.html', { width: 320, height: 620 })];
  const groups = [
    ['01-搜索手记', 208],
    ['02-列表与图标', 208],
    ['03-整体侧边栏', 492]
  ];
  for (const [g, h] of groups) {
    for (const v of ['A', 'B', 'C', 'D']) {
      frames.push(frame(g + '/' + v + '.html', { parent: 'base.html', width: 340, height: h }));
    }
  }
  const parents = ['01-搜索手记/B.html', '02-列表与图标/B.html', '03-整体侧边栏/D.html'];
  frames.push(frame('final.html', {
    parents,
    width: 1180,
    height: 780,
    status: 'adopt',
    x: null,
    y: null
  }));

  const L = api.computeLayout(frames);
  assertNoOverlap(L);
  const final = L.byId.get('final.html');
  assert.equal(final.depth, 2);
  assert.deepEqual(final.parentIds, parents);
  assert.equal(final.parentId, parents[0]);
  const r1Right = Math.max(...L.items.filter(i => i.depth === 1).map(i => i.x + i.w));
  assert.ok(final.x >= r1Right + C.GUTTER, 'final sits one gutter right of round 1');

  const meanParentY = parents
    .map(id => L.byId.get(id))
    .reduce((sum, p) => sum + p.y + p.cardH / 2, 0) / parents.length;
  const finalCenterY = final.y + final.cardH / 2;
  assert.ok(Math.abs(finalCenterY - meanParentY) <= 1, 'final aligns to mean parent center Y');

  const arrows = L.wires.filter(w => w.arrow);
  assert.equal(arrows.length, 15, '12 round-1 arrows + 3 merge arrows');
  const mergeArrows = arrows.filter(w => w.arrow[0] === final.x && w.angle === -90);
  assert.equal(mergeArrows.length, 3, 'all 3 parent wires enter final on the left edge');
  const ys = mergeArrows.map(w => w.arrow[1]).sort((a, b) => a - b);
  assert.ok(ys[1] - ys[0] > 40 && ys[2] - ys[1] > 40, 'incoming arrows are vertically separated');
  assert.ok(ys[0] >= final.y + final.cardH * 0.2 && ys[2] <= final.y + final.cardH * 0.8);
  for (const w of L.wires) {
    if (w.d) assert.match(w.d, /^[MVHQLZC0-9\-. ]+$/);
  }

  for (const [vw, vh] of [[1440, 900], [1280, 800], [1600, 1000], [1024, 768]]) {
    const chrome = [
      { x: 14, y: 14, w: 320, h: 38 },
      { x: 14, y: vh - 54, w: 320, h: 40 },
      { x: vw - 226, y: vh - 158, w: 212, h: 144 }
    ];
    const cam = api.bestFit(L.width, L.height, vw, vh, L.items, chrome);
    assert.ok(cam.scale > 0.35, 'readable scale at ' + vw + 'x' + vh);
    for (const item of L.items) {
      const r = {
        x: item.x * cam.scale + cam.x, y: item.y * cam.scale + cam.y,
        w: item.w * cam.scale, h: item.cardH * cam.scale
      };
      for (const c of chrome) {
        assert.equal(rectsOverlap(r, c), false, item.id + ' under chrome at ' + vw + 'x' + vh);
      }
    }
  }
});

it('multi-depth columns expand right with group headers and handle multi-parent cycles', () => {
  const frames = [
    frame('base.html', { width: 320, height: 300 }),
    frame('01-r1/A.html', { parent: 'base.html', width: 320, height: 220 }),
    frame('01-r1/B.html', { parent: 'base.html', width: 320, height: 220 }),
    frame('02-r2/C.html', { parent: '01-r1/A.html', width: 320, height: 220 }),
    frame('02-r2/D.html', { parent: '01-r1/B.html', width: 320, height: 220 }),
    frame('final.html', { parents: ['02-r2/C.html', '02-r2/D.html'], width: 420, height: 260 })
  ];
  const L = api.computeLayout(frames);
  assertNoOverlap(L);
  const d0 = L.byId.get('base.html');
  const d1 = L.byId.get('01-r1/A.html');
  const d2 = L.byId.get('02-r2/C.html');
  const d3 = L.byId.get('final.html');
  assert.deepEqual([d0.depth, d1.depth, d2.depth, d3.depth], [0, 1, 2, 3]);
  assert.ok(d1.x >= d0.x + d0.w + C.GUTTER);
  assert.ok(d2.x >= d1.x + d1.w + C.GUTTER);
  assert.ok(d3.x >= d2.x + d2.w + C.GUTTER);
  assert.deepEqual(L.heads.map(h => h.title), ['r1', 'r2']);
  assert.equal(L.wires.filter(w => w.arrow).length, 6);

  const cycle3 = api.computeLayout([
    frame('a.html', { parents: ['b.html', 'a.html'], width: 320, height: 200 }),
    frame('b.html', { parents: ['c.html'], width: 320, height: 200 }),
    frame('c.html', { parents: ['a.html', 'missing.html'], width: 320, height: 200 })
  ]);
  assertNoOverlap(cycle3);
});

it('injectEscapeScript places guard script before the last closing tag', () => {
  const closeScript = '<' + '/script>';
  const withBody = '<html><body><script>var s = "</body>";' + closeScript + '<p>ok</p></BODY ></html>';
  const outBody = api.injectEscapeScript(withBody);
  assert.ok(outBody.includes('!e.defaultPrevented'));
  assert.ok(outBody.includes('!e.isComposing'));
  assert.ok(outBody.indexOf('html-canvas:exit') > outBody.indexOf('<p>ok</p>'));
  assert.ok(outBody.indexOf('html-canvas:exit') < outBody.lastIndexOf('</BODY >'));

  const withHtml = '<html><p>no body</p></html>';
  const outHtml = api.injectEscapeScript(withHtml);
  assert.ok(outHtml.indexOf('html-canvas:exit') > outHtml.indexOf('<p>no body</p>'));
  assert.ok(outHtml.indexOf('html-canvas:exit') < outHtml.lastIndexOf('</html>'));

  const fragment = '<div>snippet</div>';
  const outFrag = api.injectEscapeScript(fragment);
  assert.ok(outFrag.startsWith('<div>snippet</div><script>'));
  assert.ok(outFrag.endsWith(closeScript));
});

it('offline import enforces UTF-8 byte limits per file and per board', () => {
  assert.equal(api.utf8Bytes('abc'), 3);
  assert.equal(api.utf8Bytes('画布'), 6);
  const oneMiB = 'a'.repeat(1024 * 1024);
  const res1 = api.validateImportSizes([], [
    { name: 'ok.html', html: oneMiB.repeat(8) },
    { name: 'too-big.html', html: oneMiB.repeat(8) + 'x' }
  ]);
  assert.deepEqual(res1.accepted.map(f => f.name), ['ok.html']);
  assert.deepEqual(res1.rejected, [{ name: 'too-big.html', reason: 'file' }]);

  const existing = Array.from({ length: 8 }, (_, i) => ({
    id: 'e' + i + '.html',
    html: oneMiB.repeat(7) + 'a'.repeat(512 * 1024)
  })); // 8 * 7.5 MiB = 60 MiB
  const res2 = api.validateImportSizes(existing, [
    { name: 'fits.html', html: oneMiB.repeat(4) },
    { name: 'overflow.html', html: 'x' }
  ]);
  assert.deepEqual(res2.accepted.map(f => f.name), ['fits.html']);
  assert.deepEqual(res2.rejected, [{ name: 'overflow.html', reason: 'board' }]);
  assert.equal(res2.totalBytes, 64 * 1024 * 1024);
});

it('horizontal wires route below sibling blockers instead of crossing behind them', () => {
  const frames = [
    frame('base.html', { width: 320, height: 620 }),
    frame('01-row/A.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('01-row/B.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('01-row/C.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('01-row/D.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('final.html', { parents: ['01-row/B.html', '01-row/D.html'], width: 640, height: 420 })
  ];
  const L = api.computeLayout(frames);
  assertNoOverlap(L);
  const b = L.byId.get('01-row/B.html');
  const c = L.byId.get('01-row/C.html');
  const d = L.byId.get('01-row/D.html');
  const final = L.byId.get('final.html');

  const bx = b.x + b.w / 2;
  const by = b.y + b.cardH;
  const routed = L.wires.find(w => w.d && w.d.startsWith(`M${bx} ${by} `) && w.d.includes(' Q') && w.d.includes(' H') && w.d.includes(' C'));
  assert.ok(routed, 'blocked wire from B leaves bottom center and uses Q+H+C corridor');
  const laneMatch = routed.d.match(/H([0-9.\-]+) C[0-9.\-]+ ([0-9.\-]+) /);
  assert.ok(laneMatch, 'corridor segment parsed');
  const exitX = Number(laneMatch[1]);
  const laneY = Number(laneMatch[2]);
  assert.ok(laneY > Math.max(c.y + c.cardH, d.y + d.cardH), 'lane passes below sibling blockers');
  assert.ok(exitX > d.x + d.w && exitX < final.x, 'lane clears rightmost blocker before curving into target');

  const dx = d.x + d.w;
  const dy = d.y + d.cardH / 2;
  const direct = L.wires.find(w => w.d && w.d.startsWith(`M${dx} ${dy} C`) && !w.d.includes(' H'));
  assert.ok(direct, 'unblocked wire from D stays a direct cubic bezier');

  // When two parents in the same row are both blocked, their bottom lanes stagger cleanly.
  const twoBlocked = api.computeLayout([
    frame('base.html', { width: 320, height: 620 }),
    frame('01-row/A.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('01-row/B.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('01-row/C.html', { parent: 'base.html', width: 340, height: 208 }),
    frame('final.html', { parents: ['01-row/A.html', '01-row/B.html'], width: 640, height: 420 })
  ]);
  const lanes = twoBlocked.wires
    .map(w => w.d && w.d.match(/ H[0-9.\-]+ C[0-9.\-]+ ([0-9.\-]+) /))
    .filter(Boolean)
    .map(m => Number(m[1]));
  assert.equal(lanes.length, 2, 'both blocked wires use corridor routing');
  assert.ok(Math.abs(lanes[1] - lanes[0]) >= 6, 'shared corridor lanes stagger apart');
  for (const w of twoBlocked.wires) {
    if (w.d) assert.match(w.d, /^[MVHQLZC0-9\-. ]+$/);
  }
});

it('a description takes the whole lines it wraps to, folds only when very long, and pushes cards below it', () => {
  const lines = { short: 1, medium: 5, long: 14 };
  const descLines = text => lines[text];
  const frames = [
    frame('base.html', { width: 600, height: 510, description: 'short' }),
    frame('A.html', { parent: 'base.html', width: 600, height: 510, description: 'medium' }),
    frame('B.html', { parent: 'base.html', width: 600, height: 510, description: 'long' }),
    frame('C.html', { parent: 'A.html', width: 600, height: 510, description: 'medium' })
  ];
  const L = api.computeLayout(frames, { descLines });
  const by = id => L.byId.get(id);
  assert.equal(by('base.html').descH, C.DESC_PAD + C.DESC_LINE);
  assert.equal(by('A.html').descH, C.DESC_PAD + 5 * C.DESC_LINE, 'five lines show without folding');
  assert.equal(by('A.html').descFold, false);
  assert.equal(by('B.html').descFold, true);
  assert.equal(by('B.html').descH, C.DESC_PAD + C.DESC_PEEK * C.DESC_LINE + C.DESC_MORE);
  assertNoOverlap(L);
  const open = api.computeLayout(frames, { descLines, descOpen: new Set(['B.html']) });
  assert.equal(open.byId.get('B.html').descH, C.DESC_PAD + 14 * C.DESC_LINE + C.DESC_MORE);
  assertNoOverlap(open);
  // Without a page to measure, a rough count still gives long text more room.
  const est = api.computeLayout([frame('x.html', { description: '긴 설명 '.repeat(40) })]);
  assert.ok(est.items[0].descH > C.DESC_PAD + 2 * C.DESC_LINE);
});
