# MailLite · Local Multi-Mailbox Chat Inbox & Real-Time OTP Hub

<p align="left"><img src="web/public/icon.svg" width="72" height="72" alt="MailLite Logo" /></p>

<p align="left">
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p align="left"><strong>Zero AI Mail Reading · Zero Telemetry · Pure Go Single Binary (No CGO) · TeleMail Chat Inbox · Mobile QR PWA &amp; Event-Driven OTP API</strong></p>

<p align="left">
  <strong>English</strong> | <a href="README.md">简体中文</a> &nbsp;·&nbsp;
  <a href="#editions">Editions</a> · <a href="#key-features">Features</a> · <a href="#quick-start">Quick Start</a> · <a href="#automation-otp-api">OTP API</a> · <a href="#built-in-provider-presets">Presets</a> · <a href="#cli-flags-and-environment-variables">Configuration</a>
</p>

**MailLite** is a local, privacy-first multi-mailbox real-time inbox and OTP aggregator for multi-account management, indie developers, and E2E test pipelines. It compiles into a single **~14–15 MB** zero-dependency binary (embedded React SPA + pure-Go SQLite WAL/FTS5) using **30–50 MB RAM** across dozens of live IMAP accounts while keeping all data local.

| Full Two-Way `TeleMail` (`/tg`) | Classic 3-Pane Workbench (`/`) | Lite Read-Only `TeleMail` (`/tg`) |
| :---: | :---: | :---: |
| ![TeleMail Chat](docs/screenshots/telemail-chat-en.webp) | ![3-Pane Workbench](docs/screenshots/classic-workbench-en.webp) | ![Lite TeleMail](docs/screenshots/lite-telemail-en.webp) |

---

## Editions

Each release compiles two physically isolated single-binary editions via Go build tags (`-tags lite`) and Vite tree-shaking (details in [EDITIONS.md](EDITIONS.md) *(Chinese)*):

| Edition | Positioning & Views | Included Capabilities | Compile-Time Boundary |
| --- | --- | --- | --- |
| **Lite Pure-Inbox Edition** (`maillite-lite-*`) | Read-only multi-mailbox hub (`/` & `/tg`); connects only to your IMAP servers | `IMAP IDLE` sync, Spam rescue, split proxy, `TeleMail`, offline OTP, QR PWA, OTP API | Strips SMTP, online translation, iOS Bark, and Telegram Bot code & routes |
| **Full Edition** (`maillite-full-*`) | Two-way daily inbox & mobile push (`/` 3-pane & `/tg` two-way chat) | All Lite features + `/tg` SMTP reply, `zh-CN` translation, Bark/TG push & TOTP 2FA | Unstripped; auto pre-translation off by default with a master kill-switch |

Verify that the `Lite` binary contains zero outbound push, SMTP, or translation symbols:
```bash
strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: zero outbound push/SMTP/translation symbols"
```

---

## Key Features

### Dual Views & Thread Triage
- **Dual Workbenches** — Switch freely between the classic 3-pane reader (`/`) and the `TeleMail` chat interface (`/tg`), featuring cross-account sender grouping, per-mailbox channel views, and Chat Bubble / Email Card display modes.
- **Smart Categories & Custom Folders** — Organizes threads with automatic `People / Feeds` tabs, custom folders supporting `@stripe.com` / `*.edu` domain wildcards, and batch triage with undo.
- **Keyboard Navigation & Contact Inspector** — Built-in `⌘K / Ctrl+K` spotlight search & command palette, plus a collapsible `Alt+I` drawer aggregating a sender's historical OTPs and attachments.

### Local Privacy & Security Isolation
- **Offline OTP Extraction & Search** — Zero LLM SDKs or telemetry; a pinned Verification Bot extracts 4–8 character OTPs and verification links locally alongside offline SQLite FTS5 trigram search.
- **HTML Sandboxing & Anti-Tracking** — Isolates 3-pane mail in a scriptless `iframe` with strict CSP and `TeleMail` bubbles in closed Shadow DOM roots (`no-referrer`), offering `Original / Rich / Plain` modes while blocking external images, CSS `image-set`/`url()` tracking pixels, and remote fonts by default.
- **Redacted Translation & Encrypted Vault** — Full Edition masks OTPs, tokenized URLs, and long secrets locally as `[[MHS_0]]` before translating into Simplified Chinese (`zh-CN`), skipping auto pre-translation on security mail; credentials are encrypted with `AES-256-GCM` behind DNS Rebinding, same-origin CSRF, and per-IP rate-limit guards.

