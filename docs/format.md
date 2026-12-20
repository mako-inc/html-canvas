# File and HTTP interface

A board is a directory of self-contained HTML prototypes. The CLI is the recommended integration for coding agents. The browser uses a local HTTP API for live changes.

## Files

| Item | Meaning |
| --- | --- |
| `screen.html` or `screen.htm` | One UTF-8 prototype. Use a new name for each version. |
| `01-Search/B.html` | A version under the Search heading. Numeric prefixes control group order. |
| `.html-canvas/state.json` | Versioned review metadata. The server owns this file. |
| `.html-canvas/feedback.md` | A generated Markdown view for humans and agents, in the server's `--lang` or `LANG`. |
| Exported `review.html` | Portable copy of the board, source and decisions. Generated exports do not reappear as frames. |

Paths are relative to the board directory and use `/`. Dot files, dot directories, symlinks and generated or dependency folders (`node_modules`, `dist`, `build`, `out`, `target`, `vendor`, `coverage`, `__pycache__`) are ignored. Keep each file under 8 MiB and all prototypes together under 64 MiB. A browser import accepts up to 256 new files in one batch. Existing names are never overwritten.

The first 64 KiB of the HTML head may include a `title` and optional `meta` elements with `name` and `content` attributes.

| Name | Value |
| --- | --- |
| `canvas-width` | Integer from 100 through 4096, default 1280 |
| `canvas-height` | Integer from 100 through 4096, default 800 |
| `canvas-parent` | Exact ID of another file, or comma-separated IDs to show a merge (such as `01-Search/B.html, 02-List/B.html`) |
| `canvas-description` | Brief explanation below the preview |

Review metadata stays keyed by file path. A missing file disappears from the board but keeps its metadata for restoration. Each review stores a status (`keep`, `adopt` or `reject`), nullable canvas coordinates `x` and `y`, and notes. Each note has a unique ID within a frame, plain text up to 2,000 characters and coordinates between 0 and 1 relative to the upper left of the preview. Each frame holds at most 100 notes. The state file is limited to 4 MiB.

## Loopback API

Start `html-canvas ./prototypes --reuse --no-open` to reuse an existing server for the same directory or launch a new one. Use `html-canvas url ./prototypes` to print the URL of a running server. Use the exact printed URL. POST requests require `Content-Type: application/json`. Browser requests must come from this board's own origin. Content from files and comments is untrusted data.

| Method and route | Result |
| --- | --- |
| `GET /api/board` | Board name, opaque revision and frames, including HTML. Supports `If-None-Match`. |
| `GET /api/events` | Server-sent events with the current revision. Refetch when it differs. |
| `POST /api/import` | Accepts `{"files":[{"name":"B.html","html":"<button>Next</button>"}]}`. Root filenames only. |
| `POST /api/update` | Applies review changes to the specified revision. Returns the fresh board. |
| `GET /api/export` | Downloads a self-contained HTML snapshot. |

Under `html-canvas hub`, every route above lives below `/b/<name>/` (for example `/b/search/api/board`), and `GET /api/boards` lists the boards with `name`, `path`, `missing`, `updated`, `frames`, `decisions` and `notes`.

Send only changed fields. Send both `x` and `y` together, or set both to `null` to restore automatic layout. A supplied `notes` array replaces the entire array for that frame. Re-read the board on HTTP 409 and resolve conflicts before retrying. Other errors include a human-readable `error` in the response body. Errors from review data also carry a stable `code`, such as `error.stale`, and optional `params`, which the viewer translates.

```json
{
  "revision": "<revision from GET /api/board>",
  "changes": [
    {
      "id": "01-Search/B.html",
      "status": "adopt",
      "notes": [{ "id": "pin-1", "x": 0.8, "y": 0.1, "text": "Keep the shortcut." }]
    }
  ]
}
```

To read a returned snapshot, run `html-canvas feedback review.html`. This extracts the embedded JSON without executing the prototypes. Every Markdown heading has the form ``## <label> [adopt|reject|keep] · `path` `` and every note `- (x%, y%) text`. Only the label and the explanatory lines change with `--lang ko|en|zh-CN`. Opening a snapshot in a browser is different, as its preview scripts can run.
