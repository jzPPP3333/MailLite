# MailLite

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

<p align="left"><strong>Local multi-mailbox inbox &amp; OTP extractor · No AI mail reading · No telemetry · Pure Go single binary &amp; desktop app</strong></p>

<p align="left">
  <strong>English</strong> | <a href="README.md">简体中文</a> &nbsp;·&nbsp;
  <a href="#editions">Editions</a> · <a href="#features">Features</a> · <a href="#quick-start">Quick Start</a> · <a href="#keyboard-shortcuts">Shortcuts</a> · <a href="#otp-and-query-api">OTP API</a> · <a href="#provider-presets">Presets</a> · <a href="#cli-flags-and-environment-variables">Configuration</a>
</p>

MailLite is a self-hosted multi-mailbox client and verification-code (OTP) aggregator that runs on your own machine. It is built for managing multiple IMAP accounts in one place and pulling OTP codes into test or signup scripts without exposing private mail to third-party services.

The server compiles into a single 14–15 MB binary (`CGO_ENABLED=0`, embedding the React frontend and pure-Go SQLite FTS5) and typically uses 30–50 MB of RAM with dozens of active IMAP accounts. Alongside the CLI binary and Docker image, native desktop apps (Wails v3) are available for macOS, Windows, and Linux. All credentials and messages stay encrypted on local disk.

| Three-Pane Inbox (`/`) | `TeleMail` Chat View (`/tg`) & OTP Audit | Lite Read-Only `TeleMail` (`/tg`) |
| :---: | :---: | :---: |
| ![Three-Pane Inbox](docs/screenshots/classic-workbench-en-v1.3.1.webp) | ![TeleMail OTP Bot & Audit Drawer](docs/screenshots/telemail-otp-bot-en-v1.3.1.webp) | ![Lite TeleMail](docs/screenshots/lite-telemail-en-v1.3.1.webp) |

---

## Editions

Every release builds two separate binaries using Go build tags (`-tags lite`) and frontend tree-shaking. Both ship as single-binary CLI executables, Docker images, and desktop installers (see [EDITIONS.md](EDITIONS.md) for compile-time details).

| Edition | When to Use | Included Features | Excluded at Compile Time |
| --- | --- | --- | --- |
| **Lite Edition** (`maillite-lite-*` / `MailLite-Lite-*`) | Read-only inbox aggregation and OTP extraction; the binary connects only to your configured IMAP servers | `IMAP IDLE` sync, `/` 3-pane and `/tg` chat views, `Inbox / Sent / Spam` separation, split proxy routing, offline SVG brand icons, 5-second delete `Undo`, Image/PDF preview, `.eml` export, `?redact=1` OTP API, mobile QR PWA | Excludes SMTP sending, online translation, iOS Bark, Telegram Bot, and self-update code & HTTP routes |
| **Full Edition** (`maillite-full-*` / `MailLite-Full-*`) | Daily two-way email, message translation, and mobile notifications | Everything in Lite + SMTP compose/reply/forward (`Cc/Bcc`, local draft recovery, clipboard image paste, remote `Sent` sync), `zh-CN ⇄ en` translation, Bark/TG alerts, TOTP 2FA, `SHA256SUMS.txt` verified self-update | Nothing excluded; auto pre-translation is off by default and translation can be disabled entirely |

You can verify that a `Lite` binary (CLI or desktop) contains no SMTP, push, or translation client symbols:
```bash
strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: no outbound SMTP/push/translation symbols"
```

---

## Features

### Two Inbox Views (`/` and `/tg`)
- **Three-pane list and sender-grouped chat view**: Use `/` for a resizable 3-pane inbox or `/tg` (`TeleMail`) for sender-grouped threads; both paginate on scroll, and loading older mail in `/tg` keeps your reading position anchored.
- **Separate Inbox, Sent, and Spam**: Spam is kept out of the main inbox by default, while the OTP view still checks across folders so verification emails caught by spam filters are not missed.
- **Simple forms & secondary menus**: Adding an account asks only for email and app password up front (host, port, and proxy fold under Advanced Options); layout switches, image rules, and `.eml` export live in `⋯` and `⌘K`.
- **Offline icons, context menu & media strip**: Shares a graphite dark palette with 26 offline SVG brand icons; `/tg` adds right-click menus, a 76px image/video strip with index badges, lightbox playback, contact aliases, and 5-second `Undo`.
- **Two-way compose, threading & drafts (Full)**: `/` and `/tg` share a composer where replies leave the subject blank and auto-fill `Re:` on send, with `Reply-To` and `References`, `Cc / Bcc`, draft image thumbnails, video/file paste, `Sent` sync, and direct feedback.

