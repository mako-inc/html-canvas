#!/bin/sh
# Install a per-user LaunchAgent that keeps `html-canvas hub` running on macOS.
#
#   scripts/hub/install-launchagent.sh [app-dir]
#
# Environment (all optional):
#   HUB_LABEL       LaunchAgent label            (default world.makko.html-canvas)
#   HUB_ROOT        boards root                  (default ~/canvas/boards)
#   HUB_PORT        loopback port                (default 8792)
#   HUB_ALLOW_HOST  extra Host names, comma list (default canvas.makko.world)
#   HUB_LANG        ko, en or zh-CN; empty follows each browser and LANG
#                                                (default ko)
#   HUB_LOG         log file                     (default ~/Library/Logs/html-canvas.log)
#   NODE_BIN        node executable              (default: `command -v node`)
set -eu

APP_DIR=$(cd "${1:-$(dirname "$0")/../..}" && pwd)
LABEL=${HUB_LABEL:-world.makko.html-canvas}
ROOT=${HUB_ROOT:-$HOME/canvas/boards}
PORT=${HUB_PORT:-8792}
ALLOW=${HUB_ALLOW_HOST:-canvas.makko.world}
LANG_ARG=${HUB_LANG-ko}
LOG=${HUB_LOG:-$HOME/Library/Logs/html-canvas.log}
NODE=${NODE_BIN:-$(command -v node)}
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist

[ -x "$NODE" ] || { echo "node not found; set NODE_BIN" >&2; exit 1; }
[ -f "$APP_DIR/bin/html-canvas.mjs" ] || { echo "no bin/html-canvas.mjs in $APP_DIR" >&2; exit 1; }
mkdir -p "$ROOT" "$(dirname "$LOG")" "$HOME/Library/LaunchAgents"

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$APP_DIR/bin/html-canvas.mjs")</string>
    <string>hub</string>
    <string>$(xml "$ROOT")</string>
    <string>--port</string><string>$(xml "$PORT")</string>
    <string>--allow-host</string><string>$(xml "$ALLOW")</string>
$( [ -n "$LANG_ARG" ] && printf '    <string>--lang</string><string>%s</string>\n' "$(xml "$LANG_ARG")" )
  </array>
  <key>WorkingDirectory</key><string>$(xml "$APP_DIR")</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
PLIST

plutil -lint "$PLIST" >/dev/null
DOMAIN=gui/$(id -u)
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl kickstart -k "$DOMAIN/$LABEL"
echo "$LABEL -> http://127.0.0.1:$PORT  ($APP_DIR, log $LOG)"
