# 1. Prepare the computer

Goal: a quiet, cool, always-on machine that does one job.

*Tested on an older dual-core Intel MacBook Pro with 8 GB, wiped clean. The steps are the same on any Mac.*

## Start clean

Give the cameras a machine with nothing else on it.

- **Macs with a T2 chip or Apple Silicon:** System Settings → General → Transfer or Reset → **Erase All Content and Settings**.
- **Older Macs:** boot into Recovery (⌘R), erase the disk in Disk Utility, then reinstall macOS.
- **Can't fully erase?** Clean it by hand:
  - remove extra user accounts;
  - uninstall apps you won't use, including leftover remote-access tools and their background helpers;
  - clear caches and app data;
  - sign out of your Apple ID and iCloud.

  `scripts/admin-setup.sh --delete-user NAME --remove-remote-tools` handles the account and helper cleanup.
- Update to the newest macOS the model supports.
- Once setup is finished, give it a fresh, strong account password.

## Always-on profile

```bash
sudo bash scripts/admin-setup.sh
```

It shows a summary and waits for `yes`, then sets:

| Setting | Why |
|---|---|
| `sleep 0`, `disksleep 0` | recording never pauses |
| `displaysleep 1` | the screen is the biggest heat source, so it turns off after a minute |
| `powernap 0`, `standby 0`, `hibernatemode 0`, `autopoweroff 0` | no surprise deep sleep |
| `womp 1`, `tcpkeepalive 1` | stays reachable on the network |
| `lowpowermode 1` | caps CPU boost: plenty for this job, and much cooler |
| `autorestart 1` | powers back on after an outage (desktops; laptops ride the battery instead) |
| Spotlight indexing off | no constant indexing of video files |
| automatic macOS installs off | no unplanned reboots |
| firewall stealth mode | ignores probes on the local network |

User-level tweaks, no sudo needed:

```bash
defaults -currentHost write com.apple.screensaver idleTime 0
defaults write com.apple.screensaver askForPassword -int 1
defaults write com.apple.screensaver askForPasswordDelay -int 0
defaults write com.apple.SoftwareUpdate AutomaticDownload -bool false
defaults write com.apple.dock autohide -bool true
defaults write com.apple.universalaccess reduceTransparency -bool true
defaults write com.apple.universalaccess reduceMotion -bool true
```

Also turn off Siri, iCloud sync and login items. Turn **on** System Settings → General → Sharing → **Remote Login** so you can manage the machine over SSH, using a key rather than a password.

## Keep a laptop healthy around the clock

What ages an always-on laptop is mostly its battery sitting at 100% while warm. Everything else (SSD, fan, board) wears very little at this load.

1. **Cap the charge at 50–60%** with [AlDente](https://apphousekitchen.com); the free version is enough. A capped battery still doubles as a built-in UPS during short outages.
2. **Keep it cool:** lid open on a stand, vents clear, display off.
3. **Check the battery** in System Information → Power before you start. On any older laptop, look for swelling (a lifted trackpad, or a case that rocks on a flat table). If you see it, replace or remove the battery first.

### Power cuts

- **Alert:** when the laptop runs on battery for more than a minute, every phone gets
  "Power is out at home", then "Power is back" when it returns, and an urgent alert at 15% battery.
  (Your phone reaches the app only while the internet at home is up, so the next item matters.)
- **Keep the internet up too:** a small UPS (for example APC Back-UPS or CyberPower, 600–1500 VA,
  or similar) for the modem and router keeps cameras, alerts and remote access going through a
  short outage. A laptop already rides its own battery; plug its charger into the UPS as well.
- **Coming back:** `autorestart` and automatic login (FileVault off on a dedicated camera
  computer) let a fully drained laptop start and sign in by itself when power returns, and the
  launchd jobs bring everything back up.
- A battery marked **Service Recommended** holds much less: plan to replace it, and check for
  swelling now and then.
