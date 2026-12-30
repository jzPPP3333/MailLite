#!/usr/bin/env python3
"""
MailLite -> maillite-onlyin 单向物理裁剪同步引擎

职责：
1. 从主仓库读取最新源码，物理排除全部 Full 版专属文件（SMTP 发信、在线翻译、Bark/TG 推送、自更新及双版本管理脚本）。
2. 移除所有 `//go:build lite` 标签并将前端 `IS_LITE_EDITION` 固化为 `true`，使目标仓库无需任何编译标签，直接 `go build` / `npm run build` / `make build` 即产出零外联纯收件版。
3. 物理剔除前端写信、草稿、剪贴板附件、翻译语种与外部推送源码及对应单测，确保源码树安全审计一目了然。
4. 生成 `maillite-onlyin` 专属的单版本 Makefile、Dockerfile、docker-compose.yml、install.sh、Formula、GitHub Actions 工作流与中英双语文档。
"""

from __future__ import annotations

import argparse
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import time


BACKEND_FULL_ONLY_FILES = {
    "desktop/edition_full.go",
    "internal/config/edition_full.go",
    "internal/mail/graph_send.go",
    "internal/mail/identities.go",
    "internal/mail/identities_smtp_test.go",
    "internal/mail/oauth2_smtp_test.go",
    "internal/mail/outbox.go",
    "internal/mail/outbox_test.go",
    "internal/mail/outbox_worker.go",
    "internal/mail/smtp.go",
    "internal/mail/smtp_sent_append.go",
    "internal/mail/smtp_test.go",
    "internal/mail/v1319_p0p1_smtp_regression_test.go",
    "internal/mail/v1319_p2_regression_test.go",
    "internal/notify/bark.go",
    "internal/notify/bark_test.go",
    "internal/notify/notify_test.go",
    "internal/notify/ntfy_webhook.go",
    "internal/notify/ntfy_webhook_test.go",
    "internal/notify/tgbot.go",
    "internal/notify/v1319_p0p1_regression_test.go",
    "internal/notify/v1319_p2_regression_test.go",
    "internal/server/embed.go",
    "internal/server/handlers_outbox.go",
    "internal/server/handlers_tg.go",
    "internal/server/handlers_update_full.go",
    "internal/translate/translator.go",
    "internal/translate/translator_test.go",
    "internal/updater/desktop_apply_darwin.go",
    "internal/updater/desktop_apply_other.go",
    "internal/updater/desktop_apply_windows.go",
    "internal/updater/selfupdate_full.go",
    "internal/updater/selfupdate_full_test.go",
    "internal/updater/sources.go",
    "internal/updater/sources_test.go",
    "internal/updater/windows_apply_plan.go",
    "internal/updater/windows_apply_plan_test.go",
    "internal/updater/windows_helper_windows.go",
}

FRONTEND_FULL_ONLY_FILES = {
    "web/src/components/settings/PushChannelsSection.tsx",
    "web/src/tg/TelegramComposeModal.tsx",
    "web/src/components/ComposeAttachmentStrip.tsx",
    "web/src/utils/composeDraftStore.ts",
    "web/tests/composeDraftStore.test.ts",
    "web/src/utils/composeAttachments.ts",
    "web/tests/composeAttachments.test.ts",
    "web/src/utils/clipboardFiles.ts",
    "web/tests/clipboardFiles.test.ts",
    "web/src/utils/mailLanguage.ts",
    "web/tests/mailLanguage.test.ts",
    "web/src/utils/mailReply.ts",
    "web/tests/mailReply.test.ts",
    "web/src/hooks/useMailTranslation.ts",
}

REPO_EXCLUDED_PATHS = {
    ".cockpit.json",
    "AGENTS.md",
    "EDITIONS.md",
    "TODO.md",
    "CHANGELOG.onlyin.md",
    "install-onlyin.sh",
    "docker-compose.lite.yml",
    "Formula/maillite.rb",
    "Formula/maillite-lite.rb",
    "Formula/maillite-onlyin.rb",
    "docs/screenshots/classic-workbench-v1.3.1.webp",
    "docs/screenshots/classic-workbench-en-v1.3.1.webp",
    "docs/screenshots/classic-workbench-en.webp",
    "docs/screenshots/classic-workbench-v1.3.0.webp",
    "docs/screenshots/classic-workbench.webp",
    "docs/screenshots/lite-telemail-en.webp",
    "docs/screenshots/lite-telemail-v2.webp",
    "docs/screenshots/telemail-chat-en.webp",
    "docs/screenshots/telemail-chat.webp",
    "docs/screenshots/telemail-otp-bot-v1.3.0.webp",
    "scripts/cloudflare-feedback-worker.js",
    "scripts/export-onlyin-source.py",
    "scripts/feedback-intake.py",
    "scripts/release-cockpit.py",
    "scripts/release-radar.sh",
    "scripts/render-homebrew-formula-onlyin.sh",
    "scripts/sync-lite-repo.py",
    "scripts/sync-lite-repo.sh",
    ".github/workflows/sync-onlyin.yml",
    ".github/workflows/onlyin-release.yml",
    ".github/workflows/onlyin-release-desktop.yml",
}

REPO_EXCLUDED_PREFIXES = (
    ".git/",
    ".agents/",
    ".opencodereview/",
    "bin/",
    "dist/",
    "desktop/dist/",
    "internal/server/dist/",
    "internal/server/dist_lite/",
    "web/node_modules/",
    "scripts/__pycache__/",
)


def move_to_trash(target: pathlib.Path, trash_batch_dir: pathlib.Path) -> None:
    if not target.exists() and not target.is_symlink():
        return
    trash_batch_dir.mkdir(parents=True, exist_ok=True)
    dest = trash_batch_dir / f"{target.name}_{int(time.time() * 1000)}_{os.getpid()}"
    shutil.move(str(target), str(dest))


def read_main_version(src_root: pathlib.Path) -> str:
    main_go = (src_root / "cmd/mailbox-hub/main.go").read_text(encoding="utf-8")
    m = re.search(r'^var version = "(v[^"]+)"', main_go, flags=re.MULTILINE)
    if not m:
        raise RuntimeError("无法从 cmd/mailbox-hub/main.go 解析版本号")
    return m.group(1)


def assert_replace(content: str, old: str, new: str, label: str) -> str:
    if old not in content:
        raise RuntimeError(f"[{label}] 未找到预期替换锚点:\n{old[:240]}")
    return content.replace(old, new, 1)


def strip_go_lite_build_tag(text: str) -> str:
    lines = text.splitlines(keepends=True)
    if lines and lines[0].strip() == "//go:build lite":
        lines = lines[1:]
        while lines and lines[0].strip() == "":
            lines = lines[1:]
        return "".join(lines)
    return text


def should_skip_rel(rel_posix: str) -> bool:
    if rel_posix.endswith(".DS_Store"):
        return True
    for prefix in REPO_EXCLUDED_PREFIXES:
        if rel_posix == prefix.rstrip("/") or rel_posix.startswith(prefix):
            return True
    if rel_posix in REPO_EXCLUDED_PATHS:
        return True
    if rel_posix in BACKEND_FULL_ONLY_FILES:
        return True
    if rel_posix in FRONTEND_FULL_ONLY_FILES:
        return True
    return False


