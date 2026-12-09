# Working on this repo

A self-hosted home security dashboard: a small Node server (`dashboard/server.js`, no framework)
that talks to Scrypted, plus a single-page app (`dashboard/index.html`, plain JS, no build step).

## How changes go live

- `main` is what runs at home. The home computer checks GitHub every 5 minutes
  (`scripts/autodeploy.js`) and installs the newest `main` automatically.
- Before installing, every `.js` file must pass `node --check`. After installing, the dashboard must
  answer and stay up for 15 seconds, otherwise the previous version is put back automatically.
- Only files in `dashboard/` (`*.js`, `*.html`, `icons/`) are deployed. No `npm install` happens on
  deploy, so do not add new npm dependencies; Node built-ins and `@scrypted/client` only.
- The running version and any failed update show on the Customize screen (admins only).

## Before pushing to main

1. `node --check dashboard/*.js`
2. Check the page script parses:
   `node -e "const h=require('fs').readFileSync('dashboard/index.html','utf8');new Function(h.match(/<script>([\s\S]*)<\/script>/)[1])"`
3. Keep changes small and focused; one commit per fix with a plain-language message.
4. This repository is public: no personal names, addresses, IPs, email addresses, keys or
   account details in code, comments, docs or commit messages. Configuration and secrets live
   only on the home computer (`~/homecam/`), never in the repo.

A cloud session cannot reach the cameras, so it cannot watch live video or play clips. Say what
was not verified and ask the owner to check on their phone after the update lands (about 5 minutes).

## Layout

