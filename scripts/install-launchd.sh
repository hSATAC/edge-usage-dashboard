#!/bin/sh
# Install (or with --uninstall remove) the collector LaunchAgent. The kiosk window is managed by Hammerspoon.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/edge-usage-dashboard"
LABEL="com.edge-usage-dashboard.collector"
DOMAIN="gui/$(id -u)"
TARGET="$AGENTS/$LABEL.plist"

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$TARGET"
  echo "uninstalled"
  exit 0
fi

NODE="$(command -v node)" || { echo "node not found on PATH" >&2; exit 1; }
mkdir -p "$AGENTS" "$LOGS"
sed -e "s|__ROOT__|$ROOT|g" -e "s|__NODE__|$NODE|g" -e "s|__LOGS__|$LOGS|g" -e "s|__PATH__|$PATH|g" \
  "$ROOT/launchd/$LABEL.plist" > "$TARGET"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$TARGET"
echo "installed $LABEL; log: $LOGS/collector.log"
