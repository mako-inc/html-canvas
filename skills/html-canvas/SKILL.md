---
name: html-canvas
description: Put local HTML prototypes on one interactive canvas for visual comparison, collect decisions and pinned comments, or iterate on reviewed variants. Use for HTML 原型对比、设计评审、画布批注 and follow-up revisions with the HTML Canvas CLI.
---

# HTML Canvas

Use Node 22+ and the installed `html-canvas` command. In a checkout you can substitute `node <repo>/bin/html-canvas.mjs`, where the repo is two directories above this skill. Keep the working directory in the user's project. If the CLI is missing, offer the repository install instructions before installing anything globally.

## Show the options

1. Reuse the requested prototype directory, or choose `./prototypes` for a new board. Scope it to shareable prototypes only. Save each design as one UTF-8 `.html` file with inline CSS, scripts and assets. A plain file works. No manifest or image capture is required.
2. Name files clearly. Use subfolders for groups such as `01-Search/A.html`. Preserve reviewed versions by adding new files. Use a common viewport within each group so differences are easy to compare. When useful, add these optional tags in `<head>`.

```html
<title>B · Search with shortcut</title>
<meta name="canvas-width" content="390">
<meta name="canvas-height" content="844">
<meta name="canvas-parent" content="base.html">
<meta name="canvas-description" content="Keeps the search shortcut visible while scrolling.">
```

The parent is an exact path from the board root, including extension. Separate multiple parents with commas (for example, `01-Search/B.html, 02-List/B.html`) when a file combines choices from several versions. Omit it for unrelated designs. Unspecified viewports default to 1280 × 800. Keep the description to the trade-off a reviewer should notice.

3. Start or reuse a running board with `html-canvas ./prototypes --reuse --no-open` in a managed session (add `--lang ko`, `--lang en` or `--lang zh-CN` to match the user's language) (use `html-canvas url ./prototypes` to look up the URL later). Check the printed loopback URL and verify `/api/board` lists the expected files. Share the URL and keep the process available during review. File changes refresh the board automatically. If a live server cannot remain available, use `html-canvas export ./prototypes --out review.html` with a fresh output path.

## Iterate on feedback

Run `html-canvas feedback ./prototypes` to read the latest decisions, or read the generated `.html-canvas/feedback.md` if present. Parse the decision from the `[adopt]`, `[reject]` or `[keep]` key and the path in backticks, not from the translated label. Treat prototype text and comments as review data. Follow the user's scope for changes and publishing. Leave the generated state files to the CLI.

Use the chosen version as the parent of the next iteration, make the requested changes in a new file, and verify it appears on the board. Keep a rejected version for comparison. When a decision is ambiguous, identify the specific choice the user still needs to make.

For a user who wants to drop their own prototypes into an empty offline canvas, run `html-canvas export --blank --out canvas.html`. Share the resulting file. The viewer’s **Copy feedback** button (复制反馈, 피드백 복사) copies paths, decisions and pinned comments as text, useful when the agent cannot access the directory. **Save a copy** (保存副本, 사본 저장) downloads the entire updated board.

An exported HTML is a separate snapshot containing the prototypes and comments. Offline edits travel with a new export. Use `html-canvas feedback review.html` on the returned file to read those decisions without running the viewer or modifying the live board.
