<div align="center">

<p>
  <img src="web/public/icon.svg" width="108" height="108" alt="MailLite Logo" />
</p>

<h1>MailLite</h1>

<p><strong>Local multi-mailbox client &amp; OTP hub</strong></p>

<p>Pure-Go single binary &amp; desktop apps · No AI reading · No telemetry</p>

<p>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p>
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#otp-api">OTP API</a> ·
  <a href="#reference">Reference</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p>
  <strong>English</strong> · <a href="README.md">简体中文</a>
</p>

<br />

<p>
  <img src="docs/screenshots/classic-workbench-en-v1.3.13.webp" width="49%" alt="Three-Pane Inbox" />
  <img src="docs/screenshots/telemail-otp-bot-en-v1.3.13.webp" width="49%" alt="TeleMail View" />
</p>

<p>
  <sub>Left: Three-Pane Inbox (<code>/</code>) · Right: <code>TeleMail</code> Chat View (<code>/tg</code>) &amp; OTP Audit</sub>
</p>

</div>

MailLite is a self-hosted multi-mailbox client and OTP aggregator that runs on your machine. The server compiles into a 14–15 MB pure-Go binary (embedding the React UI and SQLite FTS5) and typically uses 30–50 MB of RAM with dozens of IMAP accounts, paired with Wails v3 desktop apps and Docker images. All credentials and mail stay encrypted on local disk.

---

## Features

- **Two Inbox Views (`/` & `/tg`)**: Switch between a 3-pane inbox and `TeleMail` sender-grouped chat with Inbox/Sent/Spam folders, scoped mark-all-read, multi-select, shared compose/drafts, attachment lightbox, and 5s Undo delete.
- **Desktop App (Wails v3)**: Switch at runtime between `Local` (built-in engine), `Attach` (local CLI), and `Remote` (NAS/Docker proxy) with tray unread dots, one-click OTP copy, and OS notifications.
- **Local Privacy & Security**: Extracts 4–8 digit OTPs locally without LLM SDKs; isolates HTML and blocks tracking pixels, masks secrets before translation, and supports `AES-256-GCM` encryption and `.mlbak` backups.
- **Split Routing & Mobile Access**: Routes international providers via proxy and Chinese providers `DIRECT`, fetches via `BODY.PEEK[]` without altering unread state, and supports QR PWA, Bark, Telegram Bot, and OTP APIs.

---

## Quick Start

### Desktop

Download packages from [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest):

| Platform | Packages | Notes |
| --- | --- | --- |
| **macOS** (11.0+) | `MailLite-Full-*-macos-arm64.dmg` / `x64.dmg` | Drag to `Applications`; if blocked on first launch, run `xattr -cr "/Applications/MailLite.app"` |
| **Windows** (10/11 x64) | `MailLite-Full-*-windows-x64-setup.exe` / `portable.zip` | Portable build includes `maillite.portable` and stores data in `./data/` |
| **Linux** (x86_64) | `MailLite-Full-*-linux-amd64.deb` / `portable.tar.gz` | On Ubuntu 24.04+, run `sudo apt install ./MailLite-Full-*.deb` |

### CLI / Homebrew

```bash
# One-line installer (macOS & Linux · verifies SHA256SUMS.txt)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
maillite serve --open

# Homebrew (macOS & Linuxbrew)
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite && brew services start maillite
```

<details>
<summary>Manual binary &amp; service</summary>

```bash
tar -xzf maillite-full-v1.3.18-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # Listens on 18888 (loopback guard active)
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent: install | status | uninstall
./maillite-full-darwin-arm64 update --check      # Omit --check to verify SHA256SUMS.txt and update
```

</details>

### Docker / NAS

Matches the host `/data` bind-mount `UID:GID` and drops root privileges automatically (fnOS, Synology, UGREEN, Unraid); connect from desktop via `Remote` mode.

```bash
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=UTC -e MAILBOX_ACCESS_PIN="your-passcode" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Or via Docker Compose
MAILBOX_ACCESS_PIN="your-passcode" docker compose up -d
```

<details>
<summary>Reverse proxy setup</summary>

1. Bind to loopback and require authentication (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN`); enable TOTP 2FA when exposed publicly.
2. Validates Cloudflare edge CIDRs and trusted proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`), cooling down only the caller's IP for 10 minutes after 5 failed attempts.
3. `/api/events` sends a 20s heartbeat; if using Cloudflare Access, set `/manifest.webmanifest`, `/tg-manifest.webmanifest`, `/icon*`, and `/tg-icon*` to `Bypass`.

</details>

<details>
<summary>Build from source</summary>

```bash
# CLI & Server (Go 1.26+ & Node.js 20+, CGO_ENABLED=0)
make build              # Build bin/mailbox-hub standalone binary
make test               # Run Go test suite with -race
make release            # Cross-compile 5 CLI targets into dist/

# Wails v3 Desktop
make desktop-dmg                                      # macOS .app & .dmg
./scripts/package-desktop-windows.ps1 -Edition full   # Windows installer + portable .zip
./scripts/package-desktop-linux.sh full               # Linux .deb + portable .tar.gz
```

