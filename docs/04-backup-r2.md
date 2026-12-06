# 4. Offsite backup on Cloudflare R2

Two layers:

| Layer | What | How long |
|---|---|---|
| Local 2 TB USB-C SSD | every motion clip | years; oldest roll off when full |
| Cloudflare R2 | only important events: person, package, doorbell press, vehicle | 12 months |

Until the SSD arrives, clips go to the Mac's internal disk.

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
