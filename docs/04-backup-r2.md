# 4. Backups: local drive and offsite

Two layers:

| Layer | What | How long |
|---|---|---|
| Local USB drive (any size; 2 TB is plenty) | every clip, with its thumbnail and labels, plus a nightly copy of settings | years; oldest days roll off when the drive is nearly full |
| Cloudflare R2 | only important events: person, package, doorbell press, vehicle | 12 months |

Without a drive, only the newest clips are kept on the Mac's internal disk.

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

## Why R2

There is no charge for downloads, the first 10 GB per month is free, and storage beyond that costs $0.015/GB-month. An Infrequent Access class makes older clips cheaper. Backblaze B2 is a fine alternative.

## Bucket setup (done in the Cloudflare dashboard)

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
4. API token: R2 → Manage API tokens → **Object Read & Write, scoped to this one bucket only**. Paste it straight into rclone's config on the camera Mac. Never put it in a repo or a chat.

## Upload (⏳ planned)

- **rclone** with a `crypt` remote over the R2 remote. Clips are encrypted on the Mac before upload, so Cloudflare only stores ciphertext. Keep the crypt password and salt somewhere safe offline; without them, the backups can't be decrypted.
- Clips are shrunk with the Mac's hardware HEVC encoder (`ffmpeg -c:v hevc_videotoolbox`) before upload.
- **100 GB safety ceiling** (≈ $16/yr at most). The upload script checks bucket size before each upload. If the next upload would cross the ceiling, it alerts the owner instead of quietly deleting anything early.

## Expected cost

A handful of important events a day at ~5–10 MB each, after HEVC, comes to a few GB a month. After 12 months it settles around 30–60 GB, or about $3–8/yr, with Infrequent Access lowering it further.
