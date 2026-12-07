# MailLite · Local Multi-Mailbox Chat Inbox & Real-Time OTP Hub

<p align="left"><img src="web/public/icon.svg" width="72" height="72" alt="MailLite Logo" /></p>

<p align="left">
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square" alt="Desktop" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p align="left"><strong>Zero AI Mail Reading · Zero Telemetry · Pure Go Single Binary (No CGO) &amp; Native Desktop App · TeleMail Chat Inbox · Mobile QR PWA &amp; Redacted OTP Bot</strong></p>

<p align="left">
  <strong>English</strong> | <a href="README.md">简体中文</a> &nbsp;·&nbsp;
  <a href="#editions">Editions</a> · <a href="#key-features">Features</a> · <a href="#quick-start">Quick Start</a> · <a href="#keyboard-shortcuts">Shortcuts</a> · <a href="#automation-otp-api">OTP API</a> · <a href="#built-in-provider-presets">Presets</a> · <a href="#cli-flags-and-environment-variables">Configuration</a>
</p>

**MailLite** is a local, privacy-first multi-mailbox real-time inbox and OTP aggregator built around a **"Minimalist Yet Complete"** design philosophy. The core server compiles into a single **~14–15 MB** zero-dependency binary (embedded React SPA + pure-Go SQLite WAL/FTS5) using **30–50 MB RAM** across dozens of live IMAP accounts, paired with a cross-platform **Wails v3 native desktop app** (macOS / Windows / Linux with `Local / Attach / Remote` live mode switching and 1-click tray OTP copy) while keeping all credentials and mail encrypted locally.

| Aligned 3-Island Workbench (`/`) | `TeleMail` (`/tg`) & Redacted OTP Bot Audit | Lite Read-Only `TeleMail` (`/tg`) |
| :---: | :---: | :---: |
| ![Aligned 3-Island Workbench](docs/screenshots/classic-workbench-v1.3.0.webp) | ![TeleMail OTP Bot & Audit Drawer](docs/screenshots/telemail-otp-bot-v1.3.0.webp) | ![Lite TeleMail](docs/screenshots/lite-telemail-en.webp) |

---

## Editions

Each release compiles two physically isolated editions via Go build tags (`-tags lite`) and Vite tree-shaking — both shipped as **single-binary CLI / Docker images** and **native desktop apps** (full matrix in [EDITIONS.md](EDITIONS.md) *(Chinese)*):

| Edition | Positioning & Views | Included Capabilities | Compile-Time Boundary |
| --- | --- | --- | --- |
| **Lite Pure-Inbox Edition** (`maillite-lite-*` / `MailLite-Lite-*`) | Read-only multi-mailbox hub (`/` & `/tg`); binary connects only to your configured IMAP servers | `IMAP IDLE` push, `Inbox / Sent / Spam` isolation, split proxy, 26+ offline brand avatars, 5s `Undo` restore, native Image/PDF previews, `.eml` export, pinned OTP Bot (`?redact=1` redaction & RAM audit drawer), QR PWA | Physically strips SMTP, online translation, iOS Bark, Telegram Bot, and background self-update code & routes |
| **Full Edition** (`maillite-full-*` / `MailLite-Full-*`) | Two-way daily inbox & mobile alerts (`/` 3-pane & `/tg` two-way chat) | All Lite features + unified `/` & `/tg` SMTP compose/reply/reply-all/forward (`Cc/Bcc`, auto-saved drafts, screenshot paste & remote `Sent` sync), auto `zh-CN ⇄ en` translation, Bark/TG push, TOTP 2FA & `SHA256SUMS.txt` verified self-update | Unstripped; auto pre-translation off by default with a master kill-switch |

Verify that any `Lite` binary (CLI or desktop executable) contains zero outbound push, SMTP, or translation symbols:
```bash
strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: zero outbound push/SMTP/translation symbols"
```

---

## Key Features