### Split Routing & Non-Destructive Sync
- **Smart Provider Routing** — Routes international mailboxes through HTTP/SOCKS5 proxies (with local port probing) while forcing domestic providers `DIRECT` with NetEase RFC 2971 `IMAP ID` handshakes (see [Built-in Provider Presets](#built-in-provider-presets)).
- **Read-Only Live Sync & Spam Rescue** — Fetches exclusively via `BODY.PEEK[]` to preserve origin unread flags, keeping `IMAP IDLE` push streams alive alongside lightweight 2-minute `Spam / Junk` sweeps.
- **Resumable Historical Backfill** — Backfills full inbox history from newest to oldest via sliding UID-diff windows without notification spam; live mail preempts backfill and interrupted runs auto-resume.

### Mobile Pairing & Integrations
- **One-Time QR PWA** — Exchanges 120-second single-use SVG QR tickets for 30-day `HMAC-SHA256` mobile sessions (no plaintext PIN exposed, global session revoke), tailored for `100dvh` safe areas and edge swipe-back gestures.
- **Push Alerts & Automation API** — Full Edition integrates iOS Bark lock-screen auto-copy push and Telegram Bot `/otp`, `/latest`, and `/status` commands; both editions expose a read-only long-poll OTP API for E2E test runners.

---

## Quick Start

### 1. Desktop Install & Launch

```bash
# SHA-256 verified installer (macOS & Linux · auto-detects arm64/amd64; Web UI has EN/ZH toggle)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
maillite serve --open          # Full Edition
maillite-lite serve --open     # Lite Edition

# Homebrew (macOS & Linuxbrew)
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # Read-only Lite: brew install maillite-lite
brew services start maillite
```

Prebuilt archive from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) (Windows / macOS / Linux):
```bash
tar -xzf maillite-full-v1.3.0-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # Binds 0.0.0.0:18888 (loopback guard); opens http://127.0.0.1:18888
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent: install | status | uninstall
./maillite-full-darwin-arm64 update --check      # Omit --check to verify SHA256SUMS.txt & self-update (also in Web UI)
```

### 2. Docker / Compose & Reverse Proxy (`amd64` + `arm64`)

```bash
# GHCR image (replace :latest with :lite for Lite Edition)
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=UTC -e MAILBOX_ACCESS_PIN="your-passcode" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose for Full / Lite (open :18888 or :18888/tg)
MAILBOX_ACCESS_PIN="your-passcode" docker compose up -d
MAILBOX_ACCESS_PIN="your-passcode" docker compose -f docker-compose.lite.yml up -d
```

> **Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy Reverse-Proxy Notes**:
> 1. Bind to loopback and enforce auth (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN`); Full Edition supports **TOTP 2FA** (Lite omits TOTP UI):
>    ```bash
>    MAILBOX_ACCESS_PIN="your-passcode" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. Resolves `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, and `Cf-Visitor` (`Secure` HTTPS cookies) with Cloudflare edge CIDR checks: 5 failed PIN attempts cool down only the attacker's public IP for 10 minutes without locking out the tunnel container, and forwarding headers never bypass loopback auth.
> 3. `/api/events` includes a 20s heartbeat plus `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform` to prevent proxy buffering; if wrapping the tunnel with **Cloudflare Access**, set `/manifest.webmanifest`, `/tg-manifest.webmanifest`, `/icon*`, and `/tg-icon*` to `Bypass` so iOS Safari *Add to Home Screen* can fetch PWA manifests without Access cookies.

### 3. Build from Source (Node.js 20+ & Go 1.26+)

```bash
make build-both    # Build bin/mailbox-hub-lite and bin/mailbox-hub
make run           # Build & run Full Edition
make run-lite      # Build & run Lite Edition
make test          # Full + Lite race-detector test suites
make release-all   # Cross-compile all 10 release binaries into dist/
```

---

## Automation OTP API

Authenticate with a read-only `mht_*` token generated in the `/tg` **OTP Bot** right-hand connect drawer or `Settings → Security & API` via `Authorization: Bearer mht_xxx`, `X-API-Token: mht_xxx`, or `?token=mht_xxx` (includes one-click token rotation/revocation and a 50-entry in-memory audit log). Backed by an in-memory pub/sub hub that wakes waiting requests immediately upon arrival.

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
| `redact` | Set `1` for zero-body minimal redaction: omits `snippet` and any email body content, returning only `otp_code`, `verify_url`, and envelope metadata |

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

Supports `to` (or `email`), `sender` (or `from`), `within`, `only_otp=1`, `unread_only=1`, `redact=1` (omits `snippet` per message), and `limit=10`.

> **Local CLI & AI Agent Extension Slot (Not Built into Official Releases)**: To prevent private email leakage, official Full / Lite binaries strictly uphold the *"never let AI read private email bodies by default"* boundary and **do not bundle** any CLI subcommands for terminal scripts or AI Coding Agents (such as Claude Code, Codex, Antigravity, or OpenClaw). External automation should connect via the `/tg` OTP Bot with `?redact=1` zero-body redaction; developers who wish to wrap existing local OTP and query capabilities into structured CLI subcommands on their own machine can build locally via the `//go:build custom_agent_cli` compile-time hook (`cmd/mailbox-hub/cli_ext_stub.go`) and `runtime.json` port discovery — see the [Local CLI / AI Agent Extension Guide](docs/local-agent-extension.md).

---

## Built-in Provider Presets

Paste `email@example.com----app_password` lines to batch-import accounts with concurrent connectivity checks:
- **Auto-Proxy by Default (prevents timeouts)**: `Gmail`, `Outlook / Hotmail`, `iCloud Mail`, `Fastmail`, `Yahoo Mail`, `Yandex Mail`, `Zoho Mail` (`zoho.com.cn` / `zohomail.cn` route `DIRECT` automatically)
- **Forced `DIRECT` by Default (prevents geo-freezes)**: `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net` (with RFC 2971 `IMAP ID`), `Tencent Exmail`, `Alibaba Mail`, `Feishu Mail`
- **Custom Standard IMAP**: Any `IMAP SSL/TLS` server with per-account proxy policy overrides.

---

## CLI Flags and Environment Variables

| `serve` Flag | Default | Description |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP bind address (loopback guard active by default; non-loopback requires LAN toggle or `--require-auth`) |
| `--port` | `18888` | HTTP listen port |
| `--data-dir` | `~/.mailbox-hub` | Encrypted SQLite database, master key, and cached attachments directory |
| `--open` | `false` | Open the Web UI in your default browser on startup |
| `--require-auth` | `false` | Enforce PIN (+ optional TOTP) auth on all requests including loopback proxies; default in Docker |

| Variable | Description |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | Initial access passcode (applied when unset in SQLite; required in `--require-auth` and Docker mode) |
| `MAILBOX_MASTER_KEY` | Custom AES-256-GCM master key (if unset: macOS Keychain + `0600` local fallback key on Darwin, or `0600` `.master.key` elsewhere) |
| `MAILBOX_TRUSTED_PROXIES` | Override comma-separated allowlist of trusted proxy peer IPs/CIDRs (loopback, RFC1918 private, IPv6 ULA, or Tailscale peers only). Unset trusts those private peers in `--require-auth`/Docker and loopback only otherwise; Cloudflare edge CIDRs validate `X-Forwarded-For` hops |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | Fallback system proxy candidates (case-insensitive; also configurable in Web Settings) |

---

## Community and Acknowledgments

This project links to and acknowledges the [LINUX DO Community](https://linux.do/) for providing an open, sincere home for developers and open-source builders.

## License

Released under the [MIT License](LICENSE). Free to self-host, audit, fork, and contribute via Issues / Pull Requests.
