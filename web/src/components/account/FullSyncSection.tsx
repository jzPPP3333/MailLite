import React, { useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { api, type Account } from '../../api/client';
import { useI18n } from '../../i18n';

export interface FullSyncSectionProps {
  editingAccount: Account;
  enabled: boolean;
  onTriggered: () => void;
  onError: (msg: string) => void;
}

export const FullSyncSection: React.FC<FullSyncSectionProps> = ({
  editingAccount,
  enabled,
  onTriggered,
  onError,
}) => {
  const { tr } = useI18n();
  const [triggeringFull, setTriggeringFull] = useState(false);
  const [fullSyncStartedHint, setFullSyncStartedHint] = useState(false);

  useEffect(() => {
    setFullSyncStartedHint(false);
  }, [editingAccount.id]);

  const handleTriggerFullSync = async () => {
    setTriggeringFull(true);
    onError('');
    try {
      await api.syncAccountFull(editingAccount.id);
      setFullSyncStartedHint(true);
      onTriggered();
    } catch (err: unknown) {
      onError(
        err instanceof Error
          ? err.message
          : tr('启动全量拉取失败', 'Failed to start full sync')
      );
    } finally {
      setTriggeringFull(false);
    }
  };

  return (
    <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200/90 dark:border-white/[0.08] space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>{tr('全量历史收件箱回填', 'Full Historical Inbox Sync')}</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {editingAccount.syncing_full
              ? tr(
                  `正在后台按批回填：${editingAccount.sync_synced || 0} / ${
                    editingAccount.sync_total || '?'
                  } 封（支持断点续传，可关闭窗口）`,
                  `Backfilling in batches: ${editingAccount.sync_synced || 0} / ${
                    editingAccount.sync_total || '?'
                  } (resumable in background)`
                )
              : editingAccount.sync_queued
              ? tr(
                  '已加入全量回填队列（当前保持实时收信，前序邮箱完成后自动接力）',
                  'Queued for full backfill (live listening active, starts automatically next)'
                )
              : fullSyncStartedHint
              ? tr(
                  '已在后台启动全量历史回填（由近及远静默入库，不弹历史通知）',
                  'Full historical backfill started in background (newest first, silent)'
                )
              : tr(
                  `本地已缓存 ${editingAccount.total_count} 封邮件 · 倒序分批补齐历史邮件且不弹通知`,
                  `${editingAccount.total_count} messages cached locally · Backfills older emails silently in batches`
                )}
          </div>
        </div>

        {!editingAccount.syncing_full && !editingAccount.sync_queued && (
          <button
            type="button"
            disabled={triggeringFull || !enabled}
            onClick={handleTriggerFullSync}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/10 hover:bg-blue-600/20 text-blue-700 dark:bg-blue-500/20 dark:hover:bg-blue-500/30 dark:text-blue-300 font-semibold transition-colors disabled:opacity-50 cursor-pointer"
          >
            {triggeringFull ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>
              {editingAccount.full_sync_done
                ? tr('重新扫描历史邮件', 'Re-scan All History')
                : tr('拉取全部历史邮件', 'Pull All Historical Mail')}
            </span>
          </button>
        )}
      </div>

      {editingAccount.syncing_full && (
        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
          <div
            className="h-full bg-blue-600 dark:bg-blue-400 rounded-full transition-all duration-300"
            style={{
              width: `${
                editingAccount.sync_total && editingAccount.sync_total > 0
                  ? Math.min(
                      100,
                      Math.max(
                        4,
                        Math.round(
                          ((editingAccount.sync_synced || 0) /
                            editingAccount.sync_total) *
                            100
                        )
                      )
                    )
                  : 15
              }%`,
            }}
          />
        </div>
      )}
    </div>
  );
};