### 1. Minimalist Yet Complete Dual Workbenches (`/` 3-Island & `/tg` TeleMail)
- **One-Click Dual Views & Offline Brand Avatars** — Switch seamlessly between the resizable **aligned 3-island workbench** (`/`) and the ChatInbox-styled **`TeleMail` chat view** (`/tg`), featuring cross-account sender grouping, per-account `All / Unread` filtering, dedicated **`Inbox / Sent / Spam`** isolation (with cross-folder OTP rescue), and **26+ 100% offline vector SVG brand & provider avatars** (zero external Favicon / Gravatar / CDN requests).
- **Progressive Disclosure & 36px Single-Line Smart Strip** — Keeps only high-frequency actions visible while tucking body-mode toggles (`Rich / Original / Plain`), paper canvas, remote image policy, and `.eml` export into the **`⋯` More menu** and **`⌘K` Command Palette**; Add Account asks only for Email + App Password up front (host/port, custom SMTP, proxy, and sync depth fold under Advanced Options); reading headers condense OTPs, verification actions, and summaries into a **36px single-line pill strip** (extracting primary HTML CTA links and auto-linkifying plain-text URLs).
- **Unified Compose, 5s Lossless Undo & Zero-Dependency Previews** — Full Edition shares a unified composer across `/` and `/tg` (Reply / Reply All / Forward, on-demand `Cc / Bcc` with physical `Bcc` header stripping across all storage/export paths, auto-saved local drafts, and `⌘V` screenshot paste / drag-and-drop attachments); both editions include `People / Feeds` smart categories, `@stripe.com` / `*.edu` wildcard folders, 1-Minute Quick Triage, a **5-second database-backed `Undo` toast** on delete, and zero-heavy-library full-screen **Image / PDF previews**.

### 2. Wails v3 Cross-Platform Native Desktop App
- **3-Mode Live Engine Switching (with Automatic Rollback)** — Native packages for macOS (Apple Silicon & Intel), Windows, and Linux:
  - **`Local` In-Process Engine**: Runs the full Go mail engine inside a single desktop process with zero external daemons;
  - **`Attach` Daemon Sharing**: Automatically detects and attaches to an active local CLI / `launchd` service sharing the same data directory without SQLite lock conflicts or duplicate notifications;
  - **`Remote` Same-Origin Proxy**: Connects to remote NAS / Docker / cloud MailLite servers over a loopback same-origin proxy without WebView CORS or cookie issues.
