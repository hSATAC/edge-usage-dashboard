#!/bin/sh
# Open the dashboard in Chrome kiosk mode on the display whose size matches config.display.
# Requires macOS "Displays have separate Spaces" ON; otherwise kiosk fullscreen blanks the other displays.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="${EDGE_DASHBOARD_CONFIG:-$ROOT/config.json}"
[ -f "$CONFIG" ] || CONFIG="$ROOT/config.example.json"

# Read one dotted key from the JSON config with macOS's built-in JavaScript runtime (no node on PATH needed).
cfg() { osascript -l JavaScript -e 'ObjC.import("Foundation"); function run(a){const c=JSON.parse($.NSString.stringWithContentsOfFileEncodingError(a[0],4,null).js); const v=a[1].split(".").reduce((o,k)=>o?.[k],c); return v===undefined?"":String(v)}' "$CONFIG" "$1"; }
HOST="$(cfg host)";   HOST="${HOST:-127.0.0.1}"
PORT="$(cfg port)";   PORT="${PORT:-8790}"
W="$(cfg display.width)";  W="${W:-2560}"
H="$(cfg display.height)"; H="${H:-720}"
CHROME="$(cfg display.chrome)"; CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="${EDGE_DASHBOARD_PROFILE:-$HOME/Library/Application Support/edge-usage-dashboard/chrome-profile}"
URL="http://$HOST:$PORT/"
[ -x "$CHROME" ] || { echo "Chrome not found at $CHROME (set display.chrome in config.json)" >&2; exit 1; }

# Wait for the collector (up to 60 s), then for the display to be present (up to 60 s).
i=0; until curl -sf "${URL}health" >/dev/null 2>&1 || [ $i -ge 60 ]; do sleep 1; i=$((i+1)); done
i=0; until ORIGIN="$(osascript -l JavaScript "$ROOT/scripts/display-origin.js" "$W" "$H" 2>/dev/null)" || [ $i -ge 60 ]; do sleep 1; i=$((i+1)); done
[ -n "${ORIGIN:-}" ] || { echo "no ${W}x${H} display found" >&2; exit 1; }

mkdir -p "$PROFILE"
# Detached: Chrome must outlive whoever ran this script (a Hammerspoon reload must not close the kiosk).
nohup "$CHROME" \
  --user-data-dir="$PROFILE" \
  --no-first-run --no-default-browser-check \
  --window-position="$ORIGIN" --window-size="$W,$H" \
  --kiosk "$URL" >/dev/null 2>&1 &
echo "kiosk started on display at $ORIGIN (pid $!)"
