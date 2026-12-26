import React, { useEffect, useState } from 'react';
import {
  Check,
  FileText,
  Loader2,
  SlidersHorizontal,
} from 'lucide-react';
import {
  api,
  getRecentServerErrors,
  type DiagnosticLogBundle,
} from '../api/client';
import { useI18n } from '../i18n';
import { DiagnosticLogModal } from './DiagnosticLogModal';
import {
  DIAGNOSTIC_LOG_FILE_PREFIX,
  buildSelectedDiagnosticsContent,
  createDiagnosticLogFile,
  formatDiagnosticBytes,
  isDiagnosticLogFile,
  pickDefaultSelectedEventIds,
} from '../utils/diagnostics';

export {
  DIAGNOSTIC_LOG_FILE_PREFIX,
  createDiagnosticLogFile,
  isDiagnosticLogFile,
};

export interface FeedbackDiagnosticControlProps {
  attached: boolean;
  onAttachFile: (file: File) => void;
  onDetachFile: () => void;
  size?: 'xs' | 'sm';
  className?: string;
}

export const FeedbackDiagnosticControl: React.FC<
  FeedbackDiagnosticControlProps
> = ({
  attached,
  onAttachFile,
  onDetachFile,
  size = 'xs',
  className = '',
}) => {
  const { tr } = useI18n();
  const [bundle, setBundle] = useState<DiagnosticLogBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'events' | 'recent'>('events');
  const [selectedEventIds, setSelectedEventIds] = useState<string[]>([]);
  const [summaryLabel, setSummaryLabel] = useState('');

  useEffect(() => {
    if (!attached) {
      setBundle(null);
      setModalOpen(false);
      setSelectedEventIds([]);
      setSummaryLabel('');
      setError('');
    }
  }, [attached]);

  const handleToggle = async () => {
    if (loading) return;
    if (attached) {
      setError('');
      setBundle(null);
      setModalOpen(false);
      setSelectedEventIds([]);
      setSummaryLabel('');
      onDetachFile();
      return;
    }
    setLoading(true);
    setError('');
    try {
      const next = await api.getSystemDiagnosticsLog({ mode: 'recent' });
      setBundle(next);
      const events = next.events || [];
      if (events.length > 0) {
        const recentRequestIds = new Set(
          getRecentServerErrors()
            .map((item) => item.request_id)
            .filter(Boolean)
        );
        const defaults = pickDefaultSelectedEventIds(events, recentRequestIds);
        const built = buildSelectedDiagnosticsContent(next, defaults);
        onAttachFile(
          new File(
            [built.content],
            built.filename || 'maillite-diagnostics.txt',
            { type: 'text/plain;charset=utf-8' }
          )
        );
        setSelectedEventIds(defaults);
        setViewMode('events');
        setSummaryLabel(
          tr(
            `已附带 · ${defaults.length} 条错误`,
            `Attached · ${defaults.length} errors`
          )
        );
      } else {
        onAttachFile(createDiagnosticLogFile(next));
        setSelectedEventIds([]);
        setViewMode('recent');
        setSummaryLabel(tr('已附带 · 近期日志', 'Attached · Recent'));
      }
    } catch {
      setError(
        tr(
          '拉取诊断日志失败，请稍后重试',
          'Failed to fetch diagnostic logs, please retry'
        )
      );
    } finally {
      setLoading(false);
    }
  };

  const handleOpenModal = () => {
    setModalOpen(true);
  };

  const paddingClass =
    size === 'sm' ? 'px-2.5 py-1 text-[11.5px]' : 'px-2.5 py-0.5 text-[11px]';

  const compactMeta =
    bundle && attached && viewMode === 'recent'
      ? `${formatDiagnosticBytes(bundle.size_bytes)}${
          bundle.error_count > 0 ? ` · ${bundle.error_count} err` : ''
        }`
      : '';

  return (
    <div className={`relative inline-flex flex-wrap items-center gap-1.5 ${className}`}>
      <button
        type="button"
        data-feedback-diagnostic-trigger="1"
        aria-pressed={attached}
        disabled={loading}
        onClick={() => void handleToggle()}
        title={
          attached
            ? tr('点击移除诊断日志附件', 'Click to remove diagnostic log attachment')
            : tr(
                '附带已脱敏的诊断日志，协助快速定位问题',
                'Attach sanitized diagnostic logs to speed up triage'
              )
        }
        className={`inline-flex items-center gap-1 max-w-[220px] rounded-full font-medium transition-colors cursor-pointer select-none ${paddingClass} ${
          attached
            ? 'bg-sky-500/12 hover:bg-sky-500/18 text-sky-700 dark:bg-sky-400/20 dark:hover:bg-sky-400/28 dark:text-sky-200 border border-sky-500/25 dark:border-sky-400/30'
            : 'bg-black/[0.035] hover:bg-black/[0.07] text-[#86868b] dark:bg-white/[0.05] dark:hover:bg-white/[0.1] dark:text-tg-subtle border border-dashed border-black/[0.12] dark:border-white/[0.16]'
        }`}
      >
        {loading ? (
          <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
        ) : attached ? (
          <Check className="w-3 h-3 shrink-0" />
        ) : (
          <FileText className="w-3 h-3 shrink-0 opacity-80" />
        )}
        <span className="truncate">
          {attached
            ? summaryLabel || tr('已附带日志', 'Logs Attached')
            : tr('附带诊断日志', 'Attach Logs')}
        </span>
        {compactMeta ? (
          <span className="text-[10px] opacity-80 tabular-nums shrink-0">
            {compactMeta}
          </span>
        ) : null}
      </button>

      {attached && (
        <button
          type="button"
          data-feedback-diagnostic-preview-trigger="1"
          onClick={handleOpenModal}
          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.05] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
        >
          <SlidersHorizontal className="w-2.5 h-2.5" />
          <span>{tr('预览 / 选择', 'Preview / Select')}</span>
        </button>
      )}

      {error ? (
        <span className="text-[10.5px] text-rose-600 dark:text-rose-300">
          {error}
        </span>
      ) : null}

      <DiagnosticLogModal
        open={modalOpen}
        mode="feedback"
        initialBundle={bundle}
        initialSelectedEventIds={selectedEventIds}
        initialViewMode={viewMode}
        onClose={() => setModalOpen(false)}
        onApplyAttachment={(payload) => {
          setBundle(payload.bundle);
          setViewMode(payload.viewMode);
          setSelectedEventIds(payload.selectedEventIds);
          setSummaryLabel(payload.summaryLabel);
          onAttachFile(payload.file);
          setModalOpen(false);
        }}
        onDetachAttachment={() => {
          setBundle(null);
          setSelectedEventIds([]);
          setSummaryLabel('');
          setModalOpen(false);
          onDetachFile();
        }}
      />
    </div>
  );
};