- **Ultra-Low Idle RAM, Portable Mode & Native Shell** — Menu-bar tray unread dots, 1-click tray OTP copy, Dock unread badges, clickable deep-link OS notifications, sleep/wake SSE watchdog recovery, and 3 window-close policies (Hide / **Destroy WebView while keeping the Go engine running on minimal RAM** / Quit); Windows portable `.zip` bundles `maillite.portable` to store everything inside `./data/` with zero writes to `C:\`.

### 3. Local Privacy & Security Isolation
- **Offline OTP Engine & Pinned OTP Bot (`?redact=1` Connect & Audit)** — Zero LLM SDKs or telemetry; `/tg`'s pinned **OTP Bot** extracts 4–8 character OTPs and verification links locally and provides a **`Connect & Audit` (`Alt+I`) drawer** for 1-click read-only `mht_*` token rotation/revocation, copy-ready `?redact=1` zero-body/zero-snippet commands, and a 50-entry RAM-only live request audit log (enforcing *"never let AI read private email bodies by default"*).
- **Zero-Flash HTML Sandboxing, Adaptive Dark Mode & Anti-Tracking** — Combines synchronous Shadow DOM (`Rich`), double-buffered scriptless `iframe` (`Original`, strict CSP), and neighbor LRU prefetching for zero-flash message switching; evaluates `@media (prefers-color-scheme)` against the active UI theme (preserving vivid CTA buttons and rescuing dark transparent logos) while blocking external tracking pixels, CSS `image-set`/`url()`, and remote fonts by default.
- **Secret-Masked Bidirectional Translation & Encrypted Vault** — Full Edition auto-detects Chinese ⇄ English (`zh-CN ⇄ en`) translation direction while masking OTPs, tokenized URLs, and secrets locally as `[[MHS_0]]` prior to outbound calls (skipping auto pre-translation on security mail); credentials are encrypted with `AES-256-GCM` behind DNS Rebinding, same-origin CSRF, signed external redirects, and per-IP cooldown guards.

### 4. Smart Split Routing, Non-Destructive Sync & Integrations
- **Provider Split Routing & Wire Self-Healing** — Routes international providers through HTTP/SOCKS5 proxies (with local proxy port probing) while forcing domestic providers `DIRECT` (including NetEase RFC 2971 `IMAP ID` handshakes and Tencent `XMIMAP4Server` non-standard trailing-space wire normalization), paired with guided multi-account re-authentication.
- **Read-Only Live Sync, Remote `Sent` Sync & Resumable Backfill** — Fetches mail via `BODY.PEEK[]` to preserve origin unread flags alongside `IMAP IDLE` push and 2-minute `Spam / Junk` sweeps; Full Edition syncs remote IMAP `Sent` folders, appends outbound SMTP copies, and deduplicates by `Message-ID`; backfills historical mail newest-to-oldest via 8 MB byte-budgeted windows and a FIFO concurrency gate (with instant live OTP preemption).
- **One-Time QR PWA & Mobile Push** — Exchanges 120-second single-use SVG QR tickets for 30-day `HMAC-SHA256` mobile sessions (no plaintext PIN exposed, global revoke), tailored for `100dvh` safe areas and edge swipe-back; Full Edition integrates iOS Bark lock-screen auto-copy and external Telegram Bot (`/otp`, `/latest`, `/status`).

---

## Quick Start

### 1. Native Desktop App (GUI)

Download prebuilt `Full` or `Lite` desktop packages from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest):

| Platform | Release Packages | Installation Notes |
| --- | --- | --- |
| **macOS** (11.0+) | `MailLite-*-macos-arm64.dmg` (Apple Silicon)<br/>`MailLite-*-macos-x64.dmg` (Intel) | Drag into `Applications`; if Gatekeeper prompts on first launch, run `xattr -cr "/Applications/MailLite.app"` (`MailLite Lite.app` for Lite) |
| **Windows** (10/11 x64) | `MailLite-*-windows-x64-setup.exe` (NSIS Installer)<br/>`MailLite-*-windows-x64-portable.zip` (Portable) | Installer supports custom directory selection; Portable includes `maillite.portable` and stores all data in `./data/` |
| **Linux** (x86_64) | `MailLite-*-linux-amd64.deb` (Debian / Ubuntu)<br/>`MailLite-*-linux-amd64-portable.tar.gz` (Portable) | On Ubuntu 24.04+, run `sudo apt install ./MailLite-*.deb` to pull GTK4 / WebKitGTK 6.0 dependencies automatically |

### 2. Single-Binary CLI / Background Service

```bash
# SHA-256 verified one-line installer (macOS & Linux · auto-detects arm64/amd64)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
maillite serve --open          # Launch Full Edition & open browser
maillite-lite serve --open     # Launch Lite Edition & open browser

# Homebrew (macOS & Linuxbrew)
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # Read-only Lite: brew install maillite-lite
brew services start maillite
```

Or run a prebuilt single-binary archive from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) (Windows / macOS / Linux):
```bash
tar -xzf maillite-full-v1.3.0-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # Binds 0.0.0.0:18888 (loopback guard); opens http://127.0.0.1:18888
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent daemon: install | status | uninstall
./maillite-full-darwin-arm64 update --check      # Omit --check to verify SHA256SUMS.txt & self-update (also in Web UI)
```

### 3. Docker / Compose & Reverse Proxy (`amd64` + `arm64`)

```bash
# GHCR multi-arch image (replace :latest with :lite for Lite Edition)
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=UTC -e MAILBOX_ACCESS_PIN="your-passcode" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose for Full / Lite (open :18888 or :18888/tg)
MAILBOX_ACCESS_PIN="your-passcode" docker compose up -d
MAILBOX_ACCESS_PIN="your-passcode" docker compose -f docker-compose.lite.yml up -d
```

> **Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy Reverse-Proxy Notes**:
> 1. Bind to loopback and enforce auth (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN`); Full Edition supports **TOTP 2FA**:
>    ```bash
>    MAILBOX_ACCESS_PIN="your-passcode" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. Resolves `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, and `Cf-Visitor` (`Secure` HTTPS cookies) with Cloudflare edge CIDR validation: 5 failed PIN attempts cool down only the attacker's public IP for 10 minutes without locking out the tunnel container, and forwarding headers never bypass loopback auth.
> 3. `/api/events` includes a 20s heartbeat plus `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`; if wrapping the tunnel with **Cloudflare Access**, set `/manifest.webmanifest`, `/tg-manifest.webmanifest`, `/icon*`, and `/tg-icon*` to `Bypass` so iOS Safari *Add to Home Screen* can fetch PWA manifests without Access cookies.

