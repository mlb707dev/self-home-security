# 4. Backups: local drive and offsite

Two layers:

| Layer | What | How long |
|---|---|---|
| Local USB drive (any size; 2 TB is plenty) | every clip, with its thumbnail and labels, plus a nightly copy of settings | years; oldest days roll off when the drive is nearly full |
| Cloudflare R2, or similar S3-compatible storage (Backblaze B2, Amazon S3, Wasabi) | every clip, sent first; people, vehicles and doorbell presses kept longer | 30 days for everything, 12 months for important events |

Without a drive, only the newest clips are kept on the Mac's internal disk (the last 7 days, at most
10 GB). With the drive plugged in, the internal disk keeps just the last 2 days (at most 2 GB) for
quick playback; older clips play straight from the drive. A clip leaves the internal disk only once
its copy on the drive is complete and the cloud backup has it.

## Local drive setup (✅ built in)

1. Plug the drive into the camera Mac. In Disk Utility, erase it as **APFS** (this deletes what is on it) and give it a simple name, e.g. `Camera Backup`.
2. On the camera Mac, create the archive folder and its marker file, then tell the dashboard where it is:
   ```bash
   mkdir -p "/Volumes/Camera Backup/homecam"
   touch "/Volumes/Camera Backup/homecam/.homecam-archive" "/Volumes/Camera Backup/.metadata_never_index"
   echo '{"path":"/Volumes/Camera Backup/homecam"}' > ~/homecam/archive.json
   ```
3. Within 5 minutes clips start copying. **Customize** shows "💾 Recording drive" with the clip count and free space.

What lands on the drive:

- `clips/YYYY/MM/DD/<camera> HH-MM-SS <id>.mp4` (and `.jpg` thumbnail): every downloaded recording, readable on any Mac.
- `index.log`: one line per clip with camera, time and labels (person, vehicle, animal).
- `settings/<date>/`: a nightly copy of cameras, camera settings, local-alert setup, branding and the clip list. The last 14 nights are kept. Passwords, sign-in keys and the camera service's database are **never** copied to the drive.

Safety: if the drive is unplugged, nothing is written (the marker file is missing), so the internal disk never fills up by accident. Clips that have left the Mac's short cache play straight from the drive. When less than 8% of the drive is free, the oldest days are deleted first.

## Why Cloudflare R2 (or similar)

There is no charge for downloads, the first 10 GB per month is free, and storage beyond that costs $0.015/GB-month. An Infrequent Access class makes older clips cheaper. Backblaze B2, Amazon S3 and Wasabi work too: any storage that speaks the S3 protocol.

## Bucket setup (Cloudflare shown; other providers have the same steps)

1. R2 → Create bucket:
   - Name: something like `camera-backup`.
   - Location hint: nearest region.
   - Default storage class: Standard.
2. Settings:
   - Keep **public access disabled**.
   - Keep **no public r2.dev URL**.
3. Lifecycle rules:
   - `keep-12-months`: transition to **Infrequent Access after 30 days**, **delete after 365 days**.
   - Keep the default rule that aborts unfinished multipart uploads after 7 days.
4. API token: R2 → Manage API tokens → **Object Read & Write, scoped to this one bucket only**. Paste it into the app's **Recordings and backups** screen (below). Never put it in a repo or a chat.

## Upload (✅ built in)

Offsite comes **first**: every clip is sent the moment it lands on the camera computer, before labelling and before the archive drive. If the computer is stolen or burns, the clips are already out.

- `recent/<id>.hce`: every clip, removed after **30 days**.
- `keep/<id>.hce`: people, vehicles and doorbell presses, removed after **12 months**. Copied once labels arrive.
- **Encrypted on the computer** (AES-256-GCM) before upload, so the provider only stores ciphertext. The key lives on the camera computer; in the app, **☰ → Recordings and backups → Show recovery key**, and save it in a password manager. Without it, nobody can open the backups.
- **100 GB ceiling.** If the next upload would cross it, sending stops and the owner gets one notification; nothing is deleted early.
- Works with any S3-compatible storage (R2, Backblaze B2, S3). No extra software to install.

Setup: create the bucket and its **Object Read & Write** key as above, then in the app open **☰ → Recordings and backups** and paste the endpoint (for R2: `https://<account id>.r2.cloudflarestorage.com`), bucket name, access key ID and secret. The app sends a test file before saving, and the key is stored only on the camera computer.

Restore: download `.hce` files from the provider's web console, then run `node scripts/cloud-restore.js <recovery key> <file.hce>`. Each one opens as a normal `.mp4`.

## Expected cost

For example, a home with about 60 clips a day at ~12 MB makes ~0.7 GB a day. Thirty days of everything is ~20 GB, plus about 16 important clips a day kept for a year (~70 GB at most), so the bucket levels off under the 100 GB ceiling. At the storage price above, that is roughly $1 a month after the free 10 GB, and less with Infrequent Access.
