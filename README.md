# DroidDeck (web-android)

A real Android-x86 4.4 emulator that runs in the browser, with save states, email signup with a verification code, and per-account snapshot storage.

The app has no fake screen or video. It boots the official **Android-x86 4.4-r1** live ISO inside the **v86** x86 emulator, which compiles guest code to WebAssembly in the page.

## What works

- **Emulator:** boots Android-x86 4.4-r1 in VESA mode with mouse and keyboard input. `← Back` sends Esc; `⌂ Home` sends the Home key.
- **Boot helper:** picks the VESA entry in the Android-x86 boot menu automatically.
- **APK install:** pick an `.apk` file (up to 60 MB). The page writes it to a 64 MiB FAT16 virtual disk, mounts it inside the running guest from the root console, and runs Android's real `pm install -r`. The panel shows reading, transfer, mount and install progress, then Android's own `Success` or failure text. No reboot is needed.
- **Save state:** captures the complete v86 machine state (CPU, RAM, devices and video buffer) as an uncompressed raw state of about 570 MB. Uploads are split into 40 MiB parts.
- **Local restore:** saves are kept in IndexedDB and restore in the same browser without an account.
- **Account signup and sign-in:** Supabase Auth. Signup uses the "Confirm signup" email template with `{{ .Token }}`; the user enters the code to verify the email and sign in.
- **Account storage:** signed-in saves upload in 40 MiB parts to a private Supabase Storage bucket. Metadata is stored in `public.webdroid_snapshots`. Row-level security limits each user to their own rows and objects.
- **Restore on another browser:** sign in, open **Save states**, then click **Restore latest** or **Restore** on a particular state. If the emulator is not running, the app starts the core and loads the snapshot.
- **Storage guard:** the UI shows account usage and refuses uploads above 900 MiB or 20 states, because Supabase Free includes 1 GB total file storage.
- **Compatibility guard:** states record the core, guest image, memory and video size. States from a different build are marked "Other version" and cannot be restored.

## Limits of this version

- Android 4.4 (KitKat, 2013), 32-bit x86, using the v86 core. This is much older and slower than a modern ARM64 Android emulator. Android-x86/ARM64 on Vetro was considered, but it needs about 8 GB RAM and a large prebuilt snapshot; it could not be built or tested in this environment.
- No Google Play Services, Play Store, Play Integrity, banking apps, DRM apps, or apps that reject old Android versions.
- APK installs use a 64 MiB FAT16 disk and work while Android is running. Apps must support Android 4.4 and be 60 MB or smaller. The guest is offline and has no network card attached, so apps that download data or need Google Play services will not work. The first install on a fresh boot can take several minutes while Android scans and optimizes the APK; the panel waits up to 5 minutes.
- Installing over a built-in system app with a different signing key fails with `INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES`; for example, the bundled `AndroidTerm` already uses the `jackpal.androidterm` package name.
- Save states include the APK transfer disk. States saved by builds before APK install existed are marked "Other version" and cannot be restored.
- First boot downloads image sectors on demand and takes a few minutes. Software emulation is slow: expect an old-netbook feel, not phone speed.
- A save state is tied to the pinned v86 version, ISO, and memory/video settings. It is not portable to another emulator core.
- The first boot may show an **"Unfortunately, Bluetooth Share has stopped"** dialog because the emulated PC has no Bluetooth hardware. Tap OK to dismiss it. That is a guest limitation, not a page error.
- Saving when a tab closes is not automatic. Click **Save state** first.
- A snapshot captures the screen exactly as it is. If Android has turned the display off, the restored screen is black; wake the guest before saving.

## Stack

- **Frontend:** Vite, TypeScript, plain CSS. No UI framework.
- **Emulator:** `v86@0.5.494` (BSD-2-Clause). The runtime is copied from `node_modules/v86/build` into `public/v86` by `scripts/copy-v86-assets.mjs`; the SeaBIOS and VGA BIOS files are downloaded from the v86 project's public CDN when missing.
- **Guest image:** Android-x86 4.4-r1 ISO, 359,661,568 bytes, SHA-1 `dce96b2ff7e81cc7c2a884f6028f114ca3133c20`. It is not in the repository. The dev server streams it from `ISO_LOCAL_PATH` or the Internet Archive mirror with byte-range support.
- **Auth and data:** Supabase Auth + Postgres (RLS) + private Storage bucket `webdroid-snapshots`.
- **Deploy target:** Cloudflare Pages for the built frontend, and the Worker in `worker/` as a CORS and Range proxy for the ISO.

## Run locally