### 4. Build from Source (Node.js 20+ & Go 1.26+)

```bash
# CLI / Server (100% pure Go, CGO_ENABLED=0)
make build-both         # Build bin/mailbox-hub-lite and bin/mailbox-hub
make run                # Build & run Full Edition (Lite: make run-lite)
make test               # Run Full + Lite race-detector test suites
make release-all        # Cross-compile all 10 single-binary releases into dist/

# Wails v3 Native Desktop App (isolated desktop/ module)
make desktop-dmg-both   # macOS: build Full + Lite .app bundles & .dmg installers (tests: make desktop-test)
./scripts/package-desktop-windows.ps1 -Edition full   # Windows: build NSIS setup.exe + portable .zip
./scripts/package-desktop-linux.sh full               # Linux: build .deb package + portable .tar.gz
```

---

## Keyboard Shortcuts

Classic 3-Pane (`/`) and `TeleMail` (`/tg`) share a unified keyboard workflow (automatically paused while typing in inputs or during IME composition):

| Shortcut | Scope | Action |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | Open Spotlight Command Palette (FTS5 search, 1-key latest OTP copy, body mode & image policy toggles) |
| `J` / `K` (or `Alt + ↓ / ↑`) | `/` & `/tg` | Select next / previous message or conversation |
| `C` | `/` & `/tg` *(Full)* | Open compose modal |
| `R` / `A` / `F` | `/` *(Full)* | Reply / Reply All / Forward active message |
| `S` / `U` | `/` | Star / toggle Read & Unread on active message |
| `#` | `/` | Delete active message (triggers 5-second `Undo` toast) |
| `Alt + I` | `/tg` | Toggle right-hand Contact Inspector (or `Connect & Audit` drawer inside OTP Bot) |
| `Alt + B` | `/tg` | Collapse / expand left conversation sidebar |

---

## Automation OTP API

Open the **`Connect & Audit` (`Alt+I`)** drawer from the pinned **OTP Bot** footer in `/tg` (or go to `Settings → Security & API`) to generate, rotate, or instantly revoke a read-only `mht_*` token (`Authorization: Bearer mht_xxx`, `X-API-Token: mht_xxx`, or `?token=mht_xxx`) and inspect the 50-entry RAM-only live request audit log (match status, `Redacted` badge, recipient/sender filters, and client IP — cleared on restart). Backed by an in-memory pub/sub hub that wakes waiting requests in `0ms` upon arrival.

### 1. Wait for Latest OTP / Link: `GET /api/v1/otp/latest`

```bash
# Direct mailbox (append redact=1 for zero-body redaction): block up to 25s for a new GitHub OTP with id > 120
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# Catch-All domain / +alias signups: *@catchall.dev forwards to master@gmail.com with sub-address isolation
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

| Query Param | Description |
| --- | --- |
| `to` (or `email`) | Exact recipient filter with Catch-All sub-address and `+` alias boundary isolation (falls back to `X-Original-To` / `Envelope-To` / `Delivered-To` and echoes matched sub-address in `to_address` & push alerts) |
| `sender` (or `from`) | Case-insensitive substring filter on sender address or name (e.g. `github`, `openai`) |
| `after_id` | Match only `id > after_id` to prevent reading stale codes in parallel runs |
| `within` | Lookback window (default `30m`; accepts `5m`, `300`, or `0` / `all` for no limit) |
| `unread_only` | Set `1` to match unread emails only |
| `wait` | Long-poll duration (e.g. `25s` or `25`, max `60s`); omit or `0` to return immediately |
| `redact` | Set `1` for zero-body minimal redaction: physically omits `snippet` and any email body content on the server, returning only `otp_code`, `verify_url`, and envelope metadata |

`redact=1` response example (omitting `redact=1` additionally returns the `"snippet"` preview field):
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
  "received_at": "2026-12-05T13:20:08Z"
}
```

