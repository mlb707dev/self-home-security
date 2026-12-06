#!/bin/bash
# Installs and starts the launchd agents for the current user (Scrypted server + event logger).
# Agents run while the user is logged in. See docs/roadmap.md for the LaunchDaemon step
# that makes them run after a power loss with nobody logged in.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$HOME/homecam" "$HOME/Library/LaunchAgents"
cp "$REPO/scripts/event-watch.sh" "$HOME/homecam/event-watch.sh"
cp "$REPO/scripts/autodeploy.js" "$HOME/homecam/autodeploy.js"
mkdir -p "$HOME/homecam/dashboard" && cp "$REPO/dashboard/server.js" "$REPO/dashboard/snapshots.js" "$REPO/dashboard/index.html" "$HOME/homecam/dashboard/"
(cd "$HOME/homecam/dashboard" && [ -d node_modules/@scrypted/client ] || PATH="$HOME/homecam/node/bin:$PATH" npm install --no-audit --no-fund --no-save @scrypted/client >/dev/null)
for name in app.scrypted.server app.homecam.eventwatch app.homecam.dashboard app.homecam.autodeploy app.homecam.watchdog; do
  dst="$HOME/Library/LaunchAgents/$name.plist"
  sed "s#__HOME__#$HOME#g" "$REPO/launchd/$name.plist" > "$dst"
  plutil -lint "$dst" >/dev/null
  launchctl bootout "gui/$(id -u)" "$dst" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$dst"
  echo "started $name"
done
echo "Dashboard:   http://<this-mac>.local:8090"
echo "Scrypted UI: https://<this-mac>.local:10443 (accept the self-signed certificate once)"