### Cross-Platform Desktop App (Wails v3)
- **Three connection modes switchable at runtime** (rolls back automatically if a target fails to connect):
  - `Local`: Runs the Go mail engine directly inside the desktop app process;
  - `Attach`: Reuses a running local CLI/daemon while serving the desktop app's bundled frontend (avoiding SQLite locks, with one-click takeover to unload legacy CLI `LaunchAgent` services);
  - `Remote`: Connects to a remote NAS, Docker, or cloud MailLite instance through a local same-origin loopback proxy.
- **Titlebar integration, tray & native alerts**: Integrates macOS window controls into the topbar, with menu-bar tray unread dots, one-click OTP copy, Dock badges, and cross-platform OS notifications that open the target message.
- **Configurable close behavior**: Closing the window can hide it, destroy the WebView while keeping the background Go sync engine running on low memory, or quit the process. The Windows portable `.zip` includes `maillite.portable` and keeps all files under `./data/`.

### Local Privacy & Security
- **Local regex OTP extraction**: No LLM SDKs and no telemetry; the pinned **OTP Bot** in `/tg` extracts 4–8 character numeric or alphanumeric verification codes and confirmation links locally.
- **Redacted tokens & RAM audit log**: The `Connect & Audit` (`Alt+I`) drawer manages read-only `mht_*` tokens, provides `?redact=1` commands (omitting bodies and snippets), and keeps the last 50 API calls in RAM only.
- **Sandboxed HTML & tracker blocking**: Renders HTML mail in script-disabled containers, blocks tracking pixels, remote CSS URLs, and external fonts by default, adapts dark-mode rules, and avoids white flashes on switch.
- **Secret masking before translation (Full)**: Replaces OTPs, tokenized links, and long secrets locally with `[[MHS_0]]` placeholders before `zh-CN ⇄ en` translation (security mail skips auto-translation).
- **Encrypted storage & HTTP guards**: Encrypts account credentials with `AES-256-GCM`, paired with same-origin CSRF checks, loopback/DNS-rebinding guards, and per-IP failed-login cooldowns.

### Proxy Split Routing & Mobile Access
- **Split routing & fail-closed custom proxies**: International providers route via HTTP/SOCKS5 proxy while Chinese providers connect `DIRECT`; accounts with a custom proxy fail closed instead of falling back to direct if unreachable.
- **Preserves unread state & backfills history**: Fetches mail with `BODY.PEEK[]` so messages remain unread on the origin server; supports batched newest-to-oldest historical sync that resumes after restarts and yields priority to incoming OTP mail.
- **Single-use QR PWA & mobile alerts**: Scan a 120s one-time QR code for a revocable 30-day `HMAC-SHA256` mobile session; Full Edition adds iOS Bark auto-copy and Telegram Bot (`/otp`, `/latest`, `/status`).

---

## Quick Start

### 1. Desktop App (GUI)

Download `Full` or `Lite` packages for your OS from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest):

| Platform | Package Files | Notes |
| --- | --- | --- |
| **macOS** (11.0+) | `MailLite-*-macos-arm64.dmg` (Apple Silicon)<br/>`MailLite-*-macos-x64.dmg` (Intel) | Drag into `Applications`; if macOS Gatekeeper blocks first launch, run `xattr -cr "/Applications/MailLite.app"` (`MailLite Lite.app` for Lite) |
| **Windows** (10/11 x64) | `MailLite-*-windows-x64-setup.exe` (Installer)<br/>`MailLite-*-windows-x64-portable.zip` (Portable) | Installer allows choosing the target directory; Portable stores all data in `./data/` |
| **Linux** (x86_64) | `MailLite-*-linux-amd64.deb` (Debian / Ubuntu)<br/>`MailLite-*-linux-amd64-portable.tar.gz` (Portable) | On Ubuntu 24.04+, `sudo apt install ./MailLite-*.deb` pulls GTK4 / WebKitGTK 6.0 dependencies automatically |

### 2. Single-Binary CLI / Background Service

```bash
# One-line installer (macOS & Linux · verifies SHA256SUMS.txt)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
maillite serve --open          # Start Full Edition and open browser
maillite-lite serve --open     # Start Lite Edition and open browser

# Homebrew (macOS & Linuxbrew)
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # Read-only Lite: brew install maillite-lite
brew services start maillite
```

Or download a standalone binary archive from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest):
```bash
tar -xzf maillite-full-v1.3.6-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # Listens on 18888 (loopback guard active); opens http://127.0.0.1:18888
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent service: install | status | uninstall
./maillite-full-darwin-arm64 update --check      # Omit --check to verify SHA256SUMS.txt and update in place
```

### 3. Docker / NAS & Reverse Proxy (`amd64` + `arm64`)

