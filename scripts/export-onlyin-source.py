#!/usr/bin/env python3
"""
导出 MailLite OnlyIn 纯收件源码审计快照（零脆弱前端字符串硬替换，永不随 UI 重构断裂）。

工作机制：
1. 自动扫描仓库全部 Go 源码，凡首行 build constraint 要求 `!lite` 的外联/发信/自更新实现文件一律物理剔除，不进入归档。
2. 对导出的源码包自动执行零外联符号静态扫描（确保全部非测试 .go 文件不含 net/smtp、translate.google、api.telegram.org、api.day.app）。
3. 将导出包内的默认版本锚点同步为目标 OnlyIn 版本（如 v1.4.0），并将 Makefile 默认 `build` 目标切换为 `build-lite`，使审计者解压后直接 `make build` 即可编译纯收件单文件。
"""

from __future__ import annotations

import argparse
import os
import pathlib
import re
import shutil
import sys

EXCLUDED_TOP_ENTRIES = {
    ".cockpit.json",
    ".cloud_access_pin",
    ".DS_Store",
    "AGENTS.md",
    "ANTI_HANDCRAFT.md",
    "TODO.md",
}

EXCLUDED_PREFIXES = (
    ".git/",
    ".agents/",
    ".opencodereview/",
    ".worker-logs/",
    ".worktrees/",
    "bin/",
    "dist/",
    "desktop/dist/",
    "extension/dist/",
    "internal/server/dist/",
    "internal/server/dist_lite/",
    "web/node_modules/",
    "scripts/__pycache__/",
    "private_allhub/",
    "private_cockpit_media/",
)

FORBIDDEN_GO_OUTBOUND_RE = re.compile(
    r"(net/smtp|translate\.google|api\.telegram\.org|api\.day\.app)"
)


def is_full_only_go_file(go_text: str) -> bool:
    for line in go_text.splitlines()[:5]:
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("//go:build"):
            return "!lite" in stripped
        if stripped.startswith("package "):
            break
    return False


def should_skip_path(rel_posix: str) -> bool:
    if rel_posix in EXCLUDED_TOP_ENTRIES or pathlib.PurePosixPath(rel_posix).name == ".DS_Store":
        return True
    for prefix in EXCLUDED_PREFIXES:
        clean_p = prefix.rstrip("/")
        if rel_posix == clean_p or rel_posix.startswith(prefix):
            return True
    return False


def normalize_semver(raw: str) -> str:
    s = raw.strip()
    if s.lower().startswith("onlyin-"):
        s = s[len("onlyin-") :]
    return s if s.startswith("v") else f"v{s}"


def export_snapshot(src_root: pathlib.Path, dst_root: pathlib.Path, version_raw: str) -> None:
    semver = normalize_semver(version_raw)
    ver_plain = semver.lstrip("v")

    if dst_root.exists():
        raise RuntimeError(f"Target snapshot directory already exists: {dst_root}")
    dst_root.mkdir(parents=True, exist_ok=True)

    copied = 0
    stripped_go = 0

    for root, dirs, files in os.walk(src_root):
        rel_dir = pathlib.Path(root).relative_to(src_root)
        rel_dir_posix = "" if str(rel_dir) == "." else rel_dir.as_posix()

        dirs[:] = [
            d
            for d in dirs
            if not should_skip_path(f"{rel_dir_posix}/{d}" if rel_dir_posix else d)
        ]

        for fname in files:
            rel_posix = f"{rel_dir_posix}/{fname}" if rel_dir_posix else fname
            if should_skip_path(rel_posix):
                continue
            src_file = src_root / rel_posix
            if src_file.suffix == ".go":
                txt = src_file.read_text(encoding="utf-8")
                if is_full_only_go_file(txt):
                    stripped_go += 1
                    continue

            dst_file = dst_root / rel_posix
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dst_file)
            copied += 1

    # Ensure embed directories have .gitkeep for clean offline builds
    for keep_rel in ("internal/server/dist/.gitkeep", "internal/server/dist_lite/.gitkeep"):
        kp = dst_root / keep_rel
        kp.parent.mkdir(parents=True, exist_ok=True)
        kp.write_text("", encoding="utf-8")

    # Stamp target version anchors & default Makefile target to build-lite
    for go_rel in ("cmd/mailbox-hub/main.go", "desktop/main.go"):
        gp = dst_root / go_rel
        if gp.is_file():
            gp.write_text(
                re.sub(
                    r'^var version = "v[^"]*"$',
                    f'var version = "{semver}"',
                    gp.read_text(encoding="utf-8"),
                    count=1,
                    flags=re.MULTILINE,
                ),
                encoding="utf-8",
            )

    cfg_p = dst_root / "internal/config/config.go"
    if cfg_p.is_file():
        cfg_p.write_text(
            re.sub(
                r'^var Version = "v[^"]*"$',
                f'var Version = "{semver}"',
                cfg_p.read_text(encoding="utf-8"),
                count=1,
                flags=re.MULTILINE,
            ),
            encoding="utf-8",
        )

    mk_p = dst_root / "Makefile"
    if mk_p.is_file():
        mk_txt = mk_p.read_text(encoding="utf-8")
        mk_txt = re.sub(
            r"^VERSION\s*\?=\s*v\S+$",
            f"VERSION     ?= {semver}",
            mk_txt,
            count=1,
            flags=re.MULTILINE,
        )
        mk_txt = re.sub(
            r"^build:\s*build-full$",
            "build: build-lite",
            mk_txt,
            count=1,
            flags=re.MULTILINE,
        )
        mk_p.write_text(mk_txt, encoding="utf-8")

    for npm_rel, count in (("web/package.json", 1), ("web/package-lock.json", 2)):
        pkg_p = dst_root / npm_rel
        if pkg_p.is_file():
            pkg_p.write_text(
                re.sub(
                    r'("version":\s*)"[^"]+"',
                    rf'\1"{ver_plain}"',
                    pkg_p.read_text(encoding="utf-8"),
                    count=count,
                ),
                encoding="utf-8",
            )

    # Audit every remaining non-test Go file for zero outbound module references
    for go_file in dst_root.rglob("*.go"):
        if go_file.name.endswith("_test.go"):
            continue
        txt = go_file.read_text(encoding="utf-8")
        m = FORBIDDEN_GO_OUTBOUND_RE.search(txt)
        if m:
            rel = go_file.relative_to(dst_root)
            raise RuntimeError(
                f"Purity audit failed: {rel} still contains outbound symbol '{m.group(0)}'"
            )

    print(
        f"[OK] Exported OnlyIn source snapshot ({semver}) to {dst_root}: "
        f"{copied} files kept, {stripped_go} Full-only Go files stripped."
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Export stripped MailLite OnlyIn source snapshot")
    parser.add_argument(
        "--src",
        default=str(pathlib.Path(__file__).resolve().parent.parent),
        help="Source repository root",
    )
    parser.add_argument("--dst", required=True, help="Output snapshot directory (must not exist)")
    parser.add_argument("--version", required=True, help="Target OnlyIn version (e.g. v1.4.0 or onlyin-v1.4.0)")
    args = parser.parse_args()
    export_snapshot(
        pathlib.Path(args.src).resolve(),
        pathlib.Path(args.dst).resolve(),
        args.version,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