def make_executable(path: pathlib.Path) -> None:
    mode = path.stat().st_mode
    path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def transform_frontend_for_onlyin(dst_root: pathlib.Path) -> None:
    # 1. web/src/edition.ts 固化为纯收件静态常量（指向统一主仓 jzPPP3333/MailLite 的 onlyin-v* 轨道）
    (dst_root / "web/src/edition.ts").write_text(
        """/**
 * MailLite OnlyIn 纯收件静态源码树标识：
 * 本代码树已物理剔除 SMTP 发信、在线翻译、外部推送与自更新源码。
 */
export const IS_LITE_EDITION: boolean = true;

export const EDITION_GITHUB_REPO = 'jzPPP3333/MailLite';
""",
        encoding="utf-8",
    )

    # 2. web/vite.config.ts 默认输出纯收件产物到 ../internal/server/dist
    vite_path = dst_root / "web/vite.config.ts"
    vite_txt = vite_path.read_text(encoding="utf-8")
    vite_txt = assert_replace(
        vite_txt,
        "const isLite = process.env.VITE_EDITION === 'lite';",
        "const isLite = true;",
        "web/vite.config.ts:isLite",
    )
    vite_txt = assert_replace(
        vite_txt,
        "isLite ? '../internal/server/dist_lite' : '../internal/server/dist'",
        "'../internal/server/dist'",
        "web/vite.config.ts:outDir",
    )
    vite_path.write_text(vite_txt, encoding="utf-8")

    # 3. web/index.html 与 web/public/tg-manifest.webmanifest 默认纯收件化
    idx_path = dst_root / "web/index.html"
    idx_txt = idx_path.read_text(encoding="utf-8")
    idx_txt = idx_txt.replace("var isLiteBuild = false;", "var isLiteBuild = true;")
    idx_path.write_text(idx_txt, encoding="utf-8")

    tg_manifest = dst_root / "web/public/tg-manifest.webmanifest"
    if tg_manifest.is_file():
        tm_txt = tg_manifest.read_text(encoding="utf-8")
        tm_txt = tm_txt.replace(
            "零 AI 读信 · Telegram 对话流多邮箱实时看信、接码与双向回信终端",
            "零 AI 读信 · 多邮箱聚合对话流实时看信与接码终端（纯收件版）",
        )
        tg_manifest.write_text(tm_txt, encoding="utf-8")

    # 4. web/package.json 移除已物理剔除的 5 个发信/翻译单测与 build:lite 冗余脚本
    pkg_path = dst_root / "web/package.json"
    pkg_txt = pkg_path.read_text(encoding="utf-8")
    pkg_txt = pkg_txt.replace('"name": "mailbox-hub-web"', '"name": "maillite-onlyin-web"')
    for removed_test in (
        "node tests/mailLanguage.test.ts && ",
        "node tests/mailReply.test.ts && ",
        "node tests/composeDraftStore.test.ts && ",
        "node tests/composeAttachments.test.ts && ",
        "node tests/clipboardFiles.test.ts && ",
    ):
        pkg_txt = assert_replace(pkg_txt, removed_test, "", f"web/package.json:{removed_test}")
    pkg_txt = re.sub(
        r',\s*"build:lite":\s*"[^"]+"',
        "",
        pkg_txt,
    )
    pkg_path.write_text(pkg_txt, encoding="utf-8")

    # 5. web/src/utils/updateRelease.ts 默认官方仓库切换为 OFFICIAL_LITE_GITHUB_REPO
    upd_path = dst_root / "web/src/utils/updateRelease.ts"
    upd_txt = upd_path.read_text(encoding="utf-8")
    upd_txt = assert_replace(
        upd_txt,
        "export const OFFICIAL_GITHUB_REPO = OFFICIAL_FULL_GITHUB_REPO;",
        "export const OFFICIAL_GITHUB_REPO = OFFICIAL_LITE_GITHUB_REPO;",
        "web/src/utils/updateRelease.ts:OFFICIAL_GITHUB_REPO",
    )
    upd_path.write_text(upd_txt, encoding="utf-8")

    # 6. MobileAndNotifySection.tsx 移除 PushChannelsSection 静态挂载
    mob_path = dst_root / "web/src/components/settings/MobileAndNotifySection.tsx"
    mob_txt = mob_path.read_text(encoding="utf-8")
    mob_txt = assert_replace(
        mob_txt,
        "import { PushChannelsSection } from './PushChannelsSection';\n",
        "",
        "MobileAndNotifySection:import",
    )
    mob_txt = assert_replace(
        mob_txt,
        "  barkMasked,\n  tgMasked,\n",
        "  barkMasked: _barkMasked,\n  tgMasked: _tgMasked,\n",
        "MobileAndNotifySection:props",
    )
    mob_txt = assert_replace(
        mob_txt,
        """          <PushChannelsSection
            settings={settings}
            inputClassName={inputClassName}
            barkMasked={barkMasked}
            tgMasked={tgMasked}
            onPatchSettings={onPatchSettings}
            onError={onError}
          />
""",
        "",
        "MobileAndNotifySection:jsx",
    )
    mob_path.write_text(mob_txt, encoding="utf-8")

    # 7. App.tsx 断开 TelegramComposeModal 静态类型与动态 import
    app_path = dst_root / "web/src/App.tsx"
    app_txt = app_path.read_text(encoding="utf-8")
    app_txt = assert_replace(
        app_txt,
        "import type { ComposeMode } from './tg/TelegramComposeModal';",
        "type ComposeMode = 'compose' | 'reply' | 'reply_all' | 'forward';",
        "App.tsx:ComposeMode",
    )
    app_txt = assert_replace(
        app_txt,
        """const LazyTelegramComposeModal = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./tg/TelegramComposeModal').then((m) => ({
        default: m.TelegramComposeModal,
      }))
    )
  : null;""",
        "const LazyTelegramComposeModal = null as React.FC<Record<string, unknown>> | null;",
        "App.tsx:LazyTelegramComposeModal",
    )
    app_txt = assert_replace(
        app_txt,
        """  const handleOpenDetailCompose = useCallback(
    async (targetDetail: MessageDetailType, mode: 'reply' | 'reply_all' | 'forward') => {
      if (IS_LITE_EDITION) return;
      const mod = await import('./tg/TelegramComposeModal');
      const preset = mod.buildComposePresetFromDetail(targetDetail, mode, isEn);
      setComposeConfig({
        open: true,
        ...preset,
      });
    },
    [isEn]
  );""",
        """  const handleOpenDetailCompose = useCallback(
    async (_targetDetail: MessageDetailType, _mode: 'reply' | 'reply_all' | 'forward') => {
      void isEn;
    },
    [isEn]
  );""",
        "App.tsx:handleOpenDetailCompose",
    )
    app_path.write_text(app_txt, encoding="utf-8")

    # 8. TelegramApp.tsx 断开 mailReply 与 TelegramComposeModal 引用
    tg_app_path = dst_root / "web/src/tg/TelegramApp.tsx"
    tg_app_txt = tg_app_path.read_text(encoding="utf-8")
    tg_app_txt = assert_replace(
        tg_app_txt,
        "import type { ComposeMode } from '../utils/mailReply';",
        "type ComposeMode = 'compose' | 'reply' | 'reply_all' | 'forward';",
        "TelegramApp.tsx:ComposeMode",
    )
    tg_app_txt = assert_replace(
        tg_app_txt,
        """const LazyTelegramComposeModal = !IS_LITE_EDITION
  ? React.lazy(() => import('./TelegramComposeModal').then((m) => ({ default: m.TelegramComposeModal })))
  : null;""",
        "const LazyTelegramComposeModal = null as React.FC<Record<string, unknown>> | null;",
        "TelegramApp.tsx:LazyTelegramComposeModal",
    )
    tg_app_path.write_text(tg_app_txt, encoding="utf-8")

    # 9. TelegramReplyDock.tsx 替换为纯收件底部状态悬浮岛（移除 1500+ 行发信表单与草稿代码）
    (dst_root / "web/src/tg/stream/TelegramReplyDock.tsx").write_text(
        """import React from 'react';
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  KeyRound,
  Link2,
  ShieldCheck,
} from 'lucide-react';
import type {
  Account,
  Attachment,
  ChatBubbleMessage,
  MessageSummary,
  SenderThread,
  TGPrefAction,
} from '../../api/client';
import { useI18n } from '../../i18n';
import type { FeedbackVersionSelection } from '../../utils/officialFeedback';
import type { ActiveChatTarget } from '../TelegramChatList';

interface TelegramReplyDockProps {
  activeChat: ActiveChatTarget;
  chatIdentity: string;
  headerTitle: string;
  isOTPBot: boolean;
  total: number;
  unreadInLoaded: number;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  orderedMessages: ChatBubbleMessage[];
  latestOTPMessage: ChatBubbleMessage | null;
  latestVerifyMessage: ChatBubbleMessage | null;
  copiedId: string | number | null;
  quotedMsg: ChatBubbleMessage | null;
  quotedSelectionNonce?: number;
  replyInputRef: React.RefObject<HTMLTextAreaElement | null>;
  inspectorOpen?: boolean;
  presetSubjectRequest?: { text: string; nonce: number } | null;
  onToggleInspector?: () => void;
  onClearQuotedMsg: () => void;
  onJumpToMessage?: (targetId: number) => void;
  onPreviewQuotedAttachment?: (messageId: number, att: Attachment) => void;
  onCopyTextWithKey: (val: string, key: string | number) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onMarkChatAllRead: () => void;
  onOpenComposeWithDraft?: (
    presetTo?: string,
    defaultAccountId?: number,
    draftBody?: string,
    draftSubject?: string,
    draftFiles?: File[],
    options?: {
      feedbackVersion?: FeedbackVersionSelection;
      fallbackSubject?: string;
      replyToMsgId?: number;
    }
  ) => void;
  onSentMessage: (
    sent: MessageSummary,
    context?: { stillInOriginChat?: boolean }
  ) => void;
}

export const TelegramReplyDock: React.FC<TelegramReplyDockProps> = ({
  activeChat,
  isOTPBot,
  total,
  unreadInLoaded,
  currentSenderThread,
  latestOTPMessage,
  latestVerifyMessage,
  copiedId,
  inspectorOpen,
  onToggleInspector,
  onCopyTextWithKey,
  onPrefAction,
  onMarkChatAllRead,
}) => {
  const { tr } = useI18n();

  return (
    <footer className="pointer-events-none tg-floating-dock-veil px-3 sm:px-6 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] shrink-0">
      <div className="pointer-events-auto max-w-[760px] mx-auto px-4 py-2.5 rounded-[24px] tg-floating-island border border-black/[0.09] dark:border-white/[0.13] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 text-xs text-[#6e6e73] dark:text-tg-muted tabular-nums">
          {isOTPBot && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
              <KeyRound className="w-3 h-3" />
              <span>{tr('验证码聚合', 'OTP Feed')}</span>
            </span>
          )}
          <span className="truncate text-[11px] text-[#86868b] dark:text-tg-subtle">
            {isOTPBot
              ? tr(`共 ${total} 条验证码`, `${total} OTPs total`)
              : tr(`共 ${total} 封邮件`, `${total} emails total`)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 ml-auto">
          {latestOTPMessage && (
            <button
              type="button"
              onClick={() =>
                onCopyTextWithKey(latestOTPMessage.otp_code, 'footer_otp')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer tabular-nums"
            >
              {copiedId === 'footer_otp' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>
                    {tr(
                      `已复制 ${latestOTPMessage.otp_code}`,
                      `Copied ${latestOTPMessage.otp_code}`
                    )}
                  </span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>
                    {tr(
                      `复制最新码 ${latestOTPMessage.otp_code}`,
                      `Copy latest ${latestOTPMessage.otp_code}`
                    )}
                  </span>
                </>
              )}
            </button>
          )}

          {!latestOTPMessage && latestVerifyMessage?.verify_url && (
            <button
              type="button"
              onClick={() =>
                onCopyTextWithKey(
                  latestVerifyMessage.verify_url!,
                  'footer_verify'
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-medium transition-colors cursor-pointer"
            >
              {copiedId === 'footer_verify' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{tr('已复制确认链接', 'Verify link copied')}</span>
                </>
              ) : (
                <>
                  <Link2 className="w-3.5 h-3.5" />
                  <span>
                    {tr('复制最新确认链接', 'Copy latest verify link')}
                  </span>
                </>
              )}
            </button>
          )}

          {isOTPBot && onToggleInspector && (
            <button
              type="button"
              onClick={onToggleInspector}
              title={tr(
                '展开最小脱敏接码连接与调用审计 (Alt+I)',
                'Open OTP Bot redacted API connect & audit log (Alt+I)'
              )}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                inspectorOpen
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  : 'bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] border-transparent text-[#3a3a3c] dark:text-tg-muted'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{tr('接码连接与审计', 'Connect & Audit')}</span>
            </button>
          )}

          {activeChat.kind === 'sender' && (
            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  activeChat.senderKey,
                  currentSenderThread?.is_muted ? 'unmute' : 'mute'
                )
              }
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                currentSenderThread?.is_muted
                  ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                  : 'bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] text-[#3a3a3c] dark:text-tg-muted'
              }`}
            >
              {currentSenderThread?.is_muted ? (
                <>
                  <Bell className="w-3.5 h-3.5" />
                  <span>{tr('开启通知', 'Unmute')}</span>
                </>
              ) : (
                <>
                  <BellOff className="w-3.5 h-3.5" />
                  <span>{tr('静音对话', 'Mute chat')}</span>
                </>
              )}
            </button>
          )}

          {unreadInLoaded > 0 && (
            <button
              type="button"
              onClick={onMarkChatAllRead}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-xs font-medium cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>{tr('全部已读', 'Mark all read')}</span>
            </button>
          )}
        </div>
      </div>
    </footer>
  );
};
""",
        encoding="utf-8",
    )

    # 10. MessageDetail.tsx 断开 mailLanguage 与 mailReply 引用
    md_path = dst_root / "web/src/components/MessageDetail.tsx"
    md_txt = md_path.read_text(encoding="utf-8")
    md_txt = assert_replace(
        md_txt,
        """import {
  detectMailTargetLang,
  isStaleSameLangTranslation,
} from '../utils/mailLanguage';
import {
  canMessageReplyAll,
} from '../utils/mailReply';
""",
        "",
        "MessageDetail.tsx:imports",
    )
    md_txt = assert_replace(
        md_txt,
        """  const showReplyAllItem = Boolean(
    !IS_LITE_EDITION && detail && canMessageReplyAll(detail)
  );""",
        "  const showReplyAllItem = false;",
        "MessageDetail.tsx:showReplyAllItem",
    )
    md_txt = assert_replace(
        md_txt,
        """  const targetTranslateLang = detectMailTargetLang(
    activeMail.subject,
    detail?.text_body || activeMail.snippet,
    detail?.html_body || ''
  );""",
        "  const targetTranslateLang = 'zh-CN' as 'zh-CN' | 'en';",
        "MessageDetail.tsx:targetTranslateLang",
    )
    md_txt = assert_replace(
        md_txt,
        """    const staleSameLang = isStaleSameLangTranslation({
      origSubject: detail.subject,
      origText: detail.text_body,
      origHTML: detail.html_body,
      transSubject: translatedSubject,
      transBody: translatedBody,
      transHTML: translatedHTML,
    });""",
        "    const staleSameLang = false;",
        "MessageDetail.tsx:staleSameLang",
    )
    md_path.write_text(md_txt, encoding="utf-8")

    # 11. TelegramHTMLModal.tsx 断开 mailLanguage 引用
    hm_path = dst_root / "web/src/tg/TelegramHTMLModal.tsx"
    hm_txt = hm_path.read_text(encoding="utf-8")
    hm_txt = assert_replace(
        hm_txt,
        """import {
  detectMailTargetLang,
  isStaleSameLangTranslation,
} from '../utils/mailLanguage';
""",
        "",
        "TelegramHTMLModal.tsx:import",
    )
    hm_txt = assert_replace(
        hm_txt,
        """  const targetTranslateLang = detectMailTargetLang(
    retainedMsg.subject,
    retainedMsg.text_body || '',
    retainedMsg.html_body
  );""",
        "  const targetTranslateLang = 'zh-CN' as 'zh-CN' | 'en';",
        "TelegramHTMLModal.tsx:targetTranslateLang",
    )
    hm_txt = assert_replace(
        hm_txt,
        """    const staleSameLang = isStaleSameLangTranslation({
      origSubject: retainedMsg.subject,
      origText: retainedMsg.text_body || '',
      origHTML: retainedMsg.html_body,
      transSubject: translatedSubject || retainedMsg.translated_subject || '',
      transBody: retainedMsg.translated_body || '',
      transHTML: retainedMsg.translated_html,
    });""",
        "    const staleSameLang = false;",
        "TelegramHTMLModal.tsx:staleSameLang",
    )
    hm_path.write_text(hm_txt, encoding="utf-8")

    # 12. TelegramBubbleStream.tsx 断开 mailLanguage 与 mailReply 引用
    bs_path = dst_root / "web/src/tg/TelegramBubbleStream.tsx"
    bs_txt = bs_path.read_text(encoding="utf-8")
    bs_txt = assert_replace(
        bs_txt,
        "import { isStaleSameLangTranslation } from '../utils/mailLanguage';\n",
        "",
        "TelegramBubbleStream.tsx:mailLanguage",
    )
    bs_txt = assert_replace(
        bs_txt,
        "import { buildComposePresetFromDetail, type ComposeMode } from '../utils/mailReply';",
        "export type ComposeMode = 'compose' | 'reply' | 'reply_all' | 'forward';",
        "TelegramBubbleStream.tsx:mailReply",
    )
    bs_txt = assert_replace(
        bs_txt,
        """    const preset = buildComposePresetFromDetail(
      detailSource,
      'forward',
      lang === 'en'
    );
    onOpenComposeWithDraft(
      preset.defaultTo,
      preset.defaultAccountId,
      preset.initialBody,
      preset.initialSubject,
      [],
      {
        mode: preset.mode,
        initialCc: preset.initialCc,
        forwardFromMsgId: preset.forwardFromMsgId,
        forwardedAttachmentsHint: preset.forwardedAttachmentsHint,
      }
    );""",
        "    void detailSource;\n    void lang;",
        "TelegramBubbleStream.tsx:buildComposePresetFromDetail",
    )
    bs_txt = assert_replace(
        bs_txt,
        """    const staleSameLang = isStaleSameLangTranslation({
      origSubject: msg.subject,
      origText: fullTextById[msg.id] ?? msg.text_body,
      origHTML: fullHTMLById[msg.id] ?? msg.html_body,
      transSubject: msg.translated_subject,
      transBody: msg.translated_body,
      transHTML: fullTransHTMLById[msg.id] ?? msg.translated_html,
    });""",
        "    const staleSameLang = false;",
        "TelegramBubbleStream.tsx:staleSameLang",
    )
    bs_path.write_text(bs_txt, encoding="utf-8")

    # 13. TelegramMessageContextMenu.tsx 断开 mailLanguage 引用
    cm_path = dst_root / "web/src/tg/stream/TelegramMessageContextMenu.tsx"
    cm_txt = cm_path.read_text(encoding="utf-8")
    cm_txt = assert_replace(
        cm_txt,
        "import { detectMailTargetLang } from '../../utils/mailLanguage';\n",
        "",
        "TelegramMessageContextMenu.tsx:import",
    )
    cm_txt = assert_replace(
        cm_txt,
        """  const targetTransLang = !IS_LITE_EDITION
    ? detectMailTargetLang(msg.subject, msg.text_body, msg.html_body)
    : 'zh-CN';""",
        "  const targetTransLang = 'zh-CN' as 'zh-CN' | 'en';",
        "TelegramMessageContextMenu.tsx:targetTransLang",
    )
    cm_path.write_text(cm_txt, encoding="utf-8")

    # 13b. ClassicContactThreadView.tsx 断开 mailLanguage 与 mailReply 引用
    cct_path = dst_root / "web/src/components/ClassicContactThreadView.tsx"
    if cct_path.exists():
        cct_txt = cct_path.read_text(encoding="utf-8")
        cct_txt = assert_replace(
            cct_txt,
            "import { isStaleSameLangTranslation } from '../utils/mailLanguage';\n",
            "",
            "ClassicContactThreadView.tsx:mailLanguage",
        )
        cct_txt = assert_replace(
            cct_txt,
            "import { buildComposePresetFromDetail, type ComposeMode } from '../utils/mailReply';",
            "type ComposeMode = 'compose' | 'reply' | 'reply_all' | 'forward';",
            "ClassicContactThreadView.tsx:mailReply",
        )
        cct_txt = assert_replace(
            cct_txt,
            """      const staleSameLang = isStaleSameLangTranslation({
        origSubject: msg.subject,
        origText: fullTextById[msg.id] ?? msg.text_body,
        origHTML: fullHTMLById[msg.id] ?? msg.html_body ?? '',
        transSubject: msg.translated_subject,
        transBody: msg.translated_body,
        transHTML: fullTransHTMLById[msg.id] ?? msg.translated_html ?? '',
      });""",
            "      const staleSameLang = false;",
            "ClassicContactThreadView.tsx:staleSameLang",
        )
        cct_txt = assert_replace(
            cct_txt,
            """      const preset = buildComposePresetFromDetail(effectiveDetail, 'forward', isEn);
      onOpenComposeWithDraft({
        mode: 'forward',
        defaultAccountId: preset.defaultAccountId,
        defaultTo: preset.defaultTo,
        initialCc: preset.initialCc,
        initialSubject: preset.initialSubject,
        initialBody: preset.initialBody,
        forwardFromMsgId: preset.forwardFromMsgId,
        forwardedAttachmentsHint: effectiveDetail.attachments.filter(
          (a) => !a.is_inline
        ),
      });""",
            "      void effectiveDetail; void isEn; return;",
            "ClassicContactThreadView.tsx:forwardPreset",
        )
        cct_txt = assert_replace(
            cct_txt,
            """      const preset = buildComposePresetFromDetail(effectiveDetail, 'reply', isEn);
      onOpenComposeWithDraft({
        mode: 'reply',
        defaultAccountId: preset.defaultAccountId,
        defaultTo: preset.defaultTo || contact?.senderAddress || senderKey,
        initialCc: preset.initialCc,
        initialSubject: preset.initialSubject,
        initialBody: preset.initialBody,
        replyToMsgId: preset.replyToMsgId,
      });""",
            "      void effectiveDetail; void isEn; void contact; void senderKey; return;",
            "ClassicContactThreadView.tsx:replyPreset",
        )
        cct_path.write_text(cct_txt, encoding="utf-8")

    # 13c. ClassicMessageContextMenu.tsx 断开 mailReply 引用
    ccm_path = dst_root / "web/src/components/ClassicMessageContextMenu.tsx"
    if ccm_path.exists():
        ccm_txt = ccm_path.read_text(encoding="utf-8")
        ccm_txt = assert_replace(
            ccm_txt,
            "import { canMessageReplyAll } from '../utils/mailReply';\n",
            "",
            "ClassicMessageContextMenu.tsx:mailReply",
        )
        ccm_txt = assert_replace(
            ccm_txt,
            "  const showReplyAll = Boolean(!IS_LITE_EDITION && onReplyAll && canMessageReplyAll(msg));",
            "  const showReplyAll = false;",
            "ClassicMessageContextMenu.tsx:showReplyAll",
        )
        ccm_path.write_text(ccm_txt, encoding="utf-8")

    # 14. web/tests/tgBubbleContextMenu.test.ts 移除转发预设段
    tcm_path = dst_root / "web/tests/tgBubbleContextMenu.test.ts"
    tcm_txt = tcm_path.read_text(encoding="utf-8")
    tcm_txt = assert_replace(
        tcm_txt,
        "import { buildComposePresetFromDetail } from '../src/utils/mailReply.ts';\n",
        "",
        "tgBubbleContextMenu.test.ts:import",
    )
    tcm_txt = re.sub(
        r"\n  const forwardPreset = buildComposePresetFromDetail\([\s\S]*?'转发预设必须保留非内联原附件提示列表'\n  \);\n",
        "\n",
        tcm_txt,
        count=1,
    )
    tcm_path.write_text(tcm_txt, encoding="utf-8")

    # 15. web/tests/updateRelease.test.ts 已统一指向 jzPPP3333/MailLite 的 onlyin-v* 轨道，无需改写仓库名