Requirements: Node.js 20+ and a local copy of the ISO (optional; the dev server falls back to the archive.org mirror).

```bash
npm install
cp .env.example .env.local
# Fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local.
# Optional: ISO_LOCAL_PATH=/absolute/path/to/android-x86-4.4-r1.iso
npm run dev
```

Open `http://localhost:3000`. Click **Start Android** and wait for the Android setup screen.

`ISO_LOCAL_PATH` is read by the Vite dev server only. If it is absent, requests for `/android-x86.iso` are streamed from `ISO_UPSTREAM` with the `Range` header forwarded.

## Supabase setup

1. Run [`supabase/schema.sql`](supabase/schema.sql) in the SQL editor. It creates the table, RLS policies, the private bucket, and storage policies.
2. Enable email signup and email confirmation.
3. Edit the **Confirm signup** email template so it contains `{{ .Token }}` (for example `<h2>Your code is {{ .Token }}</h2>`). Supabase's default template uses a link.
4. For public signup, configure custom SMTP. Supabase's built-in sender only delivers to project team addresses and allows two emails per hour. The project used during development already had custom SMTP and an 8-digit code template configured.
5. Set the Site URL to the deployed Pages URL.

The browser uses only the public URL and the publishable/anon key. Never put a `service_role` key in the frontend, repository, or `VITE_*` variables.

## Cloudflare deployment

The Cloudflare connection inside Freebuff fails with `Invalid format for X-Auth-Key header`, so deployment uses **Wrangler in GitHub Actions** instead. Add these five repository secrets in GitHub under **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token with **Account → Workers Scripts → Edit**, **Account → Cloudflare Pages → Edit**, and **Account → Account Settings → Read**. R2 is not needed. |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown in the Cloudflare dashboard URL or on the Workers & Pages overview page. |
| `VITE_SUPABASE_URL` | Supabase project URL, for example `https://<project>.supabase.co`. |
| `VITE_SUPABASE_ANON_KEY` | Supabase publishable/anon key. |
| `VITE_ISO_URL` | `https://web-android-iso.<your-subdomain>.workers.dev/iso`, using your `workers.dev` subdomain. |

`.github/workflows/deploy.yml` runs on every push to `main` and can also be started manually from the GitHub **Actions** tab. It checks the secrets, builds `dist` with the `VITE_*` values, deploys the Worker in `worker/`, creates the `web-android` Pages project if it does not exist, and deploys `dist` to Pages production branch `main`.

To deploy manually instead, run:

```bash
cd worker
npx wrangler deploy

cd ..
VITE_ISO_URL="https://web-android-iso.<subdomain>.workers.dev/iso" \
VITE_SUPABASE_URL="https://<project>.supabase.co" \
VITE_SUPABASE_ANON_KEY="<publishable-key>" \
npm run build

npx wrangler pages project create web-android --production-branch main
npx wrangler pages deploy dist --project-name web-android --branch main
```

Equivalent dashboard environment variables for Pages: `VITE_ISO_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.

## Project layout

```
index.html                  app shell and panels
src/main.ts                 UI, auth flow, save/restore orchestration
src/emulator.ts             v86 wrapper, boot menu keys, snapshot calls, APK install
src/fat16.ts                FAT16 disk builder/reader for APK transfer and results
src/snapshots.ts            snapshot metadata, Supabase Storage/table operations
src/localdb.ts              IndexedDB browser copies
supabase/schema.sql         table, RLS, bucket and storage policies
worker/index.js             Cloudflare Worker ISO proxy (Range + CORS)
scripts/copy-v86-assets.mjs copies v86 runtime before dev/build
public/v86/                 runtime copied from npm; BIOS downloaded at build time
```

## Verification notes

Tested in the cloud browser against the real ISO and the real Supabase project: boot to the Android Welcome screen, local save and restore, cloud upload in 15 parts, sign-in, and restore from the account in a fresh browser session. Row-level security was checked with a second user id. OTP email verification needs an inbox code and was not completed end to end; the signup request and code-entry screen were exercised. APK install was tested with the F-Droid build of Hacker's Keyboard: Android's `pm install -r` reported `Success`, the APK was installed at `/data/app/org.pocketworkstation.pckeyboard-1.apk`, and the app launched to its setup screen. Installing the bundled `AndroidTerm` package name from a differently signed APK fails with Android's signature-mismatch error.

## Licences

App code: MIT (see `LICENSE`). v86: BSD-2-Clause. Android-x86 is distributed under its own open-source licences and is streamed from the public archive at run time. See `THIRD_PARTY_NOTICES.md`.
