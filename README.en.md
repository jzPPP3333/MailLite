# MailLite · Privacy-First Multi-Mailbox Chat Inbox & Real-Time OTP Hub

<p align="left">
  <img src="web/public/icon.svg" width="76" height="76" alt="MailLite Logo" />
</p>

<p align="left">
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="GitHub Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR Multi-Arch" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO Community" /></a>
</p>

<p align="left">
  <strong>Zero AI Mail Reading · Zero Telemetry · Pure Go Single Binary (No CGO) · TeleMail Chat-Style Inbox · Mobile QR PWA &amp; 0ms OTP API</strong>
</p>

<p align="left">
  <strong>English</strong> | <a href="README.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="#-dual-editions-pick-your-security--feature-boundary">Editions</a> ·
  <a href="#-key-features">Features</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-0ms-event-driven-otp-api-for-automation">OTP API</a> ·
  <a href="#-built-in-provider-presets--split-proxy-routing">Presets</a> ·
  <a href="#-cli-flags--environment-variables">Configuration</a>
</p>

---

**MailLite** is a **100% local, privacy-first, ultra-lightweight multi-mailbox real-time inbox and verification code (OTP) aggregator** built for power users with dozens of email accounts, indie developers, and automated QA pipelines.

Instead of running a 500 MB+ Electron desktop client, maintaining custom domains for disposable mail servers, or feeding sensitive bank statements and login codes into cloud LLMs, MailLite compiles down to a **single ~13–14 MB zero-dependency executable** (embedded React SPA + pure-Go SQLite WAL/FTS5 engine) that idles at just **30–50 MB RAM** across dozens of live IMAP connections.

### 🖥️ Live Interface Preview

| 💬 Full Bidirectional `TeleMail` (`/tg`) Chat & Reply | 📥 Classic 3-Pane Power Workbench (`/`) | 🌱 Lite Read-Only Multi-Mailbox `TeleMail` (`/tg`) |
| :---: | :---: | :---: |
| ![TeleMail Chat Stream](docs/screenshots/telemail-chat-en.webp) | ![Classic 3-Pane Workbench](docs/screenshots/classic-workbench-en.webp) | ![Lite Multi-Mailbox TeleMail](docs/screenshots/lite-telemail-en.webp) |

---

## 📦 Dual Editions: Pick Your Security & Feature Boundary

Every release builds **two physically isolated single-binary editions** at compile time using Go build tags (`-tags lite`) and Vite tree-shaking (see [EDITIONS.md](EDITIONS.md) for architecture details):

| Edition | Target Audience & UI | Included Capabilities | Physically Stripped at Compile Time |
| --- | --- | --- | --- |
| **🌱 Lite Pure-Inbox Edition**<br>`maillite-lite-*` | **Strict Security / Read-Only Multi-Mailbox & OTP**<br>Clean dual-view UI (`/` 3-pane + **`/tg` read-only chat/channel view**). Outbound network connects **only** to your configured IMAP servers. | Multi-mailbox `IMAP IDLE` push sync, Spam/Junk rescue polling, smart split-proxy routing, **`TeleMail (/tg)` bubble stream & account filter pills**, offline OTP & magic-link extraction, anti-tracking HTML sandbox, QR mobile PWA, `?wait=25s` OTP API | Completely excludes `SMTP sending`, `online translation`, `iOS Bark push`, and `Telegram Bot` code & routes |
| **🚀 Full Flagship Edition**<br>`maillite-full-*` | **Daily Driver / Two-Way Reply & Instant Mobile Push**<br>Ocean-blue dual-view workbench (`/` + `/tg`) | Everything in Lite + **two-way `SMTP` replies & attachments directly from `/tg` chat bar** + **layout-preserving bilingual translation (with local secret redaction)** + **iOS Bark lock-screen auto-copy push** + **Telegram Bot `/otp` commands** + **TOTP 2FA** | None (silent background pre-translation is off by default, with a master kill-switch to disable online translation completely) |

