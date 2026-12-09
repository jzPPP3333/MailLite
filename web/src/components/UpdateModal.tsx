import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  RefreshCw,
  Download,
  CheckCircle2,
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
  Plus,
  Trash2,
  FileText,
  Package,
} from 'lucide-react';
import {
  api,
  compareSemVerTags,
  copyText,
  formatBytes,
  rewriteUrlWithUpdateSource,
  type InstallMethod,
  type ReleaseCheckInfo,
  type ReleaseItem,
  type StagedUpdateInfo,
  type SystemVersionInfo,
  type UpdateSource,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { openExternalUrl } from '../platform/bridge';
import {
  getLocalizedUpdateSourceName,
  OFFICIAL_GITHUB_SOURCE,
  resolveUpdateChecksumNotice,
  sanitizeHttpsExternalUrl,
} from '../utils/updateRelease';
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

const FALLBACK_SOURCES: UpdateSource[] = [OFFICIAL_GITHUB_SOURCE];

function safeHttpsUrl(
  raw?: string,
  fallback = 'https://github.com/jzPPP3333/MailLite/releases'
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
  const [sources, setSources] = useState<UpdateSource[]>(FALLBACK_SOURCES);
  const [sourceId, setSourceId] = useState<string>('github');
  const [autoUpdate, setAutoUpdate] = useState<boolean>(false);
  const [canAutoUpdate, setCanAutoUpdate] = useState<boolean>(false);
  const [stagedUpdate, setStagedUpdate] = useState<StagedUpdateInfo | null>(null);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);

  const [customOpen, setCustomOpen] = useState<boolean>(false);
  const [customName, setCustomName] = useState<string>('');
  const [customBaseUrl, setCustomBaseUrl] = useState<string>('');
  const [customErr, setCustomErr] = useState<string>('');

  const [checking, setChecking] = useState(false);
  const [applyingTarget, setApplyingTarget] = useState<string>('');
  const [restarting, setRestarting] = useState(false);
  const [restartingTargetVer, setRestartingTargetVer] = useState('');
  const [upgradedDone, setUpgradedDone] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [checkResult, setCheckResult] = useState<ReleaseCheckInfo | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<string>('');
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

  const applying = Boolean(applyingTarget);

  const runCheck = useCallback(
    async (overrideSourceId?: string) => {
      const seq = ++checkSeqRef.current;
      setChecking(true);
      setErrorMsg('');
      try {
        const res = await api.checkSystemUpdate(
          IS_LITE_EDITION ? 'github' : overrideSourceId,
          { locale: isEn ? 'en' : 'zh' }
        );
        if (!mountedRef.current || seq !== checkSeqRef.current) return;
        setCheckResult(res);
        setLocalInfo(res);
        if (res.staged_update) {
          setStagedUpdate(res.staged_update);
        }
        if (res.releases && res.releases.length > 0) {
          setSelectedVersion((prev) =>
            prev && res.releases?.some((r) => r.version === prev)
              ? prev
              : res.releases![0].version
          );
        } else if (res.latest_version) {
          setSelectedVersion(res.latest_version);
        }
        if (res.has_update) {
          setShowNotes(true);
        }
      } catch (err) {
        if (!mountedRef.current || seq !== checkSeqRef.current) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : tr('检查更新失败，请切换下载源后重试', 'Update check failed. Try another source.')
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
    },
    [isEn, tr]
  );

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
    setApplyingTarget('');
    setShowNotes(false);
    setCustomOpen(false);
    setCustomErr('');
    setErrorMsg('');
    if (initialVersionInfo) {
      setLocalInfo(initialVersionInfo);
    }

    (async () => {
      let activeId = 'github';
      try {
        const cfg = await api.getUpdateConfig();
        if (cancelled || !mountedRef.current) return;
        if (IS_LITE_EDITION) {
          setSources(FALLBACK_SOURCES);
          activeId = 'github';
          setSourceId('github');
        } else {
          setSources(
            cfg.sources && cfg.sources.length > 0 ? cfg.sources : FALLBACK_SOURCES
          );
          activeId = cfg.source_id || 'github';
          setSourceId(activeId);
        }
        setAutoUpdate(Boolean(cfg.auto_update));
        setCanAutoUpdate(Boolean(cfg.can_auto_update));
        setStagedUpdate(cfg.staged_update || null);
        setLocalInfo(cfg.runtime);
      } catch {
        // 兼容降级：继续执行版本检查
      }
      if (!cancelled && mountedRef.current) {
        await runCheck(activeId);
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

  const activeSource = useMemo(
    () => sources.find((s) => s.id === sourceId) || sources[0] || FALLBACK_SOURCES[0],
    [sources, sourceId]
  );

  const customSources = useMemo(
    () => sources.filter((s) => !s.builtin),
    [sources]
  );

  const handleSelectSource = async (nextId: string) => {
    if (IS_LITE_EDITION) return;
    const prevSourceId = sourceId;
    setSourceId(nextId);
    setSavingConfig(true);
    setErrorMsg('');
    try {
      const cfg = await api.saveUpdateConfig({ source_id: nextId });
      if (!mountedRef.current) return;
      setSources(cfg.sources);
      setSourceId(cfg.source_id);
      setAutoUpdate(Boolean(cfg.auto_update));
      setCanAutoUpdate(Boolean(cfg.can_auto_update));
      setStagedUpdate(cfg.staged_update || null);
    } catch (err) {
      if (!mountedRef.current) return;
      setSourceId(prevSourceId);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('保存下载源失败', 'Failed to save download source')
      );
    } finally {
      if (mountedRef.current) {
        setSavingConfig(false);
      }
    }
  };

  const handleToggleAutoUpdate = async () => {
    if (!canAutoUpdate || IS_LITE_EDITION || savingConfig || applying || restarting) {
      return;
    }
    const nextVal = !autoUpdate;
    setAutoUpdate(nextVal);
    setSavingConfig(true);
    setErrorMsg('');
    try {
      const cfg = await api.saveUpdateConfig({ auto_update: nextVal });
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

  const handleAddCustomSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomErr('');
    const name = customName.trim();
    const base = customBaseUrl.trim();
    if (!name) {
      setCustomErr(tr('请填写下载源名称', 'Please enter a source name'));
      return;
    }
    if (!base) {
      setCustomErr(tr('请填写 HTTPS 镜像地址', 'Please enter an HTTPS mirror URL'));
      return;
    }
    const newId = `custom_${Date.now().toString(36)}`;
    const nextCustom: UpdateSource[] = [
      ...customSources,
      { id: newId, name, base_url: base, builtin: false },
    ];
    setSavingConfig(true);
    try {
      const cfg = await api.saveUpdateConfig({
        custom_sources: nextCustom,
        source_id: newId,
      });
      setSources(cfg.sources);
      setSourceId(cfg.source_id);
      setCustomName('');
      setCustomBaseUrl('');
      setCustomOpen(false);
    } catch (err) {
      setCustomErr(
        err instanceof Error
          ? err.message
          : tr('添加自定义源失败', 'Failed to add custom source')
      );
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeleteCustomSource = async (delId: string) => {
    setCustomErr('');
    const nextCustom = customSources.filter((s) => s.id !== delId);
    const nextActive = sourceId === delId ? 'github' : sourceId;
    setSavingConfig(true);
    try {
      const cfg = await api.saveUpdateConfig({
        custom_sources: nextCustom,
        source_id: nextActive,
      });
      setSources(cfg.sources);
      setSourceId(cfg.source_id);
    } catch (err) {
      setCustomErr(
        err instanceof Error
          ? err.message
          : tr('删除自定义源失败', 'Failed to remove custom source')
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

  const handleApplyUpdate = async (targetVersion?: string) => {
    if (applying || restarting || IS_LITE_EDITION) return;
    const labelVer = targetVersion || checkResult?.latest_version || 'latest';
    setApplyingTarget(labelVer);
    setErrorMsg('');
    try {
      const res = await api.applySystemUpdate({
        version: targetVersion || undefined,
        source_id: sourceId,
      });
      if (!res.updated) {
        setApplyingTarget('');
        return;
      }
      if (res.restarting) {
        setApplyingTarget('');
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
        setApplyingTarget('');
        setUpgradedDone(true);
      }
    } catch (err) {
      setApplyingTarget('');
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('升级失败，请切换下载源重试或手动下载正式版', 'Update failed. Try another source or download manually.')
      );
    }
  };

  const releasesList: ReleaseItem[] = useMemo(() => {
    if (checkResult?.releases && checkResult.releases.length > 0) {
      return checkResult.releases;
    }
    if (checkResult?.latest_version) {
      return [
        {
          version: checkResult.latest_version,
          name: checkResult.release_name || checkResult.latest_version,
          published_at: checkResult.published_at || '',
          release_url: checkResult.release_url,
          release_notes: checkResult.release_notes,
          asset_name: checkResult.asset_name,
          asset_url: checkResult.asset_url,
          asset_size: checkResult.asset_size,
          desktop_asset_name: checkResult.desktop_asset_name,
          desktop_asset_url: checkResult.desktop_asset_url,
          desktop_asset_size: checkResult.desktop_asset_size,
          direct_download_url: checkResult.direct_download_url,
          is_current: !checkResult.has_update,
          is_latest: true,
        },
      ];
    }
    return [];
  }, [checkResult]);

  const selectedRelease = useMemo(() => {
    if (releasesList.length === 0) return null;
    return (
      releasesList.find((r) => r.version === selectedVersion) || releasesList[0]
    );
  }, [releasesList, selectedVersion]);

  if (!open) return null;

  const info = checkResult || localInfo;

  const activeNotesRaw =
    selectedRelease?.release_notes || checkResult?.release_notes || '';
  const hasCleanedNotes = Boolean(
    activeNotesRaw && selectLocalizedNotes(activeNotesRaw, isEn)
  );

  // 根据当前选中的下载源，实时计算「下载正式版」与「下载选中包」直链
  const computeDownloadUrl = (item?: ReleaseItem | null): string => {
    if (!item) {
      return 'https://github.com/jzPPP3333/MailLite/releases/latest';
    }
    // 如果已按当前 sourceId 查回，直接使用；否则用官方原始路径按当前选源重新拼装
    if (checkResult?.source_id === activeSource.id && item.direct_download_url) {
      return item.direct_download_url;
    }
    const isDesktop = info?.install_method === 'desktop';
    const assetName = isDesktop
      ? item.desktop_asset_name || item.asset_name
      : item.asset_name || item.desktop_asset_name;
    if (assetName && item.version) {
      const rawGh = `https://github.com/jzPPP3333/MailLite/releases/download/${item.version}/${assetName}`;
      return rewriteUrlWithUpdateSource(rawGh, activeSource);
    }
    return item.release_url || 'https://github.com/jzPPP3333/MailLite/releases/latest';
  };

  const latestRelease = releasesList[0] || null;
  const latestDownloadUrl = computeDownloadUrl(latestRelease);
  const selectedDownloadUrl = computeDownloadUrl(selectedRelease);

  const isDesktopRuntime = info?.install_method === 'desktop';
  const currentVersion = info?.current_version || '--';
  const latestVersion = checkResult?.latest_version || '--';
  const hasUpdate = Boolean(checkResult?.has_update);
  const canSelfUpdate = Boolean(info?.can_self_update && !IS_LITE_EDITION);
  const hasStagedNewer = Boolean(
    stagedUpdate &&
      stagedUpdate.ready &&
      info?.current_version &&
      compareSemVerTags(info.current_version, stagedUpdate.version) < 0
  );

  const selectedDiffFromCurrent = Boolean(
    selectedRelease &&
      info?.current_version &&
      compareSemVerTags(info.current_version, selectedRelease.version) !== 0
  );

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

  const sourceDisplayName = (s: UpdateSource) =>
    getLocalizedUpdateSourceName(s, isEn);

  const cardCls =
    'rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-4 sm:p-5';
  const versionBoxCls =
    'rounded-xl border border-slate-200/80 dark:border-white/[0.07] bg-slate-50/90 dark:bg-[#0b0e14] px-3.5 py-3';
  const secondaryBtnCls =
    'inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/[0.11] bg-slate-50/80 hover:bg-slate-100 dark:bg-white/[0.03] dark:hover:bg-white/[0.08] text-slate-700 dark:text-slate-200 font-medium text-xs whitespace-nowrap transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed';
  const primaryBtnCls =
    'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-white dark:hover:bg-slate-100 dark:text-slate-950 font-semibold text-xs whitespace-nowrap shadow-xs transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed';

  return (
    <div
      data-mh-modal-open="1"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!applying && !restarting) onClose();
      }}
      className="fixed inset-0 z-[70] bg-black/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 desktop-no-drag"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[860px] rounded-2xl bg-slate-100/95 dark:bg-[#0b0d12] border border-slate-200 dark:border-white/[0.09] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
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
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/10 cursor-pointer disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 主体 */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto text-xs">
          {/* 1. 切换下载源（全宽卡片） */}
          <div className={cardCls}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  {tr('切换下载源', 'Download Source')}
                </div>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {IS_LITE_EDITION
                    ? tr(
                        'Lite 纯收件版仅通过浏览器直连 GitHub 官方源检查，不经第三方代理或后端外联。',
                        'Lite edition checks releases directly from GitHub Official in your browser with zero third-party proxy or backend calls.'
                      )
                    : tr(
                        '检测和下载仅使用所选来源；失败或超时不会自动切换，请手动选择其他来源重试。镜像代理由第三方提供。',
                        'Checks and downloads only use the selected source without automatic fallback. Mirror proxies are provided by third parties.'
                      )}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="relative">
                  <select
                    aria-label={tr('选择下载源', 'Select download source')}
                    value={IS_LITE_EDITION ? 'github' : sourceId}
                    disabled={IS_LITE_EDITION || savingConfig || applying || restarting}
                    onChange={(e) => void handleSelectSource(e.target.value)}
                    className="appearance-none pl-3 pr-8 py-2 rounded-xl border border-slate-200 dark:border-white/[0.12] bg-slate-50 dark:bg-[#0b0e14] text-slate-900 dark:text-slate-100 text-xs font-medium focus:outline-none focus:border-blue-500 dark:focus:border-slate-400 min-w-[164px] cursor-pointer disabled:opacity-50"
                  >
                    {(IS_LITE_EDITION ? FALLBACK_SOURCES : sources).map((s) => (
                      <option key={s.id} value={s.id}>
                        {sourceDisplayName(s)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                </div>

                {!IS_LITE_EDITION && (
                  <button
                    type="button"
                    disabled={applying || restarting}
                    onClick={() => {
                      setCustomErr('');
                      setCustomOpen((v) => !v);
                    }}
                    className={primaryBtnCls}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{tr('添加自定义源', 'Add Custom Source')}</span>
                  </button>
                )}
              </div>
            </div>

            {/* 展开的自定义源管理面板 */}
            {!IS_LITE_EDITION && customOpen && (
              <div className="mt-4 pt-3.5 border-t border-slate-200/80 dark:border-white/[0.08] space-y-3">
                <form
                  onSubmit={handleAddCustomSource}
                  className="grid grid-cols-1 sm:grid-cols-[1fr_1.6fr_auto] gap-2 items-end"
                >
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      {tr('源名称', 'Source Name')}
                    </label>
                    <input
                      type="text"
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder={tr('例如：自建加速镜像', 'e.g. Private Mirror')}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-white/[0.12] bg-slate-50 dark:bg-[#0b0e14] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      {tr(
                        'HTTPS 镜像前缀（支持 {url} 占位符）',
                        'HTTPS Mirror Prefix (optional {url} placeholder)'
                      )}
                    </label>
                    <input
                      type="url"
                      value={customBaseUrl}
                      onChange={(e) => setCustomBaseUrl(e.target.value)}
                      placeholder="https://mirror.example.com"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-white/[0.12] bg-slate-50 dark:bg-[#0b0e14] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className={primaryBtnCls}
                  >
                    {savingConfig ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <span>{tr('添加并选用', 'Add & Use')}</span>
                    )}
                  </button>
                </form>

                {customErr && (
                  <div className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{customErr}</span>
                  </div>
                )}

                {customSources.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                      {tr('已添加的自定义源', 'Saved Custom Sources')}
                    </div>
                    <div className="space-y-1.5">
                      {customSources.map((cs) => (
                        <div
                          key={cs.id}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0b0e14] border border-slate-200/70 dark:border-white/[0.06]"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                              {cs.name}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400 truncate">
                              {cs.base_url}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={savingConfig}
                            onClick={() => void handleDeleteCustomSource(cs.id)}
                            title={tr('删除此自定义源', 'Remove custom source')}
                            className="p-1 rounded-md text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2. 主双栏卡片：左卡当前客户端更新 / 右卡版本切换与历史正式版 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* 左卡：桌面客户端 / MailLite 服务 */}
            <div className={`${cardCls} flex flex-col justify-between gap-4`}>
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
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr('最新版本', 'Latest Version')}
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

              {/* 底部三枚主操作按钮 */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  disabled={checking || applying || restarting}
                  onClick={() => void runCheck(sourceId)}
                  className={secondaryBtnCls}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${checking ? 'animate-spin' : ''}`}
                  />
                  <span className="truncate">{tr('检查更新', 'Check')}</span>
                </button>

                {canSelfUpdate ? (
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
                    {applying && applyingTarget === (checkResult?.latest_version || 'latest') ? (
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
                ) : (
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
                  className={secondaryBtnCls}
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tr('下载正式版', 'Download')}</span>
                </button>
              </div>
            </div>

            {/* 右卡：历史版本与指定安装 */}
            <div className={`${cardCls} flex flex-col justify-between gap-4`}>
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    {tr('版本管理与回退', 'Version Switcher')}
                  </h4>
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-amber-600 dark:text-amber-400 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                    <span>
                      {releasesList.length > 0
                        ? tr(
                            `共 ${releasesList.length} 个正式版可选`,
                            `${releasesList.length} releases available`
                          )
                        : tr('支持选择指定版本', 'Pick any release')}
                    </span>
                  </span>
                </div>

                {/* 发行渠道 vs 选中版本 双格 */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className={versionBoxCls}>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr('当前发行版', 'Edition')}
                    </div>
                    <div className="mt-1 font-mono font-bold text-base sm:text-[17px] text-slate-900 dark:text-white tracking-tight truncate">
                      {info?.edition === 'lite' ? 'Lite' : 'Full'}
                    </div>
                  </div>
                  <div className={versionBoxCls}>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr('选中版本', 'Selected')}
                    </div>
                    <div
                      className={`mt-1 font-mono font-bold text-base sm:text-[17px] tracking-tight ${
                        selectedDiffFromCurrent
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {selectedRelease?.version || '--'}
                    </div>
                  </div>
                </div>

                {/* 选择目标版本 + 安装选中版本 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11.5px] text-slate-600 dark:text-slate-300 font-medium">
                    <span>{tr('选择目标版本', 'Select Target Version')}</span>
                    {(isDesktopRuntime
                      ? selectedRelease?.desktop_asset_size
                      : selectedRelease?.asset_size) ? (
                      <span className="font-mono text-[10.5px] text-slate-400">
                        {formatBytes(
                          (isDesktopRuntime
                            ? selectedRelease?.desktop_asset_size
                            : selectedRelease?.asset_size) || 0
                        )}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <select
                        aria-label={tr('选择目标版本', 'Select target version')}
                        value={selectedRelease?.version || ''}
                        disabled={releasesList.length === 0 || applying || restarting}
                        onChange={(e) => setSelectedVersion(e.target.value)}
                        className="w-full appearance-none pl-3 pr-8 py-2 rounded-xl border border-slate-200 dark:border-white/[0.12] bg-slate-50 dark:bg-[#0b0e14] text-slate-900 dark:text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500 cursor-pointer disabled:opacity-50"
                      >
                        {releasesList.length === 0 ? (
                          <option value="">
                            {checking
                              ? tr('加载版本列表中...', 'Loading releases...')
                              : tr('暂无可选版本', 'No releases')}
                          </option>
                        ) : (
                          releasesList.map((rel) => {
                            const tags: string[] = [];
                            if (rel.is_latest) tags.push(tr('最新', 'Latest'));
                            if (rel.is_current) tags.push(tr('当前', 'Current'));
                            const suffix =
                              tags.length > 0 ? ` (${tags.join(' · ')})` : '';
                            return (
                              <option key={rel.version} value={rel.version}>
                                {rel.version}
                                {suffix}
                              </option>
                            );
                          })
                        )}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                    </div>

                    {canSelfUpdate ? (
                      <button
                        type="button"
                        disabled={
                          !selectedRelease ||
                          !selectedDiffFromCurrent ||
                          applying ||
                          restarting
                        }
                        onClick={() =>
                          selectedRelease &&
                          void handleApplyUpdate(selectedRelease.version)
                        }
                        className={`${secondaryBtnCls} shrink-0`}
                      >
                        {applying && applyingTarget === selectedRelease?.version ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                          <Download className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{tr('安装选中版本', 'Install Selected')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!selectedRelease || applying || restarting}
                        onClick={() => handleOpenDownload(selectedDownloadUrl)}
                        className={`${secondaryBtnCls} shrink-0`}
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>{tr('下载选中包', 'Download')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* 右卡底部操作栏 */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  disabled={!hasCleanedNotes}
                  onClick={() => setShowNotes((v) => !v)}
                  className={secondaryBtnCls}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {showNotes ? tr('收起日志', 'Hide Notes') : tr('更新日志', 'Changelog')}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!selectedRelease || applying || restarting}
                  onClick={() => handleOpenDownload(selectedDownloadUrl)}
                  className={secondaryBtnCls}
                >
                  <Package className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tr('下载安装包', 'Package')}</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    handleOpenDownload(
                      selectedRelease?.release_url ||
                        checkResult?.release_url ||
                        'https://github.com/jzPPP3333/MailLite/releases'
                    )
                  }
                  className={secondaryBtnCls}
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Releases</span>
                </button>
              </div>
            </div>
          </div>

          {/* 3. 执行态 / 验签提示 / 重启状态 */}
          {applying && (
            <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/60 flex items-center gap-3 text-blue-800 dark:text-blue-200">
              <Loader2 className="w-4.5 h-4.5 animate-spin shrink-0 text-blue-600 dark:text-blue-400" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-xs">
                  {tr(
                    `正在通过「${sourceDisplayName(activeSource)}」下载 ${applyingTarget} 并校验 SHA-256 签名...`,
                    `Downloading ${applyingTarget} via ${sourceDisplayName(activeSource)} and verifying SHA-256...`
                  )}
                </div>
                <div className="text-[11px] opacity-85">
                  {tr(
                    '安装包会先完成 64 位 SHA-256 完整性校验再执行原子替换，校验失败自动回滚。',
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
                    '当前不会自动切换其他来源，请在顶部切换下载源后重试，或点击「下载正式版」手动安装。',
                    'Automatic source switching is disabled. Pick another source above or download manually.'
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 4. 结构化更新日志折叠区 */}
          {showNotes && hasCleanedNotes && (
            <div className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#12151c] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowNotes(false)}
                className="w-full px-4 py-2.5 border-b border-slate-100 dark:border-white/[0.07] flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-slate-50/70 dark:hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-2 py-0.5 rounded-md bg-blue-600/12 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300 font-mono font-semibold text-[11px]">
                    {selectedRelease?.version || latestVersion}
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

          {/* 5. 终端升级指引（适用于 Docker / Homebrew / 只读目录 / Lite 或失败兜底） */}
          {info?.upgrade_command &&
            (!canSelfUpdate || Boolean(errorMsg)) && (
              <div className="p-3.5 rounded-2xl bg-white dark:bg-[#12151c] border border-slate-200/90 dark:border-white/[0.08] space-y-2">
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
          <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-slate-500 dark:text-slate-400 flex-wrap">
            <div className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                {resolveUpdateChecksumNotice({
                  isLite: IS_LITE_EDITION,
                  sourceId: activeSource.id,
                  checksumSource:
                    checkResult?.checksum_source || stagedUpdate?.checksum_source,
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
