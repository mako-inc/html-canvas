<p align="center">
  <img src="docs/cover-en.webp" width="100%" alt="HTML Canvas. Combine the shortcut from search B, the active row from B and the floating panel from D in one sidebar.">
</p>

<p align="center">
  <strong>Compare live HTML prototypes. Pin feedback your coding agent can use.</strong>
</p>
<p align="center">
  <a href="https://raw.githubusercontent.com/tt-a1i/html-canvas/main/docs/html-canvas.zip"><strong>Download the offline demo</strong></a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="skills/html-canvas/SKILL.md">Agent Skill</a> ·
  <a href="docs/format.md">File format &amp; API</a> ·
  <a href="LICENSE">MIT</a>
</p>

## Try the sidebar review

> Keep the keyboard shortcut from **① B**, the soft green selection from **② B** and the floating sidebar from **③ D**.

Extract [the ZIP](https://raw.githubusercontent.com/tt-a1i/html-canvas/main/docs/html-canvas.zip) and open **HTML-Canvas.html**. Double-click **B** in the first row. Search for `收藏`, press Esc to return, then click the second group heading to compare the four ways to highlight a row. Double-click the frame on the far right to see all three choices together.

![The working board with an original sidebar, three rows of four variants, pink comments and a finished example](docs/sidebar.png)

The sample includes a finished `final.html` to show one possible outcome. On your own board, you or your agent write the next version using the review notes. The sample content is in Simplified Chinese. The viewer follows your browser language, see [Language](#language).

The ZIP also includes **Blank.html** for dropping in your own files and **Shanlan.html** for trying the final sidebar in a travel journal. All three work offline without installing anything.

## Start with your own HTML

Run this in your project with Node.js 22 or newer. The viewer has no build step or runtime dependencies.

```sh
npx --yes github:tt-a1i/html-canvas ./prototypes
```

<details>
<summary>Run the sample or install the CLI from source</summary>

```sh
npx --yes github:tt-a1i/html-canvas --demo
```

The demo opens a fresh temporary copy each time. To use the shorter `html-canvas` command throughout your projects, clone the repo and link the CLI.

```sh
git clone https://github.com/tt-a1i/html-canvas.git
cd html-canvas
npm link
```

You can also run `node /path/to/html-canvas/bin/html-canvas.mjs` directly.

</details>

**1. Give your agent a folder.** Each path is one version. Subfolders group alternatives. Saving a file refreshes the local board. Give your agent the [Skill](skills/html-canvas/SKILL.md) or use this prompt.

> Keep `prototypes/base.html`. Make three search variants in `prototypes/01-Search/` as self-contained HTML. Explain the trade-off in each one and open HTML Canvas for review.

**2. Try the variants.** Scroll to zoom and drag the background to pan. Double-click a frame or use **Review one by one** to interact. Choose **Adopt**, **Reject** or **Keep**. Click **Note** and pin a note to the exact spot.

**3. Ask for the next version.** The agent can read `.html-canvas/feedback.md` or run the feedback command. Each note includes a file path and a position relative to the preview. The original HTML stays untouched.

```sh
html-canvas feedback ./prototypes
```

> Read my feedback. Build `prototypes/v2.html` from the choices I marked. Keep the original files and link the new version to the sidebar I picked.

<details>
<summary>Group variants and connect them with optional HTML tags</summary>

```text
prototypes/
├── base.html
├── 01-Search/
│   ├── A.html
│   └── B.html
└── v2.html
```

Plain HTML works. To set the preview size and draw an arrow from `base.html` to `01-Search/B.html`, put these tags in the latter file’s `<head>`.

```html
<title>B · Persistent shortcut</title>
<meta name="canvas-width" content="340">
<meta name="canvas-height" content="208">
<meta name="canvas-parent" content="base.html">
<meta name="canvas-description" content="Show the shortcut before typing.">
```

Use the parent’s full path from the board root, including its extension. Separate multiple parents with commas (for example, `01-Search/B.html, 02-List/B.html`) to show merged versions. The default viewport is 1280 × 800. Each dimension accepts integers from 100 to 4096. Decisions and positions in `.html-canvas/state.json` follow the file path, so renaming a file gives it a new identity.

</details>

## Send a review as one file

```sh
html-canvas export ./prototypes --out review.html
html-canvas feedback returned.html
```

A reviewer can open `review.html` in a browser, then use **Save a copy** to save and return an edited copy. Offline changes stay in that copy. **Copy feedback** copies the decisions and comments into chat without the source code.

## Language

The viewer comes in English, Korean (한국어) and Simplified Chinese (简体中文). It follows the browser language: Korean for `ko`, Chinese for `zh` and English for everything else. Pick another language from the globe button in the toolbar, and the viewer remembers it. `--lang` sets the default for a server or an export, and the language of the feedback.

```sh
html-canvas ./prototypes --lang ko
html-canvas export ./prototypes --out review.html --lang ko
html-canvas feedback ./prototypes --lang en
```

Feedback translates headings and labels only. Decision keys such as `[adopt]`, file paths and note positions are the same in every language, so an agent can parse any of them. Without `--lang`, `feedback` uses the language of the exported file, then `LANG`, and `.html-canvas/feedback.md` follows `LANG`. Reviews exported by earlier versions still open and still work with `feedback`.

**Share carefully.** Exports contain all prototype source and comments. Use trusted, self-contained UTF-8 `.html` or `.htm` files with inline CSS, scripts and images. Relative assets, sign-in flows and same-origin storage may fail. The server listens on `127.0.0.1`. Sandboxed previews can run scripts and may still make network requests.

## Review many boards from another computer

`html-canvas hub` serves every board linked into one folder from a single loopback server. Each board opens the usual viewer at `/b/<name>/`, and decisions and comments are written straight into that board's own `.html-canvas/` folder, so `html-canvas feedback <folder>` keeps working.

```sh
html-canvas hub add search ~/work/app/prototypes/search   # link a board, print its URL
html-canvas hub add search ~/work/app/prototypes/search --item 12   # with its Orca item
html-canvas hub set search --no-item                       # or --item N
html-canvas hub list                                       # name, URL, linked folder, item
html-canvas hub rm search                                  # remove the link only
html-canvas hub status search --state received             # an agent reports on the last send
html-canvas hub ~/canvas/boards --port 8792 --allow-host canvas.example.com
```

- The boards root defaults to `~/canvas/boards` (or `--root`, `$HTML_CANVAS_HUB_ROOT`). Each entry is a symbolic link to a real board folder. A link whose folder is gone shows as missing; the hub keeps running.
- The first page lists every board with its last change and its prototype, decision and comment counts.
- The hub binds to `127.0.0.1` only. Put a tunnel with access control (for example Cloudflare Tunnel with Access) in front of it and pass its host name with `--allow-host` so requests carrying that `Host` and `Origin` are accepted. Previews stay in the same sandbox as the local viewer.
- Inside a board, a list of every board sits on the left, most recently changed first. A blue dot marks a board whose prototype files were added or changed since you last opened it; decisions and comments do not count. The hub keeps when each board was last opened in `<root>/.hub-seen.json` (mode 0600), so every browser and any other client of `/api/boards` agree. The first browser to reach a hub with no such record hands its old per-browser list over once. The hub's list page shows the same dot. `[` or Cmd/Ctrl+\\ collapses the list to a narrow strip, and the browser remembers it. A standalone board and an exported review have no list.
- The list page and the viewers follow each browser's language, like a single board. `html-canvas hub --lang ko` sets the default for both and the language of every `feedback.md`. `?lang=` on the list page overrides it for one visit.
- **Send to agent.** On the hub, the viewer shows a "Send to agent" button in both the board view and the one-by-one bar. It is enabled once there are decisions or comments that were not sent yet, and shows how many. A press makes the hub `POST` JSON to an agent webhook (for example an Orca automation): `{board, url, item, new_feedback, feedback, sent_at}`, where `new_feedback` lists what changed since the last send and `feedback` is the full `feedback.md`. The webhook URL is a secret: paste it under ⚙ Settings on the hub's first page. It is stored in `<root>/.hub-secrets.json` (mode 0600) and the page only shows that it is set and its last four characters. Requests time out after 10 seconds, a board can send once every 10 seconds, and the button shows "Sent" or the error with a retry. `--item N` is kept in `<root>/.hub.json`; what was last sent is in `<root>/.hub-sent.json`.
- **Agent progress.** After a send, a panel under the button follows it: Sent (the webhook accepted it) → The agent got it → Passed to a worker, or Nothing to pass on with the agent's reason → New prototypes are up, with links to the changed cards. Earlier sends stay below, so the trail survives a reload; it is kept in `<root>/.hub-trail.json` (mode 0600, the latest 10 sends per board). The hub writes "Sent" and "New prototypes" itself (any prototype file added or changed after the send). The agent writes the middle steps from the same computer:

  ```sh
  html-canvas hub status <board> --state received|routed|skipped [--text "…"] [--sent-at <sent_at>]
  ```

  `--sent-at` takes `sent_at` from the webhook payload and defaults to the board's latest send; `--text` is shown under the step (for example who it went to, or why nothing was passed on). Programs can `POST /b/<board>/api/agent/status` with `{"state", "text", "sent_at"}` and `Authorization: Bearer <statusToken>` from `<root>/.hub-secrets.json`; the hub refuses it without the token, from a host other than `127.0.0.1`/`localhost`, or when it carries proxy headers such as `Cf-Connecting-Ip` or `X-Forwarded-For`, so it is not reachable through a tunnel.
- **New prototypes while a board is open.** When prototype files are added or changed, a "New prototypes are up · N" flag appears at the top and each changed card gets a "New" ribbon. The flag's button brings those cards into view; pressing a card clears its ribbon. The board list refreshes at the same time.
- `hub add` prints `http://127.0.0.1:8792/b/<name>/` unless `--url`, `$HTML_CANVAS_HUB_URL` or `{"url": "https://…"}` in `<root>/.hub.json` names the public address.

The hub's JSON API (same `Host`/`Origin` checks as the viewer; requests with a body need `Content-Type: application/json`):

| Method and path | What it does |
| --- | --- |
| `GET /api/boards` | Every board: `name`, `title` (`"title"` in `.hub.json`, else the name), `path`, `url` (public board address), `item`, `missing`, `updated` (last prototype file change, ISO), `seenAt` (last opened, ISO or `null`), `unread` (`updated` is later than `seenAt`, or never opened), `modified` (also counts decisions and notes), `changed` (same as `updated`), and `frames`, `decisions`, `adopted`, `notes`. Sends `ETag` and `X-Boards-Changed` (ISO). |
| `GET /api/boards` + `If-None-Match: <ETag>` or `?since=<X-Boards-Changed>` | `304` with no body when nothing in the list changed, so polling every minute is cheap. |
| `POST /b/<name>/api/seen` `{}` | Marks the board read now (the viewer calls it on open). Returns `{name, seenAt, updated, unread: false}`. |
| `POST /api/seen` `{"boards": {"<name>": ISO}}` | One-time import: sets `seenAt` only for registered boards the hub has none for. Returns `{seen}`. |
| `GET /b/<name>/api/agent`, `POST /b/<name>/api/agent` | Send to agent status (with `trail`, the latest sends newest first, each `{at, steps: [{state, at, text?, frames?}]}`) and send, see above. |
| `POST /b/<name>/api/agent/status` | An agent's report on a send, from this computer with the status token. See Agent progress. |
| `GET`, `POST /api/settings` | Whether the webhook is set; save or clear it. |

To keep the hub running on macOS, check out a fixed commit somewhere other than your working copy and install a LaunchAgent from it. See [docs/hub.md](docs/hub.md) for updating it.

```sh
git clone https://github.com/mako-inc/html-canvas.git ~/canvas/app
git -C ~/canvas/app checkout <commit>
~/canvas/app/scripts/hub/install-launchagent.sh ~/canvas/app
```

<details>
<summary>More CLI options, tests and artwork</summary>

```sh
html-canvas ./prototypes --reuse --no-open --port 4312
html-canvas url ./prototypes
html-canvas export --blank --out canvas.html
```

Stop the server with Ctrl+C. Run these checks in the repository.

```sh
npm test
npm ci
npm run test:browser
npm run docs:render
```

The browser suite needs Chrome. The [README renderer](scripts/render-readme.mjs) also uses `cwebp` and `zip`. It captures real HTML from the [sidebar example](examples/sidebar/) and builds the offline ZIP. The journal is fictional and uses four AI-generated landscapes.

</details>