Works out of the box on Linux servers and NAS platforms (fnOS, Synology, UGREEN, Unraid) via Docker or Compose. On startup, the container detects the host `/data` bind-mount `UID:GID` and drops root privileges automatically (optional `PUID` / `PGID` overrides are also supported); the desktop app can attach to your NAS instance in `Remote` mode.

```bash
# GHCR multi-arch image (use :lite instead of :latest for Lite Edition)
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=UTC -e MAILBOX_ACCESS_PIN="your-passcode" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose for Full or Lite (open :18888 or :18888/tg)
MAILBOX_ACCESS_PIN="your-passcode" docker compose up -d
MAILBOX_ACCESS_PIN="your-passcode" docker compose -f docker-compose.lite.yml up -d
```

> **Running behind Cloudflare Tunnel (`cloudflared`), Nginx, or Caddy**:
> 1. Bind only to loopback and require authentication (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN`). Enable TOTP 2FA on Full Edition when exposed publicly:
>    ```bash
>    MAILBOX_ACCESS_PIN="your-passcode" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. MailLite validates Cloudflare edge CIDRs and trusted proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, `Cf-Visitor`): proxied requests never bypass PIN auth, and 5 failed attempts cool down only the caller's public IP for 10 minutes rather than locking out the proxy container.
> 3. `/api/events` sends a 20s heartbeat with `X-Accel-Buffering: no`. If you place **Cloudflare Access** in front of the tunnel, set `/manifest.webmanifest`, `/tg-manifest.webmanifest`, `/icon*`, and `/tg-icon*` to `Bypass` so iOS Safari *Add to Home Screen* can fetch PWA icons without Access cookies.

### 4. Build from Source (Node.js 20+ & Go 1.26+)

```bash
# CLI / Server (pure Go, CGO_ENABLED=0)
make build-both         # Build bin/mailbox-hub-lite and bin/mailbox-hub
make run                # Build & run Full Edition (Lite: make run-lite)
make test               # Run Full + Lite test suites with -race
make release-all        # Cross-compile all 10 single-binary targets into dist/

# Wails v3 Desktop App (separate desktop/ Go module)
make desktop-dmg-both   # macOS: build Full + Lite .app bundles & .dmg files (tests: make desktop-test)
./scripts/package-desktop-windows.ps1 -Edition full   # Windows: build NSIS installer + portable .zip
./scripts/package-desktop-linux.sh full               # Linux: build .deb package + portable .tar.gz
```

---

## Keyboard Shortcuts

Three-pane (`/`) and `TeleMail` (`/tg`) share the same shortcuts (automatically disabled while typing in form inputs or during IME composition):

| Key | Scope | Action |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | Open search & command palette (FTS5 search, copy latest OTP, switch reading mode & remote images) |
| `J` / `K` (or `Alt + ↓ / ↑`) | `/` & `/tg` | Move to next / previous message or thread |
| `C` | `/` & `/tg` *(Full)* | Open compose window |
| `R` / `A` / `F` | `/` *(Full)* | Reply / Reply All / Forward current message |
| `S` / `U` | `/` | Toggle Star / toggle Read & Unread |
| `#` | `/` | Delete current message (shows 5-second `Undo` bar) |
| `Alt + I` | `/tg` | Toggle right-hand sender OTP/attachment drawer (or `Connect & Audit` inside OTP Bot) |
| `Alt + B` | `/tg` | Collapse or expand left conversation list |

---

## OTP and Query API

Open the `Connect & Audit` (`Alt+I`) drawer from the pinned **OTP Bot** in `/tg` (or go to `Settings → Security & API`) to create, rotate, or revoke a read-only `mht_*` token. Pass it via `Authorization: Bearer mht_xxx`, `X-API-Token: mht_xxx`, or `?token=mht_xxx`. Long-polling requests wake immediately from an in-memory event bus as soon as a matching email arrives.

### 1. Wait for Latest OTP or Verification Link: `GET /api/v1/otp/latest`

