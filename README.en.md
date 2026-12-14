<div align="center">

<p>
  <img src="web/public/icon.svg" width="112" height="112" alt="MailLite Logo" />
</p>

<h1>MailLite</h1>

<p><strong>Local multi-mailbox inbox &amp; OTP extractor · No AI mail reading · No telemetry</strong></p>

<p>Single-binary Go backend (no CGO) with native macOS, Windows, and Linux desktop apps</p>

<p>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square" alt="Desktop" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p>
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#otp-and-query-api">OTP API</a> ·
  <a href="#reference">Reference</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p>
  <strong>English</strong> · <a href="README.md">简体中文</a>
</p>

<br />

<p>
  <img src="docs/screenshots/classic-workbench-en-v1.3.13.webp" width="49%" alt="Three-Pane Inbox" />
  <img src="docs/screenshots/telemail-otp-bot-en-v1.3.13.webp" width="49%" alt="TeleMail OTP Bot and Audit Drawer" />
</p>

<p>
  <sub>Left: Three-Pane Inbox (<code>/</code>) · Right: <code>TeleMail</code> Chat View (<code>/tg</code>) &amp; OTP Audit</sub>
</p>

</div>

MailLite is a self-hosted multi-mailbox client and OTP aggregator that runs on your own machine. The server compiles into a single 14–15 MB pure-Go binary (embedding the React UI and SQLite FTS5) and typically uses 30–50 MB of RAM with dozens of IMAP accounts, paired with Wails v3 desktop apps and Docker images. All credentials and mail stay encrypted on local disk.

