#!/bin/bash
# One-time admin setup for the camera Mac.
#   sudo bash scripts/admin-setup.sh                      # power, Spotlight, updates, firewall
#   sudo bash scripts/admin-setup.sh --delete-user Guest2 # also delete leftover accounts (repeatable)
#   sudo bash scripts/admin-setup.sh --remove-remote-tools # also remove AnyDesk/Zoom background services
# Shows what it will do and asks for "yes" first.
set -u
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }

DELETE_USERS=()
REMOVE_REMOTE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --delete-user) DELETE_USERS+=("$2"); shift 2;;
    --remove-remote-tools) REMOVE_REMOTE=1; shift;;
    *) echo "unknown option $1"; exit 1;;
  esac
done

echo "This will:"
[ ${#DELETE_USERS[@]} -gt 0 ] && echo "  - DELETE user accounts and their files: ${DELETE_USERS[*]} (cannot be undone)"
[ $REMOVE_REMOTE = 1 ] && echo "  - Remove AnyDesk and Zoom background services"
echo "  - Power: never sleep, display off after 1 min, wake on network, low power mode, restart after power loss where supported"
echo "  - Turn off Spotlight indexing, Power Nap and automatic macOS installs"
echo "  - Firewall stealth mode on"
read -r -p "Type yes to continue: " ok; [ "$ok" = yes ] || { echo "Stopped, nothing changed."; exit 0; }

for u in "${DELETE_USERS[@]+"${DELETE_USERS[@]}"}"; do
  if dscl . read "/Users/$u" >/dev/null 2>&1; then
    sysadminctl -deleteUser "$u" && echo "deleted user $u"
    rm -rf "/Users/$u" 2>/dev/null
  else
    echo "no user $u, skipped"
  fi
done

if [ $REMOVE_REMOTE = 1 ]; then
  for p in /Library/LaunchDaemons/com.philandro.anydesk.*.plist /Library/LaunchAgents/com.philandro.anydesk.*.plist /Library/LaunchDaemons/us.zoom.*.plist; do
    [ -e "$p" ] || continue; launchctl bootout system "$p" 2>/dev/null; rm -f "$p"; echo "removed $p"
  done
  rm -rf /Applications/AnyDesk.app /Applications/zoom.us.app /Library/PrivilegedHelperTools/us.zoom.* /Library/PrivilegedHelperTools/com.philandro.* 2>/dev/null
  pkill -i anydesk 2>/dev/null
fi

pmset -a sleep 0 disksleep 0 displaysleep 1 powernap 0 standby 0 autopoweroff 0 hibernatemode 0 womp 1 tcpkeepalive 1 lowpowermode 1
pmset -a autorestart 1 2>/dev/null || echo "autorestart not supported on this model (normal for laptops)"
systemsetup -setrestartfreeze on >/dev/null 2>&1
mdutil -a -i off >/dev/null && echo "Spotlight indexing off"
defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticallyInstallMacOSUpdates -bool false
/usr/libexec/ApplicationFirewall/socketfilterfw --setstealthmode on >/dev/null && echo "firewall stealth on"
echo; echo "== done"; pmset -g custom | grep -E " sleep|displaysleep|autorestart|lowpowermode"
