#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { lstat, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findRunningServer, startServer } from '../lib/server.mjs';
import { createStore } from '../lib/store.mjs';
import { buildPortable, portableLang, readPortable } from '../lib/portable.mjs';
import { envLang, parseLang, setMessageLanguage, t } from '../lib/i18n.mjs';
import { feedback } from '../lib/review.mjs';
import { writeDemo } from '../examples/sidebar/index.mjs';
import { addBoard, boardPath, listBoards, removeBoard, setBoard, startHub, validName } from '../lib/hub.mjs';
import { reportStatus } from '../lib/notify.mjs';

const help = `HTML Canvas — review local HTML prototypes

  html-canvas [folder] [--port N] [--no-open] [--reuse]  Watch a folder (default ./prototypes)
  html-canvas --demo [--no-open]                         Open an editable sample in a temporary folder
  html-canvas url [folder]                               Print the URL of a running server
  html-canvas feedback [folder | snapshot.html]          Print Markdown for a coding agent
  html-canvas export [folder] --out review.html          Save a new standalone review
  html-canvas export --blank --out canvas.html           Make an empty, portable canvas
  html-canvas hub [boards-root] [--port N] [--allow-host H] [--lang L]  Serve every board in one place
  html-canvas hub add <name> <folder> [--force] [--item N]  Register a board (link it into the root)
  html-canvas hub set <name> --item N | --no-item        Change the board's Orca item
  html-canvas hub rm <name>                              Unregister a board (removes the link only)
  html-canvas hub list                                   Show registered boards
  html-canvas hub status <name> --state received|routed|skipped [--text T] [--sent-at ISO]
                                                         Report what an agent did with the board's last send
  html-canvas --help | --version

  --lang ko|en|zh-CN  Language of the viewer, hub, exports and feedback. The
                      viewer otherwise follows the browser and remembers a choice
                      from its menu. Feedback otherwise follows the snapshot or LANG.

  --item N            The Orca item a board belongs to, sent with the viewer's
                      "Send to agent" button. Kept in <root>/.hub.json. The
                      webhook URL is set on the hub page under Settings.

  hub add/set/rm/list/status use --root DIR, $HTML_CANVAS_HUB_ROOT or ~/canvas/boards.
  The printed board URL uses --url, $HTML_CANVAS_HUB_URL, "url" in <root>/.hub.json
  or http://127.0.0.1:8792.`;

const defaultHubRoot = () => process.env.HTML_CANVAS_HUB_ROOT || join(homedir(), 'canvas', 'boards');

function parsePort(value) {
  if (!/^\d+$/.test(value || '') || Number(value) > 65535) throw new Error('Expected a port from 0 to 65535.');
  return Number(value);
}

function hubOptions(args) {
  const sub = ['add', 'set', 'rm', 'list', 'status'].includes(args[0]) ? args.shift() : 'serve';
  const opts = { sub, port: 8792, allowHosts: [], positional: [] };
  while (args.length) {
    const flag = args.shift();
    if (flag === '--port' && sub === 'serve') opts.port = parsePort(args.shift());
    else if (flag === '--allow-host' && sub === 'serve') {
      const host = args.shift();
      if (!host || host.startsWith('-')) throw new Error('Specify a host name after --allow-host.');
      opts.allowHosts.push(...host.split(',').filter(Boolean));
    } else if (flag === '--lang' || flag.startsWith('--lang=')) {
      opts.lang = parseLang(flag === '--lang' ? args.shift() : flag.slice(7));
    } else if (flag === '--root' && sub !== 'serve') opts.root = args.shift();
    else if (flag === '--url' && sub !== 'serve') opts.url = args.shift();
    else if (flag === '--force' && sub === 'add') opts.force = true;
    else if (flag === '--item' && (sub === 'add' || sub === 'set')) opts.item = args.shift() ?? '';
    else if (flag === '--no-item' && sub === 'set') opts.item = null;
    else if (flag === '--state' && sub === 'status') opts.state = args.shift() ?? '';
    else if (flag === '--text' && sub === 'status') opts.text = args.shift() ?? '';
    else if (flag === '--sent-at' && sub === 'status') opts.sentAt = args.shift() ?? '';
    else if (flag.startsWith('-')) throw new Error('Unexpected argument ' + flag);
    else opts.positional.push(flag);
  }
  const expected = { serve: [0, 1], add: [2, 2], set: [1, 1], rm: [1, 1], list: [0, 0], status: [1, 1] }[sub];
  if (opts.positional.length < expected[0] || opts.positional.length > expected[1]) {
    throw new Error({ serve: 'Usage: html-canvas hub [boards-root]', add: 'Usage: html-canvas hub add <name> <folder>',
      set: 'Usage: html-canvas hub set <name> --item N | --no-item',
      rm: 'Usage: html-canvas hub rm <name>', list: 'Usage: html-canvas hub list',
      status: 'Usage: html-canvas hub status <name> --state received|routed|skipped [--text T] [--sent-at ISO]' }[sub]);
  }
  if (sub === 'serve' && opts.positional[0]) opts.root = opts.positional[0];
  opts.root = resolve(opts.root || defaultHubRoot());
  return opts;
}

const itemLabel = ({ item }) => item == null ? '' : 'item ' + item;