```bash
# Single mailbox with redact=1 (no body/snippet returned): wait up to 25s for a GitHub OTP with id > 120
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# Catch-All domain or +alias signups: *@catchall.dev forwards to master@gmail.com, isolated per sub-address
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

| Query Param | Description |
| --- | --- |
| `to` (or `email`) | Exact recipient match with Catch-All sub-address and `+` alias isolation (checks `X-Original-To` / `Envelope-To` / `Delivered-To` and returns the matched address in `to_address`) |
| `sender` (or `from`) | Case-insensitive substring match on sender address or display name (e.g. `github`, `openai`) |
| `after_id` | Only match messages with `id > after_id` so parallel scripts do not pick up older codes |
| `within` | Time window (default `30m`; accepts `5m`, `300`, or `0` / `all` for no time limit) |
| `unread_only` | Set `1` to match unread messages only |
| `wait` | Long-poll wait duration (e.g. `25s` or `25`, max `60s`); omit or pass `0` to return immediately |
| `redact` | Set `1` to strip `snippet` and body text on the server, returning only `otp_code`, `verify_url`, and envelope metadata |

Response example with `redact=1` (omitting `redact=1` also includes a `"snippet"` field):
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

Accepts `to` (or `email`), `sender` (or `from`), `within`, `only_otp=1`, `unread_only=1`, `redact=1` (omits `snippet` per item), and `limit=10`.

### 3. Scoped Sub-Bot Zero-Content API (`mhb_*`): `/api/bot/v1/*`

Send `/newbot` inside the pinned **OTP Bot** in `/tg` (or use the `Connect & Audit` drawer) to issue a mailbox- or domain-scoped `mhb_*` token (e.g. `*@catchall.dev`). Authenticated strictly via `Authorization: Bearer mhb_xxx` or `X-Bot-Token: mhb_xxx` headers, these endpoints never read or return email subjects, snippets, bodies, or attachments:

```bash
# Wait up to 25s for a fresh GitHub OTP within the token's allowed scope and atomically claim it with consume=1
curl -s -H "Authorization: Bearer mhb_your_sub_bot_token" \
  "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
```

Also provides `GET /api/bot/v1/getMe` (inspect token scope), `GET /api/bot/v1/otp/list`, and cursor-based polling via `GET /api/bot/v1/getUpdates?offset=0&timeout=20`.

> **Local CLI & AI Agent Extension Hook**: Official Full and Lite releases do not include CLI subcommands for AI coding agents (Claude Code, Codex, Antigravity, OpenClaw, etc.) so private email bodies are never exposed to agents by default. For automation, use the HTTP endpoints above with `?redact=1`. If you want to compile custom local CLI subcommands on your own machine, see the `//go:build custom_agent_cli` hook documented in [docs/local-agent-extension.md](docs/local-agent-extension.md).

---

## Provider Presets

Enter an email address and app password for automatic server setup. Each account can bind its own dedicated HTTP/SOCKS5 proxy IP in Advanced Options, and bulk import accepts either `email@example.com----app_password` or `email@example.com----app_password----proxy_url` (including `ip:port:user:pass`):

| Default Routing | Built-in Presets |
| --- | --- |
| **Via Proxy** | `Gmail`, `Outlook / Hotmail / Microsoft 365` (native OAuth2 `XOAUTH2` auto-refresh), `iCloud Mail`, `Fastmail`, `Yahoo Mail` (incl. `yahoo.co.jp` & app-password space stripping), `Yandex Mail`, `Zoho Mail` (`.com / .eu / .in / .com.au`) |
| **Direct (`DIRECT`)** | `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net / 188.com / vip.163.com / vip.126.com` (RFC 2971 `IMAP ID`), `Zoho China`, `Tencent Exmail`, `Alibaba Mail`, `Feishu Mail` |
| **Custom IMAP / SMTP** | Any standard `SSL/TLS` server, with per-account custom SMTP and proxy policy overrides |

---

## CLI Flags and Environment Variables

| `serve` Flag | Default | Description |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP bind address (loopback guard enabled by default; LAN/remote access requires the LAN toggle or `--require-auth`) |
| `--port` | `18888` | HTTP listen port (pass `0` to pick a free port and write it to `runtime.json`) |
| `--data-dir` | `~/.mailbox-hub` | Directory for encrypted SQLite DB, master key, and attachment cache |
| `--open` | `false` | Open the Web UI in the default browser on startup |
| `--require-auth` | `false` | Require PIN (+ optional TOTP) on all requests including loopback proxies; enabled by default in Docker |
| `--auto-port-fallback` | `false` | Pick another free port automatically if the requested port is busy |
| `--disable-keychain` | `false` | Do not use macOS Keychain; read/write only the `0600` `.master.key` file in `--data-dir` |

| Variable | Description |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | Initial access PIN (saved when no PIN exists in SQLite; required with `--require-auth` and Docker) |
| `MAILBOX_MASTER_KEY` | Custom AES-256-GCM master key (if unset: stored in macOS Keychain with a `0600` local fallback file, or `0600` `.master.key` on Linux/Windows) |
| `MAILBOX_TRUSTED_PROXIES` | Comma-separated trusted proxy IPs/CIDRs (loopback, RFC1918 private, IPv6 ULA, or Tailscale ranges); Cloudflare edge CIDRs validate `X-Forwarded-For` |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | Default proxy URLs (case-insensitive; can also be configured in Web Settings) |
| `PUID` / `PGID` | Optional container runtime UID/GID for Docker/NAS (auto-matches the host `/data` directory owner when unset) |

---

## Community

Thanks to the [LINUX DO Community](https://linux.do/) for discussions, feedback, and open-source support.

## License

Released under the [MIT License](LICENSE).
