import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  ApiRequestError,
  compareSemVerTags,
  copyText,
  formatBytes,
  type InstallMethod,
  type ReleaseCheckInfo,
  type StagedUpdateInfo,
  type SystemVersionInfo,
  type UpdateProgressInfo,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useModalPresence } from '../hooks/useAnimeMotion';
import {
  publishUpdateCheckResult,
  publishUpdateConfig,
  publishUpdateProgress,
  useUpdateProgress,
} from '../hooks/useUpdateAvailability';
import { useI18n } from '../i18n';
import { openExternalUrl } from '../platform/bridge';
import {
  clampUpdateProgressPercent,
  formatEtaDuration,
  formatTransferSpeed,
  isCancellableUpdatePhase,
  resolveUpdateProgressPhaseLabel,
  resolveUpdateStageCapsule,
  shouldUseFocusedUpgradeView,
  UPDATE_STAGED_EVENT,
} from '../utils/updateAvailability';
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

function formatProgressBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
  const updateProgress = useUpdateProgress();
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
  const [cancelling, setCancelling] = useState(false);
  const [cancelNotice, setCancelNotice] = useState('');
  const [morphTransition, setMorphTransition] = useState<{
    leaving: 'normal' | 'focused' | null;
    leavingWidthPx: number;
    epoch: number;
  } | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const pollCancelledRef = useRef<boolean>(false);
  const reloadTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const morphLeaveTimerRef = useRef<number | null>(null);
  const morphFinishTimerRef = useRef<number | null>(null);
  const morphActiveRef = useRef<boolean>(false);
  const morphEpochRef = useRef<number>(0);
  const panelSizeSnapRef = useRef<{ width: number; height: number } | null>(null);
  const prevFocusedModeRef = useRef<boolean | null>(null);
  const mountedRef = useRef<boolean>(true);
  const checkSeqRef = useRef<number>(0);
  const lastProgressSignalAtRef = useRef<number>(0);
  const progressDoneRefreshKeyRef = useRef<string>('');
  const latestProgressRef = useRef<UpdateProgressInfo | null>(updateProgress);
  latestProgressRef.current = updateProgress;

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
    if (morphLeaveTimerRef.current !== null) {
      window.clearTimeout(morphLeaveTimerRef.current);
      morphLeaveTimerRef.current = null;
    }
    if (morphFinishTimerRef.current !== null) {
      window.clearTimeout(morphFinishTimerRef.current);
      morphFinishTimerRef.current = null;
    }
    morphActiveRef.current = false;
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
      prevFocusedModeRef.current = null;
      panelSizeSnapRef.current = null;
      setMorphTransition(null);
      if (panelRef.current) {
        panelRef.current.style.width = '';
        panelRef.current.style.height = '';
        panelRef.current.style.maxWidth = '';
        panelRef.current.style.transition = '';
      }
      clearAllTimers();
      return;
    }
    let cancelled = false;
    lastProgressSignalAtRef.current = 0;
    progressDoneRefreshKeyRef.current = '';
    setUpgradedDone(false);
    setRestarting(false);
    setRestartingTargetVer('');
    setApplying(false);
    setShowNotes(false);
    setErrorMsg('');
    setCancelling(false);
    setCancelNotice('');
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
    if (updateProgress) {
      lastProgressSignalAtRef.current = Date.now();
    }
  }, [updateProgress]);

  useEffect(() => {
    if (!open) return;
    const onStaged = (ev: Event) => {
      const detail = (ev as CustomEvent<StagedUpdateInfo>).detail;
      if (detail && typeof detail === 'object') {
        setStagedUpdate(detail);
      }
    };
    window.addEventListener(UPDATE_STAGED_EVENT, onStaged as EventListener);
    return () => {
      window.removeEventListener(UPDATE_STAGED_EVENT, onStaged as EventListener);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !updateProgress) return;
    if (updateProgress.mode !== 'auto' && updateProgress.mode !== 'stage') return;
    if (updateProgress.phase !== 'done') return;
    const key = `${updateProgress.mode}:${updateProgress.updated_at || ''}:${updateProgress.version || ''}`;
    if (progressDoneRefreshKeyRef.current === key) return;
    progressDoneRefreshKeyRef.current = key;
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await api.getUpdateConfig();
        if (cancelled || !mountedRef.current) return;
        publishUpdateConfig(cfg);
        setStagedUpdate(cfg.staged_update || null);
      } catch {
        // 忽略刷新失败，下一次检查或事件会继续同步暂存包
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, updateProgress]);

  const progressPollActive = Boolean(
    open && (applying || updateProgress?.active)
  );

  useEffect(() => {
    if (!progressPollActive) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled || !mountedRef.current) return;
      if (Date.now() - lastProgressSignalAtRef.current <= 1200) return;
      try {
        const p = await api.getUpdateProgress();
        if (cancelled || !mountedRef.current) return;
        if (p && typeof p === 'object') {
          publishUpdateProgress(p);
        }
      } catch {
        // SSE 未断且网络波动时静默跳过，由下一轮轮询兜底
      }
    };
    const timer = window.setInterval(() => {
      void tick();
    }, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [progressPollActive]);

  const focusedUpgradeMode = shouldUseFocusedUpgradeView({
    applying,
    restarting,
    upgradedDone,
    progress: updateProgress,
  });

  // 持续采样静止态面板真实像素尺寸，为检查更新 <-> 聚焦升级态同步宽高形变提供精确起手帧
  useEffect(() => {
    if (!open || !mounted) return;
    const panel = panelRef.current;
    if (!panel) return;
    const capture = () => {
      if (morphActiveRef.current) return;
      const rect = panel.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        panelSizeSnapRef.current = { width: rect.width, height: rect.height };
      }
    };
    capture();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(capture);
    ro.observe(panel);
    return () => ro.disconnect();
  }, [open, mounted, panelRef]);

  // 同步宽高同心形变 + 锁宽交叉叠化：彻底消除高度瞬塌与宽度硬挤的生硬切屏感
  useLayoutEffect(() => {
    if (!open || !mounted) return;
    const panel = panelRef.current;
    if (!panel) return;
    const prevMode = prevFocusedModeRef.current;
    prevFocusedModeRef.current = focusedUpgradeMode;

    if (prevMode === null || prevMode === focusedUpgradeMode) {
      const rect = panel.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && !morphActiveRef.current) {
        panelSizeSnapRef.current = { width: rect.width, height: rect.height };
      }
      return;
    }

    const from = panelSizeSnapRef.current;
    if (!from || from.width <= 0 || from.height <= 0) {
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      setMorphTransition(null);
      return;
    }

    if (morphLeaveTimerRef.current !== null) {
      window.clearTimeout(morphLeaveTimerRef.current);
      morphLeaveTimerRef.current = null;
    }
    if (morphFinishTimerRef.current !== null) {
      window.clearTimeout(morphFinishTimerRef.current);
      morphFinishTimerRef.current = null;
    }

    // 1. 先清掉上一次可能残留的内联尺寸，测量新视图在目标 max-w 下的真实自然宽高
    panel.style.transition = 'none';
    panel.style.width = '';
    panel.style.height = '';
    panel.style.maxWidth = '';
    const targetRect = panel.getBoundingClientRect();
    const toW = targetRect.width;
    const toH = targetRect.height;

    const epoch = ++morphEpochRef.current;
    morphActiveRef.current = true;
    setMorphTransition({
      leaving: prevMode ? 'focused' : 'normal',
      leavingWidthPx: from.width,
      epoch,
    });

    // 2. 锁定回切换前的真实像素宽高作为起手帧并强制回流提交
    panel.style.width = `${from.width}px`;
    panel.style.height = `${from.height}px`;
    panel.style.maxWidth = 'none';
    void panel.offsetWidth;

    // 3. 启动宽高同频 Apple 阻尼曲线形变（360ms）
    panel.style.transition =
      'width 360ms cubic-bezier(0.32, 0.72, 0, 1), height 360ms cubic-bezier(0.32, 0.72, 0, 1), background-color 260ms ease';
    panel.style.width = `${toW}px`;
    panel.style.height = `${toH}px`;

    // 4. 退场层 165ms 虚化淡净后立即卸载 DOM
    morphLeaveTimerRef.current = window.setTimeout(() => {
      morphLeaveTimerRef.current = null;
      setMorphTransition((cur) =>
        cur && cur.epoch === epoch ? { ...cur, leaving: null } : cur
      );
    }, 180);

    // 5. 形变落座后归还自适应布局
    morphFinishTimerRef.current = window.setTimeout(() => {
      morphFinishTimerRef.current = null;
      morphActiveRef.current = false;
      if (panelRef.current) {
        panelRef.current.style.transition = '';
        panelRef.current.style.width = '';
        panelRef.current.style.height = '';
        panelRef.current.style.maxWidth = '';
        const finalRect = panelRef.current.getBoundingClientRect();
        if (finalRect.width > 0 && finalRect.height > 0) {
          panelSizeSnapRef.current = {
            width: finalRect.width,
            height: finalRect.height,
          };
        }
      }
      setMorphTransition((cur) => (cur && cur.epoch === epoch ? null : cur));
    }, 380);
  }, [open, mounted, focusedUpgradeMode, panelRef]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        if (!focusedUpgradeMode) {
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
  }, [open, focusedUpgradeMode, onClose]);

  const handleToggleAutoUpdate = async () => {
    if (!canAutoUpdate || savingConfig || applying || restarting) {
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

  const markLocalProgressCancelled = (mode?: string, version?: string) => {
    const prev = latestProgressRef.current;
    publishUpdateProgress({
      active: false,
      cancellable: false,
      mode: mode || prev?.mode,
      phase: 'cancelled',
      version: version || prev?.version,
      asset_name: prev?.asset_name,
      downloaded_bytes: prev?.downloaded_bytes || 0,
      total_bytes: prev?.total_bytes || 0,
      percent: prev?.percent ?? -1,
      speed_bytes_per_sec: 0,
      eta_seconds: 0,
    });
  };

  const handleCancelDownload = async () => {
    if (cancelling) return;
    const prev = latestProgressRef.current;
    const wasApplying = applying || prev?.mode === 'apply';
    setCancelling(true);
    try {
      const res = await api.cancelSystemUpdate();
      if (!mountedRef.current) return;
      if (res.cancelled || res.phase === 'cancelled') {
        setCancelNotice(
          tr(
            '已取消本次下载，可随时重新升级',
            'Download cancelled. You can retry anytime.'
          )
        );
        setApplying(false);
        setRestarting(false);
        markLocalProgressCancelled(
          wasApplying ? 'apply' : prev?.mode,
          prev?.version
        );
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiRequestError && err.status === 409) {
        setCancelNotice(
          tr(
            '已进入校验或安装阶段，暂时无法取消，请耐心等待完成。',
            'Verification or installation has started; it can no longer be cancelled.'
          )
        );
      } else {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : tr('取消下载失败，请稍后重试', 'Failed to cancel download. Please try again.')
        );
      }
    } finally {
      if (mountedRef.current) {
        setCancelling(false);
      }
    }
  };

  const handleApplyUpdate = async () => {
    if (applying || restarting) return;
    setApplying(true);
    setErrorMsg('');
    setCancelling(false);
    setCancelNotice('');
    try {
      const res = await api.applySystemUpdate({
        source_id: OFFICIAL_GITHUB_SOURCE.id,
      });
      if (res.cancelled) {
        setApplying(false);
        setCancelNotice(
          tr(
            '已取消本次下载，可随时重新升级',
            'Download cancelled. You can retry anytime.'
          )
        );
        markLocalProgressCancelled('apply', res.latest_version || undefined);
        return;
      }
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
      if (latestProgressRef.current?.phase === 'cancelled') {
        setCancelNotice(
          tr(
            '已取消本次下载，可随时重新升级',
            'Download cancelled. You can retry anytime.'
          )
        );
        return;
      }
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

  const progressVisible = Boolean(
    applying ||
      (updateProgress?.active && updateProgress.phase !== 'restarting')
  );
  const backgroundDownloadActive = Boolean(
    updateProgress?.active &&
      (updateProgress.mode === 'auto' || updateProgress.mode === 'stage') &&
      updateProgress.phase !== 'restarting' &&
      updateProgress.phase !== 'done'
  );
  const progressSnapshot: UpdateProgressInfo | null = progressVisible
    ? updateProgress?.active
      ? updateProgress
      : {
          active: true,
          phase: 'checking',
          downloaded_bytes: 0,
          total_bytes: 0,
          percent: -1,
          speed_bytes_per_sec: 0,
          eta_seconds: 0,
          version: latestVersion !== '--' ? latestVersion : undefined,
        }
    : null;
  const progressPhase = progressSnapshot?.phase || 'checking';
  const progressVersion =
    progressSnapshot?.version || (latestVersion !== '--' ? latestVersion : '');
  const progressPct = clampUpdateProgressPercent(progressSnapshot?.percent);
  const progressIndeterminate =
    progressPct === null ||
    progressPhase === 'checking' ||
    progressPhase === 'checksum';
  const progressPostDownloadWorking =
    !progressIndeterminate &&
    (progressPhase === 'verifying' ||
      progressPhase === 'extracting' ||
      progressPhase === 'applying');
  const progressBarValue = progressIndeterminate
    ? undefined
    : progressPct ?? undefined;
  const progressPhaseTitle = resolveUpdateProgressPhaseLabel(
    progressPhase,
    progressSnapshot?.mode,
    tr
  );
  const progressPercentLabel =
    progressPct !== null
      ? `${progressPct}%`
      : progressPhase === 'downloading'
      ? tr('下载中...', 'Downloading...')
      : tr('处理中...', 'Working...');
  const progressDownloaded = progressSnapshot?.downloaded_bytes || 0;
  const progressTotal = progressSnapshot?.total_bytes || 0;
  let progressLeftText = '';
  if (progressPhase === 'downloading') {
    if (progressTotal > 0) {
      progressLeftText = `${formatProgressBytes(progressDownloaded)} / ${formatProgressBytes(progressTotal)}`;
    } else if (progressDownloaded > 0) {
      progressLeftText = tr(
        `已下载 ${formatProgressBytes(progressDownloaded)}`,
        `Downloaded ${formatProgressBytes(progressDownloaded)}`
      );
    } else {
      progressLeftText = tr('准备下载...', 'Starting download...');
    }
  } else if (progressPhase === 'verifying') {
    progressLeftText =
      progressSnapshot?.asset_name ||
      tr('校验 SHA-256 完整性', 'Verifying SHA-256 integrity');
  } else if (progressPhase === 'checksum') {
    progressLeftText = tr('获取官方校验清单', 'Fetching official checksums');
  } else if (progressPhase === 'checking') {
    progressLeftText = tr('查询最新正式版', 'Checking latest release');
  } else {
    progressLeftText =
      progressSnapshot?.asset_name ||
      tr('准备安装新版本', 'Preparing installation');
  }
  const progressRightText = [
    formatTransferSpeed(progressSnapshot?.speed_bytes_per_sec),
    formatEtaDuration(progressSnapshot?.eta_seconds, tr),
  ]
    .filter(Boolean)
    .join(' · ');
  const progressStepIndex =
    progressPhase === 'checking' ||
    progressPhase === 'checksum' ||
    progressPhase === 'downloading'
      ? 0
      : progressPhase === 'verifying'
      ? 1
      : progressPhase === 'extracting' ||
        progressPhase === 'applying' ||
        progressPhase === 'restarting' ||
        progressPhase === 'done'
      ? 2
      : 0;
  const progressSteps = [
    { key: 'download', label: tr('下载安装包', 'Download') },
    { key: 'verify', label: tr('SHA-256 验签', 'SHA-256 Verify') },
    { key: 'install', label: tr('安装准备', 'Install') },
  ];

  const effectiveFocusPhase = upgradedDone
    ? 'done'
    : restarting
    ? 'restarting'
    : updateProgress?.active
    ? updateProgress.phase
    : applying
    ? 'checking'
    : progressPhase;
  const focusVersion =
    restartingTargetVer ||
    progressVersion ||
    (latestVersion !== '--' ? latestVersion : '');
  const focusHoldFull =
    effectiveFocusPhase === 'verifying' ||
    effectiveFocusPhase === 'extracting' ||
    effectiveFocusPhase === 'applying' ||
    effectiveFocusPhase === 'restarting' ||
    effectiveFocusPhase === 'done';
  const focusRawPct = clampUpdateProgressPercent(updateProgress?.percent);
  const focusPercent: number | null = focusHoldFull ? 100 : focusRawPct;
  const focusIndeterminate =
    !focusHoldFull &&
    (focusPercent === null ||
      effectiveFocusPhase === 'checking' ||
      effectiveFocusPhase === 'checksum');
  const focusDownloaded = updateProgress?.downloaded_bytes || 0;
  const focusTotal = updateProgress?.total_bytes || 0;
  const focusBytesText =
    focusTotal > 0
      ? `${formatProgressBytes(focusDownloaded)} / ${formatProgressBytes(focusTotal)}`
      : focusDownloaded > 0
      ? formatProgressBytes(focusDownloaded)
      : '';
  const focusCancellable =
    !restarting &&
    !upgradedDone &&
    (progressSnapshot?.cancellable ??
      isCancellableUpdatePhase(effectiveFocusPhase)) &&
    isCancellableUpdatePhase(effectiveFocusPhase);
  const backgroundCancellable =
    backgroundDownloadActive &&
    (updateProgress?.cancellable ?? isCancellableUpdatePhase(progressPhase)) &&
    isCancellableUpdatePhase(progressPhase);
  const focusStageCapsule = resolveUpdateStageCapsule(
    effectiveFocusPhase,
    tr
  );
  const focusStagePillCls =
    focusStageCapsule.tone === 'amber'
      ? 'bg-amber-500/12 text-amber-700 border-amber-500/25 dark:bg-amber-400/15 dark:text-amber-300 dark:border-amber-400/25'
      : focusStageCapsule.tone === 'indigo'
      ? 'bg-indigo-500/12 text-indigo-700 border-indigo-500/25 dark:bg-indigo-400/15 dark:text-indigo-300 dark:border-indigo-400/25'
      : focusStageCapsule.tone === 'emerald'
      ? 'bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:bg-emerald-400/15 dark:text-emerald-300 dark:border-emerald-400/25'
      : focusStageCapsule.tone === 'slate'
      ? 'bg-slate-500/12 text-slate-600 border-slate-500/20 dark:bg-white/[0.08] dark:text-slate-300 dark:border-white/[0.1]'
      : 'bg-blue-500/10 text-blue-700 border-blue-500/20 dark:bg-blue-500/15 dark:text-sky-300 dark:border-sky-400/25';
  const focusStageDotCls =
    focusStageCapsule.tone === 'amber'
      ? 'bg-amber-500 dark:bg-amber-400'
      : focusStageCapsule.tone === 'indigo'
      ? 'bg-indigo-500 dark:bg-indigo-400'
      : focusStageCapsule.tone === 'emerald'
      ? 'bg-emerald-500 dark:bg-emerald-400'
      : focusStageCapsule.tone === 'slate'
      ? 'bg-slate-400'
      : 'bg-sky-500 dark:bg-sky-400';
  const focusVersionTransition =
    currentVersion &&
    currentVersion !== '--' &&
    focusVersion &&
    focusVersion !== currentVersion
      ? `${currentVersion} → ${focusVersion}`
      : focusVersion;
  const focusTitle = upgradedDone
    ? tr('升级完成', 'Upgrade Complete')
    : restarting
    ? tr('正在重启 MailLite', 'Restarting MailLite')
    : tr('正在更新 MailLite', 'Updating MailLite');
  const focusFootNote = isDesktopRuntime
    ? tr(
        '完成后自动重启客户端 · 本地邮箱数据完整保留',
        'Restarts automatically when ready · Local mailboxes remain intact'
      )
    : tr(
        '完成后自动重启恢复 · 本地邮箱数据完整保留',
        'Restarts automatically when ready · Local mailboxes remain intact'
      );
  const focusLeftMetric =
    effectiveFocusPhase === 'downloading'
      ? focusBytesText || tr('准备下载...', 'Starting download...')
      : effectiveFocusPhase === 'verifying'
      ? tr('SHA-256 完整性校验', 'SHA-256 verification')
      : effectiveFocusPhase === 'extracting' || effectiveFocusPhase === 'applying'
      ? updateProgress?.asset_name || tr('原子替换安装中', 'Applying atomic update')
      : effectiveFocusPhase === 'restarting'
      ? tr('正在切换新版本', 'Switching to new version')
      : effectiveFocusPhase === 'done'
      ? tr('新版本已就绪', 'New version ready')
      : tr('连接 GitHub 官方源', 'Connecting to GitHub');
  const focusRightMetric = [
    formatTransferSpeed(updateProgress?.speed_bytes_per_sec),
    formatEtaDuration(updateProgress?.eta_seconds, tr),
  ]
    .filter(Boolean)
    .join(' · ');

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

  const autoUpdateDesc = canAutoUpdate
    ? tr(
        '开启后，新版本将通过 GitHub 官方源在后台自动下载验签，并在下次启动时安装。',
        'When enabled, new versions download and verify from GitHub Official in the background and install on next launch.'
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

  const focusedContent = (isLeaving: boolean) => (
    <div
      data-update-focused-view={isLeaving ? undefined : '1'}
      className="p-6 bg-gradient-to-b from-white to-[#fafcff] dark:from-[#1a1e29] dark:to-[#12151d] ring-1 ring-inset ring-white/80 dark:ring-white/[0.06] space-y-5"
    >
      {/* 顶部居中：应用图标 + 主标题 + 版本跃迁胶囊 */}
      <div className="flex flex-col items-center text-center gap-2.5">
        <div className="p-[3px] rounded-[16px] bg-gradient-to-br from-blue-500/30 via-sky-400/15 to-transparent">
          <img
            src="/icon-192.png"
            alt="MailLite"
            className="w-12 h-12 rounded-[13px] object-cover shadow-md shadow-blue-600/25 block"
          />
        </div>
        <h3 className="text-[18px] font-bold tracking-tight text-slate-900 dark:text-white leading-snug">
          {focusTitle}
        </h3>
        {focusVersionTransition && (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-blue-500/8 dark:bg-blue-500/14 border border-blue-500/15 dark:border-blue-400/20 text-blue-700 dark:text-blue-300 font-mono font-semibold text-[11px] tabular-nums">
            {focusVersionTransition}
          </span>
        )}
      </div>

      {/* 中部进度区：大号百分比 + 融合阶段胶囊 + 微光进度条 + 体积/速率行 */}
      <div className="space-y-2.5 pt-0.5">
        <div className="flex items-center justify-between gap-3">
          <span
            className={`font-mono font-bold leading-none tracking-tight tabular-nums text-slate-900 dark:text-white ${
              focusPercent !== null ? 'text-[26px]' : 'text-[17px] text-slate-600 dark:text-slate-300'
            }`}
          >
            {focusPercent !== null ? `${focusPercent}%` : tr('准备中', 'Preparing')}
          </span>
          <span
            data-update-stage-pill={isLeaving ? undefined : '1'}
            data-stage-phase={isLeaving ? undefined : effectiveFocusPhase}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11.5px] font-semibold leading-none shrink-0 transition-colors ${focusStagePillCls}`}
          >
            {upgradedDone ? (
              <Check className="w-3 h-3 shrink-0" />
            ) : (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${focusStageDotCls} ${
                  focusStageCapsule.pulsing ? 'animate-pulse' : ''
                }`}
              />
            )}
            <span>{focusStageCapsule.label}</span>
          </span>
        </div>

        <div
          role={isLeaving ? undefined : 'progressbar'}
          aria-valuemin={isLeaving ? undefined : 0}
          aria-valuemax={isLeaving ? undefined : 100}
          aria-valuenow={
            isLeaving || focusIndeterminate ? undefined : focusPercent ?? undefined
          }
          className="relative h-[7px] w-full overflow-hidden rounded-full bg-slate-200/90 dark:bg-white/[0.08]"
        >
          {focusIndeterminate ? (
            <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-blue-500/30 via-sky-500/85 to-blue-500/30 animate-pulse" />
          ) : (
            <div
              className={`h-full rounded-full transition-[width] duration-300 ease-out ${
                upgradedDone
                  ? 'bg-gradient-to-r from-emerald-500 to-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.4)]'
                  : 'bg-gradient-to-r from-blue-600 to-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.45)]'
              } ${
                effectiveFocusPhase === 'applying' ||
                effectiveFocusPhase === 'verifying' ||
                effectiveFocusPhase === 'extracting' ||
                effectiveFocusPhase === 'restarting'
                  ? 'animate-pulse'
                  : ''
              }`}
              style={{ width: `${focusPercent ?? 0}%` }}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-3 font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
          <span className="truncate">{focusLeftMetric}</span>
          {focusRightMetric && (
            <span className="shrink-0">{focusRightMetric}</span>
          )}
        </div>
      </div>

      {/* 底部克制次级取消按钮 + 极淡安全说明 */}
      <div className="space-y-2.5 pt-0.5">
        {upgradedDone ? (
          <div
            data-update-done-bar={isLeaving ? undefined : '1'}
            className="w-full py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/12 border border-emerald-200/80 dark:border-emerald-400/25 text-emerald-700 dark:text-emerald-300 font-semibold text-xs text-center"
          >
            {tr('正在刷新界面...', 'Reloading interface...')}
          </div>
        ) : focusCancellable ? (
          <button
            type="button"
            data-update-cancel-btn={isLeaving ? undefined : '1'}
            disabled={isLeaving || cancelling}
            onClick={() => void handleCancelDownload()}
            className="w-full py-2.5 rounded-xl bg-slate-100 hover:bg-rose-50 hover:text-rose-600 border border-slate-200/90 hover:border-rose-200 dark:bg-white/[0.06] dark:hover:bg-rose-500/14 dark:text-slate-200 dark:hover:text-rose-300 dark:border-white/[0.09] dark:hover:border-rose-500/30 text-slate-700 font-semibold text-xs cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed mh-pressable"
          >
            {cancelling
              ? tr('正在取消...', 'Cancelling...')
              : tr('取消下载', 'Cancel Download')}
          </button>
        ) : (
          <button
            type="button"
            disabled
            data-update-cancel-btn={isLeaving ? undefined : 'disabled'}
            className="w-full py-2.5 rounded-xl border border-slate-200/80 dark:border-white/[0.07] bg-slate-100/70 dark:bg-white/[0.03] text-slate-400 dark:text-slate-500 font-medium text-xs cursor-not-allowed"
          >
            {restarting
              ? tr('正在重启并恢复服务...', 'Restarting...')
              : tr('验证与替换中，请稍候...', 'Verifying & replacing...')}
          </button>
        )}

        <p className="text-center text-[11px] text-slate-400 dark:text-slate-500">
          {focusFootNote}
        </p>
      </div>
    </div>
  );

  const normalContent = (
    <div className="flex flex-col max-h-[90vh] w-full">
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
                    backgroundDownloadActive ||
                    (!hasUpdate && !hasStagedNewer)
                  }
                  onClick={() => void handleApplyUpdate()}
                  className={primaryBtnCls}
                >
                  {backgroundDownloadActive || applying ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">
                    {backgroundDownloadActive
                      ? progressPct !== null
                        ? tr(
                            `后台下载中 ${progressPct}%`,
                            `Downloading ${progressPct}%`
                          )
                        : tr('后台下载中...', 'Downloading...')
                      : hasStagedNewer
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

          {cancelNotice && !errorMsg && (
            <div
              data-update-cancel-notice="1"
              className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/90 dark:border-white/[0.08] flex items-center justify-between gap-3 text-[11.5px] text-slate-600 dark:text-slate-300"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
                <span className="truncate">{cancelNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setCancelNotice('')}
                aria-label={tr('关闭提示', 'Dismiss')}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:hover:text-white dark:hover:bg-white/10 cursor-pointer shrink-0 mh-pressable"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* 2. 实时下载与安装进度面板 / 重启状态 */}
          {progressSnapshot && (
            <div
              data-update-progress-card="1"
              className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-200 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0 text-blue-600 dark:text-blue-400" />
                  <div className="font-semibold text-xs truncate">
                    {progressPhaseTitle}
                  </div>
                  {progressVersion && (
                    <span className="px-1.5 py-0.5 rounded-md bg-blue-500/12 text-blue-700 dark:bg-blue-400/15 dark:text-blue-200 font-mono text-[10.5px] shrink-0">
                      {progressVersion}
                    </span>
                  )}
                </div>
                <span className="font-mono font-bold text-lg tabular-nums tracking-tight shrink-0">
                  {progressPercentLabel}
                </span>
              </div>

              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressBarValue}
                className="relative h-2 w-full overflow-hidden rounded-full bg-blue-100/90 dark:bg-blue-950/70"
              >
                {progressIndeterminate || progressPct === null ? (
                  <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-blue-500/35 via-blue-600/85 to-blue-500/35 animate-pulse" />
                ) : (
                  <div
                    className={`h-full rounded-full bg-gradient-to-r from-blue-500 to-sky-400 transition-[width] duration-200 ease-out ${
                      progressPostDownloadWorking ? 'animate-pulse' : ''
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                )}
              </div>

              <div className="flex items-center justify-between gap-3 text-[11px] tabular-nums opacity-90">
                <span className="truncate font-mono">{progressLeftText}</span>
                {progressRightText && (
                  <span className="shrink-0 font-mono">{progressRightText}</span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap text-[10.5px]">
                {progressSteps.map((step, idx) => {
                  const stepDone =
                    idx < progressStepIndex || progressPhase === 'done';
                  const stepCurrent =
                    idx === progressStepIndex && progressPhase !== 'done';
                  return (
                    <React.Fragment key={step.key}>
                      {idx > 0 && (
                        <span className="text-blue-400/60 dark:text-blue-300/40">
                          →
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md font-medium ${
                          stepCurrent
                            ? 'bg-blue-600 text-white dark:bg-blue-500'
                            : stepDone
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-blue-500/10 text-blue-700/70 dark:text-blue-200/60'
                        }`}
                      >
                        {stepDone && <Check className="w-3 h-3" />}
                        {step.label}
                      </span>
                    </React.Fragment>
                  );
                })}
              </div>

              {backgroundCancellable && (
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    data-update-inline-cancel-btn="1"
                    disabled={cancelling}
                    onClick={() => void handleCancelDownload()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-500/40 text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/10 font-medium text-[11px] cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed mh-pressable"
                  >
                    {cancelling ? (
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    ) : (
                      <X className="w-3 h-3 shrink-0" />
                    )}
                    <span>
                      {cancelling
                        ? tr('正在取消...', 'Cancelling...')
                        : tr('取消下载', 'Cancel Download')}
                    </span>
                  </button>
                </div>
              )}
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
  );

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      onClick={() => {
        if (!focusedUpgradeMode) onClose();
      }}
      className="fixed inset-0 z-[70] bg-black/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full rounded-[22px] ${
          focusedUpgradeMode
            ? 'max-w-[404px] bg-white dark:bg-[#141822]'
            : 'max-w-[580px] bg-slate-100/95 dark:bg-[#0b0d12]'
        } border border-slate-200/90 dark:border-white/[0.09] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]`}
      >
        {morphTransition?.leaving && (
          <div
            key={`leave-${morphTransition.epoch}`}
            aria-hidden="true"
            inert
            style={{ width: `${morphTransition.leavingWidthPx}px` }}
            className="mh-update-view-leave"
          >
            {morphTransition.leaving === 'focused'
              ? focusedContent(true)
              : normalContent}
          </div>
        )}
        <div
          key={
            morphTransition
              ? `enter-${focusedUpgradeMode ? 'focused' : 'normal'}-${morphTransition.epoch}`
              : focusedUpgradeMode
              ? 'steady-focused'
              : 'steady-normal'
          }
          className={
            morphTransition
              ? 'mh-update-view-enter w-full min-h-0 flex flex-col'
              : 'w-full min-h-0 flex flex-col'
          }
        >
          {focusedUpgradeMode ? focusedContent(false) : normalContent}
        </div>
      </div>
    </div>
  );
};