### 2. List Recent Messages: `GET /api/v1/messages`

Supports `to` (or `email`), `sender` (or `from`), `within`, `only_otp=1`, `unread_only=1`, `redact=1` (physically strips `snippet` per message on the server), and `limit=10`.

> **Local CLI & AI Agent Extension Slot (Not Built into Official Releases)**: To prevent private email leakage, official Full / Lite binaries strictly uphold the *"never let AI read private email bodies by default"* boundary and **do not bundle** any CLI subcommands for terminal scripts or AI Coding Agents (such as Claude Code, Codex, Antigravity, or OpenClaw). External automation should connect via the `/tg` OTP Bot with `?redact=1` zero-body redaction; developers who wish to wrap existing local OTP and query capabilities into structured CLI subcommands on their own machine can build locally via the `//go:build custom_agent_cli` compile-time hook (`cmd/mailbox-hub/cli_ext_stub.go`) and `runtime.json` port discovery — see the [Local CLI / AI Agent Extension Guide](docs/local-agent-extension.md).

---

## Built-in Provider Presets

Supports 2-step zero-friction setup (enter Email + App Password for automatic server inference) or batch import via `email@example.com----app_password` lines with concurrent connectivity checks:
- **Auto-Proxy by Default (prevents timeouts)**: `Gmail`, `Outlook / Hotmail / Live`, `iCloud Mail`, `Fastmail`, `Yahoo Mail` (including `yahoo.co.jp` and automatic 16-char app-password whitespace stripping), `Yandex Mail`, `Zoho Mail` (`.com / .eu / .in / .com.au` auto-proxy; `zoho.com.cn / zohomail.cn` route `DIRECT` automatically)
- **Forced `DIRECT` by Default (prevents geo-freezes)**: `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net / 188.com / vip.163.com / vip.126.com` (with RFC 2971 `IMAP ID`), `Tencent Exmail (@exmail.qq.com)`, `Alibaba Mail (@qiye.aliyun.com)`, `Feishu Mail`
- **Custom Standard IMAP / SMTP**: Any `IMAP / SMTP SSL/TLS` server with per-account custom SMTP and proxy policy overrides.

---

## CLI Flags and Environment Variables

| `serve` Flag | Default | Description |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP bind address (loopback guard active by default; non-loopback requires LAN toggle or `--require-auth`) |
| `--port` | `18888` | HTTP listen port (pass `0` to auto-assign an ephemeral free port and record it in `runtime.json`) |
| `--data-dir` | `~/.mailbox-hub` | Encrypted SQLite database, master key, and cached attachments directory |
| `--open` | `false` | Open the Web UI in your default browser on startup |
| `--require-auth` | `false` | Enforce PIN (+ optional TOTP) auth on all requests including loopback proxies; default in Docker |
| `--auto-port-fallback` | `false` | Smoothly fall back to a free port when the configured port is already in use |
| `--disable-keychain` | `false` | Skip macOS Keychain and use only the `0600` `.master.key` file inside `--data-dir` |

| Variable | Description |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | Initial access passcode (applied when unset in SQLite; required in `--require-auth` and Docker mode) |
| `MAILBOX_MASTER_KEY` | Custom AES-256-GCM master key (if unset: macOS Keychain + `0600` local fallback key on Darwin, or `0600` `.master.key` elsewhere) |
| `MAILBOX_TRUSTED_PROXIES` | Override comma-separated allowlist of trusted proxy peer IPs/CIDRs (loopback, RFC1918 private, IPv6 ULA, or Tailscale peers only); Cloudflare edge CIDRs validate `X-Forwarded-For` hops |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | Fallback system proxy candidates (case-insensitive; also configurable in Web Settings) |

---

## Community and Acknowledgments

This project links to and acknowledges the [LINUX DO Community](https://linux.do/) for providing an open, sincere home for developers and open-source builders.

## License

Released under the [MIT License](LICENSE). Free to self-host, audit, fork, and contribute via Issues / Pull Requests.