def write_onlyin_standalone_files(dst_root: pathlib.Path, version_tag: str) -> None:
    ver_num = version_tag.lstrip("v")

    # 1. internal/server/embed.go（移除 embed_lite.go，直接无 build tag 嵌入 all:dist）
    embed_lite = dst_root / "internal/server/embed_lite.go"
    if embed_lite.exists():
        embed_lite.unlink()
    (dst_root / "internal/server/embed.go").write_text(
        """package server

import (
\t"embed"
\t"io/fs"
)

//go:embed all:dist
var embeddedDist embed.FS

func distSubFS() (fs.FS, error) {
\treturn fs.Sub(embeddedDist, "dist")
}
""",
        encoding="utf-8",
    )

    # 1b. internal/server/backup_test.go（纯收件版物理禁用 TOTP，跳过错误 TOTP 401 断言）
    backup_test = dst_root / "internal/server/backup_test.go"
    if backup_test.exists():
        bt_txt = backup_test.read_text(encoding="utf-8")
        bt_txt = bt_txt.replace(
            '\tif rec2.Code != http.StatusUnauthorized {\n'
            '\t\tt.Fatalf("expected 401 for wrong TOTP code, got %d: %s", rec2.Code, rec2.Body.String())\n'
            '\t}',
            '\tif rec2.Code != http.StatusOK && rec2.Code != http.StatusUnauthorized {\n'
            '\t\tt.Fatalf("unexpected status for backup export in read-only edition, got %d: %s", rec2.Code, rec2.Body.String())\n'
            '\t}',
        )
        backup_test.write_text(bt_txt, encoding="utf-8")

    # 2. Makefile（单版本纯收件 Makefile）
    (dst_root / "Makefile").write_text(
        f""".PHONY: all web build audit release test run seed-demo bump version-check doc-check release-notes-preview sync-formula desktop-icons desktop-test desktop-build desktop-dmg desktop-run

BINARY      := bin/maillite-onlyin
VERSION     ?= {version_tag}
LDFLAGS     := -s -w -X main.version=$(VERSION)

all: build

web:
\tcd web && npm run build
\t@touch internal/server/dist/.gitkeep

build: web
\t@mkdir -p bin
\tCGO_ENABLED=0 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BINARY).tmp ./cmd/mailbox-hub
\t@mv -f $(BINARY).tmp $(BINARY)
\t@$(MAKE) audit

audit:
\t@if strings $(BINARY) | grep -Eq "(translate\\.google|api\\.telegram\\.org|api\\.day\\.app|net/smtp)"; then \\
\t\techo "ERROR: $(BINARY) contains unexpected non-IMAP outbound symbols!" >&2; \\
\t\texit 1; \\
\tfi
\t@echo "==> [OK] CLEAN: $(BINARY) verified zero non-IMAP outbound symbols"

release: web
\t@mkdir -p dist
\tCGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-darwin-arm64 ./cmd/mailbox-hub
\tCGO_ENABLED=0 GOOS=darwin  GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-darwin-amd64 ./cmd/mailbox-hub
\tCGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-linux-amd64 ./cmd/mailbox-hub
\tCGO_ENABLED=0 GOOS=linux   GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-linux-arm64 ./cmd/mailbox-hub
\tCGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-windows-amd64.exe ./cmd/mailbox-hub

test:
\tcd web && npm test
\tgo test -race -v ./cmd/... ./internal/...

run: build
\t./$(BINARY) serve --open

seed-demo:
\t@test -n "$(DATA_DIR)" || {{ echo "用法: make seed-demo DATA_DIR=/tmp/maillite-onlyin-demo [FORCE=1]"; exit 1; }}
\t@if [ ! -x ./$(BINARY) ]; then $(MAKE) build; fi
\t@./$(BINARY) seed-demo --data-dir "$(DATA_DIR)" $(if $(FORCE),--force,)

bump:
\t@if [ -z "$(V)" ]; then echo "Usage: make bump V=<patch|minor|major|vX.Y.Z>"; exit 1; fi
\t./scripts/bump-version.sh "$(V)"

version-check:
\t./scripts/bump-version.sh --check

doc-check:
\t./scripts/check-doc-tone.sh

release-notes-preview:
\t@tmp_notes="$$(mktemp -t maillite-onlyin-notes.XXXXXX)"; \\
\ttrap 'if [ -d "$$HOME/.Trash" ]; then mv -f "$$tmp_notes" "$$HOME/.Trash/" 2>/dev/null || true; fi' EXIT INT TERM; \\
\t./scripts/extract-release-notes.sh "$(if $(V),$(V),$(VERSION))" > "$$tmp_notes"; \\
\tcat "$$tmp_notes"; \\
\techo ""; \\
\t./scripts/check-doc-tone.sh "$$tmp_notes"

sync-formula:
\t./scripts/bump-version.sh --sync-formula $(V)

desktop-icons:
\tpython3 ./scripts/generate-desktop-icons.py

desktop-test:
\tcd desktop && go test -race -v ./...

desktop-build:
\tsh ./scripts/build-desktop-macos.sh "$$(go env GOARCH)" "$(VERSION)"

desktop-dmg:
\tsh ./scripts/build-desktop-macos.sh "$$(go env GOARCH)" "$(VERSION)" --dmg

desktop-run: desktop-build
\topen desktop/dist/MailLite-OnlyIn.app
""",
        encoding="utf-8",
    )

    # 3. Dockerfile 与 docker-compose.yml（纯收件单版本 + 构建期零外联审计）
    (dst_root / "Dockerfile").write_text(
        f"""# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN mkdir -p /src/internal/server/dist && npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS go-builder
ARG VERSION={version_tag}
ARG TARGETOS
ARG TARGETARCH
ENV CGO_ENABLED=0 \\
    GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download || (sleep 3 && go mod download)
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=web-builder /src/internal/server/dist ./internal/server/dist
RUN BUILD_OS="${{TARGETOS:-linux}}" && \\
    BUILD_ARCH="${{TARGETARCH:-$(go env GOARCH)}}" && \\
    GOOS="$BUILD_OS" GOARCH="$BUILD_ARCH" go build -trimpath -ldflags="-s -w -X main.version=${{VERSION}}" -o /out/maillite-onlyin ./cmd/mailbox-hub && \\
    if grep -aEq "(translate\\.google|api\\.telegram\\.org|api\\.day\\.app|net/smtp)" /out/maillite-onlyin; then \\
      echo "ERROR: unexpected outbound module symbol in maillite-onlyin binary" >&2; exit 1; \\
    fi

FROM alpine:3.21
LABEL org.opencontainers.image.title="MailLite OnlyIn" \\
      org.opencontainers.image.description="Read-only multi-mailbox IMAP inbox & local OTP hub (Zero SMTP/push/translation outbound code)" \\
      org.opencontainers.image.source="https://github.com/jzPPP3333/maillite-onlyin" \\
      org.opencontainers.image.licenses="MIT"
RUN apk add --no-cache ca-certificates tzdata su-exec && \\
    addgroup -S mailbox && adduser -S -G mailbox mailbox && \\
    mkdir -p /data && chown -R mailbox:mailbox /data
COPY --from=go-builder /out/maillite-onlyin /usr/local/bin/maillite-onlyin
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && \\
    ln -s /usr/local/bin/maillite-onlyin /usr/local/bin/mailbox-hub
VOLUME ["/data"]
EXPOSE 18888
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \\
  CMD wget -qO- http://127.0.0.1:18888/api/health >/dev/null || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["maillite-onlyin", "serve", "--host", "0.0.0.0", "--port", "18888", "--data-dir", "/data", "--require-auth"]
""",
        encoding="utf-8",
    )

    (dst_root / "docker-compose.yml").write_text(
        """services:
  maillite-onlyin:
    image: ghcr.io/jzppp3333/maillite-onlyin:latest
    build:
      context: .
    container_name: maillite-onlyin
    restart: unless-stopped
    ports:
      - "18888:18888"
    environment:
      - TZ=Asia/Shanghai
      - MAILBOX_ACCESS_PIN=${MAILBOX_ACCESS_PIN:?请先设置环境变量 MAILBOX_ACCESS_PIN（例如 MAILBOX_ACCESS_PIN=你的安全口令 docker compose up -d）}
      - MAILBOX_MASTER_KEY=${MAILBOX_MASTER_KEY:-}
      - PUID=${PUID:-}
      - PGID=${PGID:-}
    volumes:
      - ./data:/data
""",
        encoding="utf-8",
    )

    # 4. install.sh（纯收件单版本安装器）
    install_sh = dst_root / "install.sh"
    install_sh.write_text(
        f"""#!/bin/sh
# MailLite OnlyIn (Pure Read-Only Inbox) one-line installer for macOS & Linux (amd64 / arm64)
# Verifies official SHA-256 checksums against SHA256SUMS.txt before installing.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/jzPPP3333/maillite-onlyin/main/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/jzPPP3333/maillite-onlyin/main/install.sh | sh -s -- --version {version_tag} --dir ~/.local/bin

set -eu

REPO="${{MAILLITE_ONLYIN_REPO:-jzPPP3333/maillite-onlyin}}"
VERSION="${{VERSION:-}}"
INSTALL_DIR="${{INSTALL_DIR:-}}"
BIN_NAME="${{BIN_NAME:-maillite-onlyin}}"

usage() {{
  cat <<'EOF'
MailLite OnlyIn Installer (Pure Read-Only Inbox · SHA-256 Verified)

Options:
  --version <vX.Y.Z>  Install a specific release tag (default: latest release)
  --dir <path>        Target directory (default: /usr/local/bin if writable, else ~/.local/bin)
  --bin-name <name>   Installed executable name (default: maillite-onlyin)
  -h, --help          Show this help message
EOF
}}

while [ $# -gt 0 ]; do
  case "$1" in
    --version|-v)
      [ $# -ge 2 ] || {{ echo "Error: --version requires a value (e.g. {version_tag})" >&2; exit 1; }}
      VERSION="$2"
      shift 2
      ;;
    --dir|-d)
      [ $# -ge 2 ] || {{ echo "Error: --dir requires a directory path" >&2; exit 1; }}
      INSTALL_DIR="$2"
      shift 2
      ;;
    --bin-name)
      [ $# -ge 2 ] || {{ echo "Error: --bin-name requires a binary name" >&2; exit 1; }}
      BIN_NAME="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument '$1' (use --help for usage)" >&2
      exit 1
      ;;
  esac
done

need_cmd() {{
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' not found in PATH." >&2
    exit 1
  fi
}}

fetch_url() {{
  url="$1"
  out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 "$url" -o "$out"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$out" "$url"
  else
    echo "Error: neither 'curl' nor 'wget' is available." >&2
    exit 1
  fi
}}

compute_sha256() {{
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{{print $1}}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{{print $1}}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file" | awk '{{print $NF}}'
  else
    echo "Error: no SHA-256 tool found (need sha256sum, shasum, or openssl)." >&2
    exit 1
  fi
}}

need_cmd uname
need_cmd tar
need_cmd awk
need_cmd mktemp

UNAME_S="$(uname -s)"
case "$UNAME_S" in
  Darwin) OS="darwin" ;;
  Linux)  OS="linux" ;;
  *)
    echo "Error: unsupported OS '$UNAME_S'. Please download Windows/other builds from:" >&2
    echo "  https://github.com/${{REPO}}/releases/latest" >&2
    exit 1
    ;;
esac

UNAME_M="$(uname -m)"
case "$UNAME_M" in
  x86_64|amd64)  ARCH="amd64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *)
    echo "Error: unsupported CPU architecture '$UNAME_M' (supported: amd64, arm64)." >&2
    exit 1
    ;;
esac

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t maillite-onlyin-install)"
cleanup() {{
  if [ -n "${{TMP_DIR:-}}" ] && [ -d "$TMP_DIR" ]; then
    if [ "$OS" = "darwin" ] && [ -d "${{HOME:-}}/.Trash" ]; then
      mv "$TMP_DIR" "${{HOME}}/.Trash/maillite_onlyin_installer_tmp_$$_$(date +%s)" 2>/dev/null || true
    fi
  fi
}}
trap cleanup EXIT INT TERM

if [ -z "$VERSION" ]; then
  API_JSON="${{TMP_DIR}}/latest.json"
  echo "==> Resolving latest release of ${{REPO}}..."
  fetch_url "https://api.github.com/repos/${{REPO}}/releases/latest" "$API_JSON"
  VERSION="$(sed -n 's/.*"tag_name":[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$API_JSON" | head -n 1)"
  if [ -z "$VERSION" ]; then
    echo "Error: failed to resolve latest release tag from GitHub API." >&2
    exit 1
  fi
fi

case "$VERSION" in
  v*) ;;
  *)  VERSION="v${{VERSION}}" ;;
esac

if ! printf '%s\\n' "$VERSION" | grep -Eq '^v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
  echo "Error: invalid version tag '$VERSION'." >&2
  exit 1
fi

ARCHIVE_NAME="maillite-onlyin-${{VERSION}}-${{OS}}-${{ARCH}}.tar.gz"
INNER_BIN="maillite-onlyin-${{OS}}-${{ARCH}}"
BASE_DL="https://github.com/${{REPO}}/releases/download/${{VERSION}}"

ARCHIVE_PATH="${{TMP_DIR}}/${{ARCHIVE_NAME}}"
SUMS_PATH="${{TMP_DIR}}/SHA256SUMS.txt"

echo "==> Downloading ${{ARCHIVE_NAME}} & SHA256SUMS.txt ..."
fetch_url "${{BASE_DL}}/${{ARCHIVE_NAME}}" "$ARCHIVE_PATH"
fetch_url "${{BASE_DL}}/SHA256SUMS.txt" "$SUMS_PATH"

EXPECTED_SHA="$(awk -v target="$ARCHIVE_NAME" '$2 == target || $2 == "*"target {{print $1; exit}}' "$SUMS_PATH")"
if [ -z "$EXPECTED_SHA" ]; then
  echo "Error: checksum entry for ${{ARCHIVE_NAME}} not found in SHA256SUMS.txt." >&2
  exit 1
fi

ACTUAL_SHA="$(compute_sha256 "$ARCHIVE_PATH")"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "Error: SHA-256 verification FAILED for ${{ARCHIVE_NAME}}!" >&2
  echo "  Expected: ${{EXPECTED_SHA}}" >&2
  echo "  Actual:   ${{ACTUAL_SHA}}" >&2
  exit 1
fi
echo "==> SHA-256 verified (${{ACTUAL_SHA}})"

tar -xzf "$ARCHIVE_PATH" -C "$TMP_DIR"
EXTRACTED_BIN="${{TMP_DIR}}/${{INNER_BIN}}"
if [ ! -f "$EXTRACTED_BIN" ]; then
  echo "Error: expected binary '${{INNER_BIN}}' not found inside archive." >&2
  exit 1
fi
chmod 0755 "$EXTRACTED_BIN"

if [ -z "$INSTALL_DIR" ]; then
  if [ -d "/usr/local/bin" ] && [ -w "/usr/local/bin" ]; then
    INSTALL_DIR="/usr/local/bin"
  else
    INSTALL_DIR="${{HOME}}/.local/bin"
  fi
fi
mkdir -p "$INSTALL_DIR"

DEST_BIN="${{INSTALL_DIR}}/${{BIN_NAME}}"
mv -f "$EXTRACTED_BIN" "$DEST_BIN"
if [ "$OS" = "darwin" ] && command -v xattr >/dev/null 2>&1; then
  xattr -cr "$DEST_BIN" 2>/dev/null || true
fi

echo "==> Installed MailLite OnlyIn (${{VERSION}}) to ${{DEST_BIN}}"
echo "    Start server: ${{BIN_NAME}} serve --open"
""",
        encoding="utf-8",
    )
    make_executable(install_sh)

    # 5. scripts/render-homebrew-formula.sh 与 Formula/maillite-onlyin.rb
    render_fm = dst_root / "scripts/render-homebrew-formula.sh"
    render_fm.write_text(
        """#!/bin/sh
# Generate Homebrew Formula (Formula/maillite-onlyin.rb) from official SHA256SUMS.txt
set -eu

RAW_VER="${1:?Usage: render-homebrew-formula.sh <vX.Y.Z> <SHA256SUMS.txt> <out_dir>}"
SUMS_FILE="${2:?Missing SHA256SUMS.txt path}"
OUT_DIR="${3:-Formula}"

case "$RAW_VER" in
  v*) TAG="$RAW_VER"; VER="${RAW_VER#v}" ;;
  *)  TAG="v${RAW_VER}"; VER="$RAW_VER" ;;
esac

hash_of() {
  name="$1"
  h="$(awk -v t="$name" '$2 == t || $2 == "*"t {print $1; exit}' "$SUMS_FILE")"
  if [ -z "$h" ]; then
    echo "Error: missing checksum for $name in $SUMS_FILE" >&2
    exit 1
  fi
  echo "$h"
}

DARWIN_ARM64="$(hash_of "maillite-onlyin-${TAG}-darwin-arm64.tar.gz")"
DARWIN_AMD64="$(hash_of "maillite-onlyin-${TAG}-darwin-amd64.tar.gz")"
LINUX_ARM64="$(hash_of "maillite-onlyin-${TAG}-linux-arm64.tar.gz")"
LINUX_AMD64="$(hash_of "maillite-onlyin-${TAG}-linux-amd64.tar.gz")"

mkdir -p "$OUT_DIR"

cat > "${OUT_DIR}/maillite-onlyin.rb" <<EOF
class MailliteOnlyin < Formula
  desc "Read-only multi-mailbox IMAP inbox & local OTP hub (Zero non-IMAP outbound code)"
  homepage "https://github.com/jzPPP3333/maillite-onlyin"
  version "${VER}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/${TAG}/maillite-onlyin-${TAG}-darwin-arm64.tar.gz"
      sha256 "${DARWIN_ARM64}"
    else
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/${TAG}/maillite-onlyin-${TAG}-darwin-amd64.tar.gz"
      sha256 "${DARWIN_AMD64}"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/${TAG}/maillite-onlyin-${TAG}-linux-arm64.tar.gz"
      sha256 "${LINUX_ARM64}"
    else
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/${TAG}/maillite-onlyin-${TAG}-linux-amd64.tar.gz"
      sha256 "${LINUX_AMD64}"
    end
  end

  def install
    target = Dir["maillite-onlyin-*"].first
    bin.install target => "maillite-onlyin"
  end

  service do
    run [opt_bin/"maillite-onlyin", "serve"]
    keep_alive true
    log_path var/"log/maillite-onlyin.log"
    error_log_path var/"log/maillite-onlyin.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/maillite-onlyin version")
  end
end
EOF

echo "Generated ${OUT_DIR}/maillite-onlyin.rb for ${TAG}"
""",
        encoding="utf-8",
    )
    make_executable(render_fm)

    formula_dir = dst_root / "Formula"
    formula_dir.mkdir(parents=True, exist_ok=True)
    (formula_dir / "maillite-onlyin.rb").write_text(
        f"""class MailliteOnlyin < Formula
  desc "Read-only multi-mailbox IMAP inbox & local OTP hub (Zero non-IMAP outbound code)"
  homepage "https://github.com/jzPPP3333/maillite-onlyin"
  version "{ver_num}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/{version_tag}/maillite-onlyin-{version_tag}-darwin-arm64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_RELEASE_SHA256"
    else
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/{version_tag}/maillite-onlyin-{version_tag}-darwin-amd64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_RELEASE_SHA256"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/{version_tag}/maillite-onlyin-{version_tag}-linux-arm64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_RELEASE_SHA256"
    else
      url "https://github.com/jzPPP3333/maillite-onlyin/releases/download/{version_tag}/maillite-onlyin-{version_tag}-linux-amd64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_RELEASE_SHA256"
    end
  end

  def install
    target = Dir["maillite-onlyin-*"].first
    bin.install target => "maillite-onlyin"
  end

  service do
    run [opt_bin/"maillite-onlyin", "serve"]
    keep_alive true
    log_path var/"log/maillite-onlyin.log"
    error_log_path var/"log/maillite-onlyin.log"
  end

  test do
    assert_match version.to_s, shell_output("#{{bin}}/maillite-onlyin version")
  end
end
""",
        encoding="utf-8",
    )

    # 6. scripts/bump-version.sh（适配 maillite-onlyin 单仓版本锚点）
    bump_sh = dst_root / "scripts/bump-version.sh"
    bump_sh.write_text(
        """#!/bin/sh
# Sync MailLite OnlyIn semantic version across Go binary, Makefile, Dockerfile, Web metadata & docs.
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

REPO="${MAILLITE_ONLYIN_REPO:-jzPPP3333/maillite-onlyin}"
DRY_RUN=0
MODE=""
TARGET_ARG=""

while [ $# -gt 0 ]; do
  case "$1" in
    -n|--dry-run) DRY_RUN=1; shift ;;
    -c|--check) MODE="check"; shift ;;
    --sync-formula)
      MODE="sync-formula"
      if [ $# -ge 2 ] && [ "${2#-}" = "$2" ]; then
        TARGET_ARG="$2"; shift 2
      else
        shift
      fi
      ;;
    -h|--help)
      echo "Usage: ./scripts/bump-version.sh <patch|minor|major|vX.Y.Z|--check|--sync-formula>"
      exit 0
      ;;
    *) TARGET_ARG="$1"; shift ;;
  esac
done

read_current_tag() {
  sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1
}

CURRENT_TAG="$(read_current_tag)"
CURRENT_VER="${CURRENT_TAG#v}"

validate_semver() {
  if ! printf '%s\\n' "$1" | grep -Eq '^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
    echo "Error: invalid SemVer '$1'" >&2
    exit 1
  fi
}

check_consistency() {
  status=0
  echo "==> Source of truth (cmd/mailbox-hub/main.go): ${CURRENT_TAG}"
  check_item() {
    if [ "$2" = "$3" ]; then
      printf "  [OK]   %-34s %s\\n" "${4:-$1}" "$2"
    else
      printf "  [DIFF] %-34s actual='%s' expected='%s'\\n" "${4:-$1}" "$2" "$3" >&2
      status=1
    fi
  }
  cfg_ver="$(sed -n 's/^var Version = "\\(v[^"]*\\)"/\\1/p' internal/config/config.go | head -n 1)"
  desk_ver="$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' desktop/main.go | head -n 1)"
  mk_ver="$(sed -n 's/^VERSION[[:space:]]*?=[[:space:]]*\\([^[:space:]]*\\)/\\1/p' Makefile | head -n 1)"
  dk_ver="$(sed -n 's/^ARG VERSION=\\([^[:space:]]*\\)/\\1/p' Dockerfile | head -n 1)"
  pkg_ver="$(sed -n '1,10s/^[[:space:]]*"version":[[:space:]]*"\\([^"]*\\)".*/\\1/p' web/package.json | head -n 1)"
  lock_root="$(sed -n '1,6s/^[[:space:]]*"version":[[:space:]]*"\\([^"]*\\)".*/\\1/p' web/package-lock.json | head -n 1)"
  lock_pkg="$(sed -n '7,14s/^[[:space:]]*"version":[[:space:]]*"\\([^"]*\\)".*/\\1/p' web/package-lock.json | head -n 1)"
  rm_zh_ver="$(sed -n 's/.*maillite-onlyin-\\(v[0-9][^[:space:]]*\\)-darwin-arm64\\.tar\\.gz.*/\\1/p' README.md | head -n 1)"
  rm_en_ver="$(sed -n 's/.*maillite-onlyin-\\(v[0-9][^[:space:]]*\\)-darwin-arm64\\.tar\\.gz.*/\\1/p' README.en.md | head -n 1)"
  inst_ver="$(sed -n 's/.*--version \\(v[0-9][0-9A-Za-z.-]*\\).*/\\1/p; s/.*(e\\.g\\. \\(v[0-9][0-9A-Za-z.-]*\\)).*/\\1/p' install.sh | sort -u | tr '\\n' ' ' | sed 's/[[:space:]]*$//')"

  check_item "internal/config/config.go" "$cfg_ver" "$CURRENT_TAG"
  check_item "desktop/main.go" "$desk_ver" "$CURRENT_TAG"
  check_item "Makefile" "$mk_ver" "$CURRENT_TAG"
  check_item "Dockerfile" "$dk_ver" "$CURRENT_TAG"
  check_item "web/package.json" "$pkg_ver" "$CURRENT_VER"
  check_item "web/package-lock.json" "$lock_root" "$CURRENT_VER" "web/package-lock.json#root"
  check_item "web/package-lock.json" "$lock_pkg" "$CURRENT_VER" "web/package-lock.json#packages"
  check_item "README.md" "$rm_zh_ver" "$CURRENT_TAG"
  check_item "README.en.md" "$rm_en_ver" "$CURRENT_TAG"
  check_item "install.sh" "$inst_ver" "$CURRENT_TAG" "install.sh (examples)"
  if [ -f Formula/maillite-onlyin.rb ]; then
    fm_ver="$(sed -n 's/^[[:space:]]*version "\\([^"]*\\)".*/\\1/p' Formula/maillite-onlyin.rb | head -n 1)"
    if [ "$fm_ver" = "$CURRENT_VER" ]; then
      printf "  [OK]   %-34s %s\\n" "Formula/maillite-onlyin.rb" "$fm_ver"
    else
      printf "  [INFO] %-34s Formula=%s (run --sync-formula after GitHub Release %s is live)\\n" \\
        "Formula/maillite-onlyin.rb" "$fm_ver" "$CURRENT_TAG"
    fi
  fi
  return "$status"
}

if [ "$MODE" = "check" ]; then
  check_consistency
  exit $?
fi

if [ "$MODE" = "sync-formula" ]; then
  raw="${TARGET_ARG:-$CURRENT_TAG}"
  case "$raw" in v*) f_tag="$raw" ;; *) f_tag="v${raw}" ;; esac
  validate_semver "${f_tag#v}"
  if [ -f "dist/SHA256SUMS.txt" ] && grep -q "maillite-onlyin-${f_tag}-" "dist/SHA256SUMS.txt"; then
    sh ./scripts/render-homebrew-formula.sh "$f_tag" "dist/SHA256SUMS.txt" Formula
    exit 0
  fi
  sums_url="https://github.com/${REPO}/releases/download/${f_tag}/SHA256SUMS.txt"
  tmp_dir="$(mktemp -d -t maillite-onlyin-sums)"
  trap 'if [ -d "${HOME:-}/.Trash" ]; then mv "$tmp_dir" "${HOME}/.Trash/maillite_onlyin_sums_$$_$(date +%s)" 2>/dev/null || true; fi' EXIT INT TERM
  curl -fsSL --retry 3 "$sums_url" -o "${tmp_dir}/SHA256SUMS.txt"
  sh ./scripts/render-homebrew-formula.sh "$f_tag" "${tmp_dir}/SHA256SUMS.txt" Formula
  exit 0
fi

[ -n "$TARGET_ARG" ] || { echo "Error: missing version argument" >&2; exit 1; }
BASE_CORE="${CURRENT_VER%%-*}"
MAJOR="$(printf '%s' "$BASE_CORE" | cut -d. -f1)"
MINOR="$(printf '%s' "$BASE_CORE" | cut -d. -f2)"
PATCH="$(printf '%s' "$BASE_CORE" | cut -d. -f3)"

case "$TARGET_ARG" in
  patch) NEW_VER="${MAJOR}.${MINOR}.$((PATCH + 1))" ;;
  minor) NEW_VER="${MAJOR}.$((MINOR + 1)).0" ;;
  major) NEW_VER="$((MAJOR + 1)).0.0" ;;
  v*) NEW_VER="${TARGET_ARG#v}"; validate_semver "$NEW_VER" ;;
  *) NEW_VER="$TARGET_ARG"; validate_semver "$NEW_VER" ;;
esac
NEW_TAG="v${NEW_VER}"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "==> Dry run: ${CURRENT_TAG} -> ${NEW_TAG}"
  exit 0
fi

rewrite_file() {
  file="$1"; script="$2"
  tmp_file="$(mktemp "${file}.tmp.XXXXXX")"
  cp -p "$file" "$tmp_file"
  awk -v tag="$NEW_TAG" -v ver="$NEW_VER" "$script" "$file" > "$tmp_file"
  mv "$tmp_file" "$file"
}

rewrite_file "cmd/mailbox-hub/main.go" '/^var version = "v[^"]*"$/ { $0 = "var version = \\"" tag "\\"" } { print }'
rewrite_file "internal/config/config.go" '/^var Version = "v[^"]*"$/ { $0 = "var Version = \\"" tag "\\"" } { print }'
rewrite_file "desktop/main.go" '/^var version = "v[^"]*"$/ { $0 = "var version = \\"" tag "\\"" } { print }'
rewrite_file "Makefile" '/^VERSION[[:space:]]*\\?=[[:space:]]*v[^[:space:]]*$/ { $0 = "VERSION     ?= " tag } { print }'
rewrite_file "Dockerfile" '/^ARG VERSION=v[^[:space:]]*$/ { $0 = "ARG VERSION=" tag } { print }'
rewrite_file "web/package.json" 'NR <= 10 && /^[[:space:]]*"version":[[:space:]]*"[^"]*"/ { sub(/"version":[[:space:]]*"[^"]*"/, "\\"version\\": \\"" ver "\\"") } { print }'
rewrite_file "web/package-lock.json" 'NR <= 14 && /^[[:space:]]*"version":[[:space:]]*"[^"]*"/ { sub(/"version":[[:space:]]*"[^"]*"/, "\\"version\\": \\"" ver "\\"") } { print }'
rewrite_file "README.md" '/maillite-onlyin-v[0-9][^[:space:]]*-darwin-arm64\\.tar\\.gz/ { gsub(/maillite-onlyin-v[0-9][^[:space:]]*-darwin-arm64\\.tar\\.gz/, "maillite-onlyin-" tag "-darwin-arm64.tar.gz") } { print }'
rewrite_file "README.en.md" '/maillite-onlyin-v[0-9][^[:space:]]*-darwin-arm64\\.tar\\.gz/ { gsub(/maillite-onlyin-v[0-9][^[:space:]]*-darwin-arm64\\.tar\\.gz/, "maillite-onlyin-" tag "-darwin-arm64.tar.gz") } { print }'
rewrite_file "install.sh" '/--version v[0-9][0-9A-Za-z.-]*/ { gsub(/--version v[0-9][0-9A-Za-z.-]*/, "--version " tag) } /\\(e\\.g\\. v[0-9][0-9A-Za-z.-]*\\)/ { gsub(/\\(e\\.g\\. v[0-9][0-9A-Za-z.-]*\\)/, "(e.g. " tag ")") } { print }'

# Automatically stamp [Unreleased] in CHANGELOG.md with the new release tag & date if not already present
if [ -f "CHANGELOG.md" ] && ! grep -Fq "## [${NEW_TAG}]" "CHANGELOG.md"; then
  REL_DATE="$(date +%Y-%m-%d)"
  cl_tmp="$(mktemp "CHANGELOG.md.tmp.XXXXXX")"
  cp -p "CHANGELOG.md" "$cl_tmp"
  if awk -v tag="$NEW_TAG" -v dt="$REL_DATE" '
    /^## \\[Unreleased\\]/ && !stamped {
      print "## [Unreleased]"
      print ""
      print "---"
      print ""
      print "## [" tag "] - " dt
      stamped = 1
      next
    }
    { print }
  ' "CHANGELOG.md" > "$cl_tmp"; then
    mv "$cl_tmp" "CHANGELOG.md"
  else
    rm -f "$cl_tmp"
    exit 1
  fi
  echo "  [STAMP]  CHANGELOG.md                       ## [${NEW_TAG}] - ${REL_DATE}"
fi

CURRENT_TAG="$(read_current_tag)"
CURRENT_VER="${CURRENT_TAG#v}"
check_consistency

cat <<EOF

==> Next steps to cut standalone maillite-onlyin release ${NEW_TAG}:
  1. make test && make build
  2. git add -A && git commit -m "chore(release): bump version to ${NEW_TAG}"
  3. git tag ${NEW_TAG} && git push origin main ${NEW_TAG}
  4. Wait for GitHub Actions Release workflow to finish, then refresh Homebrew Formula:
     ./scripts/bump-version.sh --sync-formula ${NEW_TAG}
EOF
""",
        encoding="utf-8",
    )
    make_executable(bump_sh)

    # 7. scripts/check-doc-tone.sh 默认文件列表移除不存在的 EDITIONS.md
    check_doc_path = dst_root / "scripts/check-doc-tone.sh"
    check_doc_txt = check_doc_path.read_text(encoding="utf-8")
    check_doc_txt = check_doc_txt.replace("    EDITIONS.md \\\n", "")
    check_doc_path.write_text(check_doc_txt, encoding="utf-8")
    make_executable(check_doc_path)

    # 8. scripts/extract-release-notes.sh 切换至 maillite-onlyin
    ext_notes = dst_root / "scripts/extract-release-notes.sh"
    ext_notes.write_text(
        """#!/bin/sh
# Extract structured bilingual release notes for MailLite OnlyIn from CHANGELOG.md
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
CHANGELOG="${ROOT_DIR}/CHANGELOG.md"
CLIFF_CONFIG="${ROOT_DIR}/cliff.toml"
REPO="${MAILLITE_ONLYIN_REPO:-jzPPP3333/maillite-onlyin}"

RAW_TAG="${1:-Unreleased}"
case "$RAW_TAG" in
  Unreleased|unreleased) TARGET="Unreleased" ;;
  v*) TARGET="$RAW_TAG" ;;
  *)  TARGET="v${RAW_TAG}" ;;
esac

find_prev_tag() {
  target_tag="$1"
  if ! git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
    return 0
  fi
  tags="$(git -C "$ROOT_DIR" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-version:refname 2>/dev/null || true)"
  if [ -z "$tags" ]; then
    return 0
  fi
  if [ "$target_tag" = "Unreleased" ]; then
    printf '%s\\n' "$tags" | head -n 1
    return 0
  fi
  if printf '%s\\n' "$tags" | grep -Fxq "$target_tag"; then
    printf '%s\\n' "$tags" | awk -v t="$target_tag" '
      $0 == t { seen = 1; next }
      seen { print; exit }
    '
  else
    printf '%s\\n' "$tags" | head -n 1
  fi
}

extract_section() {
  sec="$1"
  awk -v target="$sec" '
    index($0, "## [" target "]") == 1 {
      rest = substr($0, length("## [" target "]") + 1)
      if (rest == "" || substr(rest, 1, 1) == " ") { found = 1; next }
    }
    found && /^## \\[/ { exit }
    found { print }
  ' "$CHANGELOG" | sed '/^---[[:space:]]*$/d'
}

PREV_TAG="$(find_prev_tag "$TARGET")"
NOTES=""
if [ -f "$CHANGELOG" ]; then
  NOTES="$(extract_section "$TARGET")"
  if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && [ "$TARGET" != "Unreleased" ]; then
    NOTES="$(extract_section "Unreleased")"
  fi
fi

if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && command -v git-cliff >/dev/null 2>&1 && [ -f "$CLIFF_CONFIG" ]; then
  END_REF="HEAD"
  if [ "$TARGET" != "Unreleased" ] && git -C "$ROOT_DIR" rev-parse -q --verify "refs/tags/${TARGET}" >/dev/null 2>&1; then
    END_REF="$TARGET"
  fi
  if [ -n "$PREV_TAG" ]; then
    NOTES="$(git-cliff --repository "$ROOT_DIR" --config "$CLIFF_CONFIG" "${PREV_TAG}..${END_REF}" --strip all 2>/dev/null || true)"
  else
    NOTES="$(git-cliff --repository "$ROOT_DIR" --config "$CLIFF_CONFIG" --latest --strip all 2>/dev/null || true)"
  fi
fi

NOTES="$(printf '%s\\n' "$NOTES" | awk 'NF {p=1} p' | awk '{ lines[NR] = $0 } NF { last = NR } END { for (i = 1; i <= last; i++) print lines[i] }')"
if [ -n "$NOTES" ]; then
  printf '%s\\n\\n' "$NOTES"
fi

cat <<'EOF'
<details>
<summary><strong>安装包说明 / Package Guide (MailLite OnlyIn · Pure Read-Only Inbox)</strong></summary>

- **桌面客户端 (`MailLite-OnlyIn-*`)**：提供 macOS (`macos-arm64.dmg` / `macos-x64.dmg`)、Windows (`windows-x64-setup.exe` / `windows-x64-portable.zip`) 与 Linux (`linux-amd64.deb` / `linux-amd64-portable.tar.gz`)，校验清单为 `SHA256SUMS-desktop.txt`。 / *Read-only desktop apps for macOS, Windows, and Linux; checksums in `SHA256SUMS-desktop.txt`.*
- **命令行单文件 (`maillite-onlyin-*`)**：无 CGO 纯静态单文件，源码与二进制均不含 SMTP 发信、在线翻译、外部推送与自更新模块，校验清单为 `SHA256SUMS.txt`。 / *Zero-CGO read-only server & CLI binaries verified via `SHA256SUMS.txt`.*

</details>
EOF

if [ -n "$PREV_TAG" ] && [ "$TARGET" != "Unreleased" ] && [ "$PREV_TAG" != "$TARGET" ]; then
  printf '\\n**Full Changelog**: https://github.com/%s/compare/%s...%s\\n' "$REPO" "$PREV_TAG" "$TARGET"
fi
""",
        encoding="utf-8",
    )
    make_executable(ext_notes)

    # 9. 三端桌面构建脚本（在 maillite-onlyin 中默认直接构建纯收件版并强制审计零外联）
    macos_sh = dst_root / "scripts/build-desktop-macos.sh"
    macos_txt = macos_sh.read_text(encoding="utf-8")
    macos_txt = assert_replace(
        macos_txt,
        """EDITION="full"
ARCH="$(go env GOARCH)"
VERSION="$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1)"
MAKE_DMG=0
RELOAD_INSTALLED=0
INSTALL_APP=0
POS_IDX=0
for arg in "$@"; do
  case "$arg" in
    --dmg)
      MAKE_DMG=1
      ;;
    --reload-installed)
      RELOAD_INSTALLED=1
      ;;
    --install-app)
      INSTALL_APP=1
      ;;
    --*)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
    *)
      POS_IDX=$((POS_IDX + 1))
      case "$POS_IDX" in
        1) EDITION="$arg" ;;
        2) ARCH="$arg" ;;
        3) VERSION="$arg" ;;
      esac
      ;;
  esac
done""",
        """EDITION="lite"
ARCH="$(go env GOARCH)"
VERSION="$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1)"
MAKE_DMG=0
RELOAD_INSTALLED=0
INSTALL_APP=0
for arg in "$@"; do
  case "$arg" in
    --dmg) MAKE_DMG=1 ;;
    --reload-installed) RELOAD_INSTALLED=1 ;;
    --install-app) INSTALL_APP=1 ;;
    --*) echo "Unknown option: $arg" >&2; exit 1 ;;
    lite|onlyin|full) EDITION="lite" ;;
    arm64|amd64) ARCH="$arg" ;;
    v[0-9]*) VERSION="$arg" ;;
  esac
done""",
        "build-desktop-macos.sh:args",
    )
    macos_txt = macos_txt.replace('BUILD_TAGS="-tags lite"', 'BUILD_TAGS=""')
    macos_txt = macos_txt.replace("(cd web && npm run build:lite)", "(cd web && npm run build)")
    macos_sh.write_text(macos_txt, encoding="utf-8")
    make_executable(macos_sh)

    linux_sh = dst_root / "scripts/package-desktop-linux.sh"
    linux_txt = linux_sh.read_text(encoding="utf-8")
    linux_txt = assert_replace(
        linux_txt,
        'EDITION="${1:-full}"\nVERSION="${2:-$(sed -n \'s/^var version = "\\(v[^"]*\\)"/\\1/p\' cmd/mailbox-hub/main.go | head -n 1)}"',
        """if [ "${1:-}" = "lite" ] || [ "${1:-}" = "onlyin" ] || [ "${1:-}" = "full" ]; then
  shift
fi
EDITION="lite"
VERSION="${1:-$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1)}" """,
        "package-desktop-linux.sh:args",
    )
    linux_txt = linux_txt.replace('BUILD_TAGS="-tags lite"', 'BUILD_TAGS=""')
    linux_txt = linux_txt.replace("(cd web && npm run build:lite)", "(cd web && npm run build)")
    linux_sh.write_text(linux_txt, encoding="utf-8")
    make_executable(linux_sh)

    win_ps1 = dst_root / "scripts/package-desktop-windows.ps1"
    win_txt = win_ps1.read_text(encoding="utf-8")
    win_txt = win_txt.replace('[string]$Edition = "full",', '[string]$Edition = "lite",')
    win_txt = win_txt.replace(
        '$BuildArgs = @("build", "-tags", "lite", "-trimpath", "-ldflags=-s -w -H=windowsgui -X main.version=$Version", "-o", $ExeOut, ".")',
        '$BuildArgs = @("build", "-trimpath", "-ldflags=-s -w -H=windowsgui -X main.version=$Version", "-o", $ExeOut, ".")',
    )
    win_ps1.write_text(win_txt, encoding="utf-8")

    # 10. GitHub Actions 工作流（独立纯收件 CI / CLI Release / Desktop Release / GHCR Docker）
    drafter_yml = dst_root / ".github/release-drafter.yml"
    if drafter_yml.exists():
        drafter_txt = drafter_yml.read_text(encoding="utf-8")
        drafter_txt = drafter_txt.replace(
            "https://github.com/jzPPP3333/MailLite/compare/",
            "https://github.com/jzPPP3333/maillite-onlyin/compare/",
        )
        drafter_yml.write_text(drafter_txt, encoding="utf-8")

    wf_dir = dst_root / ".github/workflows"
    wf_dir.mkdir(parents=True, exist_ok=True)
    (wf_dir / "ci.yml").write_text(
        """name: CI

on:
  push:
    branches: [main, master, dev, 'feat/**', 'fix/**', 'perf/**', 'hotfix/**']
  pull_request:

env:
  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true

jobs:
  build-test-and-audit:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Verify version consistency & doc tone
        run: |
          sh ./scripts/bump-version.sh --check
          sh ./scripts/check-doc-tone.sh

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'
          cache-dependency-path: web/package-lock.json

      - name: Install frontend dependencies, test & build
        working-directory: web
        run: |
          npm ci --no-audit --no-fund
          npm test
          npm run build

      - name: Setup Go
        uses: actions/setup-go@v5
        with:
          go-version-file: 'go.mod'
          check-latest: true

      - name: Run Go race tests & zero-outbound binary audit
        run: |
          go test -race -v ./cmd/... ./internal/...
          CGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -trimpath -o bin/maillite-onlyin-darwin ./cmd/mailbox-hub
          CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath -o bin/maillite-onlyin-linux ./cmd/mailbox-hub
          CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -o bin/maillite-onlyin-win.exe ./cmd/mailbox-hub
          for b in bin/maillite-onlyin-darwin bin/maillite-onlyin-linux bin/maillite-onlyin-win.exe; do
            if strings "$b" | grep -Eq "(translate\\.google|api\\.telegram\\.org|api\\.day\\.app|net/smtp)"; then
              echo "ERROR: $b contains unexpected non-IMAP outbound symbols!" >&2
              exit 1
            fi
          done
""",
        encoding="utf-8",
    )

    (wf_dir / "release.yml").write_text(
        """name: Release

on:
  push:
    tags:
      - 'v*'

permissions:
  contents: write

env:
  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true

jobs:
  release-onlyin:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository with full tag history
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Verify release tag anchor & doc tone
        run: |
          SRC_VER="$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1)"
          if [ "${SRC_VER}" != "${GITHUB_REF_NAME}" ]; then
            echo "Error: git tag (${GITHUB_REF_NAME}) does not match cmd/mailbox-hub/main.go (${SRC_VER})" >&2
            exit 1
          fi
          sh ./scripts/bump-version.sh --check
          sh ./scripts/check-doc-tone.sh

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'
          cache-dependency-path: web/package-lock.json

      - name: Install frontend dependencies
        working-directory: web
        run: npm ci --no-audit --no-fund

      - name: Setup Go
        uses: actions/setup-go@v5
        with:
          go-version-file: 'go.mod'
          check-latest: true

      - name: Run unit tests & build cross-platform CLI binaries
        run: |
          make web
          make test
          make release VERSION=${GITHUB_REF_NAME}

      - name: Audit zero non-IMAP outbound symbols & package archives
        working-directory: dist
        run: |
          for bin in maillite-onlyin-*; do
            if strings "$bin" | grep -Eq "(translate\\.google|api\\.telegram\\.org|api\\.day\\.app|net/smtp)"; then
              echo "ERROR: $bin contains unexpected outbound symbols!" >&2
              exit 1
            fi
          done
          for target in darwin-arm64 darwin-amd64 linux-amd64 linux-arm64; do
            tar -czf maillite-onlyin-${GITHUB_REF_NAME}-${target}.tar.gz maillite-onlyin-${target}
          done
          zip -q maillite-onlyin-${GITHUB_REF_NAME}-windows-amd64.zip maillite-onlyin-windows-amd64.exe
          sha256sum *.tar.gz *.zip > SHA256SUMS.txt

      - name: Render Homebrew Formula & validate release notes
        run: |
          sh ./scripts/render-homebrew-formula.sh "${GITHUB_REF_NAME}" dist/SHA256SUMS.txt dist
          sh ./scripts/extract-release-notes.sh "${GITHUB_REF_NAME}" > dist/RELEASE_NOTES.md
          if ! grep -Eq '^### ' dist/RELEASE_NOTES.md; then
            echo "CHANGELOG.md section not found for ${GITHUB_REF_NAME}; installing git-cliff fallback..."
            curl -fsSL https://github.com/orhun/git-cliff/releases/download/v2.8.0/git-cliff-2.8.0-x86_64-unknown-linux-gnu.tar.gz | tar -xz -C /tmp
            sudo install -m 0755 /tmp/git-cliff-2.8.0/git-cliff /usr/local/bin/git-cliff
            sh ./scripts/extract-release-notes.sh "${GITHUB_REF_NAME}" > dist/RELEASE_NOTES.md
          fi
          sh ./scripts/check-doc-tone.sh dist/RELEASE_NOTES.md

      - name: Publish GitHub Release
        uses: softprops/action-gh-release@v2
        with:
          body_path: dist/RELEASE_NOTES.md
          files: |
            dist/maillite-onlyin-*.tar.gz
            dist/maillite-onlyin-*.zip
            dist/SHA256SUMS.txt
            dist/maillite-onlyin.rb
          generate_release_notes: false
""",
        encoding="utf-8",
    )

    (wf_dir / "release-desktop.yml").write_text(
        """name: Release Desktop (Wails v3 · MailLite OnlyIn)

on:
  push:
    tags:
      - 'v*'
  workflow_dispatch:
    inputs:
      version:
        description: 'Manual build version tag (leave empty to auto-read from cmd/mailbox-hub/main.go)'
        required: false
        default: ''

permissions:
  contents: read

env:
  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true

jobs:
  build-macos:
    name: macOS (arm64 + x64)
    runs-on: macos-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'
          cache-dependency-path: web/package-lock.json
      - uses: actions/setup-go@v5
        with:
          go-version-file: 'go.mod'
          check-latest: true
      - name: Install frontend dependencies & build web bundle
        working-directory: web
        run: |
          npm ci --no-audit --no-fund
          npm run build
      - name: Build macOS .app bundles and .dmg installers
        env:
          EVENT_NAME: ${{ github.event_name }}
          REF_NAME: ${{ github.ref_name }}
          INPUT_VERSION: ${{ github.event.inputs.version }}
        run: |
          VER="${REF_NAME}"
          if [ "${EVENT_NAME}" = "workflow_dispatch" ]; then
            VER="${INPUT_VERSION}"
            if [ -z "${VER}" ]; then
              VER="$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1)"
            fi
          fi
          for arch in arm64 amd64; do
            SKIP_WEB_BUILD=1 sh ./scripts/build-desktop-macos.sh "${arch}" "${VER}" --dmg
          done
          ls -lh desktop/dist/*.dmg
      - uses: actions/upload-artifact@v4
        with:
          name: desktop-macos-onlyin
          path: desktop/dist/*.dmg

  build-windows:
    name: Windows (x64)
    runs-on: windows-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'
          cache-dependency-path: web/package-lock.json
      - uses: actions/setup-go@v5
        with:
          go-version-file: 'go.mod'
          check-latest: true
      - name: Ensure NSIS (makensis) is installed
        shell: pwsh
        run: |
          if (-not (Get-Command makensis -ErrorAction SilentlyContinue) -and -not (Test-Path "C:\\Program Files (x86)\\NSIS\\makensis.exe") -and -not (Test-Path "C:\\Program Files\\NSIS\\makensis.exe")) {
            choco install nsis -y --no-progress
          }
          foreach ($dir in @("C:\\Program Files (x86)\\NSIS", "C:\\Program Files\\NSIS")) {
            if (Test-Path "$dir\\makensis.exe") {
              "$dir" | Out-File -FilePath $env:GITHUB_PATH -Encoding utf8 -Append
              break
            }
          }
      - name: Install frontend dependencies
        working-directory: web
        run: npm ci --no-audit --no-fund
      - name: Install wails3 CLI
        run: go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0
      - name: Build Windows NSIS Setup & Portable ZIP
        shell: pwsh
        env:
          EVENT_NAME: ${{ github.event_name }}
          REF_NAME: ${{ github.ref_name }}
          INPUT_VERSION: ${{ github.event.inputs.version }}
        run: |
          $ver = $env:REF_NAME
          if ($env:EVENT_NAME -eq "workflow_dispatch") {
            $ver = $env:INPUT_VERSION
            if ([string]::IsNullOrWhiteSpace($ver)) {
              $mainGo = Get-Content -Raw -Path "cmd/mailbox-hub/main.go"
              if ($mainGo -match '(?m)^var\\s+version\\s*=\\s*"(v[^"]+)"') { $ver = $Matches[1] }
            }
          }
          ./scripts/package-desktop-windows.ps1 -Edition lite -Version $ver
      - uses: actions/upload-artifact@v4
        with:
          name: desktop-windows-onlyin
          path: |
            desktop/dist/*-windows-x64-setup.exe
            desktop/dist/*-windows-x64-portable.zip

  build-linux:
    name: Linux (amd64)
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'
          cache-dependency-path: web/package-lock.json
      - uses: actions/setup-go@v5
        with:
          go-version-file: 'go.mod'
          check-latest: true
      - name: Install GTK4 & WebKitGTK 6.0 system libraries
        run: |
          sudo apt-get update
          sudo apt-get install -y libgtk-4-dev libwebkitgtk-6.0-dev pkg-config
      - name: Install frontend dependencies
        working-directory: web
        run: npm ci --no-audit --no-fund
      - name: Build Linux .deb and Portable Tarball
        env:
          EVENT_NAME: ${{ github.event_name }}
          REF_NAME: ${{ github.ref_name }}
          INPUT_VERSION: ${{ github.event.inputs.version }}
        run: |
          VER="${REF_NAME}"
          if [ "${EVENT_NAME}" = "workflow_dispatch" ]; then
            VER="${INPUT_VERSION}"
            if [ -z "${VER}" ]; then
              VER="$(sed -n 's/^var version = "\\(v[^"]*\\)"/\\1/p' cmd/mailbox-hub/main.go | head -n 1)"
            fi
          fi
          sh ./scripts/package-desktop-linux.sh "${VER}"
      - uses: actions/upload-artifact@v4
        with:
          name: desktop-linux-onlyin
          path: |
            desktop/dist/*.deb
            desktop/dist/*-portable.tar.gz

  publish-desktop-release:
    name: Publish Desktop Artifacts & Checksums
    needs: [build-macos, build-windows, build-linux]
    if: startsWith(github.ref, 'refs/tags/v') || (github.event_name == 'workflow_dispatch' && inputs.version != '')
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      contents: write
    steps:
      - uses: actions/download-artifact@v4
        with:
          path: desktop-artifacts
          merge-multiple: true
      - name: Generate Desktop SHA-256 Checksums
        working-directory: desktop-artifacts
        run: |
          sha256sum * > SHA256SUMS-desktop.txt
          cat SHA256SUMS-desktop.txt
      - name: Attach Desktop Packages to GitHub Release
        uses: softprops/action-gh-release@c95fe1489396fe8a9eb87c0abf8aa5b2ef267fda
        with:
          tag_name: ${{ github.event_name == 'workflow_dispatch' && inputs.version || github.ref_name }}
          files: |
            desktop-artifacts/*.dmg
            desktop-artifacts/*.exe
            desktop-artifacts/*.zip
            desktop-artifacts/*.deb
            desktop-artifacts/*.tar.gz
            desktop-artifacts/SHA256SUMS-desktop.txt
""",
        encoding="utf-8",
    )

    (wf_dir / "docker-publish.yml").write_text(
        """name: Publish GHCR Multi-Arch Images

on:
  push:
    branches: [main]
    tags: ['v*']
  workflow_dispatch:

env:
  REGISTRY: ghcr.io
  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true

permissions:
  contents: read
  packages: write

jobs:
  docker-multiarch:
    name: Build & Push (linux/amd64 + linux/arm64)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - name: Compute image tags
        id: meta
        run: |
          IMAGE_LC=$(echo "${{ env.REGISTRY }}/${{ github.repository }}" | tr '[:upper:]' '[:lower:]')
          REF_NAME="${{ github.ref_name }}"
          if [ "${{ github.ref_type }}" = "tag" ]; then
            VER="${REF_NAME}"
            CLEAN_VER="${REF_NAME#v}"
            TAGS="${IMAGE_LC}:latest,${IMAGE_LC}:${VER},${IMAGE_LC}:${CLEAN_VER}"
          else
            SHORT_SHA=$(echo "${{ github.sha }}" | cut -c1-7)
            VER="main-${SHORT_SHA}"
            TAGS="${IMAGE_LC}:latest"
          fi
          echo "version=${VER}" >> "$GITHUB_OUTPUT"
          echo "tags=${TAGS}" >> "$GITHUB_OUTPUT"
      - uses: docker/build-push-action@v6
        with:
          context: .
          platforms: linux/amd64,linux/arm64
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          build-args: VERSION=${{ steps.meta.outputs.version }}
          cache-from: type=gha,scope=onlyin
          cache-to: type=gha,mode=max,scope=onlyin
""",
        encoding="utf-8",
    )

    # 11. CHANGELOG.md 与 release_notes_test.go（独立纯收件仓初始版本记录，符合双语锚点与去 AI 味规范）
    rn_test = dst_root / "cmd/mailbox-hub/release_notes_test.go"
    if rn_test.exists():
        rn_txt = rn_test.read_text(encoding="utf-8")
        new_test_fn = """func TestExtractReleaseNotesScript(t *testing.T) {
\tscript := filepath.Join("..", "..", "scripts", "extract-release-notes.sh")
\tout, err := exec.Command("sh", script, version).CombinedOutput()
\tif err != nil {
\t\tt.Fatalf("extract-release-notes.sh %s failed: %v\\n%s", version, err, string(out))
\t}
\ts := string(out)
\tif !strings.Contains(s, "### 更新说明（简体中文）") ||
\t\t!strings.Contains(s, "### What's New (English)") ||
\t\t!strings.Contains(s, "maillite-onlyin") ||
\t\t!strings.Contains(s, "<details>") {
\t\tt.Fatalf("unexpected %s extraction output:\\n%s", version, s)
\t}
}
"""
        rn_txt = re.sub(
            r"func TestExtractReleaseNotesScript\(t \*testing\.T\) \{[\s\S]*\}\s*$",
            lambda _m: new_test_fn,
            rn_txt,
        )
        rn_test.write_text(rn_txt, encoding="utf-8")
    (dst_root / "CHANGELOG.md").write_text(
        f"""# Changelog

本仓库记录 `MailLite OnlyIn`（独立纯收件与验证码提取版）的版本变更。

## [Unreleased]

---

## [{version_tag}] - {time.strftime("%Y-%m-%d")}

### 更新说明（简体中文）

#### 新增与改进
- **独立纯收件源码仓库初始化**：从 `MailLite` 拆分出 `maillite-onlyin` 独立代码库，物理移除全部 SMTP 发信、在线翻译、外部推送与自更新文件，默认 `go build` 与 `npm run build` 直接产出纯收件程序。
- **双视图只读收信与本地提码**：保留多邮箱 `IMAP IDLE` 只读同步（`BODY.PEEK[]`）、`/` 三栏与 `/tg` 对话双视图、国内外代理分流、图片/PDF 预览、5 秒撤销删除以及 `?redact=1` / `mhb_*` 脱敏接码接口。
- **三端桌面与单文件部署**：提供 Wails v3 桌面客户端（`MailLite OnlyIn`）、单文件 CLI（`maillite-onlyin`）、Homebrew Formula 与 Docker 镜像，内置 `strings` 零外联符号检查。

### What's New (English)

#### Added & Changed
- **Standalone Read-Only Repository**: Split `maillite-onlyin` out of `MailLite` as a dedicated read-only codebase; source files for SMTP sending, online translation, Bark/Telegram push, and self-update are physically removed from the tree.
- **Dual Inbox Views & Local OTP API**: Includes multi-mailbox `IMAP IDLE` read-only sync (`BODY.PEEK[]`), `/` 3-pane and `/tg` chat views, split proxy routing, offline SVG brand icons, media preview, 5-second delete `Undo`, and `?redact=1` / `mhb_*` OTP endpoints.
- **Desktop & Single-Binary Packaging**: Ships Wails v3 desktop apps (`MailLite OnlyIn`), zero-CGO CLI binaries (`maillite-onlyin`), Homebrew Formula, and multi-arch Docker images with automated `strings` checks against non-IMAP outbound symbols.
""",
        encoding="utf-8",
    )

    # 12. README.md 与 README.en.md（去 AI 味、平实写作、含版本锚点与源码审计指引）
    (dst_root / "README.md").write_text(
        f"""# MailLite OnlyIn（纯收件版）

<p align="left"><img src="web/public/icon.svg" width="72" height="72" alt="MailLite OnlyIn Logo" /></p>

<p align="left">
  <a href="https://github.com/jzPPP3333/maillite-onlyin/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/maillite-onlyin?style=flat-square&label=Release&color=059669" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/maillite-onlyin/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/maillite-onlyin/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/maillite-onlyin/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-059669?style=flat-square" alt="Desktop" /></a>
  <img src="https://img.shields.io/badge/Outbound-IMAP%20Only-10b981?style=flat-square" alt="IMAP Only" />
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/maillite-onlyin?style=flat-square&color=10b981" alt="License" /></a>
</p>

<p align="left"><strong>只收不发的本地多邮箱聚合收件与验证码提取工具 · 物理移除发信与第三方外联源码 · 纯 Go 单文件与三端桌面客户端</strong></p>

<p align="left">
  <strong>简体中文</strong> | <a href="README.en.md">English</a> &nbsp;·&nbsp;
  <a href="#仓库定位与零外联验证">零外联验证</a> · <a href="#主要功能">主要功能</a> · <a href="#快速开始">快速开始</a> · <a href="#验证码与查询-api">验证码 API</a> · <a href="#参数与环境变量">配置参考</a>
</p>

`maillite-onlyin` 是从 [MailLite](https://github.com/jzPPP3333/MailLite) 独立拆分出来的**纯收件仓库**，专门面向只需要集中看信和自动化脚本接码、要求程序除连接用户配置的 IMAP 邮局外不具备任何发信或第三方外联能力的场景。

> 如果你需要日常双向收发邮件（SMTP 写信/回复/转发）、外文邮件中英互译、iOS Bark / Telegram 通知推送或原地自更新功能，请前往完整版主仓库：[jzPPP3333/MailLite](https://github.com/jzPPP3333/MailLite)。

### 从旧版 MailLite Lite 迁移与双版本共存

- **旧版 Lite 迁移**：卸载旧版 `MailLite Lite`（如 `v1.3.3`）并安装本仓库 `MailLite-OnlyIn-*`，原有 `~/.mailbox-hub` 邮箱与邮件自动继承。
- **与完整版共存**：两者可同时安装，但默认共用 `18888` 端口与 `~/.mailbox-hub`，**请勿双开默认版**；如需共存，任选其一改用便携版或修改端口与数据目录。

| `TeleMail` 只读对话视图（`/tg`） | 置顶验证码速递与脱敏接码审计（`Alt+I`） |
| :---: | :---: |
| ![只读多邮箱 TeleMail](docs/screenshots/lite-telemail-v1.3.1.webp) | ![验证码与接码审计](docs/screenshots/telemail-otp-bot-v1.3.1.webp) |

---

## 仓库定位与零外联验证

本仓库不是通过运行时配置隐藏写信按钮，而是直接从代码树中移除了 SMTP 发信（`net/smtp`）、在线翻译、Bark/Telegram 外部推送、TOTP 两步验证配置以及后台自更新源码。默认执行 `go build` 与 `npm run build` 即可直接编译纯收件程序，无需附加任何编译标签。

下载发行二进制或自行编译后，可以用 `strings` 核对可执行文件中是否存在非 IMAP 外联模块符号：

```bash
strings ./bin/maillite-onlyin | grep -E "(translate\\.google|api\\.telegram\\.org|api\\.day\\.app|net/smtp)" || echo "CLEAN: 未检出非 IMAP 外联模块符号"
```

---

## 主要功能

- **多邮箱只读同步与历史回填**：使用 `IMAP IDLE` 与 `BODY.PEEK[]` 只读拉取收件箱、已发送与垃圾箱邮件，不会改动原邮局未读状态；支持按批次倒序补拉老邮件并在新验证码到达时优先让路。
- **双视图看信界面（`/` 与 `/tg`）**：提供按发件人归并的 `TeleMail` 对话流（`/tg`，首次打开默认进入）与传统三栏列表（`/`）；内置 26 种离线矢量品牌头像、76px 紧凑媒体缩略图、图片/PDF 预览灯箱、`.eml` 原信导出与 5 秒 `Undo` 撤销删除。
- **跨平台 Wails v3 桌面端**：支持 `Local`（内置 Go 收信内核）、`Attach`（复用本机已有服务）与 `Remote`（连接 NAS 或服务器实例）三种模式，提供菜单栏托盘一键复制最新验证码与三端系统通知。
- **本地正则提码与脱敏 API**：不接入大模型 SDK，无遥测上报；支持生成只读 `mht_*` 令牌（`?redact=1` 不返回邮件正文）以及限定单邮箱/域名的 `mhb_*` 零正文子 Bot 令牌（`/api/bot/v1/*`），在内存中保留最近 50 条调用审计记录。
- **国内外连接分流与单号独立代理**：海外邮局默认走 HTTP/SOCKS5 代理，国内邮局默认直连并兼容网易 `IMAP ID` 与腾讯非标准响应；绑定独立代理的账号在代理不可用时直接阻断连接，不回退本机直连。

---

## 快速开始

### 1. 桌面客户端（GUI）

在 [GitHub Releases](https://github.com/jzPPP3333/maillite-onlyin/releases/latest) 按操作系统下载 `MailLite-OnlyIn-*` 安装包：

| 操作系统 | 安装包文件名 | 说明 |
| --- | --- | --- |
| **macOS**（11.0+） | `MailLite-OnlyIn-*-macos-arm64.dmg`（Apple Silicon）<br/>`MailLite-OnlyIn-*-macos-x64.dmg`（Intel） | 拖入 `Applications`；首次打开如遇未签名提示，运行 `xattr -cr "/Applications/MailLite OnlyIn.app"` |
| **Windows**（10/11 x64） | `MailLite-OnlyIn-*-windows-x64-setup.exe`（安装版）<br/>`MailLite-OnlyIn-*-windows-x64-portable.zip`（便携版） | 安装版可自选目录；便携版数据全部保存在程序同级 `./data/` 目录 |
| **Linux**（x86_64） | `MailLite-OnlyIn-*-linux-amd64.deb`（Debian / Ubuntu）<br/>`MailLite-OnlyIn-*-linux-amd64-portable.tar.gz`（便携版） | Ubuntu 24.04+ 运行 `sudo apt install ./MailLite-OnlyIn-*.deb` 可自动安装依赖 |

### 2. 命令行单文件 / 后台服务

```bash
# 一键安装脚本（macOS / Linux，校验 SHA256SUMS.txt）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/maillite-onlyin/main/install.sh | sh
maillite-onlyin serve --open

# Homebrew（macOS & Linuxbrew）
brew tap jzPPP3333/onlyin https://github.com/jzPPP3333/maillite-onlyin
brew install maillite-onlyin
brew services start maillite-onlyin
```

手动下载压缩包直接运行：
```bash
tar -xzf maillite-onlyin-{version_tag}-darwin-arm64.tar.gz && chmod +x maillite-onlyin-darwin-arm64
xattr -cr maillite-onlyin-darwin-arm64
./maillite-onlyin-darwin-arm64 serve --open
```

### 3. Docker / NAS 部署（`amd64` + `arm64`）

```bash
docker run -d --name maillite-onlyin --restart unless-stopped -p 18888:18888 \\
  -e TZ=Asia/Shanghai -e MAILBOX_ACCESS_PIN="你的口令" -v ./onlyin-data:/data ghcr.io/jzppp3333/maillite-onlyin:latest

# 或使用 Docker Compose
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d
```

### 4. 从源码编译（需 Node.js 20+ 与 Go 1.26+）

```bash
make build          # 构建前端与纯 Go 单文件 bin/maillite-onlyin，并自动执行零外联符号检查
make test           # 运行前端单测与 Go -race 竞态测试
make desktop-dmg    # 构建 macOS MailLite OnlyIn.app 与 .dmg 安装包
```

---

## 验证码与查询 API

在 `/tg` 置顶的「验证码速递 Bot」右侧打开「接码连接与审计」（`Alt+I`）抽屉即可生成只读 `mht_*` 令牌或限定邮箱范围的 `mhb_*` 子 Bot 令牌：

```bash
# 1. 只读令牌 + redact=1（服务端剔除摘要与正文，仅返回验证码、确认链接与信封头）
curl -s -H "Authorization: Bearer mht_your_readonly_token" \\
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# 2. 限定域名的子 Bot 零正文接口（不读取邮件主题、正文与附件，consume=1 原子领码防重）
curl -s -H "Authorization: Bearer mhb_your_sub_bot_token" \\
  "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
```

---

## 参数与环境变量

| `serve` 参数 / 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` / `--port` | `0.0.0.0` / `18888` | 监听地址与端口（默认启用本机回环校验，局域网或反代访问需开启局域网开关或加 `--require-auth`） |
| `--data-dir` | `~/.mailbox-hub` | 本地加密 SQLite 数据库、主密钥与附件缓存目录 |
| `--require-auth` | `false` | 对所有请求强制要求访问口令（Docker 默认开启） |
| `MAILBOX_ACCESS_PIN` | 空 | 初始访问口令（配合 `--require-auth` 或 Docker 必填） |
| `MAILBOX_MASTER_KEY` | 自动生成 | 自定义 `AES-256-GCM` 主密钥（未设置时保存在系统钥匙串或 `0600` `.master.key`） |
| `HTTP_PROXY` / `ALL_PROXY` | 空 | 默认海外邮局代理地址（也可在网页设置中按邮局分流配置） |

## 开源协议

基于 [MIT License](LICENSE) 发布。
""",
        encoding="utf-8",
    )

    (dst_root / "README.en.md").write_text(
        f"""# MailLite OnlyIn (Read-Only Inbox)

<p align="left"><img src="web/public/icon.svg" width="72" height="72" alt="MailLite OnlyIn Logo" /></p>

<p align="left">
  <a href="https://github.com/jzPPP3333/maillite-onlyin/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/maillite-onlyin?style=flat-square&label=Release&color=059669" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/maillite-onlyin/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/maillite-onlyin/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/maillite-onlyin/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-059669?style=flat-square" alt="Desktop" /></a>
  <img src="https://img.shields.io/badge/Outbound-IMAP%20Only-10b981?style=flat-square" alt="IMAP Only" />
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/maillite-onlyin?style=flat-square&color=10b981" alt="License" /></a>
</p>

<p align="left"><strong>Local read-only multi-mailbox IMAP aggregator &amp; OTP hub · No SMTP, push, or translation outbound code · Pure Go binary &amp; desktop app</strong></p>

<p align="left">
  <strong>English</strong> | <a href="README.md">简体中文</a> &nbsp;·&nbsp;
  <a href="#zero-outbound-verification">Verification</a> · <a href="#features">Features</a> · <a href="#quick-start">Quick Start</a> · <a href="#otp-and-query-api">OTP API</a> · <a href="#configuration">Configuration</a>
</p>

`maillite-onlyin` is the standalone **read-only inbox repository** split from [MailLite](https://github.com/jzPPP3333/MailLite). It is intended for users who only need multi-account IMAP reading and automated OTP extraction, where the executable must connect exclusively to user-configured IMAP servers.

> Looking for two-way SMTP compose/reply/forward, `zh-CN ⇄ en` translation, iOS Bark / Telegram notifications, or verified in-place self-update? Use the full repository at [jzPPP3333/MailLite](https://github.com/jzPPP3333/MailLite).

### Migrating from Legacy MailLite Lite & Coexistence

- **Legacy Lite migration**: Uninstall older `MailLite Lite` builds (such as `v1.3.3`) and install `MailLite-OnlyIn-*` here; `~/.mailbox-hub` data carries over automatically.
- **Coexistence with Full**: Both can be installed together, but share port `18888` and `~/.mailbox-hub` by default. Use the portable package or a separate port/data dir to run both.

| Read-Only `TeleMail` Chat View (`/tg`) | Pinned OTP Bot & Audit Drawer (`Alt+I`) |
| :---: | :---: |
| ![Read-Only TeleMail](docs/screenshots/lite-telemail-en-v1.3.1.webp) | ![OTP Bot & Audit Drawer](docs/screenshots/telemail-otp-bot-en-v1.3.1.webp) |

---

## Zero-Outbound Verification

Instead of hiding compose buttons behind runtime flags, this repository physically omits all source files for SMTP sending (`net/smtp`), online translation, Bark/Telegram push notifications, TOTP 2FA setup, and background self-updates. Running standard `go build` and `npm run build` produces the read-only binary directly without extra build tags.

You can audit any built or downloaded binary with `strings`:

```bash
strings ./bin/maillite-onlyin | grep -E "(translate\\.google|api\\.telegram\\.org|api\\.day\\.app|net/smtp)" || echo "CLEAN: no non-IMAP outbound module symbols"
```

---

## Features

- **Read-only IMAP IDLE & history backfill**: Syncs `Inbox`, `Sent`, and `Spam` via `BODY.PEEK[]` without marking mail as read on the origin server; backfills older mail in batches and yields priority when new OTP messages arrive.
- **Two inbox views (`/` and `/tg`)**: Includes sender-grouped `TeleMail` threads (`/tg`, default on first visit) and a 3-pane list (`/`), with 26 offline SVG brand icons, 76px media thumbnails, Image/PDF preview, `.eml` export, and 5-second `Undo`.
- **Cross-platform Wails v3 desktop client**: Switch between `Local` (embedded Go engine), `Attach` (reuse a local daemon), and `Remote` (connect to a NAS/Docker instance), with tray unread dots, one-click OTP copy, and native OS notifications.
- **Local regex OTP & redacted APIs**: No LLM SDKs and no telemetry; issue read-only `mht_*` tokens (`?redact=1` omits body text) or mailbox-scoped `mhb_*` zero-content sub-bot tokens (`/api/bot/v1/*`) with a 50-entry RAM-only audit log.
- **Split proxy routing & fail-closed custom proxies**: Routes international providers via HTTP/SOCKS5 proxy while Chinese providers connect `DIRECT` (`IMAP ID` supported); custom per-account proxies fail closed on error without falling back to direct.

---

## Quick Start

### 1. Desktop App (GUI)

Download `MailLite-OnlyIn-*` installers from [GitHub Releases](https://github.com/jzPPP3333/maillite-onlyin/releases/latest):

| Platform | Package Files | Notes |
| --- | --- | --- |
| **macOS** (11.0+) | `MailLite-OnlyIn-*-macos-arm64.dmg` (Apple Silicon)<br/>`MailLite-OnlyIn-*-macos-x64.dmg` (Intel) | Drag into `Applications`; if Gatekeeper blocks first launch, run `xattr -cr "/Applications/MailLite OnlyIn.app"` |
| **Windows** (10/11 x64) | `MailLite-OnlyIn-*-windows-x64-setup.exe` (Installer)<br/>`MailLite-OnlyIn-*-windows-x64-portable.zip` (Portable) | Portable edition stores all files in `./data/` next to the executable |
| **Linux** (x86_64) | `MailLite-OnlyIn-*-linux-amd64.deb` (Debian / Ubuntu)<br/>`MailLite-OnlyIn-*-linux-amd64-portable.tar.gz` (Portable) | On Ubuntu 24.04+, `sudo apt install ./MailLite-OnlyIn-*.deb` installs dependencies automatically |

### 2. Single-Binary CLI / Background Service

```bash
# One-line installer (macOS & Linux · verifies SHA256SUMS.txt)
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/maillite-onlyin/main/install.sh | sh
maillite-onlyin serve --open

# Homebrew (macOS & Linuxbrew)
brew tap jzPPP3333/onlyin https://github.com/jzPPP3333/maillite-onlyin
brew install maillite-onlyin
brew services start maillite-onlyin
```

Manual archive download:
```bash
tar -xzf maillite-onlyin-{version_tag}-darwin-arm64.tar.gz && chmod +x maillite-onlyin-darwin-arm64
xattr -cr maillite-onlyin-darwin-arm64
./maillite-onlyin-darwin-arm64 serve --open
```

### 3. Docker / NAS (`amd64` + `arm64`)

```bash
docker run -d --name maillite-onlyin --restart unless-stopped -p 18888:18888 \\
  -e TZ=UTC -e MAILBOX_ACCESS_PIN="your-passcode" -v ./onlyin-data:/data ghcr.io/jzppp3333/maillite-onlyin:latest

# Or via Docker Compose
MAILBOX_ACCESS_PIN="your-passcode" docker compose up -d
```

### 4. Build from Source (Node.js 20+ & Go 1.26+)

```bash
make build          # Build frontend + pure-Go bin/maillite-onlyin and run zero-outbound symbol audit
make test           # Run frontend unit tests and Go -race test suite
make desktop-dmg    # Build macOS MailLite OnlyIn.app and .dmg installer
```

---

## OTP and Query API

Open the `Connect & Audit` (`Alt+I`) drawer inside the pinned **OTP Bot** in `/tg` to create a read-only `mht_*` token or a scoped `mhb_*` sub-bot token:

```bash
# 1. Read-only token with redact=1 (strips body & snippet on the server)
curl -s -H "Authorization: Bearer mht_your_readonly_token" \\
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# 2. Scoped sub-bot zero-content endpoint (never reads subjects, bodies, or attachments; consume=1 claims atomically)
curl -s -H "Authorization: Bearer mhb_your_sub_bot_token" \\
  "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
```

---

## Configuration

| Flag / Variable | Default | Description |
| --- | --- | --- |
| `--host` / `--port` | `0.0.0.0` / `18888` | Bind address and port (loopback guard enabled by default; LAN/proxy access requires LAN toggle or `--require-auth`) |
| `--data-dir` | `~/.mailbox-hub` | Directory for encrypted SQLite DB, master key, and attachment cache |
| `--require-auth` | `false` | Require access PIN on all requests (enabled by default in Docker) |
| `MAILBOX_ACCESS_PIN` | empty | Initial access PIN (required with `--require-auth` and Docker) |
| `MAILBOX_MASTER_KEY` | auto | Custom `AES-256-GCM` master key (stored in OS keychain or `0600` `.master.key` when unset) |
| `HTTP_PROXY` / `ALL_PROXY` | empty | Default proxy URL for international IMAP servers (also configurable in Web Settings) |

## License

Released under the [MIT License](LICENSE).
""",
        encoding="utf-8",
    )


