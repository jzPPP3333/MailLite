#!/usr/bin/env python3
"""
MailLite 更新日志碎片管理、Git 血统审计与双语拼装工具（零外部依赖，仅需 Python 3 标准库 + git）。

核心能力：
1. audit    : 扫描 base..head 提交，结合 git blame 识别「影响已发布版本的修复 (RELEASED_FIX)」
              与「本版未发布新功能的自测/审阅返工 (UNRELEASED_FIX)」，并与 .changelog/*.yml 碎片
              执行三项交叉拦截（防漏加、防伪 Fixed、防伪 Added），输出四栏对照表。
2. new      : 按标准 schema 快速创建一条 .changelog/YYYYMMDD-<slug>.yml 碎片。
3. assemble : 按 origin 四枚举将 .changelog/*.yml 拼装到 CHANGELOG.md 的 ## [Unreleased] 区块，
              自动跳过 bugfix_unreleased；支持 --dry-run 与 --consume（消费碎片移入回收站）。
4. consume  : 在 bump-version.sh 正式盖章版本后，将已拼装的碎片移入系统回收站（或指定目录）清空。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import pathlib
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field


VALID_ORIGINS = (
    "new_feature",
    "enhancement",
    "bugfix_released",
    "bugfix_unreleased",
)

HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
TRAILER_SKIP_RE = re.compile(
    r"^(?:Changelog:\s*(?:none|skip|internal)|Fixes-Unreleased:\s*\S+)",
    re.IGNORECASE | re.MULTILINE,
)
INTERNAL_PREFIX_RE = re.compile(
    r"^(?:chore|docs|test|ci|build|style|refactor)(?:\([^)]+\))?:"
)
INTERNAL_FIX_SCOPE_RE = re.compile(
    r"^(?:fix|perf)\((?:ci|docs|doc|workflow|workflows|test|tests|build|release|chore|formula)\):",
    re.IGNORECASE,
)
ONLYIN_TRACK_SCOPE_RE = re.compile(
    r"^(?:feat|fix|perf|sec|security)\((?:onlyin|lite|extension)(?:[,/][^)]*)?\):",
    re.IGNORECASE,
)
FIX_PREFIX_RE = re.compile(r"^(?:fix|sec|security)(?:\([^)]+\))?:")
FEAT_PREFIX_RE = re.compile(r"^(?:feat|perf)(?:\([^)]+\))?:")
BUG_TRIGGER_HINT_RE = re.compile(
    r"(\[bug\]|\bbug\b|\bfix(?:ed|es|ing)?\b|无法|不能|没办法|报错|崩溃|失效|修复|闪烁|卡顿|坍缩|越界|漏|错位|异常|竞态|死锁)",
    re.IGNORECASE,
)
TEST_FILE_RE = re.compile(
    r"(^|/)(tests?|__tests__)/|_test\.go$|\.(?:test|spec)\.[jt]sx?$",
    re.IGNORECASE,
)
HEX40_RE = re.compile(r"^[0-9a-f]{40}$")
SLUG_SAFE_RE = re.compile(r"[^a-z0-9-]+")


@dataclass
class CommitAudit:
    sha: str
    short_sha: str
    subject: str
    body: str
    kind: str  # FEAT | RELEASED_FIX | UNRELEASED_FIX | MIXED_FIX | OTHER | SKIPPED
    reason: str
    released_files: list[str] = field(default_factory=list)
    unreleased_files: list[str] = field(default_factory=list)
    from_fix_merge: bool = False


@dataclass
class Fragment:
    path: pathlib.Path
    filename: str
    origin: str
    trigger: str
    commits: list[str]
    zh: str
    en: str
    allow_bug_upgrade: bool = False
    raw: str = ""
    parse_errors: list[str] = field(default_factory=list)


def run_git(args: list[str], cwd: pathlib.Path, check: bool = True) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout


def get_latest_tag(cwd: pathlib.Path) -> str:
    out = run_git(["tag", "--list", "v*", "--sort=-version:refname"], cwd).strip()
    if not out:
        raise RuntimeError("未找到任何 v* 版本标签，请显式传入 --base")
    return out.splitlines()[0]


def get_unreleased_commits(cwd: pathlib.Path, base: str, head: str) -> set[str]:
    out = run_git(["rev-list", f"{base}..{head}"], cwd).strip()
    return set(out.splitlines()) if out else set()


def get_fix_branch_merged_commits(cwd: pathlib.Path, base: str, head: str) -> set[str]:
    """找出在 base..head 中通过 merge(fix) / fix/* 合并进主线的提交 SHA 集合。"""
    fix_shas: set[str] = set()
    raw = run_git(
        ["log", "--merges", "--format=%H%x1f%P%x1f%s", f"{base}..{head}"],
        cwd,
        check=False,
    )
    for line in raw.splitlines():
        parts = line.split("\x1f")
        if len(parts) < 3:
            continue
        _msha, parents_str, subj = parts[0], parts[1], parts[2]
        if not re.search(r"merge\(fix\)|fix/|hotfix", subj, re.IGNORECASE):
            continue
        parents = parents_str.split()
        if len(parents) >= 2:
            sub = run_git(
                ["rev-list", f"{parents[0]}..{parents[1]}"],
                cwd,
                check=False,
            )
            for s in sub.splitlines():
                if s.strip():
                    fix_shas.add(s.strip())
    return fix_shas


def file_exists_at(cwd: pathlib.Path, rev: str, path: str) -> bool:
    proc = subprocess.run(
        ["git", "cat-file", "-e", f"{rev}:{path}"],
        cwd=str(cwd),
        capture_output=True,
    )
    return proc.returncode == 0


def parse_modified_old_ranges(diff_text: str) -> dict[str, list[tuple[int, int]]]:
    """解析 diff -U0 输出，返回每个文件在父提交 (sha^) 中被修改/删除或插入邻接的行号区间。"""
    file_ranges: dict[str, list[tuple[int, int]]] = {}
    current_file: str | None = None
    old_file: str | None = None

    for line in diff_text.splitlines():
        if line.startswith("--- a/"):
            old_file = line[6:]
        elif line.startswith("--- /dev/null"):
            old_file = None
        elif line.startswith("+++ b/"):
            current_file = line[6:]
            file_ranges.setdefault(current_file, [])
        elif line.startswith("+++ /dev/null"):
            # 删除文件：归属到被删的旧文件路径
            current_file = old_file
            if current_file:
                file_ranges.setdefault(current_file, [])
        elif current_file and line.startswith("@@ "):
            m = HUNK_HEADER_RE.match(line)
            if not m:
                continue
            old_start = int(m.group(1))
            old_count = int(m.group(2)) if m.group(2) is not None else 1
            if old_count > 0:
                file_ranges[current_file].append((old_start, old_start + old_count - 1))
            elif old_start > 0:
                # 纯新增行：采样插入点上下文 1 行判断插入到旧代码还是本版新代码
                file_ranges[current_file].append((old_start, old_start))
    return file_ranges


def blame_line_origins(
    cwd: pathlib.Path, parent_rev: str, path: str, ranges: list[tuple[int, int]]
) -> set[str]:
    origins: set[str] = set()
    for start, end in ranges:
        if start <= 0 or end < start:
            continue
        out = run_git(
            ["blame", "--porcelain", f"-L{start},{end}", parent_rev, "--", path],
            cwd,
            check=False,
        )
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 3 and HEX40_RE.match(parts[0]):
                origins.add(parts[0])
    return origins


def classify_fix_commit(
    cwd: pathlib.Path,
    sha: str,
    short_sha: str,
    subject: str,
    body: str,
    base: str,
    unreleased_set: set[str],
    from_fix_merge: bool,
) -> CommitAudit:
    parent_check = subprocess.run(
        ["git", "rev-parse", "--verify", f"{sha}^"],
        cwd=str(cwd),
        capture_output=True,
    )
    if parent_check.returncode != 0:
        return CommitAudit(
            sha, short_sha, subject, body, "RELEASED_FIX", "无父提交（根提交），按已发布修复处理", from_fix_merge=from_fix_merge
        )

    parent = f"{sha}^"
    diff_text = run_git(["diff", "-U0", parent, sha], cwd)
    all_ranges = parse_modified_old_ranges(diff_text)

    if not all_ranges:
        return CommitAudit(
            sha, short_sha, subject, body, "OTHER", "无文本代码行变更（可能为二进制/权限调整）", from_fix_merge=from_fix_merge
        )

    # 优先用业务代码文件判定血统，避免新增的回归单测文件把老 Bug 修复误判为混合修复
    non_test_ranges = {p: r for p, r in all_ranges.items() if not TEST_FILE_RE.search(p)}
    target_ranges = non_test_ranges if non_test_ranges else all_ranges

    released_files: list[str] = []
    unreleased_files: list[str] = []

    for path, ranges in target_ranges.items():
        if not file_exists_at(cwd, base, path):
            unreleased_files.append(path)
            continue
        if not file_exists_at(cwd, parent, path):
            unreleased_files.append(path)
            continue
        origins = blame_line_origins(cwd, parent, path, ranges)
        if not origins:
            released_files.append(path)
            continue
        if any(origin not in unreleased_set for origin in origins):
            released_files.append(path)
        else:
            unreleased_files.append(path)

    if released_files and not unreleased_files:
        return CommitAudit(
            sha=sha,
            short_sha=short_sha,
            subject=subject,
            body=body,
            kind="RELEASED_FIX",
            reason="修改代码行触及已发布基线，属于老版本 Bug 修复，应记入 Fixed",
            released_files=released_files,
            from_fix_merge=from_fix_merge,
        )
    if unreleased_files and not released_files:
        return CommitAudit(
            sha=sha,
            short_sha=short_sha,
            subject=subject,
            body=body,
            kind="UNRELEASED_FIX",
            reason="修改的业务文件/行均引入于本版未发布区间，属新功能自测修复，不应写入 Fixed",
            unreleased_files=unreleased_files,
            from_fix_merge=from_fix_merge,
        )
    return CommitAudit(
        sha=sha,
        short_sha=short_sha,
        subject=subject,
        body=body,
        kind="MIXED_FIX",
        reason=(
            f"混合修复：{len(released_files)} 个业务文件触及已发布基线，"
            f"{len(unreleased_files)} 个仅触及本版新代码，建议拆核"
        ),
        released_files=released_files,
        unreleased_files=unreleased_files,
        from_fix_merge=from_fix_merge,
    )


def unquote_yaml_scalar(val: str) -> str:
    val = val.strip()
    if len(val) >= 2 and val[0] == '"' and val[-1] == '"':
        inner = val[1:-1]
        inner = inner.replace('\\"', '"').replace("\\\\", "\\")
        return inner
    if len(val) >= 2 and val[0] == "'" and val[-1] == "'":
        return val[1:-1].replace("''", "'")
    return val


def parse_fragment_file(path: pathlib.Path) -> Fragment:
    """零依赖轻量 YAML 碎片解析器，支持标量、引号字符串、行内数组与 `- item` 列表。"""
    raw = path.read_text(encoding="utf-8")
    data: dict[str, object] = {
        "origin": "",
        "trigger": "",
        "commits": [],
        "zh": "",
        "en": "",
        "allow_bug_upgrade": False,
    }
    errors: list[str] = []
    current_list_key: str | None = None

    for lineno, line in enumerate(raw.splitlines(), start=1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        if current_list_key and stripped.startswith("- "):
            item = unquote_yaml_scalar(stripped[2:].split("#", 1)[0].strip())
            if item:
                assert isinstance(data[current_list_key], list)
                data[current_list_key].append(item)
            continue

        if ":" not in stripped:
            errors.append(f"第 {lineno} 行无法解析: {stripped}")
            continue

        key, rest = stripped.split(":", 1)
        key = key.strip()
        val = rest.strip()
        current_list_key = None

        if key == "commits":
            if not val:
                current_list_key = "commits"
            elif val.startswith("[") and val.endswith("]"):
                inner = val[1:-1].strip()
                items = [unquote_yaml_scalar(x) for x in inner.split(",") if x.strip()]
                data["commits"] = [x for x in items if x]
            else:
                # 允许单值简写
                data["commits"] = [unquote_yaml_scalar(val)]
        elif key == "allow_bug_upgrade":
            data["allow_bug_upgrade"] = val.lower() in ("true", "yes", "1")
        elif key in ("origin", "trigger", "zh", "en"):
            # 去掉未加引号时的行尾注释
            if val and val[0] not in ('"', "'") and " #" in val:
                val = val.split(" #", 1)[0].strip()
            data[key] = unquote_yaml_scalar(val)

    origin = str(data["origin"])
    trigger = str(data["trigger"])
    commits = [str(c).strip() for c in data["commits"] if str(c).strip()]  # type: ignore[union-attr]
    zh = str(data["zh"])
    en = str(data["en"])
    allow_bug_upgrade = bool(data["allow_bug_upgrade"])

    if origin not in VALID_ORIGINS:
        errors.append(f"origin='{origin}' 非法，必须为 {', '.join(VALID_ORIGINS)}")
    if not trigger:
        errors.append("缺少必填字段 trigger（原始需求或 Bug 触发原因）")
    if origin in ("new_feature", "enhancement", "bugfix_released"):
        if not zh:
            errors.append("缺少面向用户的中文说明 zh")
        if not en:
            errors.append("缺少面向用户的英文说明 en")

    return Fragment(
        path=path,
        filename=path.name,
        origin=origin,
        trigger=trigger,
        commits=commits,
        zh=zh,
        en=en,
        allow_bug_upgrade=allow_bug_upgrade,
        raw=raw,
        parse_errors=errors,
    )


def load_fragments(fragment_dir: pathlib.Path) -> list[Fragment]:
    if not fragment_dir.is_dir():
        return []
    out: list[Fragment] = []
    for path in sorted(list(fragment_dir.glob("*.yml")) + list(fragment_dir.glob("*.yaml"))):
        if path.name.startswith("_"):
            continue
        out.append(parse_fragment_file(path))
    return out


def commit_matches_ref(commit_sha: str, commit_short: str, ref: str) -> bool:
    r = ref.strip().lower()
    if not r:
        return False
    return commit_sha.lower().startswith(r) or r.startswith(commit_short.lower())


def audit_range(cwd: pathlib.Path, base: str, head: str) -> list[CommitAudit]:
    unreleased_set = get_unreleased_commits(cwd, base, head)
    fix_merged_set = get_fix_branch_merged_commits(cwd, base, head)
    raw = run_git(
        ["log", "--no-merges", "--format=%H%x1f%h%x1f%s%x1f%b%x1e", f"{base}..{head}"],
        cwd,
    )
    results: list[CommitAudit] = []

    for rec in raw.split("\x1e"):
        rec = rec.strip("\r\n")
        if not rec:
            continue
        parts = rec.split("\x1f")
        if len(parts) < 4:
            continue
        sha, short_sha, subject, body = parts[0], parts[1], parts[2], parts[3]
        from_fix = sha in fix_merged_set

        if TRAILER_SKIP_RE.search(body):
            results.append(
                CommitAudit(sha, short_sha, subject, body, "SKIPPED", "已显式声明跳过日志（Changelog: none / Fixes-Unreleased）", from_fix_merge=from_fix)
            )
            continue
        if INTERNAL_PREFIX_RE.match(subject) or INTERNAL_FIX_SCOPE_RE.match(subject):
            results.append(
                CommitAudit(sha, short_sha, subject, body, "SKIPPED", "工程/CI/文档/样式/内部重构提交", from_fix_merge=from_fix)
            )
            continue
        if ONLYIN_TRACK_SCOPE_RE.match(subject):
            results.append(
                CommitAudit(sha, short_sha, subject, body, "SKIPPED", "OnlyIn 专属轨道提交（归属 CHANGELOG.onlyin.md，不计入 MailLite Full 更新日志）", from_fix_merge=from_fix)
            )
            continue
        if FIX_PREFIX_RE.match(subject):
            results.append(
                classify_fix_commit(cwd, sha, short_sha, subject, body, base, unreleased_set, from_fix)
            )
            continue
        if FEAT_PREFIX_RE.match(subject):
            results.append(
                CommitAudit(sha, short_sha, subject, body, "FEAT", "新功能或性能优化提交", from_fix_merge=from_fix)
            )
            continue
        results.append(
            CommitAudit(sha, short_sha, subject, body, "OTHER", "非标准前缀提交，请确认是否包含用户可见改动", from_fix_merge=from_fix)
        )

    return results


def evaluate_audit(
    audits: list[CommitAudit], fragments: list[Fragment]
) -> dict[str, object]:
    """执行四栏分拣与三项交叉冲突拦截，返回结构化审计结果。"""
    added_frags = [f for f in fragments if f.origin in ("new_feature", "enhancement")]
    fixed_frags = [f for f in fragments if f.origin == "bugfix_released"]
    excluded_frags = [f for f in fragments if f.origin == "bugfix_unreleased"]

    fragment_errors: list[str] = []
    for f in fragments:
        for err in f.parse_errors:
            fragment_errors.append(f"{f.filename}: {err}")

    # 匹配碎片与提交
    covered_shas: set[str] = set()
    for f in fragments:
        for a in audits:
            if any(commit_matches_ref(a.sha, a.short_sha, ref) for ref in f.commits):
                covered_shas.add(a.sha)

    # 交叉拦截 1（防伪 Fixed）：bugfix_released 碎片关联的提交全部都是 UNRELEASED_FIX
    false_fixed_alerts: list[str] = []
    for f in fixed_frags:
        linked = [
            a for a in audits
            if any(commit_matches_ref(a.sha, a.short_sha, ref) for ref in f.commits)
        ]
        if linked and all(a.kind == "UNRELEASED_FIX" for a in linked):
            shas = ", ".join(a.short_sha for a in linked)
            false_fixed_alerts.append(
                f"{f.filename}: 标为 bugfix_released，但关联提交 ({shas}) 经 git blame 判定均属本版未发布新功能返工 -> 应改为 origin: bugfix_unreleased"
            )

    # 交叉拦截 2（防伪 Added）：new_feature / enhancement 碎片疑似包装了 Bug 修复
    false_added_alerts: list[str] = []
    for f in added_frags:
        if f.allow_bug_upgrade:
            continue
        linked = [
            a for a in audits
            if any(commit_matches_ref(a.sha, a.short_sha, ref) for ref in f.commits)
        ]
        reasons: list[str] = []
        m_trig = BUG_TRIGGER_HINT_RE.search(f.trigger)
        if m_trig:
            reasons.append(f"trigger 含缺陷关键词「{m_trig.group(0)}」")
        if any(a.from_fix_merge for a in linked):
            reasons.append("关联提交来自 fix/hotfix 合并分支")
        if any(FIX_PREFIX_RE.match(a.subject) for a in linked):
            reasons.append("关联提交前缀为 fix/security")
        if reasons:
            false_added_alerts.append(
                f"{f.filename}: 标为 {f.origin}，但{'且'.join(reasons)} -> 疑似将 Bug 修复写成新增功能（若确为新增可改写 trigger 或加 allow_bug_upgrade: true）"
            )

    # 交叉拦截 3（防漏加）：未在碎片中销账的用户可见提交
    uncovered_commits: list[CommitAudit] = []
    unreleased_auto_excluded: list[CommitAudit] = []
    for a in audits:
        if a.kind == "SKIPPED":
            continue
        if a.sha in covered_shas:
            continue
        if a.kind == "UNRELEASED_FIX":
            unreleased_auto_excluded.append(a)
        else:
            uncovered_commits.append(a)

    # 额外提示：没有碎片时，标出疑似来自 fix 合并但写成 feat 的提交
    commit_drift_warnings: list[str] = []
    for a in audits:
        if a.kind == "FEAT" and a.from_fix_merge:
            commit_drift_warnings.append(
                f"{a.short_sha} ({a.subject}): 前缀为 feat 但合入自 fix 分支，请确认是否应归入「问题修复」"
            )

    return {
        "added_frags": added_frags,
        "fixed_frags": fixed_frags,
        "excluded_frags": excluded_frags,
        "unreleased_auto_excluded": unreleased_auto_excluded,
        "uncovered_commits": uncovered_commits,
        "fragment_errors": fragment_errors,
        "false_fixed_alerts": false_fixed_alerts,
        "false_added_alerts": false_added_alerts,
        "commit_drift_warnings": commit_drift_warnings,
    }


def render_four_column_report(
    base: str,
    head: str,
    audits: list[CommitAudit],
    fragments: list[Fragment],
    ev: dict[str, object],
) -> str:
    lines: list[str] = []
    lines.append(f"=== MailLite 更新日志四栏审计表 ({base}..{head}) ===")
    lines.append(
        f"区间非合并提交: {len(audits)} 条 | 有效碎片: {len(fragments)} 份"
    )

    added_frags: list[Fragment] = ev["added_frags"]  # type: ignore[assignment]
    fixed_frags: list[Fragment] = ev["fixed_frags"]  # type: ignore[assignment]
    excluded_frags: list[Fragment] = ev["excluded_frags"]  # type: ignore[assignment]
    unreleased_auto: list[CommitAudit] = ev["unreleased_auto_excluded"]  # type: ignore[assignment]
    uncovered: list[CommitAudit] = ev["uncovered_commits"]  # type: ignore[assignment]

    lines.append(f"\n[1. 将写入 · 新增与改进 ({len(added_frags)})]")
    if added_frags:
        for f in added_frags:
            shas = ",".join(f.commits) if f.commits else "-"
            lines.append(f"  - [{f.origin}] {f.filename} (commits: {shas})")
            lines.append(f"      触发原由: {f.trigger}")
            lines.append(f"      中文条目: {f.zh}")
    else:
        lines.append("  (无碎片)")

    lines.append(f"\n[2. 将写入 · 问题修复 ({len(fixed_frags)})]")
    if fixed_frags:
        for f in fixed_frags:
            shas = ",".join(f.commits) if f.commits else "-"
            lines.append(f"  - [{f.origin}] {f.filename} (commits: {shas})")
            lines.append(f"      触发原由: {f.trigger}")
            lines.append(f"      中文条目: {f.zh}")
    else:
        lines.append("  (无碎片)")

    total_excluded = len(excluded_frags) + len(unreleased_auto)
    lines.append(f"\n[3. 已自动排除 · 本版未发布新功能自测/审阅修复 ({total_excluded})]")
    if total_excluded:
        for f in excluded_frags:
            shas = ",".join(f.commits) if f.commits else "-"
            lines.append(f"  - [碎片排除] {f.filename} (commits: {shas}) | {f.trigger}")
        for a in unreleased_auto:
            lines.append(f"  - [blame 自动排除] {a.short_sha} {a.subject}")
            lines.append(f"      判定: {a.reason}")
    else:
        lines.append("  (0 条)")

    lines.append(f"\n[4. 未归类提交 · 需建碎片或加 Changelog: none ({len(uncovered)})]")
    if uncovered:
        for a in uncovered:
            lines.append(f"  - [{a.kind}] {a.short_sha} {a.subject}")
            lines.append(f"      说明: {a.reason}")
            if a.kind == "MIXED_FIX":
                lines.append(f"      触及已发布文件: {', '.join(a.released_files[:5])}")
                lines.append(f"      仅本版新代码文件: {', '.join(a.unreleased_files[:5])}")
    else:
        lines.append("  (0 条，覆盖完整)")

    # 交叉拦截汇总
    frag_errs: list[str] = ev["fragment_errors"]  # type: ignore[assignment]
    false_fixed: list[str] = ev["false_fixed_alerts"]  # type: ignore[assignment]
    false_added: list[str] = ev["false_added_alerts"]  # type: ignore[assignment]
    drift_warns: list[str] = ev["commit_drift_warnings"]  # type: ignore[assignment]

    if frag_errs or false_fixed or false_added or drift_warns:
        lines.append("\n[交叉拦截与风险预警]")
        for e in frag_errs:
            lines.append(f"  [格式错误] {e}")
        for e in false_fixed:
            lines.append(f"  [防伪 Fixed 拦截] {e}")
        for e in false_added:
            lines.append(f"  [防伪 Added 拦截] {e}")
        for w in drift_warns:
            lines.append(f"  [前缀漂移提醒] {w}")
    else:
        lines.append("\n[交叉拦截与风险预警] 通过，无冲突。")

    return "\n".join(lines)


def build_unreleased_markdown(fragments: list[Fragment]) -> str:
    added = [f for f in fragments if f.origin in ("new_feature", "enhancement")]
    fixed = [f for f in fragments if f.origin == "bugfix_released"]

    if not added and not fixed:
        return ""

    parts: list[str] = ["### 更新说明（简体中文）", ""]
    if added:
        parts.append("#### 新增与改进")
        for f in added:
            parts.append(f"- {f.zh}")
        parts.append("")
    if fixed:
        parts.append("#### 问题修复")
        for f in fixed:
            parts.append(f"- {f.zh}")
        parts.append("")

    parts.append("### What's New (English)")
    parts.append("")
    if added:
        parts.append("#### Added & Changed")
        for f in added:
            parts.append(f"- {f.en}")
        parts.append("")
    if fixed:
        parts.append("#### Fixed")
        for f in fixed:
            parts.append(f"- {f.en}")
        parts.append("")

    return "\n".join(parts).rstrip()


def read_unreleased_section(changelog_path: pathlib.Path) -> str:
    if not changelog_path.is_file():
        return ""
    text = changelog_path.read_text(encoding="utf-8")
    m = re.search(
        r"^## \[Unreleased\]\s*\n(.*?)(?=^---\s*$|^## \[|\Z)",
        text,
        re.MULTILINE | re.DOTALL,
    )
    return m.group(1).strip() if m else ""


def write_unreleased_section(changelog_path: pathlib.Path, body: str) -> None:
    text = changelog_path.read_text(encoding="utf-8")
    pattern = re.compile(
        r"(^## \[Unreleased\]\s*\n)(.*?)(?=^---\s*$|^## \[|\Z)",
        re.MULTILINE | re.DOTALL,
    )
    m = pattern.search(text)
    if not m:
        raise RuntimeError(f"{changelog_path} 中未找到 '## [Unreleased]' 标题区块")

    replacement = f"## [Unreleased]\n\n{body}\n\n" if body else "## [Unreleased]\n\n"
    new_text = text[: m.start()] + replacement + text[m.end() :]
    tmp = changelog_path.with_suffix(".md.tmp")
    tmp.write_text(new_text, encoding="utf-8")
    tmp.replace(changelog_path)


def consume_fragments(fragment_dir: pathlib.Path) -> list[str]:
    """将已拼装的碎片移入系统回收站（~/.Trash），避免不可逆硬删。"""
    fragments = load_fragments(fragment_dir)
    if not fragments:
        return []
    trash_root = pathlib.Path.home() / ".Trash"
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    moved: list[str] = []
    if trash_root.is_dir():
        dest_dir = trash_root / f"maillite-changelog-consumed-{stamp}"
        dest_dir.mkdir(parents=True, exist_ok=True)
        for f in fragments:
            shutil.move(str(f.path), str(dest_dir / f.filename))
            moved.append(f.filename)
    else:
        for f in fragments:
            f.path.unlink()
            moved.append(f.filename)
    return moved


def cmd_audit(args: argparse.Namespace) -> int:
    cwd = pathlib.Path(args.repo).resolve()
    base = args.base or get_latest_tag(cwd)
    audits = audit_range(cwd, base, args.head)
    fragments = load_fragments(cwd / args.fragments)
    ev = evaluate_audit(audits, fragments)

    if args.json:
        payload = {
            "base": base,
            "head": args.head,
            "total_commits": len(audits),
            "fragment_count": len(fragments),
            "added": [f.filename for f in ev["added_frags"]],  # type: ignore[index]
            "fixed": [f.filename for f in ev["fixed_frags"]],  # type: ignore[index]
            "excluded_fragments": [f.filename for f in ev["excluded_frags"]],  # type: ignore[index]
            "excluded_by_blame": [a.short_sha for a in ev["unreleased_auto_excluded"]],  # type: ignore[index]
            "uncovered_commits": [
                {"sha": a.short_sha, "kind": a.kind, "subject": a.subject}
                for a in ev["uncovered_commits"]  # type: ignore[index]
            ],
            "fragment_errors": ev["fragment_errors"],
            "false_fixed_alerts": ev["false_fixed_alerts"],
            "false_added_alerts": ev["false_added_alerts"],
            "commit_drift_warnings": ev["commit_drift_warnings"],
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(render_four_column_report(base, args.head, audits, fragments, ev))

    has_blocking = bool(
        ev["fragment_errors"]
        or ev["false_fixed_alerts"]
        or ev["false_added_alerts"]
        or ev["uncovered_commits"]
    )
    if args.strict and has_blocking:
        return 1
    return 0


def cmd_new(args: argparse.Namespace) -> int:
    cwd = pathlib.Path(args.repo).resolve()
    frag_dir = cwd / args.fragments
    frag_dir.mkdir(parents=True, exist_ok=True)

    slug = SLUG_SAFE_RE.sub("-", args.slug.strip().lower()).strip("-")
    if not slug:
        print("Error: --slug 不能为空", file=sys.stderr)
        return 1

    today = dt.date.today().strftime("%Y%m%d")
    out_path = frag_dir / f"{today}-{slug}.yml"
    if out_path.exists() and not args.force:
        print(f"Error: 碎片文件已存在: {out_path}（如需覆盖请传 --force）", file=sys.stderr)
        return 1

    commits = [c.strip() for c in (args.commits or []) if c.strip()]
    if not commits:
        head_sha = run_git(["rev-parse", "--short", "HEAD"], cwd, check=False).strip()
        if head_sha:
            commits = [head_sha]

    def yaml_quote(s: str) -> str:
        escaped = s.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{escaped}"'

    lines = [
        f"origin: {args.origin}",
        f"trigger: {yaml_quote(args.trigger)}",
        "commits:",
    ]
    for c in commits:
        lines.append(f"  - {c}")
    if args.origin != "bugfix_unreleased":
        lines.append(f"zh: {yaml_quote(args.zh or '')}")
        lines.append(f"en: {yaml_quote(args.en or '')}")
    if args.allow_bug_upgrade:
        lines.append("allow_bug_upgrade: true")

    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"[OK] 已创建变更碎片: {out_path}")
    return 0


def cmd_assemble(args: argparse.Namespace) -> int:
    cwd = pathlib.Path(args.repo).resolve()
    base = args.base or get_latest_tag(cwd)
    frag_dir = cwd / args.fragments
    changelog_path = cwd / args.changelog

    audits = audit_range(cwd, base, args.head)
    fragments = load_fragments(frag_dir)
    if not fragments:
        print(f"[INFO] {frag_dir} 中没有待拼装的碎片文件。")
        return 0

    ev = evaluate_audit(audits, fragments)
    blocking = (
        list(ev["fragment_errors"])  # type: ignore[arg-type]
        + list(ev["false_fixed_alerts"])  # type: ignore[arg-type]
        + list(ev["false_added_alerts"])  # type: ignore[arg-type]
    )
    if blocking and not args.force:
        print(render_four_column_report(base, args.head, audits, fragments, ev), file=sys.stderr)
        print("\n[BLOCKED] 存在格式错误或交叉拦截告警，已中止拼装（修复碎片后重试，或加 --force 强制执行）。", file=sys.stderr)
        return 1

    md = build_unreleased_markdown(fragments)
    if args.dry_run:
        print(render_four_column_report(base, args.head, audits, fragments, ev))
        print("\n=== 即将写入 CHANGELOG.md [Unreleased] 的正文预览 ===\n")
        print(md or "(本批碎片全部为 bugfix_unreleased，无面向用户条目)")
        return 0

    existing = read_unreleased_section(changelog_path)
    if existing and not args.overwrite:
        print(
            "[BLOCKED] CHANGELOG.md 的 [Unreleased] 已有内容；如需用碎片覆盖请传 --overwrite。",
            file=sys.stderr,
        )
        return 1

    write_unreleased_section(changelog_path, md)
    print(f"[OK] 已将 {len(fragments)} 份碎片拼装写入 {changelog_path} 的 ## [Unreleased]")

    if args.consume:
        moved = consume_fragments(frag_dir)
        print(f"[OK] 已消费并移入回收站 {len(moved)} 份碎片: {', '.join(moved)}")
    else:
        print("[INFO] 碎片文件已保留，将在执行 make bump 正式盖章时自动校验并移入回收站。")
    return 0


def cmd_consume(args: argparse.Namespace) -> int:
    cwd = pathlib.Path(args.repo).resolve()
    moved = consume_fragments(cwd / args.fragments)
    if moved:
        print(f"[OK] 已消费并移入回收站 {len(moved)} 份变更碎片: {', '.join(moved)}")
    else:
        print("[INFO] 无需清理，.changelog 目录中没有待消费碎片。")
    return 0


def cmd_release_gate(args: argparse.Namespace) -> int:
    """供 bump-version.sh 发版前调用的硬门禁检查。"""
    cwd = pathlib.Path(args.repo).resolve()
    base = args.base or get_latest_tag(cwd)
    frag_dir = cwd / args.fragments
    changelog_path = cwd / args.changelog

    audits = audit_range(cwd, base, args.head)
    fragments = load_fragments(frag_dir)
    ev = evaluate_audit(audits, fragments)
    unreleased_text = read_unreleased_section(changelog_path)

    user_visible_commits = [
        a for a in audits if a.kind in ("FEAT", "RELEASED_FIX", "MIXED_FIX", "OTHER")
    ]

    # 1. 若存在碎片，严格执行格式/交叉拦截/未覆盖提交检查
    if fragments:
        has_blocking = bool(
            ev["fragment_errors"]
            or ev["false_fixed_alerts"]
            or ev["false_added_alerts"]
            or ev["uncovered_commits"]
        )
        if has_blocking:
            print(render_four_column_report(base, args.head, audits, fragments, ev), file=sys.stderr)
            print(
                "\n[BLOCKED] 更新日志门禁未通过：存在格式错误、伪 Fixed/Added 冲突或未归类提交。",
                file=sys.stderr,
            )
            return 1
        # 如果 [Unreleased] 为空且允许自动拼装，直接拼装；dry-run 模式只报告不落盘
        md = build_unreleased_markdown(fragments)
        if md and not unreleased_text:
            if args.dry_run:
                print("[INFO] dry-run: bump 正式执行时将自动把 .changelog 碎片拼装写入 CHANGELOG.md [Unreleased]")
            else:
                write_unreleased_section(changelog_path, md)
                print(f"[OK] 已自动将 {len(fragments)} 份碎片拼装写入 CHANGELOG.md [Unreleased]")
        return 0

    # 2. 若未使用碎片但区间内存在用户可见提交，要求至少已有 [Unreleased] 内容且强制提醒漏加/误加风险
    if user_visible_commits:
        print(render_four_column_report(base, args.head, audits, fragments, ev), file=sys.stderr)
        if not unreleased_text:
            print(
                "\n[BLOCKED] 检测到待发版用户可见提交，但既无 .changelog/ 碎片，CHANGELOG.md [Unreleased] 也为空。",
                file=sys.stderr,
            )
            return 1
        if args.require_fragments:
            print(
                "\n[BLOCKED] 已开启严格碎片模式：请为未归类提交补齐 .changelog/*.yml 碎片或添加 Changelog: none。",
                file=sys.stderr,
            )
            return 1

    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="MailLite 更新日志碎片管理与血统审计工具")
    sub = parser.add_subparsers(dest="command")

    p_audit = sub.add_parser("audit", help="执行四栏对照表与交叉拦截审计")
    p_audit.add_argument("--repo", default=".", help="Git 仓库路径")
    p_audit.add_argument("--base", help="基线 tag（默认取最新 v* tag）")
    p_audit.add_argument("--head", default="HEAD", help="目标引用（默认 HEAD）")
    p_audit.add_argument("--fragments", default=".changelog", help="碎片目录")
    p_audit.add_argument("--strict", action="store_true", help="严格门禁模式，发现问题返回退出码 1")
    p_audit.add_argument("--json", action="store_true", help="输出 JSON 格式")
    p_audit.set_defaults(func=cmd_audit)

    p_new = sub.add_parser("new", help="创建一条标准化变更碎片")
    p_new.add_argument("--repo", default=".", help="Git 仓库路径")
    p_new.add_argument("--fragments", default=".changelog", help="碎片目录")
    p_new.add_argument("--origin", required=True, choices=VALID_ORIGINS, help="四类来源定性")
    p_new.add_argument("--slug", required=True, help="简短英文标识，用于生成文件名")
    p_new.add_argument("--trigger", required=True, help="原始触发需求或 Bug 描述")
    p_new.add_argument("--commits", nargs="*", help="关联 commit 短 SHA 列表（默认取当前 HEAD）")
    p_new.add_argument("--zh", default="", help="中文更新说明")
    p_new.add_argument("--en", default="", help="英文更新说明")
    p_new.add_argument("--allow-bug-upgrade", action="store_true", help="人工确认跳过防伪 Added 拦截")
    p_new.add_argument("--force", action="store_true", help="允许覆盖同名碎片")
    p_new.set_defaults(func=cmd_new)

    p_asm = sub.add_parser("assemble", help="将碎片拼装写入 CHANGELOG.md [Unreleased]")
    p_asm.add_argument("--repo", default=".", help="Git 仓库路径")
    p_asm.add_argument("--base", help="基线 tag（默认取最新 v* tag）")
    p_asm.add_argument("--head", default="HEAD", help="目标引用（默认 HEAD）")
    p_asm.add_argument("--fragments", default=".changelog", help="碎片目录")
    p_asm.add_argument("--changelog", default="CHANGELOG.md", help="CHANGELOG 文件路径")
    p_asm.add_argument("--dry-run", action="store_true", help="仅预览不写入文件")
    p_asm.add_argument("--overwrite", action="store_true", help="覆盖已有的 [Unreleased] 内容")
    p_asm.add_argument("--consume", action="store_true", help="拼装后将碎片移入回收站清空")
    p_asm.add_argument("--force", action="store_true", help="忽略交叉拦截强制拼装")
    p_asm.set_defaults(func=cmd_assemble)

    p_con = sub.add_parser("consume", help="将已拼装的碎片移入回收站清空")
    p_con.add_argument("--repo", default=".", help="Git 仓库路径")
    p_con.add_argument("--fragments", default=".changelog", help="碎片目录")
    p_con.set_defaults(func=cmd_consume)

    p_gate = sub.add_parser("release-gate", help="bump-version.sh 专用发版前置门禁")
    p_gate.add_argument("--repo", default=".", help="Git 仓库路径")
    p_gate.add_argument("--base", help="基线 tag")
    p_gate.add_argument("--head", default="HEAD", help="目标引用")
    p_gate.add_argument("--fragments", default=".changelog", help="碎片目录")
    p_gate.add_argument("--changelog", default="CHANGELOG.md", help="CHANGELOG 文件路径")
    p_gate.add_argument("--dry-run", action="store_true", help="只读预检不改文件")
    p_gate.add_argument("--require-fragments", action="store_true", help="强制要求每条可见提交均有碎片")
    p_gate.set_defaults(func=cmd_release_gate)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    # 默认缺省子命令时走 audit，保持简短调用体验
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    known_cmds = {"audit", "new", "assemble", "consume", "release-gate", "-h", "--help"}
    if not raw_argv or raw_argv[0] not in known_cmds:
        raw_argv = ["audit", *raw_argv]
    args = parser.parse_args(raw_argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
