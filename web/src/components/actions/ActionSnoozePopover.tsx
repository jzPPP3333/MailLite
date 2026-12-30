import React, { useEffect, useState } from 'react';
import { Clock, Loader2, RotateCcw, X } from 'lucide-react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import {
  SNOOZE_PRESETS,
  computeSnoozePresetUnix,
  formatUnixDateTime,
  formatUnixToLocalInput,
  parseLocalDateTimeInputToUnix,
  snoozeIsActive,
} from '../../utils/actionsHelpers';

export interface ActionSnoozePopoverProps {
  open: boolean;
  messageId: number;
  messageSubject?: string;
  currentSnoozedUntil?: number;
  currentSnoozeNote?: string;
  onClose: () => void;
  onDone?: (result: { cleared: boolean; snoozedUntil: number; note: string }) => void;
  onError?: (message: string) => void;
}

export const ActionSnoozePopover: React.FC<ActionSnoozePopoverProps> = ({
  open,
  messageId,
  messageSubject,
  currentSnoozedUntil,
  currentSnoozeNote,
  onClose,
  onDone,
  onError,
}) => {
  const { tr } = useI18n();
  const [customWhen, setCustomWhen] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    setErr('');
    setBusy(false);
    setNote(currentSnoozeNote || '');
    setCustomWhen(
      currentSnoozedUntil && currentSnoozedUntil > 0
        ? formatUnixToLocalInput(currentSnoozedUntil)
        : ''
    );
  }, [open, messageId, currentSnoozedUntil, currentSnoozeNote]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const applySnooze = async (untilUnix: number, noteText: string) => {
    if (busy) return;
    if (!untilUnix || untilUnix * 1000 <= Date.now()) {
      const msg = tr('请选择未来的稍后处理时间', 'Pick a future time to snooze');
      setErr(msg);
      onError?.(msg);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await api.snoozeMessage(messageId, untilUnix, noteText.trim() || undefined);
      onDone?.({ cleared: false, snoozedUntil: untilUnix, note: noteText.trim() });
      onClose();
    } catch (e: unknown) {
      const msg =
        e instanceof Error && e.message
          ? e.message
          : tr('设置稍后处理失败', 'Failed to snooze message');
      setErr(msg);
      onError?.(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleCustomConfirm = () => {
    const until = parseLocalDateTimeInputToUnix(customWhen);
    void applySnooze(until, note);
  };

  const handleClearSnooze = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await api.clearMessageSnooze(messageId);
      onDone?.({ cleared: true, snoozedUntil: 0, note: '' });
      onClose();
    } catch (e: unknown) {
      const msg =
        e instanceof Error && e.message
          ? e.message
          : tr('取消稍后处理失败', 'Failed to clear snooze');
      setErr(msg);
      onError?.(msg);
    } finally {
      setBusy(false);
    }
  };

  const isCurrentlySnoozed = snoozeIsActive(currentSnoozedUntil, Date.now());
  const nowMs = Date.now();

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/40 dark:bg-black/60 backdrop-blur-xs desktop-no-drag"
      role="dialog"
      aria-modal="true"
      aria-label={tr('稍后处理', 'Snooze message')}
      data-mh-modal-open="1"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-[min(94vw,380px)] rounded-2xl bg-white dark:bg-[#1F1F23] border border-black/[0.08] dark:border-white/[0.10] shadow-2xl p-4 space-y-3 text-[#18181B] dark:text-[#F2F1ED] select-none">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-black/[0.055] dark:bg-white/[0.08] flex items-center justify-center shrink-0">
              <Clock className="w-3.5 h-3.5 text-[#4B4944] dark:text-[#C5C3BC]" />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold truncate">
                {tr('稍后处理', 'Snooze')}
              </div>
              {messageSubject && (
                <div className="text-[11px] text-[#8A8780] dark:text-[#8E8C86] truncate">
                  {messageSubject}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            title={tr('关闭', 'Close')}
            aria-label={tr('关闭', 'Close')}
            className="p-1 rounded-md text-[#8A8780] hover:text-[#18181B] hover:bg-black/[0.06] dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {isCurrentlySnoozed && currentSnoozedUntil ? (
          <div className="px-2.5 py-2 rounded-xl bg-amber-50/80 dark:bg-amber-500/10 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed">
            {tr(
              `当前已挂起，将于 ${formatUnixDateTime(currentSnoozedUntil)} 回流`,
              `Currently snoozed until ${formatUnixDateTime(currentSnoozedUntil)}`
            )}
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-1.5">
          {SNOOZE_PRESETS.map((preset) => {
            const until = computeSnoozePresetUnix(preset.key, nowMs);
            return (
              <button
                key={preset.key}
                type="button"
                disabled={busy}
                onClick={() => void applySnooze(until, note)}
                title={formatUnixDateTime(until)}
                className="px-2.5 py-2 rounded-xl border border-black/[0.08] dark:border-white/[0.10] bg-white/80 dark:bg-white/[0.04] hover:bg-black/[0.04] dark:hover:bg-white/[0.08] text-[12px] font-medium text-[#3B3935] dark:text-[#DEDCD5] transition-colors cursor-pointer disabled:opacity-50 text-left"
              >
                {tr(preset.labelZh, preset.labelEn)}
              </button>
            );
          })}
        </div>

        <div className="space-y-1.5">
          <label className="block text-[11px] font-medium text-[#7E7B74] dark:text-[#9A9892]">
            {tr('自定义日期时间', 'Custom date & time')}
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="datetime-local"
              value={customWhen}
              onChange={(e) => setCustomWhen(e.target.value)}
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-black/[0.09] dark:border-white/[0.10] bg-white dark:bg-white/[0.04] text-[12px] outline-none focus:border-tg-accent"
            />
            <button
              type="button"
              disabled={busy || !customWhen}
              onClick={handleCustomConfirm}
              className="shrink-0 px-3 py-1.5 rounded-lg bg-[#1C1B19] hover:bg-black text-white dark:bg-[#ECEAE3] dark:hover:bg-white dark:text-[#141416] text-[12px] font-semibold cursor-pointer disabled:opacity-45"
            >
              {tr('确定', 'Set')}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-[11px] font-medium text-[#7E7B74] dark:text-[#9A9892]">
            {tr('备注（可选）', 'Note (optional)')}
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={tr('例如：明早跟进报价', 'e.g. Follow up tomorrow morning')}
            className="w-full px-2.5 py-1.5 rounded-lg border border-black/[0.09] dark:border-white/[0.10] bg-white dark:bg-white/[0.04] text-[12px] outline-none focus:border-tg-accent"
          />
        </div>

        {err && (
          <div className="text-[11.5px] text-rose-600 dark:text-rose-400 leading-relaxed">
            {err}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          {isCurrentlySnoozed ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClearSnooze()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RotateCcw className="w-3 h-3" />
              )}
              <span>{tr('取消稍后处理并立即回流', 'Cancel snooze & return now')}</span>
            </button>
          ) : (
            <span className="text-[11px] text-[#8A8780] dark:text-[#8E8C86]">
              {tr('到期后邮件自动回到收件箱', 'Returns to inbox automatically')}
            </span>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-[#57554F] hover:bg-black/[0.05] dark:text-[#BDBBB4] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            {tr('关闭', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
};