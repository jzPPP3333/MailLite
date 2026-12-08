import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  RefreshCw,
  Download,
  CheckCircle2,
  Sparkles,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  Terminal,
  Loader2,
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  api,
  copyText,
  formatBytes,
  type InstallMethod,
  type ReleaseCheckInfo,
  type SystemVersionInfo,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import {
  GITHUB_ISSUES_URL,
  GITHUB_REPO_URL,
  GitHubIcon,
} from './GitHubIcon';

export interface UpdateModalProps {
  open: boolean;
  initialVersionInfo?: SystemVersionInfo | null;
  onClose: () => void;
}

function safeHttpsUrl(
  raw?: string,
  fallback = 'https://github.com/jzPPP3333/MailLite/releases'
): string {
  const s = (raw || '').trim();
  if (/^https:\/\//i.test(s)) {
    return s;
  }
  return fallback;
}

function selectLocalizedNotes(raw: string, isEn: boolean): string {
  let text = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  // 剥离 Release 底部折叠的双版本包选型说明，专注呈现更新条目
  const detailsIdx = text.indexOf('<details>');
  if (detailsIdx >= 0) {
    text = text.slice(0, detailsIdx).trim();
  }

  const zhMarker = '### 🇨🇳';
  const enMarker = '### 🌐';
  const zhIdx = text.indexOf(zhMarker);
  const enIdx = text.indexOf(enMarker);

  if (zhIdx >= 0 && enIdx >= 0) {
    if (isEn) {
      const slice =
        enIdx > zhIdx ? text.slice(enIdx) : text.slice(enIdx, zhIdx);
      return slice.replace(/^### 🌐[^\n]*\n?/, '').trim();
    }
    const slice = zhIdx < enIdx ? text.slice(zhIdx, enIdx) : text.slice(zhIdx);
    return slice.replace(/^### 🇨🇳[^\n]*\n?/, '').trim();
  }

  return text;
}

function renderCodeAndLinks(text: string, keyPrefix: string): React.ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\[[^\]]+\]\(https:\/\/[^)\s]+\))/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={`${keyPrefix}-c-${i}`}
          className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-blue-700 dark:text-blue-300 font-mono text-[10.5px]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    const linkMatch = tok.match(/^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/);
    if (linkMatch) {
      return (
        <a
          key={`${keyPrefix}-a-${i}`}
          href={safeHttpsUrl(linkMatch[2])}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
        >
          {linkMatch[1]}
        </a>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${i}`}>{tok}</React.Fragment>;
  });
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong
          key={`b-${i}`}
          className="font-semibold text-slate-900 dark:text-slate-100"
        >
          {renderCodeAndLinks(tok.slice(2, -2), `b-${i}`)}
        </strong>
      );
    }
    return (
      <React.Fragment key={`r-${i}`}>
        {renderCodeAndLinks(tok, `r-${i}`)}
      </React.Fragment>
    );
  });
}

const StructuredReleaseNotes: React.FC<{ raw: string; isEn: boolean }> = ({
  raw,
  isEn,
}) => {
  const localized = useMemo(
    () => selectLocalizedNotes(raw, isEn),
    [raw, isEn]
  );
  if (!localized) return null;

  const lines = localized.split('\n');
  const blocks: React.ReactNode[] = [];

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line || line === '---') return;

    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      const title = headingMatch[1].trim();
      const isBug =
        title.includes('🐛') || /fix|修复|加固|security/i.test(title);
      blocks.push(
        <div
          key={`h-${idx}`}
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold ${
            blocks.length > 0 ? 'mt-2.5' : ''
          } ${
            isBug
              ? 'bg-amber-500/12 text-amber-800 dark:text-amber-300'
              : 'bg-blue-500/12 text-blue-800 dark:text-blue-300'
          }`}
        >
          {title}
        </div>
      );
      return;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push(
        <div
          key={`b-${idx}`}
          className="flex items-start gap-2 pl-1 text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed"
        >
          <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-blue-500/75 shrink-0" />
          <div className="min-w-0 flex-1">
            {renderInlineMarkdown(bulletMatch[1])}
          </div>
        </div>
      );
      return;
    }

    blocks.push(
      <p
        key={`p-${idx}`}
        className="text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed"
      >
        {renderInlineMarkdown(line)}
      </p>
    );
  });

  return <div className="space-y-1.5">{blocks}</div>;
};

