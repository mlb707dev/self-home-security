# 5. Make it your own app

The dashboard is a web app, so every phone in the house can run it full-screen from its home
screen, with your own name and logo. No app store needed. Each step here is optional.

## Add it to the home screen

Always open the dashboard's **secure address** first (with Tailscale or a similar private network, e.g. `https://<computer>.<tailnet>.ts.net`),
then pair the phone once if asked.

- **iPhone / iPad (Safari):** tap **Share** → **Add to Home Screen** → **Add**.
- **Android (Chrome):** tap **⋮** → **Install app** (or **Add to Home screen**).
- **Mac (Safari 17+):** **File** → **Add to Dock**. **Chrome / Edge:** the install icon in the address bar.

It then opens full-screen, without the browser's address bar, and remembers the pairing.

**Seeing an address bar at the top?** The icon was saved from a different address than the one
the app now uses (for example an IP address that now forwards to the secure address), or the page
was opened in the browser instead of from the icon. Delete the icon, open the secure address in
the browser, and add it to the home screen again.

## Your own name and logo

Branding lives only on the home computer, so your name and logo never end up in a public repo.
Create a folder `~/homecam/brand/` on the camera computer with:

| File | What it is |
|---|---|
| `brand.json` | `{"name": "Smith Home", "short_name": "Home"}`: full name, and the label under the icon (keep it under ~12 characters) |
| `apple-touch-icon.png` | 180 × 180, used by iPhone and iPad |
| `icon-192.png` | 192 × 192, used by Android and browsers |
| `icon-512.png` | 512 × 512, used for install screens and splash |

Optional extras in `brand.json`:

- `"maker_app": "the Acme app"`: the camera maker's app name, shown in "use … as a backup" messages.
- `"neighborhood_url": "https://…"`: adds a Neighborhood card linking to your area's community safety
  page or your camera maker's neighborhood feed. Left out, the card is hidden.

Any file you leave out falls back to the generic name and icons in `dashboard/icons/`.

### Making the icons

1. Start from `dashboard/icons/icon.svg`. It's plain text: open it in any editor or a design tool
   (Figma, Inkscape, Affinity, Illustrator) and change the colors or add a letter or symbol.
   Use a square, full-bleed design without transparency or rounded corners: the phone rounds the corners itself.
2. Export a 1024 × 1024 PNG, then make the three sizes. On a Mac, with no extra software:

   ```bash
   cd ~/homecam/brand
   sips -z 512 512 logo-1024.png --out icon-512.png
   sips -z 192 192 logo-1024.png --out icon-192.png
   sips -z 180 180 logo-1024.png --out apple-touch-icon.png
   ```

3. Restart the dashboard: `launchctl kickstart -k gui/$(id -u)/app.homecam.dashboard`.
4. Phones cache icons: delete the home screen icon and add it again to see the new one.

## Optional: a native app

Most families won't need one: the home screen app already runs full-screen, live view and
two-way audio included. A native wrapper can add things the web can't, and it costs more effort:

| You'd gain | It takes |
|---|---|
| Reliable doorbell and motion push notifications, including on the lock screen | Push setup (APNs) and a small notification service on the home computer |
| A Home Screen widget, Siri shortcuts, faster launch | A paid Apple Developer membership for TestFlight or the App Store |
| Sharing clips through the system share sheet with less friction | Rebuilding and re-signing; TestFlight builds expire after 90 days |

A thin wrapper (a `WKWebView` app, or a tool such as Capacitor) that loads your secure address is
the simplest route. Keep the same pairing and Tailscale sign-in: the wrapper should only ever load
your own dashboard address.