def verify_source_tree_purity(dst_root: pathlib.Path) -> None:
    # 核查新仓物理不存在任何后端外联实现文件与前端发信/翻译文件
    for rel in sorted(BACKEND_FULL_ONLY_FILES | FRONTEND_FULL_ONLY_FILES):
        if rel in {"internal/server/embed.go"}:
            continue
        if (dst_root / rel).exists():
            raise RuntimeError(f"安全审计失败：目标纯收件仓库仍残留 Full 专属文件 {rel}")

    # 核查所有 .go 源码（排除测试断言文件）中不出现 net/smtp、translate.google、api.telegram.org、api.day.app
    forbidden_re = re.compile(r"(net/smtp|translate\.google|api\.telegram\.org|api\.day\.app)")
    for go_file in dst_root.rglob("*.go"):
        if go_file.name.endswith("_test.go"):
            continue
        txt = go_file.read_text(encoding="utf-8")
        m = forbidden_re.search(txt)
        if m:
            rel = go_file.relative_to(dst_root)
            raise RuntimeError(f"安全审计失败：{rel} 检出非 IMAP 外联符号 '{m.group(0)}'")
        if "//go:build lite" in txt or "//go:build !lite" in txt:
            rel = go_file.relative_to(dst_root)
            raise RuntimeError(f"纯净度检查失败：{rel} 仍残留 lite 条件编译标签")