</details>

---

## OTP API

Open `Connect & Audit` (`Alt+I`) inside **OTP Bot** in `/tg` (or `Settings → Security & API`) to issue read-only `mht_*` tokens or mailbox/domain-scoped zero-content sub-bot tokens `mhb_*`.

```bash
# Long-poll up to 25s for a fresh OTP (redact=1 omits snippet and body)
curl -s -H "Authorization: Bearer mht_your_readonly_token" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

<details>
<summary>Parameters &amp; sub-bot API</summary>

| Param | Description |
| --- | --- |
| `to` (or `email`) | Exact recipient match with Catch-All and `+` alias isolation |
| `sender` (or `from`) | Case-insensitive substring match on sender address or name (e.g. `github`, `openai`) |
| `after_id` | Match only messages with `id > after_id` |
| `within` | Time window (default `30m`; pass `0` or `all` for no limit) |
| `unread_only` | Pass `1` to match unread messages only |
| `wait` | Long-poll wait duration (e.g. `25s`, max `60s`) |
| `redact` | Pass `1` to return only `otp_code`, `verify_url`, and envelope metadata |

- **`GET /api/v1/messages`**: Lists recent messages with `to`, `sender`, `within`, `only_otp=1`, `unread_only=1`, `redact=1`, and `limit=10`.
- **Zero-Content Sub-Bot API (`/api/bot/v1/*`)**: Send `/newbot` in OTP Bot to create a scoped `mhb_*` token (`Authorization: Bearer` or `X-Bot-Token` header only); never reads or returns subjects, bodies, or attachments:
  ```bash
  curl -s -H "Authorization: Bearer mhb_your_sub_bot_token" \
    "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
  ```
- **Custom CLI Hook**: See [docs/local-agent-extension.md](docs/local-agent-extension.md) to build optional local CLI subcommands.

</details>

---

## Reference

<details>
<summary>Shortcuts</summary>

Automatically disabled inside form inputs and during IME composition:

| Key | Scope | Action |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | Search & command palette (FTS5 search, copy OTP, switch reading mode & remote images) |
| `J` / `K` | `/` & `/tg` | Next / previous message or thread |
| `C` | `/` & `/tg` | Open compose window |
| `R` / `A` / `F` | `/` | Reply / Reply All / Forward current message |
| `S` / `U` / `#` | `/` | Star / Read & Unread / Delete (5s Undo) |
| `Alt + I` / `Alt + B` | `/tg` | Toggle right drawer / toggle left chat list |

</details>

<details>
<summary>Providers &amp; bulk import</summary>

Bulk import accepts `email@example.com----app_password` or `email@example.com----app_password----proxy_url` (including `ip:port:user:pass`):

| Default Routing | Presets |
| --- | --- |
| **Via Proxy** | `Gmail`, `Outlook / Hotmail / Microsoft 365` (OAuth2 auto-refresh), `iCloud Mail`, `Fastmail`, `Yahoo Mail`, `Yandex Mail`, `Zoho Mail` |
| **Direct** | `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net / 188.com / vip`, `Zoho China`, `Tencent Exmail`, `Alibaba Mail`, `Feishu Mail` |
| **Custom** | Any standard `SSL/TLS` IMAP / SMTP server, with per-account proxy and SMTP overrides |

</details>

<details>
<summary>CLI flags &amp; env vars</summary>

| `serve` Flag | Default | Description |
| --- | --- | --- |
| `--host` / `--port` | `0.0.0.0` / `18888` | HTTP bind address & port (loopback guard active; `--port 0` picks a free port) |
| `--data-dir` | `~/.mailbox-hub` | Encrypted SQLite DB, master key, and attachment cache |
| `--open` | `false` | Open Web UI in default browser on startup |
| `--require-auth` | `false` | Require PIN (+ optional TOTP) on all requests; default in Docker |
| `--auto-port-fallback` | `false` | Pick another free port if busy |
| `--disable-keychain` | `false` | Use only the `0600` `.master.key` file |

| Variable | Description |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | Initial access PIN (required with `--require-auth` and Docker) |
| `MAILBOX_MASTER_KEY` | Custom AES-256-GCM master key |
| `MAILBOX_TRUSTED_PROXIES` | Trusted proxy CIDRs for client IP extraction |
| `HTTP_PROXY` / `ALL_PROXY` | Default proxy URLs (also configurable in Web Settings) |
| `PUID` / `PGID` | Optional container UID/GID (auto-matches `/data` owner when unset) |

</details>

---

## License

Thanks to the [LINUX DO Community](https://linux.do/) for discussions and support; see [EDITIONS.md](EDITIONS.md) for the read-only build comparison. Released under the [MIT License](LICENSE).