> [!NOTE]
> Looking for the read-only edition with all SMTP, translation, push, and self-update code physically removed? See **[`jzPPP3333/maillite-onlyin`](https://github.com/jzPPP3333/maillite-onlyin)** (comparison in [EDITIONS.md](EDITIONS.md)).

<details>
<summary>Legacy MailLite Lite migration &amp; running both editions</summary>

- **Legacy Lite users**: Uninstall older `MailLite Lite` (e.g. `v1.3.3`) and install `MailLite OnlyIn` from [maillite-onlyin Releases](https://github.com/jzPPP3333/maillite-onlyin/releases/latest) or switch to Full here. Both share `~/.mailbox-hub`.
- **Running both editions**: Both apps share port `18888` and `~/.mailbox-hub`, so **do not run two default installs at once**. Use the portable build or a custom port and data directory for side-by-side use.

</details>

---

## Features

- **Two Inbox Views (`/` & `/tg`)**: Switch between a 3-pane inbox and `TeleMail` sender-grouped chat, with Inbox/Sent/Spam folders, shared compose/drafts, attachment lightbox, and 5-second `Undo`.
- **Desktop App (Wails v3)**: Switch at runtime between `Local` (built-in engine), `Attach` (local CLI), and `Remote` (NAS/Docker proxy), with tray unread dots, one-click OTP copy, and OS notifications.
- **Local Privacy & Security**: Local regex OTP extraction with zero LLM SDKs, sandboxed HTML that blocks tracking pixels, secret masking before translation, and `AES-256-GCM` credential encryption.
- **Split Routing & Mobile Access**: Routes international providers via proxy and Chinese providers `DIRECT`, fetches via `BODY.PEEK[]` without altering unread state, and supports QR PWA, Bark, Telegram Bot, and OTP APIs.

---

## Quick Start

### 1. Desktop App (GUI)

Download packages from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest):

| Platform | Package Files | Notes |
| --- | --- | --- |
| **macOS** (11.0+) | `MailLite-Full-*-macos-arm64.dmg` / `x64.dmg` | Drag into `Applications`; if Gatekeeper blocks first launch, run `xattr -cr "/Applications/MailLite.app"` |
| **Windows** (10/11 x64) | `MailLite-Full-*-windows-x64-setup.exe` / `portable.zip` | Portable build includes `maillite.portable` and stores data in `./data/` |
| **Linux** (x86_64) | `MailLite-Full-*-linux-amd64.deb` / `portable.tar.gz` | On Ubuntu 24.04+, `sudo apt install ./MailLite-Full-*.deb` pulls dependencies automatically |

### 2. Single-Binary CLI / Homebrew

```bash
# One-line installer (macOS & Linux · verifies SHA256SUMS.txt)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
maillite serve --open

# Homebrew (macOS & Linuxbrew)
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite && brew services start maillite
```

<details>
<summary>Manual binary download, background service &amp; in-place update</summary>

```bash
tar -xzf maillite-full-v1.3.13-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # Listens on 18888 (loopback guard active)
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent: install | status | uninstall
./maillite-full-darwin-arm64 update --check      # Omit --check to verify SHA256SUMS.txt and update
```

</details>

### 3. Docker / NAS (`amd64` + `arm64`)

Automatically matches the host `/data` bind-mount `UID:GID` and drops root privileges on startup (works out of the box on fnOS, Synology, UGREEN, Unraid); attach from desktop via `Remote` mode.

```bash
# GHCR multi-arch image
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=UTC -e MAILBOX_ACCESS_PIN="your-passcode" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose
MAILBOX_ACCESS_PIN="your-passcode" docker compose up -d
```

<details>
<summary>Running behind Cloudflare Tunnel, Nginx, or Caddy</summary>

1. Bind only to loopback and require authentication (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN`). Enable TOTP 2FA when exposed publicly:
   ```bash
   MAILBOX_ACCESS_PIN="your-passcode" maillite serve --host 127.0.0.1 --port 18888 --require-auth
   cloudflared tunnel --url http://127.0.0.1:18888
   ```
2. Validates Cloudflare edge CIDRs and trusted proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`); 5 failed attempts cool down only the caller's public IP for 10 minutes.
3. `/api/events` sends a 20s heartbeat with `X-Accel-Buffering: no`. If using **Cloudflare Access**, set `/manifest.webmanifest`, `/tg-manifest.webmanifest`, `/icon*`, and `/tg-icon*` to `Bypass` so iOS *Add to Home Screen* can fetch PWA icons.

</details>

<details>
<summary>Build from source (Go 1.26+ &amp; Node.js 20+)</summary>

```bash
# CLI / Server (pure Go, CGO_ENABLED=0)
make build              # Build bin/mailbox-hub standalone binary
make run                # Build & run server
make test               # Run Go test suite with -race
make release            # Cross-compile all 5 single-binary CLI targets into dist/

# Wails v3 Desktop App (separate desktop/ Go module)
make desktop-dmg                                      # macOS: build .app & .dmg
./scripts/package-desktop-windows.ps1 -Edition full   # Windows: NSIS installer + portable .zip
./scripts/package-desktop-linux.sh full               # Linux: .deb + portable .tar.gz
```

</details>

---

## OTP and Query API

Open `Connect & Audit` (`Alt+I`) inside the pinned **OTP Bot** in `/tg` (or `Settings → Security & API`) to issue read-only `mht_*` tokens (via `Authorization: Bearer`, `X-API-Token`, or `?token=`) or mailbox/domain-scoped zero-content sub-bot tokens `mhb_*`. Long-polling wakes immediately from an in-memory event bus.

```bash
# Wait up to 25s for a fresh OTP with redact=1 (omits snippet/body; supports Catch-All & +aliases)
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

<details>
<summary>Full API params, response example, zero-content sub-bot API (/api/bot/v1/*) &amp; custom CLI hook</summary>

#### `GET /api/v1/otp/latest` Query Parameters

| Query Param | Description |
| --- | --- |
| `to` (or `email`) | Exact recipient match with Catch-All sub-address and `+` alias isolation (checks `X-Original-To` / `Envelope-To` / `Delivered-To`) |
| `sender` (or `from`) | Case-insensitive substring match on sender address or display name (e.g. `github`, `openai`) |
| `after_id` | Only match messages with `id > after_id` so parallel scripts skip older codes |
| `within` | Time window (default `30m`; accepts `5m`, `300`, or `0` / `all` for no limit) |
| `unread_only` | Set `1` to match unread messages only |
| `wait` | Long-poll wait duration (e.g. `25s` or `25`, max `60s`); omit or `0` to return immediately |
| `redact` | Set `1` to strip `snippet` and body text, returning only `otp_code`, `verify_url`, and envelope metadata |

Example response with `redact=1`:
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

#### Additional Endpoints & Scoped Sub-Bot API

- **`GET /api/v1/messages`**: Lists recent messages with `to`, `sender`, `within`, `only_otp=1`, `unread_only=1`, `redact=1`, and `limit=10`.
- **Zero-Content Sub-Bot API (`/api/bot/v1/*`)**: Send `/newbot` in OTP Bot to create a scoped `mhb_*` token (header auth only via `Authorization: Bearer` or `X-Bot-Token`); never reads or returns subjects, snippets, bodies, or attachments:
  ```bash
  curl -s -H "Authorization: Bearer mhb_your_sub_bot_token" \
    "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
  ```
  Also provides `GET /api/bot/v1/getMe`, `GET /api/bot/v1/otp/list`, and `GET /api/bot/v1/getUpdates?offset=0&timeout=20`.
- **Custom Local CLI Hook**: Official builds do not bundle AI-agent mail-reading CLI subcommands; to compile custom local hooks yourself, see [docs/local-agent-extension.md](docs/local-agent-extension.md).

</details>

---

## Reference

<details>
<summary>Keyboard Shortcuts (/ and /tg)</summary>

Automatically disabled while typing in form inputs or during IME composition:

| Key | Scope | Action |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | Search & command palette (FTS5 search, copy OTP, switch reading mode & remote images) |
| `J` / `K` (or `Alt + ↓ / ↑`) | `/` & `/tg` | Move to next / previous message or thread |
| `C` | `/` & `/tg` | Open compose window |
| `R` / `A` / `F` | `/` | Reply / Reply All / Forward current message |
| `S` / `U` | `/` | Toggle Star / toggle Read & Unread |
| `#` | `/` | Delete current message (shows 5-second `Undo` bar) |
| `Alt + I` | `/tg` | Toggle right-hand sender OTP/attachment drawer (or `Connect & Audit` in OTP Bot) |
| `Alt + B` | `/tg` | Collapse or expand left conversation list |

</details>

<details>
<summary>Built-in Provider Presets &amp; Bulk Import</summary>

Enter email and app password for automatic server setup. Bulk import accepts `email@example.com----app_password` or `email@example.com----app_password----proxy_url` (including `ip:port:user:pass`):

| Default Routing | Built-in Presets |
| --- | --- |
| **Via Proxy** | `Gmail`, `Outlook / Hotmail / Microsoft 365` (OAuth2 `XOAUTH2` auto-refresh), `iCloud Mail`, `Fastmail`, `Yahoo Mail` (incl. `yahoo.co.jp`), `Yandex Mail`, `Zoho Mail` (`.com / .eu / .in / .com.au`) |
| **Direct (`DIRECT`)** | `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net / 188.com / vip.163.com / vip.126.com` (`IMAP ID`), `Zoho China`, `Tencent Exmail`, `Alibaba Mail`, `Feishu Mail` |
| **Custom IMAP / SMTP** | Any standard `SSL/TLS` server, with per-account SMTP and proxy overrides |

</details>

<details>
<summary>CLI Flags &amp; Environment Variables</summary>

| `serve` Flag | Default | Description |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP bind address (loopback guard active by default; LAN/remote access needs LAN toggle or `--require-auth`) |
| `--port` | `18888` | HTTP listen port (pass `0` to pick a free port and write `runtime.json`) |
| `--data-dir` | `~/.mailbox-hub` | Encrypted SQLite DB, master key, and attachment cache directory |
| `--open` | `false` | Open the Web UI in the default browser on startup |
| `--require-auth` | `false` | Require PIN (+ optional TOTP) on all requests; enabled by default in Docker |
| `--auto-port-fallback` | `false` | Pick another free port automatically if the requested port is busy |
| `--disable-keychain` | `false` | Skip macOS Keychain and use only the `0600` `.master.key` file |

| Variable | Description |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | Initial access PIN (required with `--require-auth` and Docker) |
| `MAILBOX_MASTER_KEY` | Custom AES-256-GCM master key (auto-stored in Keychain or `0600` `.master.key` when unset) |
| `MAILBOX_TRUSTED_PROXIES` | Trusted proxy IPs/CIDRs (loopback, RFC1918 private, IPv6 ULA, or Tailscale ranges) |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | Default proxy URLs (case-insensitive; also configurable in Web Settings) |
| `PUID` / `PGID` | Optional container runtime UID/GID (auto-matches host `/data` owner when unset) |

</details>

---

## Community & License

Thanks to the [LINUX DO Community](https://linux.do/) for discussions and support. Released under the [MIT License](LICENSE).
