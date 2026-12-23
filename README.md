<p align="center">
  <img src="app/assets/icons/SWAP-LOGO.svg" alt="SWAP" width="120">
</p>

<h1 align="center">SWAP</h1>

<p align="center">
  <strong>Exchange social media profiles instantly</strong> — tap, scan, or connect nearby.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/flutter-3.41%2B-blue" alt="Flutter">
  <img src="https://img.shields.io/badge/node-18%2B-green" alt="Node">
  <img src="https://img.shields.io/badge/license-MIT-lightgrey" alt="License">
</p>

---

## What is SWAP?

SWAP lets you share all your social media handles and contact info with anyone in seconds. No typing usernames, no searching — just swap.

### Swap Methods

| Method | Description |
|--------|-------------|
| **QR Code** | Display your QR or scan someone else's to swap profiles instantly |
| **NFC Tap** | Tap phones together to share (Android, via Host Card Emulation) |
| **WiFi Direct** | Peer-to-peer exchange via Google Nearby Connections |
| **Web Link** | Share a temporary link viewable in any browser |

### Supported Platforms

Instagram · Twitter/X · Discord · Snapchat · TikTok · GitHub · Email · Phone

---

## Project Structure

```
swap/
├── app/            # Flutter mobile app
│   ├── lib/        # Dart source code
│   ├── assets/     # Icons, logos, animations
│   ├── android/    # Android native config
│   └── ios/        # iOS native config
├── server/         # Node.js companion web server
│   ├── server.js   # Express server entry point
│   ├── views/      # EJS templates
│   └── public/     # Static assets & icons
├── .github/        # CI/CD workflows
└── README.md
```

---

## App (`app/`)

Flutter mobile app for Android and iOS.

### Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Flutter (Dart) |
| State Management | `provider` |
| Nearby Connections | `nearby_connections` (Google Nearby API) |
| NFC | `flutter_nfc_hce` (Host Card Emulation) |
| QR Code | `pretty_qr_code` + `mobile_scanner` |
| Bluetooth | `flutter_blue_plus` |

### Getting Started

**Prerequisites:** Flutter 3.41+, Android SDK (min API 21), Java 17

```bash
cd app
flutter pub get
flutter run
```

#### Required NFC Patches

After `flutter pub get`, apply two NFC plugin patches:

1. **AGP 8+ compatibility** — Fixes deprecated `package` attribute in `nfc_host_card_emulation`
2. **URI NDEF records** — Creates proper URI records so iOS devices open tappable links (instead of TEXT records)

These patches modify your local pub cache and must be re-applied after `flutter clean` or `flutter pub get`. Without them, NFC sharing still works between Android devices, but iOS won't open the link when tapped.

```bash
# Apply both patches
/fix-nfc-plugin
/patch-nfc-uri
```

### Build Release APK

```bash
cd app
flutter build apk --release
```

The signed APK will be at `app/build/app/outputs/flutter-apk/app-release.apk`.

---

## Server (`server/`)

Node.js + Express companion web server for temporary profile sharing, app update checks, and aggregate session counters.

### Endpoints

| Method | Route | Description |
|--------|-------|-------------|
| `POST` | `/api/session` | Create a swap session |
| `GET` | `/view/:sessionId` | View shared profile page |
| `GET` | `/api/session/:sessionId` | Read session data as JSON (mobile fallback) |
| `DELETE` | `/api/session/:id` | Cancel a session |
| `GET` | `/api/check-update` | Check for app updates (includes `apkUrl`) |
| `GET` | `/download/android` | Redirect to the latest Android APK release (`/download/apk` alias) |
| `GET` | `/api/stats` | View public session counters as JSON |
| `GET` | `/stats` | View public session counters as HTML |
| `GET` | `/health` | Health check |

The public stats endpoints expose exactly two aggregate counters: successful `POST /api/session` creations and successful authorized session reads. The read counter combines the HTML `/view/:sessionId` route and the JSON `/api/session/:sessionId` mobile fallback. Rejected, missing, and unauthorized requests are not counted.

### Getting Started

```bash
cd server
npm install
npm start
```

The server listens on `PORT` (env) or port 3000, bound to `0.0.0.0`.

### Deployment

Production runs on Vercel at **https://swapapp-web.vercel.app** (project `swap-web`, root directory `server/`; former alias `swap-web-chi.vercel.app` remains attached as legacy). `server/vercel.json` rewrites all routes to the Express app exported by `server/api/index.js`.

- **Sessions:** locally and on long-lived Node hosts (Render/VPS) sessions live in memory with a 5 minute TTL. On Vercel, connect the private Vercel Blob store (`swap-web-store`) so `BLOB_READ_WRITE_TOKEN` (or `BLOB_STORE_ID` + `VERCEL_OIDC_TOKEN`) is set; serverless sessions are then stored in Redis-free private Blob storage and shared across instances. Without blob credentials a serverless deployment falls back to per-instance memory and sessions may 404 across invocations.
- **Stats:** `stats.json` stays the default locally and on long-lived hosts (override with `SWAP_STATS_FILE`). On Vercel the two aggregate counters are stored in the same private Blob store at `swap/stats.json` using ETag conditional writes, so they persist across serverless instances. Without blob credentials on Vercel the file store falls back to `/tmp/swap-stats.json` (best effort only).
- **Android downloads:** `/download/android` redirects to the latest GitHub release asset (`https://github.com/Shiyuki99/swap/releases/latest/download/swapapp.apk`). Override with `SWAP_APK_URL` if the APK moves. The mobile app's update check returns this URL as `apkUrl`.
- **App Links:** `https://swapapp-web.vercel.app/.well-known/assetlinks.json` is served by the server; keep its package name and signing fingerprints in sync with the release keystore.
- **Render/VPS fallback:** set `PORT` and run `npm start`.

---

## CI/CD

A GitHub Actions workflow automatically builds a signed release APK when a version tag is pushed:

```bash
git tag v1.1.1
git push origin main v1.1.1
```

The keystore is stored as GitHub Secrets (`KEYSTORE_BASE64`, `STORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`) and decoded at build time.

---

## License

MIT — see [LICENSE](app/LICENSE)