export const UpdateModal: React.FC<UpdateModalProps> = ({
  open,
  initialVersionInfo,
  onClose,
}) => {
  const { isEn, tr } = useI18n();
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [upgradedDone, setUpgradedDone] = useState(false);
  const [showCurrentNotes, setShowCurrentNotes] = useState(false);
  const [checkResult, setCheckResult] = useState<ReleaseCheckInfo | null>(null);
  const [localInfo, setLocalInfo] = useState<SystemVersionInfo | null>(
    initialVersionInfo || null
  );
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);

  const pollTimerRef = useRef<number | null>(null);
  const reloadTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const clearAllTimers = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (reloadTimerRef.current !== null) {
      window.clearTimeout(reloadTimerRef.current);
      reloadTimerRef.current = null;
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearAllTimers();
    };
  }, [clearAllTimers]);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setErrorMsg('');
    try {
      const res = await api.checkSystemUpdate();
      setCheckResult(res);
      setLocalInfo(res);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('连接 GitHub 检查更新失败', 'Failed to reach GitHub Releases')
      );
      try {
        const info = await api.getSystemVersion();
        setLocalInfo(info);
      } catch {
        // ignore
      }
    } finally {
      setChecking(false);
    }
  }, [tr]);

  useEffect(() => {
    if (!open) {
      clearAllTimers();
      return;
    }
    setUpgradedDone(false);
    setRestarting(false);
    setApplying(false);
    setShowCurrentNotes(false);
    setErrorMsg('');
    if (initialVersionInfo) {
      setLocalInfo(initialVersionInfo);
    }
    void runCheck();
  }, [open, clearAllTimers]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        if (!applying && !restarting) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, applying, restarting, onClose]);

  const handleCopyCommand = async (cmd: string) => {
    if (!cmd) return;
    await copyText(cmd);
    setCopiedCmd(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopiedCmd(false), 1800);
  };

  const handleApplySelfUpdate = async () => {
    if (!checkResult || applying || restarting) return;
    setApplying(true);
    setErrorMsg('');
    try {
      const res = await api.applySystemUpdate();
      if (!res.updated) {
        setApplying(false);
        return;
      }
      if (res.restarting) {
        setApplying(false);
        setRestarting(true);
        const targetVer = res.latest_version;
        let attempts = 0;
        if (pollTimerRef.current !== null) {
          window.clearInterval(pollTimerRef.current);
        }
        pollTimerRef.current = window.setInterval(async () => {
          attempts += 1;
          try {
            const h = await api.getHealth();
            if (h.ok && h.version === targetVer) {
              clearAllTimers();
              setRestarting(false);
              setUpgradedDone(true);
              reloadTimerRef.current = window.setTimeout(() => {
                window.location.reload();
              }, 900);
            } else if (attempts >= 25) {
              clearAllTimers();
              setRestarting(false);
              setErrorMsg(
                tr(
                  '新版本二进制已替换完成，请手动刷新页面或重启后台服务加载新版本。',
                  'Binary updated! Please refresh the page or restart the background daemon to load the new version.'
                )
              );
            }
          } catch {
            if (attempts >= 25) {
              clearAllTimers();
              setRestarting(false);
              setErrorMsg(
                tr(
                  '新版本二进制已替换完成，请手动刷新页面重新连接。',
                  'Binary updated! Please refresh the page manually to reconnect.'
                )
              );
            }
          }
        }, 850);
      } else {
        setApplying(false);
        setUpgradedDone(true);
      }
    } catch (err) {
      setApplying(false);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('自动更新失败', 'Self-update failed')
      );
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!applying && !restarting) {
          onClose();
        }
        return;
      }
      if (
        ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') ||
        ev.altKey
      ) {
        ev.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [open, applying, restarting, onClose]);

  if (!open) return null;

  const info = checkResult || localInfo;
  const hasCleanedNotes = Boolean(
    checkResult?.release_notes &&
      selectLocalizedNotes(checkResult.release_notes, isEn)
  );

  const methodLabel = (m?: InstallMethod) => {
    switch (m) {
      case 'docker':
        return tr('Docker 容器', 'Docker Container');
      case 'homebrew':
        return 'Homebrew';
      case 'desktop':
        return tr('桌面客户端', 'Desktop App');
      case 'readonly_binary':
        return tr('系统只读目录', 'System Directory');
      default:
        return tr('独立单文件', 'Standalone Binary');
    }
  };

  const methodGuidance = (m?: InstallMethod) => {
    if (m === 'desktop') {
      return tr(
        '桌面客户端含原生系统壳层与签名包，请前往官方 GitHub Releases 下载最新安装包覆盖升级：',
        'Desktop app includes native OS shell & signed bundle; download the latest installer from GitHub Releases:'
      );
    }
    if (IS_LITE_EDITION && m === 'standalone') {
      return tr(
        'Lite 纯收件版不包含后台自更新模块，请在终端执行验签脚本升级：',
        'Lite edition omits background self-update; run the SHA-256 verified installer in terminal:'
      );
    }
    switch (m) {
      case 'docker':
        return tr(
          '当前运行在 Docker 容器内，请拉取最新多架构镜像重建容器：',
          'Running inside a Docker container. Pull the latest multi-arch image and recreate:'
        );
      case 'homebrew':
        return tr(
          '当前通过 Homebrew 安装，请使用 brew 升级以保持包管理状态一致：',
          'Installed via Homebrew. Upgrade with brew to keep formula metadata in sync:'
        );
      case 'readonly_binary':
        return tr(
          '当前二进制目录需管理员写权限，请在终端运行验签安装命令完成升级：',
          'Executable directory requires elevated write permission. Run the verified installer in your terminal:'
        );
      default:
        return tr(
          '也可使用终端命令升级：',
          'Or upgrade manually from your terminal:'
        );
    }
  };

  return (
    <div
      data-mh-modal-open="1"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!applying && !restarting) onClose();
      }}
      className="fixed inset-0 z-[70] bg-black/50 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 desktop-no-drag"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-tg-panel border border-slate-200 dark:border-tg-elevated shadow-2xl overflow-hidden flex flex-col max-h-[86vh]"
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-tg-border flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                IS_LITE_EDITION
                  ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                  : 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
              }`}
            >
              <Sparkles className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-base truncate">
                {tr('版本检查与软件更新', 'Version Check & Updates')}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {tr(
                  '手动查询 GitHub Releases · 无后台自动联网',
                  'Manual GitHub Releases check · No background requests'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <a
              href={GITHUB_ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              title={tr(
                '提交问题或功能反馈 (GitHub Issues)',
                'Report Issue or Feedback on GitHub'
              )}
              className="inline-flex items-center gap-0.5 text-[11px] font-mono tracking-[0.14em] uppercase text-slate-400 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors"
            >
              <span>ISSUES</span>
              <ArrowUpRight className="w-3.5 h-3.5 stroke-[1.75]" />
            </a>

            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              title={tr(
                '打开 MailLite GitHub 开源仓库 (jzPPP3333/MailLite)',
                'Open MailLite GitHub Repository (jzPPP3333/MailLite)'
              )}
              aria-label={tr('打开 GitHub 开源仓库', 'Open GitHub Repository')}
              className="group inline-flex items-center gap-0.5 text-slate-500 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-colors"
            >
              <GitHubIcon className="w-4 h-4" />
              <ArrowUpRight className="w-3.5 h-3.5 stroke-[1.75] text-slate-400 group-hover:text-slate-900 dark:text-slate-400 dark:group-hover:text-white transition-colors" />
            </a>

            <span className="h-3.5 w-px bg-slate-200 dark:bg-tg-border" />

            <button
              type="button"
              disabled={applying || restarting}
              onClick={onClose}
              aria-label={tr('关闭', 'Close')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-xs">
          {info && (
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-tg-surface/75 border border-slate-200/80 dark:border-tg-border-strong flex items-center justify-between gap-3 flex-wrap">
              <div className="space-y-1">
                <div className="text-[11px] text-slate-500 dark:text-tg-muted">
                  {tr('当前运行版本', 'Current Running Version')}
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                    {info.current_version}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      info.edition === 'lite'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                    }`}
                  >
                    {info.edition === 'lite'
                      ? tr('Lite 纯收件版', 'Lite Edition')
                      : tr('Full 完整版', 'Full Edition')}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-slate-200/80 dark:bg-tg-elevated text-slate-600 dark:text-tg-text text-[10px] font-medium">
                    {info.os}/{info.arch} · {methodLabel(info.install_method)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={checking || applying || restarting}
                onClick={runCheck}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-elevated hover:bg-slate-50 dark:hover:bg-tg-elevated-alt text-slate-700 dark:text-tg-text font-medium cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`}
                />
                <span>{tr('重新检查', 'Check Now')}</span>
              </button>
            </div>
          )}

          {checking && !checkResult && (
            <div className="py-8 flex flex-col items-center justify-center gap-2.5 text-slate-500 dark:text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
              <span>
                {tr(
                  '正在查询 GitHub 官方最新发布版本...',
                  'Checking latest official release on GitHub...'
                )}
              </span>
            </div>
          )}

          {(restarting || upgradedDone) && (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-3 text-emerald-800 dark:text-emerald-200">
              {restarting ? (
                <Loader2 className="w-5 h-5 animate-spin shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              )}
              <div className="space-y-0.5">
                <div className="font-semibold text-sm">
                  {restarting
                    ? tr(
                        `SHA-256 校验通过，正在平滑重启至 ${checkResult?.latest_version || ''}...`,
                        `SHA-256 verified! Restarting into ${checkResult?.latest_version || ''}...`
                      )
                    : tr(
                        '升级完成，正在刷新界面...',
                        'Update complete! Reloading interface...'
                      )}
                </div>
                <div className="text-[11px] opacity-85">
                  {tr(
                    '本地加密邮箱数据库与会话状态完好保留，请稍候 1~2 秒。',
                    'Your encrypted mailbox database and sessions remain intact.'
                  )}
                </div>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-start gap-2.5 text-rose-700 dark:text-rose-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0 flex-1">
                <div className="font-medium break-words">{errorMsg}</div>
                {info?.upgrade_command && (
                  <div className="text-[11px] opacity-85">
                    {tr(
                      '也可直接使用下方命令行方式完成升级，或前往 GitHub Releases 查看。',
                      'You can also upgrade via the terminal command below or visit GitHub Releases.'
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {checkResult && !checkResult.has_update && !restarting && !upgradedDone && (
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/50 overflow-hidden">
              <div className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {tr(
                        '当前已是最新版本',
                        'You are running the latest version'
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr('线上最新正式版:', 'Latest GitHub release:')}{' '}
                      <span className="font-mono font-medium">
                        {checkResult.latest_version}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {hasCleanedNotes && (
                    <button
                      type="button"
                      onClick={() => setShowCurrentNotes((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/30 cursor-pointer"
                    >
                      <span>
                        {showCurrentNotes
                          ? tr('收起说明', 'Hide Notes')
                          : tr('本版更新内容', 'Release Notes')}
                      </span>
                      {showCurrentNotes ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                  )}
                  <a
                    href={safeHttpsUrl(checkResult.release_url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40"
                  >
                    <span>Releases</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              {showCurrentNotes && hasCleanedNotes && (
                <div className="px-4 pb-4 pt-2 border-t border-emerald-200/60 dark:border-emerald-800/40 max-h-52 overflow-y-auto bg-white/70 dark:bg-tg-canvas/75">
                  <StructuredReleaseNotes
                    raw={checkResult.release_notes}
                    isEn={isEn}
                  />
                </div>
              )}
            </div>
          )}

          {checkResult && checkResult.has_update && !restarting && !upgradedDone && (
            <div className="space-y-3.5">
              <div className="p-4 rounded-xl bg-blue-50/80 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/60 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-md bg-blue-600 text-white font-mono font-bold text-xs">
                      {checkResult.latest_version}
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {tr(
                        '发现新版本 · 更新说明',
                        "New Release · What's Changed"
                      )}
                    </span>
                  </div>
                  {checkResult.asset_size ? (
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {formatBytes(checkResult.asset_size)}
                    </span>
                  ) : null}
                </div>

                {hasCleanedNotes && (
                  <div className="max-h-56 overflow-y-auto p-3.5 rounded-xl bg-white/95 dark:bg-tg-canvas/90 border border-slate-200/80 dark:border-tg-border">
                    <StructuredReleaseNotes
                      raw={checkResult.release_notes}
                      isEn={isEn}
                    />
                  </div>
                )}

                {checkResult.can_self_update && !IS_LITE_EDITION && (
                  <div className="space-y-2 pt-1">
                    <button
                      type="button"
                      disabled={applying}
                      onClick={handleApplySelfUpdate}
                      className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors"
                    >
                      {applying ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>
                            {tr(
                              '正在下载安装包并校验 SHA256SUMS.txt...',
                              'Downloading & verifying SHA256SUMS.txt...'
                            )}
                          </span>
                        </>
                      ) : (
                        <>
                          <Download className="w-4 h-4" />
                          <span>
                            {tr(
                              `Full 完整版验签升级至 ${checkResult.latest_version} 并重启`,
                              `Verify SHA-256 & Update to ${checkResult.latest_version}`
                            )}
                          </span>
                        </>
                      )}
                    </button>
                    <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        {tr(
                          '复用已配置代理下载，校验 SHA-256 签名并支持失败回滚',
                          'Uses configured proxy with SHA-256 verification & atomic rollback'
                        )}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {info?.upgrade_command &&
            (Boolean(errorMsg) ||
              (checkResult?.has_update && !checkResult.can_self_update) ||
              IS_LITE_EDITION) && (
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-tg-surface/65 border border-slate-200 dark:border-tg-border-strong space-y-2">
                <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200 font-medium">
                  <Terminal className="w-3.5 h-3.5 text-slate-500" />
                  <span>{methodGuidance(info.install_method)}</span>
                </div>

                <div className="flex items-center gap-2">
                  <code className="flex-1 p-2.5 rounded-lg bg-tg-canvas-deep text-tg-text font-mono text-[11px] overflow-x-auto whitespace-nowrap">
                    {info.upgrade_command}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand(info.upgrade_command)}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-tg-elevated dark:hover:bg-tg-elevated-alt text-white font-medium shrink-0 cursor-pointer"
                  >
                    {copiedCmd ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{tr('已复制', 'Copied')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>{tr('复制命令', 'Copy')}</span>
                      </>
                    )}
                  </button>
                </div>

                {checkResult?.release_url && (
                  <div className="pt-1 flex items-center justify-end">
                    <a
                      href={safeHttpsUrl(
                        info.install_method === 'desktop'
                          ? checkResult.release_url
                          : checkResult.asset_url || checkResult.release_url
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      <span>
                        {info.install_method === 'desktop'
                          ? tr(
                              '前往 GitHub Releases 下载最新桌面安装包 (.dmg / .exe / .deb)',
                              'Download desktop installer from GitHub Releases'
                            )
                          : tr(
                              '前往 GitHub Releases 手动下载安装包',
                              'Download archive from GitHub Releases'
                            )}
                      </span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}
              </div>
            )}
        </div>
      </div>
    </div>
  );
};
