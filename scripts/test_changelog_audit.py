#!/usr/bin/env python3
"""
scripts/changelog-audit.py 的端到端回归测试套件。
在隔离临时 Git 仓库中验证：
1. git blame 区分 RELEASED_FIX / UNRELEASED_FIX（且新增回归单测不污染判定）；
2. 防伪 Fixed 拦截（未发布新功能返工被错标为 bugfix_released）；
3. 防伪 Added 拦截（Bug 修复被错标为 new_feature / enhancement）；
4. 防漏加拦截（未归类提交触发 strict 失败，Changelog: none 或碎片覆盖后通过）；
5. new + assemble（自动过滤 bugfix_unreleased）+ release-gate 闭环。
"""

from __future__ import annotations

import importlib.util
import pathlib
import subprocess
import sys
import tempfile
import unittest


SCRIPT_PATH = pathlib.Path(__file__).resolve().parent / "changelog-audit.py"
SPEC = importlib.util.spec_from_file_location("changelog_audit", SCRIPT_PATH)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MOD
SPEC.loader.exec_module(MOD)


def git(cwd: pathlib.Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


class TestChangelogAudit(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.repo = pathlib.Path(self._tmp.name)
        git(self.repo, "init")
        git(self.repo, "config", "user.name", "Test Bot")
        git(self.repo, "config", "user.email", "test@example.com")

        # 基线版本 v1.0.0
        (self.repo / "core.py").write_text("line1 = 1\nline2 = 2\nline3 = 3\n", encoding="utf-8")
        (self.repo / "CHANGELOG.md").write_text(
            "# Changelog\n\n---\n\n## [Unreleased]\n\n---\n\n## [v1.0.0] - 2026-01-01\n",
            encoding="utf-8",
        )
        git(self.repo, "add", ".")
        git(self.repo, "commit", "-m", "chore: init v1.0.0")
        git(self.repo, "tag", "v1.0.0")

        # 1) 本版新功能提交
        (self.repo / "new_feature.py").write_text("def run():\n    return 'bad'\n", encoding="utf-8")
        git(self.repo, "add", "new_feature.py")
        git(self.repo, "commit", "-m", "feat(search): add new search widget")
        self.sha_feat = git(self.repo, "rev-parse", "--short", "HEAD")

        # 2) 本版新功能自测修复（只改了本版新文件）
        (self.repo / "new_feature.py").write_text("def run():\n    return 'ok'\n", encoding="utf-8")
        git(self.repo, "add", "new_feature.py")
        git(self.repo, "commit", "-m", "fix(search): fix return value of new search widget")
        self.sha_unrel_fix = git(self.repo, "rev-parse", "--short", "HEAD")

        # 3) 修复 v1.0.0 老 Bug，并顺手新增了回归单测文件（测试文件不应污染血统）
        (self.repo / "core.py").write_text("line1 = 1\nline2 = 200\nline3 = 3\n", encoding="utf-8")
        (self.repo / "core_test.go").write_text("package main\n", encoding="utf-8")
        git(self.repo, "add", "core.py", "core_test.go")
        git(self.repo, "commit", "-m", "fix(core): fix legacy line2 bug")
        self.sha_rel_fix = git(self.repo, "rev-parse", "--short", "HEAD")

        # 4) 老 Bug 修复却误写成 feat:
        (self.repo / "core.py").write_text("line1 = 100\nline2 = 200\nline3 = 3\n", encoding="utf-8")
        git(self.repo, "add", "core.py")
        git(self.repo, "commit", "-m", "feat(bot): support unpinning bot")
        self.sha_disguised_bug = git(self.repo, "rev-parse", "--short", "HEAD")

        # 5) 显式声明 Changelog: none 的内部修复
        (self.repo / "new_feature.py").write_text("def run():\n    return 'ok2'\n", encoding="utf-8")
        git(self.repo, "add", "new_feature.py")
        git(
            self.repo,
            "commit",
            "-m",
            "fix(search): polish edge case\n\nChangelog: none",
        )
        self.sha_trailer_skip = git(self.repo, "rev-parse", "--short", "HEAD")

        # 6) 纯 CI/文档内部修复应自动归为 SKIPPED，不误报为用户可见 Bug 修复
        (self.repo / "ci.yml").write_text("name: ci\n", encoding="utf-8")
        git(self.repo, "add", "ci.yml")
        git(self.repo, "commit", "-m", "fix(ci): stabilize github workflow")
        self.sha_ci_fix = git(self.repo, "rev-parse", "--short", "HEAD")

        # 7) OnlyIn 专属轨道提交（feat(onlyin) / feat(extension) / fix(onlyin)）应自动跳过，不计入 MailLite Full 日志
        (self.repo / "onlyin_ext.ts").write_text("export const onlyin = true;\n", encoding="utf-8")
        git(self.repo, "add", "onlyin_ext.ts")
        git(self.repo, "commit", "-m", "feat(onlyin): add onlyin-only radar panel")
        self.sha_onlyin_feat = git(self.repo, "rev-parse", "--short", "HEAD")

        (self.repo / "onlyin_ext.ts").write_text("export const onlyin = 'v2';\n", encoding="utf-8")
        git(self.repo, "add", "onlyin_ext.ts")
        git(self.repo, "commit", "-m", "feat(extension): package mv3 extension for OnlyIn")
        self.sha_ext_feat = git(self.repo, "rev-parse", "--short", "HEAD")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_blame_classification_and_trailer_skip(self) -> None:
        audits = MOD.audit_range(self.repo, "v1.0.0", "HEAD")
        by_sha = {a.short_sha: a for a in audits}

        self.assertEqual(by_sha[self.sha_feat].kind, "FEAT")
        self.assertEqual(by_sha[self.sha_unrel_fix].kind, "UNRELEASED_FIX")
        self.assertEqual(by_sha[self.sha_rel_fix].kind, "RELEASED_FIX")
        self.assertEqual(by_sha[self.sha_trailer_skip].kind, "SKIPPED")
        self.assertEqual(by_sha[self.sha_ci_fix].kind, "SKIPPED")
        self.assertEqual(by_sha[self.sha_onlyin_feat].kind, "SKIPPED")
        self.assertEqual(by_sha[self.sha_ext_feat].kind, "SKIPPED")

    def test_cross_check_blocks_false_fixed_and_false_added(self) -> None:
        frag_dir = self.repo / ".changelog"
        frag_dir.mkdir()

        # 错误 1：把本版新功能自测修复写成 bugfix_released
        (frag_dir / "20261231-bad-fixed.yml").write_text(
            f'origin: bugfix_released\ntrigger: "新搜索组件返回值错"\ncommits:\n  - {self.sha_unrel_fix}\nzh: "修复新搜索"\nen: "Fixed new search"\n',
            encoding="utf-8",
        )
        # 错误 2：把无法取消置顶的老 Bug 修复写成 new_feature
        (frag_dir / "20261231-bad-added.yml").write_text(
            f'origin: new_feature\ntrigger: "行动助手无法取消置顶"\ncommits:\n  - {self.sha_disguised_bug}\nzh: "支持取消置顶"\nen: "Support unpin"\n',
            encoding="utf-8",
        )

        audits = MOD.audit_range(self.repo, "v1.0.0", "HEAD")
        frags = MOD.load_fragments(frag_dir)
        ev = MOD.evaluate_audit(audits, frags)

        self.assertEqual(len(ev["false_fixed_alerts"]), 1)
        self.assertEqual(len(ev["false_added_alerts"]), 1)
        # sha_feat 和 sha_rel_fix 尚未被碎片覆盖 -> 防漏加应检出 2 条
        uncovered_shas = {a.short_sha for a in ev["uncovered_commits"]}
        self.assertEqual(uncovered_shas, {self.sha_feat, self.sha_rel_fix})

    def test_full_happy_path_new_assemble_and_release_gate(self) -> None:
        rc = MOD.main([
            "new", "--repo", str(self.repo),
            "--origin", "new_feature", "--slug", "search-widget",
            "--trigger", "新增搜索建议组件",
            "--commits", self.sha_feat,
            "--zh", "**新增搜索组件**：支持实时联想。",
            "--en", "**Search Widget**: Added live suggestions.",
        ])
        self.assertEqual(rc, 0)

        rc = MOD.main([
            "new", "--repo", str(self.repo),
            "--origin", "bugfix_released", "--slug", "legacy-core-fix",
            "--trigger", "修复老版本 line2 数值异常",
            "--commits", self.sha_rel_fix,
            "--zh", "**修复核心计算异常**：修正 line2 数值错误。",
            "--en", "**Core Value Fix**: Corrected legacy line2 calculation.",
        ])
        self.assertEqual(rc, 0)

        rc = MOD.main([
            "new", "--repo", str(self.repo),
            "--origin", "bugfix_released", "--slug", "bot-unpin-fix",
            "--trigger", "行动助手之前无法取消置顶",
            "--commits", self.sha_disguised_bug,
            "--zh", "**修复行动助手无法取消置顶**：支持正常取消与重新置顶。",
            "--en", "**Bot Unpinning**: Fixed inability to unpin Action Bot.",
        ])
        self.assertEqual(rc, 0)

        rc = MOD.main([
            "new", "--repo", str(self.repo),
            "--origin", "bugfix_unreleased", "--slug", "search-self-test",
            "--trigger", "本版新搜索组件自测返工",
            "--commits", self.sha_unrel_fix,
        ])
        self.assertEqual(rc, 0)

        # strict 审计必须全绿
        self.assertEqual(
            MOD.main(["audit", "--repo", str(self.repo), "--base", "v1.0.0", "--strict"]),
            0,
        )

        # release-gate 自动把碎片拼装写入 CHANGELOG.md，且跳过 bugfix_unreleased
        self.assertEqual(
            MOD.main(["release-gate", "--repo", str(self.repo), "--base", "v1.0.0"]),
            0,
        )
        cl = (self.repo / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertIn("新增搜索组件", cl)
        self.assertIn("修复行动助手无法取消置顶", cl)
        self.assertIn("修复核心计算异常", cl)
        self.assertNotIn("本版新搜索组件自测返工", cl)


if __name__ == "__main__":
    unittest.main()
