/*
 * html-canvas viewer.
 *
 * Plain script, no dependencies, no build. Runs in two modes:
 *   - served by bin/html-canvas.mjs: /api/board, /api/update, /api/import,
 *     /api/events, /api/export;
 *   - standalone snapshot: window.__CANVAS__ (board) plus
 *     window.__CANVAS_TEMPLATE__ (pristine markup) - never touches the network.
 *
 * Frame HTML is data only: it is rendered exclusively inside a sandboxed
 * iframe (sandbox="allow-scripts", srcdoc). Every label that reaches the page
 * is written with textContent.
 */
(function (global) {
  'use strict';

  /* ================================ constants ================================ */

  var PAD = 44;            // outer margin of the laid out board, canvas units
  var GUTTER = 135;         // base column -> children column
  var ITEM_GAP = 34;       // gap between sibling cards
  var ROW_GAP = 40;        // gap between group rows
  var SUB_GAP = 22;        // gap before a wrapped sub row of the same group
  var BLOCK_GAP = 64;      // gap between base blocks
  var TITLE_H = 42;        // group title line box
  var BUS_DY = 9;          // branch bus below the group title
  var STUB = 22;           // branch bus -> card top
  var ROW_MAX_W = 1564;    // a group row wraps beyond this width
  var DISPLAY_MAX_W = 360; // mobile and component preview width
  var DISPLAY_MAX_H = 760;
  var BAR_H = 34;          // card title bar
  var DESC_LINE = 22;      // description line height, canvas units
  var DESC_PAD = 19;       // description padding (9 + 9) and its top border
  var DESC_MORE = 26;      // "more" / "less" toggle row of a folded description
  var DESC_FOLD = 7;       // a description longer than this many lines folds
  var DESC_PEEK = 4;       // lines a folded description shows
  var MOUNT_MARGIN = 700;  // world units around the viewport that keep iframes alive
  var ZOOM_MIN = 0.12;
  var ZOOM_MAX = 4;
  var FIT_PADS = [
    { top: 62, right: 24, bottom: 56, left: 24 },
    { top: 62, right: 236, bottom: 56, left: 24 }, // clear of the minimap column
    { top: 62, right: 24, bottom: 170, left: 24 }  // clear of the minimap row
  ];
  var MAX_FILE_BYTES = 8 * 1024 * 1024;
  var MAX_BOARD_BYTES = 64 * 1024 * 1024;
  var STATUSES = ['adopt', 'reject', 'keep'];

  /* Strings live in i18n.js. Decision keys and file paths are never translated. */
  var I18N = global.__CANVAS_I18N__ || null;
  var LANG_KEY = 'html-canvas.lang';
  var lang = 'en';
  function t(key, params) { return I18N ? I18N.t(lang, key, params) : key; }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function num(v) { return Math.round(v * 100) / 100; }
  function compareText(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }
  function parseParents(src) {
    var raw = [];
    if (src && Array.isArray(src.parents) && src.parents.length) {
      raw = src.parents;
    } else if (src && src.parent != null && src.parent !== '') {
      raw = String(src.parent).split(/[,，]/);
    }
    var out = [];
    var seen = new Set();
    for (var i = 0; i < raw.length; i++) {
      if (raw[i] == null) continue;
      var id = String(raw[i]).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  /* ================================= layout ================================= */

  function displaySize(width, height) {
    var w = Number(width) > 0 ? Number(width) : 1280;
    var h = Number(height) > 0 ? Number(height) : 800;
    var wide = w >= 760 && w > h;
    var s = Math.min(1, (wide ? 640 : DISPLAY_MAX_W) / w, DISPLAY_MAX_H / h);
    return {
      w: Math.max(286, Math.round(w * s)),
      h: Math.max(1, Math.round(h * s)),
      nw: w, nh: h, scale: s
    };
  }

  /*
   * Rough line count for a description when the page cannot measure text
   * (tests, or before the DOM exists). The viewer measures the real text.
   */
  function estimateDescLines(text, width) {
    var avail = Math.max(40, width - 24);
    var px = 20; // the leading mark
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      px += c >= 0x1100 && !(c >= 0x2000 && c < 0x2e80) ? 14 : 7.6;
    }
    return Math.max(1, Math.ceil(px * 1.06 / avail));
  }

  /*
   * A description shows every line. Only a very long one folds to a few lines
   * and a toggle row; open is true once the reviewer expanded it.
   */
  function descBox(lines, open) {
    if (!lines) return { lines: 0, shown: 0, fold: false, h: 0 };
    var fold = lines > DESC_FOLD;
    var shown = fold && !open ? DESC_PEEK : lines;
    return { lines: lines, shown: shown, fold: fold, h: DESC_PAD + shown * DESC_LINE + (fold ? DESC_MORE : 0) };
  }

  /* "01-Search" -> { number: 1, title: "Search" } */
  function splitGroup(name) {
    var raw = String(name == null ? '' : name);
    var m = raw.match(/^\s*(\d{1,3})\s*[-_.\u00b7\u3001:\uff1a/]+\s*(.*)$/);
    if (!m) m = raw.match(/^\s*(\d{1,3})\s+(.+)$/);
    if (m) return { number: Number(m[1]), title: (m[2] || '').trim() || raw.trim() };
    return { number: null, title: raw.trim() };
  }

  function flowRows(rows, x0, y0) {
    var bands = [];
    var y = y0;
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var maxW = row.items.reduce(function (m, it) { return Math.max(m, it.w); }, 0);
      var per = Math.max(1, Math.floor((ROW_MAX_W + ITEM_GAP) / (maxW + ITEM_GAP)));
      var hasHead = row.title !== '';
      for (var i = 0, first = true; i < row.items.length; i += per, first = false) {
        var chunk = row.items.slice(i, i + per);
        var headH = first ? (hasHead ? TITLE_H + BUS_DY : 0) : SUB_GAP;
        var busY = y + headH;
        var top = busY + STUB;
        var x = x0, x1 = x0, h = 0;
        for (var k = 0; k < chunk.length; k++) {
          var it = chunk[k];
          it.x = x; it.y = top; it.band = bands.length;
          x += it.w + ITEM_GAP;
          x1 = Math.max(x1, it.x + it.w);
          h = Math.max(h, it.cardH);
        }
        bands.push({
          row: row, items: chunk, x0: x0, x1: x1, busY: busY, top: top, bottom: top + h,
          head: first && hasHead, headY: first && hasHead ? y : null
        });
        y = top + h + ROW_GAP;
      }
    }
    return { bands: bands, height: Math.max(0, y - ROW_GAP - y0) };
  }

  function layoutLaterColumns(items, startX, blockTop, blockHeight, bands) {
    var byId = new Map();
    items.forEach(function (it) { byId.set(it.id, it); });
    var byDepth = new Map();
    items.forEach(function (it) {
      if (it.depth < 2) return;
      if (!byDepth.has(it.depth)) byDepth.set(it.depth, []);
      byDepth.get(it.depth).push(it);
    });
    var depths = Array.from(byDepth.keys()).sort(function (a, b) { return a - b; });
    var colRight = startX - GUTTER;
    var height = blockHeight;

    depths.forEach(function (depth) {
      var list = byDepth.get(depth);
      var colX = colRight + GUTTER;
      list.forEach(function (it) {
        var sum = 0, count = 0;
        it.parentIds.forEach(function (pid) {
          var p = byId.get(pid);
          if (!p) return;
          sum += p.y + p.cardH / 2;
          count++;
        });
        it.targetY = count ? sum / count : blockTop + it.cardH / 2;
      });

      var groupMap = new Map();
      var clusters = [];
      list.forEach(function (it) {
        if (!it.group) {
          clusters.push({
            group: '', number: null, title: '', items: [it],
            hasHead: false, targetY: it.targetY
          });
          return;
        }
        if (!groupMap.has(it.group)) {
          var info = splitGroup(it.group);
          var cluster = {
            group: it.group, number: info.number, title: info.title, items: [],
            hasHead: info.title !== '', targetY: 0
          };
          groupMap.set(it.group, cluster);
          clusters.push(cluster);
        }
        groupMap.get(it.group).items.push(it);
      });

      clusters.forEach(function (c) {
        c.items.sort(function (a, b) { return a.targetY - b.targetY || compareText(a.id, b.id); });
        var sum = c.items.reduce(function (s, it) { return s + it.targetY; }, 0);
        c.targetY = sum / c.items.length;
      });
      clusters.sort(function (a, b) {
        return a.targetY - b.targetY || compareText(a.group || a.items[0].id, b.group || b.items[0].id);
      });

      var cursorY = blockTop;
      var nextRight = colX;
      clusters.forEach(function (c) {
        var headH = c.hasHead ? TITLE_H + 14 : 0;
        var itemsH = c.items.reduce(function (s, it) { return s + it.cardH; }, 0) +
          Math.max(0, c.items.length - 1) * ITEM_GAP;
        var clusterH = headH + itemsH;
        var desiredTop = Math.max(blockTop, Math.round(c.targetY - clusterH / 2));
        var top = Math.max(cursorY, desiredTop);
        var curY = top + headH;
        var maxW = 0;
        var bandIndex = bands.length;
        c.items.forEach(function (it) {
          it.x = colX;
          it.y = curY;
          it.band = bandIndex;
          curY += it.cardH + ITEM_GAP;
          maxW = Math.max(maxW, it.w);
        });
        var bottom = top + clusterH;
        bands.push({
          row: { group: c.group, number: c.number, title: c.title, items: c.items, minDepth: depth },
          items: c.items,
          x0: colX,
          x1: colX + maxW,
          busY: top + headH - STUB,
          top: top + headH,
          bottom: bottom,
          head: c.hasHead,
          headY: c.hasHead ? top : null
        });
        cursorY = bottom + ROW_GAP;
        nextRight = Math.max(nextRight, colX + maxW);
        height = Math.max(height, bottom - blockTop);
      });

      colRight = nextRight;
    });

    return height;
  }

  /*
   * Deterministic auto layout. A root frame that is the parent of grouped
   * frames becomes the left origin; its depth-1 descendants form numbered group
   * rows to the right, and depth >= 2 iterations expand in columns further right.
   * Frames without children keep their own rows. Persisted x/y overrides the
   * slot, wires follow the real boxes.
   */
  function computeLayout(frames, opts) {
    var measure = opts && opts.descLines || estimateDescLines;
    var opened = opts && opts.descOpen || null;
    var items = (frames || []).map(function (f, index) {
      var size = displaySize(f.width, f.height);
      var text = f.description ? String(f.description) : '';
      var desc = descBox(text ? measure(text, size.w) : 0, !!opened && opened.has(String(f.id)));
      var descH = desc.h;
      var px = Number.isFinite(Number(f.x)) && f.x !== null && f.x !== '' ? Number(f.x) : null;
      var py = Number.isFinite(Number(f.y)) && f.y !== null && f.y !== '' ? Number(f.y) : null;
      var rawParents = parseParents(f);
      return {
        id: String(f.id), index: index, group: String(f.group || ''),
        rawParents: rawParents,
        parent: rawParents[0] || null,
        parentIds: [],
        x: 0, y: 0, px: px, py: py,
        w: size.w, h: size.h, nw: size.nw, nh: size.nh, scale: size.scale,
        barH: BAR_H, descH: descH, cardH: BAR_H + size.h + descH,
        descLines: desc.lines, descShown: desc.shown, descFold: desc.fold,
        parentId: null, depth: 0, rootId: null, anchorId: null, band: -1
      };
    });

    var byId = new Map();
    items.forEach(function (it) { byId.set(it.id, it); });

    items.forEach(function (it) {
      it.parentIds = it.rawParents.filter(function (pid) { return pid !== it.id && byId.has(pid); });
    });

    // Break any cycle across the full parent graph so layout always sees a DAG.
    var color = new Map();
    function visit(it) {
      color.set(it.id, 1);
      var kept = [];
      for (var i = 0; i < it.parentIds.length; i++) {
        var pid = it.parentIds[i];
        var st = color.get(pid) || 0;
        if (st === 1) continue;
        if (st === 0) visit(byId.get(pid));
        kept.push(pid);
      }
      it.parentIds = kept;
      color.set(it.id, 2);
    }
    items.forEach(function (it) {
      if (!color.get(it.id)) visit(it);
    });

    items.forEach(function (it) {
      it.parentId = it.parentIds[0] || null;
    });

    var depthMemo = new Map();
    function depthOf(it) {
      if (depthMemo.has(it.id)) return depthMemo.get(it.id);
      var d = 0;
      for (var i = 0; i < it.parentIds.length; i++) {
        var p = byId.get(it.parentIds[i]);
        if (p) d = Math.max(d, depthOf(p) + 1);
      }
      depthMemo.set(it.id, d);
      return d;
    }
    items.forEach(function (it) {
      it.depth = depthOf(it);
      var cur = it, guard = 0;
      while (cur.parentId && guard++ < 256) cur = byId.get(cur.parentId);
      it.rootId = cur.id;
    });

    var kids = new Map();
    items.forEach(function (it) {
      it.parentIds.forEach(function (pid) {
        if (!kids.has(pid)) kids.set(pid, []);
        kids.get(pid).push(it);
      });
    });

    var anchors = items.filter(function (it) { return !it.parentIds.length && kids.has(it.id); });
    var loose = items.filter(function (it) { return !it.parentIds.length && !kids.has(it.id); });

    function makeRows(list) {
      var groups = new Map();
      list.forEach(function (it) {
        if (!groups.has(it.group)) groups.set(it.group, []);
        groups.get(it.group).push(it);
      });
      var rows = [];
      groups.forEach(function (arr, key) {
        arr.sort(function (a, b) { return a.depth - b.depth || compareText(a.id, b.id); });
        var info = splitGroup(key);
        rows.push({
          group: key, number: info.number, title: info.title, items: arr,
          minDepth: arr.reduce(function (m, it) { return Math.min(m, it.depth); }, 99)
        });
      });
      rows.sort(function (a, b) { return a.minDepth - b.minDepth || compareText(a.group, b.group); });
      return rows;
    }

    var anchorW = anchors.reduce(function (m, it) { return Math.max(m, it.w); }, 0);
    var childX = PAD + (anchors.length ? anchorW + GUTTER : 0);
    var blocks = [];
    var y = PAD;

    anchors.forEach(function (anchor) {
      var descendants = items.filter(function (it) { return it.rootId === anchor.id && it.depth > 0; });
      var round1 = descendants.filter(function (it) { return it.depth === 1; });
      var later = descendants.filter(function (it) { return it.depth >= 2; });
      var res = flowRows(makeRows(round1), childX, y);
      var blockHeight = Math.max(res.height, anchor.cardH);
      anchor.anchorId = anchor.id;
      anchor.x = PAD;
      anchor.y = y + Math.max(0, Math.round((res.height - anchor.cardH) * 0.28));
      if (later.length) {
        var r1Right = round1.reduce(function (m, it) { return Math.max(m, it.x + it.w); }, childX - GUTTER);
        var scope = items.filter(function (it) { return it.id === anchor.id || it.rootId === anchor.id; });
        blockHeight = layoutLaterColumns(scope, r1Right + GUTTER, y, blockHeight, res.bands);
      }
      blocks.push({ anchor: anchor, bands: res.bands, top: y, bottom: y + blockHeight });
      y += blockHeight + BLOCK_GAP;
    });

    if (loose.length) {
      var res2 = flowRows(makeRows(loose), anchors.length ? childX : PAD, y);
      blocks.push({ anchor: null, bands: res2.bands, top: y, bottom: y + res2.height });
      y += res2.height + BLOCK_GAP;
    }

    var seq = 0;
    var heads = [];
    blocks.forEach(function (block) {
      block.bands.forEach(function (band) {
        if (band.head) {
          seq++;
          if (band.row.number == null) band.row.number = seq;
          heads.push({ x: band.x0, y: band.headY, number: band.row.number, title: band.row.title, band: band });
        }
      });
    });

    items.forEach(function (it) { // persisted positions win over the slot
      if (it.px !== null && it.py !== null) { it.x = Math.round(it.px); it.y = Math.round(it.py); }
    });

    var minX = 0, minY = 0, maxX = 0, maxY = 0;
    items.forEach(function (it) {
      minX = Math.min(minX, it.x - PAD);
      minY = Math.min(minY, it.y - PAD);
      maxX = Math.max(maxX, it.x + it.w);
      maxY = Math.max(maxY, it.y + it.cardH);
    });

    var layout = {
      items: items, byId: byId, blocks: blocks, heads: heads,
      anchorW: anchorW, childX: childX,
      minX, minY, maxX, maxY,
      width: Math.ceil(maxX - minX + PAD), height: Math.ceil(maxY - minY + PAD),
      wires: []
    };
    layout.wires = computeWires(layout);
    return layout;
  }

  // Round-1 single-parent siblings share a line above their row. Multi-parent
  // merges, moved frames, and later iterations connect directly to each parent.
  function computeWires(layout) {
    const wires = [];
    const busEdges = new Set();
    const path = d => wires.push({ d });
    const arrow = (x, y, angle = 0) => wires.push({ arrow: [x, y], angle });
    for (const block of layout.blocks) {
      const base = block.anchor;
      if (!base || base.px !== null) continue;
      const rows = block.bands.map(band => ({
        y: band.busY,
        items: band.items.filter(it =>
          it.depth === 1 && it.parentIds.length === 1 && it.parentId === base.id && it.px === null
        )
      })).filter(row => row.items.length);
      rows.forEach((row, index) => {
        const x = base.x + base.w;
        const y = base.y + base.cardH * ((index + 0.55) / (rows.length + 0.1));
        const turn = row.items[0].x;
        const end = row.items.at(-1);
        const right = end.x + end.w / 2;
        const bus = row.y;
        path(`M${x} ${num(y)} C${x + 68} ${num(y)} ${turn - 68} ${bus} ${turn} ${bus} H${right - 16}`);
        for (const it of row.items) {
          const cx = it.x + it.w / 2;
          path(`M${cx - 16} ${bus} Q${cx} ${bus} ${cx} ${bus + 16} V${it.y - 5}`);
          arrow(cx, it.y);
          busEdges.add(base.id + '->' + it.id);
        }
      });
    }

    const incoming = new Map();
    const pushSide = (childId, side, edge) => {
      const key = childId + ':' + side;
      if (!incoming.has(key)) incoming.set(key, []);
      incoming.get(key).push(edge);
    };

    for (const it of layout.items) {
      const pids = Array.isArray(it.parentIds) ? it.parentIds : (it.parentId ? [it.parentId] : []);
      for (const pid of pids) {
        if (busEdges.has(pid + '->' + it.id)) continue;
        const parent = layout.byId.get(pid);
        if (!parent) continue;
        const clearLeft = parent.x + parent.w <= it.x;
        const clearRight = it.x + it.w <= parent.x;
        if (clearLeft) {
          pushSide(it.id, 'left', { parent, it });
        } else if (clearRight) {
          pushSide(it.id, 'right', { parent, it });
        } else if (parent.y > it.y + it.cardH) {
          const x1 = parent.x + parent.w / 2, x2 = it.x + it.w / 2;
          const y1 = parent.y, y2 = it.y + it.cardH;
          const mid = num((y1 + y2) / 2);
          path(`M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2 + 4}`);
          arrow(x2, y2, 180);
        } else if (it.y > parent.y + parent.cardH) {
          const x1 = parent.x + parent.w / 2, x2 = it.x + it.w / 2;
          const y1 = parent.y + parent.cardH, y2 = it.y;
          const mid = num((y1 + y2) / 2);
          path(`M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2 - 4}`);
          arrow(x2, y2, 0);
        } else {
          const right = parent.x < it.x;
          pushSide(it.id, right ? 'left' : 'right', { parent, it });
        }
      }
    }

    const usedLanes = [];
    for (const [key, edges] of incoming.entries()) {
      const fromLeft = key.endsWith(':left');
      edges.sort((a, b) =>
        (a.parent.y + a.parent.cardH / 2) - (b.parent.y + b.parent.cardH / 2) ||
        a.parent.x - b.parent.x || compareText(a.parent.id, b.parent.id)
      );
      const count = edges.length;
      edges.forEach(({ parent, it }, idx) => {
        const ratio = count === 1 ? 0.5 : 0.22 + (0.78 - 0.22) * (idx / (count - 1));
        const x1 = fromLeft ? parent.x + parent.w : parent.x;
        const x2 = fromLeft ? it.x : it.x + it.w;
        const y1 = num(parent.y + parent.cardH / 2);
        const y2 = num(it.y + it.cardH * ratio);
        const spanMin = Math.min(x1, x2);
        const spanMax = Math.max(x1, x2);
        const blockers = layout.items.filter(other =>
          other.id !== parent.id && other.id !== it.id &&
          other.x < spanMax && other.x + other.w > spanMin &&
          other.y < y1 + 12 && other.y + other.cardH > y1 - 12
        );
        if (!blockers.length) {
          const mid = num((x1 + x2) / 2);
          path(`M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2 + (fromLeft ? -4 : 4)} ${y2}`);
          arrow(x2, y2, fromLeft ? -90 : 90);
          return;
        }
        const sx = num(parent.x + parent.w / 2);
        const sy = num(parent.y + parent.cardH);
        const maxBottom = blockers.reduce((m, b) => Math.max(m, b.y + b.cardH), sy);
        const edgeX = fromLeft
          ? blockers.reduce((m, b) => Math.max(m, b.x + b.w), x1)
          : blockers.reduce((m, b) => Math.min(m, b.x), x1);
        const exitX = num(fromLeft ? Math.min(x2 - 12, edgeX + 24) : Math.max(x2 + 12, edgeX - 24));
        const laneMin = Math.min(sx, exitX);
        const laneMax = Math.max(sx, exitX);
        let laneY = maxBottom + 18;
        let tries = 0;
        while (tries < 20 && usedLanes.some(u =>
          Math.abs(u.y - laneY) < 6 && u.minX < laneMax && u.maxX > laneMin
        )) {
          laneY += 7;
          tries++;
        }
        usedLanes.push({ y: laneY, minX: laneMin, maxX: laneMax });
        const dir = exitX >= sx ? 1 : -1;
        const r = Math.min(12, Math.max(0, (laneY - sy) * 0.5), Math.abs(exitX - sx) * 0.5);
        const mid = num((exitX + x2) / 2);
        const ly = num(laneY);
        path(`M${sx} ${sy} V${num(laneY - r)} Q${sx} ${ly} ${num(sx + dir * r)} ${ly} H${exitX} C${mid} ${ly} ${mid} ${y2} ${x2 + (fromLeft ? -4 : 4)} ${y2}`);
        arrow(x2, y2, fromLeft ? -90 : 90);
      });
    }
    return wires;
  }

  /* ================================= camera ================================= */

  function fitCamera(contentW, contentH, viewW, viewH, pads) {
    var p = Object.assign({ top: 24, right: 24, bottom: 24, left: 24 }, pads || {});
    var availW = Math.max(80, viewW - p.left - p.right);
    var availH = Math.max(80, viewH - p.top - p.bottom);
    var scale = Math.min(availW / Math.max(1, contentW), availH / Math.max(1, contentH), 1);
    return {
      scale: scale,
      x: Math.round(p.left + (availW - contentW * scale) / 2),
      y: Math.round(p.top + (availH - contentH * scale) / 2)
    };
  }

  function blocked(cam, items, chrome) {
    if (!items || !chrome || !chrome.length) return false;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var r = { x: it.x * cam.scale + cam.x, y: it.y * cam.scale + cam.y, w: it.w * cam.scale, h: it.cardH * cam.scale };
      for (var j = 0; j < chrome.length; j++) {
        var c = chrome[j];
        if (r.x < c.x + c.w && c.x < r.x + r.w && r.y < c.y + c.h && c.y < r.y + r.h) return true;
      }
    }
    return false;
  }

  /* Largest fit that leaves the floating strip, toolbar and minimap uncovered. */
  function bestFit(contentW, contentH, viewW, viewH, items, chrome) {
    var best = null, clean = null;
    FIT_PADS.forEach(function (pads) {
      var cam = fitCamera(contentW, contentH, viewW, viewH, pads);
      if (!best || cam.scale > best.scale) best = cam;
      if (!blocked(cam, items, chrome) && (!clean || cam.scale > clean.scale)) clean = cam;
    });
    return clean || best;
  }

  function zoomAt(cam, cx, cy, next) {
    var s = clamp(next, ZOOM_MIN, ZOOM_MAX);
    var wx = (cx - cam.x) / cam.scale, wy = (cy - cam.y) / cam.scale;
    return { scale: s, x: cx - wx * s, y: cy - wy * s };
  }

  /* Sticky placement: first quadrant that fits the card, else the least overflow. */
  function placeNote(px, py, nw, nh, W, H) {
    var GAP = 12;
    var cands = [
      [px + GAP, py - nh - GAP],
      [px + GAP, py + GAP],
      [px - nw - GAP, py - nh - GAP],
      [px - nw - GAP, py + GAP]
    ];
    var best = cands[0], bestOver = Infinity;
    for (var i = 0; i < cands.length; i++) {
      var l = cands[i][0], t = cands[i][1];
      var over = Math.max(0, -l) + Math.max(0, l + nw - W) + Math.max(0, -t) + Math.max(0, t + nh - H);
      if (over === 0) { best = cands[i]; bestOver = 0; break; }
      if (over < bestOver) { best = cands[i]; bestOver = over; }
    }
    var left = best[0], top = best[1];
    left = nw <= W ? clamp(left, 0, W - nw) : (W - nw) / 2;
    top = nh <= H ? clamp(top, 0, H - nh) : (H - nh) / 2;
    return {
      left: left, top: top,
      ax: clamp(px, left, left + nw),
      ay: clamp(py, top, top + nh)
    };
  }

  var noteSeq = 0;
  function newNoteId() {
    noteSeq += 1;
    return 'n' + Date.now().toString(36) + noteSeq.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function clamp01(v) {
    var n = Number(v);
    return Number.isFinite(n) ? clamp(n, 0, 1) : 0.5;
  }

  function normalizeFrame(raw, index) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var id = src.id == null ? 'frame-' + index : String(src.id);
    var notes = Array.isArray(src.notes) ? src.notes.map(function (n) {
      var note = n && typeof n === 'object' ? n : {};
      return {
        id: note.id ? String(note.id) : newNoteId(),
        x: clamp01(note.x), y: clamp01(note.y),
        text: String(note.text == null ? '' : note.text)
      };
    }).filter(function (n) { return n.text !== ''; }) : [];
    var pos = function (v) {
      if (v === null || v === undefined || v === '') return null;
      var n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    var parents = parseParents(src);
    return {
      id: id,
      title: String(src.title == null || src.title === '' ? id : src.title),
      group: String(src.group == null ? '' : src.group),
      html: String(src.html == null ? '' : src.html),
      width: Number(src.width) > 0 ? Number(src.width) : 1280,
      height: Number(src.height) > 0 ? Number(src.height) : 800,
      parents: parents,
      parent: parents[0] || null,
      description: String(src.description == null ? '' : src.description),
      status: STATUSES.indexOf(src.status) >= 0 ? src.status : 'keep',
      x: pos(src.x), y: pos(src.y),
      notes: notes
    };
  }

  function injectEscapeScript(html) {
    var source = String(html == null ? '' : html);
    var tag = '<script>addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.isComposing&&!e.defaultPrevented) parent.postMessage("html-canvas:exit","*")})<' + '/script>';
    var bodyRe = /<\/body\s*>/gi;
    var match, last = -1;
    while ((match = bodyRe.exec(source)) !== null) last = match.index;
    if (last >= 0) return source.slice(0, last) + tag + source.slice(last);
    var htmlRe = /<\/html\s*>/gi;
    while ((match = htmlRe.exec(source)) !== null) last = match.index;
    if (last >= 0) return source.slice(0, last) + tag + source.slice(last);
    return source + tag;
  }

  function utf8Bytes(str) {
    var text = String(str == null ? '' : str);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    var bytes = 0;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }

  function validateImportSizes(existingFrames, files) {
    var total = 0;
    for (var i = 0; i < (existingFrames || []).length; i++) {
      total += utf8Bytes(existingFrames[i].html);
    }
    var accepted = [];
    var rejected = [];
    for (var j = 0; j < (files || []).length; j++) {
      var file = files[j];
      var size = utf8Bytes(file.html);
      if (size > MAX_FILE_BYTES) {
        rejected.push({ name: file.name, reason: 'file' });
        continue;
      }
      if (total + size > MAX_BOARD_BYTES) {
        rejected.push({ name: file.name, reason: 'board' });
        continue;
      }
      total += size;
      accepted.push(file);
    }
    return { accepted: accepted, rejected: rejected, totalBytes: total };
  }

  /* ============================ standalone export ============================ */

  function escapeForScript(json) {
    return String(json)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  /* Copy the pristine snapshot, swap the board JSON, escape every "<". */
  function serializeStandalone(template, board) {
    if (typeof template !== 'string') return null;
    var open = '<script id="canvas-data" type="application/json">';
    var close = '<' + '/script>';
    var i = template.indexOf(open);
    if (i < 0) return null;
    var j = template.indexOf(close, i + open.length);
    if (j < 0) return null;
    return template.slice(0, i + open.length) + escapeForScript(JSON.stringify(board)) + template.slice(j);
  }

  /* ================================ save queue =============================== */

  // A revision conflict always requires a choice. Never retry a stale
  // decision against newer feedback automatically.
  function createSaver(opts) {
    const dirty = new Map();
    let timer = null;
    let running = null;
    let blocked = false;

    function mark(id, patch) {
      dirty.set(id, Object.assign({}, dirty.get(id), patch));
      if (!timer && !blocked && opts.auto !== false) timer = setTimeout(flush, 140);
    }

    async function save() {
      while (dirty.size && !blocked) {
        const changes = Array.from(dirty, ([id, patch]) => ({ id, ...patch }));
        dirty.clear();
        try {
          const board = await opts.post({ revision: opts.getRevision(), changes });
          opts.apply(board);
        } catch (err) {
          // A newer unsent edit wins over an older edit to the same field.
          for (const { id, ...patch } of changes) {
            dirty.set(id, Object.assign(patch, dirty.get(id)));
          }
          if (err.status === 409) {
            blocked = true;
            try {
              const latest = await opts.reload();
              opts.onConflict(latest, function resolve(useLocal) {
                if (!useLocal) dirty.clear();
                blocked = false;
                opts.apply(latest);
                return flush();
              });
            } catch (failure) {
              blocked = false;
              opts.onError(failure);
            }
          } else opts.onError(err);
          return false;
        }
      }
      return !blocked;
    }

    function flush() {
      clearTimeout(timer);
      timer = null;
      if (!running) {
        running = save().finally(function () {
          running = null;
          if (opts.settled) opts.settled();
        });
      }
      return running;
    }

    return { dirty, mark, flush, isBusy: () => blocked || dirty.size > 0 || running !== null };
  }

  // A pasteable review should identify the files, never include their code.
  function reviewText(board, language) {
    const say = (key, params) => I18N ? I18N.t(language || lang, key, params) : key;
    const lines = [say('feedback.title', { name: board.name || say('board.untitled') })];
    for (const frame of board.frames) {
      lines.push(say('status.' + frame.status) + ' · ' + frame.id);
      for (const note of frame.notes) {
        const x = Math.round(note.x * 100), y = Math.round(note.y * 100);
        lines.push('  - ' + say('feedback.note', { x: x, y: y, text: note.text.replace(/\r?\n/g, '\n    ') }));
      }
    }
    return lines.join('\n');
  }

  /* ============================== test surface ============================== */

  if (typeof document === 'undefined') {
    global.__CANVAS_INTERNALS__ = {
      computeLayout: computeLayout, descBox: descBox, computeWires: computeWires, displaySize: displaySize,
      splitGroup: splitGroup, fitCamera: fitCamera, bestFit: bestFit, zoomAt: zoomAt,
      placeNote: placeNote, normalizeFrame: normalizeFrame,
      escapeForScript: escapeForScript, serializeStandalone: serializeStandalone,
      injectEscapeScript: injectEscapeScript, utf8Bytes: utf8Bytes,
      validateImportSizes: validateImportSizes,
      createSaver: createSaver, newNoteId: newNoteId, reviewText: reviewText,
      constants: {
        PAD: PAD, GUTTER: GUTTER, ITEM_GAP: ITEM_GAP, ROW_GAP: ROW_GAP, BAR_H: BAR_H,
        DESC_LINE: DESC_LINE, DESC_PAD: DESC_PAD, DESC_MORE: DESC_MORE,
        DESC_FOLD: DESC_FOLD, DESC_PEEK: DESC_PEEK, DISPLAY_MAX_W: DISPLAY_MAX_W, DISPLAY_MAX_H: DISPLAY_MAX_H,
        ZOOM_MIN: ZOOM_MIN, ZOOM_MAX: ZOOM_MAX, FIT_PADS: FIT_PADS,
        MAX_FILE_BYTES: MAX_FILE_BYTES, MAX_BOARD_BYTES: MAX_BOARD_BYTES
      }
    };
    return;
  }

  /* ================================= runtime ================================ */

  var d = document;
  function $(id) { return d.getElementById(id); }
  function el(tag, cls, text) {
    var node = d.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs) {
    var node = d.createElementNS(SVGNS, tag);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    return node;
  }

  // Width the hub's board list covers on the left (set in web/lnb.css), 0 elsewhere.
  function insetLeft() {
    var v = parseFloat(getComputedStyle(d.documentElement).getPropertyValue('--canvas-inset-left'));
    return v > 0 ? v : 0;
  }
  function centerX() { var l = insetLeft(); return l + (window.innerWidth - l) / 2; }

  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

  /* -------------------------------- language -------------------------------- */

  // ?lang= wins for one visit, then a choice from the menu, then --lang, then the browser.
  function readLang() {
    if (!I18N) return 'en';
    var meta = d.querySelector('meta[name="canvas-lang"]');
    var stored = null, query = null;
    try { stored = I18N.normalize(global.localStorage.getItem(LANG_KEY)); } catch (e) { /* storage blocked */ }
    try { query = I18N.normalize(new URLSearchParams(global.location.search).get('lang')); } catch (e) { /* no URL */ }
    var browser = navigator.languages && navigator.languages.length ? Array.from(navigator.languages) : [navigator.language];
    return query || stored || (meta && I18N.normalize(meta.getAttribute('content'))) || I18N.pick(browser);
  }

  // "**bold**" in a string becomes <b>. Text is never parsed as HTML.
  function richText(node, text) {
    node.textContent = '';
    String(text).split(/\*\*(.+?)\*\*/).forEach(function (part, i) {
      if (part) node.appendChild(i % 2 ? el('b', null, part) : d.createTextNode(part));
    });
  }

  function translatePage() {
    d.documentElement.lang = lang;
    d.querySelectorAll('[data-i18n]').forEach(function (node) { setText(node, t(node.dataset.i18n)); });
    d.querySelectorAll('[data-i18n-rich]').forEach(function (node) { richText(node, t(node.dataset.i18nRich)); });
    d.querySelectorAll('[data-i18n-attr]').forEach(function (node) {
      node.dataset.i18nAttr.split(';').forEach(function (pair) {
        var at = pair.indexOf(':');
        node.setAttribute(pair.slice(0, at), t(pair.slice(at + 1)));
      });
    });
    renderLangMenu();
    renderAgent();
    if (fresh) renderFresh(false);
  }

  function renderLangMenu() {
    var menu = $('lang-menu');
    if (!menu || !I18N) return;
    menu.textContent = '';
    I18N.languages.forEach(function (code) {
      var item = el('button', 'lang-item', I18N.names[code]);
      item.type = 'button';
      item.lang = code;
      item.dataset.lang = code;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', code === lang ? 'true' : 'false');
      menu.appendChild(item);
    });
  }

  function setLang(next, remember) {
    var code = I18N && I18N.normalize(next);
    if (!code) return;
    lang = code;
    if (remember) {
      try { global.localStorage.setItem(LANG_KEY, code); } catch (e) { /* storage blocked */ }
    }
    translatePage();
    setNotesHidden(state.notesHidden);
    if (state.layout) render();
  }

  function togglePopover(id) {
    ['help', 'lang-menu'].forEach(function (other) {
      var open = other === id && $(other).hidden;
      $(other).hidden = !open;
      $(other === 'help' ? 'tool-help' : 'tool-lang').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  var STANDALONE = typeof global.__CANVAS__ === 'object' && global.__CANVAS__ !== null &&
    Array.isArray(global.__CANVAS__.frames);
  var state = {
    board: { name: '', revision: '', frames: [] },
    boxes: new Map(),
    layout: null,
    camera: { x: 0, y: 0, scale: 1 },
    autoFit: true,
    interacting: null,
    placing: null,
    selected: null,
    conn: 'online',
    editing: null,
    unexported: false,
    error: null,
    notesHidden: false,
    spaceDown: false,
    descOpen: new Set(),   // folded descriptions the reviewer expanded
    viewerDescOpen: null   // the frame whose caption is expanded in the viewer
  };
  var frameEls = new Map();
  var drag = null;
  var pointers = new Map();
  var pinch = null;
  var renderDeferred = false;
  var mountQueued = false;
  var mini = { s: 1, w: 0, h: 0 };

  var stage = $('stage'), world = $('world'), wiresEl = $('wires');
  var headsEl = $('heads'), framesEl = $('frames');
  var miniInner = $('mini-inner'), miniView = null;

  function find(id) {
    for (var i = 0; i < state.board.frames.length; i++) {
      if (state.board.frames[i].id === id) return state.board.frames[i];
    }
    return null;
  }
  function boxOf(id) { return state.boxes.get(id) || null; }

  /* --------------------------------- network -------------------------------- */

  function readError(res) {
    return res.text().then(function (text) {
      try {
        var j = JSON.parse(text);
        if (j && j.code && I18N && I18N.messages.en[j.code]) return t(j.code, j.params || {});
        if (j && j.error) return String(j.error);
      } catch (e) { /* not JSON */ }
      return t('error.request', { status: res.status });
    });
  }
  function apiBoard(fresh) {
    var headers = { Accept: 'application/json' };
    if (!fresh && state.board.revision) headers['If-None-Match'] = '"' + state.board.revision + '"';
    return fetch('api/board', { headers: headers }).then(function (res) {
      if (res.status === 304) return null;
      if (!res.ok) return readError(res).then(function (msg) { throw new Error(msg); });
      return res.json();
    });
  }
  function apiPost(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) {
        return readError(res).then(function (msg) {
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        });
      }
      return res.json();
    });
  }

  var saver = createSaver({
    post: function (payload) {
      if (STANDALONE) return Promise.resolve(state.board);
      return apiPost('api/update', payload);
    },
    reload: function () { return apiBoard(true); },
    getRevision: function () { return state.board.revision; },
    apply: function (board) {
      if (!STANDALONE) applyBoard(board);
      hideBanner();
      setConn('online');
    },
    settled: resumeRefresh,
    onConflict: function (latest, resolve) {
      const dialog = $('conflict');
      const removed = Array.from(saver.dirty.keys()).some(id => !latest.frames.some(f => f.id === id));
      $('conflict-text').textContent = removed
        ? t('conflict.removed')
        : t('conflict.changed');
      $('conflict-local').textContent = t('conflict.local');
      $('conflict-local').hidden = removed;
      $('conflict-local').onclick = function () {
        dialog.close();
        resolve(true);
      };
      $('conflict-remote').onclick = function () { dialog.close(); resolve(false); };
      dialog.showModal();
    },
    onError: function (err) {
      setConn('offline');
      showBanner(t('save.failed', { message: err && err.message ? err.message : t('error.network') }), t('save.retry'), function () {
        hideBanner();
        saver.flush();
      });
    }
  });

  function setConn(next) {
    if (state.conn === next) return;
    state.conn = next;
    renderMode();
  }

  // Defer incoming changes while the reviewer is typing, dragging or saving.
  let refreshWanted = false;
  let refreshing = false;
  function resumeRefresh() {
    if (refreshWanted && !refreshing && !drag && !state.editing && !saver.isBusy()) refresh();
  }

  async function refresh() {
    if (STANDALONE) return;
    if (refreshing || drag || state.editing || saver.isBusy()) { refreshWanted = true; return; }
    refreshWanted = false;
    refreshing = true;
    const before = state.board.revision;
    try {
      const board = await apiBoard();
      if (before !== state.board.revision || drag || state.editing || saver.isBusy()) {
        refreshWanted = true;
        return;
      }
      setConn('online');
      if (board && board.revision !== before) applyBoard(board);
    } catch (err) {
      setConn('offline');
      if (!state.board.revision) { state.error = err.message; renderEmpty(); }
    } finally {
      refreshing = false;
      resumeRefresh();
    }
  }

  var pollTimer = null;
  var source = null;
  function startPolling() {
    if (pollTimer || STANDALONE) return;
    pollTimer = setInterval(function () {
      if (document.hidden) return;
      if (!source || source.readyState !== 1) refresh();
    }, 3000);
  }
  function connectEvents() {
    if (STANDALONE) return;
    if (typeof EventSource === 'undefined') { startPolling(); return; }
    try {
      source = new EventSource('api/events');
      source.onopen = function () { setConn('online'); };
      source.onmessage = function (event) {
        var rev = String(event.data || '').trim();
        if (rev && rev !== state.board.revision) refresh();
      };
      source.onerror = function () { setConn('offline'); startPolling(); };
    } catch (e) {
      startPolling();
    }
  }


  /* ------------------------------ send to agent ----------------------------- */

  // Only the hub answers api/agent; elsewhere the button and panel stay hidden.
  // trail is the hub's record of the latest sends (newest first), each
  // { at, steps: [{ state, at, text?, frames? }] }; see lib/notify.mjs.
  var agent = { on: false, pending: 0, busy: false, result: '', tone: '', timer: null, loading: null,
    trail: [], poll: null };
  var PANEL_KEY = 'html-canvas.agent.panel';
  var FRESH_KEY = 'html-canvas.fresh';
  var LIVE_MS = 6 * 3600 * 1000;   // a send nobody finished stops polling after this
  var POLL_AGENT_MS = 10000;

  function storeGet(key) { try { return global.localStorage.getItem(key); } catch (e) { return null; } }
  function storeSet(key, value) { try { global.localStorage.setItem(key, value); } catch (e) { /* storage blocked */ } }
  function boardKey() { return global.location.pathname; }

  function renderAgent() {
    d.querySelectorAll('[data-agent]').forEach(function (box) {
      box.hidden = !agent.on;
      var button = box.querySelector('.agent-send');
      var count = !agent.busy && agent.pending > 0 ? String(agent.pending) : '';
      var label = agent.busy ? t('agent.sending') : agent.tone === 'error' && agent.pending > 0 ? t('agent.retry') : t('agent.send');
      setText(box.querySelector('.agent-label'), label);
      setText(box.querySelector('.agent-count'), count);
      button.disabled = agent.busy || agent.pending < 1;
      button.setAttribute('aria-label', count ? label + ' · ' + t('agent.pending', { count: agent.pending }) : label);
      var result = box.querySelector('.agent-result');
      setText(result, agent.result);
      result.title = agent.result;
      result.className = 'agent-result' + (agent.tone ? ' is-' + agent.tone : '');
    });
    renderPanel();
  }

  function finished(send) {
    return send.steps.some(function (s) { return s.state === 'updated' || s.state === 'skipped'; });
  }
  function isLive() {
    var latest = agent.trail[0];
    return agent.busy || (!!latest && !finished(latest) && Date.now() - Date.parse(latest.at) < LIVE_MS);
  }

  function clock(iso) {
    var date = new Date(iso);
    if (!isFinite(date)) return '';
    var today = new Date().toDateString() === date.toDateString();
    var opts = today ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    try { return new Intl.DateTimeFormat(lang, opts).format(date); } catch (e) { return date.toLocaleString(); }
  }

  function stepLabel(step) {
    if (step.state === 'sent') return t('agent.sent');
    if (step.state === 'updated') {
      var count = (step.frames || []).length;
      return count ? t('agent.step.updatedCount', { count: count }) : t('agent.step.updated');
    }
    return t('agent.step.' + step.state);
  }

  // The steps of one send in order. A step that never came but a later one
  // did is left out; while the send is live the next one shows as pending.
  function stepList(send, full) {
    var by = {};
    send.steps.forEach(function (s) { by[s.state] = s; });
    var keys = by.skipped ? ['sent', 'received', 'skipped'] : ['sent', 'received', 'routed', 'updated'];
    if (by.skipped && by.updated) keys.push('updated');
    var last = -1;
    keys.forEach(function (k, i) { if (by[k]) last = i; });
    var live = full && send === agent.trail[0] && isLive();
    var list = el('ol', 'agent-steps');
    var waiting = live;
    keys.forEach(function (k, i) {
      var step = by[k];
      if (!step && (i < last || !full)) return;
      var item = el('li', 'agent-step');
      if (step) {
        item.classList.add(k === 'skipped' ? 'is-skipped' : k === 'updated' ? 'is-updated' : 'is-done');
        item.appendChild(d.createTextNode(stepLabel(step)));
        if (step.text) item.appendChild(el('span', 'agent-said', step.text));
        if (k === 'updated' && step.frames && step.frames.length && full) item.appendChild(frameLinks(step.frames));
        item.appendChild(el('small', null, clock(step.at)));
      } else {
        item.classList.add('is-todo');
        if (waiting) { item.classList.add('is-now'); waiting = false; }
        item.appendChild(d.createTextNode(stepLabel({ state: k })));
      }
      list.appendChild(item);
    });
    return list;
  }

  function frameLinks(ids) {
    var box = el('span', 'agent-frames');
    var known = ids.filter(function (id) { return find(id); });
    known.slice(0, 5).forEach(function (id) {
      var button = el('button', null, find(id).title);
      button.type = 'button';
      button.title = id;
      button.addEventListener('click', function () { showFrames([id]); });
      box.appendChild(button);
    });
    if (known.length > 5) box.appendChild(el('span', null, t('agent.more', { count: known.length - 5 })));
    return box;
  }

  function panelCollapsed() { return storeGet(PANEL_KEY) === '0'; }

  function renderPanel() {
    var panel = $('agent-panel');
    if (!panel) return;
    var latest = agent.trail[0];
    panel.hidden = STANDALONE || !agent.on || (!latest && !agent.busy);
    if (panel.hidden) return;
    var collapsed = panelCollapsed();
    var live = isLive();
    panel.classList.toggle('is-collapsed', collapsed);
    panel.classList.toggle('is-live', live);
    var toggle = $('agent-panel-toggle');
    setText(toggle, t(collapsed ? 'agent.expand' : 'agent.collapse'));
    toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    var now = agent.busy ? t('agent.sending') : latest ? stepLabel(latest.steps[latest.steps.length - 1] || { state: 'sent' }) : '';
    setText($('agent-panel-state'), now);
    var body = $('agent-panel-body');
    body.textContent = '';
    if (agent.busy) {
      var sending = el('ol', 'agent-steps');
      sending.appendChild(el('li', 'agent-step is-todo is-now', t('agent.sending')));
      body.appendChild(sending);
    } else if (latest) {
      body.appendChild(el('p', 'agent-group', t('agent.sentAt', { time: clock(latest.at) })));
      body.appendChild(stepList(latest, true));
    }
    var older = agent.busy ? agent.trail : agent.trail.slice(1);
    if (older.length) {
      var history = el('div', 'agent-history');
      history.appendChild(el('p', 'agent-group', t('agent.history')));
      older.forEach(function (send) {
        history.appendChild(el('p', 'agent-group', clock(send.at)));
        history.appendChild(stepList(send, false));
      });
      body.appendChild(history);
    }
  }

  function setTrail(trail) {
    if (!Array.isArray(trail)) return;
    agent.trail = trail.filter(function (s) { return s && s.at && Array.isArray(s.steps); });
    announceUpdate();
  }

  // An "updated" step this browser has not shown yet flags its frames.
  function announceUpdate() {
    var latest = agent.trail[0];
    var step = latest && latest.steps.filter(function (s) { return s.state === 'updated'; })[0];
    if (!step) return;
    var acks = {};
    try { acks = JSON.parse(storeGet(FRESH_KEY)) || {}; } catch (e) { acks = {}; }
    var key = boardKey();
    var ack = acks[key];
    if (ack && ack >= step.at) return;
    acks[key] = step.at;
    storeSet(FRESH_KEY, JSON.stringify(acks));
    // A first visit long after the update has nothing new to point at.
    if (!ack && Date.now() - Date.parse(step.at) > 24 * 3600 * 1000) return;
    markFresh(step.frames || []);
  }

  function schedulePoll() {
    clearTimeout(agent.poll);
    agent.poll = null;
    if (!STANDALONE && agent.on && isLive() && !agent.busy) {
      agent.poll = setTimeout(function () { if (!d.hidden) loadAgent(); }, POLL_AGENT_MS);
    }
  }

  function loadAgent() {
    if (STANDALONE) return;
    clearTimeout(agent.loading);
    agent.loading = setTimeout(function () {
      fetch('api/agent', { headers: { Accept: 'application/json' } }).then(function (res) {
        if (res.status === 404) { agent.on = false; return; }
        if (!res.ok) return;
        return res.json().then(function (status) {
          var pending = Math.max(0, Number(status.pending) || 0);
          if (pending > agent.pending && agent.tone === 'ok') { agent.result = ''; agent.tone = ''; }
          agent.on = true;
          agent.pending = pending;
          setTrail(status.trail);
        });
      }).catch(function () { /* the button keeps its last state */ }).then(function () {
        renderAgent();
        schedulePoll();
      });
    }, 250);
  }

  async function sendAgent() {
    if (agent.busy || state.editing) return;
    if (!await saver.flush()) return;
    agent.busy = true;
    agent.result = '';
    agent.tone = '';
    clearTimeout(agent.timer);
    if (panelCollapsed()) storeSet(PANEL_KEY, '1');
    renderAgent();
    try {
      var status = await apiPost('api/agent', {});
      agent.pending = Math.max(0, Number(status.pending) || 0);
      setTrail(status.trail);
      agent.result = t('agent.sent');
      agent.tone = 'ok';
      agent.timer = setTimeout(function () {
        if (agent.tone === 'ok') { agent.result = ''; agent.tone = ''; renderAgent(); }
      }, 8000);
    } catch (err) {
      agent.result = err && err.message ? err.message : t('error.network');
      agent.tone = 'error';
    } finally {
      agent.busy = false;
      renderAgent();
      schedulePoll();
      if (agent.tone === 'error') loadAgent();
    }
  }

  /* ------------------------------ new prototypes ----------------------------- */

  // Frames added or changed while the board is open, or since the latest
  // send's "updated" step this browser had not shown. Pressing a card clears it.
  var fresh = new Set();

  function markFresh(ids) {
    var added = 0;
    ids.forEach(function (id) { if (find(id) && !fresh.has(id)) { fresh.add(id); added++; } });
    if (!added) return;
    renderFresh(true);
    scheduleRender();
    try { global.dispatchEvent(new CustomEvent('html-canvas:changed')); } catch (e) { /* old browser */ }
  }

  function clearFresh(id) {
    if (!fresh.delete(id)) return;
    if (!fresh.size) $('fresh-flag').hidden = true;
    else renderFresh(false);
    scheduleRender();
  }

  function renderFresh(show) {
    var flag = $('fresh-flag');
    if (!flag) return;
    if (show) flag.hidden = false;
    setText($('fresh-flag-text'), t('agent.freshFlag', { count: fresh.size }));
  }

  // Bring the given frames into view.
  function showFrames(ids) {
    var boxes = ids.map(boxOf).filter(Boolean);
    if (!boxes.length) return;
    if (state.interacting) setInteracting(null);
    focusBand({
      x0: Math.min.apply(null, boxes.map(function (b) { return b.x; })),
      x1: Math.max.apply(null, boxes.map(function (b) { return b.x + b.w; })),
      top: Math.min.apply(null, boxes.map(function (b) { return b.y; })),
      bottom: Math.max.apply(null, boxes.map(function (b) { return b.y + b.cardH; }))
    });
  }

  // Prototype files that differ between two versions of the board.
  function changedFrames(before, after) {
    if (!before.revision || !before.frames.length) return [];
    var old = new Map(before.frames.map(function (f) { return [f.id, f.html]; }));
    return after.filter(function (f) { return old.get(f.id) !== f.html; }).map(function (f) { return f.id; });
  }

  /* ------------------------------- board state ------------------------------ */

  function applyBoard(board) {
    var frames = [];
    var seen = new Set();
    (board.frames || []).forEach(function (raw, i) {
      var f = normalizeFrame(raw, i);
      if (seen.has(f.id)) return;
      seen.add(f.id);
      frames.push(f);
    });
    var changed = changedFrames(state.board, frames);
    state.board = {
      name: board.name == null ? '' : String(board.name),
      revision: board.revision == null ? '' : String(board.revision),
      frames: frames
    };
    function patchInto(patch, id) {
      var f = find(id);
      if (!f) return;
      var copy = Object.assign({}, patch);
      delete copy.id;
      Object.assign(f, copy);
    }
    saver.dirty.forEach(function (patch, id) { patchInto(patch, id); });
    state.error = null;
    relayout();
    scheduleRender();
    if (state.interacting) frameCamera(state.interacting);
    else if (state.autoFit) fitAll();
    fresh.forEach(function (id) { if (!find(id)) fresh.delete(id); });
    if (changed.length) markFresh(changed);
    else if (!fresh.size && $('fresh-flag')) $('fresh-flag').hidden = true;
    loadAgent();
  }

  /* Count the lines a description really wraps to at a card width. */
  var descCache = new Map();
  var descMeasurer = null;
  function measureDesc(text, width) {
    var key = width + '\n' + text;
    if (descCache.has(key)) return descCache.get(key);
    if (!descMeasurer) {
      descMeasurer = el('div', 'frame-desc is-measure');
      descMeasurer.setAttribute('aria-hidden', 'true');
      descMeasurer.appendChild(el('p', 'frame-desc-text'));
      framesEl.appendChild(descMeasurer);
    }
    descMeasurer.style.width = width + 'px';
    descMeasurer.firstChild.textContent = text;
    var h = descMeasurer.firstChild.offsetHeight;
    var lines = h > 0 ? Math.max(1, Math.round(h / DESC_LINE)) : estimateDescLines(text, width);
    if (h > 0) descCache.set(key, lines);
    return lines;
  }

  function relayout() {
    state.titles = new Map();
    state.board.frames.forEach(function(f) { state.titles.set(f.title, (state.titles.get(f.title) || 0) + 1); });
    state.layout = computeLayout(state.board.frames, { descLines: measureDesc, descOpen: state.descOpen });
    state.boxes = new Map();
    state.layout.items.forEach(function (it) { state.boxes.set(it.id, it); });
  }

  function commit(id, patch) {
    if (STANDALONE) {
      state.unexported = true;
      renderMode();
    } else saver.mark(id, patch);
  }

  /* -------------------------------- rendering ------------------------------- */

  function scheduleRender() {
    if (drag && drag.moved) { renderDeferred = true; return; }
    render();
  }

  function render() {
    if (!state.layout) return;
    d.title = t('app.docTitle', { name: state.board.name || t('board.untitled') });
    renderStrip();
    renderMode();
    renderHeads();
    renderFrames();
    renderViewer();
    renderWires();
    renderMini();
    applyCamera();
    renderEmpty();
  }

  function renderStrip() {
    $('strip-name').textContent = state.board.name || t('board.untitled');
    var counts = { adopt: 0, reject: 0, keep: 0 };
    state.board.frames.forEach(function (f) { counts[f.status] = (counts[f.status] || 0) + 1; });
    var host = $('strip-counts');
    host.textContent = '';
    STATUSES.forEach(function (status) {
      var wrap = el('span', 'count count-' + status);
      wrap.appendChild(el('i', 'dot'));
      wrap.appendChild(el('span', null, t('status.' + status) + ' ' + counts[status]));
      host.appendChild(wrap);
    });
  }

  function renderMode() {
    var chip = $('strip-mode');
    var text = '';
    if (STANDALONE) text = state.unexported ? t('mode.save') : t('mode.offline');
    chip.disabled = !state.unexported;
    chip.title = STANDALONE ? t('mode.offlineTip') : '';
    if (!STANDALONE && state.conn === 'offline') text = t('mode.disconnected');
    chip.textContent = text;
    chip.hidden = text === '';
  }

  function renderHeads() {
    headsEl.textContent = '';
    state.layout.heads.forEach(function (h) {
      var node = el('div', 'head');
      node.style.left = h.x + 'px';
      node.style.top = h.y + 'px';
      node.title = t('group.focus');
      node.appendChild(el('span', 'head-num', String(h.number)));
      node.appendChild(el('span', 'head-title', h.title));
      node.addEventListener('click', function () { focusBand(h.band); });
      headsEl.appendChild(node);
    });
  }

  function createFrame(f) {
    var root = el('article', 'frame');
    root.dataset.id = f.id;
    var bar = el('header', 'frame-bar');
    var title = el('span', 'frame-title');
    var badge = el('span', 'frame-badge');
    badge.hidden = true;
    var actions = el('div', 'frame-actions');
    var btns = {};
    STATUSES.forEach(function (status) {
      var b = el('button', 'chip chip-' + status);
      b.type = 'button';
      b.dataset.status = status;
      btns[status] = b;
      actions.appendChild(b);
    });
    var noteBtn = el('button', 'chip chip-note');
    noteBtn.type = 'button';
    actions.appendChild(noteBtn);
    bar.appendChild(title);
    bar.appendChild(badge);
    bar.appendChild(actions);

    var view = el('div', 'frame-view');
    var ifr = d.createElement('iframe');
    ifr.setAttribute('sandbox', 'allow-scripts');
    ifr.setAttribute('referrerpolicy', 'no-referrer');
    view.tabIndex = 0;
    view.setAttribute('role', 'button');
    view.addEventListener('keydown', function(event) {
      if (event.key === 'Enter') setInteracting(f.id);
    });
    view.appendChild(ifr);

    var desc = el('div', 'frame-desc');
    var descText = el('p', 'frame-desc-text');
    var descMore = el('button', 'frame-desc-more');
    descMore.type = 'button';
    descMore.hidden = true;
    desc.appendChild(descText);
    desc.appendChild(descMore);
    descMore.addEventListener('click', function () {
      if (state.descOpen.has(f.id)) state.descOpen.delete(f.id);
      else state.descOpen.add(f.id);
      relayout();
      scheduleRender();
    });
    var pins = el('div', 'pins');
    root.appendChild(bar);
    root.appendChild(view);
    root.appendChild(desc);
    root.appendChild(pins);

    actions.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('button') : null;
      if (!btn) return;
      var frame = find(f.id);
      if (!frame) return;
      if (btn === noteBtn) { beginPlacing(frame.id); return; }
      var status = btn.dataset.status;
      if (status && frame.status !== status) {
        frame.status = status;
        commit(frame.id, { status: status });
        scheduleRender();
      }
    });

    return {
      id: f.id, root: root, title: title, badge: badge, btns: btns, noteBtn: noteBtn,
      view: view, ifr: ifr, desc: desc, descText: descText, descMore: descMore, pins: pins,
      notes: [], mounted: false, srcdoc: null
    };
  }

  function mount(rec, f) {
    rec.loaded = new Promise(function (resolve) { rec.ifr.addEventListener('load', resolve, { once: true }); });
    // Keyboard events in the sandbox do not bubble to the canvas.
    rec.ifr.setAttribute('srcdoc', injectEscapeScript(f.html));
    rec.srcdoc = f.html;
    rec.mounted = true;
  }

  function updateFrame(rec, f, box) {
    rec.root.style.left = box.x + 'px';
    rec.root.style.top = box.y + 'px';
    rec.root.style.width = box.w + 'px';
    rec.view.style.height = box.h + 'px';
    rec.ifr.style.width = box.nw + 'px';
    rec.ifr.style.height = box.nh + 'px';
    rec.ifr.style.transform = 'scale(' + box.scale + ')';
    rec.ifr.style.left = (box.w - box.nw * box.scale) / 2 + 'px';
    var name = state.titles.get(f.title) > 1 ? f.id.replace(/\.html?$/i, '') : f.title;
    if (rec.title.textContent !== name) rec.title.textContent = name;
    rec.title.title = f.id;
    rec.ifr.setAttribute('title', t('frame.preview', { title: f.title }));
    rec.view.setAttribute('aria-label', t('frame.open', { title: f.title }));
    setText(rec.badge, t('frame.base'));
    setText(rec.noteBtn, t('note.button'));
    rec.noteBtn.dataset.tip = t('note.add');
    rec.badge.hidden = !box.anchorId;
    rec.root.classList.toggle('is-anchor', !!box.anchorId);
    rec.root.classList.toggle('is-adopt', f.status === 'adopt');
    rec.root.classList.toggle('is-reject', f.status === 'reject');
    rec.root.classList.toggle('is-live', state.interacting === f.id);
    rec.root.classList.toggle('is-placing', state.placing === f.id);
    rec.root.classList.toggle('is-fresh', fresh.has(f.id));
    if (fresh.has(f.id)) rec.root.dataset.fresh = t('agent.fresh');
    for (var key in rec.btns) {
      rec.btns[key].setAttribute('aria-pressed', f.status === key ? 'true' : 'false');
      setText(rec.btns[key], t('status.' + key));
      rec.btns[key].dataset.tip = t('status.tip.' + key);
    }
    if (f.description && box.descH) {
      var folded = box.descFold && box.descShown < box.descLines;
      setText(rec.descText, f.description);
      rec.desc.style.height = box.descH + 'px';
      rec.desc.classList.toggle('is-folded', folded);
      rec.descText.style.webkitLineClamp = folded ? String(box.descShown) : '';
      rec.descText.style.maxHeight = folded ? box.descShown * DESC_LINE + 'px' : '';
      rec.descMore.hidden = !box.descFold;
      setText(rec.descMore, folded ? t('desc.more') : t('desc.less'));
      rec.descMore.setAttribute('aria-expanded', folded ? 'false' : 'true');
      rec.desc.hidden = false;
    } else {
      setText(rec.descText, '');
      rec.desc.style.height = '';
      rec.descMore.hidden = true;
      rec.desc.hidden = true;
    }
    if (rec.mounted && rec.srcdoc !== f.html) mount(rec, f);
    renderNotes(rec, f, box);
  }

  function renderFrames() {
    var seen = new Set();
    state.board.frames.forEach(function (f) {
      var box = boxOf(f.id);
      if (!box) return;
      var rec = frameEls.get(f.id);
      if (!rec) {
        rec = createFrame(f);
        frameEls.set(f.id, rec);
        framesEl.appendChild(rec.root);
      }
      updateFrame(rec, f, box);
      seen.add(f.id);
    });
    frameEls.forEach(function (rec, id) {
      if (seen.has(id)) return;
      rec.root.remove();
      frameEls.delete(id);
    });
    if (state.interacting && !frameEls.has(state.interacting)) setInteracting(null);
    if (state.placing && !frameEls.has(state.placing)) endPlacing();
    mountVisible();
  }

  function mountVisible() {
    if (!state.layout) return;
    var cam = state.camera;
    var vw = window.innerWidth, vh = window.innerHeight;
    var x0 = (0 - cam.x) / cam.scale - MOUNT_MARGIN;
    var y0 = (0 - cam.y) / cam.scale - MOUNT_MARGIN;
    var x1 = (vw - cam.x) / cam.scale + MOUNT_MARGIN;
    var y1 = (vh - cam.y) / cam.scale + MOUNT_MARGIN;
    state.board.frames.forEach(function (f) {
      var b = boxOf(f.id);
      var rec = frameEls.get(f.id);
      if (!b || !rec || rec.mounted) return;
      if (b.x + b.w < x0 || b.x > x1 || b.y + b.cardH < y0 || b.y > y1) return;
      mount(rec, f);
    });
  }
  function mountSoon() {
    if (mountQueued) return;
    mountQueued = true;
    requestAnimationFrame(function () { mountQueued = false; mountVisible(); });
  }

  function renderWires() {
    var L = state.layout;
    wiresEl.textContent = '';
    wiresEl.setAttribute('width', L.width);
    wiresEl.setAttribute('height', L.height);
    wiresEl.setAttribute('viewBox', '0 0 ' + L.width + ' ' + L.height);
    L.wires.forEach(function (w) {
      if (w.arrow) {
        var cx = w.arrow[0], cy = w.arrow[1];
        wiresEl.appendChild(svgEl('path', {
          'class': 'arrow', transform: 'rotate(' + w.angle + ' ' + cx + ' ' + cy + ')',
          d: 'M' + (cx - 4.5) + ' ' + (cy - 8) + 'L' + cx + ' ' + cy + 'L' + (cx + 4.5) + ' ' + (cy - 8) + 'Z'
        }));
      } else {
        wiresEl.appendChild(svgEl('path', { d: w.d }));
      }
    });
  }
  /* ---------------------------------- notes --------------------------------- */

  function renderNotes(rec, f, box) {
    rec.pins.textContent = '';
    rec.notes = [];
    if (!f.notes.length) return;
    f.notes.forEach(function (n) {
      var pin = el('button', 'pin');
      pin.type = 'button';
      pin.setAttribute('aria-label', t('note.button'));
      pin.dataset.tip = t('note.button');
      var leader = el('i', 'note-leader');
      var note = el('div', 'note');
      var text = el('p', 'note-text', n.text);
      var tools = el('div', 'note-tools');
      var edit = el('button', 'note-tool', t('note.edit'));
      edit.type = 'button';
      var del = el('button', 'note-tool', t('note.delete'));
      del.type = 'button';
      tools.appendChild(edit);
      tools.appendChild(del);
      note.appendChild(text);
      note.appendChild(tools);
      var selected = !!state.selected && state.selected.noteId === n.id && state.selected.frameId === f.id;
      note.classList.toggle('is-selected', selected);
      note.dataset.noteId = n.id;
      pin.dataset.noteId = n.id;
      pin.addEventListener('click', function (event) {
        event.stopPropagation();
        selectNote(f.id, n.id);
      });
      edit.addEventListener('click', function (event) { event.stopPropagation(); editNote(f, n); });
      del.addEventListener('click', function (event) { event.stopPropagation(); deleteNote(f, n); });
      rec.pins.appendChild(leader);
      rec.pins.appendChild(pin);
      rec.pins.appendChild(note);
      rec.notes.push({ n: n, pin: pin, note: note, leader: leader });
    });
    placeNotes(rec, box);
  }

  function placeNotes(rec, box) {
    var occupied = [];
    // One by one, pins and bubbles keep their screen size at any zoom.
    var k = state.interacting === rec.id ? 1 / state.camera.scale : 1;
    var scale = k === 1 ? '' : 'scale(' + num(k) + ')';
    rec.notes.forEach(function (item) {
      var px = item.n.x * box.w, py = item.n.y * box.h + box.barH;
      item.pin.style.left = px + 'px';
      item.pin.style.top = py + 'px';
      item.pin.style.transform = scale;
      if (state.notesHidden) return;
      item.leader.style.left = px + 'px';
      item.leader.style.top = py + 'px';
      item.note.style.transform = scale;
      item.note.style.transformOrigin = '0 0';
      var nw = item.note.offsetWidth * k, nh = item.note.offsetHeight * k;
      var pos = placeNote(px, py - box.barH, nw, nh, box.w, box.h);
      pos.top += box.barH + 5;
      if (state.interacting === rec.id) {
        // One by one, the bubble stays on the prototype, clear of the viewer bar.
      } else if (box.anchorId && box.y > nh + 50) {
        pos.left = Math.min(16, (box.w - nw) / 2);
        pos.top = -nh - 46;
      } else if (box.x + box.w >= state.layout.maxX - 1 && box.h > 300 &&
        state.camera.x + (box.x + box.w + nw + 38) * state.camera.scale < window.innerWidth) {
        pos.left = box.w + 30;
        pos.top = py - nh - 36;
      }
      for (const prior of occupied) {
        if (pos.left < prior.right && pos.left + nw > prior.left && pos.top + nh > prior.top && pos.top < prior.bottom)
          pos.top = prior.bottom + 8;
      }
      occupied.push({ left: pos.left, top: pos.top, right: pos.left + nw, bottom: pos.top + nh });
      pos.ax = clamp(px, pos.left, pos.left + nw);
      pos.ay = clamp(py, pos.top, pos.top + nh);
      item.note.style.left = pos.left + 'px';
      item.note.style.top = pos.top + 'px';
      var dx = pos.ax - px, dy = pos.ay - py;
      var len = Math.sqrt(dx * dx + dy * dy);
      item.leader.style.width = len + 'px';
      item.leader.style.transform = 'rotate(' + Math.atan2(dy, dx) + 'rad)';
      item.leader.style.display = len < 3 ? 'none' : '';
    });
  }

  function commitNotes(f) {
    commit(f.id, { notes: f.notes.map(function (n) { return { id: n.id, x: n.x, y: n.y, text: n.text }; }) });
  }

  function setNotesHidden(hidden) {
    state.notesHidden = !!hidden;
    d.body.classList.toggle('is-notes-hidden', state.notesHidden);
    var btn = $('tool-notes');
    if (btn) {
      var label = state.notesHidden ? t('notes.show') : t('notes.hide');
      btn.setAttribute('aria-pressed', state.notesHidden ? 'true' : 'false');
      btn.setAttribute('aria-label', label);
      btn.dataset.tip = t('tool.notesTip', { label: label });
    }
    if (!state.notesHidden) {
      frameEls.forEach(function (rec, id) {
        if (rec.notes.length) placeNotes(rec, boxOf(id));
      });
    }
  }

  function selectNote(frameId, noteId) {
    if (frameId && noteId && state.notesHidden) setNotesHidden(false);
    state.selected = frameId && noteId ? { frameId: frameId, noteId: noteId } : null;
    frameEls.forEach(function (rec) {
      rec.notes.forEach(function (item) {
        item.note.classList.toggle('is-selected',
          !!state.selected && state.selected.frameId === rec.id && state.selected.noteId === item.n.id);
      });
      if (rec.notes.length) placeNotes(rec, boxOf(rec.id));
    });
  }

  function deleteNote(f, n) {
    f.notes = f.notes.filter(function (x) { return x !== n; });
    if (state.selected && state.selected.noteId === n.id) state.selected = null;
    commitNotes(f);
    scheduleRender();
  }

  // Edit in screen space. A draft is local until the reviewer saves it.
  function editNote(f, note) {
    var rect = frameEls.get(f.id).view.getBoundingClientRect();
    var editor = $('note-editor'), input = $('note-input');
    state.editing = { frameId: f.id, ...note };
    input.value = note.text;
    editor.hidden = false;
    var x = rect.left + note.x * rect.width, y = rect.top + note.y * rect.height;
    var left = x + 14, top = y + 12;
    if (left + editor.offsetWidth + 12 > innerWidth) left = x - 14 - editor.offsetWidth;
    if (top + editor.offsetHeight + 12 > innerHeight) top = y - 12 - editor.offsetHeight;
    editor.style.left = clamp(left, 12, innerWidth - editor.offsetWidth - 12) + 'px';
    editor.style.top = clamp(top, 12, innerHeight - editor.offsetHeight - 12) + 'px';
    d.body.classList.add('is-editing');
    input.focus();
    input.select();
  }

  function finishNote(save) {
    if (!state.editing) return;
    const { frameId, ...note } = state.editing;
    const value = $('note-input').value.trim();
    if (save && !value) { $('note-input').focus(); return; }
    const frame = find(frameId);
    if (save && frame) {
      const existing = frame.notes.find(n => n.id === note.id);
      if (existing) existing.text = value;
      else frame.notes.push({ ...note, text: value });
      commitNotes(frame);
    }
    state.editing = null;
    state.selected = null;
    $('note-editor').hidden = true;
    d.body.classList.remove('is-editing');
    scheduleRender();
    resumeRefresh();
  }

  function beginPlacing(frameId) {
    if (state.placing === frameId) { endPlacing(); return; }
    if (find(frameId)?.notes.length >= 100) { toast(t('note.limit')); return; }
    if (state.notesHidden) setNotesHidden(false);
    state.placing = frameId;
    selectNote(null, null);
    renderViewer();
    frameEls.forEach(function (rec, id) { rec.root.classList.toggle('is-placing', id === frameId); });
    d.body.classList.add('is-placing');
    toast(t('note.place'));
  }

  function endPlacing() {
    state.placing = null;
    frameEls.forEach(function (rec) { rec.root.classList.remove('is-placing'); });
    d.body.classList.remove('is-placing');
    renderViewer();
  }

  function addNoteAt(frame, clientX, clientY) {
    const rect = frameEls.get(frame.id).view.getBoundingClientRect();
    endPlacing();
    editNote(frame, {
      id: newNoteId(),
      x: clamp((clientX - rect.left) / rect.width, 0, 1),
      y: clamp((clientY - rect.top) / rect.height, 0, 1),
      text: ''
    });
  }

  /* ------------------------------ interactions ------------------------------ */

  var beforePreview = null;

  function orderedFrames() {
    // Review anchors first, then proceed by iteration depth and spatial order.
    return [...state.layout.items].sort((a, b) =>
      Number(!!b.anchorId) - Number(!!a.anchorId) ||
      a.depth - b.depth || a.y - b.y || a.x - b.x);
  }

  function stepFrame(delta) {
    const frames = orderedFrames();
    if (!frames.length || state.editing) return;
    const current = frames.findIndex(f => f.id === state.interacting);
    setInteracting(frames[(current + delta + frames.length) % frames.length].id);
  }

  function renderViewer() {
    $('review-tools').hidden = !state.board.frames.length;
    const frame = find(state.interacting);
    if (!frame) { $('viewer-desc').hidden = true; return; }
    const frames = orderedFrames();
    const position = frames.findIndex(f => f.id === frame.id) + 1;
    $('viewer-page').textContent = position + ' / ' + frames.length;
    $('viewer-title').textContent = frameEls.get(frame.id).title.textContent;
    $('viewer-size').textContent = frame.width + ' × ' + frame.height;
    for (const button of $('viewer-actions').querySelectorAll('[data-status]')) {
      button.setAttribute('aria-pressed', String(frame.status === button.dataset.status));
    }
    $('viewer-note').setAttribute('aria-pressed', String(state.placing === frame.id));
    $('viewer-note').textContent = state.placing === frame.id ? t('note.cancel') : t('note.button');
    renderViewerDesc(frame);
  }

  // The description stays readable below the prototype while viewing one by one.
  function renderViewerDesc(frame) {
    var box = $('viewer-desc'), text = $('viewer-desc-text'), more = $('viewer-desc-more');
    var desc = frame && frame.description ? String(frame.description) : '';
    box.hidden = !desc;
    if (!desc) return;
    setText(text, desc);
    box.classList.remove('is-folded', 'is-open');
    text.style.webkitLineClamp = '';
    var lines = Math.round(text.offsetHeight / DESC_LINE);
    var fold = lines > DESC_FOLD;
    var folded = fold && state.viewerDescOpen !== frame.id;
    box.classList.toggle('is-folded', folded);
    box.classList.toggle('is-open', fold && !folded);
    text.style.webkitLineClamp = folded ? String(DESC_PEEK) : '';
    more.hidden = !fold;
    setText(more, folded ? t('desc.more') : t('desc.less'));
    more.setAttribute('aria-expanded', folded ? 'false' : 'true');
  }

  function viewerDescSpace() {
    var box = $('viewer-desc');
    return box.hidden ? 0 : box.offsetHeight + 12;
  }

  function frameCamera(id) {
    var box = boxOf(id);
    if (!box) return;
    var width = box.nw * box.scale, height = box.nh * box.scale;
    var margin = window.innerWidth < 580 ? 10 : 26;
    const top = $('viewer').getBoundingClientRect().bottom + 14;
    var bottom = window.innerHeight - margin - viewerDescSpace();
    var scale = Math.min((window.innerWidth - insetLeft() - 2 * margin) / width,
      Math.max(40, bottom - top) / height, Math.max(1.45, 1 / box.scale));
    setCamera({
      scale: scale,
      x: Math.round(centerX() - (box.x + box.w / 2) * scale),
      y: Math.round((bottom + top) / 2 - (box.y + box.barH + height / 2) * scale)
    });
  }

  function setInteracting(id) {
    if (state.interacting === id || state.editing) return;
    if (state.placing) endPlacing();
    var previous = frameEls.get(state.interacting);
    if (previous) previous.root.classList.remove('is-live');
    if (state.selected) selectNote(null, null);
    var rec = frameEls.get(id), frame = find(id);
    state.interacting = rec && frame ? id : null;
    d.body.classList.toggle('is-viewing', !!state.interacting);
    $('viewer').hidden = !state.interacting;
    if (!state.interacting) {
      if (beforePreview) {
        state.autoFit = beforePreview.auto;
        if (state.autoFit) fitAll(); else setCamera(beforePreview.camera);
        beforePreview = null;
      }
      if (previous && previous.notes.length) placeNotes(previous, boxOf(previous.id));
      if (previous) previous.view.focus({ preventScroll: true });
      return;
    }
    if (!beforePreview) beforePreview = { camera: state.camera, auto: state.autoFit };
    state.autoFit = false;
    if (!rec.mounted) mount(rec, frame);
    rec.root.classList.add('is-live');
    renderViewer();
    frameCamera(id);
    if (rec.notes.length) placeNotes(rec, boxOf(id));
  }

  /*
   * The canvas gets its own compositing layer only while a gesture is moving
   * it. A layer that stays promoted keeps the bitmap it was painted at:
   * Safari/WKWebView paints it at 1x of its own size and stretches it by the
   * camera scale, so a frame zoomed in (one by one, or past 100%) turns
   * blurry. Dropping the hint when the gesture settles repaints at the real
   * scale.
   */
  var MOVE_SETTLE_MS = 160;
  var moveTimer = 0;
  function markMoving() {
    if (!world.classList.contains('is-moving')) world.classList.add('is-moving');
    clearTimeout(moveTimer);
    moveTimer = setTimeout(function () { world.classList.remove('is-moving'); }, MOVE_SETTLE_MS);
  }

  function setCamera(cam, moving) {
    if (moving) markMoving();
    state.camera = cam;
    applyCamera();
  }

  function applyCamera() {
    var cam = state.camera;
    world.style.transform = 'translate(' + num(cam.x) + 'px,' + num(cam.y) + 'px) scale(' + cam.scale + ')';
    var gap = Math.max(22, 26 * cam.scale);
    stage.style.setProperty('--dot-gap', num(gap) + 'px');
    stage.style.setProperty('--dot-r', num(clamp(1.1 * cam.scale, 0.9, 1.3)) + 'px');
    stage.style.setProperty('--dot-x', num(cam.x % gap) + 'px');
    stage.style.setProperty('--dot-y', num(cam.y % gap) + 'px');
    $('zoom-label').textContent = Math.round(cam.scale * 100) + '%';
    updateMiniView();
    mountSoon();
  }

  function chromeRects() {
    var out = [];
    ['strip', 'review-tools', 'toolbar', 'minimap'].forEach(function (id) {
      var node = $(id);
      if (!node) return;
      var r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    });
    return out;
  }

  function fitAll() {
    if (!state.layout) return;
    const L = state.layout;
    const rects = L.items.map(it => ({ ...it, x: it.x - L.minX, y: it.y - L.minY }));
    var left = insetLeft();
    var chrome = chromeRects().map(c => ({ ...c, x: c.x - left }));
    state.camera = bestFit(L.width, L.height, window.innerWidth - left, window.innerHeight, rects, chrome);
    state.camera.x += left - L.minX * state.camera.scale;
    state.camera.y -= L.minY * state.camera.scale;
    state.autoFit = true;
    applyCamera();
    mountVisible();
    frameEls.forEach((rec, id) => { if (rec.notes.length) placeNotes(rec, boxOf(id)); });
  }

  function focusBand(band) {
    var w = band.x1 - band.x0, h = band.bottom - band.top;
    var cam = fitCamera(w, h, window.innerWidth - insetLeft(), window.innerHeight, { top: 62, right: 24, bottom: 56, left: 24 });
    state.camera = {
      scale: clamp(cam.scale, ZOOM_MIN, 1),
      x: Math.round(centerX() - (band.x0 + w / 2) * cam.scale),
      y: Math.round(window.innerHeight / 2 - (band.top + h / 2) * cam.scale)
    };
    state.autoFit = false;
    applyCamera();
  }

  function zoomBy(factor) {
    var cam = state.camera;
    state.autoFit = false;
    setCamera(zoomAt(cam, centerX(), window.innerHeight / 2, cam.scale * factor));
  }

  function resetLayout() {
    state.board.frames.forEach(function (f) {
      if (f.x !== null || f.y !== null) { f.x = null; f.y = null; commit(f.id, { x: null, y: null }); }
    });
    relayout();
    scheduleRender();
    fitAll();
    toast(t('layout.restored'));
  }

  /* -------------------------------- minimap --------------------------------- */

  function renderMini() {
    var L = state.layout;
    var s = Math.min(146 / Math.max(1, L.width), 96 / Math.max(1, L.height));
    mini = { s: s, w: Math.max(24, Math.round(L.width * s)), h: Math.max(24, Math.round(L.height * s)) };
    miniInner.style.width = mini.w + 'px';
    miniInner.style.height = mini.h + 'px';
    miniInner.textContent = '';
    L.items.forEach(function (it) {
      var node = el('div', 'mini-frame');
      var f = find(it.id);
      if (it.anchorId) node.classList.add('is-anchor');
      if (f && f.status === 'adopt') node.classList.add('is-adopt');
      if (f && f.status === 'reject') node.classList.add('is-reject');
      node.style.left = num((it.x - L.minX) * s) + 'px';
      node.style.top = num((it.y - L.minY) * s) + 'px';
      node.style.width = Math.max(2, num(it.w * s)) + 'px';
      node.style.height = Math.max(2, num(it.cardH * s)) + 'px';
      miniInner.appendChild(node);
    });
    miniView = el('div', 'mini-view');
    miniInner.appendChild(miniView);
    updateMiniView();
  }

  function updateMiniView() {
    if (!miniView) return;
    var cam = state.camera;
    var vw = window.innerWidth, vh = window.innerHeight;
    miniView.style.left = num((-cam.x / cam.scale - state.layout.minX) * mini.s) + 'px';
    miniView.style.top = num((-cam.y / cam.scale - state.layout.minY) * mini.s) + 'px';
    miniView.style.width = num((vw / cam.scale) * mini.s) + 'px';
    miniView.style.height = num((vh / cam.scale) * mini.s) + 'px';
  }

  function miniJump(event) {
    var rect = miniInner.getBoundingClientRect();
    var wx = (event.clientX - rect.left) / mini.s + state.layout.minX;
    var wy = (event.clientY - rect.top) / mini.s + state.layout.minY;
    state.camera = {
      scale: state.camera.scale,
      x: centerX() - wx * state.camera.scale,
      y: window.innerHeight / 2 - wy * state.camera.scale
    };
    state.autoFit = false;
    applyCamera();
  }

  /* ------------------------------ empty states ------------------------------ */

  function renderEmpty() {
    var box = $('empty');
    $('minimap').hidden = !state.board.frames.length;
    $('strip-counts').hidden = !state.board.frames.length;
    box.querySelector('.empty-art').toggleAttribute('hidden', !!state.error);
    var title = $('empty-title'), text = $('empty-text');
    var retry = $('empty-retry'), importBtn = $('empty-import');
    if (state.error) {
      title.textContent = t('empty.errorTitle');
      text.textContent = state.error;
      retry.hidden = false;
      importBtn.hidden = true;
      box.hidden = false;
    } else if (!state.board.frames.length) {
      title.textContent = t('empty.title');
      text.textContent = STANDALONE ? t('empty.standalone') : t('empty.served');
      retry.hidden = true;
      importBtn.hidden = false;
      box.hidden = false;
    } else {
      box.hidden = true;
    }
  }

  var toastTimer = null;
  function toast(message) {
    var node = $('toast');
    node.textContent = message;
    node.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.classList.remove('is-on'); }, 3400);
  }

  function showBanner(message, action, handler) {
    var banner = $('banner');
    $('banner-text').textContent = message;
    var btn = $('banner-action');
    btn.textContent = action;
    btn.onclick = handler;
    banner.hidden = false;
  }
  function hideBanner() { $('banner').hidden = true; }

  /* ----------------------------- import / export ---------------------------- */

  function readFiles(list) {
    var files = Array.prototype.slice.call(list || []).filter(function (f) {
      return /\.html?$/i.test(f.name);
    });
    return Promise.all(files.map(function (f) {
      return f.text().then(function (html) { return { name: f.name, html: html }; });
    }));
  }

  function importFiles(list) {
    return readFiles(list).then(async function (files) {
      if (!files.length) { toast(t('import.none')); return; }
      var usable = files.filter(function (f) {
        return f.html.slice(0, 100).indexOf('html-canvas:standalone') < 0;
      });
      if (usable.length !== files.length) toast(t('import.snapshots'));
      if (!usable.length) return;
      if (STANDALONE) { importLocal(usable); return; }
      if (!await saver.flush()) return;
      return apiPost('api/import', { files: usable }).then(function (board) {
        applyBoard(board);
        fitAll();
        setConn('online');
        toast(t('import.done', { count: usable.length }));
      }).catch(function (err) {
        toast(t('import.failed', { message: err && err.message ? err.message : t('error.unknown') }));
      });
    }).catch(function () { toast(t('import.readFailed')); });
  }

  function importLocal(files) {
    var added = 0, skipped = 0, oversized = 0, overBoard = 0;
    var frames = state.board.frames.slice();
    var seen = new Set(frames.map(function (f) { return f.id; }));
    var unique = [];
    files.forEach(function (file) {
      if (seen.has(file.name)) { skipped++; return; }
      seen.add(file.name);
      unique.push(file);
    });
    var check = validateImportSizes(frames, unique);
    check.rejected.forEach(function (r) {
      if (r.reason === 'file') oversized++;
      else overBoard++;
    });
    check.accepted.forEach(function (file) {
      var f = global.__CANVAS_PARSE_FRAME__(file.name, file.html);
      frames.push(f);
      added++;
    });
    if (added) {
      frames.sort(function (a, b) { return compareText(a.id, b.id); });
      state.unexported = true;
      state.board = Object.assign({}, state.board, { frames: frames });
      relayout();
      scheduleRender();
      fitAll();
    }
    var notes = [];
    if (added) notes.push(t('import.done', { count: added }));
    if (skipped) notes.push(t('import.duplicates', { count: skipped }));
    if (oversized) notes.push(t('import.fileLimit', { count: oversized }));
    if (overBoard) notes.push(t('import.boardLimit', { count: overBoard }));
    toast(notes.length ? notes.join(t('import.separator')) : t('import.nothing'));
  }

  function safeFileName(name) {
    var out = String(name || 'canvas').replace(/[\\/:*?"<>|]/g, '-').trim();
    return out || 'canvas';
  }

  async function copyFeedback() {
    if (state.editing) return;
    const text = reviewText(state.board);
    try {
      await navigator.clipboard.writeText(text);
      toast(t('review.copied'));
    } catch {
      const field = $('feedback-text');
      field.value = text;
      $('feedback-dialog').showModal();
      field.focus();
      field.select();
    }
  }

  function exportBoard() {
    return saver.flush().then(function (ok) {
      if (!ok) return;
      if (STANDALONE) { downloadSnapshot(); return; }
      var a = el('a');
      a.href = 'api/export';
      a.rel = 'noopener';
      d.body.appendChild(a);
      a.click();
      a.remove();
    });
  }

  function downloadSnapshot() {
    var html = serializeStandalone(global.__CANVAS_TEMPLATE__, state.board);
    if (!html) { toast(t('export.noTemplate')); return; }
    var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = el('a');
    a.href = url;
    a.download = safeFileName(state.board.name) + '-canvas.html';
    d.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    state.unexported = false;
    renderMode();
    toast(t('export.requested'));
  }

  /* -------------------------------- pointers -------------------------------- */

  function targetFrame(node) {
    return node && node.closest ? node.closest('.frame') : null;
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (state.editing) { $('note-input').focus(); return; }
    if (state.interacting) {
      var liveNote = event.target.closest('.frame.is-live .note');
      if (state.placing && event.target.closest('.frame-view')) {
        event.preventDefault();
        addNoteAt(find(state.interacting), event.clientX, event.clientY);
      } else if (event.target.closest('.frame.is-live .pin, .frame.is-live .note-tool')) {
        // Pins and note tools answer their own clicks.
      } else if (liveNote) {
        selectNote(state.interacting, liveNote.dataset.noteId);
      } else if (state.selected) {
        selectNote(null, null);
      } else setInteracting(null);
      return;
    }
    if (event.target.closest('.head')) return;
    if (state.selected && !event.target.closest('.note, .pin')) selectNote(null, null);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) { startPinch(); return; }
    if (pointers.size > 2) return;

    var target = event.target;
    if (target.closest('button, input, textarea, a')) return;
    var frameEl = targetFrame(target);

    if (state.placing && (!frameEl || frameEl.dataset.id !== state.placing)) endPlacing();
    if (state.placing && frameEl && frameEl.dataset.id === state.placing) {
      var placingFrame = find(state.placing);
      if (placingFrame && target.closest('.frame-view')) {
        event.preventDefault();
        addNoteAt(placingFrame, event.clientX, event.clientY);
        return;
      }
    }

    var start = { x: event.clientX, y: event.clientY };
    if (state.spaceDown || !frameEl) {
      drag = { kind: 'pan', start: start, cam: Object.assign({}, state.camera), moved: false };
    } else {
      var id = frameEl.dataset.id;
      var b = boxOf(id);
      var noteEl = target.closest('.note');
      var pinEl = target.closest('.pin');
      if (pinEl) { selectNote(id, pinEl.dataset.noteId); return; }
      if (noteEl) {
        var f = find(id);
        var n = f && f.notes.filter(function (x) { return x.id === noteEl.dataset.noteId; })[0];
        if (!n) return;
        selectNote(id, n.id);
        drag = { kind: 'note', id: id, note: n, box: b, start: start, ox: n.x, oy: n.y, moved: false };
      } else if (b) {
        drag = { kind: 'frame', id: id, box: b, start: start, ox: b.x, oy: b.y, moved: false, rec: frameEls.get(id) };
      } else {
        return;
      }
    }
    try { event.target.setPointerCapture(event.pointerId); } catch (e) { /* synthetic events */ }
    event.preventDefault();
  }

  function startPinch() {
    var list = Array.from(pointers.values());
    if (list.length < 2) return;
    drag = null;
    pinch = {
      origin: { ...state.camera },
      dist: Math.max(1, Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y)),
      scale: state.camera.scale,
      cx: (list[0].x + list[1].x) / 2,
      cy: (list[0].y + list[1].y) / 2
    };
  }

  function onPointerMove(event) {
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size >= 2) {
      var list = Array.from(pointers.values());
      var dist = Math.max(1, Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y));
      var cx = (list[0].x + list[1].x) / 2, cy = (list[0].y + list[1].y) / 2;
      var cam = zoomAt(pinch.origin, pinch.cx, pinch.cy, pinch.scale * (dist / pinch.dist));
      cam.x += cx - pinch.cx;
      cam.y += cy - pinch.cy;
      state.autoFit = false;
      setCamera(cam, true);
      return;
    }
    if (!drag) return;
    var dx = event.clientX - drag.start.x, dy = event.clientY - drag.start.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    if (!drag.moved) { drag.moved = true; d.body.classList.add('is-dragging'); }
    if (drag.kind === 'pan') {
      state.autoFit = false;
      setCamera({ scale: drag.cam.scale, x: drag.cam.x + dx, y: drag.cam.y + dy }, true);
    } else if (drag.kind === 'frame') {
      var s = state.camera.scale;
      drag.box.x = Math.round(drag.ox + dx / s);
      drag.box.y = Math.round(drag.oy + dy / s);
      drag.rec.root.style.left = drag.box.x + 'px';
      drag.rec.root.style.top = drag.box.y + 'px';
      state.layout.wires = computeWires(state.layout);
      renderWires();
      renderMini();
    } else if (drag.kind === 'note') {
      var scale = state.camera.scale;
      drag.note.x = clamp(drag.ox + dx / scale / drag.box.w, 0, 1);
      drag.note.y = clamp(drag.oy + dy / scale / drag.box.h, 0, 1);
      var rec = frameEls.get(drag.id);
      if (rec) placeNotes(rec, drag.box);
    }
  }

  function onPointerUp(event) {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!drag) { resumeRefresh(); return; }
    var current = drag;
    drag = null;
    d.body.classList.remove('is-dragging');
    try { stage.releasePointerCapture(event.pointerId); } catch (e) { /* not captured */ }
    if (!current.moved && current.kind === 'frame' && event.type === 'pointerup' && event.pointerType === 'touch') {
      setInteracting(current.id);
    }
    if (current.moved && current.kind === 'frame') {
      var f = find(current.id);
      if (f) { f.x = current.box.x; f.y = current.box.y; commit(f.id, { x: f.x, y: f.y }); }
      relayout();
      render();
    } else if (current.moved && current.kind === 'note') {
      var frame = find(current.id);
      if (frame) {
        var moved = frame.notes.filter(function (x) { return x.id === current.note.id; })[0];
        if (moved) { moved.x = current.note.x; moved.y = current.note.y; }
        commitNotes(frame);
      }
      render();
    }
    if (renderDeferred) { renderDeferred = false; render(); }
    resumeRefresh();
  }

  function onDoubleClick(event) {
    var frameEl = targetFrame(event.target);
    if (state.editing || !frameEl || !event.target.closest('.frame-view')) return;
    if (event.target.closest('.note, .pin')) return;
    if (state.placing) { endPlacing(); return; }
    selectNote(null, null);
    setInteracting(state.interacting === frameEl.dataset.id ? null : frameEl.dataset.id);
  }

  function onWheel(event) {
    if (state.interacting || state.editing) return;
    event.preventDefault();
    var cam = state.camera;
    state.autoFit = false;
    if (event.shiftKey) {
      setCamera({ scale: cam.scale, x: cam.x - (event.deltaX || event.deltaY), y: cam.y }, true);
      return;
    }
    var delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1);
    if (event.ctrlKey || event.metaKey) delta *= 1.6;
    var factor = clamp(Math.exp(-delta * 0.0016), 0.5, 2);
    setCamera(zoomAt(cam, event.clientX, event.clientY, cam.scale * factor), true);
  }

  function onKeyDown(event) {
    var tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || $('conflict').open || $('feedback-dialog').open) return;
    if (state.editing) { if (event.key === 'Escape') finishNote(false); return; }
    if (event.key === 'Escape') {
      if (state.placing) endPlacing();
      else if (state.interacting) setInteracting(null);
      else if (state.selected) selectNote(null, null);
      return;
    }
    if (state.interacting) {
      if (event.key === 'ArrowLeft') stepFrame(-1);
      if (event.key === 'ArrowRight') stepFrame(1);
      return;
    }
    if (event.key === ' ' && !event.repeat &&
        !(event.target && event.target.closest && event.target.closest('button, input, textarea, a'))) {
      state.spaceDown = true;
      d.body.classList.add('is-panning');
      event.preventDefault();
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && state.selected) {
      var f = find(state.selected.frameId);
      var n = f && f.notes.filter(function (x) { return x.id === state.selected.noteId; })[0];
      if (f && n) { event.preventDefault(); deleteNote(f, n); }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'f' || event.key === '0') fitAll();
    else if (event.key === 'n' || event.key === 'N') {
      setNotesHidden(!state.notesHidden);
      toast(state.notesHidden ? t('notes.hidden') : t('notes.shown'));
    } else if (event.key === '1') {
      state.autoFit = false;
      setCamera(zoomAt(state.camera, centerX(), window.innerHeight / 2, 1));
    } else if (event.key === '=' || event.key === '+') zoomBy(1.2);
    else if (event.key === '-' || event.key === '_') zoomBy(1 / 1.2);
  }
  function onKeyUp(event) {
    if (event.key === ' ') { state.spaceDown = false; d.body.classList.remove('is-panning'); }
  }

  /* ---------------------------------- boot ---------------------------------- */

  function hasFiles(event) {
    var types = event.dataTransfer && event.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, 'Files') >= 0;
  }

  function bind() {
    $('note-editor').addEventListener('submit', function(event) { event.preventDefault(); finishNote(true); });
    $('note-cancel').addEventListener('click', function() { finishNote(false); });
    $('note-input').addEventListener('keydown', function(event) {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); finishNote(false); }
      else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); finishNote(true); }
    });
    $('conflict').addEventListener('cancel', event => event.preventDefault());
    $('copy-feedback').addEventListener('click', copyFeedback);
    d.querySelectorAll('[data-agent] .agent-send').forEach(function (button) { button.addEventListener('click', sendAgent); });
    $('agent-panel-toggle').addEventListener('click', function () {
      storeSet(PANEL_KEY, panelCollapsed() ? '1' : '0');
      renderPanel();
    });
    $('fresh-flag-go').addEventListener('click', function () {
      showFrames(Array.from(fresh));
      $('fresh-flag').hidden = true;
    });
    $('fresh-flag-close').addEventListener('click', function () { $('fresh-flag').hidden = true; });
    $('frames').addEventListener('pointerdown', function (event) {
      var card = event.target.closest && event.target.closest('.frame');
      if (card && card.dataset.id) clearFresh(card.dataset.id);
    }, true);
    d.addEventListener('visibilitychange', function () { if (!d.hidden && agent.on && isLive()) loadAgent(); });
    $('review-start').addEventListener('click', () => stepFrame(1));
    $('viewer-prev').addEventListener('click', () => stepFrame(-1));
    $('viewer-next').addEventListener('click', () => stepFrame(1));
    $('viewer-actions').addEventListener('click', function(event) {
      if (!state.interacting || state.editing) return;
      const rec = frameEls.get(state.interacting);
      if (event.target.id === 'viewer-note') beginPlacing(state.interacting);
      else if (event.target.dataset.status) rec.btns[event.target.dataset.status].click();
    });
    $('viewer-back').addEventListener('click', function () { setInteracting(null); });
    $('viewer-desc-more').addEventListener('click', function () {
      if (!state.interacting) return;
      state.viewerDescOpen = state.viewerDescOpen === state.interacting ? null : state.interacting;
      renderViewerDesc(find(state.interacting));
      frameCamera(state.interacting);
      var live = frameEls.get(state.interacting);
      if (live && live.notes.length) placeNotes(live, boxOf(state.interacting));
    });
    window.addEventListener('message', function(event) {
      if (event.data !== 'html-canvas:exit' || !state.interacting) return;
      var active = frameEls.get(state.interacting);
      if (active && active.ifr.contentWindow === event.source) setInteracting(null);
    });
    stage.addEventListener('pointerdown', onPointerDown);
    stage.addEventListener('pointermove', onPointerMove);
    stage.addEventListener('pointerup', onPointerUp);
    stage.addEventListener('pointercancel', onPointerUp);
    stage.addEventListener('dblclick', onDoubleClick);
    stage.addEventListener('wheel', onWheel, { passive: false });
    d.addEventListener('keydown', onKeyDown);
    d.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', function () {
      state.spaceDown = false;
      d.body.classList.remove('is-panning');
    });
    window.addEventListener('resize', function () {
      if (state.interacting) {
        renderViewerDesc(find(state.interacting));
        frameCamera(state.interacting);
        var live = frameEls.get(state.interacting);
        if (live && live.notes.length) placeNotes(live, boxOf(state.interacting));
      }
      else if (state.autoFit) fitAll(); else applyCamera();
    });

    $('zoom-in').addEventListener('click', function () { zoomBy(1.25); });
    $('zoom-out').addEventListener('click', function () { zoomBy(1 / 1.25); });
    $('zoom-label').addEventListener('click', function () {
      state.autoFit = false;
      setCamera(zoomAt(state.camera, centerX(), window.innerHeight / 2, 1));
    });
    $('tool-fit').addEventListener('click', fitAll);
    $('tool-reset').addEventListener('click', resetLayout);
    $('tool-notes').addEventListener('click', function () {
      setNotesHidden(!state.notesHidden);
      toast(state.notesHidden ? t('notes.hidden') : t('notes.shown'));
    });
    $('tool-import').addEventListener('click', function () { $('picker').click(); });
    $('tool-export').addEventListener('click', exportBoard);
    $('strip-mode').addEventListener('click', exportBoard);
    window.addEventListener('beforeunload', event => {
      if (!state.unexported && !saver.isBusy() && !state.editing) return;
      event.preventDefault();
      event.returnValue = true;
    });
    $('tool-help').addEventListener('click', function () { togglePopover('help'); });
    $('tool-lang').addEventListener('click', function () { togglePopover('lang-menu'); });
    $('lang-menu').addEventListener('click', function (event) {
      var item = event.target.closest('[data-lang]');
      if (!item) return;
      togglePopover(null);
      setLang(item.dataset.lang, true);
      $('tool-lang').focus();
    });
    $('lang-menu').addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { togglePopover(null); $('tool-lang').focus(); }
    });
    $('picker').addEventListener('change', function (event) {
      importFiles(event.target.files);
      event.target.value = '';
    });
    $('empty-import').addEventListener('click', function () { $('picker').click(); });
    $('empty-retry').addEventListener('click', function () {
      state.error = null;
      renderEmpty();
      refresh().then(function () { if (!state.error) fitAll(); });
    });

    miniInner.addEventListener('pointerdown', function (event) {
      event.preventDefault();
      miniJump(event);
      try { miniInner.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
    });
    miniInner.addEventListener('pointermove', function (event) {
      if (event.buttons) miniJump(event);
    });

    window.addEventListener('dragover', function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      $('drop').hidden = false;
    });
    window.addEventListener('dragleave', function (event) {
      if (event.relatedTarget) return;
      $('drop').hidden = true;
    });
    window.addEventListener('drop', function (event) {
      $('drop').hidden = true;
      if (!hasFiles(event)) return;
      event.preventDefault();
      importFiles(event.dataTransfer.files);
    });
  }

  function remeasureDescs() {
    descCache.clear();
    if (!state.layout || !state.board.frames.length) return;
    relayout();
    scheduleRender();
    if (state.autoFit && !state.interacting) fitAll();
  }

  /*
   * The page stays hidden (html.is-booting in style.css) until the board is
   * laid out and the frames in view have loaded, at most REVEAL_WAIT_MS, so
   * the first thing on screen is the whole board. Going from board to board,
   * the browser keeps the board before on screen until then.
   */
  var REVEAL_WAIT_MS = 800;
  function reveal() {
    var root = d.documentElement;
    if (!root.classList.contains('is-booting')) return;
    var shown = false;
    function show() {
      if (shown) return;
      shown = true;
      requestAnimationFrame(function () {
        root.classList.remove('is-booting');
        // The view transition from the board before (style.css) ends here.
        var vt = global.__canvasTransition;
        global.__canvasTransition = null;
        if (vt) requestAnimationFrame(function () { vt.skipTransition(); });
      });
    }
    var waiting = [];
    frameEls.forEach(function (rec) { if (rec.mounted && rec.loaded) waiting.push(rec.loaded); });
    Promise.all(waiting).then(show);
    setTimeout(show, REVEAL_WAIT_MS);
  }

  // The board the server put in the page (lib/server.mjs withBoard), if any.
  function pageBoard() {
    var node = $('board-data');
    if (!node) return null;
    node.remove();
    try {
      var board = JSON.parse(node.textContent);
      return board && typeof board === 'object' && Array.isArray(board.frames) ? board : null;
    } catch (e) { return null; }
  }

  function boot() {
    if (d.fonts && d.fonts.ready) d.fonts.ready.then(remeasureDescs, function () {});
    lang = readLang();
    translatePage();
    setNotesHidden(false);
    bind();
    if (STANDALONE) {
      applyBoard(global.__CANVAS__, null);
      fitAll();
      reveal();
      return;
    }
    var first = pageBoard();
    (first ? Promise.resolve(first) : apiBoard()).then(function (board) {
      if (board) applyBoard(board, null);
      else { state.layout = computeLayout([]); render(); }
      fitAll();
      reveal();
      connectEvents();
    }).catch(function (err) {
      state.error = err && err.message ? err.message : t('error.server');
      state.layout = computeLayout([]);
      render();
      reveal();
      connectEvents();
    });
  }

  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
