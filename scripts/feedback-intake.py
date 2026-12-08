#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MailLite 反馈邮件接入器（零第三方依赖）

把 feedback@maillite.dev 收到的邮件取回来，转交本地看板
（release-cockpit，默认 http://127.0.0.1:18899）落成可派单的 TODO 条目。

数据来源二选一：
  1. Cloudflare Email Worker + KV（推荐，公网来信由 Worker 暂存，本机拉取后即删）
  2. 本地 .eml 文件（--eml），用于手工补录或离线测试

常用命令：
  python3 scripts/feedback-intake.py --status        # 看配置与看板联通情况
  python3 scripts/feedback-intake.py --once          # 拉取一批并入库
  python3 scripts/feedback-intake.py --watch         # 常驻轮询（默认 300 秒）
  python3 scripts/feedback-intake.py --eml a.eml     # 导入单封本地邮件
  python3 scripts/feedback-intake.py --test          # 发一条合成反馈自测
  python3 scripts/feedback-intake.py --install       # 安装 launchd 定时任务（macOS）
"""

from __future__ import annotations

import argparse
import email
import imaplib
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from email import policy
from pathlib import Path
from typing import Any

COCKPIT_DIR = Path.home() / ".maillite-cockpit"
CONFIG_PATH = COCKPIT_DIR / "feedback-source.json"
TOKEN_PATH = COCKPIT_DIR / "feedback-token"
STATE_PATH = COCKPIT_DIR / "feedback-pull-state.json"
LAUNCHD_LABEL = "com.local.maillite-feedback-intake"
LAUNCHD_PATH = Path.home() / "Library" / "LaunchAgents" / f"{LAUNCHD_LABEL}.plist"
DEFAULT_COCKPIT = "http://127.0.0.1:18899"
DEFAULT_MAILLITE = "http://127.0.0.1:18888"
SYSTEM_SKIP_SENDERS = {"10000@exmail.weixin.qq.com", "postmaster@exmail.weixin.qq.com"}


def load_config() -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "source": "auto",
        "mailliteUrl": DEFAULT_MAILLITE,
        "mailliteEmail": "",
        "workerUrl": "",
        "workerToken": "",
        "imap": {},
        "cockpitUrl": DEFAULT_COCKPIT,
        "autoDispatch": False,
        "intervalSeconds": 300,
    }
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            cfg.update({k: v for k, v in data.items() if v is not None})
    except (OSError, ValueError):
        pass
    return cfg


def save_config(cfg: dict[str, Any]) -> None:
    COCKPIT_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.chmod(CONFIG_PATH, 0o600)


def cockpit_token_path() -> Path | None:
    """令牌可能在 ~/.maillite-cockpit，也可能由 release-cockpit 放在 ~/.cache 下。"""
    candidates = [TOKEN_PATH]
    cache_root = Path.home() / ".cache" / "release-cockpit"
    if cache_root.is_dir():
        candidates.extend(sorted(cache_root.glob("*/feedback/token")))
    for path in candidates:
        try:
            if path.is_file() and path.read_text(encoding="utf-8", errors="replace").strip():
                return path
        except OSError:
            continue
    return None


def cockpit_token() -> str:
    path = cockpit_token_path()
    if path is None:
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""


def http_json(url: str, payload: dict[str, Any] | None = None, headers: dict[str, str] | None = None,
              timeout: float = 15.0) -> Any:
    data = None
    merged = {"Accept": "application/json", "User-Agent": "MailLite-Feedback-Intake/1.0"}
    if headers:
        merged.update(headers)
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        merged["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=merged, method="POST" if data else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    return json.loads(raw) if raw.strip() else {}


def post_to_cockpit(message: dict[str, Any], cfg: dict[str, Any], dispatch: bool | None = None) -> dict[str, Any]:
    token = cockpit_token()
    if not token:
        return {"ok": False, "error": f"缺少看板令牌文件 {TOKEN_PATH}，请先运行 make cockpit 生成"}
    base = str(cfg.get("cockpitUrl") or DEFAULT_COCKPIT).rstrip("/")
    payload = dict(message)
    payload["dispatchNow"] = bool(cfg.get("autoDispatch")) if dispatch is None else dispatch
    try:
        return http_json(f"{base}/api/feedback/intake", payload, {"X-Feedback-Token": token})
    except Exception as exc:  # noqa: BLE001 - 网络错误统一回落为可读信息
        return {"ok": False, "error": f"看板不可达：{exc}"}


def pull_from_worker(cfg: dict[str, Any], limit: int = 20) -> list[dict[str, Any]]:
    base = str(cfg.get("workerUrl") or "").strip().rstrip("/")
    token = str(cfg.get("workerToken") or "").strip()
    if not base or not token:
        return []
    query = urllib.parse.urlencode({"token": token, "limit": limit})
    try:
        data = http_json(f"{base}/pull?{query}")
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] 拉取 Worker 失败：{exc}", file=sys.stderr)
        return []
    messages = data.get("messages") if isinstance(data, dict) else None
    return [item for item in (messages or []) if isinstance(item, dict)]


def decode_header_value(raw: str) -> str:
    try:
        parts = email.header.decode_header(raw or "")
        out = []
        for chunk, enc in parts:
            out.append(chunk.decode(enc or "utf-8", errors="replace") if isinstance(chunk, bytes) else chunk)
        return "".join(out)
    except Exception:  # noqa: BLE001
        return raw or ""


def message_to_payload(msg: email.message.Message, fallback_id: str) -> dict[str, Any]:
    """把一封已解析的邮件压成看板可消费的 JSON 载荷。"""
    text_parts: list[str] = []
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() == "text/plain" and not part.get_filename():
                try:
                    text_parts.append(part.get_content())
                except Exception:  # noqa: BLE001
                    continue
        if not text_parts:
            for part in msg.walk():
                if part.get_content_type() == "text/html" and not part.get_filename():
                    try:
                        html = part.get_content()
                        text_parts.append(re.sub(r"<[^>]+>", " ", html))
                    except Exception:  # noqa: BLE001
                        continue
    else:
        try:
            text_parts.append(msg.get_content())
        except Exception:  # noqa: BLE001
            text_parts.append("")
    return {
        "messageId": str(msg.get("Message-ID") or "").strip("<> ") or fallback_id,
        "from": decode_header_value(str(msg.get("From") or "")),
        "subject": decode_header_value(str(msg.get("Subject") or "")),
        "receivedAt": str(msg.get("Date") or ""),
        "text": "\n".join(text_parts).strip()[:20000],
    }


def parse_eml(path: Path) -> dict[str, Any]:
    msg = email.message_from_bytes(path.read_bytes(), policy=policy.default)
    return message_to_payload(msg, f"eml-{path.stem}")


def load_state() -> dict[str, Any]:
    try:
        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(state: dict[str, Any]) -> None:
    try:
        COCKPIT_DIR.mkdir(parents=True, exist_ok=True)
        STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except OSError:
        pass


def pull_from_imap(cfg: dict[str, Any], limit: int = 20) -> list[dict[str, Any]]:
    """从真实邮箱（Purelymail / Fastmail 等）按 UID 增量拉取反馈邮件。"""
    imap_cfg = cfg.get("imap") if isinstance(cfg.get("imap"), dict) else {}
    host = str(imap_cfg.get("host") or "").strip()
    user = str(imap_cfg.get("user") or "").strip()
    password = str(imap_cfg.get("password") or "")
    port = int(imap_cfg.get("port") or 993)
    folder = str(imap_cfg.get("folder") or "INBOX")
    if not host or not user or not password:
        return []
    state = load_state()
    last_uid = int(state.get("lastUid") or 0)
    messages: list[dict[str, Any]] = []
    conn = None
    mark_seen = bool(imap_cfg.get("markSeen", False))
    try:
        conn = imaplib.IMAP4_SSL(host, port)
        conn.login(user, password)
        conn.select(folder, readonly=not mark_seen)
        typ, data = conn.uid("search", None, f"UID {last_uid + 1}:*")
        if typ != "OK" or not data or not data[0]:
            return []
        uids = [int(item) for item in data[0].split() if item.isdigit()]
        uids = sorted(uid for uid in uids if uid > last_uid)[:limit]
        for uid in uids:
            typ, msg_data = conn.uid("fetch", str(uid), "(BODY.PEEK[])")
            if typ != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                continue
            msg = email.message_from_bytes(msg_data[0][1], policy=policy.default)
            messages.append(message_to_payload(msg, f"imap-{uid}"))
            if mark_seen:
                conn.uid("store", str(uid), "+FLAGS", "(\\Seen)")
            last_uid = max(last_uid, uid)
        state["lastUid"] = last_uid
        save_state(state)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"IMAP 拉取失败：{exc}") from exc
    finally:
        if conn is not None:
            try:
                conn.logout()
            except Exception:  # noqa: BLE001
                pass
    return messages


def pull_from_maillite(cfg: dict[str, Any], limit: int = 20) -> list[dict[str, Any]]:
    """直接复用本机 MailLite 常驻服务已同步的收件箱，免去重复外网 IMAP 登录与明文密码落盘。"""
    base = str(cfg.get("mailliteUrl") or DEFAULT_MAILLITE).strip().rstrip("/")
    target_email = str(cfg.get("mailliteEmail") or "").strip().lower()
    if not base or not target_email:
        return []
    headers = {"Origin": base}
    accounts = http_json(f"{base}/api/accounts", headers=headers)
    if not isinstance(accounts, list):
        return []
    acc = next((a for a in accounts if str(a.get("email") or "").lower() == target_email), None)
    if not acc:
        raise RuntimeError(f"本机 MailLite ({base}) 中未找到账号 {target_email}")
    acc_id = int(acc["id"])
    state = load_state()
    last_local_id = int(state.get("lastLocalId") or 0)
    listing = http_json(f"{base}/api/messages?account_id={acc_id}&limit=50", headers=headers)
    items = listing.get("items") if isinstance(listing, dict) else []
    candidates = [
        item for item in (items or [])
        if isinstance(item, dict)
        and int(item.get("id") or 0) > last_local_id
        and str(item.get("direction") or "inbound") == "inbound"
        and str(item.get("mailbox") or "INBOX").upper() == "INBOX"
    ]
    candidates.sort(key=lambda x: int(x.get("id") or 0))
    messages: list[dict[str, Any]] = []
    for item in candidates[:limit]:
        local_id = int(item["id"])
        sender_addr = str(item.get("from_address") or "").strip().lower()
        if sender_addr in SYSTEM_SKIP_SENDERS:
            last_local_id = max(last_local_id, local_id)
            continue
        detail = http_json(f"{base}/api/messages/{local_id}", headers=headers)
        text_body = str(detail.get("text_body") or "").strip()
        if not text_body and detail.get("html_body"):
            text_body = re.sub(r"<[^>]+>", " ", str(detail.get("html_body"))).strip()
        if not text_body:
            text_body = str(item.get("snippet") or "").strip()
        from_name = str(item.get("from_name") or "").strip()
        from_raw = f"{from_name} <{sender_addr}>" if from_name and sender_addr else (sender_addr or from_name)
        messages.append({
            "messageId": str(item.get("message_id") or f"maillite-{local_id}"),
            "from": from_raw,
            "subject": str(item.get("subject") or ""),
            "receivedAt": str(item.get("received_at") or ""),
            "text": text_body[:20000],
        })
        last_local_id = max(last_local_id, local_id)
    if last_local_id != int(state.get("lastLocalId") or 0):
        state["lastLocalId"] = last_local_id
        save_state(state)
    return messages


def pull_messages(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    """按配置选择数据源：本机 MailLite 优先，其次直连 IMAP，再次 Cloudflare Worker。"""
    source = str(cfg.get("source") or "auto").lower()
    if source in ("auto", "maillite") and str(cfg.get("mailliteEmail") or "").strip():
        return pull_from_maillite(cfg)
    imap_cfg = cfg.get("imap") if isinstance(cfg.get("imap"), dict) else {}
    if source in ("auto", "imap") and imap_cfg.get("host"):
        return pull_from_imap(cfg)
    if source in ("auto", "worker"):
        return pull_from_worker(cfg)
    return []


def run_once(cfg: dict[str, Any]) -> int:
    try:
        messages = pull_messages(cfg)
    except RuntimeError as exc:
        print(f"[失败] {exc}", file=sys.stderr)
        return 1
    if not messages:
        print("没有待接入的新反馈邮件。")
        return 0
    ok = 0
    for message in messages:
        result = post_to_cockpit(message, cfg)
        if result.get("ok"):
            ok += 1
            flag = "重复" if result.get("duplicate") else "入库"
            print(f"[{flag}] {message.get('subject', '')[:60]} → line {result.get('lineIndex')}")
        else:
            print(f"[失败] {message.get('subject', '')[:60]}：{result.get('error')}", file=sys.stderr)
    return 0 if ok == len(messages) else 1


def cmd_status(cfg: dict[str, Any]) -> int:
    base = str(cfg.get("cockpitUrl") or DEFAULT_COCKPIT).rstrip("/")
    imap_cfg = cfg.get("imap") if isinstance(cfg.get("imap"), dict) else {}
    print(f"配置文件 : {CONFIG_PATH} {'(已存在)' if CONFIG_PATH.exists() else '(未创建)'}")
    state = load_state()
    if str(cfg.get("source") or "auto").lower() in ("auto", "maillite") and cfg.get("mailliteEmail"):
        print(f"数据源   : 本机 MailLite {cfg.get('mailliteUrl') or DEFAULT_MAILLITE}（{cfg.get('mailliteEmail')}，零明文密码）")
        print(f"已读游标 : 本地邮件 ID {state.get('lastLocalId', 0)}")
    elif imap_cfg.get("host"):
        print(f"数据源   : IMAP {imap_cfg.get('host')}:{imap_cfg.get('port') or 993}（{imap_cfg.get('user') or ''}）")
        print(f"已读游标 : UID {state.get('lastUid', 0)}")
    else:
        print(f"数据源   : Worker {cfg.get('workerUrl') or '未配置'}")
    print(f"看板地址 : {base}")
    print(f"自动派单 : {'开' if cfg.get('autoDispatch') else '关'}")
    token_path = cockpit_token_path()
    print(f"接入令牌 : {token_path if token_path else '缺失，请先启动 make cockpit'}")
    try:
        status = http_json(f"{base}/api/feedback/status")
        print(f"看板状态 : 已连接，已接入 {status.get('importedCount', 0)} 条反馈")
        for item in status.get("recent", []):
            print(f"  · [{item.get('kind')}] {item.get('subject', '')[:50]} — {item.get('from', '')}")
    except Exception as exc:  # noqa: BLE001
        print(f"看板状态 : 不可达（{exc}）")
        return 1
    return 0


def install_launchd(cfg: dict[str, Any]) -> int:
    script_path = Path(__file__).resolve()
    interval = int(cfg.get("intervalSeconds") or 300)
    plist = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{sys.executable}</string>
    <string>{script_path}</string>
    <string>--once</string>
  </array>
  <key>StartInterval</key><integer>{interval}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>{COCKPIT_DIR}/feedback-intake.log</string>
  <key>StandardErrorPath</key><string>{COCKPIT_DIR}/feedback-intake.err.log</string>
</dict>
</plist>
"""
    LAUNCHD_PATH.parent.mkdir(parents=True, exist_ok=True)
    COCKPIT_DIR.mkdir(parents=True, exist_ok=True)
    LAUNCHD_PATH.write_text(plist, encoding="utf-8")
    subprocess.run(["launchctl", "unload", str(LAUNCHD_PATH)], capture_output=True, check=False)
    proc = subprocess.run(["launchctl", "load", str(LAUNCHD_PATH)], capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        print(f"launchctl load 失败：{(proc.stderr or proc.stdout).strip()}", file=sys.stderr)
        return 1
    print(f"已安装定时任务 {LAUNCHD_LABEL}，每 {interval} 秒检查一次。")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="MailLite 反馈邮件接入器")
    parser.add_argument("--once", action="store_true", help="拉取一批反馈邮件并入库")
    parser.add_argument("--watch", action="store_true", help="常驻轮询")
    parser.add_argument("--status", action="store_true", help="查看配置与看板联通状态")
    parser.add_argument("--eml", metavar="FILE", help="导入本地 .eml 文件")
    parser.add_argument("--test", action="store_true", help="发送一条合成反馈做自测")
    parser.add_argument("--install", action="store_true", help="安装 launchd 定时任务")
    parser.add_argument("--dispatch", action="store_true", help="入库后立刻派单给对应工位")
    parser.add_argument("--worker-url", metavar="URL", help="写入 Worker 拉取地址")
    parser.add_argument("--worker-token", metavar="TOKEN", help="写入 Worker 拉取令牌")
    parser.add_argument("--imap-host", metavar="HOST", help="写入真实邮箱 IMAP 主机（如 imap.purelymail.com）")
    parser.add_argument("--imap-port", metavar="PORT", help="IMAP 端口，默认 993")
    parser.add_argument("--imap-user", metavar="USER", help="IMAP 登录账号（如 feedback@maillite.dev）")
    parser.add_argument("--imap-password", metavar="PASS", help="IMAP 登录密码/应用专用密码")
    parser.add_argument("--imap-folder", metavar="FOLDER", help="监听文件夹，默认 INBOX")
    parser.add_argument("--maillite-url", metavar="URL", help="本机 MailLite 地址（默认 http://127.0.0.1:18888）")
    parser.add_argument("--maillite-email", metavar="EMAIL", help="复用本机 MailLite 中已绑定的官方反馈邮箱（推荐）")
    parser.add_argument("--source", choices=["auto", "maillite", "imap", "worker"], help="数据源优先级")
    parser.add_argument("--cockpit-url", metavar="URL", help="写入看板地址")
    args = parser.parse_args()

    cfg = load_config()
    touched = False
    if args.maillite_url:
        cfg["mailliteUrl"] = args.maillite_url.strip()
        touched = True
    if args.maillite_email:
        cfg["mailliteEmail"] = args.maillite_email.strip().lower()
        touched = True
    if args.worker_url:
        cfg["workerUrl"] = args.worker_url.strip()
        touched = True
    if args.worker_token:
        cfg["workerToken"] = args.worker_token.strip()
        touched = True
    imap_cfg = cfg.get("imap") if isinstance(cfg.get("imap"), dict) else {}
    for key, value in (
        ("host", args.imap_host),
        ("port", args.imap_port),
        ("user", args.imap_user),
        ("password", args.imap_password),
        ("folder", args.imap_folder),
    ):
        if value:
            imap_cfg[key] = int(value) if key == "port" else value.strip()
            touched = True
    if imap_cfg:
        cfg["imap"] = imap_cfg
    if args.source:
        cfg["source"] = args.source
        touched = True
    if args.cockpit_url:
        cfg["cockpitUrl"] = args.cockpit_url.strip()
        touched = True
    if args.dispatch:
        cfg["autoDispatch"] = True
        touched = True
    if touched:
        save_config(cfg)

    if args.status:
        return cmd_status(cfg)
    if args.install:
        return install_launchd(cfg)
    if args.test:
        sample = {
            "messageId": f"test-{int(time.time())}",
            "from": "self-test <self-test@maillite.dev>",
            "subject": "[Bug] 反馈接入自测",
            "receivedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "text": "这是一条看板反馈接入自测消息，用于确认邮件能落成待办。",
        }
        print(json.dumps(post_to_cockpit(sample, cfg), ensure_ascii=False, indent=2))
        return 0
    if args.eml:
        path = Path(args.eml).expanduser()
        if not path.exists():
            print(f"文件不存在：{path}", file=sys.stderr)
            return 1
        print(json.dumps(post_to_cockpit(parse_eml(path), cfg), ensure_ascii=False, indent=2))
        return 0
    if args.watch:
        interval = int(cfg.get("intervalSeconds") or 300)
        print(f"常驻轮询已启动，每 {interval} 秒拉取一次（Ctrl+C 退出）。")
        while True:
            try:
                run_once(cfg)
            except KeyboardInterrupt:
                return 0
            except Exception as exc:  # noqa: BLE001
                print(f"[warn] 本轮失败：{exc}", file=sys.stderr)
            time.sleep(interval)
    return run_once(cfg)


if __name__ == "__main__":
    raise SystemExit(main())