> 💡 **Audit the `Lite` binary in one line**:
> ```bash
> strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: zero outbound push/SMTP/translation symbols"
> ```

---

## ✨ Key Features

### 1. 💬 `TeleMail` (`/tg`) Messenger-Style Inbox (Read-Only in Lite / Two-Way in Full)
Alongside the classic 3-pane workbench (`/`), **both Lite and Full editions ship with a full Telegram-inspired chat & channel interface (`/tg`)**:
- **Purpose-Built for Multi-Mailbox Aggregation**: Automatically groups threads by sender across all connected accounts (with `N accounts` cross-mailbox badges, horizontal one-tap account filter pills, and instant recipient copying), or switches to a per-mailbox **Channel View**. Supports **Chat Bubble ⇄ Email Card** view toggling, pinning, muting, and an archived folder.
- **Smart `People / Feeds` Categories, Custom Folders & 1-Minute Quick Triage**: Separates real conversations (`People`) from automated updates (`Feeds`), supports **Telegram-style Custom Folders** (by contact, mailbox, or wildcard rules like `@stripe.com` / `*.edu`) and scene-aware sorting, paired with a **1-Minute Quick Triage** modal to batch-mark stale OTPs read and fold noisy feeds with instant undo.
- **`⌘K` Command Palette & Contact Inspector Drawer**: Press `⌘K / Ctrl+K` for spotlight full-text search and instant keyboard navigation, or toggle the right-hand **Contact Inspector (`Alt+I`)** to browse a sender's historical OTPs and shared attachments in one place.
- **Pinned "Verification Bot"**: A deterministic local regex/rule engine extracts **4–8 digit alphanumeric OTP codes** (including trailing-punctuation English sentences) and **one-time Magic Links** offline—copy codes in one click straight from the chat list or open verification links in anti-detect browsers.
- **Strict Edition Boundaries**: `Lite` renders a **read-only broadcast channel bar** (zero compose inputs, zero accidental outbound mail), while `Full` adds an inline chat composer for **instant SMTP replies and file attachments**.

### 2. 🛡️ Auditable Local Privacy & Hardened Web Security
Designed from the ground up for emails containing login codes, password-reset links, and billing receipts:
- **Zero LLMs · Zero Telemetry**: No OpenAI/Anthropic SDKs, analytics beacons, or external fonts. OTP extraction, magic-link detection, and trigram full-text search (SQLite FTS5) run **100% offline**.
- **Isolated Rich HTML & 1-Click Anti-Tracking Controls**: The 3-pane workbench renders inside a scriptless isolated `iframe` (without `allow-same-origin` + strict CSP), while TeleMail bubbles render sanitized DOM trees inside `contain: content` Shadow DOM roots—enforcing cross-origin `no-referrer` headers, global/per-message `Original / Rich / Plain` reading modes, and one-click blocking of external images, CSS `image-set`/`url()` tracking pixels, and remote fonts.
- **Local Secret Redaction Before Translation (Full)**: When manually translating foreign emails, OTP codes, tokenized URLs, and long secrets are masked locally as `[[MHS_0]]` placeholders before text leaves your machine, then restored locally afterward. Security/auth emails automatically bypass pre-translation.
- **AES-256-GCM Credential Vault & Reverse-Proxy Guards**: App passwords, access PINs, TOTP secrets, and API/push tokens are encrypted at rest with **AES-256-GCM** (stored in macOS Keychain by default, or a `0600` master key / `MAILBOX_MASTER_KEY` on Linux, Windows & Docker). Built-in **DNS Rebinding host validation**, **same-origin CSRF guards**, **attachment XSS sandboxing**, **Cloudflare edge CIDR verification & real client IP extraction (preventing spoofed `CF-Connecting-IP` lock bypasses, blocking unauthenticated loopback `cloudflared` tunnel bypasses, and honoring `Cf-Visitor` HTTPS)**, and **constant-time auth with per-IP brute-force cooldowns**.