async function hub(args) {
  const opts = hubOptions(args);
  setMessageLanguage(opts.lang || envLang());
  let saved;
  try { saved = JSON.parse(await readFile(join(opts.root, '.hub.json'), 'utf8')).url; } catch {}
  const base = String(opts.url || process.env.HTML_CANVAS_HUB_URL || saved || 'http://127.0.0.1:8792').replace(/\/+$/, '');
  if (opts.sub === 'add') {
    const [name, folder] = opts.positional;
    const { target, item } = await addBoard(opts.root, name, folder, { force: opts.force, item: opts.item });
    return console.log([base + boardPath(name), target, ...(item == null ? [] : [itemLabel({ item })])].join('\n'));
  }
  if (opts.sub === 'set') {
    return console.log(itemLabel(await setBoard(opts.root, opts.positional[0], { item: opts.item })) || 'no item');
  }
  if (opts.sub === 'rm') {
    await removeBoard(opts.root, opts.positional[0]);
    return console.log('Removed ' + opts.positional[0]);
  }
  if (opts.sub === 'status') {
    const [name] = opts.positional;
    if (!validName(name) || !(await listBoards(opts.root)).some(b => b.name === name)) throw new Error('Unknown board ' + name);
    const step = await reportStatus(opts.root, name, { state: opts.state, text: opts.text, sentAt: opts.sentAt });
    return console.log([name, step.state, 'sent ' + step.sentAt, step.text].filter(Boolean).join('\t'));
  }
  if (opts.sub === 'list') {
    for (const b of await listBoards(opts.root)) {
      console.log([b.name, b.missing ? 'missing' : base + boardPath(b.name), b.target, itemLabel(b)].join('\t').trimEnd());
    }
    return;
  }
  const server = await startHub({ root: opts.root, port: opts.port, allowHosts: opts.allowHosts,
    lang: opts.lang, feedbackLang: opts.lang || envLang() });
  console.log('HTML Canvas hub  ' + server.url + '\n' + opts.root);
  const close = () => server.close().catch(err => console.error(err.message));
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

function options(args) {
  const action = ['feedback', 'export', 'url'].includes(args[0]) ? args.shift() : 'serve';
  const opts = { action, port: 0, open: true };
  while (args.length) {
    const flag = args.shift();
    if (action === 'serve' && flag === '--demo') opts.demo = true;
    else if (action === 'serve' && flag === '--no-open') opts.open = false;
    else if (action === 'serve' && flag === '--reuse') opts.reuse = true;
    else if (flag === '--lang' || flag.startsWith('--lang=')) {
      opts.lang = parseLang(flag === '--lang' ? args.shift() : flag.slice(7));
    }
    else if (action === 'serve' && flag === '--port') {
      opts.port = parsePort(args.shift());
    } else if (action === 'export' && flag === '--blank') opts.blank = true;
    else if (action === 'export' && flag === '--out') {
      opts.output = args.shift();
      if (!/\.html?$/i.test(opts.output || '')) throw new Error('Specify an HTML file after --out.');
    } else if (flag.startsWith('-') || opts.folder) throw new Error('Unexpected argument ' + flag);
    else opts.folder = flag;
  }
  if (opts.blank && opts.folder) throw new Error('Use --blank or a folder, one at a time.');
  if (opts.demo && opts.folder) throw new Error('Use --demo or a folder, one at a time.');
  if (opts.demo && opts.reuse) throw new Error('Use --demo or --reuse, one at a time.');
  if (action === 'export' && !opts.output) throw new Error('Specify --out review.html');
  return opts;
}

function openBrowser(url) {
  const [cmd, ...args] = process.platform === 'darwin' ? ['open', url]
    : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.once('error', () => console.error('Open the URL above in your browser.'));
  child.unref();
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) return console.log(help);
  if (args.includes('--version') || args.includes('-v')) {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    return console.log(pkg.version);
  }
  if (args[0] === 'hub') return hub(args.slice(1));
  const opts = options(args);
  setMessageLanguage(opts.lang || envLang());
  let root = resolve(opts.folder || 'prototypes');
  if (opts.action === 'feedback') {
    const info = await lstat(root);
    if (info.isFile() && info.size > 128 * 1024 * 1024) throw new Error('Snapshot exceeds 128 MiB.');
    const html = info.isFile() ? await readFile(root, 'utf8') : null;
    const board = html === null ? await createStore(root).read() : readPortable(html);
    return process.stdout.write(feedback(board, opts.lang || (html && portableLang(html)) || envLang()));
  }
  if (opts.action === 'export') {
    const board = opts.blank ? { name: t(opts.lang || envLang(), 'board.blank'), revision: '', frames: [] } : await createStore(root).read();
    const page = await buildPortable(board, { lang: opts.lang });
    await writeFile(opts.output, page, { flag: 'wx' });
    return console.log(resolve(opts.output));
  }
  if (opts.action === 'url') {
    const running = await findRunningServer(root);
    if (!running) throw new Error('No running HTML Canvas server for ' + root);
    return console.log(running.url);
  }
  if (opts.demo) {
    root = join(await mkdtemp(join(tmpdir(), 'html-canvas-')), '山岚手记');
    await writeDemo(root);
  }
  if (opts.reuse) {
    const running = await findRunningServer(root);
    if (running) {
      console.log('HTML Canvas  ' + running.url + '\n' + root);
      if (opts.open) openBrowser(running.url);
      return;
    }
  }
  const server = await startServer({ root, port: opts.port, lang: opts.lang, feedbackLang: opts.lang || envLang() });
  console.log('HTML Canvas  ' + server.url + '\n' + root);
  if (opts.open) openBrowser(server.url);
  const close = () => server.close().catch(err => console.error(err.message));
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

main(process.argv.slice(2)).catch(error => {
  console.error('HTML Canvas:', error.message);
  process.exitCode = 1;
});
