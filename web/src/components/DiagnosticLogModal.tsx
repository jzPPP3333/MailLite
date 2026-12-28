import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  Download,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  getRecentServerErrors,
  type DiagnosticEvent,
  type DiagnosticLogBundle,
} from '../api/client';
import { useI18n } from '../i18n';
import { downloadOrSaveTextFile } from '../platform/bridge';

import {
  FALLBACK_DIAGNOSTIC_FILENAME,
  buildSelectedDiagnosticsContent,
  formatDiagnosticBytes,
  type SelectedDiagnosticsContent,
} from '../utils/diagnostics';

export { buildSelectedDiagnosticsContent, type SelectedDiagnosticsContent };

export interface DiagnosticLogModalProps {
  open: boolean;
  mode: 'feedback' | 'viewer';
  initialBundle?: DiagnosticLogBundle | null;
  initialSelectedEventIds?: string[];
  initialViewMode?: 'events' | 'recent';
  onClose: () => void;
  onApplyAttachment?: (payload: {
    file: File;
    bundle: DiagnosticLogBundle;
    viewMode: 'events' | 'recent';
    selectedEventIds: string[];
    summaryLabel: string;
  }) => void;
  onDetachAttachment?: () => void;
}

function formatEventTime(raw: string, isEn: boolean): string {
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString(isEn ? 'en-US' : 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const DiagnosticLogModal: React.FC<DiagnosticLogModalProps> = ({
  open,
  mode,
  initialBundle,
  initialSelectedEventIds,
  initialViewMode,
  onClose,
  onApplyAttachment,
  onDetachAttachment,
}) => {
  const { isEn, tr } = useI18n();
  const [bundle, setBundle] = useState<DiagnosticLogBundle | null>(
    initialBundle || null
  );
  const [viewMode, setViewMode] = useState<'events' | 'recent'>(
    initialViewMode || 'events'
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(
    initialSelectedEventIds ? [...initialSelectedEventIds] : []
  );
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const wasOpenRef = useRef(false);
  const loadSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadBundle = async (isRefresh: boolean) => {
    const reqSeq = ++loadSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const next = await api.getSystemDiagnosticsLog({ mode: 'recent' });
      if (loadSeqRef.current !== reqSeq) return;
      setBundle(next);
      const validIds = new Set((next.events || []).map((ev) => ev.id));
      setSelectedIds((prev) => prev.filter((id) => validIds.has(id)));
    } catch {
      if (loadSeqRef.current !== reqSeq) return;
      setError(
        tr(
          isRefresh
            ? '刷新失败，请稍后重试'
            : '拉取诊断日志失败，请稍后重试',
          isRefresh
            ? 'Refresh failed, please try again'
            : 'Failed to fetch diagnostic logs, please retry'
        )
      );
    } finally {
      if (loadSeqRef.current === reqSeq) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setViewMode(initialViewMode || 'events');
      setSelectedIds(
        initialSelectedEventIds ? [...initialSelectedEventIds] : []
      );
      setError('');
      setCopied(false);
      if (initialBundle) {
        setBundle(initialBundle);
      } else {
        void loadBundle(false);
      }
    } else if (!open && wasOpenRef.current) {
      loadSeqRef.current += 1;
      setLoading(false);
    }
    wasOpenRef.current = open;
    // 仅在打开瞬间同步初始参数，避免父组件重渲染导致重置勾选状态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const recentErrors = getRecentServerErrors();
  const recentReqIndex = new Map<string, number>();
  recentErrors.forEach((err, idx) => {
    if (err.request_id && !recentReqIndex.has(err.request_id)) {
      recentReqIndex.set(err.request_id, idx);
    }
  });

  const allEvents: DiagnosticEvent[] = bundle?.events || [];
  const orderedEvents = allEvents
    .map((ev, idx) => ({ ev, idx }))
    .sort((a, b) => {
      const ra = a.ev.request_id
        ? recentReqIndex.get(a.ev.request_id)
        : undefined;
      const rb = b.ev.request_id
        ? recentReqIndex.get(b.ev.request_id)
        : undefined;
      const aHit = ra !== undefined;
      const bHit = rb !== undefined;
      if (aHit !== bHit) return aHit ? -1 : 1;
      if (aHit && bHit && ra !== rb) return (ra as number) - (rb as number);
      return a.idx - b.idx;
    })
    .map((item) => item.ev);

  const selectedPreview = useMemo(() => {
    if (!bundle) return null;
    return buildSelectedDiagnosticsContent(bundle, selectedIds);
  }, [bundle, selectedIds]);

  const displayedContent =
    viewMode === 'events'
      ? selectedPreview?.content || ''
      : bundle?.content || '';
  const displayedFilename =
    (viewMode === 'events'
      ? selectedPreview?.filename
      : bundle?.filename) || FALLBACK_DIAGNOSTIC_FILENAME;

  const displayedSizeBytes =
    viewMode === 'events'
      ? selectedPreview?.sizeBytes ?? 0
      : bundle?.size_bytes ?? 0;
  const displayedLineCount =
    viewMode === 'events'
      ? selectedPreview?.lineCount ?? 0
      : bundle?.line_count ?? 0;
  const displayedErrorCount =
    viewMode === 'events'
      ? selectedPreview?.errorCount ?? 0
      : bundle?.error_count ?? 0;
  const displayedWarnCount =
    viewMode === 'events'
      ? selectedPreview?.warnCount ?? 0
      : bundle?.warn_count ?? 0;

  const title =
    mode === 'feedback'
      ? tr('选择并预览诊断日志', 'Select & Preview Diagnostic Logs')
      : tr('本地诊断日志', 'Local Diagnostic Logs');

  function buildApplyPayload(
    srcBundle: DiagnosticLogBundle,
    curViewMode: 'events' | 'recent',
    curSelectedIds: string[]
  ) {
    if (curViewMode === 'events') {
      const built = buildSelectedDiagnosticsContent(srcBundle, curSelectedIds);
      const file = new File(
        [built.content],
        built.filename || FALLBACK_DIAGNOSTIC_FILENAME,
        { type: 'text/plain;charset=utf-8' }
      );
      const count = curSelectedIds.length;
      return {
        file,
        bundle: srcBundle,
        viewMode: 'events' as const,
        selectedEventIds: [...curSelectedIds],
        summaryLabel: tr(
          `已附带 · ${count} 条错误`,
          `Attached · ${count} errors`
        ),
      };
    }
    const file = new File(
      [srcBundle.content || ''],
      srcBundle.filename || FALLBACK_DIAGNOSTIC_FILENAME,
      { type: 'text/plain;charset=utf-8' }
    );
    return {
      file,
      bundle: srcBundle,
      viewMode: 'recent' as const,
      selectedEventIds: [] as string[],
      summaryLabel: tr('已附带 · 近期日志', 'Attached · Recent'),
    };
  }

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    setSelectedIds(orderedEvents.map((ev) => ev.id));
  };

  const handleSelectLatestOne = () => {
    if (orderedEvents.length === 0) return;
    setSelectedIds([orderedEvents[0].id]);
  };

  const handleClearSelection = () => {
    setSelectedIds([]);
  };

  const handleRefresh = () => {
    if (loading) return;
    void loadBundle(true);
  };

  const handleCopy = async () => {
    if (!displayedContent) return;
    const ok = await copyText(displayedContent);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = async () => {
    if (!displayedContent || downloading) return;
    setDownloading(true);
    setError('');
    try {
      const res = await downloadOrSaveTextFile(
        displayedFilename,
        displayedContent,
        'text/plain;charset=utf-8'
      );
      if (!res.ok && !res.cancelled) {
        setError(
          res.error ||
            tr(
              '下载诊断日志失败，请稍后重试',
              'Failed to download diagnostic logs, please try again'
            )
        );
      }
    } catch (e: unknown) {
      setError(
        e instanceof Error
          ? e.message
          : tr(
              '下载诊断日志失败，请稍后重试',
              'Failed to download diagnostic logs, please try again'
            )
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleApply = () => {
    if (!bundle) return;
    onApplyAttachment?.(
      buildApplyPayload(
        bundle,
        viewMode,
        viewMode === 'events' ? selectedIds : []
      )
    );
    onClose();
  };

  const handleDetach = () => {
    onDetachAttachment?.();
    onClose();
  };

  if (!open || typeof document === 'undefined') return null;

  const modalNode = (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center p-4 bg-black/45"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-diagnostic-log-modal="1"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-[#1c1c1e] text-[#1d1d1f] dark:text-tg-text shadow-xl text-left"
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2.5 border-b border-black/[0.06] dark:border-white/[0.08]">
          <span className="text-[13px] font-semibold">{title}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('关闭', 'Close')}
            className="inline-flex items-center justify-center w-6 h-6 rounded-md text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.05] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-4 py-3 flex flex-col gap-2.5 min-h-0 overflow-y-auto">
          <div className="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-500/10 border border-sky-200/70 dark:border-sky-400/20 text-[11px] leading-relaxed text-sky-700 dark:text-sky-200">
            {tr(
              '已自动脱敏：不含邮箱密码、邮件正文、真实邮箱地址及本机用户名路径。',
              'Automatically sanitized: excludes passwords, message bodies, raw email addresses, and local usernames.'
            )}
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.06] text-[11px] w-fit">
            <button
              type="button"
              onClick={() => setViewMode('events')}
              aria-pressed={viewMode === 'events'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                viewMode === 'events'
                  ? 'bg-white dark:bg-[#2c2c2e] text-[#1d1d1f] dark:text-white shadow-xs'
                  : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-white'
              }`}
            >
              <span>{tr('按错误挑选', 'By Error')}</span>
              <span className="px-1.5 py-0.5 rounded-full bg-rose-500/12 text-rose-600 dark:bg-rose-400/20 dark:text-rose-300 text-[10px] tabular-nums">
                {allEvents.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('recent')}
              aria-pressed={viewMode === 'recent'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                viewMode === 'recent'
                  ? 'bg-white dark:bg-[#2c2c2e] text-[#1d1d1f] dark:text-white shadow-xs'
                  : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-white'
              }`}
            >
              <span>{tr('全部近期日志', 'Recent All')}</span>
            </button>
          </div>

          {viewMode === 'events' ? (
            allEvents.length > 0 ? (
              <div className="flex flex-col gap-1.5 min-h-0">
                <div className="flex items-center gap-1.5 text-[10.5px]">
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    className="px-2 py-0.5 rounded-md font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] transition-colors cursor-pointer"
                  >
                    {tr('全选', 'All')}
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectLatestOne}
                    className="px-2 py-0.5 rounded-md font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] transition-colors cursor-pointer"
                  >
                    {tr('仅选最近 1 条', 'Latest 1')}
                  </button>
                  <button
                    type="button"
                    onClick={handleClearSelection}
                    className="px-2 py-0.5 rounded-md font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] transition-colors cursor-pointer"
                  >
                    {tr('清空', 'Clear')}
                  </button>
                </div>
                <div className="max-h-[210px] overflow-y-auto overscroll-contain flex flex-col gap-1 pr-0.5">
                  {orderedEvents.map((ev) => {
                    const checked = selectedIds.includes(ev.id);
                    const isRecentHit = Boolean(
                      ev.request_id && recentReqIndex.has(ev.request_id)
                    );
                    const isError =
                      String(ev.level || '').toUpperCase() === 'ERROR';
                    return (
                      <label
                        key={ev.id}
                        className={`flex items-start gap-2 px-2.5 py-2 rounded-xl border cursor-pointer transition-colors ${
                          checked
                            ? 'border-sky-400/60 dark:border-sky-400/40 bg-sky-50/80 dark:bg-sky-500/10'
                            : isRecentHit
                            ? 'border-sky-300/70 dark:border-sky-400/30 bg-sky-50/40 dark:bg-sky-500/[0.06]'
                            : 'border-black/[0.07] dark:border-white/[0.09] bg-black/[0.02] dark:bg-white/[0.03] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelected(ev.id)}
                          className="mt-0.5 w-3.5 h-3.5 shrink-0 accent-sky-500 cursor-pointer"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold tracking-wide ${
                                isError
                                  ? 'bg-rose-500/12 text-rose-600 dark:bg-rose-400/20 dark:text-rose-300'
                                  : 'bg-amber-500/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300'
                              }`}
                            >
                              {String(ev.level || '').toUpperCase() || 'WARN'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08] text-[9.5px] font-mono text-[#3a3a3c] dark:text-[#d8d8de]">
                              {ev.kind || 'app'}
                            </span>
                            <span className="text-[10px] text-[#6e6e73] dark:text-tg-muted tabular-nums">
                              {formatEventTime(ev.time, isEn)}
                            </span>
                            {isRecentHit && (
                              <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-700 dark:bg-sky-400/20 dark:text-sky-200 text-[9.5px] font-semibold">
                                {tr('刚刚发生', 'Just now')}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] leading-relaxed text-[#1d1d1f] dark:text-tg-text break-words">
                            {ev.summary || tr('（无摘要）', '(no summary)')}
                          </div>
                          {ev.request_id ? (
                            <div className="mt-0.5 text-[10px] font-mono text-[#6e6e73] dark:text-tg-muted break-all">
                              request_id: {ev.request_id}
                            </div>
                          ) : null}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="px-2.5 py-3 rounded-lg bg-black/[0.03] dark:bg-white/[0.04] text-[11px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
                {tr(
                  '近期日志中未发现异常错误记录，可切换到「全部近期日志」查看或导出环境摘要。',
                  'No recent error or warning entries found. Switch to "Recent All" to view or export the environment summary.'
                )}
              </div>
            )
          ) : null}

          {bundle ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-[#6e6e73] dark:text-tg-muted">
              <span className="font-mono text-[#1d1d1f] dark:text-tg-text break-all">
                {displayedFilename}
              </span>
              <span>{formatDiagnosticBytes(displayedSizeBytes)}</span>
              <span>
                {displayedLineCount} {tr('行', 'lines')}
              </span>
              <span>
                Error {displayedErrorCount} · Warn {displayedWarnCount}
              </span>
              {bundle.truncated && (
                <span>{tr('（已截断）', '(truncated)')}</span>
              )}
              {!bundle.log_file_available && (
                <span className="text-amber-600 dark:text-amber-300">
                  {tr('当前仅含环境摘要', 'Environment summary only')}
                </span>
              )}
            </div>
          ) : null}

          {error ? (
            <div className="text-[11px] text-rose-600 dark:text-rose-300">
              {error}
            </div>
          ) : null}

          <pre className="min-h-[180px] max-h-[42vh] overflow-auto overscroll-contain rounded-xl bg-black/[0.04] dark:bg-white/[0.06] px-3 py-2 text-[11px] leading-relaxed font-mono whitespace-pre text-[#1d1d1f] dark:text-tg-text">
            {loading && !bundle
              ? tr('正在加载诊断日志…', 'Loading diagnostic logs…')
              : displayedContent ||
                tr('暂无日志内容', 'No log content available')}
          </pre>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5 px-4 py-2.5 border-t border-black/[0.06] dark:border-white/[0.08]">
          <button
            type="button"
            disabled={loading}
            onClick={handleRefresh}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-default"
          >
            {loading ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            <span>{tr('刷新', 'Refresh')}</span>
          </button>
          <button
            type="button"
            disabled={!displayedContent}
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-default"
          >
            {copied ? (
              <Check className="w-3 h-3" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
            <span>
              {copied ? tr('已复制', 'Copied') : tr('复制', 'Copy')}
            </span>
          </button>
          <button
            type="button"
            disabled={!displayedContent || downloading}
            onClick={() => void handleDownload()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-default"
          >
            {downloading ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Download className="w-3 h-3" />
            )}
            <span>{tr('下载', 'Download')}</span>
          </button>
          {mode === 'feedback' ? (
            <>
              <button
                type="button"
                onClick={handleDetach}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/10 transition-colors cursor-pointer"
              >
                <span>{tr('取消附带', 'Detach')}</span>
              </button>
              <button
                type="button"
                disabled={
                  !bundle ||
                  (viewMode === 'events' && selectedIds.length === 0)
                }
                onClick={handleApply}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-tg-accent hover:bg-tg-accent-hover text-white disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-default"
              >
                <span>{tr('应用到附件', 'Apply to Attachment')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-tg-accent hover:bg-tg-accent-hover text-white transition-colors cursor-pointer"
            >
              <span>{tr('关闭', 'Close')}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
};