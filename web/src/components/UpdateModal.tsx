import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  RefreshCw,
  Download,
  CheckCircle2,
  Copy,
  Check,
  Clock,
  ExternalLink,
  ShieldCheck,
  Terminal,
  Loader2,
  AlertTriangle,
  ArrowUpRight,
  ChevronUp,
  FileText,
} from 'lucide-react';
import {
  api,
  compareSemVerTags,
  copyText,
  formatBytes,
  type InstallMethod,
  type ReleaseCheckInfo,
  type StagedUpdateInfo,
  type SystemVersionInfo,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useModalPresence } from '../hooks/useAnimeMotion';
import {
  publishUpdateCheckResult,
  publishUpdateConfig,
} from '../hooks/useUpdateAvailability';
import { useI18n } from '../i18n';
import { openExternalUrl } from '../platform/bridge';
import {
  OFFICIAL_GITHUB_SOURCE,
  resolveUpdateChecksumNotice,
  resolveUpdateModalDisplay,
  sanitizeHttpsExternalUrl,
} from '../utils/updateRelease';
import {
  GITHUB_ISSUES_URL,
  GITHUB_RELEASES_URL,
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
  fallback = GITHUB_RELEASES_URL
): string {
  return sanitizeHttpsExternalUrl(raw, fallback);
}

