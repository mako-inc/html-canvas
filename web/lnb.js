/*
 * Hub board list. Loaded only by the hub (lib/hub.mjs): on a board page it
 * adds a collapsible list of every board on the left; on the hub's own list
 * page it only marks boards with new prototypes.
 *
 * Whether a board is unread comes from the hub (GET /api/boards "unread":
 * its prototype files changed after the owner last had it open), so every
 * browser and the menu bar app agree. Opening a board tells the hub
 * (POST /b/<name>/api/seen). Times are the hub's own.
 *
 * Before the hub kept this, each browser kept its own list in localStorage.
 * The first time a browser finds the hub without any seen time, it hands that
 * list over once (POST /api/seen), taking boards it never listed as read the
 * way the old first visit did.
 * With ?embed=1 (a host app such as Usage Meter shows the board next to its
 * own list) the board page gets no list, only the seen record.
 * Board names are written with textContent only.
 */
(function (global) {
  'use strict';

  var d = document;
  var I18N = global.__CANVAS_I18N__ || null;
  var SEEN_KEY = 'html-canvas.seen';
  var MOVED_KEY = 'html-canvas.seen.moved';
  var COLLAPSED_KEY = 'html-canvas.lnb.collapsed';
  var SCROLL_KEY = 'html-canvas.lnb.scroll';
  var LIST_KEY = 'html-canvas.lnb.list';
  var POLL_MS = 30000;
  var PANEL = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3" width="11" height="10" rx="2"></rect><path d="M6.5 3v10"></path></svg>';

  function read(store, key) {
    try { return global[store].getItem(key); } catch (e) { return null; }
  }
  function write(store, key, value) {
    try { global[store].setItem(key, value); } catch (e) { /* storage blocked */ }
  }

  function lang() { return (I18N && I18N.normalize(d.documentElement.lang)) || 'en'; }
  function t(key, params) { return I18N ? I18N.t(lang(), key, params) : key; }

  function currentName() {
    var m = global.location.pathname.match(/^\/b\/([^/]+)\//);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return null; }
  }

  /* ------------------------------ seen and unread ----------------------------- */

  function post(path, body) {
    return fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  // The one-time hand-over of this browser's old seen list. Resolves to true
  // when the hub took something, so the caller reads the list again.
  function moveSeen(list) {
    if (read('localStorage', MOVED_KEY)) return Promise.resolve(false);
    var hubHasSome = list.some(function (b) { return b.seenAt; });
    var old = null;
    try { old = JSON.parse(read('localStorage', SEEN_KEY)); } catch (e) { old = null; }
    var mine = old && typeof old.boards === 'object' && old.boards ? old.boards : {};
    var boards = {};
    var count = 0;
    if (!hubHasSome) {
      list.forEach(function (b) {
        var at = typeof mine[b.name] === 'string' ? mine[b.name] : b.changed;
        if (!b.missing && at) { boards[b.name] = at; count++; }
      });
    }
    if (!count) { write('localStorage', MOVED_KEY, '1'); return Promise.resolve(false); }
    return post('/api/seen', { boards: boards }).then(function () {
      write('localStorage', MOVED_KEY, '1');
      return true;
    });
  }

  function isUnread(board, current) {
    return !!board && !board.missing && board.name !== current && board.unread === true;
  }

  /* ---------------------------------- format --------------------------------- */

  function relative(iso, now) {
    var then = Date.parse(iso);
    if (!isFinite(then)) return '';
    var s = Math.max(0, (now - then) / 1000);
    if (s < 60) return t('lnb.now');
    var fmt = typeof Intl.RelativeTimeFormat === 'function' ? new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' }) : null;
    if (!fmt) return new Date(then).toLocaleString(lang());
    if (s < 3600) return fmt.format(-Math.floor(s / 60), 'minute');
    if (s < 86400) return fmt.format(-Math.floor(s / 3600), 'hour');
    if (s < 30 * 86400) return fmt.format(-Math.floor(s / 86400), 'day');
    return new Intl.DateTimeFormat(lang(), { dateStyle: 'medium' }).format(new Date(then));
  }

  function sortBoards(list) {
    return list.slice().sort(function (a, b) {
      if (!!a.missing !== !!b.missing) return a.missing ? 1 : -1;
      var x = a.changed || a.updated || '', y = b.changed || b.updated || '';
      if (x !== y) return x < y ? 1 : -1;
      return String(a.name).localeCompare(String(b.name));
    });
  }

  function fetchList() {
    return fetch('/api/boards', { headers: { Accept: 'application/json' } }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (list) { return Array.isArray(list) ? list : []; });
  }

  function fetchBoards() {
    return fetchList().then(function (list) {
      return moveSeen(list).then(function (moved) { return moved ? fetchList() : list; }, function () { return list; });
    });
  }

  /* ------------------------------ the open board ------------------------------ */

  // Opening the board marks it read; so does a change that arrives while it
  // is on screen. onList gets every list read, after this board is marked.
  // Resolves after the first read. load is fetchBoards, or fetchList where
  // there is no old seen list to hand over.
  function watchBoard(current, load, onList) {
    var opened = false;
    function markSeen(mine) {
      if (!mine || mine.missing || d.hidden || (opened && !mine.unread)) return Promise.resolve();
      opened = true;
      return post('api/seen', {}).then(function (res) {
        mine.seenAt = res.seenAt;
        mine.unread = false;
      }, function () { opened = false; });
    }

    function update() {
      return load().then(function (list) {
        return markSeen(list.filter(function (b) { return b.name === current; })[0]).then(function () { onList(list); });
      }).catch(function () { /* keep the last list */ });
    }

    d.addEventListener('visibilitychange', function () { if (!d.hidden) update(); });
    // The viewer found new prototypes on this board: read the list now, so
    // its time and the other boards' dots match what is on screen.
    global.addEventListener('html-canvas:changed', function () { if (!d.hidden) update(); });
    setInterval(function () { if (!d.hidden) update(); }, POLL_MS);
    return update();
  }

  /* ------------------------------- board sidebar ------------------------------ */

  function sidebar() {
    var current = currentName();
    var root = d.documentElement;
    var boards = null;
    var nav = d.createElement('nav');
    nav.className = 'lnb';
    nav.id = 'lnb';
    var head = d.createElement('div');
    head.className = 'lnb-head';
    var home = d.createElement('a');
    home.className = 'lnb-home';
    home.href = '/';
    var toggle = d.createElement('button');
    toggle.type = 'button';
    toggle.className = 'lnb-toggle';
    toggle.innerHTML = PANEL;
    head.appendChild(home);
    head.appendChild(toggle);
    var listEl = d.createElement('ul');
    listEl.className = 'lnb-list';
    nav.appendChild(head);
    nav.appendChild(listEl);
    d.body.appendChild(nav);

    var stored = read('localStorage', COLLAPSED_KEY);
    var collapsed = stored === null ? global.innerWidth < 700 : stored === '1';
    root.classList.add('has-lnb');

    function setCollapsed(next, remember) {
      collapsed = next;
      root.classList.toggle('lnb-collapsed', collapsed);
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      labels();
      if (remember) write('localStorage', COLLAPSED_KEY, collapsed ? '1' : '0');
      // The viewer refits or re-centres on resize.
      global.dispatchEvent(new Event('resize'));
    }

    function labels() {
      nav.setAttribute('aria-label', t('lnb.label'));
      home.textContent = t('lnb.label');
      home.title = t('hub.back');
      var label = t(collapsed ? 'lnb.expand' : 'lnb.collapse');
      toggle.setAttribute('aria-label', label);
      toggle.title = label + ' ([)';
    }

    function render() {
      labels();
      if (!boards) return;
      var now = Date.now();
      var scroll = listEl.scrollTop;
      listEl.textContent = '';
      sortBoards(boards).forEach(function (b) {
        var li = d.createElement('li');
        var item = d.createElement(b.missing ? 'div' : 'a');
        item.className = 'lnb-item' + (b.missing ? ' is-missing' : '');
        item.title = b.name;
        if (b.missing) item.setAttribute('aria-disabled', 'true');
        else item.href = b.path || '/b/' + encodeURIComponent(b.name) + '/';
        if (b.name === current) item.setAttribute('aria-current', 'page');
        item.dataset.board = b.name;
        var name = d.createElement('span');
        name.className = 'lnb-name';
        name.textContent = b.name;
        var dot = d.createElement('span');
        if (isUnread(b, current)) {
          dot.className = 'lnb-dot';
          dot.setAttribute('role', 'img');
          dot.setAttribute('aria-label', t('hub.unread'));
          dot.title = t('hub.unread');
        }
        var abbr = d.createElement('span');
        abbr.className = 'lnb-abbr';
        abbr.setAttribute('aria-hidden', 'true');
        abbr.textContent = (Array.from(String(b.name))[0] || '').toUpperCase();
        var meta = d.createElement('span');
        meta.className = 'lnb-meta';
        var stamp = b.changed || b.updated;
        if (b.missing) meta.textContent = t('hub.missing');
        else if (b.error) meta.textContent = t('hub.error');
        else {
          if (stamp) {
            var when = d.createElement('time');
            when.className = 'lnb-when';
            when.dateTime = stamp;
            when.textContent = relative(stamp, now);
            meta.appendChild(when);
            meta.appendChild(d.createTextNode(' · '));
          }
          var counts = d.createElement('span');
          counts.className = 'lnb-counts';
          counts.textContent = t('lnb.frames', { count: b.frames || 0 }) +
            (b.adopted ? ' · ' + t('lnb.adopted', { count: b.adopted }) : '');
          meta.appendChild(counts);
        }
        item.appendChild(name);
        item.appendChild(dot);
        item.appendChild(abbr);
        item.appendChild(meta);
        li.appendChild(item);
        listEl.appendChild(li);
      });
      listEl.scrollTop = scroll;
    }

    // The list as the page before last read it, so the new page shows it
    // from its first paint; the hub's answer replaces it a moment later.
    try { boards = JSON.parse(read('sessionStorage', LIST_KEY)); } catch (e) { boards = null; }
    if (!Array.isArray(boards)) boards = null;
    var watch = watchBoard(current, fetchBoards, function (list) {
      boards = list;
      render();
      write('sessionStorage', LIST_KEY, JSON.stringify(list));
    });

    toggle.addEventListener('click', function () { setCollapsed(!collapsed, true); });
    listEl.addEventListener('click', function (event) {
      if (event.target.closest && event.target.closest('a.lnb-item')) {
        write('sessionStorage', SCROLL_KEY, String(listEl.scrollTop));
      }
    });
    d.addEventListener('keydown', function (event) {
      if (event.defaultPrevented || event.isComposing) return;
      var target = event.target;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      var bracket = event.key === '[' && !event.metaKey && !event.ctrlKey && !event.altKey;
      var backslash = event.key === '\\' && (event.metaKey || event.ctrlKey) && !event.altKey;
      if (!bracket && !backslash) return;
      if (d.body.classList.contains('is-editing')) return;
      event.preventDefault();
      setCollapsed(!collapsed, true);
    });
    global.addEventListener('storage', function (event) {
      if (event.key === COLLAPSED_KEY && (event.newValue === '1') !== collapsed) setCollapsed(event.newValue === '1', false);
    });
    new MutationObserver(render).observe(root, { attributes: true, attributeFilter: ['lang'] });

    setCollapsed(collapsed, false);
    render();
    var saved = Number(read('sessionStorage', SCROLL_KEY));
    if (saved > 0) listEl.scrollTop = saved;
    watch.then(function () { if (saved > 0) listEl.scrollTop = saved; });
  }

  /* ------------------------------ hub list page ------------------------------- */

  // The page arrives with the hub's dots; keep them current.
  function hubPage() {
    function apply(list) {
      d.querySelectorAll('tr[data-board]').forEach(function (row) {
        var b = list.filter(function (x) { return x.name === row.dataset.board; })[0];
        if (!b) return;
        if (b.changed) row.dataset.changed = b.changed;
        var dot = row.querySelector('.unread');
        if (dot) dot.hidden = !isUnread(b, null);
      });
    }
    function update() { fetchBoards().then(apply).catch(function () {}); }
    update();
    // Coming back with the Back button shows a cached page; read again.
    global.addEventListener('pageshow', function (event) { if (event.persisted) update(); });
    d.addEventListener('visibilitychange', function () { if (!d.hidden) update(); });
    setInterval(function () { if (!d.hidden) update(); }, POLL_MS);
  }

  /* --------------------------------- embedded -------------------------------- */

  // ?embed=1: the board sits inside another app (Usage Meter) that has its
  // own board list beside it, so no list and no toggle here. The board is
  // still marked read. One-by-one view and the panels stay on this page, so
  // the address keeps the parameter. A host app has no old seen list of its
  // own, so nothing is handed over: only this board is marked.
  function embedded() {
    try { return new URLSearchParams(global.location.search).get('embed') === '1'; } catch (e) { return false; }
  }

  function start() {
    var board = d.getElementById('stage') && currentName();
    if (board && embedded()) {
      d.documentElement.classList.add('is-embed');
      watchBoard(board, fetchList, function () {});
    } else if (board) sidebar();
    else if (d.querySelector('tr[data-board]') || d.querySelector('main')) hubPage();
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof globalThis !== 'undefined' ? globalThis : this);
