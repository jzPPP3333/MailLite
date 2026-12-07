#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MailLite 新版本统筹看板 (Release Cockpit v3 — AI 会话关联派单 + 任务增删改撤回完整版)
零第三方依赖（纯 Python 3 标准库），双栈监听 127.0.0.1 / ::1 本地端口，对生产二进制零侵入。
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import fnmatch
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
TODO_PATH = ROOT_DIR / "TODO.md"
CHANGELOG_PATH = ROOT_DIR / "CHANGELOG.md"
MAIN_GO_PATH = ROOT_DIR / "cmd" / "mailbox-hub" / "main.go"
MEDIA_DIR = ROOT_DIR / "private_cockpit_media"
BRAIN_DIR = Path.home() / ".gemini" / "antigravity-cli" / "brain"
PID_FILE = Path("/tmp/maillite-release-cockpit.pid")
DEFAULT_PORT = 18899

SAFE_IMG_NAME_RE = re.compile(r"^img-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.(png|jpg|webp|gif)$")

SENSITIVE_PATTERNS = (
    ".env",
    ".env.*",
    "*.key",
    "*.pem",
    "id_rsa*",
    ".cloud_access_pin",
    "*.db",
    "*.db-wal",
    "*.db-shm",
)

PROJECTS_DIR = ROOT_DIR.parent

# 五大工位元数据（按角色清晰命名，方便指派给对应 AI 会话）
STATIONS: list[dict[str, Any]] = [
    {
        "wtName": "mailbox",
        "branch": "dev",
        "title": "主线发版候车室",
        "aiLabel": "主线统筹 AI (mailbox)",
        "path": str(ROOT_DIR),
        "usage": "主线集成、审核合入与一键发版（小改可直做，大功能别在这混改）",
        "ports": [("18888", "生产服务"), ("18891", "调试后端"), ("5173", "前端预览")],
        "order": 1,
    },
    {
        "wtName": "mailbox-fix",
        "branch": "fix/hotfix",
        "title": "Bug 隔离快修工位",
        "aiLabel": "Bug快修 AI (mailbox-fix)",
        "path": str(PROJECTS_DIR / "mailbox-fix"),
        "usage": "专门修各类 Bug，修完自测通过立刻合入主线，绝不跟半成品新功能混在一起",
        "ports": [("18892", "隔离后端"), ("5174", "前端预览")],
        "order": 2,
    },
    {
        "wtName": "MailLite-ui",
        "branch": "feat/ui-polish",
        "title": "界面视觉美化工位",
        "aiLabel": "界面美化 AI (MailLite-ui)",
        "path": str(PROJECTS_DIR / "MailLite-ui"),
        "usage": "专门改前端界面、动画与交互体验，整块改满意了再合入主线",
        "ports": [("18893", "隔离后端"), ("5175", "前端预览")],
        "order": 3,
    },
    {
        "wtName": "MailLite-desktop",
        "branch": "feat/desktop-app",
        "title": "桌面客户端工位",
        "aiLabel": "桌面端 AI (MailLite-desktop)",
        "path": str(PROJECTS_DIR / "MailLite-desktop"),
        "usage": "开发 macOS / Windows 桌面客户端，未完工前不进主线、不卡发版",
        "ports": [("18894", "隔离后端")],
        "order": 4,
    },
    {
        "wtName": "MailLite-mobile",
        "branch": "feat/mobile-app",
        "title": "手机客户端工位",
        "aiLabel": "手机端 AI (MailLite-mobile)",
        "path": str(PROJECTS_DIR / "MailLite-mobile"),
        "usage": "开发 iOS / Android 手机端，独立推进互不干扰",
        "ports": [("18895", "隔离后端"), ("5176", "前端预览")],
        "order": 5,
    },
]

STATION_BY_BRANCH = {s["branch"]: s for s in STATIONS}
STATION_BY_NAME = {s["wtName"]: s for s in STATIONS}

SCOPE_CN_MAP: dict[str, str] = {
    "rich": "富文本邮件阅读",
    "detail": "邮件正文详情页",
    "tg": "TeleMail 聊天界面",
    "ui": "前端界面交互",
    "web": "前端工作台",
    "mail": "邮箱收信引擎",
    "imap": "IMAP 邮件同步",
    "security": "安全防护加固",
    "auth": "登录与权限验证",
    "server": "后端服务接口",
    "store": "本地数据库",
    "notify": "消息推送通知",
    "translate": "邮件双语翻译",
    "updater": "版本检查与自更新",
    "desktop": "桌面客户端",
    "mobile": "手机客户端",
    "build": "编译与构建脚本",
    "agents": "多工位协同规范",
    "ocr": "代码审查规则",
    "core": "核心服务引擎",
}

COMMIT_RE = re.compile(r"^(?P<type>[a-zA-Z]+)(?:\((?P<scope>[^)]+)\))?(?P<breaking>!)?:\s*(?P<title>.+)$")

# 内存缓存与并发加速池：工作树 Git 并发池 + 会话列表 SWR 非阻塞后台热缓存 + 接口毫秒级微缓存
_GIT_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=6, thread_name_prefix="cockpit-git")
_CONV_WT_CACHE: dict[str, str] = {}
_CONV_REFRESH_LOCK = threading.Lock()
_CONV_LIST_CACHE: dict[str, Any] = {"ts": 0.0, "data": [], "refreshing": False}
_FAST_CACHE_LOCK = threading.Lock()
_SRC_SIG_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_DASH_PAYLOAD_CACHE: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
_REL_GATE_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_UNDO_LOCK = threading.Lock()
_UNDO_STACK: list[dict[str, Any]] = []
_GH_HUB_LOCK = threading.Lock()
_GH_HUB_CACHE: dict[str, Any] = {
    "ts": 0.0,
    "refreshing": False,
    "slug": "",
    "ghCliReady": False,
    "ciStatus": "unknown",
    "ciLabel": "检测中",
    "ciUrl": "",
    "ciBranch": "",
    "openIssues": [],
    "lastSyncAt": "",
    "error": "",
}


def invalidate_fast_caches() -> None:
    with _FAST_CACHE_LOCK:
        _SRC_SIG_CACHE["ts"] = 0.0
        _SRC_SIG_CACHE["data"] = None
        _DASH_PAYLOAD_CACHE.clear()
        _REL_GATE_CACHE["ts"] = 0.0
        _REL_GATE_CACHE["data"] = None


def _default_review_suites() -> list[dict[str, Any]]:
    return [
        {
            "id": "anchors",
            "title": "全仓 10 处版本锚点一致性校验",
            "cmdDesc": "./scripts/bump-version.sh --check",
            "status": "idle",
            "durationSec": 0.0,
            "output": "",
        },
        {
            "id": "web_build",
            "title": "前端双版本生产构建 (Lite & Full)",
            "cmdDesc": "cd web && npm run build:lite && npm run build",
            "status": "idle",
            "durationSec": 0.0,
            "output": "",
        },
        {
            "id": "go_test",
            "title": "Go 后端双版本 -race 竞态与安全单测",
            "cmdDesc": "go test -tags lite -race ./cmd/... ./internal/... && go test -race ./cmd/... ./internal/...",
            "status": "idle",
            "durationSec": 0.0,
            "output": "",
        },
        {
            "id": "lite_isolation",
            "title": "双版本二进制编译 & Lite 零非 IMAP 外联红线审计",
            "cmdDesc": "make build-both && scan ./bin/mailbox-hub-lite forbidden outbound symbols",
            "status": "idle",
            "durationSec": 0.0,
            "output": "",
        },
        {
            "id": "ocr_review",
            "title": "OpenCodeReview 代码红线与缺陷审查 (.opencodereview/rule.json)",
            "cmdDesc": "ocr delegate preview/rule --from <latestTag> --to dev + AI 增量代码红线审查",
            "status": "idle",
            "durationSec": 0.0,
            "output": "",
            "ocrReport": None,
        },
    ]


def _default_publish_steps() -> list[dict[str, Any]]:
    return [
        {"id": "changelog", "title": "校验 CHANGELOG.md [Unreleased] 双语更新说明", "status": "idle", "detail": "", "output": ""},
        {"id": "bump", "title": "同步全仓版本锚点并盖章 CHANGELOG 发布日期", "status": "idle", "detail": "", "output": ""},
        {"id": "commit_tag", "title": "生成发版提交、对齐 main 主干并创建版本 Tag", "status": "idle", "detail": "", "output": ""},
        {"id": "push", "title": "推送 dev / main / Tag 至 GitHub 触发 Release 构建", "status": "idle", "detail": "", "output": ""},
        {"id": "reload", "title": "平滑热更新本机 18888 服务并快进对齐空闲工位", "status": "idle", "detail": "", "output": ""},
    ]


_REVIEW_LOCK = threading.Lock()
_REVIEW_STATE: dict[str, Any] = {
    "running": False,
    "runningSuite": "",
    "startedAt": "",
    "finishedAt": "",
    "approvedSourceSig": "",
    "approvedHead": "",
    "approvedAt": "",
    "note": "",
    "suites": _default_review_suites(),
}

_PUBLISH_LOCK = threading.Lock()
_PUBLISH_STATE: dict[str, Any] = {
    "running": False,
    "targetVersion": "",
    "startedAt": "",
    "finishedAt": "",
    "done": False,
    "publishedTag": "",
    "error": "",
    "steps": _default_publish_steps(),
}

OCR_RULE_PATH = ROOT_DIR / ".opencodereview" / "rule.json"
OCR_CACHE_DIR = Path.home() / ".cache" / "maillite-cockpit-ocr"
_OCR_LOCK = threading.Lock()
_AGY_EXEC_SEMAPHORE = threading.Semaphore(1)
_OCR_CAP_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_BRANCH_OCR_CACHE: dict[str, dict[str, Any]] = {}


def run_git(args: list[str], cwd: Path = ROOT_DIR, timeout: float = 6.0) -> str:
    try:
        proc = subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        return proc.stdout if proc.returncode == 0 else ""
    except Exception:
        return ""


def is_sensitive_path(rel_path: str) -> bool:
    name = os.path.basename(rel_path)
    for pat in SENSITIVE_PATTERNS:
        if fnmatch.fnmatch(name, pat) or fnmatch.fnmatch(rel_path, pat):
            return True
    return False


def detect_conversation_worktree(cid: str) -> tuple[str, str]:
    """只读读取会话日志头部识别所属 MailLite 工作树及备用首句摘要（结果缓存内存，极速无感）"""
    p = BRAIN_DIR / cid / ".system_generated" / "logs" / "transcript.jsonl"
    if not p.exists():
        return ("", "")
    try:
        with p.open("r", encoding="utf-8", errors="ignore") as fh:
            head = fh.read(52_000)
    except Exception:
        return ("", "")

    wt = ""
    m = re.search(r"Active Workspaces:(?:\\n|\n)-\s*/Users/[^/\s\"\\]+/Projects/([A-Za-z0-9_-]+)", head)
    if not m:
        m = re.search(
            r"/Users/[^/\s\"\\]+/Projects/(mailbox-fix|MailLite-ui|MailLite-desktop|MailLite-mobile|mailbox)\b",
            head,
        )
    if m:
        wt = m.group(1)

    fallback_title = ""
    um = re.search(r"<USER_REQUEST>(?:\\n|\n)(.+?)(?:\\n|\n)</USER_REQUEST>", head)
    if um:
        raw_q = um.group(1).replace("\\n", " ").strip()
        fallback_title = raw_q[:26] + ("…" if len(raw_q) > 26 else "")
    return (wt, fallback_title)


def is_transcript_actively_running(cid: str) -> bool:
    """
    跨进程运行态兜底检测：每个独立启动的 agy CLI 拥有各自的 language_server，
    单个 LS 只能看到自身进程的 RUN_STATE_RUNNING。通过只读检查 transcript.jsonl 尾部最后一条记录：
    若最近 15 分钟内有写入，且最后一条记录不是最终纯文本 PLANNER_RESPONSE，则说明模型正在思考或执行工具。
    """
    p = BRAIN_DIR / cid / ".system_generated" / "logs" / "transcript.jsonl"
    if not p.is_file():
        return False
    try:
        st = p.stat()
        if time.time() - st.st_mtime > 900:
            return False
        with p.open("rb") as fh:
            fh.seek(max(0, st.st_size - 8192))
            tail_bytes = fh.read()
        lines = [ln for ln in tail_bytes.decode("utf-8", errors="ignore").splitlines() if ln.strip()]
        if not lines:
            return False
        last = json.loads(lines[-1])
        ltype = str(last.get("type", ""))
        content = last.get("content")
        # 正常回复完毕停下等待输入时，最后一条为 PLANNER_RESPONSE 且 content 为非空字符串
        if ltype == "PLANNER_RESPONSE" and isinstance(content, str) and len(content.strip()) > 0:
            return False
        return True
    except Exception:
        return False


def scan_live_tern_agy_panes() -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """
    并发扫描 Tern 5 个工位中所有存活的 Agent / 工作终端窗格：
    1) 从窗格底部状态栏提取『会话 <uuid>』实现会话与 Tern blockId 及标签页名的自动绑定；
    2) 直接读取终端底部状态提示符（是否处于思考/排队执行态 vs '? for shortcuts' 空闲态），
       100% 精准捕获跨独立 agy 进程的真实运行状态；
    3) 对未提取到 uuid 但有自定义标签名（如 desktop-dev / tg优化）或运行其他 CLI Agent 的窗格一并纳入，
       方便用户在看板上一键补记入账或绑定任务。
    """
    tern_bin = "/Applications/Tern.app/Contents/MacOS/tern"
    if not (os.path.isfile(tern_bin) and os.access(tern_bin, os.X_OK)):
        tern_bin = shutil.which("tern") or ""
    if not tern_bin:
        return ({}, [])

    clean_env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("ANTIGRAVITY_") and k not in ("TERN_PANE", "TERN_WINDOW_KEY")
    }
    try:
        ls_proc = subprocess.run(
            [tern_bin, "ls", "--json"],
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
        if ls_proc.returncode != 0:
            return ({}, [])
        ls_data = json.loads(ls_proc.stdout)
    except Exception:
        return ({}, [])

    valid_wts = set(STATION_BY_NAME.keys())
    candidate_blocks: list[dict[str, Any]] = []
    for sess in ls_data.get("sessions", []):
        sname = str(sess.get("name") or "")
        for tab in sess.get("tabs", []):
            tab_name = str(tab.get("name") or "").strip()
            for blk in tab.get("blocks", []):
                if not blk.get("live", True):
                    continue
                prog_str = str(blk.get("program") or "")
                if not prog_str or prog_str == "tern.canvas" or int(blk.get("cols") or 0) < 15:
                    continue
                cwd = str(blk.get("cwd") or "")
                wt_dir = Path(cwd).name if cwd else ""
                if sname not in valid_wts and wt_dir not in valid_wts:
                    continue
                wt_key = wt_dir if wt_dir in valid_wts else sname
                cmd_str = str(blk.get("command") or "")
                ttl_str = str(blk.get("title") or "")
                is_agent = (
                    ttl_str in ("agy", "omp", "claude", "codex")
                    or any(k in cmd_str for k in ("agy", "omp", "claude", "codex"))
                    or any(prog_str.endswith("/" + k) for k in ("agy", "omp", "claude", "codex"))
                )
                if is_agent or bool(tab_name):
                    candidate_blocks.append(
                        {
                            "blockId": str(blk["id"]),
                            "wtName": wt_key,
                            "tabName": tab_name,
                            "title": ttl_str,
                            "isAgent": is_agent,
                        }
                    )

    if not candidate_blocks:
        return ({}, [])

    def _inspect_block(meta: dict[str, Any]) -> tuple[str, str, dict[str, Any]] | None:
        bid = meta["blockId"]
        wt_key = meta["wtName"]
        tab_name = meta["tabName"]
        try:
            cap = subprocess.run(
                [tern_bin, "capture", bid],
                env=clean_env,
                capture_output=True,
                text=True,
                errors="ignore",
                timeout=1.2,
                check=False,
            )
            if cap.returncode != 0:
                return None
            tail = "\n".join(cap.stdout.splitlines()[-18:])
            has_busy_signal = (
                any(k in tail for k in ("esc to cancel", "alt+m to send", "Press up to edit queued"))
                or bool(re.search(r"[\u2801-\u28ff]", tail))
            )
            m = re.search(r"会话\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})", tail)
            if m:
                cid = m.group(1)
                has_idle_prompt = "? for shortcuts" in tail
                is_running = has_busy_signal or (not has_idle_prompt)
                return (
                    "conv",
                    cid,
                    {"blockId": bid, "running": is_running, "wtName": wt_key, "tabName": tab_name},
                )
            # 未提取到 Antigravity 会话 UUID，但属于有命名的工作标签页或其他 Agent 终端
            if meta["isAgent"] or tab_name:
                fb_label = tab_name or (meta["title"] if meta["title"] and meta["title"] != "agy" else f"终端窗格 #{bid[-4:]}")
                return (
                    "pane",
                    bid,
                    {
                        "blockId": bid,
                        "running": has_busy_signal,
                        "wtName": wt_key,
                        "tabName": tab_name,
                        "title": fb_label,
                    },
                )
            return None
        except Exception:
            return None

    pane_map: dict[str, dict[str, Any]] = {}
    extra_panes: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(_inspect_block, candidate_blocks):
            if res is None:
                continue
            kind_tag, key_id, info = res
            if kind_tag == "conv":
                if key_id not in pane_map or info["running"]:
                    pane_map[key_id] = info
            else:
                extra_panes.append(info)
    return (pane_map, extra_panes)


def _compute_maillite_conversations() -> list[dict[str, Any]]:
    now = time.time()
    valid_wts = set(STATION_BY_NAME.keys())
    pane_map, extra_panes = scan_live_tern_agy_panes()
    ls_addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    results: list[dict[str, Any]] = []
    seen_cids: set[str] = set()

    if ls_addr and csrf:
        try:
            req = urllib.request.Request(
                f"http://{ls_addr}/product.v1.ConversationService/ListConversations",
                data=b'{"pageSize":35,"includeArchived":false}',
                headers={
                    "Content-Type": "application/json",
                    "Connect-Protocol-Version": "1",
                    "x-antigravity-csrf-token": csrf,
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=1.2) as resp:
                payload = json.loads(resp.read().decode("utf-8", errors="replace"))
            for c in payload.get("conversations", []):
                cid = str(c.get("id", ""))
                if not cid:
                    continue
                pane_info = pane_map.get(cid)
                if cid in _CONV_WT_CACHE:
                    wt = _CONV_WT_CACHE[cid]
                    fb_title = ""
                else:
                    wt, fb_title = detect_conversation_worktree(cid)
                    if not wt and pane_info:
                        wt = pane_info["wtName"]
                    if wt:
                        _CONV_WT_CACHE[cid] = wt
                if wt not in valid_wts:
                    continue
                seen_cids.add(cid)
                ann = c.get("annotations", {}) or {}
                st = c.get("state", {}) or {}
                title = (ann.get("title") or st.get("summary") or fb_title or "未命名会话").strip()
                ls_running = str(st.get("runState", "")) == "RUN_STATE_RUNNING"
                if pane_info is not None:
                    is_running = bool(pane_info["running"]) or ls_running
                    block_id = pane_info["blockId"]
                    tab_name = pane_info.get("tabName", "")
                else:
                    is_running = ls_running or is_transcript_actively_running(cid)
                    block_id = ""
                    tab_name = ""
                results.append(
                    {
                        "id": cid,
                        "shortId": cid[:8],
                        "title": title,
                        "tabName": tab_name,
                        "wtName": wt,
                        "stationTitle": STATION_BY_NAME[wt]["title"],
                        "running": is_running,
                        "blockId": block_id,
                        "updateTime": str(st.get("updateTime", "")),
                    }
                )
        except Exception:
            pass

    # 补充在 Tern 存活但尚未出现在当前 LS 列表中的新会话，或无 LS 环境变量时的降级扫描
    for cid, pane_info in pane_map.items():
        if cid in seen_cids:
            continue
        wt, fb_title = detect_conversation_worktree(cid)
        wt = wt if wt in valid_wts else pane_info["wtName"]
        if wt in valid_wts:
            seen_cids.add(cid)
            tab_name = pane_info.get("tabName", "")
            results.append(
                {
                    "id": cid,
                    "shortId": cid[:8],
                    "title": fb_title or tab_name or f"会话 #{cid[:8]}",
                    "tabName": tab_name,
                    "wtName": wt,
                    "stationTitle": STATION_BY_NAME[wt]["title"],
                    "running": bool(pane_info["running"]),
                    "blockId": pane_info["blockId"],
                    "updateTime": "",
                }
            )

    # 补充未提取到会话 UUID 但正在工位打开的命名标签页 / 其他 CLI Agent 终端窗格
    used_bids = {r["blockId"] for r in results if r.get("blockId")}
    for ep in extra_panes:
        bid = ep["blockId"]
        wt = ep["wtName"]
        if bid in used_bids or wt not in valid_wts:
            continue
        used_bids.add(bid)
        results.append(
            {
                "id": f"tern-{bid}",
                "shortId": f"T{bid[-5:]}",
                "title": ep["title"],
                "tabName": ep.get("tabName", ""),
                "wtName": wt,
                "stationTitle": STATION_BY_NAME[wt]["title"],
                "running": bool(ep["running"]),
                "blockId": bid,
                "updateTime": "",
            }
        )

    if not results and BRAIN_DIR.is_dir():
        candidates: list[tuple[float, Path]] = []
        for child in BRAIN_DIR.iterdir():
            log_p = child / ".system_generated" / "logs" / "transcript.jsonl"
            if log_p.is_file():
                try:
                    candidates.append((log_p.stat().st_mtime, child))
                except Exception:
                    continue
        candidates.sort(key=lambda x: x[0], reverse=True)
        for _, child in candidates[:25]:
            cid = child.name
            wt, fb_title = detect_conversation_worktree(cid)
            if wt in valid_wts:
                results.append(
                    {
                        "id": cid,
                        "shortId": cid[:8],
                        "title": fb_title or f"会话 #{cid[:8]}",
                        "tabName": "",
                        "wtName": wt,
                        "stationTitle": STATION_BY_NAME[wt]["title"],
                        "running": is_transcript_actively_running(cid),
                        "blockId": "",
                        "updateTime": "",
                    }
                )

    # 正在运行优先 -> 在 Tern 打开着标签页的次之 -> 其余按近期顺序
    results.sort(key=lambda x: (0 if x["running"] else 1, 0 if x.get("blockId") else 1))
    with _CONV_REFRESH_LOCK:
        _CONV_LIST_CACHE["ts"] = time.time()
        _CONV_LIST_CACHE["data"] = results
    return results


def list_maillite_conversations() -> list[dict[str, Any]]:
    """
    SWR (Stale-While-Revalidate) 非阻塞会话列表读取：
    - 已有缓存时始终 0.0ms 瞬时返回，若超过 3.5s 自动在后台单飞刷新，彻底消除切换页面时的 500ms+ 子进程阻塞。
    """
    now = time.time()
    with _CONV_REFRESH_LOCK:
        cached_data = list(_CONV_LIST_CACHE["data"])
        age = now - float(_CONV_LIST_CACHE["ts"] or 0.0)
        is_refreshing = bool(_CONV_LIST_CACHE.get("refreshing"))
        if cached_data and age < 3.5:
            return cached_data
        if cached_data:
            if not is_refreshing:
                _CONV_LIST_CACHE["refreshing"] = True

                def _bg_refresh() -> None:
                    try:
                        _compute_maillite_conversations()
                    finally:
                        with _CONV_REFRESH_LOCK:
                            _CONV_LIST_CACHE["refreshing"] = False

                threading.Thread(target=_bg_refresh, daemon=True).start()
            return cached_data

    return _compute_maillite_conversations()


def describe_area_and_file(rel_path: str) -> tuple[str, str, str]:
    name = os.path.basename(rel_path)
    file_hints: dict[str, str] = {
        "App.tsx": "经典三栏工作台主入口",
        "main.tsx": "前端应用启动与路由挂载入口",
        "index.css": "全局主题色板与基础样式",
        "i18n.tsx": "中英双语界面文案字典",
        "Sidebar.tsx": "经典三栏 · 左侧邮箱与文件夹导航栏",
        "MessageList.tsx": "经典三栏 · 中间邮件列表",
        "MessageDetail.tsx": "经典三栏 · 右侧邮件阅读详情窗",
        "MailSandboxFrame.tsx": "原信 HTML 沙箱双缓冲防闪白组件",
        "CommandPalette.tsx": "⌘K 全局搜索与快捷命令面板",
        "SettingsModal.tsx": "设置中心主弹窗",
        "AccountModal.tsx": "添加/编辑邮箱账号弹窗",
        "UpdateModal.tsx": "检查新版本与一键升级弹窗",
        "DesktopSettingsCard.tsx": "桌面客户端专属设置卡片",
        "TelegramApp.tsx": "TeleMail (/tg) 聊天模式主界面",
        "TelegramChatList.tsx": "TeleMail · 左侧联系人会话列表",
        "TelegramChatTopBar.tsx": "TeleMail · 会话列表顶部搜索与筛选栏",
        "TelegramChatRows.tsx": "TeleMail · 会话列表行渲染组件",
        "TelegramPinnedStrip.tsx": "TeleMail · 顶部置顶会话横条",
        "TelegramBubbleStream.tsx": "TeleMail · 聊天气泡消息流主容器",
        "TelegramStreamHeader.tsx": "TeleMail · 聊天窗口顶部标题操作栏",
        "TelegramMessageBody.tsx": "TeleMail · 单条气泡邮件正文与附件渲染",
        "TelegramReplyDock.tsx": "TeleMail · 底部快速回信输入栏",
        "TelegramContactInspector.tsx": "TeleMail · 右侧联系人验证码与附件抽屉",
        "TelegramHTMLModal.tsx": "TeleMail · 查看完整原信弹窗",
        "NativeRichMailBody.tsx": "Shadow DOM 安全富文本直渲与暗色适配核心",
        "useTelegramShortcuts.ts": "TeleMail 键盘快捷键逻辑",
        "tgUtils.ts": "TeleMail 会话分组与辅助工具函数",
        "client.ts": "前端请求后端 API 接口封装",
        "worker.go": "单邮箱 IMAP 实时收信与重连工作协程",
        "worker_sync.go": "历史邮件分批倒序回填与新信分发逻辑",
        "manager.go": "多邮箱并发调度与排队管理器",
        "parser.go": "邮件正文解码、验证码提取与安全清洗",
        "server.go": "HTTP 服务路由、鉴权中间件与静态缓存头",
        "handlers.go": "后端基础健康检查与公共接口",
        "handlers_messages.go": "邮件查询、已读状态与原信渲染接口",
        "handlers_settings.go": "系统设置、通知测试与安全开关接口",
        "handlers_automation.go": "外部自动化接码 API 接口",
        "sqlite.go": "本地 SQLite 数据库读写与全文检索",
        "vault.go": "邮箱密码本地加密保险箱",
        "Makefile": "项目一键构建、热更新与统筹快捷命令",
        "AGENTS.md": "多工作树分工与 AI 协同开发规范",
        "TODO.md": "版本班车三栏任务统筹清单",
        "CHANGELOG.md": "中英双语正式版本更新日志",
        "release-cockpit.py": "新版本统筹可视化看板服务",
        "release-radar.sh": "命令行五工作树状态巡检与同步脚本",
        "bump-version.sh": "全仓版本号一键升级与校验脚本",
    }
    hint = file_hints.get(name, "")

    if rel_path.startswith("web/src/tg/"):
        return ("tg_ui", "TeleMail 聊天模式界面 (/tg)", hint or "TeleMail 聊天界面组件")
    if rel_path.startswith("web/"):
        return ("classic_ui", "经典三栏邮箱界面与公共前端", hint or "前端界面与交互代码")
    if rel_path.startswith("desktop/"):
        return ("desktop", "macOS / Windows 桌面客户端", hint or "桌面原生外壳、托盘与打包资产")
    if rel_path.startswith("mobile/"):
        return ("mobile", "iOS / Android 手机客户端", hint or "手机端界面与宿主配置")
    if rel_path.startswith("internal/mail/"):
        return ("imap", "邮箱收信、同步与验证码解析内核", hint or "IMAP 协议同步与邮件解析代码")
    if rel_path.startswith(("internal/server/", "internal/auth/", "internal/crypto/", "internal/app/")):
        return ("server_auth", "后端服务接口、登录鉴权与加密", hint or "后端 API 路由与安全守卫")
    if rel_path.startswith("internal/store/"):
        return ("store", "本地数据库存储与全文搜索", hint or "SQLite 存储与索引逻辑")
    if rel_path.startswith(("internal/notify/", "internal/translate/", "internal/updater/")):
        return ("full_ext", "推送通知、双语翻译与在线升级 (Full版)", hint or "Full 完整版扩展模块")
    if rel_path.startswith("cmd/"):
        return ("cli", "命令行启动入口", hint or "程序主入口与命令行参数")
    return ("tooling", "打包构建、发版工具与工程文档", hint or "工程配置、脚本或说明文档")


def probe_port(port_str: str) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", int(port_str)), timeout=0.12):
            return True
    except Exception:
        return False


def get_code_version() -> str:
    if not MAIN_GO_PATH.exists():
        return "v0.0.0"
    m = re.search(r'var\s+version\s*=\s*"([^"]+)"', MAIN_GO_PATH.read_text(encoding="utf-8", errors="replace"))
    return m.group(1) if m else "v0.0.0"


def get_tags() -> list[str]:
    out = run_git(["tag", "--list", "v*", "--sort=-version:refname"])
    return [line.strip() for line in out.splitlines() if line.strip()]


def next_semver(ver: str, bump: str) -> str:
    clean = ver.lstrip("v")
    parts = (clean.split(".") + ["0", "0", "0"])[:3]
    try:
        major, minor, patch = int(parts[0]), int(parts[1]), int(parts[2])
    except ValueError:
        return ver
    if bump == "major":
        return f"v{major + 1}.0.0"
    if bump == "minor":
        return f"v{major}.{minor + 1}.0"
    return f"v{major}.{minor}.{patch + 1}"


def translate_scope_label(raw_scope: str) -> str:
    if not raw_scope:
        return "通用模块"
    parts = [p.strip().lower() for p in raw_scope.split(",") if p.strip()]
    cn_parts = [SCOPE_CN_MAP.get(p, p) for p in parts[:2]]
    return " · ".join(cn_parts)


def is_mechanical_release_commit(subject: str) -> bool:
    s = subject.strip()
    return s.startswith("chore(release): bump version") or s.startswith("chore(formula): sync Homebrew")


def parse_commit_subject(subject: str) -> tuple[str, str, str]:
    m = COMMIT_RE.match(subject.strip())
    if not m:
        return ("other", "通用", subject.strip())
    ctype = m.group("type").lower()
    raw_scope = m.group("scope") or ""
    scope_cn = translate_scope_label(raw_scope)
    title = m.group("title").strip()
    if ctype == "feat":
        cat = "feat"
    elif ctype in ("fix", "sec", "security", "hotfix"):
        cat = "fix"
    elif ctype in ("perf", "refactor", "style", "ui"):
        cat = "perf"
    else:
        cat = "other"
    return (cat, scope_cn, title)


def parse_chinese_changelog(tag_or_unreleased: str) -> dict[str, list[dict[str, str]]]:
    res: dict[str, list[dict[str, str]]] = {"feat": [], "fix": []}
    if not CHANGELOG_PATH.exists():
        return res
    lines = CHANGELOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    target = f"## [{tag_or_unreleased}]"
    in_ver = False
    in_cn = False
    cur_bucket = "feat"

    for line in lines:
        if line.startswith(target):
            rest = line[len(target) :]
            if rest == "" or rest.startswith(" "):
                in_ver = True
                continue
        if not in_ver:
            continue
        if line.startswith("## ["):
            break
        if line.startswith("### "):
            if "🇨🇳" in line or "简体中文" in line or "中文" in line:
                in_cn = True
            elif "🌐" in line or "English" in line:
                in_cn = False
            continue
        if not in_cn:
            continue
        if line.startswith("#### "):
            if "修复" in line or "安全" in line or "🐛" in line:
                cur_bucket = "fix"
            else:
                cur_bucket = "feat"
            continue
        s = line.strip()
        if s.startswith("- "):
            body = s[2:].strip()
            m = re.match(r"^\*\*(.+?)\*\*[：:]\s*(.+)$", body)
            if m:
                res[cur_bucket].append({"headline": m.group(1).strip(), "detail": m.group(2).strip()})
            else:
                clean = re.sub(r"\*\*(.+?)\*\*", r"\1", body)
                res[cur_bucket].append({"headline": clean, "detail": ""})
    return res


def scan_worktree_dirty_files(wt_path: Path) -> list[dict[str, Any]]:
    porcelain = run_git(["status", "--porcelain", "-uall"], cwd=wt_path)
    if not porcelain.strip():
        return []
    numstat_map: dict[str, tuple[int, int]] = {}
    for nline in run_git(["diff", "HEAD", "--numstat"], cwd=wt_path).splitlines():
        parts = nline.split("\t")
        if len(parts) >= 3:
            a = 0 if parts[0] == "-" else int(parts[0] or 0)
            d = 0 if parts[1] == "-" else int(parts[1] or 0)
            numstat_map[parts[2]] = (a, d)

    files: list[dict[str, Any]] = []
    for sline in porcelain.splitlines():
        if len(sline) < 4:
            continue
        xy = sline[:2]
        raw_path = sline[3:].strip().strip('"')
        if " -> " in raw_path:
            raw_path = raw_path.split(" -> ", 1)[1].strip('"')
        st = "新增" if xy == "??" else ("删除" if "D" in xy else "修改")
        add_n, del_n = numstat_map.get(raw_path, (0, 0))
        if xy == "??" and not is_sensitive_path(raw_path):
            full_f = wt_path / raw_path
            if full_f.is_file() and full_f.stat().st_size < 256 * 1024:
                try:
                    add_n = len(full_f.read_text(encoding="utf-8", errors="ignore").splitlines())
                except Exception:
                    add_n = 0
        area_id, area_name, file_desc = describe_area_and_file(raw_path)
        files.append(
            {
                "path": raw_path,
                "status": st,
                "additions": add_n,
                "deletions": del_n,
                "areaId": area_id,
                "areaName": area_name,
                "desc": file_desc,
                "source": "未提交修改",
                "wtName": wt_path.name,
            }
        )
    return files


def list_worktrees(convs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = run_git(["worktree", "list", "--porcelain"])
    raw_blocks: list[dict[str, str]] = []
    cur: dict[str, str] = {}
    for line in out.splitlines():
        if not line.strip():
            if cur:
                raw_blocks.append(cur)
                cur = {}
            continue
        if line.startswith("worktree "):
            cur["path"] = line[len("worktree ") :].strip()
        elif line.startswith("HEAD "):
            cur["head"] = line[len("HEAD ") :].strip()[:7]
        elif line.startswith("branch refs/heads/"):
            cur["branch"] = line[len("branch refs/heads/") :].strip()
    if cur:
        raw_blocks.append(cur)

    convs_by_wt: dict[str, list[dict[str, Any]]] = {}
    for c in convs:
        convs_by_wt.setdefault(c["wtName"], []).append(c)

    def _probe_one_wt(item: dict[str, str]) -> dict[str, Any]:
        wt_path = Path(item["path"])
        branch = item.get("branch", "detached")
        dirty_files = scan_worktree_dirty_files(wt_path)
        modified = sum(1 for f in dirty_files if f["status"] != "新增")
        untracked = sum(1 for f in dirty_files if f["status"] == "新增")

        lr = run_git(["rev-list", "--left-right", "--count", "dev...HEAD"], cwd=wt_path).strip()
        behind, ahead = 0, 0
        if lr and "\t" in lr:
            b_s, a_s = lr.split("\t", 1)
            behind, ahead = int(b_s or 0), int(a_s or 0)

        meta = STATION_BY_BRANCH.get(
            branch,
            {
                "wtName": wt_path.name,
                "title": "扩展工作区",
                "aiLabel": f"扩展 AI ({wt_path.name})",
                "usage": "独立分支工作区",
                "ports": [],
                "order": 99,
            },
        )
        ports = [{"port": p, "label": lbl, "online": probe_port(p)} for p, lbl in meta["ports"]]
        wt_all_convs = convs_by_wt.get(wt_path.name, [])
        running_convs = [c for c in wt_all_convs if c.get("running")]
        wt_convs = wt_all_convs[:8]

        area_counts: dict[str, int] = {}
        for f in dirty_files:
            area_counts[f["areaName"]] = area_counts.get(f["areaName"], 0) + 1
        top_areas = [k for k, _ in sorted(area_counts.items(), key=lambda x: x[1], reverse=True)[:2]]

        if branch == "dev":
            if running_convs and dirty_files:
                state_level = "running"
                state_text = f"AI 运行中（{len(running_convs)} 个会话 · 已改 {len(dirty_files)} 个文件）"
                r_names = "、".join(f"「{c['title']}」(#{c['shortId']})" for c in running_convs[:2])
                plain_advice = f"会话 {r_names} 正在主线执行并修改「{'、'.join(top_areas)}」。点击下方绿色会话标签可直接切到对应窗口。"
            elif running_convs:
                state_level = "running"
                state_text = f"AI 正在运行中（{len(running_convs)} 个活跃会话）"
                r_names = "、".join(f"「{c['title']}」(#{c['shortId']})" for c in running_convs[:2])
                plain_advice = f"会话 {r_names} 正在主线分析/执行中（暂未改动文件）。"
            elif dirty_files:
                state_level = "warn"
                state_text = f"正在改代码（{len(dirty_files)} 个文件未保存）"
                plain_advice = f"正在修改「{'、'.join(top_areas)}」。注意：如果主线同时开了多个改功能的会话容易撞车，建议 UI 功能去 MailLite-ui 会话、修 Bug 去 mailbox-fix 会话。"
            else:
                state_level = "ok"
                state_text = "干净就绪（随时可发版）"
                plain_advice = "没有任何散落的半成品代码，随时可以合入已完工项并发布新版本。"
        else:
            if running_convs:
                state_level = "running"
                r_names = "、".join(f"「{c['title']}」(#{c['shortId']})" for c in running_convs[:2])
                if dirty_files:
                    state_text = f"AI 正在运行中（已改 {len(dirty_files)} 个文件）"
                    plain_advice = f"会话 {r_names} 正在此工位修改「{'、'.join(top_areas)}」（点击下方绿色会话标签可直接切到窗口查看）。"
                else:
                    state_text = f"AI 正在运行排查中（{len(running_convs)} 个会话执行中）"
                    plain_advice = f"会话 {r_names} 正在此工位阅读代码与分析排查（尚未落盘修改文件，点击下方绿色会话标签可直接切过去看进度）。"
            elif not dirty_files and ahead == 0 and behind == 0:
                state_level = "ok"
                state_text = "空闲待命（与主线一致）"
                plain_advice = f"完全干净。在上方登记任务并选「{meta['aiLabel']}」，点「派给 AI 执行」即可自动在此工位开会话执行。"
            elif not dirty_files and ahead == 0 and behind > 0:
                state_level = "info"
                state_text = f"空闲（比主线旧 {behind} 次更新）"
                plain_advice = "运行一次 make wt-sync 即可自动对齐到最新主线。"
            elif ahead > 0 and not dirty_files:
                state_level = "ready"
                state_text = f"已完成 {ahead} 项提交，等待合入主线"
                plain_advice = "本工位已改完提交，让主线统筹会话审核合入 dev 即可跟下一班车发布。"
            else:
                state_level = "busy"
                parts_txt = [f"{len(dirty_files)} 个文件正在修改"]
                if behind > 0:
                    parts_txt.append(f"比主线旧 {behind} 次更新")
                state_text = "独立开发中（" + "，".join(parts_txt) + "）"
                plain_advice = f"正在开发「{'、'.join(top_areas)}」。未合入主线前完全隔离，不影响主线发其他小版本。"

        return {
            "name": wt_path.name,
            "path": str(wt_path),
            "branch": branch,
            "title": meta["title"],
            "aiLabel": meta["aiLabel"],
            "usage": meta["usage"],
            "order": meta["order"],
            "modified": modified,
            "untracked": untracked,
            "dirtyTotal": len(dirty_files),
            "dirtyFiles": dirty_files,
            "ahead": ahead,
            "behind": behind,
            "ports": ports,
            "conversations": wt_convs,
            "stateLevel": state_level,
            "stateText": state_text,
            "plainAdvice": plain_advice,
        }

    results = list(_GIT_POOL.map(_probe_one_wt, raw_blocks)) if raw_blocks else []
    results.sort(key=lambda x: x["order"])
    return results


# ================= TODO.md 结构化解析与增删改移撤回引擎 =================
# 语法约定（100% 纯文本兼容，人和 AI 直接打开 TODO.md 也一目了然）：
# - [ ] [Bug] [@mailbox-fix] [会话:fe6a48a4] [图:img-20261207-174800-a1b2c3.png] 任务正文描述

def sanitize_image_names(raw_imgs: Any) -> list[str]:
    if not isinstance(raw_imgs, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for x in raw_imgs:
        name = str(x or "").strip()
        if SAFE_IMG_NAME_RE.fullmatch(name) and name not in seen:
            seen.add(name)
            out.append(name)
    return out


def save_uploaded_image(data_url: str) -> dict[str, Any]:
    """校验二进制图片魔数并安全落盘至 private_cockpit_media/（被 .gitignore 自动忽略，零 Git 污染）"""
    m = re.match(r"^data:image/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$", data_url.strip(), re.IGNORECASE)
    if not m:
        return {"ok": False, "error": "仅支持 PNG / JPG / WebP / GIF 格式图片"}
    try:
        raw = base64.b64decode(m.group(2), validate=False)
    except Exception:
        return {"ok": False, "error": "图片 Base64 解码失败"}

    if len(raw) < 16:
        return {"ok": False, "error": "图片内容为空或已损坏"}
    if len(raw) > 15 * 1024 * 1024:
        return {"ok": False, "error": "单张图片不能超过 15 MB"}

    # 二进制魔数硬校验（禁止伪造扩展名或混入 HTML/SVG）
    ext = ""
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        ext = "png"
    elif raw.startswith(b"\xff\xd8\xff"):
        ext = "jpg"
    elif raw.startswith((b"GIF87a", b"GIF89a")):
        ext = "gif"
    elif len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        ext = "webp"
    else:
        return {"ok": False, "error": "未通过图片文件头校验，请粘贴标准截图"}

    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    fname = f"img-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}.{ext}"
    (MEDIA_DIR / fname).write_bytes(raw)
    return {"ok": True, "name": fname, "url": f"/api/media/{fname}"}


def split_session_tokens(raw_note: Any) -> list[str]:
    """将单条或多条以 '|'（或纯空格/逗号分隔的多个 8 位短会话 ID，如 '4d201642 f3b41e4d'）解析为去重保序列表"""
    items: list[str] = []
    if isinstance(raw_note, list):
        candidates = [str(x or "") for x in raw_note]
    else:
        candidates = str(raw_note or "").split("|")
    seen: set[str] = set()
    for part in candidates:
        clean = part.strip().replace("[", "(").replace("]", ")").replace("\n", " ")
        if not clean:
            continue
        # 若用户手输了空格/逗号分隔的多个纯会话短号（如 "4d201642 f3b41e4d"），自动拆分为独立会话项
        sub_parts = [p.strip() for p in re.split(r"[\s,，、;；]+", clean) if p.strip()]
        if len(sub_parts) >= 2 and all(re.fullmatch(r"#?(?:[0-9a-fA-F]{8}|T[0-9]{5}|Tern#[0-9]+)", sp) for sp in sub_parts):
            for sp in sub_parts:
                if sp not in seen:
                    seen.add(sp)
                    items.append(sp)
        elif clean not in seen:
            seen.add(clean)
            items.append(clean)
    return items


def parse_todo_line_body(raw_body: str) -> dict[str, Any]:
    rest = raw_body.strip()
    kind = "feat"
    assignee = ""
    sessions: list[str] = []
    images: list[str] = []

    # 循环剥离头部方括号元数据标签（支持 [会话:A | B] 或多个连续 [会话:A] [会话:B]）
    while True:
        m = re.match(r"^\[([^\[\]]+)\]\s*(.*)$", rest)
        if not m:
            break
        token, tail = m.group(1).strip(), m.group(2).strip()
        low = token.lower()
        if low in ("bug", "修复", "问题"):
            kind = "fix"
            rest = tail
        elif low in ("功能", "新功能", "优化", "feat"):
            kind = "feat"
            rest = tail
        elif token.startswith("@"):
            assignee = token[1:].strip()
            rest = tail
        elif token.startswith(("会话:", "会话：", "AI:", "AI：", "交给:", "交给：")):
            raw_s = re.sub(r"^(会话|AI|交给)[:：]\s*", "", token).strip()
            for st_tok in split_session_tokens(raw_s):
                if st_tok not in sessions:
                    sessions.append(st_tok)
            rest = tail
        elif token.startswith(("图:", "图：", "img:", "IMG:")):
            raw_list = re.sub(r"^(图|img|IMG)[:：]\s*", "", token).split(",")
            for item_name in sanitize_image_names(raw_list):
                if item_name not in images:
                    images.append(item_name)
            rest = tail
        else:
            break

    return {
        "kind": kind,
        "assignee": assignee,
        "sessions": sessions,
        "sessionNote": " | ".join(sessions),
        "images": images,
        "text": rest or raw_body.strip(),
    }


def format_todo_line(
    done: bool,
    kind: str,
    assignee: str,
    session_note: Any,
    text: str,
    images: list[str] | None = None,
) -> str:
    mark = "x" if done else " "
    tags: list[str] = []
    tags.append("[Bug]" if kind == "fix" else "[功能]")
    clean_assignee = assignee.strip().lstrip("@")
    if clean_assignee and clean_assignee in STATION_BY_NAME:
        tags.append(f"[@{clean_assignee}]")
    clean_sessions = split_session_tokens(session_note)
    if clean_sessions:
        tags.append(f"[会话:{' | '.join(clean_sessions)}]")
    clean_imgs = sanitize_image_names(images or [])
    if clean_imgs:
        tags.append(f"[图:{','.join(clean_imgs)}]")
    clean_text = text.strip().replace("\n", " ")
    if not clean_text and clean_imgs:
        clean_text = "截图反馈的问题" if kind == "fix" else "附图功能需求"
    return f"- [{mark}] {' '.join(tags)} {clean_text}"


def parse_todo() -> list[dict[str, Any]]:
    if not TODO_PATH.exists():
        return []
    text = TODO_PATH.read_text(encoding="utf-8", errors="replace")
    baskets: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for idx, line in enumerate(text.splitlines()):
        if line.startswith("## "):
            title = line[3:].strip()
            key = "next"
            if "在途" in title or "孵化" in title or "Flight" in title:
                key = "inflight"
            elif "暂存" in title or "Inbox" in title or "Backlog" in title:
                key = "inbox"
            current = {"key": key, "title": title, "items": []}
            baskets.append(current)
            continue
        if current is not None:
            m = re.match(r"^(\s*-\s*\[)([ xX])(\]\s*)(.+)$", line)
            if m:
                parsed = parse_todo_line_body(m.group(4))
                assignee = parsed["assignee"]
                st_meta = STATION_BY_NAME.get(assignee)
                current["items"].append(
                    {
                        "lineIndex": idx,
                        "basket": current["key"],
                        "done": m.group(2).lower() == "x",
                        "kind": parsed["kind"],
                        "assignee": assignee,
                        "assigneeLabel": st_meta["aiLabel"] if st_meta else (assignee or "未指派工位"),
                        "sessions": parsed["sessions"],
                        "sessionNote": parsed["sessionNote"],
                        "images": parsed["images"],
                        "text": parsed["text"],
                        "rawLine": line,
                    }
                )
    return baskets


def _find_basket_insert_pos(lines: list[str], basket_key: str) -> int:
    target_idx = -1
    insert_at = len(lines)
    for i, line in enumerate(lines):
        if line.startswith("## "):
            title = line[3:].strip()
            key = "next"
            if "在途" in title or "孵化" in title or "Flight" in title:
                key = "inflight"
            elif "暂存" in title or "Inbox" in title or "Backlog" in title:
                key = "inbox"
            if target_idx != -1:
                insert_at = i
                break
            if key == basket_key:
                target_idx = i
    if target_idx == -1:
        return -1
    last_item = target_idx + 1
    for j in range(target_idx + 1, insert_at):
        if lines[j].strip().startswith("- ["):
            last_item = j + 1
        elif lines[j].startswith("> ") and last_item == target_idx + 1:
            last_item = j + 1
    return last_item


def toggle_todo_item(line_index: int) -> bool:
    if not TODO_PATH.exists():
        return False
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    if line_index < 0 or line_index >= len(lines):
        return False
    m = re.match(r"^(\s*-\s*\[)([ xX])(\]\s*.+)$", lines[line_index])
    if not m:
        return False
    new_mark = " " if m.group(2).lower() == "x" else "x"
    lines[line_index] = f"{m.group(1)}{new_mark}{m.group(3)}"
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return True


def make_clean_tab_title(kind: str, raw_text: str) -> str:
    """从任务描述中剥离截图路径、URL 与口水前缀，提炼 18 字以内适合 Tern 侧栏展示的清爽标签页名称"""
    s = str(raw_text or "").strip()
    # 将 GitHub Issue/PR 链接浓缩为 Issue#N，并剥离其他 URL
    s = re.sub(r"https?://github\.com/[^/\s]+/[^/\s]+/(?:issues|pull)/([0-9]+)\S*", r"Issue#\1 ", s)
    s = re.sub(r"https?://\S+", "", s)
    # 剥离本地图片/文件路径（兼容 macOS 截屏带空格时间戳，如 /Users/.../截屏2026-12-07 17.45.27.png）
    s = re.sub(
        r"(?:/Users/|~/)\S*(?:\s+[0-9]{2}[.:][0-9]{2}[.:][0-9]{2})?\.(?:png|jpg|jpeg|webp|gif|pdf|eml|md|go|ts|tsx)\b",
        "",
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(r"(?:/Users/|~/)\S+", "", s)
    # 若是从『[标签名] 会话标题』补记进来的，去掉冗余重复外壳
    s = re.sub(r"^\[([^\[\]]+)\]\s*", r"\1 ", s).strip()
    # 精简口水前缀
    s = re.sub(r"^(?:请帮我|帮我|麻烦|需要)\s*", "", s)
    s = re.sub(r"^(修复|优化|解决|排查|调整|处理)一下", r"\1", s)
    s = re.sub(r"\s+", " ", s).strip(" ，,。；;：:·-")

    if not s:
        return "截图问题修复" if kind == "fix" else "附图新功能"

    if len(s) > 18:
        # 中文报 Bug 常见『前置操作，但是核心报错现象』句式，保留前半背景 + 后半核心故障
        split_m = re.split(r"(?:，|,|\s)+(?:但是|但|结果|却|导致)\s*", s, maxsplit=1)
        if len(split_m) == 2 and split_m[0] and split_m[1]:
            head_part = re.sub(r"本地的|的", "", split_m[0]).strip()[:6]
            tail_part = split_m[1].strip()[:11]
            s = f"{head_part}·{tail_part}"
        else:
            s = s[:18].rstrip(" ，,。；;：:·-")
    return s


def rename_tern_tab_by_block(
    block_id: str,
    tab_title: str,
    session_hint: str = "",
    only_if_unnamed: bool = False,
) -> bool:
    """精准重命名 block 所在的 Tern 标签页（使用 SESSION/BLOCK 限定，绝不误改仓库分组名）"""
    bid = str(block_id or "").strip()
    clean_title = str(tab_title or "").strip()
    if not re.fullmatch(r"[0-9]+", bid) or not clean_title:
        return False
    tern_bin = _find_tern_bin()
    if not tern_bin:
        return False
    clean_env = _clean_user_env()

    real_session = session_hint.strip()
    cur_tab_name = ""
    found_block = False
    try:
        ls_proc = subprocess.run(
            [tern_bin, "ls", "--json"],
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=2.5,
            check=False,
        )
        if ls_proc.returncode == 0:
            ls_data = json.loads(ls_proc.stdout)
            for sess in ls_data.get("sessions", []):
                for tab in sess.get("tabs", []):
                    if any(str(b.get("id")) == bid for b in tab.get("blocks", [])):
                        found_block = True
                        real_session = str(sess.get("name") or real_session)
                        cur_tab_name = str(tab.get("name") or "").strip()
                        break
                if found_block:
                    break
    except Exception:
        pass

    if only_if_unnamed and cur_tab_name and cur_tab_name.lower() != "agy":
        return False

    target_spec = f"{real_session}/{bid}" if real_session else bid
    proc = subprocess.run(
        [tern_bin, "rename", target_spec, clean_title],
        env=clean_env,
        capture_output=True,
        timeout=3.0,
        check=False,
    )
    if proc.returncode != 0 and real_session:
        proc = subprocess.run(
            [tern_bin, "rename", bid, clean_title],
            env=clean_env,
            capture_output=True,
            timeout=3.0,
            check=False,
        )
    _CONV_LIST_CACHE["ts"] = 0.0
    return proc.returncode == 0


def _extract_tern_bids_from_note(note: Any) -> list[str]:
    joined = " | ".join(split_session_tokens(note))
    out: list[str] = []
    for bid in re.findall(r"Tern#([0-9]+)", joined):
        if bid not in out:
            out.append(bid)
    return out


def add_todo_item(
    basket_key: str,
    text: str,
    kind: str,
    assignee: str,
    session_note: Any,
    images: list[str] | None = None,
) -> int:
    clean_imgs = sanitize_image_names(images or [])
    if (not text.strip() and not clean_imgs) or not TODO_PATH.exists():
        return -1
    if not assignee:
        assignee = "mailbox-fix" if kind == "fix" else "MailLite-ui"
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    pos = _find_basket_insert_pos(lines, basket_key)
    if pos < 0:
        return -1
    lines.insert(pos, format_todo_line(False, kind, assignee, session_note, text, clean_imgs))
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    bids = _extract_tern_bids_from_note(session_note)
    if bids:
        tab_title = make_clean_tab_title(kind, text)
        for bid in bids:
            threading.Thread(
                target=rename_tern_tab_by_block,
                args=(bid, tab_title, assignee, True),
                daemon=True,
            ).start()
    return pos


def update_todo_item(
    line_index: int,
    text: str,
    kind: str,
    assignee: str,
    session_note: Any,
    images: list[str] | None = None,
) -> bool:
    clean_imgs = sanitize_image_names(images or [])
    if (not text.strip() and not clean_imgs) or not TODO_PATH.exists():
        return False
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    if line_index < 0 or line_index >= len(lines):
        return False
    m = re.match(r"^(\s*-\s*\[)([ xX])(\]\s*)(.+)$", lines[line_index])
    if not m:
        return False
    done = m.group(2).lower() == "x"
    old_parsed = parse_todo_line_body(m.group(4))
    if images is None:
        clean_imgs = old_parsed["images"]
    lines[line_index] = format_todo_line(done, kind, assignee, session_note, text, clean_imgs)
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")

    bids = _extract_tern_bids_from_note(session_note)
    if bids:
        tab_title = make_clean_tab_title(kind, text)
        title_changed = text.strip() != old_parsed["text"].strip()
        old_bids = _extract_tern_bids_from_note(old_parsed.get("sessions", []))
        # 若只绑了单个派发窗格且用户修改了标题，同步更新其标签名；多会话绑定时仅对未命名的 agy 标签页自动补名，避免把多个不同标签改成重名
        force_rename = title_changed and len(bids) == 1 and len(old_bids) == 1 and bids[0] == old_bids[0]
        for bid in bids:
            threading.Thread(
                target=rename_tern_tab_by_block,
                args=(bid, tab_title, assignee, not force_rename),
                daemon=True,
            ).start()
    return True


def delete_todo_item(line_index: int) -> dict[str, Any]:
    if not TODO_PATH.exists():
        return {"ok": False}
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    if line_index < 0 or line_index >= len(lines):
        return {"ok": False}
    if not re.match(r"^\s*-\s*\[[ xX]\]\s*", lines[line_index]):
        return {"ok": False}
    removed_line = lines.pop(line_index)
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    parsed = parse_todo_line_body(re.sub(r"^\s*-\s*\[[ xX]\]\s*", "", removed_line))
    with _UNDO_LOCK:
        _UNDO_STACK.append({"entries": [(line_index, removed_line)], "summary": parsed["text"]})
        if len(_UNDO_STACK) > 25:
            _UNDO_STACK.pop(0)
    return {"ok": True, "deletedText": parsed["text"], "canUndo": True}


def clear_completed_todos(kind_filter: str) -> dict[str, Any]:
    """清理本版已打勾完成的条目（支持一键整批撤销恢复）"""
    if not TODO_PATH.exists():
        return {"ok": False, "count": 0}
    baskets = parse_todo()
    next_b = next((b for b in baskets if b["key"] == "next"), None)
    if not next_b:
        return {"ok": False, "count": 0}
    targets = [
        it["lineIndex"]
        for it in next_b["items"]
        if it["done"] and (kind_filter == "all" or it["kind"] == kind_filter)
    ]
    if not targets:
        return {"ok": True, "count": 0}

    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    removed_entries: list[tuple[int, str]] = []
    for idx in sorted(targets, reverse=True):
        removed_entries.append((idx, lines.pop(idx)))
    removed_entries.reverse()
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    with _UNDO_LOCK:
        _UNDO_STACK.append({"entries": removed_entries, "summary": f"{len(removed_entries)} 条已完成记录"})
    return {"ok": True, "count": len(removed_entries), "canUndo": True}


def undo_last_delete() -> dict[str, Any]:
    if not TODO_PATH.exists():
        return {"ok": False}
    with _UNDO_LOCK:
        if not _UNDO_STACK:
            return {"ok": False}
        record = _UNDO_STACK.pop()
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    for idx, raw_line in record["entries"]:
        pos = max(0, min(idx, len(lines)))
        lines.insert(pos, raw_line)
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {"ok": True, "restored": record["summary"]}


def move_todo_item(line_index: int, target_basket: str) -> bool:
    if not TODO_PATH.exists():
        return False
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    if line_index < 0 or line_index >= len(lines):
        return False
    if not re.match(r"^\s*-\s*\[[ xX]\]\s*", lines[line_index]):
        return False
    moving_line = lines.pop(line_index)
    pos = _find_basket_insert_pos(lines, target_basket)
    if pos < 0:
        return False
    lines.insert(pos, moving_line)
    TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return True


def _clean_user_env() -> dict[str, str]:
    """剥离父会话的 ANTIGRAVITY_* 与 TERN_PANE 变量，确保新拉起的 agy 成为完全独立的顶层会话"""
    env = {}
    for k, v in os.environ.items():
        if k.startswith("ANTIGRAVITY_") or k in ("TERN_PANE", "TERN_WINDOW_KEY"):
            continue
        env[k] = v
    return env


def _find_tern_bin() -> str:
    app_bin = "/Applications/Tern.app/Contents/MacOS/tern"
    if os.path.isfile(app_bin) and os.access(app_bin, os.X_OK):
        return app_bin
    return shutil.which("tern") or ""


def build_dispatch_prompt_text(
    kind: str,
    st: dict[str, Any],
    title: str,
    session_note: str,
    images: list[str] | None = None,
) -> str:
    ports_str = " / ".join(f"{p[0]}({p[1]})" for p in st.get("ports", []))
    type_cn = "Bug 修复" if kind == "fix" else "新功能 / 体验优化"
    ref_hint = ""
    if session_note and not session_note.startswith("已派发"):
        ref_hint = f"\n- 关联背景备注：{session_note}"
    clean_imgs = sanitize_image_names(images or [])
    img_block = ""
    if clean_imgs:
        img_lines = [f"  {idx + 1}. {MEDIA_DIR / nm}" for idx, nm in enumerate(clean_imgs)]
        img_block = "\n- 附带参考截图（请务必在开工第一步调用 read_file 查看以下截图还原现场）：\n" + "\n".join(img_lines)
    return "\n".join(
        [
            f"已从 MailLite 发版统筹看板自动派发此项{type_cn}任务，请直接开始分析并执行：",
            f"- 任务目标：{title}",
            f"- 指定工位目录：{st['path']}（常驻分支 {st['branch']}" + (f"，专属端口 {ports_str}" if ports_str else "") + f"）{ref_hint}{img_block}",
            "- 执行与闭环要求：",
            f"  1. 先确认当前工作区为 {st['path']} 且分支为 {st['branch']}（严禁跨分支混改或覆盖 18888 生产服务）。",
            "  2. 完成修改、必要验证及本工位专属预览热更新。",
            f"  3. 完成后将主仓库 {TODO_PATH} 中对应本条任务更新为 [x]。",
            (
                "  4. 主线测试通过后执行 make reload 平滑热更新本机常驻服务。"
                if st["branch"] == "dev"
                else f"  4. 在 {st['branch']} 分支 git commit 提交，并按 AGENTS.md 规范移交主线 dev 会话审核合入。"
            ),
        ]
    )


def focus_tern_pane(block_id: str) -> dict[str, Any]:
    if not re.fullmatch(r"[0-9]+", str(block_id).strip()):
        return {"ok": False, "error": "无效的窗格编号"}
    tern_bin = _find_tern_bin()
    if not tern_bin:
        return {"ok": False, "error": "未找到 Tern 客户端"}
    clean_env = _clean_user_env()
    proc = subprocess.run(
        [tern_bin, "focus", str(block_id).strip()],
        env=clean_env,
        capture_output=True,
        text=True,
        timeout=4.0,
        check=False,
    )
    if proc.returncode != 0:
        return {"ok": False, "error": "该会话标签页可能已关闭"}
    subprocess.run(
        ["osascript", "-e", 'tell application "Tern" to activate'],
        capture_output=True,
        timeout=3.0,
        check=False,
    )
    return {"ok": True}


def mount_cockpit_in_tern(mode: str = "beside", port: int = DEFAULT_PORT) -> dict[str, Any]:
    """
    将本看板作为原生 Browser Block 挂载进 Tern 客户端（自动复用已有看板块，零重复创建）：
    - mode="beside": 停靠在当前终端窗格右侧分屏（同屏侧栏，边聊边看）
    - mode="tab":    独立常驻「发版工作台」标签页（宽屏全览）
    - mode="pip":    悬浮在终端右上角的画中画小窗（PiP 盯盘）
    """
    if mode not in ("beside", "tab", "pip"):
        mode = "beside"
    tern_bin = _find_tern_bin()
    if not tern_bin:
        return {"ok": False, "error": "本机未找到 Tern 客户端"}
    clean_env = _clean_user_env()
    target_url = f"http://127.0.0.1:{port}/"

    # 1. 查询现有浏览器块与会话树，避免重复开多个看板块，并定位当前活跃终端块
    cockpit_bid = ""
    try:
        b_proc = subprocess.run(
            [tern_bin, "browser", json.dumps({"op": "blocks"})],
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if b_proc.returncode == 0:
            b_data = json.loads(b_proc.stdout)
            for b in (b_data.get("ok") or {}).get("blocks", []):
                u = str(b.get("url") or "")
                if f"127.0.0.1:{port}" in u or f"localhost:{port}" in u or f"[::1]:{port}" in u:
                    cockpit_bid = str(b.get("block") or "")
                    break
    except Exception:
        cockpit_bid = ""

    active_term_bid = ""
    alone_in_tab = False
    try:
        ls_proc = subprocess.run(
            [tern_bin, "ls", "--json"],
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if ls_proc.returncode == 0:
            ls_data = json.loads(ls_proc.stdout)
            sessions = ls_data.get("sessions", [])
            shown_sess = next((s for s in sessions if s.get("shown")), None)
            if not shown_sess:
                shown_sess = next((s for s in sessions if s.get("name") == "mailbox"), sessions[0] if sessions else None)

            if cockpit_bid:
                for s in sessions:
                    for t in s.get("tabs", []):
                        blks = t.get("blocks", [])
                        if any(str(x.get("id")) == cockpit_bid for x in blks):
                            other_real = [
                                x for x in blks
                                if str(x.get("id")) != cockpit_bid and str(x.get("program") or "") != "tern.canvas"
                            ]
                            alone_in_tab = len(other_real) == 0

            if shown_sess:
                # 优先取当前正在显示的 tab 中的真实终端块；若当前 tab 就是看板独占页，回退取同会话其他 tab 的终端块
                tabs = shown_sess.get("tabs", [])
                ordered_tabs = sorted(tabs, key=lambda t: (0 if t.get("shown") else 1))
                for t in ordered_tabs:
                    for x in t.get("blocks", []):
                        xid = str(x.get("id") or "")
                        prog = str(x.get("program") or "")
                        if xid and xid != cockpit_bid and prog and prog != "tern.canvas" and x.get("live", True):
                            active_term_bid = xid
                            if x.get("focused"):
                                break
                    if active_term_bid:
                        break
    except Exception:
        pass

    owner_target = active_term_bid or "@focused"

    # 2. 若尚无看板浏览器块，先原生创建并 release 解除受控态
    if not cockpit_bid:
        open_payload: dict[str, Any] = {"op": "open", "owner": owner_target, "url": target_url}
        if mode in ("beside", "tab"):
            open_payload["how"] = "beside"
        o_proc = subprocess.run(
            [tern_bin, "browser", json.dumps(open_payload)],
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=5.0,
            check=False,
        )
        if o_proc.returncode != 0:
            return {"ok": False, "error": f"Tern 浏览器块创建失败: {o_proc.stdout.strip() or o_proc.stderr.strip()}"}
        try:
            o_res = json.loads(o_proc.stdout)
            if "error" in o_res:
                return {"ok": False, "error": str((o_res["error"] or {}).get("message") or "创建浏览器块失败")}
            cockpit_bid = str((o_res.get("ok") or {}).get("block") or "")
        except Exception:
            cockpit_bid = ""
        if not cockpit_bid:
            return {"ok": False, "error": "未能获取新建 Tern 浏览器块编号"}

        subprocess.run(
            [tern_bin, "browser", json.dumps({"op": "release", "block": int(cockpit_bid)})],
            env=clean_env,
            capture_output=True,
            timeout=3.0,
            check=False,
        )
        if mode == "tab":
            subprocess.run([tern_bin, "move", cockpit_bid, "new-tab"], env=clean_env, capture_output=True, timeout=3.0, check=False)
            subprocess.run([tern_bin, "rename", cockpit_bid, "发版工作台"], env=clean_env, capture_output=True, timeout=3.0, check=False)
            subprocess.run([tern_bin, "focus", cockpit_bid], env=clean_env, capture_output=True, timeout=3.0, check=False)
    else:
        # 3. 复用已有看板块，按所选形态平滑切换停靠位置
        if mode == "tab":
            subprocess.run([tern_bin, "dock", cockpit_bid], env=clean_env, capture_output=True, timeout=2.0, check=False)
            if not alone_in_tab:
                subprocess.run([tern_bin, "move", cockpit_bid, "new-tab"], env=clean_env, capture_output=True, timeout=3.0, check=False)
            subprocess.run([tern_bin, "rename", cockpit_bid, "发版工作台"], env=clean_env, capture_output=True, timeout=3.0, check=False)
            subprocess.run([tern_bin, "focus", cockpit_bid], env=clean_env, capture_output=True, timeout=3.0, check=False)
        elif mode == "beside":
            if active_term_bid and active_term_bid != cockpit_bid:
                subprocess.run([tern_bin, "dock", cockpit_bid], env=clean_env, capture_output=True, timeout=2.0, check=False)
                subprocess.run([tern_bin, "focus", active_term_bid], env=clean_env, capture_output=True, timeout=2.5, check=False)
                subprocess.run([tern_bin, "move", cockpit_bid, "right-of", active_term_bid], env=clean_env, capture_output=True, timeout=3.0, check=False)
            subprocess.run([tern_bin, "focus", cockpit_bid], env=clean_env, capture_output=True, timeout=3.0, check=False)
        elif mode == "pip":
            if active_term_bid and active_term_bid != cockpit_bid:
                subprocess.run([tern_bin, "focus", active_term_bid], env=clean_env, capture_output=True, timeout=2.5, check=False)
                subprocess.run([tern_bin, "pip", cockpit_bid, "--over", active_term_bid, "--corner", "tr"], env=clean_env, capture_output=True, timeout=3.0, check=False)
            else:
                subprocess.run([tern_bin, "pip", cockpit_bid, "--corner", "tr"], env=clean_env, capture_output=True, timeout=3.0, check=False)

    subprocess.run(
        ["osascript", "-e", 'tell application "Tern" to activate'],
        capture_output=True,
        timeout=3.0,
        check=False,
    )
    mode_cn = {"beside": "右侧同屏分屏侧栏", "tab": "独立常驻「发版工作台」标签页", "pip": "右上角悬浮画中画小窗"}[mode]
    return {"ok": True, "mode": mode, "blockId": cockpit_bid, "message": f"已将发版工作台挂载到 Tern：{mode_cn}"}


def dispatch_todo_to_ai(line_index: int, focus_now: bool = False) -> dict[str, Any]:
    """
    在对应工位的 Tern 会话组中自动新建交互式 agy 会话标签页，直接发送任务 Prompt 开始执行，
    并将新窗格标识回写至 TODO.md 供随时一键跳转查看。
    """
    if not TODO_PATH.exists():
        return {"ok": False, "error": "未找到 TODO.md"}
    lines = TODO_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    if line_index < 0 or line_index >= len(lines):
        return {"ok": False, "error": "任务行号已变化，请刷新页面重试"}
    m = re.match(r"^(\s*-\s*\[)([ xX])(\]\s*)(.+)$", lines[line_index])
    if not m:
        return {"ok": False, "error": "所选行不是有效待办项"}

    done = m.group(2).lower() == "x"
    parsed = parse_todo_line_body(m.group(4))
    kind = parsed["kind"]
    assignee = parsed["assignee"] or ("mailbox-fix" if kind == "fix" else "MailLite-ui")
    st = STATION_BY_NAME.get(assignee, STATIONS[0])
    wt_path = st["path"]
    if not os.path.isdir(wt_path):
        return {"ok": False, "error": f"工位目录不存在: {wt_path}"}

    prompt = build_dispatch_prompt_text(
        kind, st, parsed["text"], parsed["sessionNote"], parsed.get("images")
    )
    clean_env = _clean_user_env()
    tern_bin = _find_tern_bin()

    shell_boot = (
        'source "$HOME/.zshrc" >/dev/null 2>&1 || true; '
        'export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"; '
        'exec agy -i "$1"'
    )

    if tern_bin:
        # 检查 Tern 中是否已有同名工位仓库分组 Session（忽略大小写匹配已有分组真实名称，避免重复建组）
        existing_sess_name = ""
        ls_proc = subprocess.run(
            [tern_bin, "ls", "--json"],
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if ls_proc.returncode == 0:
            try:
                ls_data = json.loads(ls_proc.stdout)
                target_low = st["wtName"].lower()
                for s in ls_data.get("sessions", []):
                    sname = str(s.get("name") or "")
                    if sname.lower() == target_low:
                        existing_sess_name = sname
                        break
            except Exception:
                existing_sess_name = ""

        target_sess_name = existing_sess_name or st["wtName"]
        if existing_sess_name:
            cmd = [
                tern_bin, "new", "tab", target_sess_name, "--json", "--cwd", wt_path, "--keep-open",
                "--", "/bin/zsh", "-c", shell_boot, "agy-dispatch", prompt,
            ]
        else:
            cmd = [
                tern_bin, "new", "session", target_sess_name, "--json", "--cwd", wt_path, "--keep-open",
                "--", "/bin/zsh", "-c", shell_boot, "agy-dispatch", prompt,
            ]

        launch = subprocess.run(cmd, env=clean_env, capture_output=True, text=True, timeout=6.0, check=False)
        if launch.returncode == 0:
            block_id = ""
            try:
                out_json = json.loads(launch.stdout.strip())
                block_id = str(out_json.get("block", ""))
            except Exception:
                block_id = ""

            tab_title = make_clean_tab_title(kind, parsed["text"])
            if block_id:
                rename_tern_tab_by_block(block_id, tab_title, target_sess_name, only_if_unnamed=False)
                # 新开仓库分组或挂载辅助轨插件（project-groups / prompt-rail）可能在启动后 100~300ms 重排标签页，延迟二次确认确保标签页名 100% 生效
                timer = threading.Timer(
                    0.65,
                    rename_tern_tab_by_block,
                    args=(block_id, tab_title, target_sess_name, False),
                )
                timer.daemon = True
                timer.start()
                if focus_now:
                    focus_tern_pane(block_id)

            added_token = f"{tab_title}·Tern#{block_id}" if block_id else f"已派发@{time.strftime('%H:%M')}"
            merged_sessions = list(parsed.get("sessions") or [])
            if added_token not in merged_sessions:
                merged_sessions.append(added_token)
            lines[line_index] = format_todo_line(
                done, kind, assignee, merged_sessions, parsed["text"], parsed.get("images")
            )
            TODO_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
            _CONV_LIST_CACHE["ts"] = 0.0
            return {
                "ok": True,
                "launcher": "Tern",
                "station": st["aiLabel"],
                "wtName": st["wtName"],
                "blockId": block_id,
                "tabTitle": tab_title,
            }

    return {"ok": False, "error": "未能连接 Tern 守护进程，请确认 Tern 已打开或使用「复制指令」手动发送"}


def collect_range_summary(git_range: str, changelog_tag: str) -> dict[str, Any]:
    log_out = run_git(
        ["log", "--no-merges", "--date=relative", "--format=%H%x1f%h%x1f%ad%x1f%s", git_range]
    )
    commits: list[dict[str, Any]] = []
    for line in log_out.splitlines():
        if not line.strip() or "\x1f" not in line:
            continue
        full_sha, short_sha, rel_date, subject = line.split("\x1f", 3)
        if is_mechanical_release_commit(subject):
            continue
        cat, scope_cn, clean_title = parse_commit_subject(subject)
        commits.append(
            {
                "sha": full_sha,
                "shortSha": short_sha,
                "date": rel_date,
                "rawSubject": subject,
                "category": cat,
                "scopeCn": scope_cn,
                "title": clean_title,
            }
        )

    cn_notes = parse_chinese_changelog(changelog_tag)

    status_map: dict[str, str] = {}
    for sline in run_git(["diff", "--name-status", git_range]).splitlines():
        if "\t" in sline:
            parts = sline.split("\t")
            st_ch = parts[0][0]
            st_cn = "新增" if st_ch == "A" else ("删除" if st_ch == "D" else "修改")
            status_map[parts[-1]] = st_cn

    files: list[dict[str, Any]] = []
    if commits:
        for nline in run_git(["diff", "--numstat", git_range]).splitlines():
            parts = nline.split("\t")
            if len(parts) < 3:
                continue
            fpath = parts[2]
            if fpath.startswith("Formula/maillite"):
                continue
            add_n = 0 if parts[0] == "-" else int(parts[0] or 0)
            del_n = 0 if parts[1] == "-" else int(parts[1] or 0)
            area_id, area_name, file_desc = describe_area_and_file(fpath)
            files.append(
                {
                    "path": fpath,
                    "status": status_map.get(fpath, "修改"),
                    "additions": add_n,
                    "deletions": del_n,
                    "areaId": area_id,
                    "areaName": area_name,
                    "desc": file_desc,
                    "source": "已提交入库",
                    "wtName": "mailbox",
                }
            )

    return {
        "range": git_range,
        "commits": commits,
        "cnNotes": cn_notes,
        "files": files,
    }


def group_files_by_product_area(files: list[dict[str, Any]]) -> list[dict[str, Any]]:
    areas: dict[str, dict[str, Any]] = {}
    for f in files:
        aid = f["areaId"]
        entry = areas.setdefault(
            aid,
            {
                "areaId": aid,
                "areaName": f["areaName"],
                "committedCount": 0,
                "dirtyCount": 0,
                "additions": 0,
                "deletions": 0,
                "files": [],
            },
        )
        if f["source"] == "已提交入库":
            entry["committedCount"] += 1
        else:
            entry["dirtyCount"] += 1
        entry["additions"] += f["additions"]
        entry["deletions"] += f["deletions"]
        entry["files"].append(f)

    result = list(areas.values())
    result.sort(key=lambda x: (x["committedCount"] + x["dirtyCount"], x["additions"] + x["deletions"]), reverse=True)
    return result


def build_dashboard_payload(view_mode: str, filter_wt: str) -> dict[str, Any]:
    cache_key = (view_mode or "current", filter_wt or "all")
    now_m = time.monotonic()
    with _FAST_CACHE_LOCK:
        hit = _DASH_PAYLOAD_CACHE.get(cache_key)
        if hit is not None and (now_m - hit[0]) < 1.5:
            return hit[1]

    tags = get_tags()
    latest_tag = tags[0] if tags else "v1.2.2"
    code_ver = get_code_version()
    todo_baskets = parse_todo()
    next_basket = next((b for b in todo_baskets if b["key"] == "next"), {"items": []})
    inbox_basket = next((b for b in todo_baskets if b["key"] == "inbox"), {"items": []})

    # 提取所有已记入 TODO.md 的 Tern 窗格 ID 与会话短 ID，自动识别“已在执行但尚未记录”的在途 Agent
    recorded_bids: set[str] = set()
    recorded_sids: set[str] = set()
    for b in todo_baskets:
        for it in b.get("items", []):
            note_str = f"{it.get('sessionNote', '')} {it.get('rawLine', '')}"
            for bm in re.findall(r"Tern#([0-9]+)", note_str):
                recorded_bids.add(bm)
            for sm in re.findall(r"(?<![0-9a-fA-F])([0-9a-f]{8}|T[0-9]{5})(?![0-9a-fA-F])", note_str):
                recorded_sids.add(sm)

    convs: list[dict[str, Any]] = []
    for raw_c in list_maillite_conversations():
        c = dict(raw_c)
        bid = str(c.get("blockId") or "")
        sid = str(c.get("shortId") or "")
        tname = str(c.get("tabName") or "").strip()
        is_rec = (bool(bid) and bid in recorded_bids) or (bool(sid) and sid in recorded_sids)
        c["recorded"] = is_rec
        clean_tname = tname if (tname and not tname.startswith(("修Bug:", "新功能:"))) else ""
        if clean_tname and clean_tname != c["title"]:
            c["displayName"] = f"[{clean_tname}] {c['title']}"
        else:
            c["displayName"] = c["title"]
        if bid:
            prefix = clean_tname or (sid if not sid.startswith("T") else c["title"][:12])
            if not sid.startswith("T") and sid not in prefix:
                c["bindToken"] = f"{prefix}·#{sid}·Tern#{bid}"
            else:
                c["bindToken"] = f"{prefix}·Tern#{bid}"
        else:
            c["bindToken"] = f"{sid}·{c['title'][:16]}"
        convs.append(c)

    worktrees = list_worktrees(convs)
    unrecorded_running = [c for c in convs if c.get("running") and not c.get("recorded")]

    history_tabs: list[dict[str, str]] = []
    for idx in range(min(3, len(tags))):
        if idx + 1 < len(tags):
            history_tabs.append(
                {
                    "id": tags[idx],
                    "label": f"已发版本 {tags[idx]}",
                    "range": f"{tags[idx + 1]}..{tags[idx]}",
                }
            )

    dev_wt = next((w for w in worktrees if w["branch"] == "dev"), worktrees[0])
    unreleased = collect_range_summary(f"{latest_tag}..dev", "Unreleased")

    committed_feats = [c for c in unreleased["commits"] if c["category"] in ("feat", "perf")]
    committed_fixes = [c for c in unreleased["commits"] if c["category"] == "fix"]
    has_new_feat = any(c["category"] == "feat" for c in unreleased["commits"]) or any(
        i["kind"] == "feat" and not i["done"] for i in next_basket["items"]
    )
    target_version = next_semver(latest_tag, "minor" if has_new_feat else "patch")

    open_next_todos = [i for i in next_basket["items"] if not i["done"]]
    ready_worktrees = [w for w in worktrees if w["branch"] != "dev" and w["ahead"] > 0 and w["dirtyTotal"] == 0]

    if dev_wt["dirtyTotal"] > 0:
        readiness = {
            "level": "warn",
            "badge": "主线有未保存修改 · 暂勿直接发版",
            "headline": f"主线候车室（mailbox）当前有 {dev_wt['dirtyTotal']} 个文件正在修改、尚未保存提交",
            "subtext": "先把主线里改好的内容测试并 git commit 保存（如果里面混有还没做完的大功能，挪到专属工位），主线变干净后即可随时发版。",
        }
    elif open_next_todos:
        readiness = {
            "level": "info",
            "badge": f"本版还有 {len(open_next_todos)} 项计划待完成",
            "headline": f"主线代码很干净，完成下方「本版计划」剩余 {len(open_next_todos)} 项即可发布 {target_version}",
            "subtext": "点击每条任务右侧的「派给 AI」即可复制带目录护栏的指令去对应工位的会话粘贴执行。",
        }
    elif len(unreleased["commits"]) == 0 and not ready_worktrees:
        readiness = {
            "level": "ok",
            "badge": f"已与线上 {latest_tag} 完全同步",
            "headline": f"当前线上已是最新 {latest_tag}，主线干净无积压，随时可规划下一版（{target_version}）",
            "subtext": "在下方登记新功能或 Bug 时直接选好「交给哪个 AI 工位」，点「派给 AI」去对应窗口执行，再也不会乱。",
        }
    else:
        readiness = {
            "level": "ok",
            "badge": f"随时可发布 {target_version}",
            "headline": f"主线已就绪：累计 {len(committed_feats)} 项功能优化、{len(committed_fixes)} 项 Bug 修复已装车完毕",
            "subtext": "核对下方清单无误后，补齐 CHANGELOG.md 双语日志并运行 make bump 即可发版。",
        }

    active_hist = next((h for h in history_tabs if h["id"] == view_mode), None)
    if active_hist is not None:
        hist_data = collect_range_summary(active_hist["range"], active_hist["id"])
        feat_items: list[dict[str, Any]] = []
        fix_items: list[dict[str, Any]] = []

        if hist_data["cnNotes"]["feat"] or hist_data["cnNotes"]["fix"]:
            for n in hist_data["cnNotes"]["feat"]:
                feat_items.append({"status": "已发布", "statusType": "done", "scope": active_hist["id"], "title": n["headline"], "detail": n["detail"]})
            for n in hist_data["cnNotes"]["fix"]:
                fix_items.append({"status": "已发布", "statusType": "done", "scope": active_hist["id"], "title": n["headline"], "detail": n["detail"]})
        else:
            for c in hist_data["commits"]:
                item = {
                    "status": "提交记录",
                    "statusType": "commit",
                    "scope": c["scopeCn"],
                    "title": c["title"],
                    "detail": f"提交号 {c['shortSha']} · {c['date']}",
                    "sha": c["sha"],
                    "wtName": "mailbox",
                }
                if c["category"] == "fix":
                    fix_items.append(item)
                elif c["category"] in ("feat", "perf"):
                    feat_items.append(item)

        areas = group_files_by_product_area(hist_data["files"])
        active_view_info = {
            "mode": active_hist["id"],
            "title": f"{active_hist['id']} 已发布版本复盘（对比 {active_hist['range']}）",
            "diffScope": f"range:{active_hist['range']}",
            "featItems": feat_items,
            "fixItems": fix_items,
            "areas": areas,
            "totalFiles": len(hist_data["files"]),
        }
    else:
        feat_items = []
        fix_items = []

        for n in unreleased["cnNotes"]["feat"]:
            feat_items.append({"status": "已写日志", "statusType": "done", "scope": "待发版", "title": n["headline"], "detail": n["detail"]})
        for n in unreleased["cnNotes"]["fix"]:
            fix_items.append({"status": "已写日志", "statusType": "done", "scope": "待发版", "title": n["headline"], "detail": n["detail"]})

        for c in unreleased["commits"]:
            entry = {
                "status": "已入库待发",
                "statusType": "done",
                "scope": c["scopeCn"],
                "title": c["title"],
                "detail": f"主线已就绪 · 提交号 {c['shortSha']}（{c['date']}）",
                "sha": c["sha"],
                "wtName": "mailbox",
            }
            if c["category"] == "fix":
                fix_items.append(entry)
            elif c["category"] in ("feat", "perf"):
                feat_items.append(entry)

        # TODO.md「本趟班车」里的中文功能与 Bug 计划（完整支持改派 AI / 绑会话 / 编辑 / 推迟 / 删除）
        for t in next_basket["items"]:
            if filter_wt and filter_wt != "all" and t["assignee"] and t["assignee"] != filter_wt:
                continue
            entry = {
                "status": "已完成" if t["done"] else "本版待办",
                "statusType": "done" if t["done"] else "plan",
                "scope": t["assigneeLabel"],
                "assignee": t["assignee"],
                "assigneeLabel": t["assigneeLabel"],
                "sessions": t.get("sessions", []),
                "sessionNote": t["sessionNote"],
                "images": t.get("images", []),
                "kind": t["kind"],
                "title": t["text"],
                "detail": "",
                "todoLine": t["lineIndex"],
                "todoDone": t["done"],
                "basket": "next",
            }
            if t["kind"] == "fix":
                fix_items.append(entry)
            else:
                feat_items.append(entry)

        target_wts = [w for w in worktrees if (not filter_wt or filter_wt == "all" or w["name"] == filter_wt)]
        combined_files: list[dict[str, Any]] = []
        if not filter_wt or filter_wt in ("all", "mailbox"):
            combined_files.extend(unreleased["files"])

        for w in target_wts:
            running_in_wt = [c for c in w.get("conversations", []) if c.get("running")]
            if w["dirtyFiles"]:
                combined_files.extend(w["dirtyFiles"])
                by_area = group_files_by_product_area(w["dirtyFiles"])
                area_names = [ar["areaName"] for ar in by_area[:3]]
                extra_area = f" 等 {len(by_area)} 个区域" if len(by_area) > 3 else ""
                active_conv_hint = ""
                if running_in_wt:
                    c0 = running_in_wt[0]
                    active_conv_hint = f" · AI 正在运行：「{c0['title']}」(#{c0['shortId']})"
                elif w["conversations"]:
                    c0 = w["conversations"][0]
                    active_conv_hint = f" · 近期会话：「{c0['title']}」(#{c0['shortId']})"
                wip_card = {
                    "status": "AI 运行修改中" if running_in_wt else ("主线修改中(未保存)" if w["branch"] == "dev" else "独立工位开发中(不卡发版)"),
                    "statusType": "inflight" if running_in_wt else ("wip" if w["branch"] == "dev" else "inflight"),
                    "scope": w["aiLabel"],
                    "title": f"{w['title']}正在改动 {len(w['dirtyFiles'])} 个文件",
                    "detail": f"涉及：{'、'.join(area_names)}{extra_area}{active_conv_hint}（点击跳到下方文件明细）",
                    "jumpArea": by_area[0]["areaId"] if by_area else "",
                }
                if "fix" in w["branch"]:
                    fix_items.append(wip_card)
                else:
                    feat_items.append(wip_card)
            elif running_in_wt and w["branch"] != "dev":
                for rc in running_in_wt:
                    if rc.get("recorded"):
                        continue
                    run_card = {
                        "status": "在途未入账 · 运行中",
                        "statusType": "inflight",
                        "scope": w["aiLabel"],
                        "title": f"会话「{rc.get('displayName') or rc['title']}」(#{rc['shortId']}) 正在执行中",
                        "detail": "此会话已在 Tern 中运行但尚未记入 TODO.md，可点右上角「+ 补记入账」一键纳管，或点击卡片切到该窗口",
                        "focusBlockId": rc.get("blockId", ""),
                        "quickRecord": {
                            "wtName": w["name"],
                            "title": rc.get("displayName") or rc["title"],
                            "bindToken": rc.get("bindToken", ""),
                            "defaultKind": "fix" if "fix" in w["branch"] else "feat",
                        },
                    }
                    if "fix" in w["branch"]:
                        fix_items.append(run_card)
                    else:
                        feat_items.append(run_card)

        def _ledger_rank(card: dict[str, Any]) -> tuple[int, int]:
            if isinstance(card.get("todoLine"), int):
                if not card.get("todoDone"):
                    return (0, -int(card["todoLine"]))
                return (2, -int(card["todoLine"]))
            if card.get("focusBlockId") or card.get("jumpArea"):
                return (1, 0)
            return (2, 0)

        feat_items.sort(key=_ledger_rank)
        fix_items.sort(key=_ledger_rank)
        areas = group_files_by_product_area(combined_files)
        active_view_info = {
            "mode": "current",
            "filterWt": filter_wt or "all",
            "title": f"下一版本（预计 {target_version}）任务派单与成果总账",
            "diffScope": "current",
            "featItems": feat_items,
            "fixItems": fix_items,
            "areas": areas,
            "totalFiles": len(combined_files),
        }

    with _UNDO_LOCK:
        can_undo = len(_UNDO_STACK) > 0
        last_undo_label = _UNDO_STACK[-1]["summary"] if _UNDO_STACK else ""

    payload = {
        "generatedAt": time.strftime("%H:%M:%S"),
        "mediaDir": str(MEDIA_DIR),
        "latestTag": latest_tag,
        "codeVersion": code_ver,
        "targetVersion": target_version,
        "prodOnline": probe_port("18888"),
        "readiness": readiness,
        "stations": [
            {"wtName": s["wtName"], "branch": s["branch"], "title": s["title"], "aiLabel": s["aiLabel"], "path": s["path"], "ports": s["ports"]}
            for s in STATIONS
        ],
        "conversations": convs,
        "unrecordedRunning": unrecorded_running,
        "historyTabs": history_tabs,
        "worktrees": [{k: v for k, v in w.items() if k != "dirtyFiles"} for w in worktrees],
        "inboxItems": inbox_basket["items"],
        "canUndo": can_undo,
        "lastUndoLabel": last_undo_label,
        "releaseGateSummary": get_quick_release_gate_summary(
            latest_tag, open_next_todos, unreleased["commits"], worktrees
        ),
        "githubHub": get_github_hub_snapshot(force=False),
        "view": active_view_info,
    }
    with _FAST_CACHE_LOCK:
        _DASH_PAYLOAD_CACHE[cache_key] = (time.monotonic(), payload)
    return payload


# ================= GitHub 仓库实时直连引擎（Issues 同步派单 & Actions CI 状态） =================
_GH_ISSUE_URL_RE = re.compile(r"https?://github\.com/[^/\s]+/[^/\s]+/issues/([0-9]+)\b", re.IGNORECASE)
_GH_ISSUE_TAG_RE = re.compile(r"\bIssue\s*#\s*([0-9]+)\b", re.IGNORECASE)


def resolve_github_repo_slug() -> str:
    url = run_git(["remote", "get-url", "origin"]).strip()
    m = re.search(r"github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?$", url, re.IGNORECASE)
    if m:
        return m.group(1)
    return "jzPPP3333/MailLite"


def _extract_todo_issue_map() -> dict[int, dict[str, Any]]:
    mapping: dict[int, dict[str, Any]] = {}
    for basket in parse_todo():
        for it in basket.get("items", []):
            raw = f"{it.get('rawLine', '')} {it.get('text', '')}"
            nums: set[int] = set()
            for m in _GH_ISSUE_URL_RE.finditer(raw):
                nums.add(int(m.group(1)))
            for m in _GH_ISSUE_TAG_RE.finditer(raw):
                nums.add(int(m.group(1)))
            for num in nums:
                prev = mapping.get(num)
                if prev is None or (it.get("done") and not prev.get("todoDone")):
                    mapping[num] = {
                        "todoRecorded": True,
                        "todoDone": bool(it.get("done")),
                        "todoLine": it.get("lineIndex"),
                        "todoBasket": it.get("basket"),
                        "todoAssignee": it.get("assignee") or "",
                        "todoAssigneeLabel": it.get("assigneeLabel") or "",
                    }
    return mapping


def _http_get_github_json(api_url: str, timeout: float = 5.0) -> Any:
    req = urllib.request.Request(
        api_url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "MailLite-Release-Cockpit/3.0",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def _refresh_github_hub_remote() -> None:
    slug = resolve_github_repo_slug()
    gh_bin = shutil.which("gh")
    gh_ready = False
    open_issues: list[dict[str, Any]] = []
    ci_status = "unknown"
    ci_label = "未检测"
    ci_url = f"https://github.com/{slug}/actions"
    ci_branch = ""
    err_msg = ""

    if gh_bin:
        try:
            proc = subprocess.run(
                [
                    gh_bin,
                    "issue",
                    "list",
                    "--repo",
                    slug,
                    "--state",
                    "open",
                    "--limit",
                    "25",
                    "--json",
                    "number,title,url,labels,createdAt,updatedAt,author",
                ],
                capture_output=True,
                text=True,
                timeout=6.0,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                gh_ready = True
                raw_list = json.loads(proc.stdout)
                for row in raw_list:
                    author = (row.get("author") or {}).get("login") or ""
                    labels = [str(lb.get("name") or "") for lb in (row.get("labels") or []) if lb.get("name")]
                    open_issues.append(
                        {
                            "number": int(row.get("number") or 0),
                            "title": str(row.get("title") or "").strip(),
                            "url": str(row.get("url") or f"https://github.com/{slug}/issues/{row.get('number')}"),
                            "labels": labels,
                            "author": author,
                            "updatedAt": str(row.get("updatedAt") or row.get("createdAt") or ""),
                        }
                    )
        except Exception as exc:
            err_msg = f"gh CLI 读取 Issues 异常: {exc}"

        if gh_ready:
            try:
                rproc = subprocess.run(
                    [
                        gh_bin,
                        "run",
                        "list",
                        "--repo",
                        slug,
                        "--limit",
                        "3",
                        "--json",
                        "name,status,conclusion,headBranch,url",
                    ],
                    capture_output=True,
                    text=True,
                    timeout=6.0,
                    check=False,
                )
                if rproc.returncode == 0 and rproc.stdout.strip():
                    runs = json.loads(rproc.stdout)
                    if runs:
                        top = runs[0]
                        st = str(top.get("status") or "").lower()
                        conc = str(top.get("conclusion") or "").lower()
                        ci_url = str(top.get("url") or ci_url)
                        ci_branch = str(top.get("headBranch") or "")
                        if st in ("in_progress", "queued", "waiting", "pending"):
                            ci_status = "running"
                            ci_label = "CI 构建中"
                        elif conc == "success":
                            ci_status = "pass"
                            ci_label = "CI 通过"
                        elif conc in ("failure", "timed_out", "cancelled"):
                            ci_status = "fail"
                            ci_label = "CI 失败"
                        else:
                            ci_status = "unknown"
                            ci_label = conc or st or "暂无记录"
                    else:
                        ci_label = "暂无构建"
            except Exception:
                pass

    # 若本机未装 gh 或未登录，平滑回退 GitHub 公共只读 REST API
    if not gh_ready:
        try:
            raw_issues = _http_get_github_json(
                f"https://api.github.com/repos/{slug}/issues?state=open&per_page=25"
            )
            if isinstance(raw_issues, list):
                err_msg = ""
                for row in raw_issues:
                    if "pull_request" in row:
                        continue
                    labels = [str(lb.get("name") or "") for lb in (row.get("labels") or []) if isinstance(lb, dict) and lb.get("name")]
                    open_issues.append(
                        {
                            "number": int(row.get("number") or 0),
                            "title": str(row.get("title") or "").strip(),
                            "url": str(row.get("html_url") or f"https://github.com/{slug}/issues/{row.get('number')}"),
                            "labels": labels,
                            "author": str((row.get("user") or {}).get("login") or ""),
                            "updatedAt": str(row.get("updated_at") or row.get("created_at") or ""),
                        }
                    )
            raw_runs = _http_get_github_json(
                f"https://api.github.com/repos/{slug}/actions/runs?per_page=2"
            )
            runs = (raw_runs or {}).get("workflow_runs") if isinstance(raw_runs, dict) else []
            if runs:
                top = runs[0]
                st = str(top.get("status") or "").lower()
                conc = str(top.get("conclusion") or "").lower()
                ci_url = str(top.get("html_url") or ci_url)
                ci_branch = str(top.get("head_branch") or "")
                if st in ("in_progress", "queued", "waiting", "pending"):
                    ci_status = "running"
                    ci_label = "CI 构建中"
                elif conc == "success":
                    ci_status = "pass"
                    ci_label = "CI 通过"
                elif conc in ("failure", "timed_out", "cancelled"):
                    ci_status = "fail"
                    ci_label = "CI 失败"
        except Exception as exc:
            if not err_msg:
                err_msg = f"连接 GitHub API 失败: {exc}"

    with _GH_HUB_LOCK:
        _GH_HUB_CACHE.update(
            {
                "ts": time.time(),
                "refreshing": False,
                "slug": slug,
                "ghCliReady": gh_ready,
                "ciStatus": ci_status,
                "ciLabel": ci_label,
                "ciUrl": ci_url,
                "ciBranch": ci_branch,
                "openIssues": open_issues,
                "lastSyncAt": time.strftime("%H:%M:%S"),
                "error": err_msg,
            }
        )
    invalidate_fast_caches()


def get_github_hub_snapshot(force: bool = False) -> dict[str, Any]:
    now = time.time()
    need_bg = False
    if force:
        with _GH_HUB_LOCK:
            _GH_HUB_CACHE["refreshing"] = True
        _refresh_github_hub_remote()
    else:
        with _GH_HUB_LOCK:
            age = now - float(_GH_HUB_CACHE.get("ts") or 0.0)
            if age > 45.0 and not _GH_HUB_CACHE.get("refreshing"):
                _GH_HUB_CACHE["refreshing"] = True
                need_bg = True
        if need_bg:
            threading.Thread(target=_refresh_github_hub_remote, daemon=True).start()

    with _GH_HUB_LOCK:
        slug = str(_GH_HUB_CACHE.get("slug") or "") or resolve_github_repo_slug()
        cached_issues = [dict(x) for x in (_GH_HUB_CACHE.get("openIssues") or [])]
        refreshing = bool(_GH_HUB_CACHE.get("refreshing"))
        gh_ready = bool(_GH_HUB_CACHE.get("ghCliReady"))
        ci_status = str(_GH_HUB_CACHE.get("ciStatus") or "unknown")
        ci_label = str(_GH_HUB_CACHE.get("ciLabel") or "检测中")
        ci_url = str(_GH_HUB_CACHE.get("ciUrl") or f"https://github.com/{slug}/actions")
        ci_branch = str(_GH_HUB_CACHE.get("ciBranch") or "")
        last_sync = str(_GH_HUB_CACHE.get("lastSyncAt") or "")
        err_msg = str(_GH_HUB_CACHE.get("error") or "")

    # 实时与本地 TODO.md 对账，确保勾选 [x] 或新增任务后 0ms 反映最新关联状态
    todo_map = _extract_todo_issue_map()
    enriched_issues: list[dict[str, Any]] = []
    unrecorded_cnt = 0
    closable_cnt = 0
    for it in cached_issues:
        num = int(it.get("number") or 0)
        bind = todo_map.get(num)
        rec = bool(bind and bind.get("todoRecorded"))
        done = bool(bind and bind.get("todoDone"))
        if not rec:
            unrecorded_cnt += 1
        elif done:
            closable_cnt += 1
        enriched_issues.append(
            {
                **it,
                "todoRecorded": rec,
                "todoDone": done,
                "todoLine": bind.get("todoLine") if bind else None,
                "todoAssignee": bind.get("todoAssignee") if bind else "",
                "todoAssigneeLabel": bind.get("todoAssigneeLabel") if bind else "",
            }
        )

    return {
        "slug": slug,
        "repoUrl": f"https://github.com/{slug}",
        "issuesUrl": f"https://github.com/{slug}/issues",
        "actionsUrl": f"https://github.com/{slug}/actions",
        "releasesUrl": f"https://github.com/{slug}/releases",
        "ghCliReady": gh_ready,
        "refreshing": refreshing,
        "ciStatus": ci_status,
        "ciLabel": ci_label,
        "ciUrl": ci_url,
        "ciBranch": ci_branch,
        "openIssues": enriched_issues,
        "openCount": len(enriched_issues),
        "unrecordedCount": unrecorded_cnt,
        "closableCount": closable_cnt,
        "lastSyncAt": last_sync,
        "error": err_msg,
    }


def import_github_issue_to_todo(
    number: int,
    title: str,
    url: str,
    kind: str = "fix",
    assignee: str = "",
    dispatch_now: bool = False,
) -> dict[str, Any]:
    if number <= 0:
        return {"ok": False, "error": "无效的 GitHub Issue 编号"}
    slug = resolve_github_repo_slug()
    clean_url = url.strip() if url.strip().startswith("https://github.com/") else f"https://github.com/{slug}/issues/{number}"
    clean_title = re.sub(r"\s+", " ", (title or "").strip()) or f"处理 GitHub Issue #{number}"
    todo_map = _extract_todo_issue_map()
    if number in todo_map:
        existing_line = int(todo_map[number]["todoLine"])
        if dispatch_now:
            return dispatch_todo_to_ai(existing_line, focus_now=True)
        return {"ok": True, "alreadyRecorded": True, "lineIndex": existing_line}

    clean_kind = "fix" if kind == "fix" else "feat"
    target_station = assignee.strip() or ("mailbox-fix" if clean_kind == "fix" else "mailbox")
    line_idx = add_todo_item("next", f"{clean_url} {clean_title}", clean_kind, target_station, "", [])
    invalidate_fast_caches()
    if line_idx < 0:
        return {"ok": False, "error": "写入 TODO.md 失败"}
    if dispatch_now:
        res = dispatch_todo_to_ai(line_idx, focus_now=True)
        invalidate_fast_caches()
        return {**res, "lineIndex": line_idx, "imported": True}
    return {"ok": True, "imported": True, "lineIndex": line_idx, "assignee": target_station}


def close_github_issue_remote(number: int, comment: str = "") -> dict[str, Any]:
    if number <= 0:
        return {"ok": False, "error": "无效的 Issue 编号"}
    gh_bin = shutil.which("gh")
    if not gh_bin:
        return {"ok": False, "error": "本机未检测到 gh CLI，请在浏览器打开 GitHub 手动关闭"}
    slug = resolve_github_repo_slug()
    cmd = [gh_bin, "issue", "close", str(number), "--repo", slug]
    clean_comment = (comment or "").strip()
    if clean_comment:
        cmd.extend(["--comment", clean_comment])
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=10.0, check=False)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "gh issue close 执行失败").strip()
            return {"ok": False, "error": err}
    except Exception as exc:
        return {"ok": False, "error": f"执行 gh issue close 异常: {exc}"}
    snap = get_github_hub_snapshot(force=True)
    return {"ok": True, "number": number, "githubHub": snap}


def get_commit_detail(wt_name: str, sha: str) -> dict[str, Any]:
    cwd = Path(STATION_BY_NAME.get(wt_name, STATIONS[0])["path"])
    if not re.fullmatch(r"[0-9a-fA-F]{6,40}", sha):
        return {"error": "非法提交号"}
    header = run_git(["show", "--no-patch", "--format=提交号: %H%n时间: %ad%n说明: %B", sha], cwd=cwd)
    diff_text = run_git(["show", "--format=", "--unified=3", sha], cwd=cwd, timeout=8.0)
    if len(diff_text) > 120_000:
        diff_text = diff_text[:120_000] + "\n\n... [代码差异较长，已截断] ..."
    return {"title": f"提交详情 {sha[:7]}", "header": header.strip(), "diff": diff_text}


def get_file_diff(wt_name: str, diff_scope: str, rel_path: str) -> dict[str, Any]:
    if not rel_path or ".." in Path(rel_path).parts:
        return {"error": "非法文件路径"}
    if is_sensitive_path(rel_path):
        return {"path": rel_path, "diff": "[安全护栏：已屏蔽本地敏感凭据或数据库文件的明文预览]"}

    if diff_scope.startswith("range:"):
        git_range = diff_scope[len("range:") :]
        if not re.fullmatch(r"[A-Za-z0-9_./\-~^]+", git_range):
            return {"error": "非法版本区间"}
        diff_text = run_git(["diff", git_range, "--unified=4", "--", rel_path])
        return {"path": rel_path, "diff": diff_text or "(无可见文本差异或为二进制文件)"}

    cwd = Path(STATION_BY_NAME.get(wt_name, STATIONS[0])["path"])
    diff_text = run_git(["diff", "HEAD", "--unified=4", "--", rel_path], cwd=cwd)
    if not diff_text:
        tags = get_tags()
        base = tags[0] if tags else "main"
        diff_text = run_git(["diff", f"{base}..HEAD", "--unified=4", "--", rel_path], cwd=cwd)
    if not diff_text:
        target_file = (cwd / rel_path).resolve()
        if str(target_file).startswith(str(cwd.resolve())) and target_file.is_file():
            size = target_file.stat().st_size
            if size > 256 * 1024:
                diff_text = f"[新增文件体积较大 ({size:,} 字节)，已省略全文预览]"
            else:
                raw = target_file.read_text(encoding="utf-8", errors="replace")
                if "\x00" in raw[:1024]:
                    diff_text = f"[二进制文件 ({size:,} 字节)]"
                else:
                    preview = raw.splitlines()[:220]
                    plus = "\n".join(f"+{ln}" for ln in preview)
                    if len(raw.splitlines()) > 220:
                        plus += f"\n... [仅展示前 220 行，共 {len(raw.splitlines())} 行]"
                    diff_text = f"--- 新增文件\n+++ {rel_path}\n@@ -0,0 +1,{len(preview)} @@\n{plus}"
    return {"path": rel_path, "diff": diff_text or "(无可见文本差异或为二进制文件)"}


# ==============================================================================
# 发版前质量门禁审查 (Pre-Release Review Gate) & 解锁式发布控制台引擎
# ==============================================================================

FORBIDDEN_LITE_TOKENS: tuple[bytes, ...] = (
    b"translate.google",
    b"api.telegram.org",
    b"api.day.app",
    b"net/smtp",
)


def _strip_porcelain_path(raw_path: str) -> str:
    p = raw_path.strip()
    if " -> " in p:
        p = p.split(" -> ", 1)[1].strip()
    if len(p) >= 2 and p[0] == '"' and p[-1] == '"':
        p = p[1:-1]
    return p


def compute_source_signature() -> dict[str, Any]:
    """
    计算主线工作区 (ROOT_DIR) 的核心源码树防篡改签名与未保存文件分类。
    单次合并 git rev-parse + 1.2s 微缓存，将 9 次串行子进程开销从 ~90ms 降至 ~15ms。
    """
    now_m = time.monotonic()
    with _FAST_CACHE_LOCK:
        cached = _SRC_SIG_CACHE.get("data")
        if cached is not None and (now_m - float(_SRC_SIG_CACHE.get("ts") or 0.0)) < 1.2:
            return dict(cached)

    tree_targets = [
        "HEAD:cmd",
        "HEAD:internal",
        "HEAD:desktop",
        "HEAD:web",
        "HEAD:Makefile",
        "HEAD:Dockerfile",
        "HEAD:install.sh",
        "HEAD:scripts/bump-version.sh",
        "HEAD:scripts/build-desktop-macos.sh",
        "HEAD:scripts/package-desktop-linux.sh",
        "HEAD:scripts/package-desktop-windows.ps1",
    ]
    fut_rev = _GIT_POOL.submit(run_git, ["rev-parse", "--abbrev-ref", "HEAD", "HEAD", *tree_targets])
    fut_st = _GIT_POOL.submit(run_git, ["status", "--porcelain", "-uall"])
    rev_lines = [ln.strip() for ln in fut_rev.result().splitlines() if ln.strip()]
    porcelain = fut_st.result()

    if len(rev_lines) >= 2 + len(tree_targets):
        branch = rev_lines[0] or "unknown"
        head_sha = rev_lines[1]
        tree_hashes = rev_lines[2 : 2 + len(tree_targets)]
    else:
        branch = run_git(["rev-parse", "--abbrev-ref", "HEAD"]).strip() or "unknown"
        head_sha = run_git(["rev-parse", "HEAD"]).strip()
        tree_hashes = [run_git(["rev-parse", t]).strip() for t in tree_targets]

    short_head = head_sha[:7] if head_sha else "unknown"

    code_dirty: list[dict[str, str]] = []
    doc_dirty: list[str] = []
    for raw_ln in porcelain.splitlines():
        if len(raw_ln) < 4:
            continue
        xy = raw_ln[:2].strip() or "M"
        rel = _strip_porcelain_path(raw_ln[3:])
        if not rel or rel.startswith("private_cockpit_media/") or rel == "private_cockpit_media":
            continue
        if rel in ("CHANGELOG.md", "TODO.md"):
            doc_dirty.append(rel)
        else:
            st_cn = "未跟踪新文件" if xy == "??" else ("已删除" if "D" in xy else "修改未提交")
            code_dirty.append({"status": xy, "statusCn": st_cn, "path": rel})

    sig_material = f"{branch}|" + "|".join(tree_hashes)
    source_sig = hashlib.sha256(sig_material.encode("utf-8")).hexdigest()[:16]

    res = {
        "branch": branch,
        "headSha": head_sha,
        "shortHead": short_head,
        "sourceSig": source_sig,
        "codeDirtyFiles": code_dirty,
        "docDirtyFiles": doc_dirty,
    }
    with _FAST_CACHE_LOCK:
        _SRC_SIG_CACHE["ts"] = time.monotonic()
        _SRC_SIG_CACHE["data"] = dict(res)
    return res


def get_quick_release_gate_summary(
    latest_tag: str,
    open_next_todos: list[dict[str, Any]],
    unreleased_commits: list[dict[str, Any]],
    worktrees: list[dict[str, Any]],
) -> dict[str, Any]:
    """随 /api/dashboard 附带的极速门禁摘要，用于顶部三步导航标签实时显示小锁/绿勾与待合入分支角标"""
    src = compute_source_signature()
    pending_branch_count = sum(
        1 for w in worktrees if w.get("branch") != "dev" and int(w.get("ahead") or 0) > 0
    )
    prereq_ok = (
        src["branch"] == "dev"
        and len(src["codeDirtyFiles"]) == 0
        and len(open_next_todos) == 0
        and len(unreleased_commits) > 0
    )
    with _REVIEW_LOCK:
        suites_ok = all(s["status"] == "pass" for s in _REVIEW_STATE["suites"])
        sig_ok = bool(_REVIEW_STATE["approvedSourceSig"]) and (
            _REVIEW_STATE["approvedSourceSig"] == src["sourceSig"]
        )
        review_running = bool(_REVIEW_STATE["running"])
    with _PUBLISH_LOCK:
        pub_running = bool(_PUBLISH_STATE["running"])

    with _OCR_LOCK:
        branch_ocr_running = any(bool(v.get("running")) for v in _BRANCH_OCR_CACHE.values())

    approved = prereq_ok and suites_ok and sig_ok
    return {
        "approved": approved,
        "prereqOk": prereq_ok,
        "suitesOk": suites_ok,
        "pendingBranchCount": pending_branch_count,
        "unreleasedCommitCount": len(unreleased_commits),
        "codeDirtyCount": len(src["codeDirtyFiles"]),
        "openTodoCount": len(open_next_todos),
        "reviewRunning": review_running,
        "branchOcrRunning": branch_ocr_running,
        "publishRunning": pub_running,
        "latestTag": latest_tag,
    }


def _is_git_ancestor(anc_ref: str, desc_ref: str) -> bool:
    try:
        proc = subprocess.run(
            ["git", "merge-base", "--is-ancestor", anc_ref, desc_ref],
            cwd=str(ROOT_DIR),
            capture_output=True,
            timeout=4.0,
            check=False,
        )
        return proc.returncode == 0
    except Exception:
        return False


def collect_pending_sub_branches() -> list[dict[str, Any]]:
    """并发盘点 4 个子开发工位领先主线 dev 的待合入分支成果、未保存状态与线性拓扑前置依赖"""
    sub_stations = [st for st in STATIONS if st["branch"] != "dev" and Path(st["path"]).is_dir()]

    def _scan_sub_st(st: dict[str, Any]) -> dict[str, Any]:
        wt_path = Path(st["path"])
        dirty_lines = [
            ln for ln in run_git(["status", "--porcelain"], cwd=wt_path).splitlines() if ln.strip()
        ]
        behind_str = run_git(["rev-list", "--count", "HEAD..dev"], cwd=wt_path).strip()
        behind_cnt = int(behind_str) if behind_str.isdigit() else 0

        log_out = run_git(
            ["log", "--no-merges", "--date=relative", "--format=%H%x1f%h%x1f%ad%x1f%s", "dev..HEAD"],
            cwd=wt_path,
        )
        commits: list[dict[str, Any]] = []
        for ln in log_out.splitlines():
            parts = ln.split("\x1f")
            if len(parts) < 4:
                continue
            full_sha, short_sha, rel_date, subj = parts[0], parts[1], parts[2], parts[3]
            m = COMMIT_RE.match(subj.strip())
            if m:
                ctype = m.group("type").lower()
                scope = (m.group("scope") or "").lower()
                clean_title = m.group("title").strip()
            else:
                ctype = "other"
                scope = ""
                clean_title = subj.strip()
            commits.append(
                {
                    "sha": full_sha,
                    "shortSha": short_sha,
                    "date": rel_date,
                    "rawSubject": subj.strip(),
                    "category": ctype,
                    "scopeCn": SCOPE_CN_MAP.get(scope, scope or "综合"),
                    "title": clean_title,
                }
            )

        head_sha = commits[0]["sha"] if commits else ""
        range_key = f"dev..{st['branch']}"
        with _OCR_LOCK:
            ocr_entry = dict(_BRANCH_OCR_CACHE.get(range_key) or {})
        if not ocr_entry and head_sha:
            persisted = _load_persisted_ocr_report(range_key, head_sha)
            if persisted is not None:
                ocr_entry = {"running": False, "headSha": head_sha, "report": persisted, "error": ""}
                with _OCR_LOCK:
                    _BRANCH_OCR_CACHE.setdefault(range_key, ocr_entry)

        ocr_running = bool(ocr_entry.get("running"))
        ocr_rep = ocr_entry.get("report")
        ocr_err = str(ocr_entry.get("error") or "")
        ocr_cached_sha = str(ocr_entry.get("headSha") or "")
        ocr_stale = bool(ocr_rep and head_sha and ocr_cached_sha and ocr_cached_sha != head_sha)

        return {
            "wtName": st["wtName"],
            "title": st["title"],
            "aiLabel": st["aiLabel"],
            "branch": st["branch"],
            "path": st["path"],
            "headSha": head_sha,
            "aheadCount": len(commits),
            "behindCount": behind_cnt,
            "dirtyCount": len(dirty_lines),
            "readyToMerge": len(commits) > 0 and len(dirty_lines) == 0,
            "commits": commits,
            "dependsOnBranch": "",
            "ocrRunning": ocr_running,
            "ocrStale": ocr_stale,
            "ocrReport": ocr_rep,
            "ocrError": ocr_err,
        }

    raw_items = list(_GIT_POOL.map(_scan_sub_st, sub_stations)) if sub_stations else []
    ahead_branches = [it["branch"] for it in raw_items if it["aheadCount"] > 0]
    # 检测子分支之间的线性前置包含关系（例如 feat/desktop-app 基于尚未合入 dev 的 feat/ui-polish）
    for item in raw_items:
        if item["aheadCount"] == 0:
            continue
        for other_br in ahead_branches:
            if other_br == item["branch"]:
                continue
            if _is_git_ancestor(other_br, item["branch"]) and not _is_git_ancestor(item["branch"], other_br):
                item["dependsOnBranch"] = other_br
                break

    for item in raw_items:
        dep_tip = (
            f"\n  - 注意拓扑顺序：`{item['branch']}` 建立在尚未合入 `dev` 的 `{item['dependsOnBranch']}` 之上，请先审核合入 `{item['dependsOnBranch']}` 再合入 `{item['branch']}`。"
            if item["dependsOnBranch"]
            else ""
        )
        item["mergePrompt"] = "\n".join(
            [
                f"请按 AGENTS.md 主线合入准入规范，在主线 `{ROOT_DIR}` (`dev`) 审查并合入子工位 `{item['wtName']}` 的 `{item['branch']}` 分支（共 {item['aheadCount']} 个提交）：",
                "1. 先核查主线当前工作区是否干净（如有未提交的独立改动请先妥善隔离或提交，严禁混改丢失）。" + dep_tip,
                f"2. 运行增量代码审查（如已配置 OCR：`ocr delegate preview --from dev --to {item['branch']}`）并检视 `git diff dev...{item['branch']}`。",
                "3. 执行双版本构建、Go `-race` 单测与 `Lite` 二进制零非 IMAP 外联红线校验。",
                f"4. 验证无误后执行 `git merge --no-ff {item['branch']}` 合入 `dev`，并运行 `make reload` 平滑热更新本机 18888 服务。",
            ]
        )

    raw_items.sort(key=lambda x: (0 if x["aheadCount"] > 0 else (1 if x["dirtyCount"] > 0 else 2)))
    return raw_items


def read_unreleased_changelog() -> str:
    if not CHANGELOG_PATH.is_file():
        return ""
    raw = CHANGELOG_PATH.read_text(encoding="utf-8", errors="replace")
    lines = raw.splitlines()
    in_unrel = False
    buf: list[str] = []
    for ln in lines:
        if re.match(r"^##\s+\[Unreleased\]", ln.strip(), flags=re.IGNORECASE):
            in_unrel = True
            continue
        if in_unrel:
            if re.match(r"^##\s+\[", ln.strip()):
                break
            buf.append(ln)
    while buf and not buf[0].strip():
        buf.pop(0)
    while buf and not buf[-1].strip():
        buf.pop()
    if buf and buf[-1].strip() == "---":
        buf.pop()
    while buf and not buf[-1].strip():
        buf.pop()
    return "\n".join(buf)


def write_unreleased_changelog(content: str) -> dict[str, Any]:
    if not CHANGELOG_PATH.is_file():
        return {"ok": False, "error": "未找到 CHANGELOG.md"}
    raw = CHANGELOG_PATH.read_text(encoding="utf-8", errors="replace")
    lines = raw.splitlines()
    start_idx = -1
    end_idx = len(lines)
    for idx, ln in enumerate(lines):
        if start_idx < 0 and re.match(r"^##\s+\[Unreleased\]", ln.strip(), flags=re.IGNORECASE):
            start_idx = idx
            continue
        if start_idx >= 0 and re.match(r"^##\s+\[", ln.strip()):
            end_idx = idx
            break
    if start_idx < 0:
        return {"ok": False, "error": "CHANGELOG.md 中缺少 ## [Unreleased] 锚点段落"}

    clean_body = content.replace("\r\n", "\n").strip()
    if clean_body.endswith("\n---"):
        clean_body = clean_body[:-4].rstrip()

    replacement: list[str] = ["## [Unreleased]", ""]
    if clean_body:
        replacement.extend(clean_body.splitlines())
        replacement.append("")
    replacement.extend(["---", ""])

    new_lines = lines[:start_idx] + replacement + lines[end_idx:]
    tmp_path = CHANGELOG_PATH.with_name("CHANGELOG.md.cockpit.tmp")
    tmp_path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    os.replace(tmp_path, CHANGELOG_PATH)
    return {"ok": True, "hasContent": bool(clean_body), "content": clean_body}


def generate_bilingual_changelog_draft(commits: list[dict[str, Any]]) -> str:
    feats = [c for c in commits if c["category"] in ("feat", "perf")]
    fixes = [c for c in commits if c["category"] == "fix"]
    others = [c for c in commits if c["category"] not in ("feat", "perf", "fix")]

    cn_lines: list[str] = ["### 🇨🇳 更新说明（简体中文）"]
    en_lines: list[str] = ["### 🌐 What's New (English)"]

    if not commits:
        cn_lines.extend(
            [
                "",
                "#### 🐛 问题修复与稳定性加固",
                "- **待补充本版更新项**：请先将待发子工位分支合入 `dev`，然后点击「从待发提交生成双语草稿」自动填充并润色。",
            ]
        )
        en_lines.extend(
            [
                "",
                "#### 🐛 Bug Fixes & Hardening",
                "- **Pending Release Notes**: Merge ready sub-worktree branches into `dev` first, then regenerate or edit this bilingual summary.",
            ]
        )
    else:
        if feats:
            cn_lines.extend(["", "#### ✨ 功能与体验优化"])
            en_lines.extend(["", "#### ✨ Features & UX Enhancements"])
            for c in feats:
                cn_lines.append(f"- **{c['scopeCn']}**：{c['title']} (`{c['shortSha']}`)")
                en_lines.append(f"- **{c['rawSubject']}** (`{c['shortSha']}`)")
        if fixes or (not feats and others):
            cn_lines.extend(["", "#### 🐛 问题修复与稳定性加固"])
            en_lines.extend(["", "#### 🐛 Bug Fixes & Resilience"])
            for c in (fixes or others):
                cn_lines.append(f"- **{c['scopeCn']}**：{c['title']} (`{c['shortSha']}`)")
                en_lines.append(f"- **{c['rawSubject']}** (`{c['shortSha']}`)")

    return "\n".join(cn_lines + [""] + en_lines)


def get_formula_sync_status(latest_tag: str) -> dict[str, Any]:
    formula_file = ROOT_DIR / "Formula" / "maillite.rb"
    formula_ver = ""
    if formula_file.is_file():
        raw = formula_file.read_text(encoding="utf-8", errors="replace")
        m = re.search(r'^\s*version\s+"([^"]+)"', raw, flags=re.MULTILINE)
        if m:
            formula_ver = f"v{m.group(1).strip().lstrip('v')}"
    return {
        "formulaVersion": formula_ver or "未知",
        "latestTag": latest_tag,
        "synced": bool(formula_ver) and formula_ver == latest_tag,
    }


def build_release_report_digest(
    latest_tag: str,
    target_tag: str,
    unreleased: dict[str, Any],
    next_basket: dict[str, Any],
    src: dict[str, Any],
    pending_branches: list[dict[str, Any]],
    prereq_gates: list[dict[str, Any]],
    suites: list[dict[str, Any]],
    review_approved: bool,
) -> dict[str, Any]:
    """
    构建通俗易读、结构化的「本次版本变更与审查总览报告」，明确回答三大核心问题：
    1) 本次更新了什么（新功能与体验升级）
    2) 本次修复了什么（Bug 修复与安全稳定性加固）
    3) 本次修改了什么（涉及的产品功能模块、具体文件清单与代码增删行数）
    同时提供「主线已装车实发 (dev)」与「含各工位待合入成果全貌预览」双视角及完整 Markdown 文档导出。
    """
    main_commits: list[dict[str, Any]] = unreleased.get("commits") or []
    cn_notes: dict[str, Any] = unreleased.get("cnNotes") or {"feat": [], "fix": []}
    committed_files: list[dict[str, Any]] = unreleased.get("files") or []
    committed_areas = group_files_by_product_area(committed_files)
    total_add = sum(int(f.get("additions") or 0) for f in committed_files)
    total_del = sum(int(f.get("deletions") or 0) for f in committed_files)

    dirty_enriched: list[dict[str, str]] = []
    for df in src.get("codeDirtyFiles") or []:
        _, area_nm, f_desc = describe_area_and_file(df["path"])
        dirty_enriched.append(
            {
                "status": df["status"],
                "statusCn": df["statusCn"],
                "path": df["path"],
                "areaName": area_nm,
                "desc": f_desc,
            }
        )

    done_todos = [it for it in (next_basket.get("items") or []) if it.get("done")]

    def _assemble_change_lists(
        commit_list: list[dict[str, Any]], include_notes_and_todos: bool
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
        updates: list[dict[str, Any]] = []
        fixes: list[dict[str, Any]] = []
        others: list[dict[str, Any]] = []
        seen_titles: set[str] = set()

        if include_notes_and_todos:
            for n in cn_notes.get("feat") or []:
                t_key = n["headline"].strip().lower()
                seen_titles.add(t_key)
                updates.append(
                    {
                        "source": "更新日志",
                        "scopeCn": "正式说明",
                        "title": n["headline"],
                        "detail": n.get("detail") or "",
                        "sha": "",
                        "shortSha": "",
                        "wtName": "mailbox",
                        "branch": "dev",
                    }
                )
            for n in cn_notes.get("fix") or []:
                t_key = n["headline"].strip().lower()
                seen_titles.add(t_key)
                fixes.append(
                    {
                        "source": "更新日志",
                        "scopeCn": "正式说明",
                        "title": n["headline"],
                        "detail": n.get("detail") or "",
                        "sha": "",
                        "shortSha": "",
                        "wtName": "mailbox",
                        "branch": "dev",
                    }
                )

        for c in commit_list:
            br = c.get("branch") or "dev"
            wt = c.get("wtName") or "mailbox"
            src_label = "主线已装车" if br == "dev" else f"待合入 ({br})"
            entry = {
                "source": src_label,
                "scopeCn": c.get("scopeCn") or "综合",
                "title": c["title"],
                "rawSubject": c.get("rawSubject") or c["title"],
                "detail": f"{src_label} · #{c['shortSha']} · {c['date']}",
                "sha": c["sha"],
                "shortSha": c["shortSha"],
                "date": c["date"],
                "wtName": wt,
                "branch": br,
            }
            cat = c.get("category") or "other"
            if cat in ("feat", "perf"):
                updates.append(entry)
            elif cat == "fix":
                fixes.append(entry)
            else:
                others.append(entry)

        if include_notes_and_todos:
            for td in done_todos:
                raw_td_txt = td["text"].strip()
                stripped_path_txt = re.sub(
                    r"(?:/Users/[^\s]+\.(?:png|jpg|jpeg|webp|gif))\s*", "", raw_td_txt, flags=re.IGNORECASE
                ).strip()
                t_clean = stripped_path_txt or raw_td_txt
                if t_clean.lower() in seen_titles:
                    continue
                td_entry = {
                    "source": "本版已完成待办",
                    "scopeCn": td.get("assigneeLabel") or "主线",
                    "title": t_clean,
                    "detail": "TODO.md 本趟班车已勾选完成 [x]",
                    "sha": "",
                    "shortSha": "",
                    "wtName": td.get("assignee") or "mailbox",
                    "branch": "dev",
                }
                if td.get("kind") == "fix":
                    fixes.append(td_entry)
                else:
                    updates.append(td_entry)

        return (updates, fixes, others)

    main_updates, main_fixes, main_others = _assemble_change_lists(
        [{**c, "wtName": "mailbox", "branch": "dev"} for c in main_commits],
        include_notes_and_todos=True,
    )

    # 汇总「主线 + 各子工位待合入分支」去重全貌预览（按 commit SHA 严格去重，消除线性子分支重叠）
    combined_commits: list[dict[str, Any]] = []
    seen_shas: set[str] = set()
    for c in main_commits:
        seen_shas.add(c["sha"])
        combined_commits.append({**c, "wtName": "mailbox", "branch": "dev"})

    unmerged_branches: list[dict[str, Any]] = []
    for pb in pending_branches:
        if pb["aheadCount"] <= 0:
            continue
        unmerged_branches.append(
            {
                "wtName": pb["wtName"],
                "title": pb["title"],
                "branch": pb["branch"],
                "aheadCount": pb["aheadCount"],
                "readyToMerge": pb["readyToMerge"],
                "dependsOnBranch": pb.get("dependsOnBranch") or "",
            }
        )
        for c in pb.get("commits") or []:
            if c["sha"] in seen_shas:
                continue
            seen_shas.add(c["sha"])
            combined_commits.append({**c, "wtName": pb["wtName"], "branch": pb["branch"]})

    all_updates, all_fixes, all_others = _assemble_change_lists(
        combined_commits, include_notes_and_todos=True
    )

    passed_cnt = sum(1 for g in prereq_gates if g["ok"]) + sum(
        1 for s in suites if s["status"] == "pass"
    )
    total_cnt = len(prereq_gates) + len(suites)
    ocr_suite = next((s for s in suites if s.get("id") == "ocr_review"), None)
    main_ocr_report = ocr_suite.get("ocrReport") if isinstance(ocr_suite, dict) else None
    def _render_report_markdown(
        scope_title: str,
        upd_list: list[dict[str, Any]],
        fix_list: list[dict[str, Any]],
        oth_list: list[dict[str, Any]],
        commit_total: int,
    ) -> str:
        gate_verdict = (
            f"已通过全部发版前审查 ({passed_cnt}/{total_cnt}) · 准发签名 #{src['shortHead']} ({src['sourceSig']})"
            if review_approved
            else f"发版前审查进行中/待清零 (已通过 {passed_cnt}/{total_cnt} 项)"
        )
        md: list[str] = [
            f"# MailLite {target_tag} 版本变更与发版审查报告",
            "",
            f"- **版本演进**：`{latest_tag}` ➔ `{target_tag}`（{scope_title}）",
            f"- **生成时间**：{time.strftime('%Y-%m-%d %H:%M:%S')}",
            f"- **审查结论**：{gate_verdict}",
            f"- **变更规模**：累计 {commit_total} 个提交 · 涉及 {len(committed_areas)} 个产品板块 / {len(committed_files)} 个已入库文件（`+{total_add}` / `-{total_del}` 行）",
            "",
            "## 一、本次更新了什么（新功能与体验优化）",
        ]
        if upd_list:
            for u in upd_list:
                sha_note = f" (`{u['shortSha']}`)" if u.get("shortSha") else ""
                br_note = f" [{u['source']}]" if u["source"] != "主线已装车" else ""
                md.append(f"- **[{u['scopeCn']}]** {u['title']}{sha_note}{br_note}")
        else:
            md.append("- 本范围内暂无新功能提交（纯修复或维护版本）。")

        md.extend(["", "## 二、本次修复了什么（Bug 修复与稳定性加固）"])
        if fix_list:
            for fx in fix_list:
                sha_note = f" (`{fx['shortSha']}`)" if fx.get("shortSha") else ""
                br_note = f" [{fx['source']}]" if fx["source"] != "主线已装车" else ""
                md.append(f"- **[{fx['scopeCn']}]** {fx['title']}{sha_note}{br_note}")
        else:
            md.append("- 本范围内暂无单独登记的 Bug 修复提交。")

        if oth_list:
            md.extend(["", "## 三、工程规范、文档与架构维护"])
            for ot in oth_list:
                sha_note = f" (`{ot['shortSha']}`)" if ot.get("shortSha") else ""
                br_note = f" [{ot['source']}]" if ot["source"] != "主线已装车" else ""
                md.append(f"- **[{ot['scopeCn']}]** {ot['title']}{sha_note}{br_note}")

        sec_num = "四" if oth_list else "三"
        md.extend(["", f"## {sec_num}、本次修改了软件哪些模块与文件（主线 {latest_tag}..dev）"])
        if committed_areas:
            for ar in committed_areas:
                md.append(
                    f"### {ar['areaName']}（{len(ar['files'])} 个文件 · `+{ar['additions']}` / `-{ar['deletions']}`）"
                )
                for f in ar["files"]:
                    md.append(
                        f"- [{f['status']}] `{f['path']}` — {f['desc']} (`+{f['additions']}` / `-{f['deletions']}`)"
                    )
        else:
            md.append("- 当前主线 `dev` 相对线上标签暂无已提交的文件差异。")

        if dirty_enriched:
            md.extend(["", f"### 附：主线当前尚未提交的本地修改（共 {len(dirty_enriched)} 个文件，发版前需先提交或隔离）"])
            for df in dirty_enriched:
                md.append(f"- [{df['statusCn']}] `{df['path']}` — {df['areaName']} · {df['desc']}")

        if unmerged_branches:
            md.extend(["", "## 附：子工位待合入分支防漏核对"])
            for ub in unmerged_branches:
                dep_txt = f"（前置依赖 `{ub['dependsOnBranch']}`）" if ub["dependsOnBranch"] else ""
                md.append(
                    f"- **{ub['title']}** (`{ub['branch']}`)：领先主线 `dev` **{ub['aheadCount']}** 个提交{dep_txt}"
                )

        md.extend(["", f"## 附：{total_cnt} 项发版前质量门禁核验明细"])
        for g in prereq_gates:
            mark = "PASS" if g["ok"] else "WAIT"
            md.append(f"- [{mark}] {g['title']}：{g['summary']}")
        for s in suites:
            mark = s["status"].upper()
            dur = f" ({s['durationSec']:.1f}s)" if s.get("durationSec") else ""
            md.append(f"- [{mark}] {s['title']}{dur}")

        if isinstance(main_ocr_report, dict):
            cov = main_ocr_report.get("coverage") or {}
            cnts = main_ocr_report.get("counts") or {}
            md.extend(
                [
                    "",
                    f"## 附：OpenCodeReview 增量代码审查报告（`{main_ocr_report.get('fromRef', latest_tag)}..{main_ocr_report.get('toRef', 'dev')}`）",
                    f"- **执行引擎**：{main_ocr_report.get('modeLabel', 'OpenCodeReview')}",
                    f"- **文件与规则覆盖**：已审 {cov.get('reviewedFiles', 0)}/{cov.get('totalReviewable', 0)} 个可审源码文件 · 命中 {cov.get('ruleGroupCount', 0)} 组红线规则",
                    f"- **严重度统计**：Critical `{cnts.get('critical', 0)}` · High `{cnts.get('high', 0)}` · Medium `{cnts.get('medium', 0)}` · Low `{cnts.get('low', 0)}`",
                    f"- **总体结论**：{main_ocr_report.get('summary') or '审查完成'}",
                ]
            )
            for bi in main_ocr_report.get("behaviorImpact") or []:
                md.append(f"  - 行为与兼容性影响：{bi}")
            findings = main_ocr_report.get("findings") or []
            if findings:
                md.extend(["", "### OpenCodeReview 行级发现明细"])
                for fd in findings:
                    ln_span = (
                        f"L{fd['startLine']}-L{fd['endLine']}"
                        if fd.get("endLine") and fd.get("endLine") != fd.get("startLine")
                        else f"L{fd.get('startLine', 1)}"
                    )
                    md.append(
                        f"- **[{str(fd.get('severity', 'low')).upper()} · {fd.get('category', 'other')}]** `{fd.get('path', '')}` ({ln_span})：{fd.get('content', '')}"
                    )
            else:
                md.append("- **行级缺陷**：未检出代码缺陷或项目红线违规（0 findings）。")

        return "\n".join(md) + "\n"

    main_scope = {
        "updates": main_updates,
        "fixes": main_fixes,
        "others": main_others,
        "stats": {
            "commitCount": len(main_commits),
            "updateCount": len(main_updates),
            "fixCount": len(main_fixes),
            "otherCount": len(main_others),
            "areaCount": len(committed_areas),
            "fileCount": len(committed_files),
            "additions": total_add,
            "deletions": total_del,
            "dirtyCount": len(dirty_enriched),
        },
        "markdown": _render_report_markdown(
            "主线 dev 已装车实发范围", main_updates, main_fixes, main_others, len(main_commits)
        ),
    }

    preview_scope = {
        "updates": all_updates,
        "fixes": all_fixes,
        "others": all_others,
        "stats": {
            "commitCount": len(combined_commits),
            "updateCount": len(all_updates),
            "fixCount": len(all_fixes),
            "otherCount": len(all_others),
            "areaCount": len(committed_areas),
            "fileCount": len(committed_files),
            "additions": total_add,
            "deletions": total_del,
            "dirtyCount": len(dirty_enriched),
        },
        "markdown": _render_report_markdown(
            "主线 dev + 各工位待合入分支全貌预演",
            all_updates,
            all_fixes,
            all_others,
            len(combined_commits),
        ),
    }

    return {
        "latestTag": latest_tag,
        "targetTag": target_tag,
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "committedAreas": committed_areas,
        "dirtyFiles": dirty_enriched,
        "unmergedBranches": unmerged_branches,
        "ocrReport": main_ocr_report,
        "mainline": main_scope,
        "combinedPreview": preview_scope,
    }


def build_release_gate_payload() -> dict[str, Any]:
    with _REVIEW_LOCK:
        is_rev_running = bool(_REVIEW_STATE["running"])
    with _PUBLISH_LOCK:
        is_pub_running = bool(_PUBLISH_STATE["running"])
    with _OCR_LOCK:
        is_br_ocr_running = any(bool(v.get("running")) for v in _BRANCH_OCR_CACHE.values())
    ttl = 0.45 if (is_rev_running or is_pub_running or is_br_ocr_running) else 1.5
    now_m = time.monotonic()
    with _FAST_CACHE_LOCK:
        cached_gate = _REL_GATE_CACHE.get("data")
        if cached_gate is not None and (now_m - float(_REL_GATE_CACHE.get("ts") or 0.0)) < ttl:
            return cached_gate

    tags = get_tags()
    latest_tag = tags[0] if tags else "v1.2.3"
    code_ver = get_code_version()
    src = compute_source_signature()

    todo_baskets = parse_todo()
    next_basket = next((b for b in todo_baskets if b["key"] == "next"), {"items": []})
    open_todos = [
        {
            "lineIndex": it["lineIndex"],
            "kind": it["kind"],
            "title": it["text"],
            "assigneeLabel": it["assigneeLabel"],
        }
        for it in next_basket["items"]
        if not it["done"]
    ]

    unreleased = collect_range_summary(f"{latest_tag}..dev", "Unreleased")
    commits = unreleased["commits"]
    pending_branches = collect_pending_sub_branches()
    ahead_sub_count = sum(1 for b in pending_branches if b["aheadCount"] > 0)

    clean_ok = src["branch"] == "dev" and len(src["codeDirtyFiles"]) == 0
    todo_ok = len(open_todos) == 0
    commits_ok = len(commits) > 0

    prereq_gates = [
        {
            "id": "clean_mainline",
            "title": "主线工作区干净无未提交源码 (dev)",
            "ok": clean_ok,
            "summary": (
                f"主线位于 dev (#{src['shortHead']})，0 个未保存源码文件"
                + (f"（已豁免 {', '.join(src['docDirtyFiles'])} 文档改动）" if src["docDirtyFiles"] else "")
                if clean_ok
                else (
                    f"当前主线分支为 {src['branch']}（需切回 dev）"
                    if src["branch"] != "dev"
                    else f"主线仍有 {len(src['codeDirtyFiles'])} 个未提交源码/脚本文件，请先提交或挪至子工位"
                )
            ),
            "dirtyFiles": src["codeDirtyFiles"],
        },
        {
            "id": "todo_cleared",
            "title": "TODO.md「本趟班车」待办项全部清零",
            "ok": todo_ok,
            "summary": (
                "本趟班车计划已全部完成 [x]"
                if todo_ok
                else f"本趟班车还有 {len(open_todos)} 项未完成，可直接在下方勾选完成或推迟至暂存箱"
            ),
            "openTodos": open_todos,
        },
        {
            "id": "has_commits",
            "title": f"主线 dev 已有领先 {latest_tag} 的待发布提交",
            "ok": commits_ok,
            "summary": (
                f"已就绪 {len(commits)} 个待发布提交（对比 {latest_tag}..dev）"
                if commits_ok
                else (
                    f"当前 dev 与 {latest_tag} 尚无新提交；检测到上方有 {ahead_sub_count} 个子工位分支待合入主线"
                    if ahead_sub_count > 0
                    else f"当前 dev 与线上 {latest_tag} 完全一致，尚无可发布的新提交"
                )
            ),
            "commitCount": len(commits),
            "commits": commits[:20],
        },
    ]

    # 若当前主线 HEAD 已在磁盘缓存过 OpenCodeReview 报告，进程重启后自动无损恢复该项门禁结果
    if src["headSha"]:
        with _REVIEW_LOCK:
            for s in _REVIEW_STATE["suites"]:
                if s["id"] == "ocr_review" and s["status"] == "idle" and s.get("ocrReport") is None:
                    persisted_main_ocr = _load_persisted_ocr_report(f"{latest_tag}..dev", src["headSha"])
                    if isinstance(persisted_main_ocr, dict):
                        s["ocrReport"] = persisted_main_ocr
                        s["status"] = "pass" if persisted_main_ocr.get("verdict") == "pass" else "fail"
                        s["output"] = _format_ocr_console_log(persisted_main_ocr)

    with _REVIEW_LOCK:
        suites_copy = [dict(s) for s in _REVIEW_STATE["suites"]]
        review_running = bool(_REVIEW_STATE["running"])
        running_suite = str(_REVIEW_STATE["runningSuite"])
        started_at = str(_REVIEW_STATE["startedAt"])
        finished_at = str(_REVIEW_STATE["finishedAt"])
        approved_sig = str(_REVIEW_STATE["approvedSourceSig"])
        approved_head = str(_REVIEW_STATE["approvedHead"])
        approved_at = str(_REVIEW_STATE["approvedAt"])
        review_note = str(_REVIEW_STATE["note"])
    all_prereqs_ok = clean_ok and todo_ok and commits_ok
    all_suites_ok = all(s["status"] == "pass" for s in suites_copy)
    sig_matched = bool(approved_sig) and approved_sig == src["sourceSig"]
    review_approved = all_prereqs_ok and all_suites_ok and sig_matched

    blocking_reasons: list[str] = []
    if not clean_ok:
        blocking_reasons.append(f"主线 dev 仍有 {len(src['codeDirtyFiles'])} 个未提交源码文件")
    if not todo_ok:
        blocking_reasons.append(f"TODO.md 本趟班车还有 {len(open_todos)} 项未完成待办")
    if not commits_ok:
        blocking_reasons.append(f"主线 dev 尚无领先 {latest_tag} 的待发布提交（请先合入已完工的子工位分支）")
    unpassed_suites = [s["title"] for s in suites_copy if s["status"] != "pass"]
    if unpassed_suites:
        blocking_reasons.append(f"还有 {len(unpassed_suites)} 项自动化编译/单测/红线审计未通过")
    elif not sig_matched:
        blocking_reasons.append("主线源码树在测试后发生了变更（或上次测试时含未提交改动），需在干净主线下重新运行一次审查确认")

    has_feat = any(c["category"] == "feat" for c in commits)
    rec_bump = "minor" if has_feat else "patch"
    version_options = [
        {
            "bump": "patch",
            "tag": next_semver(latest_tag, "patch"),
            "label": "Patch 补丁修订版",
            "desc": "仅包含 Bug 修复、协议兼容与安全加固，向下完全兼容",
            "recommended": rec_bump == "patch",
        },
        {
            "bump": "minor",
            "tag": next_semver(latest_tag, "minor"),
            "label": "Minor 功能迭代版",
            "desc": "包含新功能、UI 视觉升级或桌面端/移动端新特性",
            "recommended": rec_bump == "minor",
        },
        {
            "bump": "major",
            "tag": next_semver(latest_tag, "major"),
            "label": "Major 架构大版本",
            "desc": "重大架构升级或不兼容变更",
            "recommended": False,
        },
    ]

    unreleased_cl = read_unreleased_changelog()
    draft_cl = generate_bilingual_changelog_draft(commits)

    with _PUBLISH_LOCK:
        pub_snapshot = {
            "running": bool(_PUBLISH_STATE["running"]),
            "targetVersion": str(_PUBLISH_STATE["targetVersion"]),
            "startedAt": str(_PUBLISH_STATE["startedAt"]),
            "finishedAt": str(_PUBLISH_STATE["finishedAt"]),
            "done": bool(_PUBLISH_STATE["done"]),
            "publishedTag": str(_PUBLISH_STATE["publishedTag"]),
            "error": str(_PUBLISH_STATE["error"]),
            "steps": [dict(st) for st in _PUBLISH_STATE["steps"]],
        }

    passed_total = sum(1 for g in prereq_gates if g["ok"]) + sum(1 for s in suites_copy if s["status"] == "pass")

    gate_payload = {
        "generatedAt": time.strftime("%H:%M:%S"),
        "latestTag": latest_tag,
        "codeVersion": code_ver,
        "source": src,
        "pendingBranches": pending_branches,
        "prereqGates": prereq_gates,
        "suites": suites_copy,
        "ocrCapability": detect_ocr_capability(),
        "passedCount": passed_total,
        "totalChecks": len(prereq_gates) + len(suites_copy),
        "allPrereqsOk": all_prereqs_ok,
        "allSuitesOk": all_suites_ok,
        "sigMatched": sig_matched,
        "reviewApproved": review_approved,
        "blockingReasons": blocking_reasons,
        "reviewRun": {
            "running": review_running,
            "runningSuite": running_suite,
            "startedAt": started_at,
            "finishedAt": finished_at,
            "approvedSourceSig": approved_sig,
            "approvedHead": approved_head,
            "approvedAt": approved_at,
            "note": review_note,
        },
        "versionOptions": version_options,
        "recommendedTag": next_semver(latest_tag, rec_bump),
        "changelog": {
            "content": unreleased_cl,
            "hasContent": bool(unreleased_cl.strip()),
            "draft": draft_cl,
        },
        "formula": get_formula_sync_status(latest_tag),
        "publishRun": pub_snapshot,
        "releaseReport": build_release_report_digest(
            latest_tag=latest_tag,
            target_tag=next_semver(latest_tag, rec_bump),
            unreleased=unreleased,
            next_basket=next_basket,
            src=src,
            pending_branches=pending_branches,
            prereq_gates=prereq_gates,
            suites=suites_copy,
            review_approved=review_approved,
        ),
    }
    with _FAST_CACHE_LOCK:
        _REL_GATE_CACHE["ts"] = time.monotonic()
        _REL_GATE_CACHE["data"] = gate_payload
    return gate_payload


def _run_shell_step(cmd_str: str, timeout: float = 420.0) -> tuple[bool, str]:
    env = _clean_user_env()
    env["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:{Path.home() / '.local/bin'}:{env.get('PATH', '/usr/bin:/bin')}"
    try:
        proc = subprocess.run(
            ["/bin/zsh", "-c", cmd_str],
            cwd=str(ROOT_DIR),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        combined = ((proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")).strip()
        if len(combined) > 24_000:
            combined = "... [前部日志已折叠] ...\n" + combined[-24_000:]
        return (proc.returncode == 0, combined)
    except subprocess.TimeoutExpired:
        return (False, f"执行超时（超过 {int(timeout)} 秒）")
    except Exception as exc:
        return (False, f"执行异常: {exc}")


def _audit_lite_binary_zero_outbound() -> tuple[bool, str]:
    ok, build_out = _run_shell_step("make build-both", timeout=300.0)
    if not ok:
        return (False, build_out or "make build-both 编译失败")
    lite_bin = ROOT_DIR / "bin" / "mailbox-hub-lite"
    if not lite_bin.is_file():
        return (False, f"{build_out}\n\n[FAIL] 未找到编译产物 ./bin/mailbox-hub-lite")
    raw_bytes = lite_bin.read_bytes()
    leaked: list[str] = []
    for tok in FORBIDDEN_LITE_TOKENS:
        if tok in raw_bytes:
            leaked.append(tok.decode("utf-8"))
    if leaked:
        return (
            False,
            f"{build_out}\n\n[FAIL] Lite 纯收件版二进制检出禁止的非 IMAP 外联符号: {', '.join(leaked)}",
        )
    size_mb = len(raw_bytes) / (1024 * 1024)
    summary = (
        f"{build_out}\n\n"
        f"[PASS] ./bin/mailbox-hub-lite ({size_mb:.2f} MB) 字节级扫描通过：零 translate.google / api.telegram.org / api.day.app / net/smtp 符号！"
    )
    return (True, summary.strip())


def _is_safe_git_ref(ref: str) -> bool:
    return (
        bool(ref)
        and not ref.startswith("-")
        and ".." not in ref
        and bool(re.fullmatch(r"[A-Za-z0-9_./\-~^]+", ref))
    )


def _find_ocr_bin() -> str:
    for cand in ("/opt/homebrew/bin/ocr", "/usr/local/bin/ocr"):
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return shutil.which("ocr") or ""


def _find_agy_bin() -> str:
    home_agy = str(Path.home() / ".local" / "bin" / "agy")
    for cand in (home_agy, "/opt/homebrew/bin/agy", "/usr/local/bin/agy"):
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return shutil.which("agy") or ""


def detect_ocr_capability(force: bool = False) -> dict[str, Any]:
    now = time.monotonic()
    with _OCR_LOCK:
        cached = _OCR_CAP_CACHE.get("data")
        if not force and cached is not None and (now - float(_OCR_CAP_CACHE.get("ts") or 0.0)) < 45.0:
            return dict(cached)

    ocr_bin = _find_ocr_bin()
    agy_bin = _find_agy_bin()
    rule_count = 0
    if OCR_RULE_PATH.is_file():
        try:
            rule_json = json.loads(OCR_RULE_PATH.read_text(encoding="utf-8"))
            if isinstance(rule_json, list):
                rule_count = len(rule_json)
            elif isinstance(rule_json, dict) and isinstance(rule_json.get("rules"), list):
                rule_count = len(rule_json["rules"])
        except Exception:
            rule_count = 0

    ocr_version = ""
    native_ready = False
    native_reason = ""
    env = _clean_user_env()
    env["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:{Path.home() / '.local/bin'}:{env.get('PATH', '/usr/bin:/bin')}"

    if ocr_bin:
        try:
            ver_proc = subprocess.run(
                [ocr_bin, "--version"],
                cwd=str(ROOT_DIR),
                env=env,
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            ocr_version = (ver_proc.stdout or ver_proc.stderr or "").strip().splitlines()[0][:64]
        except Exception:
            ocr_version = "ocr"

        try:
            llm_proc = subprocess.run(
                [ocr_bin, "llm", "test"],
                cwd=str(ROOT_DIR),
                env=env,
                capture_output=True,
                text=True,
                timeout=3.5,
                check=False,
            )
            if llm_proc.returncode == 0:
                native_ready = True
            else:
                native_reason = ((llm_proc.stderr or llm_proc.stdout or "").strip().splitlines() or ["未配置独立 OCR API Key"])[0]
        except Exception as exc:
            native_reason = str(exc)

    if ocr_bin and native_ready:
        mode = "native"
        mode_label = f"Native 原生管道 ({ocr_version or 'ocr'} + .opencodereview/rule.json)"
    elif ocr_bin and agy_bin:
        mode = "delegate"
        mode_label = f"Delegate 宿主委派 ({ocr_version or 'ocr'} 规则筛选 + 宿主 agy 模型)"
    elif agy_bin:
        mode = "agy_fallback"
        mode_label = "宿主 agy 模型直审 (.opencodereview/rule.json)"
    else:
        mode = "unavailable"
        mode_label = "未检测到 ocr 或 agy 可执行文件"

    cap = {
        "available": mode != "unavailable",
        "mode": mode,
        "modeLabel": mode_label,
        "ocrBin": ocr_bin,
        "ocrVersion": ocr_version,
        "agyBin": agy_bin,
        "nativeReady": native_ready,
        "nativeNote": native_reason,
        "ruleFileExists": OCR_RULE_PATH.is_file(),
        "ruleCount": rule_count,
    }
    with _OCR_LOCK:
        _OCR_CAP_CACHE["ts"] = now
        _OCR_CAP_CACHE["data"] = dict(cap)
    return cap


def _extract_json_object_from_text(raw_text: str) -> dict[str, Any] | None:
    txt = (raw_text or "").strip()
    if not txt:
        return None
    try:
        parsed = json.loads(txt)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass

    for m in re.finditer(r"```(?:json)?\s*(\{.*?\})\s*```", txt, flags=re.DOTALL | re.IGNORECASE):
        try:
            parsed = json.loads(m.group(1))
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            continue

    decoder = json.JSONDecoder()
    best_candidate: dict[str, Any] | None = None
    idx = 0
    while True:
        brace_pos = txt.find("{", idx)
        if brace_pos < 0:
            break
        try:
            obj, _ = decoder.raw_decode(txt, brace_pos)
            if isinstance(obj, dict):
                if "findings" in obj or "summary" in obj or "comments" in obj or "issues" in obj:
                    return obj
                if best_candidate is None:
                    best_candidate = obj
        except Exception:
            pass
        idx = brace_pos + 1
    return best_candidate


def _normalize_ocr_findings(
    raw_findings: Any,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    sev_order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    valid_cats = {
        "bug",
        "security",
        "performance",
        "maintainability",
        "test",
        "style",
        "documentation",
        "other",
    }
    counts = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    normalized: list[dict[str, Any]] = []

    if not isinstance(raw_findings, list):
        return (normalized, counts)

    for item in raw_findings:
        if not isinstance(item, dict):
            continue
        path_val = str(item.get("path") or item.get("file") or item.get("file_path") or "").strip()
        content_val = str(
            item.get("content") or item.get("message") or item.get("description") or item.get("body") or ""
        ).strip()
        if not path_val and not content_val:
            continue

        sev_raw = str(item.get("severity") or item.get("level") or "low").strip().lower()
        if sev_raw in ("blocker", "fatal", "p0"):
            sev = "critical"
        elif sev_raw in ("error", "major", "p1"):
            sev = "high"
        elif sev_raw in ("warning", "warn", "moderate", "p2"):
            sev = "medium"
        elif sev_raw in sev_order:
            sev = sev_raw
        else:
            sev = "low"

        cat_raw = str(item.get("category") or item.get("type") or "other").strip().lower()
        cat = cat_raw if cat_raw in valid_cats else "other"

        try:
            start_ln = max(1, int(item.get("start_line") or item.get("startLine") or item.get("line") or 1))
        except Exception:
            start_ln = 1
        try:
            end_ln = max(start_ln, int(item.get("end_line") or item.get("endLine") or start_ln))
        except Exception:
            end_ln = start_ln

        rule_ref = str(item.get("rule_ref") or item.get("ruleRef") or item.get("rule") or "").strip()
        _, area_nm, file_desc = describe_area_and_file(path_val) if path_val else ("core", "综合", "")

        counts[sev] += 1
        normalized.append(
            {
                "path": path_val or "(全局变更)",
                "areaName": area_nm,
                "fileDesc": file_desc,
                "startLine": start_ln,
                "endLine": end_ln,
                "severity": sev,
                "category": cat,
                "ruleRef": rule_ref,
                "content": content_val or "请核查该处代码变更是否符合红线约定。",
            }
        )

    normalized.sort(key=lambda x: (sev_order.get(x["severity"], 9), x["path"], x["startLine"]))
    return (normalized, counts)


def _format_ocr_console_log(report: dict[str, Any]) -> str:
    cov = report.get("coverage") or {}
    cnts = report.get("counts") or {}
    verdict = "PASS (零阻断级缺陷)" if report.get("verdict") == "pass" else "FAIL (检出阻断级缺陷，需修复后重审)"
    lines = [
        f"[OpenCodeReview] 审查区间: {report.get('fromRef')}..{report.get('toRef')} (HEAD #{report.get('shortHead', '')})",
        f"[执行引擎] {report.get('modeLabel')}",
        f"[规则与覆盖] 可审源码 {cov.get('reviewedFiles', 0)}/{cov.get('totalReviewable', 0)} 个文件 (排除非源码/日志 {cov.get('excludedFiles', 0)} 个) · 命中 {cov.get('ruleGroupCount', 0)} 组规则",
        f"[严重度统计] Critical={cnts.get('critical', 0)} | High={cnts.get('high', 0)} | Medium={cnts.get('medium', 0)} | Low={cnts.get('low', 0)}",
        f"[门禁判定] {verdict}",
        f"[总体结论] {report.get('summary') or '已完成增量代码审查'}",
    ]
    impacts = report.get("behaviorImpact") or []
    if impacts:
        lines.append("")
        lines.append("--- 变更行为与兼容性影响 ---")
        for imp in impacts:
            lines.append(f"  * {imp}")

    findings = report.get("findings") or []
    if findings:
        lines.append("")
        lines.append(f"--- 行级审查发现 ({len(findings)} 项) ---")
        for idx, fd in enumerate(findings, 1):
            span = (
                f"L{fd['startLine']}-L{fd['endLine']}"
                if fd["endLine"] != fd["startLine"]
                else f"L{fd['startLine']}"
            )
            r_tag = f" [{fd['ruleRef']}]" if fd.get("ruleRef") else ""
            lines.append(
                f"  {idx}. [{fd['severity'].upper()}/{fd['category']}]{r_tag} {fd['path']}:{span} — {fd['content']}"
            )
    else:
        lines.append("")
        lines.append("[OK] 未检出任何代码缺陷或 .opencodereview/rule.json 红线违例。")

    skipped = cov.get("skippedFiles") or []
    if skipped:
        lines.append("")
        lines.append("--- 单轮体积预算折叠/跳过说明 ---")
        for sk in skipped:
            lines.append(f"  - {sk}")
    return "\n".join(lines)


def _persist_ocr_report_cache(range_key: str, head_sha: str, report: dict[str, Any]) -> None:
    try:
        OCR_CACHE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "__", range_key)
        out_file = OCR_CACHE_DIR / f"{safe_name}__{head_sha[:8] or 'head'}.json"
        tmp_file = OCR_CACHE_DIR / f".{safe_name}.{secrets.token_hex(4)}.tmp"
        fd = os.open(str(tmp_file), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        os.replace(tmp_file, out_file)
    except Exception:
        pass


def _load_persisted_ocr_report(range_key: str, head_sha: str) -> dict[str, Any] | None:
    if not head_sha:
        return None
    try:
        safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "__", range_key)
        cand = OCR_CACHE_DIR / f"{safe_name}__{head_sha[:8]}.json"
        if not cand.is_file():
            return None
        obj = json.loads(cand.read_text(encoding="utf-8", errors="replace"))
        if isinstance(obj, dict) and str(obj.get("headSha") or "").startswith(head_sha[:8]):
            return obj
    except Exception:
        return None
    return None

def run_open_code_review_range(from_ref: str, to_ref: str) -> tuple[bool, str, dict[str, Any] | None]:
    """
    严格按 AGENTS.md 第 3.3 节与 .opencodereview/rule.json 执行增量代码红线审查：
    - 若本机已配置独立 OCR 模型凭据 (`ocr llm test` 通过)，优先运行原生 `ocr review --audience agent --format json`；
    - 否则无缝启用 `open-code-review-delegate` 管道：由 `ocr delegate preview/rule` 筛选文件并合并项目红线规则，
      交由宿主 `agy` 模型在只读沙箱中单轮完成结构化行级缺陷审查（零额外 API Key 要求，100% 继承宿主模型与思考强度）。
    """
    if not _is_safe_git_ref(from_ref) or not _is_safe_git_ref(to_ref):
        return (False, f"[FAIL] 非法的 Git 引用区间: {from_ref}..{to_ref}", None)

    to_sha = run_git(["rev-parse", "--verify", to_ref]).strip()
    from_sha = run_git(["rev-parse", "--verify", from_ref]).strip()
    if not to_sha or not from_sha:
        return (False, f"[FAIL] 无法解析 Git 引用: {from_ref} 或 {to_ref}", None)
    short_head = to_sha[:7]

    cap = detect_ocr_capability(force=False)
    if not cap["available"]:
        return (False, "[FAIL] 本机未检测到 ocr 或 agy CLI，无法执行 OpenCodeReview 自动化审查。", None)

    env = _clean_user_env()
    env["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:{Path.home() / '.local/bin'}:{env.get('PATH', '/usr/bin:/bin')}"
    exclude_csv = "web/package-lock.json,go.sum,Formula/*.rb,CHANGELOG.md,TODO.md"

    # 路径 A：若独立 OCR Provider 已就绪，优先跑原生 ocr review JSON 管道
    if cap["mode"] == "native" and cap["ocrBin"]:
        try:
            OCR_CACHE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
            native_out_path = OCR_CACHE_DIR / f"native_{secrets.token_hex(6)}.json"
            proc = subprocess.run(
                [
                    cap["ocrBin"],
                    "review",
                    "--audience",
                    "agent",
                    "--from",
                    from_ref,
                    "--to",
                    to_ref,
                    "--exclude",
                    exclude_csv,
                    "--analysis",
                    "--format",
                    "json",
                    "--output",
                    str(native_out_path),
                ],
                cwd=str(ROOT_DIR),
                env=env,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300.0,
                check=False,
            )
            raw_json_str = ""
            if native_out_path.is_file():
                raw_json_str = native_out_path.read_text(encoding="utf-8", errors="replace")
                native_out_path.unlink(missing_ok=True)
            else:
                raw_json_str = proc.stdout or ""

            parsed_native = _extract_json_object_from_text(raw_json_str)
            if proc.returncode == 0 and isinstance(parsed_native, dict):
                raw_list = (
                    parsed_native.get("findings")
                    or parsed_native.get("comments")
                    or parsed_native.get("issues")
                    or []
                )
                findings, counts = _normalize_ocr_findings(raw_list)
                blocking = counts["critical"] + counts["high"]
                verdict = "pass" if blocking == 0 else "fail"
                summary_txt = str(
                    parsed_native.get("summary")
                    or parsed_native.get("overview")
                    or (
                        f"原生 OpenCodeReview 审查通过（检出 {len(findings)} 条中低风险建议，0 阻断缺陷）"
                        if blocking == 0
                        else f"原生 OpenCodeReview 检出 {blocking} 个高危/阻断级缺陷，需修复后再发布"
                    )
                ).strip()
                report = {
                    "mode": "native",
                    "modeLabel": cap["modeLabel"],
                    "fromRef": from_ref,
                    "toRef": to_ref,
                    "headSha": to_sha,
                    "shortHead": short_head,
                    "reviewedAt": time.strftime("%H:%M:%S"),
                    "verdict": verdict,
                    "summary": summary_txt,
                    "behaviorImpact": [],
                    "counts": counts,
                    "findings": findings,
                    "coverage": {
                        "totalFiles": int(parsed_native.get("total_files") or len(findings)),
                        "totalReviewable": int(parsed_native.get("reviewable_count") or len(findings)),
                        "reviewedFiles": int(parsed_native.get("reviewed_files") or len(findings)),
                        "excludedFiles": int(parsed_native.get("excluded_count") or 0),
                        "ruleGroupCount": cap["ruleCount"],
                        "skippedFiles": [],
                    },
                }
                _persist_ocr_report_cache(f"{from_ref}..{to_ref}", to_sha, report)
                return (blocking == 0, _format_ocr_console_log(report), report)
        except Exception:
            pass
        # 若原生模式因临时凭证失效失败且本机有 agy，自动回退到 delegate 模式继续完成审查
        if not cap["agyBin"]:
            return (False, "[FAIL] 原生 ocr review 执行失败，且未找到 agy 宿主委派回退。", None)

    # 路径 B：open-code-review-delegate 标准委派管道（ocr delegate preview + rule + agy 只读沙箱单轮审查）
    ocr_bin = cap["ocrBin"]
    agy_bin = cap["agyBin"]
    if not agy_bin:
        return (False, "[FAIL] 未找到宿主 agy CLI，无法运行 open-code-review-delegate 审查。", None)

    merge_base = run_git(["merge-base", from_ref, to_ref]).strip() or from_sha
    total_files = 0
    excluded_count = 0
    reviewable_files: list[dict[str, Any]] = []
    rule_groups: list[dict[str, Any]] = []

    if ocr_bin:
        prev_proc = subprocess.run(
            [
                ocr_bin,
                "delegate",
                "preview",
                "--format",
                "json",
                "--from",
                from_ref,
                "--to",
                to_ref,
                "--exclude",
                exclude_csv,
            ],
            cwd=str(ROOT_DIR),
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20.0,
            check=False,
        )
        if prev_proc.returncode != 0:
            err_msg = (prev_proc.stderr or prev_proc.stdout or "ocr delegate preview 执行失败").strip()
            return (False, f"[FAIL] ocr delegate preview 失败: {err_msg}", None)
        try:
            prev_data = json.loads(prev_proc.stdout)
        except Exception as exc:
            return (False, f"[FAIL] 解析 ocr delegate preview JSON 失败: {exc}", None)

        merge_base = str(prev_data.get("merge_base") or merge_base).strip()
        total_files = int(prev_data.get("total_files") or 0)
        excluded_count = int(prev_data.get("excluded_count") or 0)
        for rf in prev_data.get("reviewable_files") or []:
            p = str(rf.get("path") or "").strip()
            if p and not p.startswith("-") and ".." not in Path(p).parts:
                reviewable_files.append(
                    {
                        "path": p,
                        "status": str(rf.get("status") or "modified"),
                        "insertions": int(rf.get("insertions") or 0),
                        "deletions": int(rf.get("deletions") or 0),
                    }
                )

        if reviewable_files:
            rule_proc = subprocess.run(
                [
                    ocr_bin,
                    "delegate",
                    "rule",
                    "--format",
                    "json",
                    "--from",
                    from_ref,
                    "--to",
                    to_ref,
                    *[rf["path"] for rf in reviewable_files],
                ],
                cwd=str(ROOT_DIR),
                env=env,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=20.0,
                check=False,
            )
            if rule_proc.returncode == 0:
                try:
                    rule_data = json.loads(rule_proc.stdout)
                    rule_groups = list(rule_data.get("groups") or [])
                except Exception:
                    rule_groups = []
    else:
        numstat_out = run_git(["diff", "--numstat", f"{merge_base}..{to_ref}"])
        for ln in numstat_out.splitlines():
            parts = ln.split("\t")
            if len(parts) < 3:
                continue
            p = parts[2].strip()
            total_files += 1
            if p in ("web/package-lock.json", "go.sum", "CHANGELOG.md", "TODO.md") or p.startswith("Formula/"):
                excluded_count += 1
                continue
            if p and not p.startswith("-") and ".." not in Path(p).parts:
                reviewable_files.append(
                    {
                        "path": p,
                        "status": "modified",
                        "insertions": int(parts[0]) if parts[0].isdigit() else 0,
                        "deletions": int(parts[1]) if parts[1].isdigit() else 0,
                    }
                )

    if not reviewable_files:
        empty_report = {
            "mode": "delegate",
            "modeLabel": cap["modeLabel"],
            "fromRef": from_ref,
            "toRef": to_ref,
            "headSha": to_sha,
            "shortHead": short_head,
            "reviewedAt": time.strftime("%H:%M:%S"),
            "verdict": "pass",
            "summary": (
                f"区间 {from_ref}..{to_ref} 当前无可审查源码变更"
                + (f"（已自动排除 {excluded_count} 个文档/锁文件）" if excluded_count else "（两个引用指向相同源码树）")
            ),
            "behaviorImpact": [],
            "counts": {"critical": 0, "high": 0, "medium": 0, "low": 0},
            "findings": [],
            "coverage": {
                "totalFiles": total_files,
                "totalReviewable": 0,
                "reviewedFiles": 0,
                "excludedFiles": excluded_count,
                "ruleGroupCount": len(rule_groups) or cap["ruleCount"],
                "skippedFiles": [],
            },
        }
        return (True, _format_ocr_console_log(empty_report), empty_report)

    # 核心产品代码优先分配完整 Diff 预算，超长辅助脚本智能保留首尾关键 Hunk 并如实记录覆盖率
    def _file_priority(item: dict[str, Any]) -> tuple[int, int]:
        p = item["path"]
        if p.startswith(("cmd/", "internal/", "desktop/", "web/src/")) or p in (
            "Makefile",
            "Dockerfile",
            "install.sh",
        ):
            return (0, item["insertions"] + item["deletions"])
        return (1, item["insertions"] + item["deletions"])

    ordered_files = sorted(reviewable_files, key=_file_priority)
    max_total_chars = 82_000
    used_chars = 0
    reviewed_count = 0
    skipped_notes: list[str] = []
    diff_sections: list[str] = []

    for rf in ordered_files:
        rel_p = rf["path"]
        if is_sensitive_path(rel_p):
            skipped_notes.append(f"{rel_p} (命中敏感凭据保护护栏，已屏蔽内容)")
            continue
        raw_diff = run_git(
            [
                "--no-pager",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--unified=3",
                f"{merge_base}..{to_ref}",
                "--",
                rel_p,
            ],
            timeout=10.0,
        )
        if not raw_diff.strip():
            reviewed_count += 1
            continue

        is_core = _file_priority(rf)[0] == 0
        per_file_cap = 36_000 if is_core else 18_000
        remaining = max_total_chars - used_chars
        if remaining < 1200:
            skipped_notes.append(f"{rel_p} (+{rf['insertions']}/-{rf['deletions']}，超出单轮总上下文预算，可点「在 Tern 交互深度审查」补审)")
            continue

        cap_here = min(per_file_cap, remaining)
        if len(raw_diff) > cap_here:
            head_part = raw_diff[: int(cap_here * 0.72)]
            tail_part = raw_diff[-int(cap_here * 0.24) :]
            omitted_chars = len(raw_diff) - len(head_part) - len(tail_part)
            chunk = (
                f"{head_part}\n"
                f"... [单文件 Diff 超长，中间约 {omitted_chars} 字符已折叠；重点已保留首尾 Hunk] ...\n"
                f"{tail_part}"
            )
            skipped_notes.append(f"{rel_p} (超大文件 +{rf['insertions']}/-{rf['deletions']}，已抽样首尾 {cap_here} 字符审查)")
        else:
            chunk = raw_diff

        diff_sections.append(f"### FILE: {rel_p} ({rf['status']}, +{rf['insertions']}/-{rf['deletions']})\n```diff\n{chunk}\n```")
        used_chars += len(chunk)
        reviewed_count += 1

    rules_text_blocks: list[str] = []
    if rule_groups:
        for grp in rule_groups:
            g_files = ", ".join(grp.get("files") or [])
            rules_text_blocks.append(
                f"- 规则组 #{grp.get('group_id')} (来源: {grp.get('source')}, 匹配: `{grp.get('pattern')}`, 涉及文件: {g_files}):\n{grp.get('rule', '').strip()}"
            )
    elif OCR_RULE_PATH.is_file():
        rules_text_blocks.append(OCR_RULE_PATH.read_text(encoding="utf-8", errors="replace"))

    commit_subjects = run_git(["log", "--no-merges", "--format=- %h %s", f"{merge_base}..{to_ref}"]).strip()

    prompt_parts = [
        "你是 MailLite 项目的 OpenCodeReview (open-code-review-delegate) 发版门禁代码审查引擎。",
        "【硬性执行约束】下方已完整内联本次增量区间的提交记录、ocr delegate rule 合并红线规则以及 git diff 补丁。请勿调用任何工具、终端命令或文件读取工具，直接在单轮内完成推理并仅输出一个 JSON 对象！",
        "",
        f"## 审查范围：`{from_ref}..{to_ref}` (merge_base: `{merge_base[:8]}`, target HEAD: `{short_head}`)",
        commit_subjects or "(无提交说明)",
        "",
        "## 必须严格执行的项目红线与系统审查规则（来自 `.opencodereview/rule.json` 与 OCR Delegate）",
        "\n\n".join(rules_text_blocks) if rules_text_blocks else "重点审查并发安全、资源泄漏、命令/路径注入、XSS 以及 Lite 纯收件版零非 IMAP 外联隔离。",
        "",
        "## 审查判定准则",
        "1. 仅报告本次增量变更引入或直接暴露的真实缺陷：安全漏洞（XSS/CSRF/命令注入/路径穿越/明文密钥）、并发竞态与死锁、连接/句柄/定时器泄漏、关键错误处理遗漏、前端状态错乱，或违反 MailLite 双版本隔离红线（Lite 版混入 translate.google / api.telegram.org / api.day.app / net/smtp）。",
        "2. 严禁凑数：忽略纯主观命名、代码格式化或无实质风险的风格偏好；若代码质量合格、无真实缺陷，`findings` 必须返回空数组 `[]`。",
        "3. `start_line` 与 `end_line` 必须对应变更后新文件（Diff `+` 侧）的真实整数行号（>= 1）。",
        "4. `severity` 仅限 `critical` | `high` | `medium` | `low`（其中 critical/high 代表必须阻断发版的真实 Bug、安全漏洞或红线违规；medium/low 代表非阻断改进建议）。",
        "5. `category` 仅限 `bug` | `security` | `performance` | `maintainability` | `test` | `style` | `documentation` | `other`。",
        "6. 所有文字（`summary`、`behavior_impact`、`findings[].content`）必须使用简明、准确、可落地的简体中文。",
        "",
        "## 输出 JSON 格式（仅输出此 JSON，不要附加多余寒暄）",
        '```json\n{\n  "summary": "一句话总结本次增量代码质量与红线合规结论",\n  "behavior_impact": [\n    "简要说明本次已提交代码对用户交互、接口契约或双版本构建的实际影响（1~3条）"\n  ],\n  "findings": [\n    {\n      "path": "相对路径",\n      "start_line": 1,\n      "end_line": 1,\n      "severity": "high",\n      "category": "bug",\n      "rule_ref": "命中的规则域简述",\n      "content": "具体问题根因、触发条件与修复方式"\n    }\n  ]\n}\n```',
        "",
        "## 待审查增量 Git Diff 补丁",
        "\n\n".join(diff_sections) if diff_sections else "(无可见文本行级差异)",
    ]
    full_prompt = "\n".join(prompt_parts)

    try:
        with _AGY_EXEC_SEMAPHORE:
            agy_proc = subprocess.run(
                [
                    agy_bin,
                    "-p",
                    full_prompt,
                    "--disable-slash-commands",
                    "--sandbox",
                    "--output-format",
                    "json",
                    "--print-timeout",
                    "300s",
                ],
                cwd=str(ROOT_DIR),
                env=env,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=315.0,
                check=False,
            )
    except subprocess.TimeoutExpired:
        return (False, "[FAIL] OpenCodeReview (agy delegate) 单轮审查超时 (>315s)，请点击「在 Tern 交互深审」分批审阅。", None)
    except Exception as exc:
        return (False, f"[FAIL] 调用宿主 agy 执行 OpenCodeReview 异常: {exc}", None)

    outer_obj = _extract_json_object_from_text(agy_proc.stdout or "")
    response_text = ""
    if isinstance(outer_obj, dict) and "response" in outer_obj:
        response_text = str(outer_obj.get("response") or "")
        if outer_obj.get("status") == "ERROR" and not response_text.strip():
            err_detail = str(outer_obj.get("error") or agy_proc.stderr or "未知 CLI 错误").strip()
            return (False, f"[FAIL] OpenCodeReview 宿主模型返回错误: {err_detail}", None)
    else:
        response_text = (agy_proc.stdout or "").strip()

    review_obj = _extract_json_object_from_text(response_text)
    if not isinstance(review_obj, dict):
        preview_tail = (response_text or agy_proc.stderr or "")[-800:].strip()
        return (
            False,
            f"[FAIL] OpenCodeReview 未能解析出结构化 JSON 结果（原始输出尾部）：\n{preview_tail}",
            None,
        )

    findings, counts = _normalize_ocr_findings(review_obj.get("findings") or [])
    blocking = counts["critical"] + counts["high"]
    verdict = "pass" if blocking == 0 else "fail"
    raw_impacts = review_obj.get("behavior_impact") or review_obj.get("behaviorImpact") or []
    impacts = [str(x).strip() for x in raw_impacts if str(x).strip()][:5] if isinstance(raw_impacts, list) else []
    summary_txt = str(review_obj.get("summary") or "").strip() or (
        f"OpenCodeReview 增量审查通过（已审 {reviewed_count}/{len(reviewable_files)} 个文件，0 个阻断级缺陷）"
        if blocking == 0
        else f"OpenCodeReview 检出 {blocking} 个高危/阻断级缺陷，请修复后再解锁发布"
    )

    report = {
        "mode": "delegate",
        "modeLabel": cap["modeLabel"],
        "fromRef": from_ref,
        "toRef": to_ref,
        "mergeBase": merge_base[:8],
        "headSha": to_sha,
        "shortHead": short_head,
        "reviewedAt": time.strftime("%H:%M:%S"),
        "verdict": verdict,
        "summary": summary_txt,
        "behaviorImpact": impacts,
        "counts": counts,
        "findings": findings,
        "coverage": {
            "totalFiles": total_files,
            "totalReviewable": len(reviewable_files),
            "reviewedFiles": reviewed_count,
            "excludedFiles": excluded_count,
            "ruleGroupCount": len(rule_groups) or cap["ruleCount"],
            "skippedFiles": skipped_notes,
        },
    }
    _persist_ocr_report_cache(f"{from_ref}..{to_ref}", to_sha, report)
    return (blocking == 0, _format_ocr_console_log(report), report)


def start_branch_ocr_run(from_ref: str, to_ref: str) -> dict[str, Any]:
    """在后台对子工位待合入分支 (如 dev..fix/hotfix) 执行独立 OpenCodeReview 增量准入审查"""
    clean_from = (from_ref or "dev").strip()
    clean_to = (to_ref or "").strip()
    if not _is_safe_git_ref(clean_from) or not _is_safe_git_ref(clean_to):
        return {"ok": False, "error": "非法的分支名称"}

    range_key = f"{clean_from}..{clean_to}"
    head_sha = run_git(["rev-parse", "--verify", clean_to]).strip()
    if not head_sha:
        return {"ok": False, "error": f"未找到目标分支 {clean_to}"}

    with _OCR_LOCK:
        cur = _BRANCH_OCR_CACHE.get(range_key)
        if cur and cur.get("running"):
            return {"ok": False, "error": f"分支 {clean_to} 的 OpenCodeReview 审查正在进行中..."}
        _BRANCH_OCR_CACHE[range_key] = {
            "running": True,
            "startedAt": time.strftime("%H:%M:%S"),
            "finishedAt": "",
            "headSha": head_sha,
            "report": cur.get("report") if cur else None,
            "error": "",
        }

    def _branch_worker() -> None:
        ok, out_log, rep = run_open_code_review_range(clean_from, clean_to)
        with _OCR_LOCK:
            _BRANCH_OCR_CACHE[range_key] = {
                "running": False,
                "startedAt": _BRANCH_OCR_CACHE.get(range_key, {}).get("startedAt", ""),
                "finishedAt": time.strftime("%H:%M:%S"),
                "headSha": head_sha,
                "report": rep,
                "error": "" if rep is not None else (out_log or "OpenCodeReview 执行失败"),
                "ok": ok,
            }

    threading.Thread(target=_branch_worker, daemon=True).start()
    return {"ok": True, "range": range_key}


def dispatch_interactive_ocr_in_tern(from_ref: str, to_ref: str, focus_now: bool = True) -> dict[str, Any]:
    """在 Tern 的 mailbox 主线工位拉起交互式 agy 会话，运行完整 open-code-review-delegate 技能支持深度问答与追查"""
    tags = get_tags()
    latest_tag = tags[0] if tags else "v1.2.3"
    clean_from = (from_ref or latest_tag).strip()
    clean_to = (to_ref or "dev").strip()
    if not _is_safe_git_ref(clean_from) or not _is_safe_git_ref(clean_to):
        return {"ok": False, "error": "非法的版本或分支区间"}

    tern_bin = _find_tern_bin()
    if not tern_bin:
        return {"ok": False, "error": "未找到 Tern 客户端"}

    clean_env = _clean_user_env()
    wt_path = STATIONS[0]["path"]
    prompt = "\n".join(
        [
            f"请使用 `open-code-review-delegate` 技能（读取 `.opencodereview/rule.json` 全部项目红线），对增量区间 `--from {clean_from} --to {clean_to}` 执行完整的 OpenCodeReview 代码审查：",
            f"1. 运行 `ocr delegate preview --format json --from {clean_from} --to {clean_to}` 与 `ocr delegate rule --format json --from {clean_from} --to {clean_to} <files...>`。",
            "2. 逐文件审阅增量 Git Diff，重点核查并发竞态、安全边界（XSS/CSRF/命令与路径注入/零明文凭据）、资源释放以及 Lite 纯收件版零非 IMAP 外联物理隔离。",
            "3. 输出清晰的行级缺陷清单（Critical/High/Medium/Low）与行为影响说明；若发现 Bug，请按 AGENTS.md 规范提示隔离派发给 `mailbox-fix` 修复。",
        ]
    )

    shell_boot = (
        'source "$HOME/.zshrc" >/dev/null 2>&1 || true; '
        'export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"; '
        'exec agy -i "$1"'
    )

    existing_sess_name = ""
    ls_proc = subprocess.run(
        [tern_bin, "ls", "--json"],
        env=clean_env,
        capture_output=True,
        text=True,
        timeout=3.0,
        check=False,
    )
    if ls_proc.returncode == 0:
        try:
            ls_data = json.loads(ls_proc.stdout)
            for s in ls_data.get("sessions", []):
                sname = str(s.get("name") or "")
                if sname.lower() == "mailbox":
                    existing_sess_name = sname
                    break
        except Exception:
            existing_sess_name = ""

    target_sess_name = existing_sess_name or "mailbox"
    sub_cmd = "tab" if existing_sess_name else "session"
    cmd = [
        tern_bin,
        "new",
        sub_cmd,
        target_sess_name,
        "--json",
        "--cwd",
        wt_path,
        "--keep-open",
        "--",
        "/bin/zsh",
        "-c",
        shell_boot,
        "agy-ocr-review",
        prompt,
    ]
    launch = subprocess.run(cmd, env=clean_env, capture_output=True, text=True, timeout=6.0, check=False)
    if launch.returncode != 0:
        return {"ok": False, "error": f"拉起 Tern OCR 会话失败: {launch.stderr.strip() or launch.stdout.strip()}"}

    block_id = ""
    try:
        block_id = str(json.loads(launch.stdout.strip()).get("block", ""))
    except Exception:
        block_id = ""

    short_target = clean_to.split("/")[-1][:14]
    tab_title = f"OCR审查:{short_target}"
    if block_id:
        rename_tern_tab_by_block(block_id, tab_title, target_sess_name, only_if_unnamed=False)
        timer = threading.Timer(0.65, rename_tern_tab_by_block, args=(block_id, tab_title, target_sess_name, False))
        timer.daemon = True
        timer.start()
        if focus_now:
            focus_tern_pane(block_id)

    return {"ok": True, "blockId": block_id, "tabTitle": tab_title, "range": f"{clean_from}..{clean_to}"}


def _execute_single_review_suite(suite_id: str) -> tuple[bool, str, dict[str, Any] | None]:
    if suite_id == "anchors":
        ok, out = _run_shell_step("sh ./scripts/bump-version.sh --check", timeout=30.0)
        return (ok, out, None)
    if suite_id == "web_build":
        ok, out = _run_shell_step("cd web && npm run build:lite && npm run build", timeout=240.0)
        return (ok, out, None)
    if suite_id == "go_test":
        ok, out = _run_shell_step(
            "go test -tags lite -race ./cmd/... ./internal/... && go test -race ./cmd/... ./internal/...",
            timeout=420.0,
        )
        return (ok, out, None)
    if suite_id == "lite_isolation":
        ok, out = _audit_lite_binary_zero_outbound()
        return (ok, out, None)
    if suite_id == "ocr_review":
        tags = get_tags()
        latest_tag = tags[0] if tags else "v1.2.3"
        return run_open_code_review_range(latest_tag, "dev")
    return (False, f"未知审查项: {suite_id}", None)


def start_automated_review_run(target_suite: str = "all") -> dict[str, Any]:
    valid_ids = {"anchors", "web_build", "go_test", "lite_isolation", "ocr_review"}
    if target_suite != "all" and target_suite not in valid_ids:
        return {"ok": False, "error": "无效的审查套件编号"}

    with _REVIEW_LOCK:
        if _REVIEW_STATE["running"]:
            return {"ok": False, "error": "自动化发版审查正在运行中，请稍候..."}
        _REVIEW_STATE["running"] = True
        _REVIEW_STATE["startedAt"] = time.strftime("%H:%M:%S")
        _REVIEW_STATE["finishedAt"] = ""
        _REVIEW_STATE["note"] = ""
        for s in _REVIEW_STATE["suites"]:
            if target_suite in ("all", s["id"]):
                s["status"] = "idle"
                s["durationSec"] = 0.0
                s["output"] = ""
                if s["id"] == "ocr_review":
                    s["ocrReport"] = None

    def _worker() -> None:
        src_before = compute_source_signature()
        suite_order = ["anchors", "web_build", "go_test", "lite_isolation", "ocr_review"]
        run_list = suite_order if target_suite == "all" else [target_suite]

        for sid in run_list:
            with _REVIEW_LOCK:
                _REVIEW_STATE["runningSuite"] = sid
                for s in _REVIEW_STATE["suites"]:
                    if s["id"] == sid:
                        s["status"] = "running"
                        s["output"] = (
                            "正在运行 OpenCodeReview 规则匹配与 AI 增量代码红线审查（约需 15~45 秒）..."
                            if sid == "ocr_review"
                            else "正在执行中，请稍候..."
                        )
            t0 = time.monotonic()
            ok, out_log, ocr_rep = _execute_single_review_suite(sid)
            elapsed = round(time.monotonic() - t0, 1)
            with _REVIEW_LOCK:
                for s in _REVIEW_STATE["suites"]:
                    if s["id"] == sid:
                        s["status"] = "pass" if ok else "fail"
                        s["durationSec"] = elapsed
                        s["output"] = out_log or ("校验通过 (exit 0)" if ok else "校验失败")
                        if sid == "ocr_review":
                            s["ocrReport"] = ocr_rep
            if not ok and target_suite == "all":
                break

        src_after = compute_source_signature()
        with _REVIEW_LOCK:
            _REVIEW_STATE["running"] = False
            _REVIEW_STATE["runningSuite"] = ""
            _REVIEW_STATE["finishedAt"] = time.strftime("%H:%M:%S")
            all_passed = all(s["status"] == "pass" for s in _REVIEW_STATE["suites"])
            clean_both = (
                src_before["branch"] == "dev"
                and src_after["branch"] == "dev"
                and len(src_before["codeDirtyFiles"]) == 0
                and len(src_after["codeDirtyFiles"]) == 0
                and src_before["sourceSig"] == src_after["sourceSig"]
            )
            if all_passed and clean_both:
                _REVIEW_STATE["approvedSourceSig"] = src_after["sourceSig"]
                _REVIEW_STATE["approvedHead"] = src_after["shortHead"]
                _REVIEW_STATE["approvedAt"] = time.strftime("%H:%M:%S")
                _REVIEW_STATE["note"] = f"已签发纯净代码准发锁（含 OpenCodeReview 绿灯 · 绑定提交 #{src_after['shortHead']} · 签名 {src_after['sourceSig'][:8]}）"
            elif all_passed and not clean_both:
                _REVIEW_STATE["approvedSourceSig"] = ""
                _REVIEW_STATE["note"] = "5 项编译/单测/红线与 OpenCodeReview 代码审查均已跑通！因当前主线含未提交文件，待主线提交干净后再点一次审查即可正式签发发布锁。"
            else:
                _REVIEW_STATE["approvedSourceSig"] = ""
                _REVIEW_STATE["note"] = "存在未通过的质量门禁或 OpenCodeReview 阻断级代码缺陷，请展开对应步骤排查修复。"

    threading.Thread(target=_worker, daemon=True).start()
    return {"ok": True}


def dispatch_branch_merge_to_mainline(branch_name: str, focus_now: bool = True) -> dict[str, Any]:
    """在 Tern 的主线 mailbox 会话组自动拉起 agy 会话，发送指定子分支的 OCR 审查 + --no-ff 合入指令"""
    pending = collect_pending_sub_branches()
    target = next((b for b in pending if b["branch"] == branch_name), None)
    if not target:
        return {"ok": False, "error": f"未找到待合入子分支: {branch_name}"}
    if target["aheadCount"] == 0:
        return {"ok": False, "error": f"分支 {branch_name} 当前没有领先 dev 的新提交"}

    tern_bin = _find_tern_bin()
    if not tern_bin:
        return {"ok": False, "error": "未找到 Tern 客户端，请使用「复制合入指令」按钮"}

    clean_env = _clean_user_env()
    main_st = STATIONS[0]
    wt_path = main_st["path"]
    prompt = target["mergePrompt"]

    shell_boot = (
        'source "$HOME/.zshrc" >/dev/null 2>&1 || true; '
        'export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"; '
        'exec agy -i "$1"'
    )

    existing_sess_name = ""
    ls_proc = subprocess.run(
        [tern_bin, "ls", "--json"],
        env=clean_env,
        capture_output=True,
        text=True,
        timeout=3.0,
        check=False,
    )
    if ls_proc.returncode == 0:
        try:
            ls_data = json.loads(ls_proc.stdout)
            for s in ls_data.get("sessions", []):
                sname = str(s.get("name") or "")
                if sname.lower() == "mailbox":
                    existing_sess_name = sname
                    break
        except Exception:
            existing_sess_name = ""

    target_sess_name = existing_sess_name or "mailbox"
    sub_cmd = "tab" if existing_sess_name else "session"
    cmd = [
        tern_bin, "new", sub_cmd, target_sess_name, "--json", "--cwd", wt_path, "--keep-open",
        "--", "/bin/zsh", "-c", shell_boot, "agy-merge-review", prompt,
    ]
    launch = subprocess.run(cmd, env=clean_env, capture_output=True, text=True, timeout=6.0, check=False)
    if launch.returncode != 0:
        return {"ok": False, "error": f"拉起主线 Tern 会话失败: {launch.stderr.strip() or launch.stdout.strip()}"}

    block_id = ""
    try:
        block_id = str(json.loads(launch.stdout.strip()).get("block", ""))
    except Exception:
        block_id = ""

    short_br = branch_name.split("/")[-1][:14]
    tab_title = f"审查合入:{short_br}"
    if block_id:
        rename_tern_tab_by_block(block_id, tab_title, target_sess_name, only_if_unnamed=False)
        timer = threading.Timer(0.65, rename_tern_tab_by_block, args=(block_id, tab_title, target_sess_name, False))
        timer.daemon = True
        timer.start()
        if focus_now:
            focus_tern_pane(block_id)

    return {"ok": True, "blockId": block_id, "tabTitle": tab_title, "wtName": "mailbox"}


def start_publish_pipeline(target_version: str, confirmed: bool) -> tuple[dict[str, Any], int]:
    """
    受发版前审查硬门禁保护的 5 步正式发布流水线。
    未通过全部发版前审查 (reviewApproved == False) 或未经用户二次确认 (confirmed == False) 一律在后端硬拦截！
    """
    if not confirmed:
        return ({"ok": False, "error": "发布属于外部推送高危操作，请先勾选并点击二次确认按钮"}, 400)

    clean_tag = target_version.strip()
    if not clean_tag.startswith("v"):
        clean_tag = f"v{clean_tag}"
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", clean_tag):
        return ({"ok": False, "error": f"非法的语义化版本号: {target_version}（示例: v1.2.4）"}, 400)

    gate = build_release_gate_payload()
    if not gate["reviewApproved"]:
        reasons = "；".join(gate["blockingReasons"]) or "尚未完成发版前审查"
        return ({"ok": False, "error": f"门禁拦截：必须先通过「发版前审查」才能执行发布（当前未满足：{reasons}）"}, 403)

    if not gate["changelog"]["hasContent"]:
        return ({"ok": False, "error": "请先在步骤 2 填写并保存 CHANGELOG.md 的 [Unreleased] 中英双语更新说明，否则 GitHub Release 正文将为空"}, 400)

    existing_tags = set(get_tags())
    if clean_tag in existing_tags:
        return ({"ok": False, "error": f"版本标签 {clean_tag} 已存在，请选择新的目标版本号"}, 400)

    if not _is_git_ancestor("main", "dev"):
        return ({"ok": False, "error": "分支拓扑校验未通过：main 存在尚未同步回 dev 的独立提交，请先将 main 合回 dev 再发版"}, 409)

    with _PUBLISH_LOCK:
        if _PUBLISH_STATE["running"]:
            return ({"ok": False, "error": "发布流水线正在执行中，请勿重复触发"}, 409)
        _PUBLISH_STATE["running"] = True
        _PUBLISH_STATE["targetVersion"] = clean_tag
        _PUBLISH_STATE["startedAt"] = time.strftime("%H:%M:%S")
        _PUBLISH_STATE["finishedAt"] = ""
        _PUBLISH_STATE["done"] = False
        _PUBLISH_STATE["publishedTag"] = ""
        _PUBLISH_STATE["error"] = ""
        _PUBLISH_STATE["steps"] = _default_publish_steps()

    def _set_step(sid: str, status: str, detail: str = "", output: str = "") -> None:
        with _PUBLISH_LOCK:
            for st in _PUBLISH_STATE["steps"]:
                if st["id"] == sid:
                    st["status"] = status
                    st["detail"] = detail
                    if output:
                        st["output"] = output

    def _fail_pipeline(sid: str, err_msg: str, out_log: str = "") -> None:
        _set_step(sid, "fail", err_msg, out_log)
        with _PUBLISH_LOCK:
            _PUBLISH_STATE["running"] = False
            _PUBLISH_STATE["finishedAt"] = time.strftime("%H:%M:%S")
            _PUBLISH_STATE["error"] = err_msg

    def _pub_worker() -> None:
        # Step 1: 再次确认 CHANGELOG.md [Unreleased] 非空
        _set_step("changelog", "running", "正在核验 CHANGELOG.md [Unreleased] 段落...")
        cl_txt = read_unreleased_changelog().strip()
        if not cl_txt:
            _fail_pipeline("changelog", "CHANGELOG.md [Unreleased] 内容为空")
            return
        _set_step("changelog", "pass", f"已核验更新日志正文（共 {len(cl_txt.splitlines())} 行）")

        # Step 2: bump-version.sh
        _set_step("bump", "running", f"正在执行 ./scripts/bump-version.sh {clean_tag}...")
        ok, out = _run_shell_step(f"sh ./scripts/bump-version.sh {clean_tag}", timeout=45.0)
        if not ok:
            _fail_pipeline("bump", "同步版本锚点失败", out)
            return
        _set_step("bump", "pass", f"全仓版本锚点已更新至 {clean_tag} 并盖章日期", out)

        # Step 3: commit + align main + tag
        _set_step("commit_tag", "running", f"正在提交版本变更并创建标签 {clean_tag}...")
        commit_cmd = (
            f'git add -A && git commit -m "chore(release): bump version to {clean_tag}" && '
            f'git merge-base --is-ancestor main dev && '
            f'git branch -f main dev && '
            f'git tag -a {clean_tag} -m "Release {clean_tag}" dev'
        )
        ok, out = _run_shell_step(commit_cmd, timeout=30.0)
        if not ok:
            _fail_pipeline("commit_tag", "创建发版提交或打 Tag 失败", out)
            return
        _set_step("commit_tag", "pass", f"已生成发版提交、快进对齐 main 并打标 {clean_tag}", out)

        # Step 4: push origin dev main <tag>
        _set_step("push", "running", f"正在推送 dev / main / {clean_tag} 至 GitHub...")
        ok, out = _run_shell_step(f"git push origin dev main {clean_tag}", timeout=120.0)
        if not ok:
            _fail_pipeline("push", "推送远端 GitHub 失败，请检查网络或鉴权后重试", out)
            return
        _set_step("push", "pass", f"已推送至 origin，GitHub Actions 正在构建 {clean_tag} 双版本产物", out)

        # Step 5: make reload + release-radar.sh sync
        _set_step("reload", "running", "正在执行 make reload 平滑热更新本机 18888 服务...")
        ok, out = _run_shell_step("make reload && sh ./scripts/release-radar.sh sync", timeout=240.0)
        if not ok:
            _fail_pipeline("reload", "远端已发版成功，但本机 18888 热更新返回非零状态", out)
            return
        _set_step("reload", "pass", "本机 18888 已平滑热更新至新版本，空闲子工位已对齐", out)

        with _PUBLISH_LOCK:
            _PUBLISH_STATE["running"] = False
            _PUBLISH_STATE["done"] = True
            _PUBLISH_STATE["publishedTag"] = clean_tag
            _PUBLISH_STATE["finishedAt"] = time.strftime("%H:%M:%S")

    threading.Thread(target=_pub_worker, daemon=True).start()
    return ({"ok": True, "targetVersion": clean_tag}, 200)


def sync_homebrew_formula_action(tag: str) -> dict[str, Any]:
    clean_tag = tag.strip() or (get_tags()[0] if get_tags() else "")
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", clean_tag):
        return {"ok": False, "error": f"无效的版本标签: {clean_tag}"}

    ok, out = _run_shell_step(f"sh ./scripts/bump-version.sh --sync-formula {clean_tag}", timeout=90.0)
    if not ok:
        return {
            "ok": False,
            "error": f"暂未拉取到 {clean_tag} 的 GitHub Release SHA256SUMS.txt（可能 GitHub Actions 仍在构建中，请稍候 1~2 分钟再试）",
            "output": out,
        }

    # 检查 Formula 是否有变更需要提交并同步推送
    diff_stat = run_git(["status", "--porcelain", "--", "Formula/"])
    if diff_stat.strip():
        push_cmd = (
            f'git add Formula/maillite.rb Formula/maillite-lite.rb && '
            f'git commit -m "chore(formula): sync Homebrew formulae for {clean_tag}" && '
            f'git merge-base --is-ancestor main dev && '
            f'git branch -f main dev && '
            f'git push origin dev main'
        )
        ok_push, push_out = _run_shell_step(push_cmd, timeout=90.0)
        out = f"{out}\n\n{push_out}".strip()
        if not ok_push:
            return {"ok": False, "error": "Formula 已在本地更新，但自动提交推送失败", "output": out}

    return {"ok": True, "tag": clean_tag, "message": f"已完成 {clean_tag} Homebrew Formula 校验和同步并推送远端！", "output": out}


INDEX_HTML = r"""<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>MailLite 新版本发版统筹看板</title>
<style>
:root, [data-theme="light"] {
  --bg-page: #f6f6f4;
  --bg-surface: #ffffff;
  --bg-subtle: #f0f0ed;
  --bg-hover: #f4f4f1;
  --border: #e4e4e0;
  --border-strong: #cfcfc9;
  --text-main: #18181b;
  --text-sec: #52525b;
  --text-muted: #71717a;
  --accent: #2563eb;
  --accent-soft: #eff6ff;
  --accent-border: #bfdbfe;
  --green: #15803d;
  --green-bg: #f0fdf4;
  --green-border: #bbf7d0;
  --amber: #b45309;
  --amber-bg: #fffbeb;
  --amber-border: #fde68a;
  --blue: #1d4ed8;
  --blue-bg: #eff6ff;
  --purple: #6d28d9;
  --purple-bg: #f5f3ff;
  --red: #b91c1c;
  --red-bg: #fef2f2;
  --diff-add-bg: #dcfce7;
  --diff-add-fg: #14532d;
  --diff-del-bg: #fee2e2;
  --diff-del-fg: #7f1d1d;
  --shadow-drawer: -12px 0 32px rgba(24, 24, 27, 0.10);
  --shadow-toast: 0 10px 28px rgba(24, 24, 27, 0.16);
}
[data-theme="dark"] {
  --bg-page: #121316;
  --bg-surface: #191b1f;
  --bg-subtle: #21242b;
  --bg-hover: #252830;
  --border: #2a2e37;
  --border-strong: #3a3f4b;
  --text-main: #f1f3f5;
  --text-sec: #a1a8b5;
  --text-muted: #6e7685;
  --accent: #3b82f6;
  --accent-soft: rgba(59, 130, 246, 0.14);
  --accent-border: rgba(59, 130, 246, 0.35);
  --green: #4ade80;
  --green-bg: rgba(34, 197, 94, 0.12);
  --green-border: rgba(34, 197, 94, 0.30);
  --amber: #fbbf24;
  --amber-bg: rgba(245, 158, 11, 0.12);
  --amber-border: rgba(245, 158, 11, 0.32);
  --blue: #60a5fa;
  --blue-bg: rgba(59, 130, 246, 0.14);
  --purple: #c4b5fd;
  --purple-bg: rgba(139, 92, 246, 0.16);
  --red: #f87171;
  --red-bg: rgba(239, 68, 68, 0.15);
  --diff-add-bg: rgba(34, 197, 94, 0.16);
  --diff-add-fg: #86efac;
  --diff-del-bg: rgba(239, 68, 68, 0.16);
  --diff-del-fg: #fca5a5;
  --shadow-drawer: -12px 0 36px rgba(0, 0, 0, 0.45);
  --shadow-toast: 0 10px 30px rgba(0, 0, 0, 0.55);
}

*, *::before, *::after { box-sizing: border-box; }
::selection { background: var(--accent-soft); color: var(--accent); }
html, body {
  margin: 0; padding: 0;
  background: var(--bg-page); color: var(--text-main);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 14px; line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
.tabular, .mono { font-variant-numeric: tabular-nums; }
.mono { font-family: "SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace; font-size: 12px; }
.inline-code {
  font-family: "SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace;
  font-size: 12px; padding: 1px 5px; border-radius: 4px;
  background: var(--bg-subtle); border: 1px solid var(--border); color: var(--text-main);
}

/* 顶部固定栏 */
.topbar {
  position: sticky; top: 0; z-index: 20;
  background: var(--bg-surface); border-bottom: 1px solid var(--border);
}
.topbar-inner {
  max-width: 1240px; margin: 0 auto; padding: 12px 24px;
  display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
}
.brand-group { display: flex; align-items: center; gap: 12px; }
.brand-title { font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
.ver-route {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 3px 10px; border-radius: 6px; font-size: 12.5px; font-weight: 600;
  background: var(--bg-subtle); color: var(--text-sec);
}
.nav-tabs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tab-btn, .action-btn, .mini-btn {
  height: 32px; padding: 0 12px; border-radius: 6px;
  border: 1px solid var(--border); background: var(--bg-surface);
  color: var(--text-sec); font-family: inherit; font-size: 13px; font-weight: 500;
  cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  white-space: nowrap;
}
.mini-btn { height: 25px; padding: 0 8px; font-size: 12px; border-radius: 5px; }
.tab-btn:hover, .action-btn:hover, .mini-btn:hover { background: var(--bg-hover); color: var(--text-main); }
.mini-btn.dispatch { color: var(--accent); border-color: var(--accent-border); background: var(--accent-soft); font-weight: 600; }
.mini-btn.dispatch:hover { filter: brightness(0.97); }
.mini-btn.danger:hover { color: var(--red); border-color: var(--red); background: var(--red-bg); }
.tab-btn.active {
  background: var(--text-main); color: var(--bg-surface); border-color: var(--text-main); font-weight: 600;
}
.circle-icon-btn {
  width: 32px; height: 32px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--bg-surface);
  color: var(--text-sec); display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; text-decoration: none; flex-shrink: 0;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
}
.circle-icon-btn:hover { background: var(--bg-hover); color: var(--text-main); border-color: var(--border-strong); }
.gh-top-pill {
  height: 32px; padding: 0 11px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--bg-surface);
  color: var(--text-sec); font-family: inherit; font-size: 12.5px; font-weight: 600;
  cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
  transition: all 0.14s ease;
}
.gh-top-pill:hover, .gh-top-pill.active {
  border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent);
}
.gh-issue-count {
  padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 700;
  background: var(--bg-subtle); color: var(--text-sec);
}
.gh-issue-count.alert { background: var(--accent); color: #fff; }
.gh-hub-panel {
  display: none; margin-bottom: 14px; padding: 13px 16px; border-radius: 10px;
  border: 1px solid var(--accent-border); background: var(--bg-surface);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.03);
}
.gh-hub-panel.show { display: block; }
.gh-hub-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  flex-wrap: wrap; margin-bottom: 10px;
}
.gh-hub-title {
  display: flex; align-items: center; gap: 8px; font-size: 13.5px; font-weight: 700; color: var(--text-main);
}
.gh-hub-links { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.gh-issue-list { display: flex; flex-direction: column; gap: 7px; }
.gh-issue-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 11px; border-radius: 8px; border: 1px solid var(--border);
  background: var(--bg-subtle); flex-wrap: wrap;
}
.gh-issue-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; flex-wrap: wrap; }
.gh-issue-num {
  padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 700;
  background: var(--green-bg); color: var(--green); border: 1px solid var(--green-border);
  text-decoration: none; white-space: nowrap;
}
.gh-issue-num:hover { filter: brightness(0.96); }
.tag-gh-link {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
  background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-border);
  text-decoration: none;
}
.tag-gh-link:hover { filter: brightness(0.95); }

.container { max-width: 1240px; margin: 0 auto; padding: 22px 24px 72px; }

/* 1. 顶部红绿灯横幅 */
.status-banner {
  padding: 18px 22px; border-radius: 10px;
  border: 1px solid var(--border); background: var(--bg-surface);
  display: flex; align-items: flex-start; justify-content: space-between; gap: 18px;
}
.status-banner.ok { background: var(--green-bg); border-color: var(--green-border); }
.status-banner.warn { background: var(--amber-bg); border-color: var(--amber-border); }
.status-banner.info { background: var(--accent-soft); border-color: var(--accent-border); }
.status-badge {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; margin-bottom: 6px;
}
.ok .status-badge { background: var(--bg-surface); color: var(--green); border: 1px solid var(--green-border); }
.warn .status-badge { background: var(--bg-surface); color: var(--amber); border: 1px solid var(--amber-border); }
.info .status-badge { background: var(--bg-surface); color: var(--accent); border: 1px solid var(--accent-border); }
.status-headline { font-size: 17px; font-weight: 700; margin: 2px 0 4px; color: var(--text-main); }
.status-sub { font-size: 13.5px; color: var(--text-sec); margin: 0; }

.section-block { margin-top: 30px; }
.section-head {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  margin-bottom: 12px; flex-wrap: wrap;
}
.section-title { font-size: 17px; font-weight: 700; margin: 0; }
.section-desc { font-size: 13px; color: var(--text-muted); }

/* 2. 双栏对账与任务派单面板 */
.dual-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
@media (max-width: 920px) { .dual-grid { grid-template-columns: 1fr; } }

.ledger-panel {
  background: var(--bg-surface); border: 1px solid var(--border);
  border-radius: 10px; display: flex; flex-direction: column; overflow: hidden;
}
.ledger-hdr {
  padding: 13px 16px; border-bottom: 1px solid var(--border);
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.ledger-hdr-title { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 700; }
.count-chip {
  padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 700;
  background: var(--bg-subtle); color: var(--text-sec);
}

.quick-form {
  display: flex; flex-direction: column; gap: 8px; padding: 11px 16px;
  background: var(--bg-subtle); border-bottom: 1px solid var(--border);
}
.quick-row { display: flex; gap: 7px; flex-wrap: nowrap; }
@media (max-width: 640px) { .quick-row { flex-wrap: wrap; } }
.quick-input, .quick-select {
  height: 32px; padding: 0 10px; border-radius: 6px;
  border: 1px solid var(--border-strong); background: var(--bg-surface);
  color: var(--text-main); font-family: inherit; font-size: 13px; outline: none;
}
.quick-input { flex: 1; min-width: 120px; }
.quick-select { cursor: pointer; font-size: 12.5px; color: var(--text-sec); min-width: 0; }
.quick-input:focus, .quick-select:focus { border-color: var(--accent); }
.btn-primary {
  height: 32px; padding: 0 13px; border-radius: 6px; border: none;
  background: var(--accent); color: #fff; font-size: 13px; font-weight: 600;
  cursor: pointer; white-space: nowrap;
}
.btn-primary:hover { filter: brightness(1.06); }

.ledger-item {
  padding: 13px 16px; border-bottom: 1px solid var(--border);
  display: flex; align-items: flex-start; gap: 10px;
  transition: background 0.1s ease;
}
.ledger-item:last-child { border-bottom: none; }
.ledger-item.clickable:hover { background: var(--bg-hover); cursor: pointer; }
.item-body { flex: 1; min-width: 0; }
.item-top {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; flex-wrap: wrap; margin-bottom: 5px;
}
.item-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.item-actions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }

.tag {
  display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 4px;
  font-size: 11.5px; font-weight: 600; white-space: nowrap;
}
.tag-done { background: var(--green-bg); color: var(--green); }
.tag-wip { background: var(--amber-bg); color: var(--amber); }
.tag-inflight { background: var(--blue-bg); color: var(--blue); }
.tag-plan { background: var(--bg-subtle); color: var(--text-sec); }
.tag-ai { background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-border); }
.tag-session { background: var(--purple-bg); color: var(--purple); font-weight: 500; }
.tag-scope { background: var(--bg-subtle); color: var(--text-sec); font-weight: 500; }

.item-title { font-size: 14px; font-weight: 600; color: var(--text-main); word-break: break-word; }
.item-title.done-strike { text-decoration: line-through; color: var(--text-muted); font-weight: 500; }
.item-detail { font-size: 12.5px; color: var(--text-sec); margin-top: 3px; line-height: 1.5; }
.empty-hint { padding: 26px 18px; text-align: center; color: var(--text-muted); font-size: 13.5px; }

/* 原位编辑面板 */
.edit-box {
  margin-top: 8px; padding: 10px; border-radius: 7px;
  background: var(--bg-subtle); border: 1px solid var(--border-strong);
  display: flex; flex-direction: column; gap: 8px;
}

/* 3. 功能板块地图 */
.area-list, .wt-table-wrap, .inbox-box {
  background: var(--bg-surface); border: 1px solid var(--border);
  border-radius: 10px; overflow: hidden;
}
.area-group { border-bottom: 1px solid var(--border); }
.area-group:last-child { border-bottom: none; }
.area-summary {
  padding: 13px 18px; display: flex; align-items: center; justify-content: space-between;
  gap: 16px; cursor: pointer;
}
.area-summary:hover { background: var(--bg-hover); }
.area-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.area-name { font-size: 14.5px; font-weight: 600; }
.area-right { display: flex; align-items: center; gap: 14px; font-size: 13px; color: var(--text-sec); flex-shrink: 0; }
.chevron { transition: transform 0.15s ease; color: var(--text-muted); }
.area-group.open .chevron { transform: rotate(90deg); }
.area-files { display: none; background: var(--bg-subtle); border-top: 1px solid var(--border); padding: 6px 0; }
.area-group.open .area-files { display: block; }
.file-item {
  padding: 8px 18px 8px 36px; display: flex; align-items: center; justify-content: space-between;
  gap: 12px; cursor: pointer; font-size: 13px;
}
.file-item:hover { background: var(--bg-hover); }
.file-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; flex-wrap: wrap; }
.file-desc { color: var(--text-main); font-weight: 500; }
.file-path { color: var(--text-muted); }

/* 4. 五大工位与真实 Antigravity 会话对应表 */
.wt-row {
  padding: 15px 18px; border-bottom: 1px solid var(--border);
  display: grid; grid-template-columns: 230px 250px 1fr auto; gap: 16px; align-items: start;
}
.wt-row:last-child { border-bottom: none; }
@media (max-width: 980px) { .wt-row { grid-template-columns: 1fr; gap: 8px; } }
.wt-role { font-weight: 700; font-size: 14.5px; }
.wt-dir { font-size: 12px; color: var(--text-muted); margin-top: 2px; }
@keyframes pulseDot {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.38); opacity: 0.55; }
}
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
.dot-ok { background: var(--green); }
.dot-running { background: var(--green); animation: pulseDot 1.3s ease-in-out infinite; }
.dot-warn { background: var(--amber); }
.dot-busy, .dot-info, .dot-ready { background: var(--accent); }
.conv-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
.conv-chip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 9px; border-radius: 5px; font-size: 12px;
  background: var(--bg-subtle); border: 1px solid var(--border); color: var(--text-main);
}
.conv-chip.clickable-chip { cursor: pointer; transition: filter 0.12s ease, border-color 0.12s ease; }
.conv-chip.clickable-chip:hover { border-color: var(--accent); filter: brightness(0.98); }
.conv-chip.running { border-color: var(--green-border); background: var(--green-bg); font-weight: 600; }

/* 底部浮动反馈与防误删撤销条 */
.toast-bar {
  position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%) translateY(120%);
  background: var(--text-main); color: var(--bg-surface);
  padding: 10px 16px; border-radius: 8px; box-shadow: var(--shadow-toast);
  display: flex; align-items: center; gap: 12px; font-size: 13.5px; z-index: 60;
  transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1); max-width: 90vw;
}
.toast-bar.show { transform: translateX(-50%) translateY(0); }
.toast-undo-btn {
  padding: 3px 10px; border-radius: 5px; border: 1px solid rgba(255,255,255,0.3);
  background: rgba(255,255,255,0.14); color: inherit; font-weight: 700;
  cursor: pointer; font-size: 12.5px; white-space: nowrap;
}
.toast-undo-btn:hover { background: rgba(255,255,255,0.24); }

/* 右侧滑出代码抽屉 */
.drawer-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.25); z-index: 40; display: none; }
.drawer-backdrop.open { display: block; }
.drawer {
  position: fixed; top: 0; right: 0; bottom: 0; width: min(680px, 92vw);
  background: var(--bg-surface); border-left: 1px solid var(--border);
  box-shadow: var(--shadow-drawer); z-index: 50;
  transform: translateX(100%); transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  display: flex; flex-direction: column;
}
.drawer.open { transform: translateX(0); }
.drawer-hdr {
  padding: 14px 18px; border-bottom: 1px solid var(--border);
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.drawer-meta {
  padding: 10px 18px; background: var(--bg-subtle); border-bottom: 1px solid var(--border);
  font-size: 12.5px; color: var(--text-sec); white-space: pre-wrap;
}
.drawer-body { flex: 1; overflow: auto; padding: 10px 0; }
.diff-line { padding: 1px 18px; white-space: pre-wrap; word-break: break-all; font-size: 12px; line-height: 1.5; }
.diff-line.add { background: var(--diff-add-bg); color: var(--diff-add-fg); }
.diff-line.del { background: var(--diff-del-bg); color: var(--diff-del-fg); }
.diff-line.hunk { color: var(--accent); background: var(--accent-soft); font-weight: 600; margin-top: 6px; }
.diff-line.meta { color: var(--text-muted); }

/* 截图粘贴、拖拽、缩略图条与全屏灯箱预览 */
.quick-form.drop-active, .edit-box.drop-active {
  outline: 2px dashed var(--accent); outline-offset: -3px; background: var(--accent-soft);
}
.img-btn {
  height: 32px; padding: 0 10px; border-radius: 6px;
  border: 1px solid var(--border-strong); background: var(--bg-surface);
  color: var(--text-sec); font-family: inherit; font-size: 12.5px; font-weight: 500;
  cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
  white-space: nowrap; transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
}
.img-btn:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.img-btn.compact { height: 27px; padding: 0 8px; font-size: 12px; border-radius: 5px; }
.thumb-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
.thumb-strip:empty { display: none; }
.item-thumbs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.thumb-card {
  position: relative; width: 72px; height: 54px; border-radius: 6px; overflow: hidden;
  border: 1px solid var(--border-strong); background: var(--bg-subtle);
  flex-shrink: 0; cursor: zoom-in; transition: transform 0.12s ease, border-color 0.12s ease;
}
.thumb-card:hover { border-color: var(--accent); transform: translateY(-1px); }
.thumb-card img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb-del {
  position: absolute; top: 3px; right: 3px; width: 18px; height: 18px; border-radius: 999px;
  border: none; background: rgba(24, 24, 27, 0.78); color: #fff; font-size: 13px; line-height: 1;
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0;
}
.thumb-del:hover { background: var(--red); }
.thumb-uploading {
  display: inline-flex; align-items: center; justify-content: center;
  width: 72px; height: 54px; border-radius: 6px;
  border: 1px dashed var(--accent-border); background: var(--accent-soft);
  color: var(--accent); font-size: 11.5px; font-weight: 600;
}
.lightbox-backdrop {
  position: fixed; inset: 0; background: rgba(12, 13, 16, 0.84);
  backdrop-filter: blur(4px); z-index: 80; display: none;
  align-items: center; justify-content: center; padding: 24px;
}
.lightbox-backdrop.open { display: flex; }
.lightbox-inner {
  max-width: 92vw; max-height: 90vh; display: flex; flex-direction: column;
  align-items: center; gap: 12px;
}
.lightbox-img {
  max-width: 92vw; max-height: 80vh; border-radius: 8px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5); background: var(--bg-surface); object-fit: contain;
}
.lightbox-bar {
  display: flex; align-items: center; gap: 10px; color: #e4e4e7; font-size: 12.5px;
  background: rgba(24, 24, 27, 0.85); padding: 6px 14px; border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.lightbox-btn {
  background: rgba(255, 255, 255, 0.12); color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 999px;
  padding: 3px 10px; font-size: 12px; cursor: pointer; font-family: inherit;
}
.lightbox-btn:hover { background: rgba(255, 255, 255, 0.24); }

/* Tern 挂载下拉菜单、在途未登记会话一键补录条与窄侧栏自适应 */
.mount-dropdown { position: relative; display: inline-block; }
.mount-menu {
  position: absolute; left: 0; top: calc(100% + 6px); min-width: 228px;
  background: var(--bg-surface); border: 1px solid var(--border-strong);
  border-radius: 8px; box-shadow: var(--shadow-toast); padding: 5px;
  z-index: 70; display: none; flex-direction: column; gap: 2px;
}
.mount-menu.open { display: flex; }
.mount-opt {
  padding: 8px 10px; border-radius: 6px; border: none; background: transparent;
  color: var(--text-main); font-family: inherit; font-size: 12.5px; text-align: left;
  cursor: pointer; display: flex; flex-direction: column; gap: 2px;
}
.mount-opt:hover { background: var(--accent-soft); color: var(--accent); }
.mount-opt-sub { font-size: 11.5px; color: var(--text-muted); }
.mount-opt:hover .mount-opt-sub { color: var(--accent); opacity: 0.85; }

.unrecorded-bar {
  margin-bottom: 14px; padding: 11px 15px; border-radius: 9px;
  border: 1px solid var(--accent-border); background: var(--accent-soft);
  display: none; flex-direction: column; gap: 8px;
}
.unrecorded-bar.show { display: flex; }
.unrecorded-head { font-size: 13px; font-weight: 700; color: var(--accent); display: flex; align-items: center; gap: 7px; }
.unrecorded-list { display: flex; flex-direction: column; gap: 6px; }
.unrecorded-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 7px 10px; border-radius: 7px; background: var(--bg-surface); border: 1px solid var(--border);
}
.chip-rec-btn {
  margin-left: 4px; padding: 1px 6px; border-radius: 4px;
  border: 1px solid var(--accent-border); background: var(--accent-soft);
  color: var(--accent); font-size: 11px; font-weight: 600; cursor: pointer; font-family: inherit;
}
.chip-rec-btn:hover { background: var(--accent); color: #fff; border-color: var(--accent); }
.chip-rec-done {
  margin-left: 3px; padding: 0 5px; border-radius: 4px;
  background: var(--bg-surface); color: var(--text-muted); font-size: 11px; border: 1px solid var(--border);
}

/* 多会话绑定胶囊条与可点击跳转会话胶囊 */
.sess-pill-strip { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sess-pill-strip:empty { display: none; }
.sess-pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 500;
  background: var(--purple-bg); color: var(--purple); border: 1px solid rgba(109, 40, 217, 0.22);
}
.sess-pill-del {
  border: none; background: transparent; color: inherit; cursor: pointer;
  padding: 0 2px; font-size: 13px; line-height: 1; opacity: 0.72; font-family: inherit;
}
.sess-pill-del:hover { opacity: 1; color: var(--red); }
.tag-session.clickable-sess {
  cursor: pointer; border: 1px solid rgba(109, 40, 217, 0.25);
  transition: filter 0.12s ease, transform 0.1s ease;
}
.tag-session.clickable-sess:hover { filter: brightness(0.95); transform: translateY(-0.5px); }
@media (max-width: 720px) {
  .topbar-inner { padding: 9px 12px; gap: 8px; }
  .container { padding: 14px 12px 60px; }
  .status-banner { flex-direction: column; padding: 14px 15px; gap: 10px; }
  .section-block { margin-top: 20px; }
  .quick-row { flex-wrap: wrap; }
}

/* 发版前审查 (Stage 2) 与解锁式发布新版本 (Stage 3) 专用样式 */
.tab-step-num {
  display: inline-flex; align-items: center; justify-content: center;
  width: 17px; height: 17px; border-radius: 999px; font-size: 11px; font-weight: 700;
  background: var(--bg-subtle); color: var(--text-sec);
}
.tab-btn.active .tab-step-num {
  background: rgba(255, 255, 255, 0.22); color: inherit;
}
[data-theme="dark"] .tab-btn.active .tab-step-num {
  background: rgba(0, 0, 0, 0.22);
}
.tab-pill-badge {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600;
  background: var(--bg-subtle); color: var(--text-sec);
}
.tab-pill-badge.ok { background: var(--green-bg); color: var(--green); }
.tab-pill-badge.warn { background: var(--amber-bg); color: var(--amber); }
.tab-pill-badge.run { background: var(--accent-soft); color: var(--accent); }
.tab-btn.active .tab-pill-badge {
  background: rgba(255, 255, 255, 0.2); color: inherit;
}
[data-theme="dark"] .tab-btn.active .tab-pill-badge {
  background: rgba(0, 0, 0, 0.22); color: inherit;
}
.hist-select {
  height: 32px; padding: 0 26px 0 10px; border-radius: 6px;
  border: 1px solid var(--border); background: var(--bg-surface);
  color: var(--text-sec); font-family: inherit; font-size: 12.5px; font-weight: 500;
  cursor: pointer; outline: none;
}
.hist-select.active {
  border-color: var(--text-main); color: var(--text-main); font-weight: 600; background: var(--bg-subtle);
}

.gate-hero {
  padding: 20px 22px; border-radius: 10px;
  border: 1px solid var(--border); background: var(--bg-surface);
  display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; flex-wrap: wrap;
}
.gate-hero.pass { background: var(--green-bg); border-color: var(--green-border); }
.gate-hero.blocked { background: var(--amber-bg); border-color: var(--amber-border); }
.gate-hero.running { background: var(--accent-soft); border-color: var(--accent-border); }

.progress-track {
  width: 100%; height: 7px; border-radius: 999px;
  background: rgba(113, 113, 122, 0.18); overflow: hidden; margin-top: 12px;
}
.progress-fill {
  height: 100%; border-radius: 999px; background: var(--accent);
  transition: width 0.28s ease, background-color 0.2s ease;
}
.progress-fill.pass { background: var(--green); }

.gate-card {
  margin-top: 20px; border-radius: 10px;
  border: 1px solid var(--border); background: var(--bg-surface); overflow: hidden;
}
.gate-card-hdr {
  padding: 13px 18px; border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.gate-card-title { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
.gate-card-sub { font-size: 12.5px; color: var(--text-muted); }

.branch-audit-row {
  padding: 15px 18px; border-bottom: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 10px;
}
.branch-audit-row:last-child { border-bottom: none; }
.branch-audit-top {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.branch-commit-list {
  display: flex; flex-direction: column; gap: 5px;
  padding: 9px 12px; border-radius: 7px; background: var(--bg-subtle); border: 1px solid var(--border);
}
.branch-commit-item {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  font-size: 12.5px; padding: 3px 4px; border-radius: 5px; cursor: pointer;
}
.branch-commit-item:hover { background: var(--bg-surface); color: var(--accent); }
.dep-notice {
  padding: 7px 11px; border-radius: 6px; font-size: 12.5px;
  background: var(--amber-bg); border: 1px solid var(--amber-border); color: var(--amber);
  display: flex; align-items: center; gap: 7px;
}

.check-row {
  padding: 14px 18px; border-bottom: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 9px;
}
.check-row:last-child { border-bottom: none; }
.check-row-main {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap;
}
.check-left { display: flex; align-items: flex-start; gap: 11px; min-width: 0; flex: 1; }
.check-icon {
  width: 22px; height: 22px; border-radius: 999px; flex-shrink: 0; margin-top: 1px;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--border); background: var(--bg-subtle); color: var(--text-muted);
}
.check-icon.pass { background: var(--green-bg); border-color: var(--green-border); color: var(--green); }
.check-icon.fail { background: var(--red-bg); border-color: var(--red); color: var(--red); }
.check-icon.warn { background: var(--amber-bg); border-color: var(--amber-border); color: var(--amber); }
.check-icon.running { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); }
@keyframes cockpit-spin { to { transform: rotate(360deg); } }
.spin-svg { animation: cockpit-spin 0.9s linear infinite; }

.dirty-chip-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.dirty-file-chip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 8px; border-radius: 5px; font-size: 12px; cursor: pointer;
  background: var(--bg-subtle); border: 1px solid var(--border); color: var(--text-main);
}
.dirty-file-chip:hover { border-color: var(--accent); color: var(--accent); }

.inline-todo-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.inline-todo-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 6px 10px; border-radius: 6px; background: var(--bg-subtle); border: 1px solid var(--border);
  font-size: 12.5px;
}

.suite-log-box {
  margin: 4px 0 0 33px; padding: 11px 14px; border-radius: 7px;
  background: #131519; color: #e2e8f0; border: 1px solid #2a2e37;
  max-height: 290px; overflow: auto; white-space: pre-wrap; word-break: break-word;
  font-size: 12px; line-height: 1.5;
}

.semver-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; padding: 16px 18px;
}
.semver-card {
  padding: 13px 15px; border-radius: 8px; border: 1.5px solid var(--border);
  background: var(--bg-surface); cursor: pointer; text-align: left; font-family: inherit;
  display: flex; flex-direction: column; gap: 5px;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.semver-card:hover { background: var(--bg-hover); }
.semver-card.selected {
  border-color: var(--accent); background: var(--accent-soft);
}
.semver-tag { font-size: 17px; font-weight: 700; color: var(--text-main); }
.semver-label { font-size: 12.5px; font-weight: 600; color: var(--text-sec); }
.semver-desc { font-size: 12px; color: var(--text-muted); line-height: 1.45; }

.changelog-editor {
  width: 100%; min-height: 230px; padding: 12px 14px; border-radius: 8px;
  border: 1px solid var(--border-strong); background: var(--bg-page); color: var(--text-main);
  font-family: "SF Mono", "JetBrains Mono", "PingFang SC", ui-monospace, monospace;
  font-size: 12.5px; line-height: 1.6; resize: vertical; outline: none;
}
.changelog-editor:focus { border-color: var(--accent); background: var(--bg-surface); }

.publish-lock-shield {
  margin: 16px 18px; padding: 16px 18px; border-radius: 9px;
  border: 1px dashed var(--amber-border); background: var(--amber-bg);
  display: flex; flex-direction: column; gap: 10px;
}
.confirm-box {
  margin: 14px 18px 4px; padding: 15px 18px; border-radius: 9px;
  border: 1.5px solid var(--accent); background: var(--accent-soft);
  display: flex; flex-direction: column; gap: 10px;
}
.btn-success {
  height: 36px; padding: 0 18px; border-radius: 7px; border: none;
  background: var(--green); color: #ffffff; font-family: inherit; font-size: 13.5px; font-weight: 600;
  cursor: pointer; display: inline-flex; align-items: center; gap: 7px;
}
.btn-success:hover { filter: brightness(1.06); }
.btn-success:disabled, .btn-primary:disabled {
  opacity: 0.48; cursor: not-allowed; filter: none;
}
@media (max-width: 780px) {
  .semver-grid { grid-template-columns: 1fr; }
  .suite-log-box { margin-left: 0; }
}

/* 本次版本变更与审查总览报告（居中文档大弹窗 + 审查页内联三栏速览卡） */
.digest-overview-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0;
}
.digest-col {
  padding: 14px 18px; border-right: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 8px; min-width: 0;
}
.digest-col:last-child { border-right: none; }
.digest-col-hdr {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  font-size: 13.5px; font-weight: 700; color: var(--text-main);
}
.digest-mini-list {
  display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none;
}
.digest-mini-item {
  font-size: 12.5px; color: var(--text-sec); line-height: 1.45;
  padding: 5px 8px; border-radius: 6px; background: var(--bg-subtle); border: 1px solid var(--border);
  display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
}
.digest-mini-item.clickable { cursor: pointer; }
.digest-mini-item.clickable:hover { border-color: var(--accent); color: var(--accent); background: var(--bg-surface); }

.report-modal-backdrop {
  position: fixed; inset: 0; z-index: 35;
  background: rgba(12, 13, 16, 0.52); backdrop-filter: blur(3px);
  display: none; align-items: center; justify-content: center; padding: 22px;
}
.report-modal-backdrop.open { display: flex; }
.report-modal {
  width: min(940px, 96vw); max-height: 88vh;
  background: var(--bg-surface); border: 1px solid var(--border-strong);
  border-radius: 12px; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28);
  display: flex; flex-direction: column; overflow: hidden;
}
.report-modal-hdr {
  padding: 16px 22px; border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
  display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap;
}
.report-modal-body {
  flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 18px 22px 26px;
  display: flex; flex-direction: column; gap: 16px;
}
.report-modal-body > * { flex-shrink: 0; }
.report-modal-ftr {
  flex-shrink: 0; padding: 13px 22px; border-top: 1px solid var(--border);
  background: var(--bg-subtle);
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.report-stat-grid {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px;
}
.report-stat-box {
  padding: 11px 14px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--bg-page);
  display: flex; flex-direction: column; gap: 3px;
}
.report-stat-val { font-size: 18px; font-weight: 700; color: var(--text-main); }
.report-stat-lbl { font-size: 12px; color: var(--text-muted); }

.report-sec {
  border: 1px solid var(--border); border-radius: 9px; background: var(--bg-surface);
}
.report-sec-hdr {
  padding: 10px 15px; background: var(--bg-subtle); border-bottom: 1px solid var(--border);
  border-radius: 8px 8px 0 0;
  font-size: 13.5px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.report-row {
  padding: 10px 15px; border-bottom: 1px solid var(--border);
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; font-size: 13px;
}
.report-row:last-child { border-bottom: none; }
.report-row.clickable { cursor: pointer; }
.report-row.clickable:hover { background: var(--bg-hover); }

.scope-switch {
  display: inline-flex; padding: 2px; border-radius: 7px;
  background: var(--bg-surface); border: 1px solid var(--border-strong); gap: 2px;
}
.scope-switch-btn {
  height: 27px; padding: 0 10px; border-radius: 5px; border: none;
  background: transparent; color: var(--text-sec); font-family: inherit; font-size: 12px; font-weight: 600;
  cursor: pointer;
}
.scope-switch-btn.active { background: var(--text-main); color: var(--bg-surface); }

@media (max-width: 820px) {
  .digest-overview-grid { grid-template-columns: 1fr; }
  .digest-col { border-right: none; border-bottom: 1px solid var(--border); }
  .digest-col:last-child { border-bottom: none; }
  .report-stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.ocr-panel {
  margin: 10px 0 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.ocr-panel.pass { border-color: var(--green-border); }
.ocr-panel.fail { border-color: #fecaca; }
[data-theme="dark"] .ocr-panel.fail { border-color: #7f1d1d; }

.ocr-panel-hdr {
  padding: 9px 13px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ocr-sev-strip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.ocr-sev-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-muted);
}
.ocr-sev-pill.active-critical {
  background: #fef2f2;
  color: #dc2626;
  border-color: #fca5a5;
}
.ocr-sev-pill.active-high {
  background: #fff1f2;
  color: #e11d48;
  border-color: #fda4af;
}
.ocr-sev-pill.active-medium {
  background: var(--amber-soft);
  color: var(--amber);
  border-color: var(--amber-border);
}
.ocr-sev-pill.active-low {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent-border);
}
[data-theme="dark"] .ocr-sev-pill.active-critical,
[data-theme="dark"] .ocr-sev-pill.active-high {
  background: rgba(239, 68, 68, 0.16);
  color: #fca5a5;
  border-color: rgba(239, 68, 68, 0.42);
}

.ocr-summary-line {
  padding: 9px 13px;
  font-size: 12.8px;
  color: var(--text-main);
  line-height: 1.55;
  border-bottom: 1px solid var(--border);
}
.ocr-summary-line:last-child { border-bottom: none; }

.ocr-impact-list {
  margin: 6px 0 0;
  padding-left: 18px;
  color: var(--text-sec);
  font-size: 12.2px;
  line-height: 1.55;
}
.ocr-finding-list {
  display: flex;
  flex-direction: column;
}
.ocr-finding-card {
  padding: 10px 13px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: background 0.14s ease;
}
.ocr-finding-card:last-child { border-bottom: none; }
.ocr-finding-card.clickable { cursor: pointer; }
.ocr-finding-card.clickable:hover { background: var(--bg-hover); }
.ocr-finding-card.sev-critical,
.ocr-finding-card.sev-high { border-left-color: var(--red); }
.ocr-finding-card.sev-medium { border-left-color: var(--amber); }
.ocr-finding-card.sev-low { border-left-color: var(--accent); }

.ocr-finding-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ocr-finding-loc {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-main);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 1px 7px;
}
.ocr-finding-body {
  font-size: 12.6px;
  color: var(--text-sec);
  line-height: 1.58;
}
</style>
</head>
<body>

<header class="topbar">
  <div class="topbar-inner">
    <div class="brand-group">
      <span class="brand-title">MailLite 发版统筹看板</span>
      <span class="ver-route tabular" id="verRoute">线上 v-- ➔ 下一版 v--</span>
    </div>
    <div class="nav-tabs" id="viewTabs"></div>
    <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
      <button class="action-btn" id="btnUndoTop" style="display:none;color:var(--amber);border-color:var(--amber-border);">撤销上次删除</button>
      <a class="circle-icon-btn" id="linkGithubRepoCircle" href="https://github.com/jzPPP3333/MailLite" target="_blank" rel="noopener noreferrer" title="在新标签页打开 GitHub 开源仓库 (jzPPP3333/MailLite)">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.93.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.68-1.28-1.68-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>
      </a>
      <button class="gh-top-pill" id="btnGithubHub" type="button" title="展开 / 收起 GitHub Issues 同步派单与 Actions CI 状态面板">
        <span class="dot dot-info" id="ghTopCiDot" style="width:7px;height:7px;margin:0;"></span>
        <span id="ghTopCiText">GitHub</span>
        <span class="gh-issue-count tabular" id="ghTopIssueBadge">0</span>
      </button>
      <div class="mount-dropdown" id="ternMountWrap">
        <button class="action-btn" id="btnTernMount" type="button" style="color:var(--accent);border-color:var(--accent-border);background:var(--accent-soft);font-weight:600;" title="将本工作台原生嵌入 Tern 终端内显示">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M14 3v18"/></svg>
          <span>挂载到 Tern ▾</span>
        </button>
        <div class="mount-menu" id="ternMountMenu">
          <button type="button" class="mount-opt" data-tern-mount="beside">
            <strong>右侧分屏侧栏（推荐）</strong>
            <span class="mount-opt-sub">停靠在当前 AI 终端右侧，边聊边管</span>
          </button>
          <button type="button" class="mount-opt" data-tern-mount="tab">
            <strong>独立常驻标签页</strong>
            <span class="mount-opt-sub">在 Tern 顶部固定「发版工作台」宽屏标签</span>
          </button>
          <button type="button" class="mount-opt" data-tern-mount="pip">
            <strong>右上角悬浮小窗 (PiP)</strong>
            <span class="mount-opt-sub">以画中画悬浮在终端右上角随时盯盘</span>
          </button>
        </div>
      </div>
      <button class="action-btn" id="btnCopy">复制清单</button>
      <button class="action-btn" id="btnRefresh">刷新</button>
      <button class="action-btn" id="btnTheme">深浅色</button>
    </div>
  </div>
</header>

<main class="container">
  <div id="dashboardMainWrap">
  <!-- 第 1 区：一句话发版红绿灯总判断 -->
  <section id="readinessBanner" class="status-banner info">
    <div>
      <div class="status-badge" id="rdBadge">正在读取仓库状态...</div>
      <h1 class="status-headline" id="rdHeadline">正在汇总各工位与活跃 AI 会话...</h1>
      <p class="status-sub" id="rdSub"></p>
    </div>
    <div style="text-align:right;flex-shrink:0;font-size:12.5px;color:var(--text-sec);display:flex;flex-direction:column;align-items:flex-end;gap:6px;" class="tabular">
      <div id="prodProbe">本机服务检测中</div>
      <div id="updTime" style="color:var(--text-muted);"></div>
      <div id="rdQuickActions" style="display:flex;gap:6px;margin-top:2px;"></div>
    </div>
  </section>

  <!-- 第 2 区：新功能 vs Bug 修复 双栏登记、指派 AI 会话与对账 -->
  <section class="section-block">
    <div class="section-head">
      <h2 class="section-title" id="ledgerMainTitle">本版任务派单与成果总账</h2>
      <div class="section-desc" id="wtFilterBar"></div>
    </div>

    <!-- GitHub 仓库 Issues & Actions 实时连接与一键入账/关单面板 -->
    <div id="githubHubPanel" class="gh-hub-panel"></div>

    <!-- 自动探测到已在运行但尚未记入看板的 AI 会话时，浮现一键补记入账条 -->
    <div id="unrecordedBanner" class="unrecorded-bar"></div>

    <div class="dual-grid">
      <!-- 左列：新功能与体验优化 -->
      <div class="ledger-panel">
        <div class="ledger-hdr">
          <div class="ledger-hdr-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--green)" stroke-width="2" stroke-linecap="round"><path d="M12 3v18M3 12h18"/></svg>
            <span>新功能与体验优化</span>
            <span class="count-chip tabular" id="featCount">0</span>
          </div>
          <button class="mini-btn" id="btnClearFeatDone" style="display:none;">清理已完成</button>
        </div>
        <form class="quick-form" id="formAddFeat">
          <div class="quick-row">
            <input class="quick-input" id="inputAddFeat" type="text" placeholder="输入本版要做的新功能或优化（支持 ⌘V 粘贴截图 / 拖入图片）..." autocomplete="off" />
            <button class="img-btn" type="button" data-pick-img="feat" title="选择参考截图（也可直接在输入框 ⌘V 粘贴或拖入图片）">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
              <span>贴图</span>
            </button>
            <input type="file" id="fileImg-feat" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
            <button class="btn-primary" type="submit">加入本版</button>
          </div>
          <div class="quick-row">
            <select class="quick-select" id="selFeatStation" title="指派给哪个开发工位的 AI"></select>
            <select class="quick-select" id="selFeatConv" title="可连续点选绑定多个现有聊天会话或 Tern 标签页" style="flex:1;"></select>
          </div>
          <div class="sess-pill-strip" id="draftSess-feat"></div>
          <div class="thumb-strip" id="draftImgs-feat"></div>
        </form>
        <div id="featList"></div>
      </div>

      <!-- 右列：Bug 修复与问题清零 -->
      <div class="ledger-panel">
        <div class="ledger-hdr">
          <div class="ledger-hdr-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--amber)" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>
            <span>Bug 修复与问题清零</span>
            <span class="count-chip tabular" id="fixCount">0</span>
          </div>
          <button class="mini-btn" id="btnClearFixDone" style="display:none;">清理已完成</button>
        </div>
        <form class="quick-form" id="formAddFix">
          <div class="quick-row">
            <input class="quick-input" id="inputAddFix" type="text" placeholder="输入发现的待修 Bug（可直接 ⌘V 粘贴截图或拖入图片）..." autocomplete="off" />
            <button class="img-btn" type="button" data-pick-img="fix" title="选择报错截图（也可直接按 ⌘V 粘贴剪贴板截图或拖入图片）">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
              <span>贴图</span>
            </button>
            <input type="file" id="fileImg-fix" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
            <button class="btn-primary" type="submit">登记 Bug</button>
          </div>
          <div class="quick-row">
            <select class="quick-select" id="selFixStation" title="默认交给 Bug 快修工位隔离修复"></select>
            <select class="quick-select" id="selFixConv" title="可连续点选绑定多个现有聊天会话或 Tern 标签页" style="flex:1;"></select>
          </div>
          <div class="sess-pill-strip" id="draftSess-fix"></div>
          <div class="thumb-strip" id="draftImgs-fix"></div>
        </form>
        <div id="fixList"></div>
      </div>
    </div>
  </section>

  <!-- 第 3 区：5 个开发工位与本机 Antigravity 真实会话对应表 -->
  <section class="section-block">
    <div class="section-head">
      <h2 class="section-title">5 个开发工位 & 关联的 AI 聊天会话</h2>
      <span class="section-desc">每个工位对应独立文件夹与分支；点上方任务的「派给 AI」，切到对应工位的会话粘贴即可开干</span>
    </div>
    <div id="wtTable" class="wt-table-wrap"></div>
  </section>

  <!-- 第 4 区：这次动了软件的哪些地方？ -->
  <section class="section-block" id="areasSection">
    <div class="section-head">
      <h2 class="section-title">这次动了软件的哪些地方？</h2>
      <span class="section-desc" id="areaSummaryStats">点击功能板块可展开具体文件，点击文件可查看修改代码</span>
    </div>
    <div id="areaList" class="area-list"></div>
  </section>

  <!-- 第 5 区：随手灵感暂存箱 -->
  <section class="section-block">
    <div class="section-head">
      <h2 class="section-title">随手暂存箱（不急着这版发的新点子先放这里，随时可提入本版或删除）</h2>
      <span class="section-desc">同步保存在仓库 TODO.md 中</span>
    </div>
    <div class="inbox-box">
      <form class="quick-form" id="formAddInbox">
        <div class="quick-row">
          <input class="quick-input" id="inputAddInbox" type="text" placeholder="临时冒出的新想法或非紧急小问题（支持 ⌘V 粘贴截图），先记下来避免顺手混改..." autocomplete="off" />
          <select class="quick-select" id="selInboxStation"></select>
          <select class="quick-select" id="selInboxConv" title="可选：连续点选绑定多个现有会话" style="max-width:240px;"></select>
          <button class="img-btn" type="button" data-pick-img="inbox" title="附加参考截图（也支持 ⌘V 粘贴或拖入）">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
            <span>贴图</span>
          </button>
          <input type="file" id="fileImg-inbox" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
          <button class="action-btn" type="submit" style="background:var(--bg-surface);font-weight:600;">存入暂存箱</button>
        </div>
        <div class="sess-pill-strip" id="draftSess-inbox"></div>
        <div class="thumb-strip" id="draftImgs-inbox"></div>
      </form>
      <div id="inboxList"></div>
    </div>
  </section>
  </div>
  <div id="reviewViewWrap" style="display:none;"></div>
  <div id="publishViewWrap" style="display:none;"></div>
</main>

<!-- 底部提示与防误删一键撤销 / 一键跳会话条 -->
<div id="toastBar" class="toast-bar">
  <span id="toastMsg"></span>
  <button id="toastJumpBtn" class="toast-undo-btn" style="display:none;">切过去看执行</button>
  <button id="toastUndoBtn" class="toast-undo-btn" style="display:none;">撤销恢复</button>
</div>

<!-- 右侧按需滑出的代码对比抽屉 -->
<div id="drawerBackdrop" class="drawer-backdrop"></div>
<aside id="codeDrawer" class="drawer" aria-hidden="true">
  <div class="drawer-hdr">
    <div style="min-width:0;">
      <div id="drTitle" style="font-weight:700;font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">代码变更详情</div>
      <div id="drSub" class="mono" style="color:var(--text-muted);font-size:12px;"></div>
    </div>
    <button class="action-btn" id="btnCloseDrawer">关闭</button>
  </div>
  <div id="drMeta" class="drawer-meta" style="display:none;"></div>
  <div id="drBody" class="drawer-body mono"></div>
</aside>

<!-- 截图高清放大预览灯箱 -->
<div id="lightbox" class="lightbox-backdrop" aria-hidden="true">
  <div class="lightbox-inner" id="lightboxInner">
    <img id="lightboxImg" class="lightbox-img" src="" alt="任务参考截图" />
    <div class="lightbox-bar">
      <button type="button" class="lightbox-btn" id="lbPrevBtn">上一张</button>
      <span id="lightboxCaption" class="mono"></span>
      <button type="button" class="lightbox-btn" id="lbNextBtn">下一张</button>
      <button type="button" class="lightbox-btn" id="lbCloseBtn">关闭 (Esc)</button>
    </div>
  </div>
</div>

<!-- 审查后弹出的「本次版本更新 / 修复 / 修改模块总览报告」居中文档大弹窗 -->
<div id="releaseReportModal" class="report-modal-backdrop" aria-hidden="true">
  <div class="report-modal" id="releaseReportDialog" role="dialog" aria-modal="true">
    <div class="report-modal-hdr" id="repModalHdr"></div>
    <div class="report-modal-body" id="repModalBody"></div>
    <div class="report-modal-ftr" id="repModalFtr"></div>
  </div>
</div>

<script>
const state = {
  data: null,
  releaseState: null,
  viewMode: "current",
  filterWt: "all",
  openAreas: new Set(),
  openSuiteLogs: new Set(),
  selectedReleaseTag: "",
  changelogDirty: false,
  changelogDraftText: "",
  showPublishConfirm: false,
  reportModalOpen: false,
  reportScope: "mainline",
  autoOpenReportAfterReview: false,
  formulaSyncing: false,
  formulaOutput: "",
  fastPollTimer: null,
  editingLine: null,
  editingImages: [],
  editingSessions: [],
  editingUploading: 0,
  draftImages: { feat: [], fix: [], inbox: [] },
  draftSessions: { feat: [], fix: [], inbox: [] },
  draftUploading: { feat: 0, fix: 0, inbox: 0 },
  uploadingCount: 0,
  lightboxImgs: [],
  lightboxIdx: 0,
  toastTimer: null,
  selectorsInitialized: false,
  navReqSeq: 0,
  prewarmedRelease: false,
  ghPanelToggled: null,
  ghSyncing: false,
};

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

function fmtRich(s) {
  return esc(s).replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
}

function showToast(msg, showUndo = false, duration = 6500, focusBlockId = "") {
  const bar = document.getElementById("toastBar");
  document.getElementById("toastMsg").textContent = msg;
  document.getElementById("toastUndoBtn").style.display = showUndo ? "inline-block" : "none";
  const jumpBtn = document.getElementById("toastJumpBtn");
  if (focusBlockId) {
    jumpBtn.style.display = "inline-block";
    jumpBtn.setAttribute("data-bid", focusBlockId);
  } else {
    jumpBtn.style.display = "none";
  }
  bar.classList.add("show");
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => bar.classList.remove("show"), duration);
}

async function apiGet(url) {
  const r = await fetch(url, { cache: "no-store" });
  return r.json();
}

async function apiPost(url, payload) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cockpit-Action": "1" },
    body: JSON.stringify(payload),
  });
  return r.json();
}

function scheduleIdleReleasePrewarm() {
  if (state.prewarmedRelease || state.releaseState) return;
  state.prewarmedRelease = true;
  setTimeout(async () => {
    if (state.releaseState) return;
    try {
      const relData = await apiGet("/api/release/state");
      syncReleaseStateModel(relData);
      if (state.viewMode === "review" || state.viewMode === "publish") {
        renderAll();
      }
    } catch (_) {}
  }, 100);
}

async function revalidateActiveView() {
  const seq = ++state.navReqSeq;
  const mode = state.viewMode;
  if (mode === "review" || mode === "publish") {
    const relData = await apiGet("/api/release/state");
    if (seq !== state.navReqSeq) return;
    syncReleaseStateModel(relData);
    renderAll();
    syncFastPollTimer();
    return;
  }
  const qs = `?mode=${encodeURIComponent(mode)}&wt=${encodeURIComponent(state.filterWt)}`;
  const dashData = await apiGet(`/api/dashboard${qs}`);
  if (seq !== state.navReqSeq) return;
  state.data = dashData;
  renderAll();
  syncFastPollTimer();
  scheduleIdleReleasePrewarm();
}

async function refresh() {
  await revalidateActiveView();
}
function syncReleaseStateModel(relData) {
  state.releaseState = relData;
  if (!relData) return;
  const validTags = (relData.versionOptions || []).map(o => o.tag);
  if (!state.selectedReleaseTag || !validTags.includes(state.selectedReleaseTag)) {
    state.selectedReleaseTag = relData.recommendedTag || (validTags[0] || "");
  }
  if (!state.changelogDirty) {
    state.changelogDraftText = (relData.changelog && relData.changelog.content) || "";
  }
  (relData.suites || []).forEach(s => {
    if (s.status === "fail" || s.status === "running") {
      state.openSuiteLogs.add(s.id);
    }
  });
}

function hasBranchOcrRunning(relObj) {
  return Boolean(relObj && (relObj.pendingBranches || []).some(b => Boolean(b.ocrRunning)));
}

async function refreshReleaseStateOnly() {
  const relData = await apiGet("/api/release/state");
  const prevRel = state.releaseState;
  const wasReviewRunning = Boolean(prevRel && prevRel.reviewRun && prevRel.reviewRun.running);
  const wasAnyRunning = Boolean(
    prevRel && (prevRel.reviewRun.running || prevRel.publishRun.running || hasBranchOcrRunning(prevRel))
  );
  syncReleaseStateModel(relData);
  const nowReviewRunning = Boolean(relData && relData.reviewRun && relData.reviewRun.running);
  const nowAnyRunning = Boolean(
    relData && (relData.reviewRun.running || relData.publishRun.running || hasBranchOcrRunning(relData))
  );
  if (wasAnyRunning && !nowAnyRunning) {
    const shouldAutoPopReport = wasReviewRunning && !nowReviewRunning && state.autoOpenReportAfterReview;
    state.autoOpenReportAfterReview = false;
    await refresh();
    if (shouldAutoPopReport) {
      openReleaseReportModal();
    }
    return;
  }
  if (state.viewMode === "review") renderReviewView();
  else if (state.viewMode === "publish") renderPublishView();
  if (state.reportModalOpen) renderReleaseReportModal();
  syncFastPollTimer();
}

function syncFastPollTimer() {
  const rel = state.releaseState;
  const sum = (state.data && state.data.releaseGateSummary) || {};
  const needFast = Boolean(
    (rel && (rel.reviewRun.running || rel.publishRun.running || hasBranchOcrRunning(rel))) ||
    sum.reviewRunning ||
    sum.branchOcrRunning ||
    sum.publishRunning
  );
  if (needFast && !state.fastPollTimer) {
    state.fastPollTimer = setInterval(() => {
      if (!document.hidden) refreshReleaseStateOnly();
    }, 1200);
  } else if (!needFast && state.fastPollTimer) {
    clearInterval(state.fastPollTimer);
    state.fastPollTimer = null;
  }
}

function splitSessionTokensJs(raw) {
  const parts = Array.isArray(raw)
    ? raw.map(s => String(s || "").trim()).filter(Boolean)
    : String(raw || "").split("|").map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const subs = p.split(/[\s,，、;；]+/).map(x => x.trim()).filter(Boolean);
    if (subs.length >= 2 && subs.every(x => /^#?(?:[0-9a-fA-F]{8}|T[0-9]{5}|Tern#[0-9]+)$/.test(x))) {
      for (const sp of subs) {
        if (!out.includes(sp)) out.push(sp);
      }
    } else if (!out.includes(p)) {
      out.push(p);
    }
  }
  return out;
}

function extractTernBlockId(note) {
  const m = String(note || "").match(/Tern#([0-9]+)/);
  return m ? m[1] : "";
}

function extractAllTernBlockIds(noteOrList) {
  const joined = Array.isArray(noteOrList) ? noteOrList.join(" | ") : String(noteOrList || "");
  const out = [];
  const re = /Tern#([0-9]+)/g;
  let m;
  while ((m = re.exec(joined)) !== null) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

function formatShortSessionDisplay(token) {
  const s = String(token || "").trim();
  const bid = extractTernBlockId(s);
  if (bid) {
    const cleanHead = s.replace(/·?Tern#[0-9]+/g, "").replace(/^已派发·?/, "").trim();
    if (cleanHead) return `${cleanHead} (Tern#${bid.slice(-4)})`;
    return `Tern 会话 #${bid.slice(-4)}`;
  }
  return s;
}

function renderSessionPillsHtml(list, scopePrefix) {
  return (list || []).map((tok, idx) => `
    <span class="sess-pill" title="${esc(tok)}">
      <span>${esc(formatShortSessionDisplay(tok))}</span>
      <button type="button" class="sess-pill-del" data-del-sess-scope="${esc(scopePrefix)}" data-del-sess-idx="${idx}" title="移除此绑定会话">×</button>
    </span>
  `).join("");
}

function bindSessionPillRemovers(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll("[data-del-sess-scope]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const sc = btn.getAttribute("data-del-sess-scope") || "";
      const idx = Number(btn.getAttribute("data-del-sess-idx"));
      if (sc.startsWith("draft:")) {
        const key = sc.slice(6);
        if (state.draftSessions[key]) {
          state.draftSessions[key].splice(idx, 1);
          refreshDraftSessStrip(key);
        }
      } else if (sc.startsWith("edit:")) {
        const ln = Number(sc.slice(5));
        state.editingSessions.splice(idx, 1);
        refreshEditingSessStrip(ln);
      }
    });
  });
}

function refreshDraftSessStrip(key) {
  const el = document.getElementById(`draftSess-${key}`);
  if (el) {
    el.innerHTML = renderSessionPillsHtml(state.draftSessions[key], `draft:${key}`);
    bindSessionPillRemovers(el);
  }
  const selMap = { feat: ["selFeatConv", "selFeatStation"], fix: ["selFixConv", "selFixStation"], inbox: ["selInboxConv", "selInboxStation"] };
  const pair = selMap[key];
  if (pair) {
    const stEl = document.getElementById(pair[1]);
    updateConvDropdown(pair[0], stEl ? stEl.value : "", state.draftSessions[key]);
  }
}

function refreshEditingSessStrip(ln) {
  const el = document.getElementById(`editSessStrip-${ln}`);
  if (el) {
    el.innerHTML = renderSessionPillsHtml(state.editingSessions, `edit:${ln}`);
    bindSessionPillRemovers(el);
  }
  const bindSel = document.getElementById(`editBindSelect-${ln}`);
  const assSel = document.getElementById(`editAssignee-${ln}`);
  if (bindSel) {
    bindSel.innerHTML = buildMultiConvOptionsHtml(assSel ? assSel.value : "", state.editingSessions, "+ 追加绑定会话（可连选多个）...");
  }
}

function buildMultiConvOptionsHtml(wtName, selectedList, placeholderText) {
  const allConvs = (state.data && state.data.conversations) || [];
  const chosenSet = new Set(selectedList || []);
  const sameWt = allConvs.filter(c => c.wtName === wtName);
  const otherLive = allConvs.filter(c => c.wtName !== wtName && (c.running || c.blockId));

  const renderOpt = (c, showWtPrefix = false) => {
    const val = c.bindToken || `${c.shortId}·${c.title.slice(0, 16)}`;
    const picked = chosenSet.has(val);
    const stPrefix = c.running ? "运行中 · " : (c.blockId ? "已开标签 · " : "历史 · ");
    const wtPrefix = showWtPrefix ? `[${c.wtName}] ` : "";
    const recSuffix = !c.recorded ? " [未入账]" : "";
    return `<option value="${esc(val)}" data-wt="${esc(c.wtName)}">${picked ? "✓ 已选 · " : ""}${esc(wtPrefix)}${stPrefix}「${esc(c.displayName || c.title)}」(#${esc(c.shortId)})${recSuffix}</option>`;
  };

  const parts = [`<option value="">${esc(placeholderText)}</option>`];
  if (sameWt.length > 0) {
    parts.push(`<optgroup label="当前所选工位会话（点选即可加入绑定列表）">${sameWt.map(c => renderOpt(c, false)).join("")}</optgroup>`);
  }
  if (otherLive.length > 0) {
    parts.push(`<optgroup label="其他工位活跃会话（支持跨工位同时合绑多个会话）">${otherLive.map(c => renderOpt(c, true)).join("")}</optgroup>`);
  }
  return parts.join("");
}

function populateStationAndConvSelects() {
  const d = state.data;
  const stOpts = (defaultWt) => d.stations.map(s =>
    `<option value="${esc(s.wtName)}" ${s.wtName === defaultWt ? "selected" : ""}>交给：${esc(s.aiLabel)}</option>`
  ).join("");

  const featSt = document.getElementById("selFeatStation");
  const fixSt = document.getElementById("selFixStation");
  const inbSt = document.getElementById("selInboxStation");

  const prevFeat = featSt.value || "MailLite-ui";
  const prevFix = fixSt.value || "mailbox-fix";
  const prevInb = inbSt.value || "MailLite-ui";

  featSt.innerHTML = stOpts(prevFeat);
  fixSt.innerHTML = stOpts(prevFix);
  inbSt.innerHTML = stOpts(prevInb);

  updateConvDropdown("selFeatConv", featSt.value, state.draftSessions.feat);
  updateConvDropdown("selFixConv", fixSt.value, state.draftSessions.fix);
  updateConvDropdown("selInboxConv", inbSt.value, state.draftSessions.inbox);

  if (!state.selectorsInitialized) {
    featSt.addEventListener("change", () => updateConvDropdown("selFeatConv", featSt.value, state.draftSessions.feat));
    fixSt.addEventListener("change", () => updateConvDropdown("selFixConv", fixSt.value, state.draftSessions.fix));
    inbSt.addEventListener("change", () => updateConvDropdown("selInboxConv", inbSt.value, state.draftSessions.inbox));

    const bindDraftMultiPicker = (selId, key) => {
      const selEl = document.getElementById(selId);
      if (!selEl) return;
      selEl.addEventListener("change", () => {
        const val = selEl.value;
        selEl.value = "";
        if (!val) return;
        if (!state.draftSessions[key].includes(val)) {
          state.draftSessions[key].push(val);
        }
        refreshDraftSessStrip(key);
      });
    };
    bindDraftMultiPicker("selFeatConv", "feat");
    bindDraftMultiPicker("selFixConv", "fix");
    bindDraftMultiPicker("selInboxConv", "inbox");
    state.selectorsInitialized = true;
  }
}

function updateConvDropdown(selectId, wtName, selectedList = []) {
  const el = document.getElementById(selectId);
  if (!el || !state.data) return;
  const count = (selectedList || []).length;
  const hint = count > 0
    ? `+ 已绑 ${count} 个会话，继续点选可叠加绑定更多...`
    : `+ 关联会话：可连选绑定多个现有会话（不选则点派单时新开）`;
  el.innerHTML = buildMultiConvOptionsHtml(wtName, selectedList, hint);
}
async function quickRecordSession(wtName, rawTitle, bindToken, kind) {
  const cleanTitle = String(rawTitle || "").trim() || "补记在途 AI 任务";
  const res = await apiPost("/api/todo/add", {
    basket: "next",
    kind: kind || (wtName === "mailbox-fix" ? "fix" : "feat"),
    assignee: wtName,
    sessionNote: bindToken,
    text: cleanTitle,
    images: [],
  });
  if (res && res.ok) {
    if (typeof res.lineIndex === "number" && res.lineIndex >= 0) {
      state.editingLine = res.lineIndex;
      state.editingImages = [];
      state.editingSessions = bindToken ? [bindToken] : [];
    }
    state.viewMode = "current";
    await refresh();
    showToast("已将该在途会话补记入账并绑定 Tern 窗口！可继续追加绑定其他会话或修改标题", false, 5000);
    if (state.editingLine !== null) {
      const inp = document.getElementById(`editTxt-${state.editingLine}`);
      if (inp) {
        inp.scrollIntoView({ behavior: "smooth", block: "center" });
        inp.focus();
        inp.select();
      }
    }
  }
}

const IMG_ICON_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>';

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

function extractImageFilesFromTransfer(dt) {
  if (!dt) return [];
  const out = [];
  if (dt.items && dt.items.length) {
    for (let i = 0; i < dt.items.length; i++) {
      const it = dt.items[i];
      if (it.kind === "file" && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(it.type)) {
        const f = it.getAsFile();
        if (f) out.push(f);
      }
    }
  }
  if (out.length === 0 && dt.files && dt.files.length) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      if (/^image\/(png|jpeg|jpg|webp|gif)$/i.test(f.type)) out.push(f);
    }
  }
  return out;
}

function openLightbox(images, startIdx = 0) {
  if (!images || !images.length) return;
  state.lightboxImgs = images;
  state.lightboxIdx = Math.max(0, Math.min(startIdx, images.length - 1));
  updateLightboxView();
  document.getElementById("lightbox").classList.add("open");
}

function updateLightboxView() {
  const imgs = state.lightboxImgs;
  if (!imgs.length) return;
  const nm = imgs[state.lightboxIdx];
  document.getElementById("lightboxImg").src = `/api/media/${encodeURIComponent(nm)}`;
  document.getElementById("lightboxCaption").textContent =
    imgs.length > 1 ? `(${state.lightboxIdx + 1} / ${imgs.length}) ${nm}` : nm;
  document.getElementById("lbPrevBtn").style.display = imgs.length > 1 ? "inline-block" : "none";
  document.getElementById("lbNextBtn").style.display = imgs.length > 1 ? "inline-block" : "none";
}

function stepLightbox(delta) {
  const len = state.lightboxImgs.length;
  if (len <= 1) return;
  state.lightboxIdx = (state.lightboxIdx + delta + len) % len;
  updateLightboxView();
}

function closeLightbox() {
  document.getElementById("lightbox").classList.remove("open");
  document.getElementById("lightboxImg").src = "";
}

function renderThumbsHtml(images, removeScope = "", uploadingN = 0) {
  const list = Array.isArray(images) ? images : [];
  const joined = esc(list.join(","));
  const cards = list.map((nm, idx) => {
    const delBtn = removeScope
      ? `<button type="button" class="thumb-del" data-remove-scope="${esc(removeScope)}" data-remove-idx="${idx}" title="移除这张截图">×</button>`
      : "";
    return `<div class="thumb-card" data-preview-imgs="${joined}" data-preview-idx="${idx}" title="点击放大查看截图">
      <img src="/api/media/${encodeURIComponent(nm)}" loading="lazy" alt="截图 ${idx + 1}" />
      ${delBtn}
    </div>`;
  });
  for (let i = 0; i < uploadingN; i++) {
    cards.push(`<div class="thumb-uploading">上传中…</div>`);
  }
  return cards.join("");
}

function bindThumbInteractions(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll("[data-remove-scope]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const scope = btn.getAttribute("data-remove-scope") || "";
      const idx = Number(btn.getAttribute("data-remove-idx"));
      if (scope.startsWith("draft:")) {
        const key = scope.slice(6);
        if (state.draftImages[key]) {
          state.draftImages[key].splice(idx, 1);
          refreshDraftStrip(key);
        }
      } else if (scope.startsWith("edit:")) {
        const ln = Number(scope.slice(5));
        state.editingImages.splice(idx, 1);
        refreshEditingStrip(ln);
      }
    });
  });

  rootEl.querySelectorAll("[data-preview-imgs]").forEach(card => {
    card.addEventListener("click", e => {
      e.stopPropagation();
      const raw = card.getAttribute("data-preview-imgs") || "";
      const imgs = raw.split(",").filter(Boolean);
      const idx = Number(card.getAttribute("data-preview-idx") || 0);
      openLightbox(imgs, idx);
    });
  });
}

function refreshDraftStrip(key) {
  const el = document.getElementById(`draftImgs-${key}`);
  if (!el) return;
  el.innerHTML = renderThumbsHtml(state.draftImages[key], `draft:${key}`, state.draftUploading[key] || 0);
  bindThumbInteractions(el);
}

function refreshEditingStrip(ln) {
  const el = document.getElementById(`editThumbs-${ln}`);
  if (!el) return;
  el.innerHTML = renderThumbsHtml(state.editingImages, `edit:${ln}`, state.editingUploading || 0);
  bindThumbInteractions(el);
}

async function uploadImagesToTarget(files, targetKey, editingLn = null) {
  if (!files || !files.length) return;
  for (const file of files) {
    state.uploadingCount++;
    if (editingLn !== null) {
      state.editingUploading++;
      refreshEditingStrip(editingLn);
    } else {
      state.draftUploading[targetKey] = (state.draftUploading[targetKey] || 0) + 1;
      refreshDraftStrip(targetKey);
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await apiPost("/api/media/upload", { dataUrl });
      if (res && res.ok && res.name) {
        if (editingLn !== null) {
          state.editingImages.push(res.name);
        } else {
          state.draftImages[targetKey].push(res.name);
        }
      } else {
        showToast((res && res.error) || "图片上传失败", false, 4000);
      }
    } catch (_) {
      showToast("读取或上传截图失败，请重试", false, 4000);
    } finally {
      state.uploadingCount = Math.max(0, state.uploadingCount - 1);
      if (editingLn !== null) {
        state.editingUploading = Math.max(0, state.editingUploading - 1);
        refreshEditingStrip(editingLn);
      } else {
        state.draftUploading[targetKey] = Math.max(0, (state.draftUploading[targetKey] || 1) - 1);
        refreshDraftStrip(targetKey);
      }
    }
  }
}

function buildDispatchPrompt(item) {
  const st = (state.data.stations || []).find(s => s.wtName === item.assignee) || state.data.stations[0];
  const ports = (st.ports || []).map(p => `${p[0]}(${p[1]})`).join(" / ");
  const typeCn = item.kind === "fix" ? "Bug 修复" : "新功能 / 体验优化";
  const convHint = item.sessionNote ? `\n- 关联会话备注：${item.sessionNote}` : "";
  const rootPath = (state.data && state.data.stations && state.data.stations[0] && state.data.stations[0].path) || "";
  const mediaDir = (state.data && state.data.mediaDir) || (rootPath ? `${rootPath}/private_cockpit_media` : "private_cockpit_media");
  const imgHint = (item.images && item.images.length > 0)
    ? `\n- 附带参考截图（请务必在开工第一步调用 read_file 查看以下截图还原现场）：\n` +
      item.images.map((nm, idx) => `  ${idx + 1}. ${mediaDir}/${nm}`).join("\n")
    : "";
  return [
    `请认领并处理 TODO.md 中的这项${typeCn}任务：`,
    `- 任务内容：${item.title}`,
    `- 指定工位目录：${st.path}（常驻分支 ${st.branch}${ports ? "，专属端口 " + ports : ""}）${convHint}${imgHint}`,
    `- 执行要求：`,
    `  1. 开工前请先检查当前会话的工作区目录是否为 ${st.path}；如果不是，请立即提醒我切换到 ${st.wtName} 工作区会话再执行，严禁在其他分支顺手混改。`,
    `  2. 修改完成并通过必要验证及本工位热更新后，请将 ${rootPath ? rootPath + "/TODO.md" : "TODO.md"} 中对应条目勾选为 [x]。`,
    st.branch === "dev"
      ? `  3. 确认主线测试通过并执行 make reload 热更新。`
      : `  3. 在 ${st.branch} 分支完成 git commit，并按 AGENTS.md 规范移交主线 dev 会话审核合入。`,
  ].join("\n");
}

function switchViewMode(mode) {
  if (!mode || mode === state.viewMode) return;
  state.viewMode = mode;
  state.editingLine = null;
  state.showPublishConfirm = false;
  state.openAreas.clear();
  // 0ms 乐观瞬切：同一帧立即切换顶部标签选中态与视图面板，随后后台单接口无感校验最新数据
  renderAll();
  window.scrollTo(0, 0);
  revalidateActiveView();
}

const LOCK_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const CHECK_CIRCLE_SVG = '<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.3 2.3 4.7-4.8"/></svg>';

function renderAll() {
  const d = state.data;
  if (!d) return;
  document.getElementById("verRoute").textContent = `线上 ${d.latestTag} ➔ 下一版预计 ${d.targetVersion}`;

  const undoTop = document.getElementById("btnUndoTop");
  if (d.canUndo) {
    undoTop.style.display = "inline-flex";
    undoTop.textContent = `撤销删除 (${d.lastUndoLabel.slice(0, 10)}${d.lastUndoLabel.length > 10 ? "…" : ""})`;
  } else {
    undoTop.style.display = "none";
  }

  populateStationAndConvSelects();

  const gs = d.releaseGateSummary || {};
  const isApproved = state.releaseState ? Boolean(state.releaseState.reviewApproved) : Boolean(gs.approved);
  const revRunning = state.releaseState ? Boolean(state.releaseState.reviewRun.running) : Boolean(gs.reviewRunning);
  const pubRunning = state.releaseState ? Boolean(state.releaseState.publishRun.running) : Boolean(gs.publishRunning);
  const pendingBrCnt = state.releaseState
    ? (state.releaseState.pendingBranches || []).filter(b => b.aheadCount > 0).length
    : (gs.pendingBranchCount || 0);

  let reviewBadgeHtml = `<span class="tab-pill-badge">待审查</span>`;
  if (revRunning) {
    reviewBadgeHtml = `<span class="tab-pill-badge run">体检中…</span>`;
  } else if (isApproved) {
    reviewBadgeHtml = `<span class="tab-pill-badge ok">已通过</span>`;
  } else if (pendingBrCnt > 0) {
    reviewBadgeHtml = `<span class="tab-pill-badge warn">${pendingBrCnt}分支待合</span>`;
  }

  let publishBadgeHtml = `<span class="tab-pill-badge warn">${LOCK_SVG}<span>待解锁</span></span>`;
  if (pubRunning) {
    publishBadgeHtml = `<span class="tab-pill-badge run">发布中…</span>`;
  } else if (isApproved) {
    publishBadgeHtml = `<span class="tab-pill-badge ok">${CHECK_CIRCLE_SVG}<span>可发布</span></span>`;
  }

  const isHistMode = (d.historyTabs || []).some(h => h.id === state.viewMode);
  const histSelectHtml = (d.historyTabs && d.historyTabs.length > 0)
    ? `<select class="hist-select ${isHistMode ? "active" : ""}" id="histViewSelect" title="回看历史已发布版本的更新内容与代码差异">
        <option value="">${isHistMode ? "返回当前开发视图" : "回看已发版本…"}</option>
        ${d.historyTabs.map(h => `<option value="${esc(h.id)}" ${state.viewMode === h.id ? "selected" : ""}>回看 ${esc(h.id)}</option>`).join("")}
      </select>`
    : "";

  const tabsHtml = [
    `<button type="button" class="tab-btn ${state.viewMode === "current" ? "active" : ""}" data-mode="current"><span class="tab-step-num">1</span><span>开发统筹</span></button>`,
    `<button type="button" class="tab-btn ${state.viewMode === "review" ? "active" : ""}" data-mode="review"><span class="tab-step-num">2</span><span>发版前审查</span>${reviewBadgeHtml}</button>`,
    `<button type="button" class="tab-btn ${state.viewMode === "publish" ? "active" : ""}" data-mode="publish"><span class="tab-step-num">3</span><span>发布新版本</span>${publishBadgeHtml}</button>`,
    histSelectHtml,
  ].join("");

  const tabsBox = document.getElementById("viewTabs");
  tabsBox.innerHTML = tabsHtml;
  tabsBox.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => switchViewMode(btn.getAttribute("data-mode")));
  });
  const histSel = document.getElementById("histViewSelect");
  if (histSel) {
    histSel.addEventListener("change", () => {
      switchViewMode(histSel.value || "current");
    });
  }

  const dashWrap = document.getElementById("dashboardMainWrap");
  const reviewWrap = document.getElementById("reviewViewWrap");
  const publishWrap = document.getElementById("publishViewWrap");

  if (state.viewMode === "review") {
    dashWrap.style.display = "none";
    publishWrap.style.display = "none";
    reviewWrap.style.display = "block";
    renderReviewView();
    return;
  }
  if (state.viewMode === "publish") {
    dashWrap.style.display = "none";
    reviewWrap.style.display = "none";
    publishWrap.style.display = "block";
    renderPublishView();
    return;
  }

  reviewWrap.style.display = "none";
  publishWrap.style.display = "none";
  dashWrap.style.display = "block";

  // 1. 红绿灯总判断
  const rd = d.readiness;
  const banner = document.getElementById("readinessBanner");
  banner.className = `status-banner ${esc(rd.level)}`;
  document.getElementById("rdBadge").textContent = rd.badge;
  document.getElementById("rdHeadline").textContent = rd.headline;
  document.getElementById("rdSub").textContent = rd.subtext;
  document.getElementById("prodProbe").innerHTML = d.prodOnline
    ? `<span class="dot dot-ok"></span>本机常驻邮箱 (18888) 运行正常`
    : `<span class="dot dot-warn"></span>本机 18888 服务未启动`;
  document.getElementById("updTime").textContent = `最后同步 ${d.generatedAt}`;

  const rdActs = document.getElementById("rdQuickActions");
  if (rdActs) {
    rdActs.innerHTML = isApproved
      ? `<button type="button" class="btn-success" style="height:29px;padding:0 12px;font-size:12.5px;" id="btnJumpPublishHero">审查已通过 · 去发布 ${esc(d.targetVersion)} ➔</button>`
      : `<button type="button" class="mini-btn dispatch" style="height:28px;padding:0 11px;font-size:12.5px;" id="btnJumpReviewHero">前往发版前审查${pendingBrCnt > 0 ? ` (${pendingBrCnt} 个分支待合入)` : ""} ➔</button>`;
    const jRev = document.getElementById("btnJumpReviewHero");
    if (jRev) jRev.addEventListener("click", () => switchViewMode("review"));
    const jPub = document.getElementById("btnJumpPublishHero");
    if (jPub) jPub.addEventListener("click", () => switchViewMode("publish"));
  }
  // 2. 双栏总账
  const v = d.view;
  document.getElementById("ledgerMainTitle").textContent = v.title;
  const isCurrent = v.mode === "current";
  document.getElementById("formAddFeat").style.display = isCurrent ? "flex" : "none";
  document.getElementById("formAddFix").style.display = isCurrent ? "flex" : "none";

  const hasDoneFeat = isCurrent && v.featItems.some(x => typeof x.todoLine === "number" && x.todoDone);
  const hasDoneFix = isCurrent && v.fixItems.some(x => typeof x.todoLine === "number" && x.todoDone);
  document.getElementById("btnClearFeatDone").style.display = hasDoneFeat ? "inline-flex" : "none";
  document.getElementById("btnClearFixDone").style.display = hasDoneFix ? "inline-flex" : "none";

  const filterBox = document.getElementById("wtFilterBar");
  if (isCurrent) {
    filterBox.innerHTML = `按工位过滤：` + [
      `<button class="mini-btn" style="${state.filterWt === "all" ? "border-color:var(--accent);color:var(--accent);font-weight:600;" : ""}" data-wt="all">全部工位</button>`,
      ...d.stations.map(s =>
        `<button class="mini-btn" style="${state.filterWt === s.wtName ? "border-color:var(--accent);color:var(--accent);font-weight:600;" : ""}" data-wt="${esc(s.wtName)}">${esc(s.title)}</button>`
      )
    ].join(" ");
    filterBox.querySelectorAll("button").forEach(b => {
      b.addEventListener("click", () => {
        state.filterWt = b.getAttribute("data-wt");
        refresh();
      });
    });
  } else {
    filterBox.textContent = "下方展示该版本正式发布的功能、Bug 修复与代码修改区域";
  }

  // GitHub 仓库 Issues & Actions 实时连接面板与顶栏状态更新
  renderGithubTopAndPanel(d.githubHub || null, isCurrent);

  // 自动渲染“已在运行但尚未记入看板”的一键补记条
  renderUnrecordedRunningBanner(isCurrent ? (d.unrecordedRunning || []) : []);

  renderLedgerColumn("featList", "featCount", v.featItems, "目前还没有登记或修改中的新功能");
  renderLedgerColumn("fixList", "fixCount", v.fixItems, "目前没有待修或已提交的新 Bug");

  // 3. 五大工位与活跃会话对应表
  renderWorktrees(d.worktrees);

  // 4. 产品功能板块修改地图
  renderAreas(v.areas, v.totalFiles, v.diffScope);

  // 5. 随手暂存箱
  renderInbox(d.inboxItems);
}

function renderGithubTopAndPanel(gh, isCurrentView) {
  const topBtn = document.getElementById("btnGithubHub");
  const topCircle = document.getElementById("linkGithubRepoCircle");
  const ciDot = document.getElementById("ghTopCiDot");
  const ciTxt = document.getElementById("ghTopCiText");
  const badge = document.getElementById("ghTopIssueBadge");
  const panel = document.getElementById("githubHubPanel");
  if (!topBtn || !panel) return;

  if (!gh) {
    panel.classList.remove("show");
    panel.innerHTML = "";
    return;
  }

  if (topCircle && gh.repoUrl) {
    topCircle.href = gh.repoUrl;
    topCircle.title = `在新标签页打开 GitHub 开源仓库 (${gh.slug})`;
  }

  const dotCls = gh.ciStatus === "pass"
    ? "dot dot-ok"
    : (gh.ciStatus === "running" ? "dot dot-running" : (gh.ciStatus === "fail" ? "dot dot-danger" : "dot dot-info"));
  if (ciDot) ciDot.className = dotCls;
  if (ciTxt) ciTxt.textContent = gh.ciLabel && gh.ciLabel !== "检测中" ? gh.ciLabel : "GitHub";

  const openCnt = Number(gh.openCount || 0);
  const actionNeededCnt = Number(gh.unrecordedCount || 0) + Number(gh.closableCount || 0);
  if (badge) {
    badge.textContent = `Issues ${openCnt}`;
    badge.className = `gh-issue-count tabular ${actionNeededCnt > 0 ? "alert" : ""}`;
  }

  // 若首次异步预热尚未返回且正在后台拉取，1.5s 后自动静默补拉一次最新快照
  if (gh.refreshing && !gh.lastSyncAt && !state._ghPrewarmTimer) {
    state._ghPrewarmTimer = setTimeout(async () => {
      state._ghPrewarmTimer = null;
      try {
        const latestGh = await apiGet("/api/github/status");
        if (state.data && latestGh && latestGh.slug) {
          state.data.githubHub = latestGh;
          renderGithubTopAndPanel(latestGh, state.viewMode === "current");
        }
      } catch (_) {}
    }, 1400);
  }

  const shouldShow = isCurrentView && (
    state.ghPanelToggled === true ||
    (state.ghPanelToggled === null && actionNeededCnt > 0)
  );
  topBtn.classList.toggle("active", shouldShow);

  if (!shouldShow) {
    panel.classList.remove("show");
    panel.innerHTML = "";
    return;
  }

  panel.classList.add("show");
  const issues = gh.openIssues || [];
  let rowsHtml = "";
  if (issues.length === 0) {
    rowsHtml = `<div style="font-size:12.5px;color:var(--text-muted);padding:6px 2px;">
      ${gh.error ? `暂无法连接 GitHub：${esc(gh.error)}` : "当前远端仓库没有待处理的 Open Issues，一切清爽！"}
    </div>`;
  } else {
    rowsHtml = `<div class="gh-issue-list">` + issues.map((iss, idx) => {
      let statusChip = `<span class="tag tag-plan">尚未入账 TODO.md</span>`;
      let actBtns = `
        <button type="button" class="mini-btn dispatch" data-gh-imp-idx="${idx}" data-gh-kind="fix" data-gh-dispatch="0">+ 导入 Bug (@mailbox-fix)</button>
        <button type="button" class="mini-btn dispatch" data-gh-imp-idx="${idx}" data-gh-kind="fix" data-gh-dispatch="1" title="导入 TODO.md 并立即在 Tern 的 mailbox-fix 工位拉起 AI 会话开始修复">⚡ 导入并派 AI 修</button>
        <button type="button" class="mini-btn" data-gh-imp-idx="${idx}" data-gh-kind="feat" data-gh-dispatch="0">+ 导入新功能</button>
      `;
      if (iss.todoRecorded && iss.todoDone) {
        statusChip = `<span class="tag tag-done">✓ 本地已标 [x] 完成</span>`;
        actBtns = gh.ghCliReady
          ? `<button type="button" class="mini-btn" style="color:var(--green);border-color:var(--green-border);background:var(--green-bg);font-weight:600;" data-gh-close-num="${iss.number}" data-gh-close-title="${esc(iss.title)}">✓ 在 GitHub 关闭 Issue #${iss.number}</button>`
          : `<a class="mini-btn" href="${esc(iss.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">前往 GitHub 关闭 #${iss.number} ↗</a>`;
      } else if (iss.todoRecorded) {
        statusChip = `<span class="tag tag-inflight">已入账看板${iss.todoAssigneeLabel ? " · " + esc(iss.todoAssigneeLabel) : ""}</span>`;
        actBtns = `<a class="mini-btn" href="${esc(iss.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">查看原帖 ↗</a>`;
      }
      const labelTags = (iss.labels || []).slice(0, 3).map(lb => `<span class="tag tag-scope">${esc(lb)}</span>`).join("");
      return `<div class="gh-issue-row">
        <div class="gh-issue-main">
          <a class="gh-issue-num" href="${esc(iss.url)}" target="_blank" rel="noopener noreferrer">● Open #${iss.number} ↗</a>
          <strong style="font-size:13px;color:var(--text-main);">${esc(iss.title)}</strong>
          ${labelTags}
          ${statusChip}
          ${iss.author ? `<span style="font-size:11.5px;color:var(--text-muted);">@${esc(iss.author)}</span>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">${actBtns}</div>
      </div>`;
    }).join("") + `</div>`;
  }

  panel.innerHTML = `
    <div class="gh-hub-head">
      <div class="gh-hub-title">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.93.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.68-1.28-1.68-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>
        <span>GitHub 仓库实时连接 · <span class="mono">${esc(gh.slug)}</span></span>
        ${gh.lastSyncAt ? `<span style="font-size:11.5px;font-weight:400;color:var(--text-muted);">同步于 ${esc(gh.lastSyncAt)}</span>` : ""}
      </div>
      <div class="gh-hub-links">
        <button type="button" class="mini-btn" id="btnGhForceSync">${state.ghSyncing ? "同步中…" : "↻ 同步 Issues & CI"}</button>
        <a class="mini-btn" href="${esc(gh.repoUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">仓库主页 ↗</a>
        <a class="mini-btn" href="${esc(gh.issuesUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Issues (${openCnt}) ↗</a>
        <a class="mini-btn" href="${esc(gh.ciUrl || gh.actionsUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Actions (${esc(gh.ciLabel)}) ↗</a>
        <a class="mini-btn" href="${esc(gh.releasesUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Releases ↗</a>
        <button type="button" class="mini-btn" id="btnGhHidePanel">收起</button>
      </div>
    </div>
    ${rowsHtml}
  `;

  const syncBtn = document.getElementById("btnGhForceSync");
  if (syncBtn) {
    syncBtn.addEventListener("click", async () => {
      if (state.ghSyncing) return;
      state.ghSyncing = true;
      renderGithubTopAndPanel(gh, isCurrentView);
      try {
        const latest = await apiGet("/api/github/status?force=1");
        state.ghSyncing = false;
        if (state.data && latest && latest.slug) {
          state.data.githubHub = latest;
        }
        renderAll();
        showToast(`已同步 ${latest.slug} 最新 Issues (${latest.openCount}) 与 CI 状态`, false, 3200);
      } catch (err) {
        state.ghSyncing = false;
        renderAll();
        showToast("同步 GitHub 状态失败，请检查网络", false, 3500);
      }
    });
  }

  const hideBtn = document.getElementById("btnGhHidePanel");
  if (hideBtn) {
    hideBtn.addEventListener("click", () => {
      state.ghPanelToggled = false;
      renderGithubTopAndPanel(gh, isCurrentView);
    });
  }

  panel.querySelectorAll("[data-gh-imp-idx]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const iss = issues[Number(btn.getAttribute("data-gh-imp-idx"))];
      if (!iss) return;
      const kind = btn.getAttribute("data-gh-kind") || "fix";
      const dispatchNow = btn.getAttribute("data-gh-dispatch") === "1";
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = dispatchNow ? "正在导入并派单…" : "导入中…";
      const res = await apiPost("/api/github/import-issue", {
        number: iss.number,
        title: iss.title,
        url: iss.url,
        kind,
        dispatchNow,
      });
      btn.disabled = false;
      btn.textContent = orig;
      if (res.ok) {
        showToast(
          dispatchNow
            ? `已导入 Issue #${iss.number} 并拉起 Tern「${res.wtName || "mailbox-fix"}」会话执行！`
            : `已将 GitHub Issue #${iss.number} 导入本版${kind === "fix" ? " Bug 栏 (@mailbox-fix)" : "新功能栏"}！`,
          false,
          5500,
          res.blockId || ""
        );
        refresh();
      } else {
        showToast(res.error || "导入 Issue 失败", false, 4000);
      }
    });
  });

  panel.querySelectorAll("[data-gh-close-num]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const num = Number(btn.getAttribute("data-gh-close-num"));
      const defaultMsg = `已在 MailLite 主线完成修复并验证通过（随 ${state.data ? state.data.targetVersion : "下一版本"} 发布），感谢反馈！`;
      const comment = window.prompt(`确认在 GitHub 关闭 Issue #${num}？\n（可输入附带回复说明，留空则直接关闭，点取消则不操作）`, defaultMsg);
      if (comment === null) return;
      btn.disabled = true;
      btn.textContent = "正在关闭…";
      const res = await apiPost("/api/github/close-issue", { number: num, comment });
      btn.disabled = false;
      if (res.ok) {
        if (state.data && res.githubHub) state.data.githubHub = res.githubHub;
        showToast(`已在 GitHub 成功关闭 Issue #${num}！`, false, 4200);
        refresh();
      } else {
        btn.textContent = `✓ 在 GitHub 关闭 Issue #${num}`;
        showToast(res.error || "关闭远端 Issue 失败", false, 4500);
      }
    });
  });
}

function extractGithubIssueBadgeHtml(text) {
  const s = String(text || "");
  const m = s.match(/https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(issues|pull)\/([0-9]+)\b/i);
  if (!m) return "";
  const kindLabel = m[2].toLowerCase() === "pull" ? "PR" : "Issue";
  return `<a class="tag-gh-link" href="${esc(m[0])}" target="_blank" rel="noopener noreferrer" data-stop-row-click="1" title="在 GitHub 打开 ${esc(m[1])} ${kindLabel} #${esc(m[3])}">GitHub ${kindLabel} #${esc(m[3])} ↗</a>`;
}

function renderUnrecordedRunningBanner(list) {
  const bar = document.getElementById("unrecordedBanner");
  if (!bar) return;
  if (!list || list.length === 0) {
    bar.classList.remove("show");
    bar.innerHTML = "";
    return;
  }
  bar.classList.add("show");
  const rowsHtml = list.map((c, idx) => `
    <div class="unrecorded-row">
      <div style="display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap;">
        <span class="dot dot-running"></span>
        <span class="tag tag-ai">${esc(c.stationTitle)}</span>
        <strong style="font-size:13px;">${esc(c.displayName || c.title)}</strong>
        <span class="mono" style="color:var(--text-muted);font-size:12px;">#${esc(c.shortId)}</span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        ${c.blockId ? `<button type="button" class="mini-btn" data-unrec-jump="${esc(c.blockId)}">切过去看</button>` : ""}
        <button type="button" class="mini-btn dispatch" data-unrec-idx="${idx}" data-unrec-kind="feat">+ 补记为新功能</button>
        <button type="button" class="mini-btn dispatch" data-unrec-idx="${idx}" data-unrec-kind="fix">+ 补记为 Bug</button>
      </div>
    </div>
  `).join("");
  bar.innerHTML = `
    <div class="unrecorded-head">
      <span>检测到 ${list.length} 个正在执行、但尚未记录到工作台的 AI 会话（点击右侧一键补记入账，不会重复重开会话）：</span>
    </div>
    <div class="unrecorded-list">${rowsHtml}</div>
  `;
  bar.querySelectorAll("[data-unrec-jump]").forEach(btn => {
    btn.addEventListener("click", () => apiPost("/api/todo/focus-pane", { blockId: btn.getAttribute("data-unrec-jump") }));
  });
  bar.querySelectorAll("[data-unrec-idx]").forEach(btn => {
    btn.addEventListener("click", () => {
      const c = list[Number(btn.getAttribute("data-unrec-idx"))];
      const kind = btn.getAttribute("data-unrec-kind");
      if (c) quickRecordSession(c.wtName, c.displayName || c.title, c.bindToken, kind);
    });
  });
}

function tagClass(stType) {
  if (stType === "done" || stType === "commit") return "tag tag-done";
  if (stType === "wip") return "tag tag-wip";
  if (stType === "inflight") return "tag tag-inflight";
  return "tag tag-plan";
}

function renderEditBoxHtml(item) {
  const stOpts = state.data.stations.map(s =>
    `<option value="${esc(s.wtName)}" ${s.wtName === item.assignee ? "selected" : ""}>交给：${esc(s.aiLabel)}</option>`
  ).join("");
  const bindOpts = buildMultiConvOptionsHtml(item.assignee, state.editingSessions, "+ 追加绑定会话（可连选多个，支持跨工位）...");
  return `<div class="edit-box" data-edit-stop="${item.todoLine}">
    <input class="quick-input" id="editTxt-${item.todoLine}" type="text" value="${esc(item.title || item.text)}" placeholder="任务描述（可直接 ⌘V 粘贴新截图）..." />
    <div class="quick-row">
      <select class="quick-select" id="editKind-${item.todoLine}">
        <option value="feat" ${item.kind !== "fix" ? "selected" : ""}>类型：新功能 / 优化</option>
        <option value="fix" ${item.kind === "fix" ? "selected" : ""}>类型：Bug 修复</option>
      </select>
      <select class="quick-select" id="editAssignee-${item.todoLine}">${stOpts}</select>
      <select class="quick-select" id="editBindSelect-${item.todoLine}" style="flex:1;" title="每选一项就会追加绑定到下方胶囊列表中，支持同时绑定多个会话窗口">${bindOpts}</select>
    </div>
    <div class="sess-pill-strip" id="editSessStrip-${item.todoLine}">${renderSessionPillsHtml(state.editingSessions, "edit:" + item.todoLine)}</div>
    <div class="quick-row">
      <input class="quick-input" id="editCustomSess-${item.todoLine}" type="text" value="" placeholder="可选：手输其他会话备注（如 Claude / #fe6a48a4），点右侧「+ 添加」或直接保存均可并入" />
      <button type="button" class="mini-btn" style="height:32px;padding:0 10px;" data-add-custom-sess="${item.todoLine}">+ 添加备注</button>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;">
        <button type="button" class="img-btn compact" data-edit-pick-img="${item.todoLine}">${IMG_ICON_SVG}<span>添图</span></button>
        <input type="file" id="editFileImg-${item.todoLine}" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
        <span style="font-size:12px;color:var(--text-muted);">支持在此框内 ⌘V 粘贴或拖入截图</span>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="mini-btn" data-cancel-edit="${item.todoLine}">取消</button>
        <button type="button" class="btn-primary" style="height:27px;font-size:12px;" data-save-edit="${item.todoLine}">保存修改</button>
      </div>
    </div>
    <div class="thumb-strip" id="editThumbs-${item.todoLine}">${renderThumbsHtml(state.editingImages, "edit:" + item.todoLine, state.editingUploading)}</div>
  </div>`;
}

function bindTodoCardActions(container, items) {
  bindThumbInteractions(container);

  container.querySelectorAll("[data-toggle-line]").forEach(chk => {
    chk.addEventListener("click", async e => {
      e.stopPropagation();
      await apiPost("/api/todo/toggle", { lineIndex: Number(chk.getAttribute("data-toggle-line")) });
      refresh();
    });
  });

  container.querySelectorAll("[data-auto-dispatch-line]").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const ln = Number(btn.getAttribute("data-auto-dispatch-line"));
      const jump = btn.getAttribute("data-focus-now") === "1";
      const oldTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = "正在拉起会话...";
      const res = await apiPost("/api/todo/dispatch", { lineIndex: ln, focusNow: jump });
      btn.disabled = false;
      btn.textContent = oldTxt;
      if (res.ok) {
        showToast(
          `已在 Tern「${res.wtName}」新建会话（${res.tabTitle}）并自动开始执行！`,
          false,
          7500,
          res.blockId || ""
        );
        refresh();
      } else {
        showToast(res.error || "自动开会话失败，已为你保留复制指令按钮", false, 5000);
      }
    });
  });

  container.querySelectorAll("[data-focus-block]").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const bid = btn.getAttribute("data-focus-block");
      const res = await apiPost("/api/todo/focus-pane", { blockId: bid });
      if (!res.ok) {
        showToast(res.error || "无法切换到该窗格", false, 3500);
      }
    });
  });

  container.querySelectorAll("[data-copy-dispatch-idx]").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const it = items[Number(btn.getAttribute("data-copy-dispatch-idx"))];
      const prompt = buildDispatchPrompt(it);
      await copyToClipboard(prompt);
      const st = state.data.stations.find(s => s.wtName === it.assignee);
      const targetName = st ? `「${st.aiLabel}」窗口` : "对应 AI 会话";
      showToast(`已复制派活指令（可手动粘贴到 ${targetName}）`, false, 4000);
    });
  });

  bindSessionPillRemovers(container);

  container.querySelectorAll("[data-edit-line]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const ln = Number(btn.getAttribute("data-edit-line"));
      const targetIt = items.find(x => x.todoLine === ln);
      if (state.editingLine === ln) {
        state.editingLine = null;
        state.editingImages = [];
        state.editingSessions = [];
      } else {
        state.editingLine = ln;
        state.editingImages = [...((targetIt && targetIt.images) || [])];
        const initSess = (targetIt && Array.isArray(targetIt.sessions) && targetIt.sessions.length)
          ? targetIt.sessions
          : splitSessionTokensJs(targetIt && targetIt.sessionNote);
        state.editingSessions = [...initSess];
      }
      renderAll();
    });
  });

  container.querySelectorAll("[data-cancel-edit]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      state.editingLine = null;
      state.editingImages = [];
      state.editingSessions = [];
      renderAll();
    });
  });

  container.querySelectorAll("[data-save-edit]").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      if (state.uploadingCount > 0) {
        showToast("截图正在上传中，请稍候 1 秒再保存", false, 2500);
        return;
      }
      const ln = Number(btn.getAttribute("data-save-edit"));
      const text = document.getElementById(`editTxt-${ln}`).value.trim();
      const kind = document.getElementById(`editKind-${ln}`).value;
      const assignee = document.getElementById(`editAssignee-${ln}`).value;
      const customInp = document.getElementById(`editCustomSess-${ln}`);
      const extraTokens = customInp ? splitSessionTokensJs(customInp.value) : [];
      const finalSessions = [...state.editingSessions];
      extraTokens.forEach(t => { if (!finalSessions.includes(t)) finalSessions.push(t); });
      if (!text && state.editingImages.length === 0) return;
      await apiPost("/api/todo/update", {
        lineIndex: ln,
        text,
        kind,
        assignee,
        sessionNote: finalSessions.join(" | "),
        images: state.editingImages,
      });
      state.editingLine = null;
      state.editingImages = [];
      state.editingSessions = [];
      showToast("已保存修改", false, 2500);
      refresh();
    });
  });

  container.querySelectorAll("[data-move-line]").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const ln = Number(btn.getAttribute("data-move-line"));
      const target = btn.getAttribute("data-target-basket");
      await apiPost("/api/todo/move", { lineIndex: ln, targetBasket: target });
      showToast(target === "next" ? "已提入本版发版清单" : "已推迟移入底部随手暂存箱", false, 3500);
      refresh();
    });
  });

  container.querySelectorAll("[data-del-line]").forEach(btn => {
    btn.addEventListener("click", async e => {
      e.stopPropagation();
      const ln = Number(btn.getAttribute("data-del-line"));
      const res = await apiPost("/api/todo/delete", { lineIndex: ln });
      if (res.ok) {
        if (state.editingLine === ln) {
          state.editingLine = null;
          state.editingImages = [];
          state.editingSessions = [];
        }
        showToast(`已删除「${res.deletedText.slice(0, 22)}」`, true, 8000);
        refresh();
      }
    });
  });

  container.querySelectorAll("[data-edit-pick-img]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const ln = Number(btn.getAttribute("data-edit-pick-img"));
      const fileInp = document.getElementById(`editFileImg-${ln}`);
      if (fileInp) fileInp.click();
    });
  });

  container.querySelectorAll("[data-add-custom-sess]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const ln = Number(btn.getAttribute("data-add-custom-sess"));
      const customInp = document.getElementById(`editCustomSess-${ln}`);
      if (!customInp || !customInp.value.trim()) return;
      splitSessionTokensJs(customInp.value).forEach(tok => {
        if (!state.editingSessions.includes(tok)) state.editingSessions.push(tok);
      });
      customInp.value = "";
      refreshEditingSessStrip(ln);
    });
  });

  container.querySelectorAll("[data-edit-stop]").forEach(box => {
    const ln = Number(box.getAttribute("data-edit-stop"));
    box.addEventListener("click", e => e.stopPropagation());
    const assSel = document.getElementById(`editAssignee-${ln}`);
    const bindSel = document.getElementById(`editBindSelect-${ln}`);
    if (assSel && bindSel) {
      assSel.addEventListener("change", () => refreshEditingSessStrip(ln));
    }
    if (bindSel) {
      bindSel.addEventListener("change", () => {
        const val = bindSel.value;
        bindSel.value = "";
        if (!val) return;
        if (!state.editingSessions.includes(val)) {
          state.editingSessions.push(val);
        }
        refreshEditingSessStrip(ln);
      });
    }
    const customInp = document.getElementById(`editCustomSess-${ln}`);
    if (customInp) {
      customInp.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          splitSessionTokensJs(customInp.value).forEach(tok => {
            if (!state.editingSessions.includes(tok)) state.editingSessions.push(tok);
          });
          customInp.value = "";
          refreshEditingSessStrip(ln);
        }
      });
    }
    const fileInp = document.getElementById(`editFileImg-${ln}`);
    if (fileInp) {
      fileInp.addEventListener("change", () => {
        const files = Array.from(fileInp.files || []);
        fileInp.value = "";
        uploadImagesToTarget(files, "", ln);
      });
    }
    box.addEventListener("paste", e => {
      const imgs = extractImageFilesFromTransfer(e.clipboardData);
      if (imgs.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        uploadImagesToTarget(imgs, "", ln);
      }
    });
    box.addEventListener("dragover", e => {
      e.preventDefault();
      box.classList.add("drop-active");
    });
    box.addEventListener("dragleave", e => {
      if (!box.contains(e.relatedTarget)) box.classList.remove("drop-active");
    });
    box.addEventListener("drop", e => {
      e.preventDefault();
      box.classList.remove("drop-active");
      const imgs = extractImageFilesFromTransfer(e.dataTransfer);
      if (imgs.length > 0) uploadImagesToTarget(imgs, "", ln);
    });
  });

  container.querySelectorAll("[data-quick-rec-idx]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const it = items[Number(btn.getAttribute("data-quick-rec-idx"))];
      if (it && it.quickRecord) {
        const qr = it.quickRecord;
        quickRecordSession(qr.wtName, qr.title, qr.bindToken, btn.getAttribute("data-quick-rec-kind") || qr.defaultKind);
      }
    });
  });
  container.querySelectorAll("[data-stop-row-click]").forEach(lnk => {
    lnk.addEventListener("click", e => e.stopPropagation());
  });
}

function resolveConvForToken(tok) {
  const s = String(tok || "");
  const allConvs = (state.data && state.data.conversations) || [];
  const bid = extractTernBlockId(s);
  if (bid) return allConvs.find(c => String(c.blockId) === bid) || null;
  const sm = s.match(/(?<![0-9a-fA-F])([0-9a-fA-F]{8}|T[0-9]{5})(?![0-9a-fA-F])/);
  if (sm) {
    const sid = sm[1].toLowerCase();
    return allConvs.find(c => String(c.shortId || "").toLowerCase() === sid) || null;
  }
  return null;
}

function renderBoundSessionTagsHtml(it) {
  const sessList = (Array.isArray(it.sessions) && it.sessions.length)
    ? it.sessions
    : splitSessionTokensJs(it.sessionNote);
  if (!sessList.length) return "";
  return sessList.map(tok => {
    const matched = resolveConvForToken(tok);
    const bid = extractTernBlockId(tok) || (matched && matched.blockId ? String(matched.blockId) : "");
    let label = formatShortSessionDisplay(tok);
    if (matched && /^#?[0-9a-fA-F]{8}$/.test(tok.trim())) {
      const tName = matched.displayName || matched.title || "";
      label = `${tName.slice(0, 16)} (#${matched.shortId})`;
    }
    if (bid) {
      return `<span class="tag tag-session clickable-sess" data-focus-block="${esc(bid)}" title="点击直接切到 Tern 中的这个会话窗口 (${esc(tok)})">↗ ${esc(label)}</span>`;
    }
    return `<span class="tag tag-session" title="${esc(tok)}">会话：${esc(label)}</span>`;
  }).join("");
}

function buildTodoActionsHtml(it, idx, moveTarget, moveLabel) {
  const bids = extractAllTernBlockIds(it.sessions || it.sessionNote);
  const jumpBtn = bids.length === 1
    ? `<button type="button" class="mini-btn dispatch" data-focus-block="${esc(bids[0])}" title="直接把 Tern 切到该任务正在运行的 AI 标签页">切到会话</button>`
    : "";
  const launchLabel = bids.length > 0 ? "加开会话" : "派给 AI 执行";
  const launchCls = bids.length > 0 ? "mini-btn" : "mini-btn dispatch";
  return `<div class="item-actions">
    ${jumpBtn}
    <button type="button" class="${launchCls}" data-auto-dispatch-line="${it.todoLine}" title="${bids.length > 0 ? "为这条任务再新建一个并行 agy 会话标签页并追加绑定（不会覆盖已绑会话）" : "自动在对应工位的 Tern 会话组新建 agy 会话并立即发送任务开始执行"}">${launchLabel}</button>
    <button type="button" class="mini-btn" data-copy-dispatch-idx="${idx}" title="仅复制派活提示词到剪贴板">复制指令</button>
    <button type="button" class="mini-btn" data-move-line="${it.todoLine}" data-target-basket="${moveTarget}">${moveLabel}</button>
    <button type="button" class="mini-btn" data-edit-line="${it.todoLine}">编辑</button>
    <button type="button" class="mini-btn danger" data-del-line="${it.todoLine}">删除</button>
  </div>`;
}

function renderLedgerColumn(listId, countId, items, emptyText) {
  document.getElementById(countId).textContent = items.length;
  const box = document.getElementById(listId);
  if (!items || items.length === 0) {
    box.innerHTML = `<div class="empty-hint">${esc(emptyText)}</div>`;
    return;
  }

  box.innerHTML = items.map((it, i) => {
    const isTodo = typeof it.todoLine === "number";
    const rowClickable = !isTodo && (Boolean(it.sha) || Boolean(it.jumpArea) || Boolean(it.focusBlockId));
    const isEditing = isTodo && state.editingLine === it.todoLine;
    const allBids = isTodo ? extractAllTernBlockIds(it.sessions || it.sessionNote) : [];
    const sessCount = isTodo ? ((it.sessions && it.sessions.length) || splitSessionTokensJs(it.sessionNote).length) : 0;

    const activeStatusText = allBids.length > 0 && !it.todoDone
      ? (sessCount >= 2 ? `AI 并行中 (${sessCount}会话)` : "AI 执行中")
      : it.status;
    let tagsHtml = `<span class="${tagClass(allBids.length > 0 && !it.todoDone ? "inflight" : it.statusType)}">${esc(activeStatusText)}</span>`;
    if (isTodo) {
      tagsHtml += `<span class="tag tag-ai">交给：${esc(it.assigneeLabel)}</span>`;
      tagsHtml += renderBoundSessionTagsHtml(it);
      tagsHtml += extractGithubIssueBadgeHtml(it.title || it.text);
    } else if (it.scope) {
      tagsHtml += `<span class="tag tag-scope">${esc(it.scope)}</span>`;
      tagsHtml += extractGithubIssueBadgeHtml(it.title || it.detail);
    }
    let actionsHtml = "";
    if (isTodo) {
      actionsHtml = buildTodoActionsHtml(it, i, "inbox", "推迟");
    } else if (it.quickRecord) {
      actionsHtml = `<div class="item-actions">
        ${it.focusBlockId ? `<button type="button" class="mini-btn" data-focus-block="${esc(it.focusBlockId)}">切到会话</button>` : ""}
        <button type="button" class="mini-btn dispatch" data-quick-rec-idx="${i}" data-quick-rec-kind="${esc(it.quickRecord.defaultKind)}">+ 补记入账</button>
      </div>`;
    }
    return `<div class="ledger-item ${rowClickable ? "clickable" : ""}" data-row-idx="${i}">
      ${isTodo ? `<input type="checkbox" data-toggle-line="${it.todoLine}" ${it.todoDone ? "checked" : ""} style="margin-top:4px;width:16px;height:16px;cursor:pointer;" />` : ""}
      <div class="item-body">
        <div class="item-top">
          <div class="item-tags">${tagsHtml}</div>
          ${actionsHtml}
        </div>
        <div class="item-title ${it.todoDone ? "done-strike" : ""}">${fmtRich(it.title)}</div>
        ${it.detail ? `<div class="item-detail">${fmtRich(it.detail)}</div>` : ""}
        ${!isEditing && it.images && it.images.length ? `<div class="item-thumbs">${renderThumbsHtml(it.images)}</div>` : ""}
        ${isEditing ? renderEditBoxHtml(it) : ""}
      </div>
    </div>`;
  }).join("");

  bindTodoCardActions(box, items);

  box.querySelectorAll(".ledger-item.clickable").forEach(el => {
    const item = items[Number(el.getAttribute("data-row-idx"))];
    el.addEventListener("click", () => {
      if (item.sha) {
        openCommitDrawer(item.wtName || "mailbox", item.sha, item.title);
      } else if (item.focusBlockId) {
        apiPost("/api/todo/focus-pane", { blockId: item.focusBlockId });
      } else if (item.jumpArea) {
        state.openAreas.add(item.jumpArea);
        renderAreas(state.data.view.areas, state.data.view.totalFiles, state.data.view.diffScope);
        const target = document.getElementById(`area-${item.jumpArea}`);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  });
}

function renderWorktrees(worktrees) {
  const box = document.getElementById("wtTable");
  box.innerHTML = worktrees.map(w => {
    const onlinePorts = (w.ports || []).filter(p => p.online).map(p => `${p.label}(${p.port})在线`);
    const portTxt = onlinePorts.length ? onlinePorts.join(" · ") : "本地预览端口未开启";

    let convsHtml = "";
    if (w.conversations && w.conversations.length > 0) {
      convsHtml = `<div class="conv-list">` + w.conversations.map((c, cidx) => {
        const recAction = c.recorded
          ? `<span class="chip-rec-done">已入账</span>`
          : `<button type="button" class="chip-rec-btn" data-wt-rec-wt="${esc(w.name)}" data-wt-rec-idx="${cidx}" title="将这个已在执行或近期打开的会话一键补录到上方本版任务清单中">+ 补记</button>`;
        return `<span class="conv-chip ${c.running ? "running" : ""} ${c.blockId ? "clickable-chip" : ""}" ${c.blockId ? `data-jump-block="${esc(c.blockId)}"` : ""} title="${c.blockId ? "点击直接切换到 Tern 中的这个会话窗口" : "会话 ID: " + esc(c.id)}">
          <span class="dot ${c.running ? "dot-running" : "dot-info"}" style="width:7px;height:7px;margin-right:2px;"></span>
          <span>${c.running ? "运行中 · " : (c.blockId ? "标签：" : "会话：")}${esc(c.displayName || c.title)}</span>
          <span class="mono" style="color:var(--text-muted)">#${esc(c.shortId)}</span>
          ${recAction}
        </span>`;
      }).join("") + `</div>`;
    } else {
      convsHtml = `<div style="font-size:12px;color:var(--text-muted);margin-top:5px;">暂无已识别的近期会话（点上方任务的「派给 AI 执行」可自动开启专属会话）</div>`;
    }

    return `<div class="wt-row">
      <div>
        <div class="wt-role">${esc(w.title)}</div>
        <div class="wt-dir mono">${esc(w.path)}</div>
        <div class="wt-dir">分支：<span class="mono">${esc(w.branch)}</span></div>
      </div>
      <div>
        <div style="font-weight:600;font-size:13.5px;">
          <span class="dot dot-${esc(w.stateLevel)}"></span>${esc(w.stateText)}
        </div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">${esc(portTxt)}</div>
      </div>
      <div>
        <div style="font-size:13px;color:var(--text-sec);">${esc(w.plainAdvice)}</div>
        ${convsHtml}
      </div>
      <div>
        <button class="mini-btn" data-focus-wt="${esc(w.name)}">只看此工位</button>
      </div>
    </div>`;
  }).join("");

  box.querySelectorAll("[data-focus-wt]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.viewMode = "current";
      state.filterWt = btn.getAttribute("data-focus-wt");
      refresh();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  box.querySelectorAll("[data-wt-rec-wt]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const wtName = btn.getAttribute("data-wt-rec-wt");
      const idx = Number(btn.getAttribute("data-wt-rec-idx"));
      const wtObj = worktrees.find(x => x.name === wtName);
      const c = wtObj && wtObj.conversations ? wtObj.conversations[idx] : null;
      if (c) {
        const defKind = wtName === "mailbox-fix" ? "fix" : "feat";
        quickRecordSession(wtName, c.displayName || c.title, c.bindToken, defKind);
      }
    });
  });

  box.querySelectorAll("[data-jump-block]").forEach(chip => {
    chip.addEventListener("click", async () => {
      const bid = chip.getAttribute("data-jump-block");
      const res = await apiPost("/api/todo/focus-pane", { blockId: bid });
      if (!res.ok) showToast(res.error || "无法切换到该窗格", false, 3000);
    });
  });
}

function renderAreas(areas, totalFiles, diffScope) {
  document.getElementById("areaSummaryStats").textContent =
    totalFiles > 0
      ? `共涉及 ${areas.length} 个功能区域、${totalFiles} 个文件（点击区域展开具体文件，点击文件查看修改代码）`
      : "当前筛选范围内没有任何文件变更";

  const box = document.getElementById("areaList");
  if (!areas || areas.length === 0) {
    box.innerHTML = `<div class="empty-hint">没有任何已修改的文件</div>`;
    return;
  }

  box.innerHTML = areas.map(ar => {
    const isOpen = state.openAreas.has(ar.areaId);
    const badges = [];
    if (ar.committedCount > 0) badges.push(`<span class="tag tag-done">${ar.committedCount} 个文件已入库</span>`);
    if (ar.dirtyCount > 0) badges.push(`<span class="tag tag-wip">${ar.dirtyCount} 个文件正在改(未提交)</span>`);

    const filesHtml = ar.files.map((f, idx) => `
      <div class="file-item" data-area="${esc(ar.areaId)}" data-fidx="${idx}">
        <div class="file-main">
          <span class="tag ${f.source === "已提交入库" ? "tag-done" : "tag-wip"}">${esc(f.status)}</span>
          <span class="file-desc">${esc(f.desc)}</span>
          <span class="file-path mono">${esc(f.path)}</span>
          ${f.wtName && f.wtName !== "mailbox" ? `<span class="tag tag-inflight">${esc(f.wtName)} 工位</span>` : ""}
        </div>
        <div class="mono tabular" style="flex-shrink:0;">
          <span style="color:var(--green)">+${f.additions}</span>
          <span style="color:var(--text-muted)">/</span>
          <span style="color:var(--red)">-${f.deletions}</span>
        </div>
      </div>
    `).join("");

    return `<div class="area-group ${isOpen ? "open" : ""}" id="area-${esc(ar.areaId)}">
      <div class="area-summary" data-toggle-area="${esc(ar.areaId)}">
        <div class="area-left">
          <svg class="chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
          <span class="area-name">${esc(ar.areaName)}</span>
          ${badges.join("")}
        </div>
        <div class="area-right tabular">
          <span>共 ${ar.files.length} 个文件</span>
          <span class="mono"><span style="color:var(--green)">+${ar.additions}</span> / <span style="color:var(--red)">-${ar.deletions}</span></span>
        </div>
      </div>
      <div class="area-files">${filesHtml}</div>
    </div>`;
  }).join("");

  box.querySelectorAll("[data-toggle-area]").forEach(hdr => {
    hdr.addEventListener("click", () => {
      const id = hdr.getAttribute("data-toggle-area");
      if (state.openAreas.has(id)) state.openAreas.delete(id);
      else state.openAreas.add(id);
      hdr.parentElement.classList.toggle("open");
    });
  });

  box.querySelectorAll(".file-item").forEach(row => {
    row.addEventListener("click", () => {
      const aid = row.getAttribute("data-area");
      const fidx = Number(row.getAttribute("data-fidx"));
      const areaObj = areas.find(a => a.areaId === aid);
      openFileDrawer(areaObj.files[fidx], diffScope);
    });
  });
}

function renderInbox(items) {
  const box = document.getElementById("inboxList");
  if (!items || items.length === 0) {
    box.innerHTML = `<div class="empty-hint" style="padding:18px;">暂存箱为空</div>`;
    return;
  }
  const normalized = items.map(it => ({ ...it, todoLine: it.lineIndex, todoDone: it.done, title: it.text }));
  box.innerHTML = normalized.map((it, i) => {
    const isEditing = state.editingLine === it.todoLine;
    const allBids = extractAllTernBlockIds(it.sessions || it.sessionNote);
    const sessCount = (it.sessions && it.sessions.length) || splitSessionTokensJs(it.sessionNote).length;
    const statusLabel = allBids.length > 0 && !it.todoDone
      ? (sessCount >= 2 ? `AI 并行中 (${sessCount}会话)` : "AI 执行中")
      : (it.kind === "fix" ? "待修 Bug" : "功能想法");
    return `<div class="ledger-item">
      <input type="checkbox" data-toggle-line="${it.todoLine}" ${it.todoDone ? "checked" : ""} style="margin-top:4px;width:16px;height:16px;cursor:pointer;" />
      <div class="item-body">
        <div class="item-top">
          <div class="item-tags">
            <span class="tag ${allBids.length > 0 && !it.todoDone ? "tag-inflight" : (it.kind === "fix" ? "tag-wip" : "tag-plan")}">${esc(statusLabel)}</span>
            ${it.assignee ? `<span class="tag tag-ai">交给：${esc(it.assigneeLabel)}</span>` : ""}
            ${renderBoundSessionTagsHtml(it)}
          </div>
          ${buildTodoActionsHtml(it, i, "next", "提入本版")}
        </div>
        <div class="item-title ${it.todoDone ? "done-strike" : ""}" style="font-weight:500;">${fmtRich(it.title)}</div>
        ${!isEditing && it.images && it.images.length ? `<div class="item-thumbs">${renderThumbsHtml(it.images)}</div>` : ""}
        ${isEditing ? renderEditBoxHtml(it) : ""}
      </div>
    </div>`;
  }).join("");

  bindTodoCardActions(box, normalized);
}

function formatDiffHtml(diffText) {
  if (!diffText) return `<div class="empty-hint">无代码行差异</div>`;
  return diffText.split("\n").map(ln => {
    let cls = "diff-line";
    if (ln.startsWith("+++") || ln.startsWith("---") || ln.startsWith("diff --git") || ln.startsWith("index ")) cls += " meta";
    else if (ln.startsWith("@@")) cls += " hunk";
    else if (ln.startsWith("+")) cls += " add";
    else if (ln.startsWith("-")) cls += " del";
    return `<div class="${cls}">${esc(ln) || " "}</div>`;
  }).join("");
}

function showDrawer(title, sub, metaText, diffHtml) {
  document.getElementById("drTitle").textContent = title;
  document.getElementById("drSub").textContent = sub;
  const metaEl = document.getElementById("drMeta");
  if (metaText) {
    metaEl.style.display = "block";
    metaEl.textContent = metaText;
  } else {
    metaEl.style.display = "none";
  }
  document.getElementById("drBody").innerHTML = diffHtml;
  document.getElementById("drawerBackdrop").classList.add("open");
  document.getElementById("codeDrawer").classList.add("open");
}

function closeDrawer() {
  document.getElementById("drawerBackdrop").classList.remove("open");
  document.getElementById("codeDrawer").classList.remove("open");
}

async function openCommitDrawer(wtName, sha, title) {
  showDrawer(title, `提交号 ${sha.slice(0, 8)}`, "正在读取代码变更...", "");
  const res = await apiGet(`/api/commit?wt=${encodeURIComponent(wtName)}&sha=${encodeURIComponent(sha)}`);
  showDrawer(title, `提交号 ${sha.slice(0, 8)}`, res.header || "", formatDiffHtml(res.diff || res.error || ""));
}

async function openFileDrawer(fileObj, diffScope) {
  showDrawer(fileObj.desc || fileObj.path, fileObj.path, `${fileObj.areaName} · ${fileObj.source}`, "正在读取代码对比...");
  const wt = fileObj.wtName || "mailbox";
  const res = await apiGet(`/api/file-diff?wt=${encodeURIComponent(wt)}&scope=${encodeURIComponent(diffScope)}&path=${encodeURIComponent(fileObj.path)}`);
  showDrawer(fileObj.desc || fileObj.path, fileObj.path, `${fileObj.areaName} · ${fileObj.source}`, formatDiffHtml(res.diff || res.error || ""));
}

// 表单截图粘贴、拖拽与选图绑定
function bindQuickFormImages(formId, key) {
  const form = document.getElementById(formId);
  const fileInp = document.getElementById(`fileImg-${key}`);
  const pickBtn = form.querySelector(`[data-pick-img="${key}"]`);
  if (pickBtn && fileInp) {
    pickBtn.addEventListener("click", () => fileInp.click());
    fileInp.addEventListener("change", () => {
      const files = Array.from(fileInp.files || []);
      fileInp.value = "";
      uploadImagesToTarget(files, key);
    });
  }
  form.addEventListener("paste", e => {
    const imgs = extractImageFilesFromTransfer(e.clipboardData);
    if (imgs.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      uploadImagesToTarget(imgs, key);
    }
  });
  form.addEventListener("dragover", e => {
    e.preventDefault();
    form.classList.add("drop-active");
  });
  form.addEventListener("dragleave", e => {
    if (!form.contains(e.relatedTarget)) form.classList.remove("drop-active");
  });
  form.addEventListener("drop", e => {
    e.preventDefault();
    form.classList.remove("drop-active");
    const imgs = extractImageFilesFromTransfer(e.dataTransfer);
    if (imgs.length > 0) uploadImagesToTarget(imgs, key);
  });
}

bindQuickFormImages("formAddFeat", "feat");
bindQuickFormImages("formAddFix", "fix");
bindQuickFormImages("formAddInbox", "inbox");

// 全局粘贴兜底：如果用户刚截完图切到看板还没点输入框就直接按 ⌘V，自动贴进「Bug 修复」登记栏并聚焦
window.addEventListener("paste", e => {
  if (e.defaultPrevented) return;
  if (e.target && e.target.closest && e.target.closest("#formAddFeat, #formAddFix, #formAddInbox, [data-edit-stop]")) return;
  const imgs = extractImageFilesFromTransfer(e.clipboardData);
  if (!imgs.length) return;
  e.preventDefault();
  if (state.editingLine !== null) {
    uploadImagesToTarget(imgs, "", state.editingLine);
    return;
  }
  if (state.viewMode !== "current") {
    state.viewMode = "current";
    refresh();
  }
  uploadImagesToTarget(imgs, "fix");
  const fixInp = document.getElementById("inputAddFix");
  if (fixInp) fixInp.focus();
  showToast("已将截图粘贴到「Bug 修复」登记栏，补充说明或直接点登记即可", false, 3200);
});

// 表单提交与全局事件
document.getElementById("formAddFeat").addEventListener("submit", async e => {
  e.preventDefault();
  if (state.uploadingCount > 0) {
    showToast("截图正在上传中，请稍候 1 秒...", false, 2200);
    return;
  }
  const inp = document.getElementById("inputAddFeat");
  const imgs = state.draftImages.feat;
  if (!inp.value.trim() && imgs.length === 0) return;
  const assignee = document.getElementById("selFeatStation").value;
  const sessionNote = state.draftSessions.feat.join(" | ");
  await apiPost("/api/todo/add", { basket: "next", kind: "feat", assignee, sessionNote, text: inp.value.trim(), images: imgs });
  inp.value = "";
  state.draftImages.feat = [];
  state.draftSessions.feat = [];
  refreshDraftStrip("feat");
  refreshDraftSessStrip("feat");
  showToast("已加入本版新功能清单", false, 2800);
  refresh();
});

document.getElementById("formAddFix").addEventListener("submit", async e => {
  e.preventDefault();
  if (state.uploadingCount > 0) {
    showToast("截图正在上传中，请稍候 1 秒...", false, 2200);
    return;
  }
  const inp = document.getElementById("inputAddFix");
  const imgs = state.draftImages.fix;
  if (!inp.value.trim() && imgs.length === 0) return;
  const assignee = document.getElementById("selFixStation").value;
  const sessionNote = state.draftSessions.fix.join(" | ");
  await apiPost("/api/todo/add", { basket: "next", kind: "fix", assignee, sessionNote, text: inp.value.trim(), images: imgs });
  inp.value = "";
  state.draftImages.fix = [];
  state.draftSessions.fix = [];
  refreshDraftStrip("fix");
  refreshDraftSessStrip("fix");
  showToast("已登记待修 Bug", false, 3500);
  refresh();
});

document.getElementById("formAddInbox").addEventListener("submit", async e => {
  e.preventDefault();
  if (state.uploadingCount > 0) {
    showToast("截图正在上传中，请稍候 1 秒...", false, 2200);
    return;
  }
  const inp = document.getElementById("inputAddInbox");
  const imgs = state.draftImages.inbox;
  if (!inp.value.trim() && imgs.length === 0) return;
  const assignee = document.getElementById("selInboxStation").value;
  const sessionNote = state.draftSessions.inbox.join(" | ");
  await apiPost("/api/todo/add", { basket: "inbox", kind: "feat", assignee, sessionNote, text: inp.value.trim(), images: imgs });
  inp.value = "";
  state.draftImages.inbox = [];
  state.draftSessions.inbox = [];
  refreshDraftStrip("inbox");
  refreshDraftSessStrip("inbox");
  showToast("已存入随手暂存箱", false, 2500);
  refresh();
});

async function handleUndo() {
  const res = await apiPost("/api/todo/undo", {});
  if (res.ok) {
    showToast(`已恢复「${res.restored}」`, false, 3000);
    refresh();
  }
}

document.getElementById("toastUndoBtn").addEventListener("click", handleUndo);
document.getElementById("btnUndoTop").addEventListener("click", handleUndo);
document.getElementById("toastJumpBtn").addEventListener("click", async e => {
  const bid = e.currentTarget.getAttribute("data-bid");
  if (bid) await apiPost("/api/todo/focus-pane", { blockId: bid });
});

document.getElementById("btnClearFeatDone").addEventListener("click", async () => {
  const res = await apiPost("/api/todo/clear-done", { kind: "feat" });
  if (res.count > 0) {
    showToast(`已清理 ${res.count} 条已完成的新功能记录`, true, 8000);
    refresh();
  }
});

document.getElementById("btnClearFixDone").addEventListener("click", async () => {
  const res = await apiPost("/api/todo/clear-done", { kind: "fix" });
  if (res.count > 0) {
    showToast(`已清理 ${res.count} 条已完成的 Bug 记录`, true, 8000);
    refresh();
  }
});

document.getElementById("btnRefresh").addEventListener("click", () => refresh());
document.getElementById("btnGithubHub").addEventListener("click", () => {
  const gh = state.data && state.data.githubHub;
  const actionNeeded = gh ? (Number(gh.unrecordedCount || 0) + Number(gh.closableCount || 0)) : 0;
  const currentlyOpen = state.ghPanelToggled === true || (state.ghPanelToggled === null && actionNeeded > 0);
  if (!currentlyOpen && state.viewMode !== "current") {
    state.viewMode = "current";
  }
  state.ghPanelToggled = !currentlyOpen;
  renderAll();
});
document.getElementById("btnTheme").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") || "light";
  document.documentElement.setAttribute("data-theme", cur === "light" ? "dark" : "light");
});
document.getElementById("btnCloseDrawer").addEventListener("click", closeDrawer);
document.getElementById("drawerBackdrop").addEventListener("click", closeDrawer);

const ternMountBtn = document.getElementById("btnTernMount");
const ternMountMenu = document.getElementById("ternMountMenu");
ternMountBtn.addEventListener("click", e => {
  e.stopPropagation();
  ternMountMenu.classList.toggle("open");
});
document.addEventListener("click", e => {
  if (!e.target.closest("#ternMountWrap")) ternMountMenu.classList.remove("open");
});
ternMountMenu.querySelectorAll("[data-tern-mount]").forEach(opt => {
  opt.addEventListener("click", async () => {
    const mode = opt.getAttribute("data-tern-mount");
    ternMountMenu.classList.remove("open");
    const res = await apiPost("/api/tern/mount", { mode });
    if (res.ok) {
      showToast(res.message || "已挂载到 Tern", false, 4000);
    } else {
      showToast(res.error || "挂载到 Tern 失败", false, 4500);
    }
  });
});
document.getElementById("lbCloseBtn").addEventListener("click", closeLightbox);
document.getElementById("lbPrevBtn").addEventListener("click", e => { e.stopPropagation(); stepLightbox(-1); });
document.getElementById("lbNextBtn").addEventListener("click", e => { e.stopPropagation(); stepLightbox(1); });
document.getElementById("lightbox").addEventListener("click", e => {
  if (e.target.id === "lightbox" || e.target.id === "lightboxInner") closeLightbox();
});

window.addEventListener("keydown", e => {
  const lbOpen = document.getElementById("lightbox").classList.contains("open");
  const drOpen = document.getElementById("codeDrawer").classList.contains("open");
  if (e.key === "Escape") {
    if (lbOpen) closeLightbox();
    else if (drOpen) closeDrawer();
    else if (state.reportModalOpen) closeReleaseReportModal();
  } else if (lbOpen && e.key === "ArrowLeft") {
    stepLightbox(-1);
  } else if (lbOpen && e.key === "ArrowRight") {
    stepLightbox(1);
  }
});

document.getElementById("btnCopy").addEventListener("click", async () => {
  const v = state.data.view;
  const lines = [`# MailLite ${v.title}`, ""];
  lines.push("## 新功能与体验优化");
  (v.featItems || []).forEach(x => {
    const imgTag = x.images && x.images.length ? ` [附图×${x.images.length}]` : "";
    lines.push(`- [${x.status}] ${x.title}${imgTag}${x.assigneeLabel ? " (交给: " + x.assigneeLabel + ")" : ""}`);
  });
  lines.push("", "## Bug 修复与问题清零");
  (v.fixItems || []).forEach(x => {
    const imgTag = x.images && x.images.length ? ` [附图×${x.images.length}]` : "";
    lines.push(`- [${x.status}] ${x.title}${imgTag}${x.assigneeLabel ? " (交给: " + x.assigneeLabel + ")" : ""}`);
  });
  lines.push("", "## 修改的功能区域");
  (v.areas || []).forEach(a => lines.push(`- ${a.areaName}：共 ${a.files.length} 个文件 (+${a.additions} / -${a.deletions})`));
  await copyToClipboard(lines.join("\n"));
  showToast("已复制本版完整清单", false, 2500);
});

// ============================================================================
// Stage 2: 「发版前审查」质量门禁工作台
// Stage 3: 「发布新版本」受门禁解锁发布控制台
// ============================================================================

function renderCheckIconHtml(status) {
  if (status === "pass") {
    return `<span class="check-icon pass"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></span>`;
  }
  if (status === "fail") {
    return `<span class="check-icon fail"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></span>`;
  }
  if (status === "warn") {
    return `<span class="check-icon warn"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 8v5M12 16.5h.01"/></svg></span>`;
  }
  if (status === "running") {
    return `<span class="check-icon running"><svg class="spin-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.55"/></svg></span>`;
  }
  return `<span class="check-icon"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="6"/></svg></span>`;
}

function renderOcrReportBoxHtml(ocrRep, isStale = false) {
  if (!ocrRep) return "";
  const cov = ocrRep.coverage || {};
  const cnts = ocrRep.counts || {};
  const findings = ocrRep.findings || [];
  const impacts = ocrRep.behaviorImpact || [];
  const passed = ocrRep.verdict === "pass";
  const rangeStr = `${ocrRep.fromRef || ""}..${ocrRep.toRef || "dev"}`;

  const sevBadge = (key, label) => {
    const val = Number(cnts[key] || 0);
    const cls = val > 0 ? `active-${key}` : "";
    return `<span class="ocr-sev-pill tabular ${cls}">${label} ${val}</span>`;
  };

  const impactsHtml = impacts.length > 0
    ? `<ul class="ocr-impact-list">${impacts.map(im => `<li>${fmtRich(im)}</li>`).join("")}</ul>`
    : "";

  const skippedHtml = (cov.skippedFiles && cov.skippedFiles.length > 0)
    ? `<div style="margin-top:6px;font-size:11.5px;color:var(--text-muted);">覆盖附注：${esc(cov.skippedFiles.join("；"))}</div>`
    : "";

  const findingsHtml = findings.length === 0
    ? `<div style="padding:9px 13px;font-size:12.4px;color:var(--green);background:var(--bg-surface);display:flex;align-items:center;gap:6px;">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
        <span>零代码缺陷与红线违规：所有已审文件均符合 <code class="inline-code">.opencodereview/rule.json</code> 规范。</span>
      </div>`
    : `<div class="ocr-finding-list">` + findings.map(fd => {
        const sev = String(fd.severity || "low").toLowerCase();
        const lineSpan = (fd.endLine && fd.endLine !== fd.startLine)
          ? `L${fd.startLine}-L${fd.endLine}`
          : `L${fd.startLine || 1}`;
        const canOpenDiff = Boolean(fd.path && fd.path !== "(全局变更)");
        const sevTagCls = (sev === "critical" || sev === "high")
          ? "tag-wip"
          : (sev === "medium" ? "tag-inflight" : "tag-scope");
        return `<div class="ocr-finding-card sev-${esc(sev)} ${canOpenDiff ? "clickable" : ""}"
          ${canOpenDiff ? `data-ocr-path="${esc(fd.path)}" data-ocr-range="${esc(rangeStr)}" data-ocr-area="${esc(fd.areaName || "OpenCodeReview")}" data-ocr-desc="${esc(fd.fileDesc || fd.path)}"` : ""}
          title="${canOpenDiff ? "点击在右侧抽屉打开该文件的增量代码 Diff 核对行号" : ""}">
          <div class="ocr-finding-top">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="tag ${sevTagCls}" style="text-transform:uppercase;font-weight:700;">${esc(sev)}</span>
              <span class="tag tag-plan">${esc(fd.category || "other")}</span>
              <span class="ocr-finding-loc mono">${esc(fd.path)}:${esc(lineSpan)}</span>
              ${fd.ruleRef ? `<span style="font-size:11.5px;color:var(--text-muted);">规则: ${esc(fd.ruleRef)}</span>` : ""}
            </div>
            ${canOpenDiff ? `<span class="mono" style="font-size:11.5px;color:var(--accent);font-weight:600;">查看 Diff ➔</span>` : ""}
          </div>
          <div class="ocr-finding-body">${fmtRich(fd.content)}</div>
        </div>`;
      }).join("") + `</div>`;

  return `<div class="ocr-panel ${passed ? "pass" : "fail"}">
    <div class="ocr-panel-hdr">
      <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
        <span class="tag ${passed ? "tag-done" : "tag-wip"}">${passed ? "OCR 准入通过" : "OCR 检出阻断项"}</span>
        <span class="mono" style="font-size:11.8px;color:var(--text-sec);">${esc(rangeStr)} @ #${esc(ocrRep.shortHead || "")}</span>
        <span class="tag tag-scope" title="${esc(ocrRep.modeLabel || "")}">已审 ${cov.reviewedFiles ?? 0}/${cov.totalReviewable ?? 0} 文件 · ${cov.ruleGroupCount ?? 0} 组规则</span>
        ${isStale ? `<span class="tag tag-wip">分支已有新提交 · 建议重审</span>` : ""}
      </div>
      <div class="ocr-sev-strip">
        ${sevBadge("critical", "Critical")}
        ${sevBadge("high", "High")}
        ${sevBadge("medium", "Medium")}
        ${sevBadge("low", "Low")}
      </div>
    </div>
    <div class="ocr-summary-line">
      <div><strong>审查结论：</strong>${fmtRich(ocrRep.summary || "已完成增量代码审查")} <span style="color:var(--text-muted);font-size:11.5px;">（${esc(ocrRep.modeLabel || "OpenCodeReview")} · ${esc(ocrRep.reviewedAt || "")}）</span></div>
      ${impactsHtml}
      ${skippedHtml}
    </div>
    ${findingsHtml}
  </div>`;
}

function bindOcrFindingCardClicks(containerEl) {
  if (!containerEl) return;
  containerEl.querySelectorAll("[data-ocr-path]").forEach(card => {
    card.addEventListener("click", e => {
      e.stopPropagation();
      const relPath = card.getAttribute("data-ocr-path");
      const gitRange = card.getAttribute("data-ocr-range") || "HEAD";
      if (!relPath) return;
      openFileDrawer(
        {
          path: relPath,
          desc: card.getAttribute("data-ocr-desc") || relPath,
          areaName: card.getAttribute("data-ocr-area") || "OpenCodeReview",
          source: `OCR (${gitRange})`,
          wtName: "mailbox",
        },
        `range:${gitRange}`
      );
    });
  });
}

function renderReviewView() {
  const wrap = document.getElementById("reviewViewWrap");
  const rel = state.releaseState;
  if (!rel) {
    wrap.innerHTML = `<div class="gate-card" style="padding:28px;text-align:center;color:var(--text-muted);">正在读取发版前审查门禁数据...</div>`;
    return;
  }

  const running = Boolean(rel.reviewRun.running);
  const approved = Boolean(rel.reviewApproved);
  const pct = Math.round((rel.passedCount / Math.max(1, rel.totalChecks)) * 100);
  const heroCls = running ? "running" : (approved ? "pass" : "blocked");
  const ocrCap = rel.ocrCapability || {};

  let heroBadge = "";
  let heroTitle = "";
  let heroDesc = "";
  if (running) {
    heroBadge = "正在执行自动化质量体检与 OpenCodeReview 审查...";
    heroTitle = `双版本构建、-race 竞态单测、Lite 零外联与 OpenCodeReview 运行中（已完成 ${rel.passedCount} / ${rel.totalChecks} 项）`;
    heroDesc = "实时控制台输出与行级代码审查结论将在下方自动刷新，无需手动刷新页面。";
  } else if (approved) {
    heroBadge = `全部 ${rel.totalChecks} 项审查已通过 · 发布界面已解锁`;
    heroTitle = `已通过全部发版前门禁（含 OpenCodeReview 绿灯）！准发签名已锁定在主线 dev (#${rel.source.shortHead} · ${rel.source.sourceSig.slice(0, 8)})`;
    heroDesc = "后续若修改任何源码或合入新提交，准发锁会自动失效防止漏测；编辑 CHANGELOG.md 更新日志不会影响准发锁。";
  } else {
    heroBadge = `发版门禁未全部通过（已就绪 ${rel.passedCount} / ${rel.totalChecks} 项）`;
    heroTitle = `通过下方「前置准入 + 双版本红线体检 + OpenCodeReview 代码审查」全部 ${rel.totalChecks} 项后，将自动解锁「3. 发布新版本」界面`;
    heroDesc = rel.reviewRun.note || (rel.blockingReasons || []).join("；");
  }

  const aheadBranches = (rel.pendingBranches || []).filter(b => b.aheadCount > 0 || b.dirtyCount > 0);
  const cleanAlignedCount = (rel.pendingBranches || []).length - aheadBranches.length;

  const branchesHtml = aheadBranches.length === 0
    ? `<div style="padding:18px;color:var(--text-sec);font-size:13px;">所有 4 个子开发工位均无待合入分支积压（与主线 <code class="inline-code">dev</code> 对齐且干净）。</div>`
    : aheadBranches.map((b, bIdx) => {
        const stTag = b.readyToMerge
          ? `<span class="tag tag-done">已提交干净 · 领先 dev ${b.aheadCount} 个提交（可审查合入）</span>`
          : (b.aheadCount > 0
              ? `<span class="tag tag-wip">领先 dev ${b.aheadCount} 个提交 · 另有 ${b.dirtyCount} 个未保存文件</span>`
              : `<span class="tag tag-inflight">正在修改 ${b.dirtyCount} 个未提交文件（尚无新 commit）</span>`);

        const branchOcrBadge = b.ocrRunning
          ? `<span class="tag tag-inflight">OCR 增量审查中…</span>`
          : (b.ocrReport
              ? `<span class="tag ${b.ocrReport.verdict === "pass" ? "tag-done" : "tag-wip"}">${b.ocrReport.verdict === "pass" ? "OCR 已通过" : "OCR 有阻断项"}${b.ocrStale ? " (旧提交)" : ""}</span>`
              : "");

        const depHtml = b.dependsOnBranch
          ? `<div class="dep-notice">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>
              <span>拓扑顺序提示：<code class="inline-code">${esc(b.branch)}</code> 建立在尚未合入主线的 <code class="inline-code">${esc(b.dependsOnBranch)}</code> 之上，建议先合入 <code class="inline-code">${esc(b.dependsOnBranch)}</code>，再 <code class="inline-code">--no-ff</code> 合入本分支。</span>
            </div>`
          : "";

        const branchOcrStatusHtml = b.ocrRunning
          ? `<div class="dep-notice" style="margin-top:8px;color:var(--accent);border-color:var(--accent-border);background:var(--accent-soft);">
              ${renderCheckIconHtml("running")}
              <span>正在按 <code class="inline-code">.opencodereview/rule.json</code> 对 <code class="inline-code">dev..${esc(b.branch)}</code> 执行 OpenCodeReview 增量代码审查（约 15~40 秒），完成后将在此自动展开行级报告...</span>
            </div>`
          : (b.ocrError
              ? `<pre class="suite-log-box mono" style="margin-top:8px;">${esc(b.ocrError)}</pre>`
              : (b.ocrReport ? renderOcrReportBoxHtml(b.ocrReport, Boolean(b.ocrStale)) : ""));

        const commitsHtml = (b.commits && b.commits.length > 0)
          ? `<div class="branch-commit-list">` + b.commits.map(c => `
              <div class="branch-commit-item" data-rev-wt="${esc(b.wtName)}" data-rev-sha="${esc(c.sha)}" data-rev-title="${esc(c.rawSubject)}" title="点击在右侧抽屉审阅此提交的完整代码 Diff">
                <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                  <span class="tag ${c.category === "fix" ? "tag-wip" : "tag-scope"}">${esc(c.category)}</span>
                  <span class="tag tag-scope">${esc(c.scopeCn)}</span>
                  <span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.title)}</span>
                </div>
                <span class="mono" style="color:var(--text-muted);flex-shrink:0;">#${esc(c.shortSha)} · ${esc(c.date)} · 查看 Diff</span>
              </div>
            `).join("") + `</div>`
          : "";

        const mergeBtns = b.aheadCount > 0
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="mini-btn" data-run-branch-ocr="${esc(b.branch)}" ${b.ocrRunning ? "disabled" : ""} title="直接在本页调用 OpenCodeReview (ocr delegate + .opencodereview/rule.json) 审查 dev..${esc(b.branch)} 的增量代码缺陷">${b.ocrRunning ? "OCR 审查中…" : (b.ocrReport ? "重跑 OCR 审查" : "OCR 增量审查")}</button>
              <button type="button" class="mini-btn" data-tern-ocr-from="dev" data-tern-ocr-to="${esc(b.branch)}" title="在 Tern 终端新开交互式 agy 标签页深度运行 open-code-review-delegate 技能">Tern 交互深审</button>
              <button type="button" class="mini-btn" data-copy-merge-idx="${bIdx}" title="复制包含 OCR 代码审查与 git merge --no-ff 的主线合入指令">复制合入指令</button>
              <button type="button" class="mini-btn dispatch" data-dispatch-merge-br="${esc(b.branch)}" title="在 Tern 的 mailbox 主线工位自动新开 agy 会话执行 OCR 审查并合入 dev">派主线 AI 审查合入</button>
            </div>`
          : "";

        return `<div class="branch-audit-row">
          <div class="branch-audit-top">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:14px;">${esc(b.title)}</strong>
              <code class="inline-code">${esc(b.branch)}</code>
              ${stTag}
              ${branchOcrBadge}
              ${b.behindCount > 0 ? `<span class="tag tag-plan">落后 dev ${b.behindCount} 提交</span>` : ""}
            </div>
            ${mergeBtns}
          </div>
          ${depHtml}
          ${branchOcrStatusHtml}
          ${commitsHtml}
        </div>`;
      }).join("");

  const prereqRowsHtml = (rel.prereqGates || []).map(g => {
    let extraHtml = "";
    if (g.id === "clean_mainline" && g.dirtyFiles && g.dirtyFiles.length > 0) {
      extraHtml = `<div class="dirty-chip-list">` + g.dirtyFiles.map(df => `
        <span class="dirty-file-chip" data-dirty-diff-path="${esc(df.path)}" title="点击查看此未提交文件的当前代码差异 (${esc(df.statusCn)})">
          <span class="tag tag-wip" style="padding:0 5px;font-size:10.5px;">${esc(df.status)}</span>
          <span class="mono">${esc(df.path)}</span>
        </span>
      `).join("") + `</div>`;
    } else if (g.id === "todo_cleared" && g.openTodos && g.openTodos.length > 0) {
      extraHtml = `<div class="inline-todo-list">` + g.openTodos.map(td => `
        <div class="inline-todo-row">
          <div style="display:flex;align-items:center;gap:7px;min-width:0;">
            <span class="tag ${td.kind === "fix" ? "tag-wip" : "tag-plan"}">${td.kind === "fix" ? "Bug" : "功能"}</span>
            <span class="tag tag-ai">${esc(td.assigneeLabel)}</span>
            <span style="font-weight:500;">${esc(td.title)}</span>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button type="button" class="mini-btn dispatch" data-gate-done-line="${td.lineIndex}">勾选已完成 [x]</button>
            <button type="button" class="mini-btn" data-gate-defer-line="${td.lineIndex}">推迟到暂存箱</button>
          </div>
        </div>
      `).join("") + `</div>`;
    } else if (g.id === "has_commits" && g.commits && g.commits.length > 0) {
      extraHtml = `<div class="dirty-chip-list">` + g.commits.slice(0, 8).map(c => `
        <span class="dirty-file-chip" data-rev-wt="mailbox" data-rev-sha="${esc(c.sha)}" data-rev-title="${esc(c.rawSubject)}" title="点击查看主线已装车提交代码 Diff">
          <span class="mono" style="color:var(--green);font-weight:600;">#${esc(c.shortSha)}</span>
          <span>${esc(c.title.slice(0, 34))}${c.title.length > 34 ? "…" : ""}</span>
        </span>
      `).join("") + `</div>`;
    }

    return `<div class="check-row">
      <div class="check-row-main">
        <div class="check-left">
          ${renderCheckIconHtml(g.ok ? "pass" : "warn")}
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13.8px;">${esc(g.title)}</strong>
              <span class="tag ${g.ok ? "tag-done" : "tag-wip"}">${g.ok ? "已达标" : "待处理"}</span>
            </div>
            <div style="font-size:12.8px;color:var(--text-sec);margin-top:2px;">${esc(g.summary)}</div>
            ${extraHtml}
          </div>
        </div>
      </div>
    </div>`;
  }).join("");

  const suiteRowsHtml = (rel.suites || []).map(s => {
    const isLogOpen = state.openSuiteLogs.has(s.id);
    const isOcr = s.id === "ocr_review";
    const stLabelMap = {
      idle: ["未运行", "tag-plan"],
      running: ["执行中…", "tag-inflight"],
      pass: ["已通过", "tag-done"],
      fail: ["未通过", "tag-wip"],
    };
    const [stTxt, stCls] = stLabelMap[s.status] || ["未运行", "tag-plan"];
    const durHtml = s.durationSec > 0 ? `<span class="mono tabular" style="color:var(--text-muted);font-size:12px;">${s.durationSec.toFixed(1)}s</span>` : "";
    const resolvedCmd = String(s.cmdDesc || "").replace("<latestTag>", rel.latestTag || "v1.2.3");
    const ocrCapBadge = (isOcr && ocrCap.modeLabel)
      ? `<span class="tag tag-ai" title="已自动加载仓库 .opencodereview/rule.json (${ocrCap.ruleCount || 6} 组项目红线)">${esc(ocrCap.mode === "native" ? "OCR Native 原生模式" : "OCR Delegate 宿主模型模式")} · ${ocrCap.ruleCount || 6} 组红线</span>`
      : "";

    return `<div class="check-row">
      <div class="check-row-main">
        <div class="check-left">
          ${renderCheckIconHtml(s.status)}
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13.8px;">${esc(s.title)}</strong>
              <span class="tag ${stCls}">${stTxt}</span>
              ${ocrCapBadge}
              ${durHtml}
            </div>
            <div class="mono" style="color:var(--text-muted);margin-top:2px;">$ ${esc(resolvedCmd)}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;">
          ${isOcr ? `<button type="button" class="mini-btn" data-tern-ocr-from="${esc(rel.latestTag)}" data-tern-ocr-to="dev" title="在 Tern 终端新开交互式 agy 会话运行完整 open-code-review-delegate 技能">在 Tern 交互深审</button>` : ""}
          ${s.output ? `<button type="button" class="mini-btn" data-toggle-suite-log="${esc(s.id)}">${isLogOpen ? "收起日志" : "查看日志"}</button>` : ""}
          <button type="button" class="mini-btn" data-run-single-suite="${esc(s.id)}" ${running ? "disabled" : ""}>单独运行</button>
        </div>
      </div>
      ${isOcr && s.ocrReport ? renderOcrReportBoxHtml(s.ocrReport, false) : ""}
      ${isLogOpen && s.output ? `<pre class="suite-log-box mono">${esc(s.output)}</pre>` : ""}
    </div>`;
  }).join("");

  wrap.innerHTML = `
    <section class="gate-hero ${heroCls}">
      <div style="flex:1;min-width:260px;">
        <div class="status-badge" style="background:var(--bg-surface);border:1px solid var(--border);">${esc(heroBadge)}</div>
        <h1 class="status-headline">${esc(heroTitle)}</h1>
        <p class="status-sub">${esc(heroDesc)}</p>
        <div class="progress-track">
          <div class="progress-fill ${approved ? "pass" : ""}" style="width:${pct}%;"></div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px;flex-shrink:0;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="action-btn" style="height:36px;padding:0 13px;font-weight:600;color:var(--accent);border-color:var(--accent-border);background:var(--bg-surface);" id="btnOpenReleaseReport">
            ${DOC_REPORT_SVG}
            <span>查看本版变更报告</span>
          </button>
          <button type="button" class="btn-primary" style="height:36px;padding:0 16px;" id="btnRunAllReview" ${running ? "disabled" : ""}>
            ${running ? "正在执行全面审查..." : (rel.allSuitesOk ? "重新运行全面发版审查" : "一键运行全面发版审查")}
          </button>
          ${approved
            ? `<button type="button" class="btn-success" id="btnProceedToPublish">审查已通过 · 进入发布界面 ➔</button>`
            : `<button type="button" class="action-btn" style="height:36px;" id="btnPreviewPublishLocked">${LOCK_SVG}<span>查看发布界面 (未解锁)</span></button>`}
        </div>
        <span class="mono tabular" style="color:var(--text-muted);font-size:11.5px;">主线 HEAD: #${esc(rel.source.shortHead)} · 源码树签名: ${esc(rel.source.sourceSig)}</span>
      </div>
    </section>

    ${renderInlineReleaseDigestCardHtml(rel)}
    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/></svg>
          <span>第一步：各工位待合入主线子分支盘点（支持单分支 OpenCodeReview 增量准入审查）</span>
        </div>
        <span class="gate-card-sub">${aheadBranches.length > 0 ? `${aheadBranches.length} 个工位有未合入成果` : "全部子工位已对齐"}${cleanAlignedCount > 0 ? `（另有 ${cleanAlignedCount} 个空闲对齐工位已折叠）` : ""}</span>
      </div>
      <div>${branchesHtml}</div>
    </section>

    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--amber)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
          <span>第二步：主线前置准入核查（3 项实时门禁）</span>
        </div>
        <span class="gate-card-sub">编辑 CHANGELOG.md 更新日志已自动豁免，不会破坏准发状态</span>
      </div>
      <div>${prereqRowsHtml}</div>
    </section>

    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--green)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          <span>第三步：双版本构建、竞态单测、Lite 零外联与 OpenCodeReview 代码红线审查（${(rel.suites || []).length} 项实机校验）</span>
        </div>
        <span class="gate-card-sub">主线干净且全部 ${rel.totalChecks} 项绿灯（OCR 零 Critical/High 阻断缺陷）时自动签发发布通行证</span>
      </div>
      <div>${suiteRowsHtml}</div>
    </section>
  `;

  bindOcrFindingCardClicks(wrap);

  const openRepBtn = document.getElementById("btnOpenReleaseReport");
  if (openRepBtn) openRepBtn.addEventListener("click", () => openReleaseReportModal());
  const openRepInlineBtn = document.getElementById("btnInlineOpenReportModal");
  if (openRepInlineBtn) openRepInlineBtn.addEventListener("click", () => openReleaseReportModal());
  const dlRepInlineBtn = document.getElementById("btnInlineDownloadReportMd");
  if (dlRepInlineBtn) dlRepInlineBtn.addEventListener("click", () => downloadReleaseReportMarkdown());

  const runAllBtn = document.getElementById("btnRunAllReview");
  if (runAllBtn) {
    runAllBtn.addEventListener("click", async () => {
      state.autoOpenReportAfterReview = true;
      const res = await apiPost("/api/release/run-review", { suiteId: "all" });
      if (res.ok) {
        showToast("已启动全面发版审查（含 OpenCodeReview），体检完成后将自动弹出「本次版本变更总览报告」！", false, 4500);
        await refreshReleaseStateOnly();
      } else {
        state.autoOpenReportAfterReview = false;
        showToast(res.error || "无法启动审查", false, 4000);
      }
    });
  }
  const goPub = document.getElementById("btnProceedToPublish");
  if (goPub) goPub.addEventListener("click", () => switchViewMode("publish"));
  const prePub = document.getElementById("btnPreviewPublishLocked");
  if (prePub) prePub.addEventListener("click", () => switchViewMode("publish"));

  wrap.querySelectorAll("[data-run-single-suite]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const sid = btn.getAttribute("data-run-single-suite");
      if (sid !== "ocr_review") {
        state.openSuiteLogs.add(sid);
      }
      const res = await apiPost("/api/release/run-review", { suiteId: sid });
      if (res.ok) {
        showToast(
          sid === "ocr_review"
            ? "已启动 OpenCodeReview 增量代码审查（约 15~40 秒），完成后将自动渲染行级发现卡片..."
            : "已启动单项体检，正在实时捕获终端输出...",
          false,
          3800
        );
        await refreshReleaseStateOnly();
      } else {
        showToast(res.error || "运行失败", false, 3500);
      }
    });
  });

  wrap.querySelectorAll("[data-run-branch-ocr]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const br = btn.getAttribute("data-run-branch-ocr");
      btn.disabled = true;
      btn.textContent = "启动中…";
      const res = await apiPost("/api/release/run-branch-ocr", { fromRef: "dev", toRef: br });
      if (res.ok) {
        showToast(`已启动子分支 dev..${br} 的 OpenCodeReview 增量代码审查！`, false, 3800);
        await refreshReleaseStateOnly();
      } else {
        btn.disabled = false;
        btn.textContent = "OCR 增量审查";
        showToast(res.error || "无法启动子分支 OCR 审查", false, 3800);
      }
    });
  });

  wrap.querySelectorAll("[data-tern-ocr-from]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const fromRef = btn.getAttribute("data-tern-ocr-from");
      const toRef = btn.getAttribute("data-tern-ocr-to") || "dev";
      const origTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = "正在拉起 Tern...";
      const res = await apiPost("/api/release/dispatch-ocr-tern", { fromRef, toRef, focusNow: true });
      btn.disabled = false;
      btn.textContent = origTxt;
      if (res.ok) {
        showToast(`已在 Tern 拉起「${res.tabTitle}」交互式 OpenCodeReview 深度审查会话！`, false, 6000, res.blockId || "");
      } else {
        showToast(res.error || "拉起 Tern 交互会话失败", false, 4200);
      }
    });
  });

  wrap.querySelectorAll("[data-toggle-suite-log]").forEach(btn => {
    btn.addEventListener("click", () => {
      const sid = btn.getAttribute("data-toggle-suite-log");
      if (state.openSuiteLogs.has(sid)) state.openSuiteLogs.delete(sid);
      else state.openSuiteLogs.add(sid);
      renderReviewView();
    });
  });

  wrap.querySelectorAll("[data-rev-sha]").forEach(row => {
    row.addEventListener("click", () => {
      openCommitDrawer(
        row.getAttribute("data-rev-wt") || "mailbox",
        row.getAttribute("data-rev-sha"),
        row.getAttribute("data-rev-title") || "提交代码详情"
      );
    });
  });

  wrap.querySelectorAll("[data-dirty-diff-path]").forEach(chip => {
    chip.addEventListener("click", () => {
      const p = chip.getAttribute("data-dirty-diff-path");
      openFileDrawer({ path: p, desc: p, areaName: "主线未提交改动", source: "工作区未提交", wtName: "mailbox" }, "current");
    });
  });

  wrap.querySelectorAll("[data-gate-done-line]").forEach(btn => {
    btn.addEventListener("click", async () => {
      await apiPost("/api/todo/toggle", { lineIndex: Number(btn.getAttribute("data-gate-done-line")) });
      showToast("已将该待办标记为已完成 [x]", false, 2500);
      refresh();
    });
  });

  wrap.querySelectorAll("[data-gate-defer-line]").forEach(btn => {
    btn.addEventListener("click", async () => {
      await apiPost("/api/todo/move", { lineIndex: Number(btn.getAttribute("data-gate-defer-line")), targetBasket: "inbox" });
      showToast("已将该待办推迟至随手暂存箱", false, 2800);
      refresh();
    });
  });

  wrap.querySelectorAll("[data-copy-merge-idx]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const b = aheadBranches[Number(btn.getAttribute("data-copy-merge-idx"))];
      if (!b) return;
      await copyToClipboard(b.mergePrompt);
      showToast(`已复制 ${b.branch} 的主线审查合入指令（可粘贴至 mailbox 会话执行）`, false, 4200);
    });
  });

  wrap.querySelectorAll("[data-dispatch-merge-br]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const br = btn.getAttribute("data-dispatch-merge-br");
      btn.disabled = true;
      btn.textContent = "正在拉起主线会话...";
      const res = await apiPost("/api/release/dispatch-merge", { branch: br, focusNow: true });
      btn.disabled = false;
      btn.textContent = "派主线 AI 审查合入";
      if (res.ok) {
        showToast(`已在 Tern 主线工位拉起「${res.tabTitle}」执行 OCR 审查与合入！`, false, 6500, res.blockId || "");
      } else {
        showToast(res.error || "自动派发失败，请点击左侧「复制合入指令」手动粘贴", false, 4800);
      }
    });
  });
}

function renderPublishView() {
  const wrap = document.getElementById("publishViewWrap");
  const rel = state.releaseState;
  if (!rel) {
    wrap.innerHTML = `<div class="gate-card" style="padding:28px;text-align:center;color:var(--text-muted);">正在读取发布控制台状态...</div>`;
    return;
  }

  const approved = Boolean(rel.reviewApproved);
  const pub = rel.publishRun || {};
  const pubRunning = Boolean(pub.running);
  const chosenTag = state.selectedReleaseTag || rel.recommendedTag;
  const clSavedOk = Boolean(rel.changelog && rel.changelog.hasContent) && !state.changelogDirty;

  const topBannerHtml = pub.done
    ? `<section class="gate-hero pass">
        <div>
          <div class="status-badge" style="background:var(--bg-surface);border:1px solid var(--green-border);color:var(--green);">发布流水线已圆满完成</div>
          <h1 class="status-headline">MailLite ${esc(pub.publishedTag)} 已正式推送至 GitHub Release 并完成本机 18888 热更新！</h1>
          <p class="status-sub">GitHub Actions 正在后台编译 10 份双版本跨平台安装包与 Docker 镜像，稍候 1~2 分钟可在下方一键同步 Homebrew Formula。</p>
        </div>
      </section>`
    : (approved
        ? `<section class="gate-hero pass">
            <div>
              <div class="status-badge" style="background:var(--bg-surface);border:1px solid var(--green-border);color:var(--green);">${CHECK_CIRCLE_SVG}<span style="margin-left:4px;">发版前审查已通过 · 发布控制台已解锁</span></div>
              <h1 class="status-headline">准发通行证有效：当前线上 ${esc(rel.latestTag)} ➔ 准备发布 ${esc(chosenTag)}</h1>
              <p class="status-sub">已绑定纯净代码签名 <code class="inline-code">${esc(rel.source.sourceSig)}</code> (提交 <code class="inline-code">#${esc(rel.source.shortHead)}</code>)。请确认下方版本号与双语更新日志后执行发布。</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="action-btn" id="btnPubViewReport">${DOC_REPORT_SVG}<span>查看本版变更报告</span></button>
              <button type="button" class="action-btn" id="btnBackToReviewFromPub">返回审查页</button>
            </div>
          </section>`
        : `<section class="gate-hero blocked">
            <div style="flex:1;min-width:260px;">
              <div class="status-badge" style="background:var(--bg-surface);border:1px solid var(--amber-border);color:var(--amber);">${LOCK_SVG}<span style="margin-left:4px;">发布门禁锁定中 · 需先通过发版前审查</span></div>
              <h1 class="status-headline">为保障线上主干与双版本物理隔离安全，未通过「发版前审查」前禁止触发正式发布</h1>
              <p class="status-sub">你可以先在此点开「本版变更报告」或提前起草保存 <code class="inline-code">CHANGELOG.md</code> 双语日志，最终发布按钮待全部 ${rel.totalChecks} 项审查绿灯后自动解锁。</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="action-btn" style="height:36px;" id="btnPubLockedViewReport">${DOC_REPORT_SVG}<span>查看本版变更报告</span></button>
              <button type="button" class="btn-primary" style="height:36px;padding:0 16px;" id="btnGoUnlockReview">前往「2. 发版前审查」解锁 ➔</button>
            </div>
          </section>`);

  const semverCardsHtml = (rel.versionOptions || []).map(opt => {
    const sel = opt.tag === chosenTag;
    return `<button type="button" class="semver-card ${sel ? "selected" : ""}" data-pick-semver="${esc(opt.tag)}" ${pubRunning ? "disabled" : ""}>
      <div style="display:flex;align-items:center;justify-content:space-between;width:100%;">
        <span class="semver-tag tabular">${esc(opt.tag)}</span>
        ${opt.recommended ? `<span class="tag tag-done">系统推荐</span>` : `<span class="tag tag-plan">${esc(opt.bump)}</span>`}
      </div>
      <span class="semver-label">${esc(opt.label)}</span>
      <span class="semver-desc">${esc(opt.desc)}</span>
    </button>`;
  }).join("");

  const lockShieldOrTriggerHtml = (!approved && !pubRunning && !pub.done)
    ? `<div class="publish-lock-shield">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <strong style="color:var(--amber);display:flex;align-items:center;gap:6px;font-size:13.8px;">
            ${LOCK_SVG}
            <span>正式发布触发器已锁定（尚有 ${(rel.blockingReasons || []).length} 项前置审查未满足）：</span>
          </strong>
          <button type="button" class="mini-btn dispatch" id="btnShieldJumpReview">去完成发版前审查 ➔</button>
        </div>
        <ul style="margin:0;padding-left:20px;color:var(--text-sec);font-size:12.8px;line-height:1.65;">
          ${(rel.blockingReasons || []).map(r => `<li>${esc(r)}</li>`).join("")}
        </ul>
      </div>`
    : "";

  const confirmBoxHtml = (approved && state.showPublishConfirm && !pubRunning)
    ? `<div class="confirm-box">
        <strong style="font-size:14px;color:var(--text-main);">发布前最终安全确认（外部推送操作）：</strong>
        <div style="font-size:12.8px;color:var(--text-sec);line-height:1.6;">
          确认后工作台将依次自动执行：<br/>
          1. 运行 <code class="inline-code">./scripts/bump-version.sh ${esc(chosenTag)}</code> 更新全仓 10 处版本锚点并将 <code class="inline-code">CHANGELOG.md</code> 盖章为 <code class="inline-code">${esc(chosenTag)}</code>；<br/>
          2. 生成发版提交，快进对齐 <code class="inline-code">main</code> 主干并创建签名标签 <code class="inline-code">${esc(chosenTag)}</code>；<br/>
          3. 推送 <code class="inline-code">origin dev main ${esc(chosenTag)}</code>（自动触发 GitHub Release 双版本跨平台构建与 GHCR 镜像发布）；<br/>
          4. 执行 <code class="inline-code">make reload</code> 平滑热更新本机 <code class="inline-code">18888</code> 生产服务并对齐空闲子工位。
        </div>
        <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;">
          <button type="button" class="action-btn" id="btnCancelPublishConfirm">取消</button>
          <button type="button" class="btn-success" id="btnConfirmExecutePublish">确认无误，立即发布 ${esc(chosenTag)}</button>
        </div>
      </div>`
    : "";

  const stepsHtml = (pub.steps || []).map(st => `
    <div class="check-row">
      <div class="check-row-main">
        <div class="check-left">
          ${renderCheckIconHtml(st.status)}
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13.5px;">${esc(st.title)}</strong>
              ${st.detail ? `<span style="font-size:12.5px;color:var(--text-sec);">— ${esc(st.detail)}</span>` : ""}
            </div>
            ${st.output && st.status === "fail" ? `<pre class="suite-log-box mono" style="margin-left:0;margin-top:8px;">${esc(st.output)}</pre>` : ""}
          </div>
        </div>
      </div>
    </div>
  `).join("");

  const fm = rel.formula || {};
  const targetFormulaTag = pub.publishedTag || rel.latestTag;

  wrap.innerHTML = `
    ${topBannerHtml}

    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title"><span>步骤 1：选择目标发布版本号</span></div>
        <span class="gate-card-sub">唯一真源：cmd/mailbox-hub/main.go 联动全仓 10 处锚点同步更新</span>
      </div>
      <div class="semver-grid">${semverCardsHtml}</div>
    </section>

    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title">
          <span>步骤 2：核对并保存 CHANGELOG.md 双语发版日志 ([Unreleased])</span>
          ${clSavedOk
            ? `<span class="tag tag-done">已保存就绪</span>`
            : (state.changelogDirty ? `<span class="tag tag-wip">有未保存草稿</span>` : `<span class="tag tag-wip">尚未填写</span>`)}
        </div>
        <div style="display:flex;gap:7px;flex-wrap:wrap;">
          <button type="button" class="mini-btn" id="btnFillBilingualDraft" ${pubRunning ? "disabled" : ""}>从待发提交生成双语草稿</button>
          <button type="button" class="btn-primary" style="height:27px;font-size:12px;" id="btnSaveChangelog" ${pubRunning ? "disabled" : ""}>保存到 CHANGELOG.md</button>
        </div>
      </div>
      <div style="padding:14px 18px;">
        <textarea class="changelog-editor" id="changelogTextarea" placeholder="在此输入中英双语版本更新说明（### 🇨🇳 更新说明 & ### 🌐 What's New），发版时将自动提取作为 GitHub Release 正文..." ${pubRunning ? "readonly" : ""}>${esc(state.changelogDraftText)}</textarea>
        <div style="font-size:12px;color:var(--text-muted);margin-top:6px;">提示：保存 CHANGELOG.md 已被防篡改代码锁豁免，保存后无需重跑上面的 Go 单测与双版本构建。</div>
      </div>
    </section>

    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title"><span>步骤 3：执行正式发布流水线 & 本机 18888 热更新</span></div>
        <div>
          <button type="button" class="btn-success" id="btnTriggerPublish" ${(!approved || pubRunning) ? "disabled" : ""} title="${approved ? "展开二次确认并执行正式发版" : "需先通过「2. 发版前审查」全部门禁后才可点击"}">
            ${!approved ? LOCK_SVG : CHECK_CIRCLE_SVG}
            <span>${pubRunning ? `正在发布 ${esc(pub.targetVersion)}...` : (approved ? `正式发布 ${esc(chosenTag)} 并推送 GitHub` : `需先通过发版前审查才可发布`)}</span>
          </button>
        </div>
      </div>
      ${lockShieldOrTriggerHtml}
      ${confirmBoxHtml}
      ${pub.error ? `<div style="margin:12px 18px 0;padding:10px 14px;border-radius:7px;background:var(--red-bg);color:var(--red);font-size:13px;font-weight:600;">流水线中断：${esc(pub.error)}</div>` : ""}
      <div>${stepsHtml}</div>
    </section>

    <section class="gate-card">
      <div class="gate-card-hdr">
        <div class="gate-card-title">
          <span>步骤 4（Release 构建出炉后）：一键同步 Homebrew Formulae</span>
          <span class="tag ${fm.synced ? "tag-done" : "tag-wip"}">当前 Formula: ${esc(fm.formulaVersion)}（线上最新 Tag: ${esc(rel.latestTag)}）</span>
        </div>
        <button type="button" class="action-btn" id="btnSyncFormula" ${state.formulaSyncing ? "disabled" : ""}>
          ${state.formulaSyncing ? "正在拉取 SHA256SUMS 同步..." : `同步 ${esc(targetFormulaTag)} Homebrew Formula`}
        </button>
      </div>
      <div style="padding:12px 18px;font-size:12.8px;color:var(--text-sec);">
        新标签推送后约 1~2 分钟，GitHub Actions 构建完 <code class="inline-code">SHA256SUMS.txt</code> 后点击右侧按钮即可自动回填 <code class="inline-code">Formula/maillite.rb</code> 与 <code class="inline-code">Formula/maillite-lite.rb</code> 并推送。
        ${state.formulaOutput ? `<pre class="suite-log-box mono" style="margin-left:0;margin-top:10px;">${esc(state.formulaOutput)}</pre>` : ""}
      </div>
    </section>
  `;

  const goRev1 = document.getElementById("btnGoUnlockReview");
  if (goRev1) goRev1.addEventListener("click", () => switchViewMode("review"));
  const goRev2 = document.getElementById("btnShieldJumpReview");
  if (goRev2) goRev2.addEventListener("click", () => switchViewMode("review"));
  const backRev = document.getElementById("btnBackToReviewFromPub");
  if (backRev) backRev.addEventListener("click", () => switchViewMode("review"));
  const pubRep1 = document.getElementById("btnPubViewReport");
  if (pubRep1) pubRep1.addEventListener("click", () => openReleaseReportModal());
  const pubRep2 = document.getElementById("btnPubLockedViewReport");
  if (pubRep2) pubRep2.addEventListener("click", () => openReleaseReportModal());
  wrap.querySelectorAll("[data-pick-semver]").forEach(card => {
    card.addEventListener("click", () => {
      state.selectedReleaseTag = card.getAttribute("data-pick-semver");
      state.showPublishConfirm = false;
      renderPublishView();
    });
  });

  const clArea = document.getElementById("changelogTextarea");
  if (clArea) {
    clArea.addEventListener("input", () => {
      state.changelogDraftText = clArea.value;
      state.changelogDirty = true;
    });
  }

  const fillDraftBtn = document.getElementById("btnFillBilingualDraft");
  if (fillDraftBtn) {
    fillDraftBtn.addEventListener("click", () => {
      state.changelogDraftText = (rel.changelog && rel.changelog.draft) || "";
      state.changelogDirty = true;
      renderPublishView();
      showToast("已按本版待发提交生成中英双语草稿，润色后点「保存到 CHANGELOG.md」即可", false, 3800);
    });
  }

  const saveClBtn = document.getElementById("btnSaveChangelog");
  if (saveClBtn) {
    saveClBtn.addEventListener("click", async () => {
      const res = await apiPost("/api/release/save-changelog", { content: state.changelogDraftText });
      if (res.ok) {
        state.changelogDirty = false;
        showToast("已写入 CHANGELOG.md [Unreleased]（代码准发锁保持有效）", false, 3200);
        await refreshReleaseStateOnly();
      } else {
        showToast(res.error || "保存 CHANGELOG.md 失败", false, 4000);
      }
    });
  }

  const trigPubBtn = document.getElementById("btnTriggerPublish");
  if (trigPubBtn) {
    trigPubBtn.addEventListener("click", async () => {
      if (!approved) {
        showToast("必须先通过全部发版前审查才能解锁发布", false, 3500);
        return;
      }
      if (state.changelogDirty) {
        const saveRes = await apiPost("/api/release/save-changelog", { content: state.changelogDraftText });
        if (!saveRes.ok) {
          showToast(saveRes.error || "自动保存 CHANGELOG.md 失败", false, 4000);
          return;
        }
        state.changelogDirty = false;
        await refreshReleaseStateOnly();
      }
      if (!state.changelogDraftText.trim()) {
        showToast("请先在步骤 2 生成或填写中英双语更新说明并保存！", false, 4200);
        return;
      }
      state.showPublishConfirm = true;
      renderPublishView();
    });
  }

  const cancelConf = document.getElementById("btnCancelPublishConfirm");
  if (cancelConf) {
    cancelConf.addEventListener("click", () => {
      state.showPublishConfirm = false;
      renderPublishView();
    });
  }

  const execPubBtn = document.getElementById("btnConfirmExecutePublish");
  if (execPubBtn) {
    execPubBtn.addEventListener("click", async () => {
      execPubBtn.disabled = true;
      execPubBtn.textContent = "正在启动发布流水线...";
      const res = await apiPost("/api/release/publish", {
        targetVersion: chosenTag,
        confirmed: true,
      });
      state.showPublishConfirm = false;
      if (res.ok) {
        showToast(`已启动 ${chosenTag} 正式发布流水线，正在实时同步进度...`, false, 5000);
        await refreshReleaseStateOnly();
      } else {
        showToast(res.error || "发布被门禁拦截", false, 5500);
        renderPublishView();
      }
    });
  }

  const syncFmBtn = document.getElementById("btnSyncFormula");
  if (syncFmBtn) {
    syncFmBtn.addEventListener("click", async () => {
      state.formulaSyncing = true;
      renderPublishView();
      const res = await apiPost("/api/release/sync-formula", { tag: targetFormulaTag });
      state.formulaSyncing = false;
      state.formulaOutput = res.output || res.error || "";
      if (res.ok) {
        showToast(res.message || "Homebrew Formula 同步成功！", false, 4500);
        await refresh();
      } else {
        showToast(res.error || "同步 Homebrew Formula 暂未成功", false, 5500);
        renderPublishView();
      }
    });
  }
}

const DOC_REPORT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>';

function renderInlineReleaseDigestCardHtml(rel) {
  const rep = rel && rel.releaseReport;
  if (!rep) return "";
  const ml = rep.mainline || { updates: [], fixes: [], others: [], stats: {} };
  const areas = rep.committedAreas || [];
  const unmerged = rep.unmergedBranches || [];
  const targetVer = state.selectedReleaseTag || rep.targetTag || rel.recommendedTag;

  const renderMiniRows = (items, emptyHint) => {
    if (!items || items.length === 0) {
      return `<div style="font-size:12.5px;color:var(--text-muted);padding:6px 2px;">${esc(emptyHint)}</div>`;
    }
    return `<ul class="digest-mini-list">` + items.slice(0, 4).map(it => `
      <li class="digest-mini-item ${it.sha ? "clickable" : ""}" ${it.sha ? `data-rev-wt="${esc(it.wtName || "mailbox")}" data-rev-sha="${esc(it.sha)}" data-rev-title="${esc(it.rawSubject || it.title)}"` : ""} title="${it.sha ? "点击查看此项提交的代码 Diff" : esc(it.detail || "")}">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><strong>[${esc(it.scopeCn)}]</strong> ${esc(it.title)}</span>
        ${it.shortSha ? `<span class="mono" style="color:var(--text-muted);flex-shrink:0;">#${esc(it.shortSha)}</span>` : ""}
      </li>
    `).join("") + (items.length > 4 ? `<li style="font-size:12px;color:var(--accent);padding-left:4px;">还有 ${items.length - 4} 项，点右上角展开完整报告查看…</li>` : "") + `</ul>`;
  };

  const areasMiniHtml = areas.length === 0
    ? `<div style="font-size:12.5px;color:var(--text-muted);padding:6px 2px;">主线暂无已入库文件变更${rep.dirtyFiles && rep.dirtyFiles.length ? `（另有 ${rep.dirtyFiles.length} 个未提交本地文件）` : ""}</div>`
    : `<ul class="digest-mini-list">` + areas.slice(0, 4).map(ar => `
        <li class="digest-mini-item">
          <span style="font-weight:500;">${esc(ar.areaName)}（${ar.files.length} 个文件）</span>
          <span class="mono tabular" style="flex-shrink:0;"><span style="color:var(--green);">+${ar.additions}</span> / <span style="color:var(--red);">-${ar.deletions}</span></span>
        </li>
      `).join("") + `</ul>`;

  return `<section class="gate-card">
    <div class="gate-card-hdr">
      <div class="gate-card-title">
        ${DOC_REPORT_SVG}
        <span>本次版本变更速览（${esc(rep.latestTag)} ➔ 预计 ${esc(targetVer)}：更新了什么 / 修复了什么 / 修改了什么）</span>
        ${unmerged.length > 0 ? `<span class="tag tag-wip">另有 ${unmerged.length} 个子工位分支待合入</span>` : `<span class="tag tag-done">全工位成果已齐备</span>`}
      </div>
      <div style="display:flex;gap:7px;flex-wrap:wrap;">
        <button type="button" class="mini-btn" id="btnInlineDownloadReportMd">下载报告 (.md)</button>
        <button type="button" class="mini-btn dispatch" id="btnInlineOpenReportModal">打开完整变更报告弹窗</button>
      </div>
    </div>
    <div class="digest-overview-grid">
      <div class="digest-col">
        <div class="digest-col-hdr">
          <span>本次更新了什么（新功能与优化）</span>
          <span class="count-chip tabular">${ml.updates.length}</span>
        </div>
        ${renderMiniRows(ml.updates, "当前主线暂无新功能提交")}
      </div>
      <div class="digest-col">
        <div class="digest-col-hdr">
          <span>本次修复了什么（Bug 与加固）</span>
          <span class="count-chip tabular">${ml.fixes.length}</span>
        </div>
        ${renderMiniRows(ml.fixes, "当前主线暂无已入库 Bug 修复（若在 fix/hotfix 请先合入）")}
      </div>
      <div class="digest-col">
        <div class="digest-col-hdr">
          <span>本次修改了哪些模块</span>
          <span class="mono tabular" style="font-size:12px;"><span style="color:var(--green);">+${ml.stats.additions || 0}</span> / <span style="color:var(--red);">-${ml.stats.deletions || 0}</span></span>
        </div>
        ${areasMiniHtml}
      </div>
    </div>
  </section>`;
}

async function openReleaseReportModal(defaultScope = "") {
  if (!state.releaseState) {
    const relData = await apiGet("/api/release/state");
    syncReleaseStateModel(relData);
  }
  const rep = state.releaseState && state.releaseState.releaseReport;
  if (defaultScope) {
    state.reportScope = defaultScope;
  } else if (rep && rep.mainline.stats.commitCount === 0 && (rep.unmergedBranches || []).length > 0) {
    state.reportScope = "combinedPreview";
  } else if (!state.reportScope) {
    state.reportScope = "mainline";
  }
  state.reportModalOpen = true;
  renderReleaseReportModal();
  document.getElementById("releaseReportModal").classList.add("open");
}

function closeReleaseReportModal() {
  state.reportModalOpen = false;
  document.getElementById("releaseReportModal").classList.remove("open");
}

function getActiveReportScopeObj() {
  const rel = state.releaseState;
  const rep = rel && rel.releaseReport;
  if (!rep) return null;
  return state.reportScope === "combinedPreview" ? rep.combinedPreview : rep.mainline;
}

function downloadReleaseReportMarkdown() {
  const rel = state.releaseState;
  const rep = rel && rel.releaseReport;
  const sc = getActiveReportScopeObj();
  if (!rep || !sc) return;
  const targetVer = state.selectedReleaseTag || rep.targetTag || "next";
  const suffix = state.reportScope === "combinedPreview" ? "-全工位预演" : "";
  const filename = `MailLite-${targetVer}-版本变更审查报告${suffix}.md`;
  const blob = new Blob([sc.markdown || ""], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出版本审查文档：${filename}`, false, 3500);
}

function renderReleaseReportModal() {
  const rel = state.releaseState;
  const rep = rel && rel.releaseReport;
  if (!rel || !rep) return;

  const isPreviewAll = state.reportScope === "combinedPreview";
  const sc = isPreviewAll ? rep.combinedPreview : rep.mainline;
  const st = sc.stats || {};
  const targetVer = state.selectedReleaseTag || rep.targetTag || rel.recommendedTag;
  const approved = Boolean(rel.reviewApproved);
  const unmerged = rep.unmergedBranches || [];

  const hdrEl = document.getElementById("repModalHdr");
  const bodyEl = document.getElementById("repModalBody");
  const ftrEl = document.getElementById("repModalFtr");

  hdrEl.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:6px;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span style="font-size:16px;font-weight:700;">MailLite ${esc(targetVer)} 本次版本变更与审查总览报告</span>
        <span class="tag ${approved ? "tag-done" : "tag-wip"}">${approved ? `审查已通过 (${rel.passedCount}/${rel.totalChecks}) · 可直接发布` : `审查进度 ${rel.passedCount}/${rel.totalChecks} 项`}</span>
      </div>
      <div style="font-size:12.5px;color:var(--text-sec);">
        对比基线：<code class="inline-code">${esc(rep.latestTag)}</code> ➔ <code class="inline-code">${esc(targetVer)}</code> · 主线 HEAD <code class="inline-code">#${esc(rel.source.shortHead)}</code> · 点击下方任意条目或文件可直接滑出代码 Diff 审阅
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      ${unmerged.length > 0 ? `
        <div class="scope-switch" title="切换仅看已合入主线 dev 的实发内容，或预演合并各子工位分支后的完整变更清单">
          <button type="button" class="scope-switch-btn ${!isPreviewAll ? "active" : ""}" data-rep-scope="mainline">主线已装车实发 (${rep.mainline.stats.commitCount})</button>
          <button type="button" class="scope-switch-btn ${isPreviewAll ? "active" : ""}" data-rep-scope="combinedPreview">含待合入工位全貌 (${rep.combinedPreview.stats.commitCount})</button>
        </div>
      ` : ""}
      <button type="button" class="action-btn" id="btnCloseReportTop">关闭 (Esc)</button>
    </div>
  `;

  const renderChangeRowsHtml = (list, emptyText, accentTagCls) => {
    if (!list || list.length === 0) {
      return `<div class="report-row" style="color:var(--text-muted);">${esc(emptyText)}</div>`;
    }
    return list.map(it => `
      <div class="report-row ${it.sha ? "clickable" : ""}" ${it.sha ? `data-rep-wt="${esc(it.wtName || "mailbox")}" data-rep-sha="${esc(it.sha)}" data-rep-title="${esc(it.rawSubject || it.title)}"` : ""}>
        <div style="display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
            <span class="tag ${accentTagCls}">${esc(it.scopeCn)}</span>
            <span class="tag ${it.branch === "dev" ? "tag-done" : "tag-wip"}">${esc(it.source)}</span>
            <strong style="font-size:13.5px;color:var(--text-main);">${fmtRich(it.title)}</strong>
          </div>
          ${it.detail ? `<div style="font-size:12px;color:var(--text-muted);">${esc(it.detail)}</div>` : ""}
        </div>
        ${it.shortSha ? `<span class="mono" style="color:var(--accent);flex-shrink:0;font-weight:600;">#${esc(it.shortSha)} · 看代码 ➔</span>` : ""}
      </div>
    `).join("");
  };

  const areasDetailHtml = (rep.committedAreas || []).length === 0
    ? `<div class="report-row" style="color:var(--text-muted);">当前主线 <code class="inline-code">dev</code> 相对 <code class="inline-code">${esc(rep.latestTag)}</code> 暂无已入库的文件差异。</div>`
    : (rep.committedAreas || []).map(ar => `
        <div class="report-row" style="flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;flex-wrap:wrap;gap:8px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <strong style="font-size:13.5px;">${esc(ar.areaName)}</strong>
              <span class="tag tag-scope">${ar.files.length} 个已入库文件</span>
            </div>
            <span class="mono tabular"><span style="color:var(--green);">+${ar.additions}</span> / <span style="color:var(--red);">-${ar.deletions}</span> 行</span>
          </div>
          <div class="dirty-chip-list" style="margin-top:0;">
            ${ar.files.map(f => `
              <span class="dirty-file-chip" data-rep-file-path="${esc(f.path)}" data-rep-file-desc="${esc(f.desc)}" data-rep-file-area="${esc(ar.areaName)}" title="${esc(f.desc)} — 点击查看具体修改代码">
                <span class="tag tag-done" style="padding:0 5px;font-size:10.5px;">${esc(f.status)}</span>
                <span>${esc(f.desc)}</span>
                <span class="mono" style="color:var(--text-muted);">${esc(f.path)}</span>
              </span>
            `).join("")}
          </div>
        </div>
      `).join("");

  const dirtyWarnHtml = (rep.dirtyFiles && rep.dirtyFiles.length > 0)
    ? `<div class="report-sec">
        <div class="report-sec-hdr">
          <span style="color:var(--amber);">附：主线当前尚未提交的本地改动（共 ${rep.dirtyFiles.length} 个文件 · 未提交前不会打入正式发版包）</span>
        </div>
        <div class="report-row">
          <div class="dirty-chip-list" style="margin-top:0;">
            ${rep.dirtyFiles.map(df => `
              <span class="dirty-file-chip" data-rep-dirty-path="${esc(df.path)}" title="${esc(df.areaName)} · ${esc(df.desc)} — 点击查看未保存代码对比">
                <span class="tag tag-wip" style="padding:0 5px;font-size:10.5px;">${esc(df.status)}</span>
                <span>${esc(df.areaName)}</span>
                <span class="mono" style="color:var(--text-muted);">${esc(df.path)}</span>
              </span>
            `).join("")}
          </div>
        </div>
      </div>`
    : "";

  const unmergedAlertHtml = (!isPreviewAll && unmerged.length > 0)
    ? `<div class="dep-notice" style="justify-content:space-between;flex-wrap:wrap;">
        <span>防漏提示：检测到 <strong>${unmerged.map(u => `${u.branch}(${u.aheadCount}提交)`).join("、")}</strong> 还在子工位尚未合入主线 <code class="inline-code">dev</code>。若本版需要带上这些修复或功能，请先合入主线再发版。</span>
        <button type="button" class="mini-btn dispatch" id="btnSwitchPreviewAllInBody">切换预演合并后的全貌</button>
      </div>`
    : "";

  bodyEl.innerHTML = `
    <div class="report-stat-grid tabular">
      <div class="report-stat-box">
        <span class="report-stat-val" style="color:var(--green);">${st.updateCount || 0} 项</span>
        <span class="report-stat-lbl">本次更新（新功能与优化）</span>
      </div>
      <div class="report-stat-box">
        <span class="report-stat-val" style="color:var(--amber);">${st.fixCount || 0} 项</span>
        <span class="report-stat-lbl">本次修复（Bug 与稳定性）</span>
      </div>
      <div class="report-stat-box">
        <span class="report-stat-val">${st.areaCount || 0} 个模块 / ${st.fileCount || 0} 文件</span>
        <span class="report-stat-lbl">主线已入库修改范围</span>
      </div>
      <div class="report-stat-box">
        <span class="report-stat-val mono"><span style="color:var(--green);">+${st.additions || 0}</span> / <span style="color:var(--red);">-${st.deletions || 0}</span></span>
        <span class="report-stat-lbl">净增删代码行数（共 ${st.commitCount || 0} 提交）</span>
      </div>
    </div>

    ${unmergedAlertHtml}

    <div class="report-sec">
      <div class="report-sec-hdr">
        <span>一、本次更新了什么（新功能与体验升级）</span>
        <span class="count-chip tabular">${(sc.updates || []).length}</span>
      </div>
      <div>${renderChangeRowsHtml(sc.updates, "本范围内没有新功能提交（纯修复或维护小版本）", "tag-scope")}</div>
    </div>

    <div class="report-sec">
      <div class="report-sec-hdr">
        <span>二、本次修复了什么（Bug 修复与问题清零）</span>
        <span class="count-chip tabular">${(sc.fixes || []).length}</span>
      </div>
      <div>${renderChangeRowsHtml(sc.fixes, isPreviewAll ? "本范围内暂无单独的 Bug 修复记录" : "当前主线 dev 暂无已入库 Bug 修复（若已在 fix/hotfix 修好，可点右上角「含待合入工位全貌」预览或先合入主线）", "tag-wip")}</div>
    </div>

    ${(sc.others && sc.others.length > 0) ? `
      <div class="report-sec">
        <div class="report-sec-hdr">
          <span>三、工程构建、文档与协同规范更新</span>
          <span class="count-chip tabular">${sc.others.length}</span>
        </div>
        <div>${renderChangeRowsHtml(sc.others, "", "tag-plan")}</div>
      </div>
    ` : ""}

    <div class="report-sec">
      <div class="report-sec-hdr">
        <span>${(sc.others && sc.others.length > 0) ? "四" : "三"}、本次修改了软件的哪些模块与文件（主线 ${esc(rep.latestTag)}..dev 已入库对比）</span>
        <span class="mono" style="font-size:12px;color:var(--text-muted);">点击任意文件芯片可对照查看修改代码</span>
      </div>
      <div>${areasDetailHtml}</div>
    </div>

    <div class="report-sec">
      <div class="report-sec-hdr">
        <span>${(sc.others && sc.others.length > 0) ? "五" : "四"}、OpenCodeReview 代码红线与缺陷审查结论（.opencodereview/rule.json）</span>
        <span class="mono" style="font-size:12px;color:var(--text-muted);">${rep.ocrReport ? `已审 ${rep.ocrReport.coverage?.reviewedFiles ?? 0}/${rep.ocrReport.coverage?.totalReviewable ?? 0} 文件` : "增量代码质量门禁"}</span>
      </div>
      <div style="padding:${rep.ocrReport ? "8px 12px" : "0"};">
        ${rep.ocrReport
          ? renderOcrReportBoxHtml(rep.ocrReport, false)
          : `<div class="report-row" style="align-items:center;">
              <span style="color:var(--text-sec);">当前尚未运行主线 <code class="inline-code">${esc(rep.latestTag)}..dev</code> 的 OpenCodeReview 自动化审查。</span>
              <button type="button" class="mini-btn dispatch" id="btnModalRunMainOcr" ${rel.reviewRun && rel.reviewRun.running ? "disabled" : ""}>${rel.reviewRun && rel.reviewRun.runningSuite === "ocr_review" ? "OCR 正在审查中…" : "立即运行 OpenCodeReview 审查"}</button>
            </div>`}
      </div>
    </div>

    ${dirtyWarnHtml}
  `;
  ftrEl.innerHTML = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="action-btn" id="btnCopyReportMd">复制 Markdown 报告文档</button>
      <button type="button" class="action-btn" id="btnDownloadReportMd">下载报告 (.md)</button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="action-btn" id="btnCloseReportFtr">继续留在审查页</button>
      <button type="button" class="${approved ? "btn-success" : "btn-primary"}" style="height:34px;padding:0 15px;" id="btnReportGoPublish">
        <span>${approved ? `核对无误 · 带入日志去发布 ${esc(targetVer)} ➔` : `带入双语日志草稿 · 前往发布界面 ➔`}</span>
      </button>
    </div>
  `;

  document.getElementById("btnCloseReportTop").addEventListener("click", closeReleaseReportModal);
  document.getElementById("btnCloseReportFtr").addEventListener("click", closeReleaseReportModal);

  hdrEl.querySelectorAll("[data-rep-scope]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.reportScope = btn.getAttribute("data-rep-scope");
      renderReleaseReportModal();
    });
  });

  const swAllBtn = document.getElementById("btnSwitchPreviewAllInBody");
  if (swAllBtn) {
    swAllBtn.addEventListener("click", () => {
      state.reportScope = "combinedPreview";
      renderReleaseReportModal();
    });
  }

  bodyEl.querySelectorAll("[data-rep-sha]").forEach(row => {
    row.addEventListener("click", () => {
      openCommitDrawer(
        row.getAttribute("data-rep-wt") || "mailbox",
        row.getAttribute("data-rep-sha"),
        row.getAttribute("data-rep-title") || "提交详情"
      );
    });
  });

  bodyEl.querySelectorAll("[data-rep-file-path]").forEach(chip => {
    chip.addEventListener("click", () => {
      openFileDrawer(
        {
          path: chip.getAttribute("data-rep-file-path"),
          desc: chip.getAttribute("data-rep-file-desc"),
          areaName: chip.getAttribute("data-rep-file-area"),
          source: "已提交入库",
          wtName: "mailbox",
        },
        `range:${rep.latestTag}..dev`
      );
    });
  });

  bodyEl.querySelectorAll("[data-rep-dirty-path]").forEach(chip => {
    chip.addEventListener("click", () => {
      const p = chip.getAttribute("data-rep-dirty-path");
      openFileDrawer({ path: p, desc: p, areaName: "主线未提交改动", source: "工作区未提交", wtName: "mailbox" }, "current");
    });
  });

  bindOcrFindingCardClicks(bodyEl);

  const modalOcrBtn = document.getElementById("btnModalRunMainOcr");
  if (modalOcrBtn) {
    modalOcrBtn.addEventListener("click", async () => {
      modalOcrBtn.disabled = true;
      modalOcrBtn.textContent = "启动中…";
      const res = await apiPost("/api/release/run-review", { suiteId: "ocr_review" });
      if (res.ok) {
        showToast("已在后台启动主线 OpenCodeReview 代码审查，完成后本报告将自动刷新！", false, 4000);
        await refreshReleaseStateOnly();
      } else {
        modalOcrBtn.disabled = false;
        modalOcrBtn.textContent = "立即运行 OpenCodeReview 审查";
        showToast(res.error || "无法启动 OCR 审查", false, 3800);
      }
    });
  }
  document.getElementById("btnCopyReportMd").addEventListener("click", async () => {
    await copyToClipboard(sc.markdown || "");
    showToast("已复制完整 Markdown 版本变更审查报告到剪贴板！", false, 3200);
  });

  document.getElementById("btnDownloadReportMd").addEventListener("click", () => {
    downloadReleaseReportMarkdown();
  });

  document.getElementById("btnReportGoPublish").addEventListener("click", () => {
    if (!state.changelogDraftText.trim() && rel.changelog && rel.changelog.draft) {
      state.changelogDraftText = rel.changelog.draft;
      state.changelogDirty = true;
    }
    closeReleaseReportModal();
    switchViewMode("publish");
  });
}

document.getElementById("releaseReportModal").addEventListener("click", e => {
  if (e.target && e.target.id === "releaseReportModal") {
    closeReleaseReportModal();
  }
});

refresh();

// 每 4 秒无感自动同步外部 Tern AI 会话运行状态与文件变更（正在输入、传图、看大图、编辑、查看报告弹窗或查看代码抽屉时自动避让）
setInterval(() => {
  if (document.hidden) return;
  if (state.editingLine !== null) return;
  if (state.uploadingCount > 0) return;
  if (state.reportModalOpen) return;
  if (document.getElementById("lightbox").classList.contains("open")) return;
  if (document.getElementById("codeDrawer").classList.contains("open")) return;
  const act = document.activeElement;
  if (act && ["INPUT", "TEXTAREA", "SELECT"].includes(act.tagName)) return;
  refresh();
}, 4000);
</script>
</body>
</html>
"""


class CockpitHandler(BaseHTTPRequestHandler):
    server_version = "MailLiteReleaseCockpit/3.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def _send_json(self, payload: Any, status: int = 200) -> None:
        if getattr(self, "command", "") == "POST":
            invalidate_fast_caches()
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _verify_loopback_host(self) -> bool:
        raw_host = (self.headers.get("Host") or "").strip().lower()
        if not raw_host:
            return False
        if raw_host.startswith("["):
            end_bracket = raw_host.find("]")
            if end_bracket == -1:
                return False
            hostname = raw_host[: end_bracket + 1]
        else:
            hostname = raw_host.split(":", 1)[0]
        return hostname in ("127.0.0.1", "localhost", "[::1]", "::1")

    def _verify_same_origin(self) -> bool:
        if not self._verify_loopback_host():
            return False
        if self.headers.get("X-Cockpit-Action") != "1":
            return False
        sec_site = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sec_site == "cross-site":
            return False
        origin = (self.headers.get("Origin") or "").strip().lower()
        if not origin or not (
            origin.startswith("http://127.0.0.1:")
            or origin.startswith("http://localhost:")
            or origin.startswith("http://[::1]:")
        ):
            return False
        return True

    def do_GET(self) -> None:
        if not self._verify_loopback_host():
            self._send_json({"error": "Forbidden (DNS rebinding guard)"}, status=403)
            return
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        if parsed.path in ("/", "/index.html"):
            raw = INDEX_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        if parsed.path == "/api/health":
            self._send_json({"ok": True, "service": "maillite-release-cockpit", "version": 3})
            return
        if parsed.path in ("/api/dashboard", "/api/overview"):
            mode = qs.get("mode", ["current"])[0]
            wt = qs.get("wt", ["all"])[0]
            self._send_json(build_dashboard_payload(mode, wt))
            return
        if parsed.path == "/api/commit":
            wt = qs.get("wt", ["mailbox"])[0]
            sha = qs.get("sha", [""])[0]
            self._send_json(get_commit_detail(wt, sha))
            return
        if parsed.path == "/api/file-diff":
            wt = qs.get("wt", ["mailbox"])[0]
            scope = qs.get("scope", ["current"])[0]
            fpath = qs.get("path", [""])[0]
            self._send_json(get_file_diff(wt, scope, fpath))
            return
        if parsed.path == "/api/release/state":
            self._send_json(build_release_gate_payload())
            return
        if parsed.path == "/api/github/status":
            force = qs.get("force", ["0"])[0] in ("1", "true", "yes")
            self._send_json(get_github_hub_snapshot(force=force))
            return
        if parsed.path.startswith("/api/media/"):
            fname = parsed.path[len("/api/media/") :]
            if not SAFE_IMG_NAME_RE.fullmatch(fname):
                self._send_json({"error": "Invalid media name"}, status=400)
                return
            img_path = MEDIA_DIR / fname
            if not img_path.is_file():
                self._send_json({"error": "Image not found"}, status=404)
                return
            ext = fname.rsplit(".", 1)[-1].lower()
            mime = {
                "png": "image/png",
                "jpg": "image/jpeg",
                "webp": "image/webp",
                "gif": "image/gif",
            }.get(ext, "application/octet-stream")
            raw = img_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Security-Policy", "default-src 'none'; img-src 'self'")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "public, max-age=86400, immutable")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self._send_json({"error": "Not Found"}, status=404)

    def do_POST(self) -> None:
        if not self._verify_same_origin():
            self._send_json({"error": "Forbidden (CSRF guard)"}, status=403)
            return
        length = int(self.headers.get("Content-Length", "0") or 0)
        max_len = (
            22 * 1024 * 1024
            if self.path == "/api/media/upload"
            else (256 * 1024 if self.path == "/api/release/save-changelog" else 64 * 1024)
        )
        if length < 0 or length > max_len:
            self._send_json({"error": "Invalid payload size"}, status=400)
            return
        raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
        body = json.loads(raw_body or "{}")

        if self.path == "/api/media/upload":
            self._send_json(save_uploaded_image(str(body.get("dataUrl", ""))))
            return
        if self.path == "/api/todo/toggle":
            self._send_json({"ok": toggle_todo_item(int(body.get("lineIndex", -1)))})
            return
        if self.path == "/api/todo/add":
            line_idx = add_todo_item(
                str(body.get("basket", "next")),
                str(body.get("text", "")),
                str(body.get("kind", "feat")),
                str(body.get("assignee", "")),
                str(body.get("sessionNote", "")),
                body.get("images") if isinstance(body.get("images"), list) else [],
            )
            self._send_json({"ok": line_idx >= 0, "lineIndex": line_idx})
            return
        if self.path == "/api/todo/update":
            ok = update_todo_item(
                int(body.get("lineIndex", -1)),
                str(body.get("text", "")),
                str(body.get("kind", "feat")),
                str(body.get("assignee", "")),
                str(body.get("sessionNote", "")),
                body.get("images") if isinstance(body.get("images"), list) else None,
            )
            self._send_json({"ok": ok})
            return
        if self.path == "/api/todo/delete":
            self._send_json(delete_todo_item(int(body.get("lineIndex", -1))))
            return
        if self.path == "/api/todo/clear-done":
            self._send_json(clear_completed_todos(str(body.get("kind", "all"))))
            return
        if self.path == "/api/todo/undo":
            self._send_json(undo_last_delete())
            return
        if self.path == "/api/todo/move":
            ok = move_todo_item(int(body.get("lineIndex", -1)), str(body.get("targetBasket", "inbox")))
            self._send_json({"ok": ok})
            return
        if self.path == "/api/todo/dispatch":
            self._send_json(
                dispatch_todo_to_ai(int(body.get("lineIndex", -1)), bool(body.get("focusNow", False)))
            )
            return
        if self.path == "/api/todo/focus-pane":
            self._send_json(focus_tern_pane(str(body.get("blockId", ""))))
            return
        if self.path == "/api/tern/mount":
            port = self.server.server_address[1] if hasattr(self.server, "server_address") else DEFAULT_PORT
            self._send_json(mount_cockpit_in_tern(str(body.get("mode", "beside")), int(port)))
            return
        if self.path == "/api/github/import-issue":
            self._send_json(
                import_github_issue_to_todo(
                    int(body.get("number", 0)),
                    str(body.get("title", "")),
                    str(body.get("url", "")),
                    str(body.get("kind", "fix")),
                    str(body.get("assignee", "")),
                    bool(body.get("dispatchNow", False)),
                )
            )
            return
        if self.path == "/api/github/close-issue":
            self._send_json(
                close_github_issue_remote(
                    int(body.get("number", 0)),
                    str(body.get("comment", "")),
                )
            )
            return
        if self.path == "/api/release/run-review":
            self._send_json(start_automated_review_run(str(body.get("suiteId", "all"))))
            return
        if self.path == "/api/release/dispatch-merge":
            self._send_json(
                dispatch_branch_merge_to_mainline(
                    str(body.get("branch", "")), bool(body.get("focusNow", True))
                )
            )
            return
        if self.path == "/api/release/run-branch-ocr":
            self._send_json(
                start_branch_ocr_run(
                    str(body.get("fromRef", "dev")), str(body.get("toRef", ""))
                )
            )
            return
        if self.path == "/api/release/dispatch-ocr-tern":
            self._send_json(
                dispatch_interactive_ocr_in_tern(
                    str(body.get("fromRef", "")),
                    str(body.get("toRef", "dev")),
                    bool(body.get("focusNow", True)),
                )
            )
            return
        if self.path == "/api/release/save-changelog":
            self._send_json(write_unreleased_changelog(str(body.get("content", ""))))
            return
        if self.path == "/api/release/publish":
            payload, code = start_publish_pipeline(
                str(body.get("targetVersion", "")), bool(body.get("confirmed", False))
            )
            self._send_json(payload, status=code)
            return
        if self.path == "/api/release/sync-formula":
            self._send_json(sync_homebrew_formula_action(str(body.get("tag", ""))))
            return
        self._send_json({"error": "Not Found"}, status=404)


class ThreadingHTTPServerV6(ThreadingHTTPServer):
    address_family = socket.AF_INET6


def check_cockpit_alive(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.4) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return bool(data.get("ok"))
    except Exception:
        return False


def stop_daemon() -> int:
    if not PID_FILE.exists():
        print("==> Release Cockpit 未在后台运行。")
        return 0
    try:
        pid = int(PID_FILE.read_text().strip())
        os.kill(pid, signal.SIGTERM)
        print(f"==> 已停止 Release Cockpit 后台进程 (PID {pid})。")
    except ProcessLookupError:
        print("==> Release Cockpit 历史进程已退出，已清理 PID 文件。")
    except Exception as exc:
        print(f"==> 停止进程时遇到异常: {exc}", file=sys.stderr)
    finally:
        PID_FILE.unlink(missing_ok=True)
    return 0


def start_daemon_if_needed(port: int, open_browser: bool) -> int:
    url = f"http://127.0.0.1:{port}"
    if check_cockpit_alive(port):
        print(f"==> [OK] MailLite 发版统筹看板已在线: {url}")
        if open_browser:
            webbrowser.open(url)
        return 0

    proc = subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve()), "--serve", "--port", str(port)],
        cwd=str(ROOT_DIR),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    PID_FILE.write_text(str(proc.pid), encoding="utf-8")
    for _ in range(25):
        if check_cockpit_alive(port):
            print(f"==> [OK] MailLite 发版统筹看板已启动 (PID {proc.pid}): {url}")
            if open_browser:
                webbrowser.open(url)
            return 0
        time.sleep(0.12)
    print(f"Error: 发版统筹看板未能在 3s 内就绪 (端口 {port})", file=sys.stderr)
    return 1


def main() -> int:
    standalone_pkg = ROOT_DIR.parent / "release-cockpit"
    standalone_preset = standalone_pkg / "presets" / "maillite.cockpit.json"
    if (standalone_pkg / "release_cockpit" / "cli.py").is_file() and standalone_preset.is_file():
        if PID_FILE.exists():
            stop_daemon()
        if str(standalone_pkg) not in sys.path:
            sys.path.insert(0, str(standalone_pkg))
        from release_cockpit.cli import main as standalone_main  # type: ignore

        forwarded = ["--repo", str(ROOT_DIR), "--config", str(standalone_preset), *sys.argv[1:]]
        return int(standalone_main(forwarded))

    parser = argparse.ArgumentParser(description="MailLite 新版本发版统筹看板")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"本地监听端口 (默认 {DEFAULT_PORT})")
    parser.add_argument("--serve", action="store_true", help="前台直接运行 HTTP 服务")
    parser.add_argument("--no-open", action="store_true", help="启动后台服务但不自动唤起浏览器")
    parser.add_argument("--tern", action="store_true", help="启动服务并在 Tern 中作为独立常驻标签页挂载打开")
    parser.add_argument("--tern-split", action="store_true", help="启动服务并在 Tern 当前终端右侧分屏侧栏挂载打开")
    parser.add_argument("--tern-pip", action="store_true", help="启动服务并在 Tern 右上角以画中画小窗挂载打开")
    parser.add_argument("--stop", action="store_true", help="停止后台运行的看板服务")
    args = parser.parse_args()

    if args.stop:
        return stop_daemon()

    if args.serve:
        ThreadingHTTPServer.allow_reuse_address = True
        server_v4 = ThreadingHTTPServer(("127.0.0.1", args.port), CockpitHandler)
        server_v6 = None
        try:
            ThreadingHTTPServerV6.allow_reuse_address = True
            server_v6 = ThreadingHTTPServerV6(("::1", args.port), CockpitHandler)
            threading.Thread(target=server_v6.serve_forever, daemon=True).start()
        except Exception:
            server_v6 = None
        def _warmup_caches_on_boot() -> None:
            try:
                list_maillite_conversations()
                build_dashboard_payload("current", "all")
                build_release_gate_payload()
            except Exception:
                pass

        threading.Thread(target=_warmup_caches_on_boot, daemon=True).start()
        try:
            server_v4.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server_v4.server_close()
            if server_v6 is not None:
                server_v6.server_close()
        return 0

    tern_mode = ""
    if args.tern_split:
        tern_mode = "beside"
    elif args.tern_pip:
        tern_mode = "pip"
    elif args.tern:
        tern_mode = "tab"

    rc = start_daemon_if_needed(args.port, open_browser=(not args.no_open and not tern_mode))
    if rc == 0 and tern_mode:
        res = mount_cockpit_in_tern(tern_mode, args.port)
        if res.get("ok"):
            print(f"==> [OK] {res.get('message')}")
        else:
            print(f"Error: {res.get('error')}", file=sys.stderr)
            return 1
    return rc

if __name__ == "__main__":
    raise SystemExit(main())
