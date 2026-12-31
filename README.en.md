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
  <a href="#read-only-track-maillite-onlyin">OnlyIn Track</a> ·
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

MailLite is a self-hosted multi-mailbox client and OTP aggregator that runs on your machine. The server compiles into a single pure-Go executable (embedding the pre-compressed React UI and SQLite FTS5, with no external runtime dependencies) supporting `IMAP`, `Microsoft Graph`, and `Cloudflare Email Routing` inbound, paired with Wails v3 desktop apps and Docker images. All credentials and mail stay encrypted on local disk.

This repository also maintains the read-only **`MailLite OnlyIn`** track (`onlyin-v*` tags; see [Read-Only Track](#read-only-track-maillite-onlyin) and [EDITIONS.md](EDITIONS.md)). Both tracks **release independently with separate version numbers**: Full uses `v*` tags as GitHub `Latest`, while OnlyIn strips outbound mail, translation, and external push at compile time and retains only official-GitHub SHA-256 self-update.

---

## Features

- **Dual Views, Actions & Outbound Control**: Switch between `/` 3-pane and `/tg` chat with Snooze, tasks, `.ics` meetings/RSVP, private calendar feeds, and `/tg` Action Bot, plus aliases, external SMTP, 5s Undo Send, and scheduled send.
- **Protocols, Cloudflare Inbound & Scale**: Supports `IMAP`, `Microsoft Graph`, Google / Microsoft OAuth2, and Cloudflare Email Routing HMAC webhooks, plus multi-column paste import, staggered checks, and ephemeral mode.
- **Search Operators & Regex**: Indexes messages and attachment names via FTS5 with `from:`, `to:`, `has:`, `is:`, `filename:`, and `newer_than:` operators, search assist with snippet highlights, RE2 regex, saved searches, and `?` cheatsheet.
- **Local Privacy & Anti-Tracking**: Extracts 4–8 digit OTPs locally without LLM SDKs; sanitizes HTML, proxies remote images per account while stripping trackers, and supports DKIM-verified RFC 8058 unsubscribe, `/s#token` read-only shares, and `.mlbak` backups.
- **Desktop & Notifications**: Wails v3 desktop app switches at runtime between `Local`, `Attach`, and `Remote` (NAS/Docker) with tray OTP copy; supports QR PWA, NTFY, HMAC Webhooks, Bark, Telegram Bot, quiet hours, and redacted OTP APIs.

---

## Quick Start

> The commands and downloads below are for the **Full edition (`v*` tags / GitHub `Latest`)**. The read-only edition releases on its own schedule and version numbers; see [Read-Only Track (MailLite OnlyIn)](#read-only-track-maillite-onlyin) below instead of downloading `Latest`.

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
tar -xzf maillite-full-v1.3.25-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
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
<summary>Reverse proxy &amp; SSO</summary>

1. Bind to loopback and require authentication (`-p 127.0.0.1:18888:18888` in Docker, or `--host 127.0.0.1 --require-auth` with `MAILBOX_ACCESS_PIN`); enable TOTP 2FA when exposed publicly.
2. Validates Cloudflare edge CIDRs and trusted proxy headers, cooling down only the caller's IP for 10 minutes after 5 failed attempts; supports `MAILLITE_TRUSTED_PROXY_CIDRS` and `MAILLITE_PROXY_SECRET` for ForwardAuth SSO (Authelia / Authentik).
3. `/api/events` sends a 20s heartbeat; see [docs/cloudflare-deploy.md](docs/cloudflare-deploy.md) for Cloudflare Tunnel / Access templates and Email Routing HMAC setup (if using Access, set `/manifest.webmanifest`, `/tg-manifest.webmanifest`, `/icon*`, and `/tg-icon*` to `Bypass`).

</details>

<details>
<summary>Build from source</summary>

```bash
# CLI & Server (Go 1.26+ & Node.js 20+, CGO_ENABLED=0)
make build              # Build Full standalone binary bin/mailbox-hub
make build-lite         # Build OnlyIn read-only binary bin/mailbox-hub-lite
make test               # Run Full Go test suite with -race
make test-lite          # Run OnlyIn Go test suite with -race
make release            # Cross-compile 5 Full CLI targets into dist/
make release-onlyin     # Cross-compile 5 OnlyIn CLI targets into dist/

# Wails v3 Desktop
make desktop-dmg                                      # macOS .app & .dmg
./scripts/package-desktop-windows.ps1 -Edition full   # Windows installer + portable .zip
./scripts/package-desktop-linux.sh full               # Linux .deb + portable .tar.gz
```

</details>

---

## Read-Only Track (MailLite OnlyIn)

The standalone `maillite-onlyin` repository is now unified here under `onlyin-v*` tags (`--latest=false`, live with [`onlyin-v1.3.20`](https://github.com/jzPPP3333/MailLite/releases/tag/onlyin-v1.3.20)). Full (`v*`) and OnlyIn (`onlyin-v*`) **release independently with separate version numbers**; existing `v1.3.19` users can upgrade straight into this track via in-app self-update.

- **Compile-Time Stripping**: Built with `-tags lite` and `VITE_EDITION=lite` to strip SMTP sending, outbox queues, translation, external push, image proxy, and TOTP, keeping only official-GitHub SHA-256 self-update (off by default).
- **Strict Read-Only & Zero Tracking**: Defaults to strict read-only sync (zero remote flag/delete writeback), loopback-only `127.0.0.1` binding, and unconditional remote image blocking; see [docs/onlyin-readonly-v2-contract.md](docs/onlyin-readonly-v2-contract.md).
- **OTP UX v2 & Browser Extension**: Adds waiting-for-OTP radar bar, freshness countdown, OTP diagnostics, alias generator, account groups, desktop tray OTP with auto-clear clipboard, and a loopback Chrome MV3 extension ([extension/](extension/)).
- **Automated Zero-Outbound Audit**: CI runs `strings` checks on every `maillite-onlyin-*` binary and attaches `maillite-onlyin-*-source.tar.gz` with all `!lite` Go files removed for direct offline auditing.
- **Comparison & Track Changelog**: See [EDITIONS.md](EDITIONS.md) for the feature matrix and layer boundaries, and [CHANGELOG.onlyin.md](CHANGELOG.onlyin.md) for OnlyIn release notes.

| Channel | Command or Package |
| --- | --- |
| **Desktop** | Download `MailLite-OnlyIn-*` packages from an `onlyin-v*` release on [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases) (do not click `Latest`, which points to Full) |
| **Browser Extension (Chrome / Edge)** | Download and unzip `maillite-onlyin-extension-*.zip` from an `onlyin-v*` release, then load unpacked in `chrome://extensions` (or run `make extension-build`; see [extension/README.md](extension/README.md)) |
| **One-Line Installer (macOS / Linux)** | `curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install-onlyin.sh \| sh` |
| **Homebrew** | `brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite && brew install maillite-onlyin` |
| **Docker / GHCR** | `ghcr.io/jzppp3333/maillite:onlyin` (multi-arch, mirrored to `ghcr.io/jzppp3333/maillite-onlyin:latest`) |

```bash
# Build OnlyIn locally and verify zero non-IMAP outbound symbols
make build-lite
strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN"
```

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
| `to` (or `email`) | Exact recipient match with Catch-All and `+` alias isolation (checks top-most delivery header) |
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
<summary>Shortcuts &amp; search operators</summary>

Automatically disabled inside form inputs and during IME composition:

| Key | Scope | Action |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | Search & command palette |
| `/` | `/` & `/tg` | Focus search box |
| `?` | `/` & `/tg` | Shortcuts & search operators cheatsheet |
| `Alt + C` / `Option + C` | `/` & `/tg` | Copy OTP from current or latest email |
| `Alt + F` / `Option + F` | `/` & `/tg` | Collapse or expand sidebar |
| `J` / `K` | `/` & `/tg` | Next / previous message or thread |
| `C` / `R` / `A` / `F` | `/` (`C` global) | Compose / Reply / Reply All / Forward |
| `S` / `U` / `#` | `/` | Star / Read & Unread / Delete (5s Undo) |
| `Alt + I` / `Alt + B` | `/tg` | Toggle right drawer / toggle left chat list |

Search operators: `from:`, `to:`, `subject:"..."`, `has:attachment`, `has:otp`, `is:unread`, `-is:read`, `newer_than:7d`, `after:2026-01-01`, `filename:invoice`, `re:(?i)order-[0-9]{4}`.

</details>

<details>
<summary>Providers &amp; bulk import</summary>

Supports multi-column paste parsing (`email----password` or with proxy/token columns) and staggered concurrent verification:

| Default Routing | Presets |
| --- | --- |
| **Via Proxy** | `Gmail` (password or native OAuth2), `Outlook / Hotmail / Microsoft 365` (OAuth2 + `IMAP` / `Microsoft Graph`), `LINUX DO Mail` (`@linux.do`), `iCloud Mail`, `Fastmail`, `Yahoo Mail`, `Yandex Mail`, `Zoho Mail` |
| **Direct** | `QQ Mail / Foxmail`, `NetEase 163 / 126 / yeah.net / 188.com / vip`, `Zoho China`, `Tencent Exmail`, `Alibaba Mail`, `Feishu Mail` |
| **Custom** | Any `SSL/TLS` IMAP server and dedicated external SMTP relay, with per-account proxy overrides |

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
| `MAILLITE_TRUSTED_PROXY_CIDRS` | ForwardAuth SSO proxy CIDRs (with `MAILLITE_PROXY_SECRET` & `MAILLITE_SSO_USER_HEADER`) |
| `HTTP_PROXY` / `ALL_PROXY` | Default proxy URLs (also configurable in Web Settings) |
| `PUID` / `PGID` | Optional container UID/GID (auto-matches `/data` owner when unset) |
| `MAILLITE_LOG_LEVEL` | Log level (`debug` / `info` / `warn` / `error`, default `info`) |
| `MAILLITE_SLOW_REQUEST_MS` | Slow request warning threshold in milliseconds (default `2000`) |
| `MAILLITE_SLOW_SQL_MS` | Slow SQL warning threshold in milliseconds (default `200`) |
| `MAILLITE_LOG_FILE` | Set to `off` to disable the local rotating log file (default `off` in the Docker image) |

</details>

---

## License

Thanks to the [LINUX DO Community](https://linux.do/) for discussions and support; see [EDITIONS.md](EDITIONS.md) and [CHANGELOG.onlyin.md](CHANGELOG.onlyin.md) for the dual-track `onlyin-v*` read-only edition. Released under the [MIT License](LICENSE).