### 3. 🌐 Smart Split-Proxy Routing & Spam Folder Rescue
- **Anti-Timeout + Anti-Risk-Control**: International providers (`Gmail`, `Outlook`, `iCloud`, `Fastmail`) automatically route through your HTTP/SOCKS5 proxy (with one-click local port auto-detection & latency probing for Clash / Surge / v2ray), while domestic providers (`QQ Mail`, `NetEase 163/126`, `Tencent/Alibaba/Feishu Exmail`) are **forced `DIRECT`** to prevent geo-anomaly account locks—including native **RFC 2971 `IMAP ID`** handshakes for NetEase.
- **Non-Destructive Sync + Spam Polling**: Uses `BODY.PEEK[]` exclusively so unread flags on your origin mailbox are never touched; maintains dedicated `IMAP IDLE` push streams plus lightweight 2-minute `[Gmail]/Spam` & `Junk` sweeps so stray verification emails are never missed.
- **Resumable Full Historical Inbox Backfill**: Pull your entire historical inbox either on initial setup/batch import or retroactively in one click for existing accounts—sliding UID-diff windows backfill from newest to oldest silently in the background (zero notification spam, instant preemption for live incoming OTPs, automatic crash/network resume) backed by composite `sender_key` SQLite indexes for sub-millisecond thread rendering across tens of thousands of emails.

### 4. 📱 Native-Grade Mobile Experience (One-Time QR Pairing + PWA + Push)
- **Zero-Dependency SVG QR Pairing**: Generate a 120-second single-use QR ticket under `Settings → Mobile & Push` and scan with your phone camera to receive a 30-day `HMAC-SHA256` session—no plaintext PIN inside the QR code, burn-after-reading, with a one-click global session revoke button.
- **Mobile-First PWA**: Crisp home-screen icons, `100dvh` dynamic viewport, notch/home-indicator safe areas, and **edge swipe-back gestures**.
- **iOS Bark & Telegram Bot (Full)**: Native **iOS Bark** integration (pull down lock-screen notification to auto-copy OTP) and **Telegram Bot** push with interactive `/otp`, `/latest`, and `/status` lookup commands.

---

## 🚀 Quick Start

### Option 1: One-Line Installer / Homebrew / Prebuilt Binary (Recommended for Desktop)

**1. One-Line SHA-256 Verified Installer (macOS & Linux · auto-detects `arm64` / `amd64`)**:

```bash
# Install Full Flagship Edition (verifies official SHA256SUMS.txt before installing)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh

# Or install Lite Pure-Inbox Edition
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite

# Launch and open browser (Web UI auto-detects English/Chinese with a 1-click header toggle)
maillite serve --open
```

**2. Homebrew (macOS & Linuxbrew)**:

```bash
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # Or Pure-Inbox edition: brew install maillite-lite
brew services start maillite   # Optional: run as background daemon
```

**3. Manual Prebuilt Archive (Windows / macOS / Linux)**:

Download `maillite-full-*` or `maillite-lite-*` from [**GitHub Releases**](https://github.com/jzPPP3333/MailLite/releases/latest) and run directly:

```bash
# Example: macOS Apple Silicon (Full Edition)
tar -xzf maillite-full-v1.2.0-darwin-arm64.tar.gz
chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64   # Optional on macOS to clear Gatekeeper quarantine

# Start server and open your default browser (listens on 127.0.0.1:18888 by default)
./maillite-full-darwin-arm64 serve --open
```

> **macOS Background Auto-Start (`LaunchAgent`) & Verified Self-Update**:
> ```bash
> ./maillite-full-darwin-arm64 service install     # Register & start background daemon
> ./maillite-full-darwin-arm64 service status      # Check LaunchAgent status
> ./maillite-full-darwin-arm64 service uninstall   # Unload & move plist to Trash
> ./maillite-full-darwin-arm64 update --check      # Check for updates (omit --check to verify SHA256SUMS.txt & self-update; also available in Web UI)
> ```

### Option 2: Docker / GHCR Multi-Arch Image (Recommended for NAS & Servers · `amd64` + `arm64`)

Pull and start the prebuilt multi-arch image from GitHub Container Registry in seconds—no repo clone or local build required:

```bash
# Start Full Edition (replace :latest with :lite for the Pure-Inbox Lite Edition)
docker run -d --name maillite --restart unless-stopped \
  -p 18888:18888 \
  -e TZ=UTC \
  -e MAILBOX_ACCESS_PIN="your-strong-passcode" \
  -v ./maillite-data:/data \
  ghcr.io/jzppp3333/maillite:latest
```

Or deploy with Docker Compose:

```bash
git clone https://github.com/jzPPP3333/MailLite.git
cd MailLite

# Option A: Full Flagship Edition
MAILBOX_ACCESS_PIN="your-strong-passcode" docker compose up -d

# Option B: Lite Pure-Inbox Edition (SMTP/Translate/Bark/TG Bot physically stripped)
MAILBOX_ACCESS_PIN="your-strong-passcode" docker compose -f docker-compose.lite.yml up -d
```

Open `http://<server-ip>:18888` (or `http://<server-ip>:18888/tg` directly for TeleMail).

> 🌐 **Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy Reverse-Proxy Notes**:
> 1. **Bind to Loopback + Enforce Auth**: When publishing via `cloudflared` or a local reverse proxy, bind the HTTP port to loopback (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN` on bare metal), point the tunnel to `http://127.0.0.1:18888`, and enable **TOTP 2FA** under `Settings → Security & API`:
>    ```bash
>    MAILBOX_ACCESS_PIN="your-strong-passcode" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. **Zero False Tunnel Lockouts & Loopback Bypass Protection**: MailLite natively resolves `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, and `Cf-Visitor` (auto-enabling `Secure` session cookies over HTTPS tunnels) with built-in Cloudflare edge CIDR validation—if a public scanner fails the PIN 5 times, only the **scanner's real public IP** is cooled down for 10 minutes instead of locking out your `cloudflared` / proxy container IP; even if `--require-auth` is omitted on desktop, requests carrying tunnel forwarding headers never receive passwordless loopback access.

### Option 3: Build from Source (Requires Node.js 20+ & Go 1.26+)

```bash
# Build both Lite (bin/mailbox-hub-lite) and Full (bin/mailbox-hub) single binaries
make build-both

# Build and launch Full or Lite locally
make run
make run-lite

# Run Full + Lite race-detector test suites
make test

# Cross-compile all 10 release binaries (macOS / Linux / Windows) into dist/
make release-all
```

---

## ⚡ 0ms Event-Driven OTP API for Automation

Built for Playwright, Puppeteer, Cypress, and Python E2E scripts. Authenticated via a dedicated read-only `mht_*` token (`Settings → Security & API`) and backed by an in-memory pub/sub hub—**wakes up and returns in `0ms` the instant a matching verification email lands**, eliminating flaky sleep loops:

### 1. Wait for Latest OTP / Verification Link: `GET /api/v1/otp/latest`

```bash
# Case A (Direct mailbox): block up to 25s for a new GitHub OTP to dev@example.com with id > 120; returns in 0ms on arrival
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s"

# Case B (Catch-All domain routing / +alias parallel signups): *@catchall.dev forwards to master@gmail.com with exact sub-address isolation
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s"
```

| Query Param | Description |
| --- | --- |
| `to` (or `email`) | Exact recipient filter with native **Catch-All sub-address & `+` alias boundary matching** (querying `1@catchall.dev` never bleeds into `21@catchall.dev`; falls back across `X-Original-To` / `Envelope-To` / `Delivered-To` headers and echoes the matched sub-address in `to_address` & push notifications) |
| `sender` (or `from`) | Case-insensitive substring filter on sender address or display name (e.g. `github`, `openai`) |
| `after_id` | Only match messages with `id > after_id` to prevent reading stale codes across parallel test runs |
| `within` | Lookback window (defaults to `30m`; accepts `5m`, `300`, or `0` / `all` for no time limit) |
| `unread_only` | Set `1` to match unread emails only |
| `wait` | Long-poll duration (e.g. `25s` or `25`, capped at `60s`); omit or `0` to return immediately |

> 🔑 **Authentication**: Pass `Authorization: Bearer mht_xxx`, `X-API-Token: mht_xxx`, or `?token=mht_xxx`.

Example JSON response (Catch-All domain forwarding shown—`account_email` identifies the master IMAP inbox while `to_address` echoes the matched recipient sub-address):
```json
{
  "ok": true,
  "found": true,
  "id": 121,
  "mailbox": "INBOX",
  "otp_code": "849201",
  "verify_url": "https://github.com/login/device/...",
  "subject": "[GitHub] Please verify your device",
  "from_name": "GitHub",
  "from_address": "noreply@github.com",
  "account_email": "master@gmail.com",
  "to_address": "reg+01@catchall.dev",
  "received_at": "2026-12-05T13:20:08Z",
  "snippet": "Your verification code is 849201..."
}
```

### 2. List Recent Messages: `GET /api/v1/messages`

Supports `to`, `sender`, `within`, `only_otp=1`, `unread_only=1`, and `limit=10` for batch inbox inspection.

---

## 📬 Built-in Provider Presets & Split Proxy Routing

Paste `email@example.com----app_password` lines to **batch-import dozens of accounts** with concurrent connectivity checks and automatic routing defaults:

- **🌐 Auto-Proxy by Default (prevents connection timeouts)**: `Gmail`, `Outlook / Hotmail`, `iCloud Mail`, `Fastmail`, `Yahoo Mail`, `Yandex Mail`, `Zoho Mail`
- **🏠 Forced `DIRECT` by Default (prevents geo-login freezes)**: `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net` (with RFC 2971 `IMAP ID`), `Tencent Exmail`, `Alibaba Mail`, `Feishu Mail`
- **🔧 Custom IMAP/SMTP**: Works with any standard `IMAP SSL/TLS` server, with per-account proxy overrides.

---

## ⚙️ CLI Flags & Environment Variables

### `serve` Flags

| Flag | Default | Description |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP bind address (loopback-only guard active by default; non-loopback requests require enabling LAN access in Settings or `--require-auth`) |
| `--port` | `18888` | HTTP listen port |
| `--data-dir` | `~/.mailbox-hub` | Directory for encrypted SQLite database, master key, and cached attachments |
| `--open` | `false` | Open the web UI in your default browser on startup |
| `--require-auth` | `false` | **Required for cloud / reverse-proxy deployments**: enforces PIN (+ optional TOTP) authentication on all requests including loopback proxies (enabled by default in Docker) |

### Environment Variables

| Variable | Description |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | Initial access passcode (applied when no passcode is stored in SQLite yet; required in `--require-auth` / Docker mode) |
| `MAILBOX_MASTER_KEY` | Custom AES-256-GCM master key (if unset: stored in macOS Keychain on Darwin, or persisted as `0600` `.master.key` on Linux/Windows/Docker) |
| `MAILBOX_TRUSTED_PROXIES` | Extra comma-separated trusted reverse-proxy peer IPs or CIDRs (e.g. `192.168.1.2,10.0.0.0/8`). In `--require-auth` / Docker mode, loopback, RFC1918 private networks, IPv6 ULA, Tailscale, and official Cloudflare edge CIDRs are trusted automatically; in desktop non-`--require-auth` mode, only loopback and Tailscale are trusted by default (preventing LAN header spoofing) unless whitelisted here |
| `HTTPS_PROXY` / `ALL_PROXY` | Fallback system proxy candidates (can also be configured independently inside Web Settings) |

---

## 🤝 Community & Acknowledgments

This open-source project links to and acknowledges the [LINUX DO Community](https://linux.do/) — thank you for providing a sincere, open, and vibrant home for developers and open-source builders.

---

## 📄 License

Released under the [MIT License](LICENSE). Free to self-host, audit, fork, and contribute via Issues / Pull Requests.