function selectLocalizedNotes(raw: string, isEn: boolean): string {
  let text = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  // 剥离 Release 底部折叠的双版本包选型说明，专注呈现更新条目
  const detailsIdx = text.indexOf('<details>');
  if (detailsIdx >= 0) {
    text = text.slice(0, detailsIdx).trim();
  }

  const zhMatch = text.match(/^###\s+(?:🇨🇳\s*)?更新说明[^\n]*/m);
  const enMatch = text.match(/^###\s+(?:🌐\s*)?What's New[^\n]*/im);
  const zhIdx = zhMatch?.index ?? -1;
  const enIdx = enMatch?.index ?? -1;

  if (zhIdx >= 0 && enIdx >= 0) {
    if (isEn) {
      const slice =
        enIdx > zhIdx ? text.slice(enIdx) : text.slice(enIdx, zhIdx);
      return slice.replace(/^###\s+(?:🌐\s*)?What's New[^\n]*\n?/i, '').trim();
    }
    const slice = zhIdx < enIdx ? text.slice(zhIdx, enIdx) : text.slice(zhIdx);
    return slice.replace(/^###\s+(?:🇨🇳\s*)?更新说明[^\n]*\n?/, '').trim();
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
      const targetUrl = safeHttpsUrl(linkMatch[2]);
      return (
        <a
          key={`${keyPrefix}-a-${i}`}
          href={targetUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(targetUrl);
          }}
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
  const { mounted, backdropRef, panelRef } = useModalPresence(open);
  const [autoUpdate, setAutoUpdate] = useState<boolean>(false);
  const [canAutoUpdate, setCanAutoUpdate] = useState<boolean>(false);
  const [stagedUpdate, setStagedUpdate] = useState<StagedUpdateInfo | null>(null);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);

  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartingTargetVer, setRestartingTargetVer] = useState('');
  const [upgradedDone, setUpgradedDone] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [checkResult, setCheckResult] = useState<ReleaseCheckInfo | null>(null);
  const [localInfo, setLocalInfo] = useState<SystemVersionInfo | null>(
    initialVersionInfo || null
  );
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);

  const pollTimerRef = useRef<number | null>(null);
  const pollCancelledRef = useRef<boolean>(false);
  const reloadTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const checkSeqRef = useRef<number>(0);

  const clearAllTimers = useCallback(() => {
    pollCancelledRef.current = true;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllTimers();
    };
  }, [clearAllTimers]);

  const runCheck = useCallback(async () => {
      const seq = ++checkSeqRef.current;
      setChecking(true);
      setErrorMsg('');
      try {
        const res = await api.checkSystemUpdate(OFFICIAL_GITHUB_SOURCE.id, {
          locale: isEn ? 'en' : 'zh',
        });
        if (!mountedRef.current || seq !== checkSeqRef.current) return;
        publishUpdateCheckResult(res);
        setCheckResult(res);
        setLocalInfo(res);
        if (res.staged_update) {
          setStagedUpdate(res.staged_update);
        }
        if (res.has_update) {
          setShowNotes(true);
        }
      } catch (err) {
        if (!mountedRef.current || seq !== checkSeqRef.current) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : tr('检查更新失败，请稍后重试', 'Update check failed. Please try again.')
        );
        try {
          const info = await api.getSystemVersion();
          if (!mountedRef.current || seq !== checkSeqRef.current) return;
          setLocalInfo(info);
        } catch {
          // ignore
        }
      } finally {
        if (mountedRef.current && seq === checkSeqRef.current) {
          setChecking(false);
        }
      }
    }, [isEn, tr]);

  useEffect(() => {
    if (!open) {
      checkSeqRef.current += 1;
      clearAllTimers();
      return;
    }
    let cancelled = false;
    setUpgradedDone(false);
    setRestarting(false);
    setRestartingTargetVer('');
    setApplying(false);
    setShowNotes(false);
    setErrorMsg('');
    if (initialVersionInfo) {
      setLocalInfo(initialVersionInfo);
    }

    (async () => {
      try {
        const cfg = await api.getUpdateConfig();
        if (cancelled || !mountedRef.current) return;
        publishUpdateConfig(cfg);
        setAutoUpdate(Boolean(cfg.auto_update));
        setCanAutoUpdate(Boolean(cfg.can_auto_update));
        setStagedUpdate(cfg.staged_update || null);
        setLocalInfo(cfg.runtime);
        // 若旧版本曾保存第三方镜像源，静默恢复为 GitHub 官方源，避免后台自动更新继续走失效镜像
        if (!IS_LITE_EDITION && cfg.source_id && cfg.source_id !== OFFICIAL_GITHUB_SOURCE.id) {
          void api
            .saveUpdateConfig({ source_id: OFFICIAL_GITHUB_SOURCE.id })
            .then((nextCfg) => {
              if (!cancelled && mountedRef.current) {
                publishUpdateConfig(nextCfg);
              }
            })
            .catch(() => {});
        }
      } catch {
        // 兼容降级：继续执行版本检查
      }
      if (!cancelled && mountedRef.current) {
        await runCheck();
      }
    })();

    return () => {
      cancelled = true;
    };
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

  const handleToggleAutoUpdate = async () => {
    if (!canAutoUpdate || IS_LITE_EDITION || savingConfig || applying || restarting) {
      return;
    }
    const nextVal = !autoUpdate;
    setAutoUpdate(nextVal);
    setSavingConfig(true);
    setErrorMsg('');
    try {
      const cfg = await api.saveUpdateConfig({
        auto_update: nextVal,
        source_id: OFFICIAL_GITHUB_SOURCE.id,
      });
      publishUpdateConfig(cfg);
      setAutoUpdate(Boolean(cfg.auto_update));
      setStagedUpdate(cfg.staged_update || null);
    } catch (err) {
      setAutoUpdate(!nextVal);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('保存自动更新开关失败', 'Failed to save auto-update setting')
      );
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCopyCommand = async (cmd: string) => {
    if (!cmd) return;
    await copyText(cmd);
    setCopiedCmd(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopiedCmd(false), 1800);
  };

  const handleOpenDownload = (rawUrl?: string) => {
    const url = safeHttpsUrl(rawUrl);
    void openExternalUrl(url);
  };

  const handleApplyUpdate = async () => {
    if (applying || restarting || IS_LITE_EDITION) return;
    setApplying(true);
    setErrorMsg('');
    try {
      const res = await api.applySystemUpdate({
        source_id: OFFICIAL_GITHUB_SOURCE.id,
      });
      if (!res.updated) {
        setApplying(false);
        return;
      }
      if (res.restarting) {
        setApplying(false);
        setRestarting(true);
        setRestartingTargetVer(res.latest_version);
        const targetVer = res.latest_version;
        let attempts = 0;
        clearAllTimers();
        pollCancelledRef.current = false;

        const pollNext = async () => {
          if (pollCancelledRef.current || !mountedRef.current) return;
          attempts += 1;
          try {
            const h = await api.getHealth();
            if (pollCancelledRef.current || !mountedRef.current) return;
            if (h.ok && h.version === targetVer) {
              clearAllTimers();
              setRestarting(false);
              setUpgradedDone(true);
              reloadTimerRef.current = window.setTimeout(() => {
                window.location.reload();
              }, 900);
              return;
            }
            if (attempts >= 35) {
              clearAllTimers();
              setRestarting(false);
              setErrorMsg(
                tr(
                  '新版本已安装完成，请重新打开应用或刷新页面加载新版本。',
                  'Update installed. Please reopen the app or refresh the page.'
                )
              );
              return;
            }
          } catch {
            if (pollCancelledRef.current || !mountedRef.current) return;
            if (attempts >= 35) {
              clearAllTimers();
              setRestarting(false);
              setErrorMsg(
                tr(
                  '新版本已安装并正在重启，若页面未自动恢复请手动刷新。',
                  'Update is restarting in background. Refresh manually if needed.'
                )
              );
              return;
            }
          }
          if (!pollCancelledRef.current && mountedRef.current) {
            pollTimerRef.current = window.setTimeout(() => {
              void pollNext();
            }, 900);
          }
        };

        pollTimerRef.current = window.setTimeout(() => {
          void pollNext();
        }, 900);
      } else {
        setApplying(false);
        setUpgradedDone(true);
      }
    } catch (err) {
      setApplying(false);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('升级失败，请稍后重试或手动下载正式版', 'Update failed. Please retry or download manually.')
      );
    }
  };

  if (!mounted) return null;

  const info = checkResult || localInfo;

  const activeNotesRaw = checkResult?.release_notes || '';
  const hasCleanedNotes = Boolean(
    activeNotesRaw && selectLocalizedNotes(activeNotesRaw, isEn)
  );

  const currentVersion = info?.current_version || '--';
  const latestVersion = checkResult?.latest_version || '--';
  const hasUpdate = Boolean(checkResult?.has_update);
  const hasStagedNewer = Boolean(
    stagedUpdate &&
      stagedUpdate.ready &&
      info?.current_version &&
      compareSemVerTags(info.current_version, stagedUpdate.version) < 0
  );
  const {
    isDesktopRuntime,
    isDesktopAssetPending,
    latestAssetSize,
    latestDownloadUrl,
    primaryActionMode,
    showCliCommandSection,
  } = resolveUpdateModalDisplay({
    info,
    checkResult,
    isLite: IS_LITE_EDITION,
    hasStagedNewer,
    hasError: Boolean(errorMsg),
    fallbackReleasesUrl: GITHUB_RELEASES_URL,
  });

  const methodLabel = (m?: InstallMethod) => {
    switch (m) {
      case 'docker':
        return tr('Docker 容器', 'Docker');
      case 'homebrew':
        return 'Homebrew';
      case 'desktop':
        return tr('桌面客户端', 'Desktop App');
      case 'readonly_binary':
        return tr('系统只读目录', 'Read-only Dir');
      default:
        return tr('独立单文件', 'Standalone');
    }
  };

  const methodGuidance = (m?: InstallMethod) => {
    if (IS_LITE_EDITION) {
      return tr(
        'Lite 纯收件版后端零外联，请在终端执行验签命令或直接点击上方「下载正式版」：',
        'Lite edition has zero outbound binary calls; run the verified command or download the release above:'
      );
    }
    switch (m) {
      case 'docker':
        return tr(
          '当前运行在 Docker 容器内，请拉取最新多架构镜像重建容器：',
          'Running in Docker. Pull the latest multi-arch image and recreate:'
        );
      case 'homebrew':
        return tr(
          '当前通过 Homebrew 安装，请使用 brew 升级以保持包管理状态一致：',
          'Installed via Homebrew. Upgrade with brew:'
        );
      case 'readonly_binary':
        return tr(
          '当前目录需管理员写权限，请在终端运行验签安装命令完成升级：',
          'Executable directory requires elevated permission. Run in terminal:'
        );
      default:
        return tr('也可使用终端命令升级：', 'Or upgrade via terminal:');
    }
  };

  const autoUpdateDesc = IS_LITE_EDITION
    ? tr(
        'Lite 纯收件版严守零后台外联策略，不支持后台自动下载更新。',
        'Disabled in Lite edition to preserve zero background outbound requests.'
      )
    : canAutoUpdate
    ? tr(
        '开启后，新版本将在后台自动下载，并在下次启动时安装。',
        'When enabled, new versions download in the background and install on next launch.'
      )
    : tr(
        '当前安装形态不支持后台原地替换，请手动升级或使用包管理器更新。',
        'Background in-place installation is unavailable for this install method.'
      );

  const cardCls =
    'rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-4 sm:p-5';
  const versionBoxCls =
    'rounded-xl border border-slate-200/80 dark:border-white/[0.07] bg-slate-50/90 dark:bg-[#0b0e14] px-3.5 py-3';
  const secondaryBtnCls =
    'inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/[0.11] bg-slate-50/80 hover:bg-slate-100 dark:bg-white/[0.03] dark:hover:bg-white/[0.08] text-slate-700 dark:text-slate-200 font-medium text-xs whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed mh-pressable';
  const primaryBtnCls =
    'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-white dark:hover:bg-slate-100 dark:text-slate-950 font-semibold text-xs whitespace-nowrap shadow-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed mh-pressable';

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      onClick={() => {
        if (!applying && !restarting) onClose();
      }}
      className="fixed inset-0 z-[70] bg-black/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[580px] rounded-2xl bg-slate-100/95 dark:bg-[#0b0d12] border border-slate-200 dark:border-white/[0.09] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* 顶栏 */}
        <div className="px-5 py-3.5 bg-white dark:bg-[#10131a] border-b border-slate-200/80 dark:border-white/[0.07] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-[15px] truncate">
              {tr('软件更新', 'Software Updates')}
            </h3>
            {info && (
              <div className="hidden sm:flex items-center gap-1.5">
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                    info.edition === 'lite'
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : 'bg-blue-500/12 text-blue-700 dark:text-blue-300'
                  }`}
                >
                  {info.edition === 'lite'
                    ? tr('Lite 纯收件版', 'Lite Edition')
                    : tr('Full 完整版', 'Full Edition')}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400 text-[10px] font-mono">
                  {info.os}/{info.arch} · {methodLabel(info.install_method)}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <a
              href={GITHUB_ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(GITHUB_ISSUES_URL);
              }}
              title={tr('提交问题或功能反馈 (GitHub Issues)', 'Report Issue on GitHub')}
              className="inline-flex items-center gap-0.5 text-[11px] font-mono tracking-[0.14em] uppercase text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              <span>ISSUES</span>
              <ArrowUpRight className="w-3.5 h-3.5 stroke-[1.75]" />
            </a>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(GITHUB_REPO_URL);
              }}
              title={tr('打开 MailLite GitHub 开源仓库', 'Open MailLite on GitHub')}
              aria-label={tr('打开 GitHub 开源仓库', 'Open GitHub Repository')}
              className="group inline-flex items-center gap-0.5 text-slate-500 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-colors"
            >
              <GitHubIcon className="w-4 h-4" />
              <ArrowUpRight className="w-3.5 h-3.5 stroke-[1.75] text-slate-400 group-hover:text-slate-900 dark:group-hover:text-white transition-colors" />
            </a>
            <span className="h-3.5 w-px bg-slate-200 dark:bg-white/10" />
            <button
              type="button"
              disabled={applying || restarting}
              onClick={onClose}
              aria-label={tr('关闭', 'Close')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/10 cursor-pointer disabled:opacity-40 mh-pressable"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 主体 */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto text-xs">
          {/* 1. 当前客户端 / 服务更新主卡 */}
          <div data-anime-stagger className={`${cardCls} flex flex-col gap-4`}>
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {isDesktopRuntime
                    ? tr('桌面客户端', 'Desktop App')
                    : tr('MailLite 服务', 'MailLite Server')}
                </h4>

                <div className="flex items-center gap-1.5 text-[11.5px] font-medium shrink-0">
                  {checking ? (
                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>{tr('检查中...', 'Checking...')}</span>
                    </span>
                  ) : hasStagedNewer ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <span>
                        {tr(
                          `已就绪 ${stagedUpdate!.version}`,
                          `Ready ${stagedUpdate!.version}`
                        )}
                      </span>
                    </span>
                  ) : hasUpdate ? (
                    <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                      <span>
                        {tr(
                          `发现新版本 ${latestVersion}`,
                          `New version ${latestVersion}`
                        )}
                      </span>
                    </span>
                  ) : checkResult ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <span>{tr('已是最新版本', 'Up to date')}</span>
                    </span>
                  ) : (
                    <span className="text-slate-400">{tr('未检查', 'Not checked')}</span>
                  )}
                </div>
              </div>

              {/* 当前版本 vs 最新版本 双格 */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className={versionBoxCls}>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('当前版本', 'Current Version')}
                  </div>
                  <div className="mt-1 font-mono font-bold text-base sm:text-[17px] text-slate-900 dark:text-white tracking-tight">
                    {currentVersion}
                  </div>
                </div>
                <div className={versionBoxCls}>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{tr('最新版本', 'Latest Version')}</span>
                    {latestAssetSize ? (
                      <span className="font-mono text-[10.5px] text-slate-400">
                        {formatBytes(latestAssetSize)}
                      </span>
                    ) : null}
                  </div>
                  <div
                    className={`mt-1 font-mono font-bold text-base sm:text-[17px] tracking-tight ${
                      hasUpdate
                        ? 'text-amber-600 dark:text-amber-400'
                        : checkResult
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {checking && !checkResult ? '...' : latestVersion}
                  </div>
                </div>
              </div>

              {/* 自动更新开关 */}
              <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.07] space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium text-slate-800 dark:text-slate-100 text-xs">
                    {tr('自动更新', 'Auto Update')}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoUpdate}
                    aria-label={tr('切换自动更新', 'Toggle auto update')}
                    disabled={
                      !canAutoUpdate ||
                      IS_LITE_EDITION ||
                      savingConfig ||
                      applying ||
                      restarting
                    }
                    onClick={() => void handleToggleAutoUpdate()}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      autoUpdate
                        ? 'bg-emerald-500 dark:bg-emerald-500'
                        : 'bg-slate-300 dark:bg-white/15'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        autoUpdate ? 'translate-x-[18px]' : 'translate-x-[3px]'
                      }`}
                    />
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {autoUpdateDesc}
                </p>
              </div>
            </div>

            {/* 底部主操作按钮 */}
            <div
              className={`grid gap-2 pt-0.5 ${
                primaryActionMode === 'desktop_manual_download'
                  ? 'grid-cols-2'
                  : 'grid-cols-3'
              }`}
            >
              <button
                type="button"
                disabled={checking || applying || restarting}
                onClick={() => void runCheck()}
                className={secondaryBtnCls}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${checking ? 'animate-spin' : ''}`}
                />
                <span className="truncate">{tr('检查更新', 'Check')}</span>
              </button>

              {primaryActionMode === 'self_update' && (
                <button
                  type="button"
                  disabled={
                    checking ||
                    applying ||
                    restarting ||
                    (!hasUpdate && !hasStagedNewer)
                  }
                  onClick={() => void handleApplyUpdate()}
                  className={primaryBtnCls}
                >
                  {applying ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">
                    {hasStagedNewer
                      ? tr('重启安装', 'Restart')
                      : tr('立即升级', 'Update Now')}
                  </span>
                </button>
              )}

              {primaryActionMode === 'desktop_asset_pending' && (
                <button
                  type="button"
                  disabled
                  title={tr(
                    '新版本桌面安装包正在构建上传中，请稍后重新检查更新',
                    'Desktop package is still being built and uploaded. Check again shortly.'
                  )}
                  className={primaryBtnCls}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {tr('安装包准备中', 'Building...')}
                  </span>
                </button>
              )}

              {primaryActionMode === 'cli_command' && (
                <button
                  type="button"
                  disabled={!info?.upgrade_command}
                  onClick={() =>
                    info?.upgrade_command &&
                    void handleCopyCommand(info.upgrade_command)
                  }
                  className={primaryBtnCls}
                >
                  {copiedCmd ? (
                    <Check className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Terminal className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">
                    {copiedCmd ? tr('已复制', 'Copied') : tr('升级命令', 'CLI Cmd')}
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={applying || restarting}
                onClick={() => handleOpenDownload(latestDownloadUrl)}
                className={
                  primaryActionMode === 'desktop_manual_download'
                    ? primaryBtnCls
                    : secondaryBtnCls
                }
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {isDesktopAssetPending
                    ? tr('查看发布页', 'View Release')
                    : tr('下载正式版', 'Download')}
                </span>
              </button>
            </div>

            {isDesktopAssetPending && (
              <div className="px-3 py-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-500/[0.08] border border-amber-200/80 dark:border-amber-400/20 flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-200/90 leading-relaxed">
                <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <span>
                  {tr(
                    `${latestVersion} 已发布，当前平台的桌面安装包仍在构建上传中，通常需要数分钟。请稍后点击「检查更新」，或前往 GitHub Releases 查看发布进度。`,
                    `${latestVersion} is live, and the desktop installer for this platform is still being built and uploaded. Check again in a few minutes or view progress on GitHub Releases.`
                  )}
                </span>
              </div>
            )}

            {/* 次级轻入口：更新日志与官方 Releases */}
            <div className="pt-2.5 border-t border-slate-200/70 dark:border-white/[0.06] flex items-center justify-between gap-3 text-[11.5px]">
              <button
                type="button"
                disabled={!hasCleanedNotes}
                onClick={() => setShowNotes((v) => !v)}
                className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {showNotes
                    ? tr('收起更新日志', 'Hide Changelog')
                    : tr('查看更新日志', 'View Changelog')}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleOpenDownload(
                    checkResult?.release_url ||
                      GITHUB_RELEASES_URL
                  )
                }
                className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white font-medium transition-colors cursor-pointer"
              >
                <span>GitHub Releases</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </button>
            </div>
          </div>

          {/* 2. 执行态 / 验签提示 / 重启状态 */}
          {applying && (
            <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/60 flex items-center gap-3 text-blue-800 dark:text-blue-200">
              <Loader2 className="w-4.5 h-4.5 animate-spin shrink-0 text-blue-600 dark:text-blue-400" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-xs">
                  {tr(
                    `正在从 GitHub 官方源下载 ${latestVersion} 并校验 SHA-256 签名...`,
                    `Downloading ${latestVersion} from GitHub Official and verifying SHA-256...`
                  )}
                </div>
                <div className="text-[11px] opacity-85">
                  {tr(
                    '安装包会先完成 64 位 SHA-256 完整性校验再执行原子替换，校验失败自动中止不损坏原程序。',
                    'Full SHA-256 checksum verification runs before atomic replacement.'
                  )}
                </div>
              </div>
            </div>
          )}

          {(restarting || upgradedDone) && (
            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-3 text-emerald-800 dark:text-emerald-200">
              {restarting ? (
                <Loader2 className="w-4.5 h-4.5 animate-spin shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <CheckCircle2 className="w-4.5 h-4.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              )}
              <div className="space-y-0.5">
                <div className="font-semibold text-xs">
                  {restarting
                    ? tr(
                        `SHA-256 校验通过，正在平滑重启并切换至 ${restartingTargetVer || latestVersion}...`,
                        `SHA-256 verified! Restarting into ${restartingTargetVer || latestVersion}...`
                      )
                    : tr(
                        '更新安装完成，正在刷新界面...',
                        'Update complete! Reloading interface...'
                      )}
                </div>
                <div className="text-[11px] opacity-85">
                  {tr(
                    '本地加密邮箱数据库、账号凭证与偏好设置完整保留。',
                    'Your encrypted mailbox database, credentials, and preferences remain intact.'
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
                <div className="text-[11px] opacity-85">
                  {tr(
                    '请检查网络连接或系统代理后重试，也可点击「下载正式版」手动安装。',
                    'Check your network or proxy settings and try again, or download the release manually.'
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 4. 结构化更新日志折叠区 */}
          {showNotes && hasCleanedNotes && (
            <div
              data-anime-stagger
              className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#12151c] overflow-hidden"
            >
              <button
                type="button"
                onClick={() => setShowNotes(false)}
                className="w-full px-4 py-2.5 border-b border-slate-100 dark:border-white/[0.07] flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-slate-50/70 dark:hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-2 py-0.5 rounded-md bg-blue-600/12 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300 font-mono font-semibold text-[11px]">
                    {latestVersion}
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100 text-xs truncate">
                    {tr('版本更新说明', "What's Changed")}
                  </span>
                </div>
                <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
              <div className="p-4 max-h-56 overflow-y-auto">
                <StructuredReleaseNotes raw={activeNotesRaw} isEn={isEn} />
              </div>
            </div>
          )}

          {/* 4. 终端升级指引（仅适用于 Docker / Homebrew / 只读目录 / 独立服务端） */}
          {showCliCommandSection && info?.upgrade_command && (
              <div
                data-anime-stagger
                className="p-3.5 rounded-2xl bg-white dark:bg-[#12151c] border border-slate-200/90 dark:border-white/[0.08] space-y-2"
              >
                <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200 font-medium text-[11.5px]">
                  <Terminal className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>{methodGuidance(info.install_method)}</span>
                </div>

                <div className="flex items-center gap-2">
                  <code className="flex-1 p-2.5 rounded-xl bg-slate-100 dark:bg-[#0b0e14] border border-slate-200/70 dark:border-white/[0.06] text-slate-800 dark:text-slate-200 font-mono text-[11px] overflow-x-auto whitespace-nowrap">
                    {info.upgrade_command}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyCommand(info.upgrade_command)}
                    className={primaryBtnCls}
                  >
                    {copiedCmd ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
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
              </div>
            )}

          {/* 6. 底部安全校验声明 */}
          <div
            data-anime-stagger
            className="flex items-center justify-between gap-2 px-1 text-[11px] text-slate-500 dark:text-slate-400 flex-wrap"
          >
            <div className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                {resolveUpdateChecksumNotice({
                  isLite: IS_LITE_EDITION,
                  sourceId: OFFICIAL_GITHUB_SOURCE.id,
                  checksumSource: 'official',
                  isEn,
                })}
              </span>
            </div>
            {hasStagedNewer && stagedUpdate && (
              <span className="font-mono text-emerald-600 dark:text-emerald-400">
                {tr(
                  `已暂存 ${stagedUpdate.version}（下次启动安装）`,
                  `Staged ${stagedUpdate.version} (installs on next launch)`
                )}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