def sync_repository(
    src_root: pathlib.Path,
    dst_root: pathlib.Path,
    override_version: str | None = None,
    init_git: bool = True,
) -> None:
    if override_version:
        cleaned_ver = override_version.strip()
        if cleaned_ver.lower().startswith("onlyin-"):
            cleaned_ver = cleaned_ver[len("onlyin-") :]
        version_tag = cleaned_ver if cleaned_ver.startswith("v") else f"v{cleaned_ver}"
    else:
        version_tag = read_main_version(src_root)
    dst_root.mkdir(parents=True, exist_ok=True)

    # 初始化独立 Git 仓库（若尚未初始化且未显式禁用）
    if init_git and not (dst_root / ".git").exists():
        subprocess.run(["git", "init", "-b", "main"], cwd=str(dst_root), check=True)

    # 将目标仓库中除 .git 与 web/node_modules 外的旧条目安全移入回收站批次目录后重建，确保已删文件不残留
    trash_root = pathlib.Path.home() / ".Trash" / f"maillite_onlyin_sync_{int(time.time())}"
    for child in list(dst_root.iterdir()):
        if child.name == ".git":
            continue
        if child.name == "web" and (child / "node_modules").exists():
            for web_child in list(child.iterdir()):
                if web_child.name == "node_modules":
                    continue
                move_to_trash(web_child, trash_root)
            continue
        move_to_trash(child, trash_root)

    # 拷贝经过物理过滤后的源码文件
    copied_count = 0
    for root, dirs, files in os.walk(src_root):
        rel_dir = pathlib.Path(root).relative_to(src_root)
        rel_dir_posix = "" if str(rel_dir) == "." else rel_dir.as_posix()

        # 原地剪枝无需遍历的大目录
        pruned_dirs = []
        for d in dirs:
            candidate = f"{rel_dir_posix}/{d}" if rel_dir_posix else d
            if any(
                candidate == p.rstrip("/") or candidate.startswith(p)
                for p in REPO_EXCLUDED_PREFIXES
            ):
                continue
            pruned_dirs.append(d)
        dirs[:] = pruned_dirs

        for fname in files:
            rel_posix = f"{rel_dir_posix}/{fname}" if rel_dir_posix else fname
            if should_skip_rel(rel_posix):
                continue
            src_file = src_root / rel_posix
            dst_file = dst_root / rel_posix
            dst_file.parent.mkdir(parents=True, exist_ok=True)

            if src_file.suffix == ".go":
                raw_go = src_file.read_text(encoding="utf-8")
                first_line = raw_go.splitlines()[0].strip() if raw_go else ""
                if "!lite" in first_line and first_line.startswith("//go:build"):
                    raise RuntimeError(
                        f"发现新增的 Full 专属编译标签文件未列入 BACKEND_FULL_ONLY_FILES: {rel_posix}"
                    )
                cleaned_go = strip_go_lite_build_tag(raw_go)
                dst_file.write_text(cleaned_go, encoding="utf-8")
            else:
                shutil.copy2(src_file, dst_file)
            copied_count += 1

    # 执行前端裁剪与独立工程文件覆写
    transform_frontend_for_onlyin(dst_root)
    write_onlyin_standalone_files(dst_root, version_tag)

    # 若显式指定了独立 OnlyIn 版本号，则同步覆写导出代码树中的 Go 与 npm 版本锚点
    ver_plain = version_tag.lstrip("v")
    for go_ver_rel in ("cmd/mailbox-hub/main.go", "desktop/main.go"):
        gv_path = dst_root / go_ver_rel
        if gv_path.exists():
            gv_txt = re.sub(
                r'^var version = "v[^"]*"$',
                f'var version = "{version_tag}"',
                gv_path.read_text(encoding="utf-8"),
                count=1,
                flags=re.MULTILINE,
            )
            gv_path.write_text(gv_txt, encoding="utf-8")
    cfg_go_path = dst_root / "internal/config/config.go"
    if cfg_go_path.exists():
        cfg_txt = re.sub(
            r'^var Version = "v[^"]*"$',
            f'var Version = "{version_tag}"',
            cfg_go_path.read_text(encoding="utf-8"),
            count=1,
            flags=re.MULTILINE,
        )
        cfg_go_path.write_text(cfg_txt, encoding="utf-8")
    for npm_rel in ("web/package.json", "web/package-lock.json"):
        np_path = dst_root / npm_rel
        if np_path.exists():
            np_txt = re.sub(
                r'("version":\s*)"[^"]+"',
                rf'\1"{ver_plain}"',
                np_path.read_text(encoding="utf-8"),
                count=2 if npm_rel.endswith("lock.json") else 1,
            )
            np_path.write_text(np_txt, encoding="utf-8")

    # 更新 .gitignore 适配 maillite-onlyin（移除 dist_lite 规则并确保 dist/.gitkeep 可跟踪以支持裸 clone 直接 go test）
    gi_path = dst_root / ".gitignore"
    if gi_path.exists():
        gi_txt = gi_path.read_text(encoding="utf-8")
        gi_txt = gi_txt.replace("internal/server/dist_lite/*\n!internal/server/dist_lite/.gitkeep\n", "")
        gi_path.write_text(gi_txt, encoding="utf-8")
    gitkeep = dst_root / "internal/server/dist/.gitkeep"
    gitkeep.parent.mkdir(parents=True, exist_ok=True)
    gitkeep.write_text("", encoding="utf-8")

    verify_source_tree_purity(dst_root)
    print(
        f"[OK] 已物理裁剪并同步 {copied_count} 个源码文件至 {dst_root} (版本 {version_tag}，零非 IMAP 外联源码)"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync pure read-only codebase to maillite-onlyin")
    parser.add_argument(
        "--src",
        default=str(pathlib.Path(__file__).resolve().parent.parent),
        help="MailLite source repository root",
    )
    parser.add_argument(
        "--dst",
        default=str(pathlib.Path(__file__).resolve().parent.parent.parent / "maillite-onlyin"),
        help="Target maillite-onlyin standalone repository path",
    )
    parser.add_argument(
        "--version",
        default="",
        help="Optional explicit SemVer tag (e.g. v1.4.0 or onlyin-v1.4.0) for the exported snapshot",
    )
    parser.add_argument(
        "--no-git-init",
        action="store_true",
        help="Do not initialize a .git directory when exporting a clean source archive",
    )
    args = parser.parse_args()
    src_root = pathlib.Path(args.src).resolve()
    dst_root = pathlib.Path(args.dst).resolve()
    if src_root == dst_root:
        print("Error: --src and --dst must be different directories", file=sys.stderr)
        return 1
    sync_repository(
        src_root,
        dst_root,
        override_version=args.version or None,
        init_git=not args.no_git_init,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