- `dashboard/server.js` – HTTP server, sign-in (pairing key, personal links, Tailscale identity), API routes
- `dashboard/index.html` – the whole app UI (camera tiles, activity, search, live view, player, people, customize)
- `dashboard/snapshots.js` – Scrypted connection, devices, snapshots, sirens
- `dashboard/livestream.js` – live view (fragmented MP4 over HTTP, HLS fallback)
- `dashboard/labeler.js` – downloads camera recordings and labels people / vehicles / animals on-device
- `dashboard/talk.js` – two-way audio through the camera speaker
- `dashboard/camsettings.js` – per-camera zones, sensitivity, what shows in the timeline, recording length
- `dashboard/around.js` – "Around you": newest-first feed of weather alerts, Nixle police/city alerts for the town, local safety news and added RSS feeds (rebuilt every minute, per-source intervals; news and Nixle posts kept only if they name the town or a `localTerms` word from around.json, history filtered the same way); every post kept a year in `~/homecam/around-history.json` (All history tab); each phone can snooze neighborhood alerts alone (`snooze.around`); CHP incidents (`parseChp`, 4 km, or inside the household's own neighborhood shape `area` in around.json when set: `validArea()`, `inside()`; drawn in the page's `openAreaEditor()` over OpenStreetMap tiles the server proxies and caches at `/api/tile/z/x/y`, admin `/api/around/area`; with a drawn area `isLocal(i, terms, strict)` keeps only what is inside it (feed and `history()`), except police/city posts (`isPolice`: town and neighboring towns' Nixle, shown by town name but `quiet` unless `near`): `near` (named a street inside it or a `localTerms` word, `nearMatcher()`, set on news, the town's Nixle posts and neighboring towns' police posts), CHP inside the area, wildfires/quakes that are not `quiet`; weather, texts, feeds and Nextdoor/Ring mail always stay. Neighboring towns' police posts: `places()` asks public Overpass servers in turn, in the background, once per shape, into `around-places.json`, `streetPattern()`, source `nearby`, items `near`), CAL FIRE wildfires (40 km) and USGS quakes (60 km) are placed by distance and carry `tag`, `km` and `quiet` (quiet never buzzes; `alertWhy()` is the one alert rule); Latest is the past week for every source (weather while active) and also shows the past week from history (`past`, never re-alerted); weather alerts only at Severe/Extreme (location only in `~/homecam/around.json`); only reports of crime, suspicious activity or danger trigger a phone alert. `crimeOnly()` keeps news and Nextdoor-Ring posts only when `topicOf()` is Crime, and police/CHP posts unless Pets or Community (Traffic no longer takes hit-and-run or DUI), in the feed, `past` and `history()`; weather, fire, quake, texts and own feeds stay. Every item gets a `topic` (`topicOf()`, ordered `TOPICS` rules; Hazard before Crime; fraud words ignored in news); news is a safety-only search over the area's towns, kept only when a story names a street inside the area or a `localTerms` word (`near`; history hides news without `near`), and drops Community/Pets topics (also in `past`). Per-phone level `aroundLevel` in push prefs ('key' or 'all'; None is `around:false`): server.js sends non-key posts under 6 h as kind `aroundAll` (`notify` `extra.sendKind`, history still records `around`), `push.wants()` lets `aroundAll` through only at 'all', `push.anyWants()` skips the work when no phone wants it
- `dashboard/around-mail.js` – Nextdoor / Ring Neighbors posts from their emails: a minimal read-only IMAP client (EXAMINE, `BODY.PEEK`, only the listed senders, 14 days, every 2 min) and MIME text extraction; settings and app password only in `~/homecam/around-mail.json` (never sent to a page), posts in `around-mail-items.json`; feed kind `neighbors`, switch `neighbors`; round-ups (`digest`, `weekly`…) are `quiet`; `parseMail` picks the email's link to the post itself (post address, then a view-post button, never logo or settings links). A tapped neighborhood alert carries `info` (title, detail, tag) and opens that post first in Around you (`S.aFocus`, `aroundFocusCard()`)
- `dashboard/recorder.js` – this computer's own recordings: motion / doorbell → stream → clip (labelled, archived). Plain motion stops at 5 min; a person in view (`rec.lastPerson`, set by `fastLook` in server.js) holds it open up to 10 min and starts a new recording if still there. Camera setting `warm` ("Keep stream on", wired only, never for `NO_WARM` cameras: Ring cameras stop detecting motion while any stream is open, so a 24/7 prebuffer blinded the doorbell all night; `noWarm` in /api/devices hides the switch): `syncWarm()` turns the hub's `prebuffer:enabledStreams` on (and off only where this app turned it on, `~/homecam/warm-cameras.json`), and `begin()` asks for the stream with `prebuffer` = the camera's `before` seconds
- `dashboard/cloud.js` – offsite backup, first in line: every clip encrypted and sent to S3-compatible storage as it lands (settings and key only in `~/homecam/`)
- `dashboard/archive.js` – copies every clip and nightly settings to an external drive (path only in `~/homecam/archive.json`). `tidy()` (nightly 2-6 am, or when the drive passes 80%): events kept as long as space allows, nothing-happened clips removed after 30 days only if three checks find nothing (labels/doorbell, any event or alert within 2 min, `labeler.deepCheck()` one picture a second at a lower bar); finds are appended to `index.log`, removals to `removed.log`; space removal only when recordings are at least half the used space. While the drive is plugged in, the internal clip cache (`labeler.js` `trimCache`) keeps only 2 days / 2 GB / newest 40, and drops a clip only once its drive copy is the same size and `cloud.backedUp()` says every cloud copy exists (uploads read from the cache); playback falls back to the drive copy
- `dashboard/push.js` – lock-screen notifications (Web Push, encrypted per device; keys and subscriptions only in `~/homecam/`)
- `dashboard/watchdog.js` – runs every minute on its own (launchd); calls the outside-check address (`heartbeatUrl` in `~/homecam/watchdog.json`, set at `/api/outside`) every minute while the app answers; restarts the app or camera hub if they stop answering, and alerts phones when a camera is offline or low, the drive is unplugged, the backup fails, events stop or the power is out (`pmset -g ps`: a minute on battery, and 15% left); reads `/health/detail`, which answers only on the home computer itself
- `dashboard/sw.js` – service worker that shows those notifications and opens the right screen
- `scripts/`, `launchd/` – install scripts and background jobs for the home computer
- `scripts/cloud-restore.js` – opens downloaded cloud backup files with the recovery key
- `scripts/privacy-check.js` – blocks personal details from reaching this public repo. It scans the committed tree, so run it after `git commit` and before `git push` (a local pre-push hook can run it)
- `docs/` – setup guides

- `~/homecam/tuning.json` – owner tuning read once at start by server.js (`TUNING`: friendly name -> `HOMECAM_*` setting with a safe range; see docs/06-tuning.md). Branding in `~/homecam/brand/` (name, icons, `accent` color replacing `--blue`).

## Product rules

- Security first: anything that can sound a siren or open a microphone is off by default and
  needs press-and-hold or an explicit toggle.
- Live view must be obvious when on (badge, red bar) and stops by itself when unattended.
- Never reload the page for an update while a recording, sheet, full view or menu is open.
- Linked cameras: `/api/events` carries `links` (both directions, from camera settings `also`); `partnersOf()` only pairs linked cameras within 90 s; the player plays the next linked recording on `ended`. Activity shows one card per camera (`incidents()` merges only the same camera's events within 90 s); a linked recording has its own card saying which camera's motion or doorbell started it, and filters/searches add each match's linked recordings (`filtered()` over `filteredOnly()`). A recording's start is its first real frame: `clockFirstFrame()` in recorder.js reads ffmpeg's `-progress` (wall clock minus video time, middle of the first ~8 s). Not when the file first grew (lags 1-3 s) and not end minus file length (camera video clocks drift a few percent over a long recording).
- Recording player: no native `controls` (on iPhone they fought the app's own taps); own position bar `#vseek`; the speed button shows the current speed and `keepRate()` re-applies it after loads and seeks.
- Alert history (`~/homecam/alert-history.json`) is saved whole through `saveAlerts()` (temp file, then rename); two overlapping saves once garbled it. Alerts no phone got stay, marked `held` (a snooze silences, it never hides).
- Recording speed: holding the picture latches 2× (`v.dataset.rate`), a tap at 2× returns to 1× (a tap at 1× pauses), the speed button acts on pointerup (iPhone could drop its click).
- Zoom: `zoomable()` in `dashboard/index.html` zooms only the picture (camera page, live view, recordings; state per camera in `S.zoomAt`); page pinch-zoom stays off (`maximum-scale=1` plus `gesturestart` prevented). A pinch must never trigger hold-for-2× or a tap.
- Outside links from the iPhone home-screen app open in real Safari (`x-safari-https://`, capture-phase click handler after `isStandalone`), with a tap-to-open-here fallback: the app's own browser sheet doesn't keep sign-ins.
- Recordings and live view must never look alike.
- Phone-first: test layouts at 375 px wide.
- Speed and coverage scorecard: `perf()` in `dashboard/server.js` (`/api/perf`, admin; phones post live start times to `/api/perf/live`); data in `~/homecam/live-times.json` and `~/homecam/perf-history.json`. A tapped camera alert plays its own recording (`showAlert`, `S.focus.clip`/`auto`/`play`); live only while that recording is still being made. Watchdog sends camera-down details (`info`) so the alert opens a status card. The service worker posts `{open:url}` to an open page (iPhone web apps cannot be navigated from the worker) and also leaves a note in Cache Storage (`hc-open` `/pending-open`, 2 min) that the page reads on start and when it comes to the front (`takePendingAlert()`, `openFromAlert()` opens once per tap; the worker also POSTs the tap to `/api/tapped`, kept 2 min per person and read by the page if the note is missing; each step is logged by `/api/tapdiag` to `~/homecam/tap-diag.log`, newest 300 lines; if neither arrives, the `late`/`start` check opens the newest alert that reached phones (not held, under 15 min) since the app last went away (`hcAway` in localStorage, written only when the page goes hidden, never on pagehide: the app reloads itself for updates while on screen; how `newest`), since on iPhone the worker's tap handling was seen never to run): on iPhone the message can be lost while the app is suspended, and the return-from-background handler that goes home after a minute away from live view must never override a tapped alert.
- Sharing a recording: `shareSheet()` in the player (⤴ Share). Links (admins): POST `/api/share` {clip, days 1|3|7} copies the clip to the cloud bucket as `share/<random>.mp4` (plain, ledger class `share` with `exp`) and returns a SigV4 query-signed GET (`cloud.presign`, at most 7 days, `response-content-type=video/mp4`); GET `/api/shares` lists live ones, POST `/api/share` {stop:key} deletes; `expire()` (hourly) deletes expired copies. Never serve shared video from the home computer. `sendClipFile()` shares the file itself.
- Camera how-to (`HOWTO`, `renderHowto()`, menu item `howto`, admin): step-by-step instructions for tasks only the maker's app can do (Wi-Fi change, signal, battery, its motion settings, add/rename, updates); the hub exposes none of these, so don't try to build them here.
- Snooze per phone: `snooze` (per alert kind) and `camSnooze` (per camera, not system/around) in push prefs, applied in `push.wants`; the page's `snoozeSheet()` opens from alert cards, Alert history and Notifications.
