import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  KeyRound,
  ListChecks,
  Loader2,
  RefreshCw,
  Rss,
  X,
} from 'lucide-react';
import {
  api,
  type TGTriagePlan,
  type TriageSenderCandidate,
} from '../api/client';
import { useModalPresence } from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import {
  cleanPreviewText,
  formatTGChatListTime,
  getAvatarGradient,
  getAvatarInitials,
} from './tgUtils';

export interface TriageExecutionResult {
  markedReadOTPIDs: number[];
  archivedSenderKeys: string[];
}

interface TelegramTriageModalProps {
  open: boolean;
  accountScopeId: number;
  onClose: () => void;
  onApplied: (result: TriageExecutionResult) => void;
}

export const TelegramTriageModal: React.FC<TelegramTriageModalProps> = ({
  open,
  accountScopeId,
  onClose,
  onApplied,
}) => {
  const { tr } = useI18n();
  const { mounted, backdropRef, panelRef } = useModalPresence(open);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [plan, setPlan] = useState<TGTriagePlan | null>(null);
  const [markOTPsRead, setMarkOTPsRead] = useState(true);
  const [selectedFeeds, setSelectedFeeds] = useState<Record<string, boolean>>(
    {}
  );
  const [errMsg, setErrMsg] = useState('');
  const [prevOpen, setPrevOpen] = useState(open);

  const justOpened = open && !prevOpen;
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setLoading(true);
      setApplying(false);
      setPlan(null);
      setMarkOTPsRead(true);
      setSelectedFeeds({});
      setErrMsg('');
    }
  }

  const fetchPlan = useCallback(async () => {
    setLoading(true);
    setErrMsg('');
    try {
      const data = await api.getTGTriage(accountScopeId);
      setPlan(data);
      setMarkOTPsRead((data.unread_otp_count || 0) > 0);
      const nextMap: Record<string, boolean> = {};
      for (const s of data.feed_senders || []) {
        nextMap[s.sender_key] = true;
      }
      setSelectedFeeds(nextMap);
    } catch (e: any) {
      setErrMsg(e.message || tr('加载分拣计划失败', 'Failed to load triage plan'));
    } finally {
      setLoading(false);
    }
  }, [accountScopeId, tr]);

  useEffect(() => {
    if (open) {
      fetchPlan();
    }
  }, [open, fetchPlan]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!mounted) return null;

  const effectiveLoading = loading || justOpened;
  const activePlan = justOpened ? null : plan;
  const feedList: TriageSenderCandidate[] = activePlan?.feed_senders || [];
  const chosenFeedKeys = feedList
    .filter((f) => selectedFeeds[f.sender_key])
    .map((f) => f.sender_key);
  const otpIDs = markOTPsRead ? activePlan?.unread_otp_ids || [] : [];
  const totalSelectedActions = otpIDs.length + chosenFeedKeys.length;

  const toggleAllFeeds = () => {
    const allSelected = chosenFeedKeys.length === feedList.length;
    const next: Record<string, boolean> = {};
    for (const f of feedList) {
      next[f.sender_key] = !allSelected;
    }
    setSelectedFeeds(next);
  };

  const handleApply = async () => {
    if (applying || totalSelectedActions === 0) return;
    setApplying(true);
    setErrMsg('');
    try {
      if (otpIDs.length > 0) {
        await api.messageAction('mark_read', otpIDs);
      }
      if (chosenFeedKeys.length > 0) {
        await api.updateTGPrefsBatch(chosenFeedKeys, 'archive');
      }
      onApplied({
        markedReadOTPIDs: otpIDs,
        archivedSenderKeys: chosenFeedKeys,
      });
      onClose();
    } catch (e: any) {
      setErrMsg(e.message || tr('执行分拣失败', 'Failed to apply triage'));
    } finally {
      setApplying(false);
    }
  };

  const isClean =
    !effectiveLoading &&
    activePlan &&
    (activePlan.unread_otp_count || 0) === 0 &&
    feedList.length === 0;

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      style={!open ? { pointerEvents: 'none' } : undefined}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-tg-panel border border-slate-200 dark:border-tg-elevated shadow-2xl flex flex-col max-h-[84vh] overflow-hidden"
      >
        {/* 顶栏 */}
        <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-tg-canvas flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-tg-accent/15 text-tg-accent-ink dark:text-tg-accent-soft flex items-center justify-center shrink-0">
              <ListChecks className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {tr('一分钟快速分拣', 'One-Minute Quick Triage')}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-tg-subtle truncate">
                {tr(
                  '安全无损整理：消掉验证码红点、折叠机器通知，执行后支持撤销',
                  'Non-destructive cleanup: mark OTPs read & fold feeds, with instant Undo'
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={fetchPlan}
              disabled={effectiveLoading}
              title={tr('重新扫描待整理项', 'Rescan inbox')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer mh-pressable"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${effectiveLoading ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              title={tr('关闭', 'Close')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer mh-pressable"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 主体列表 */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {errMsg && (
            <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-600 dark:text-rose-300">
              {errMsg}
            </div>
          )}

          {effectiveLoading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-slate-400 dark:text-tg-subtle">
              <Loader2 className="w-5 h-5 animate-spin text-tg-accent" />
              <span>
                {tr(
                  '正在本地扫描可整理的验证码与通知...',
                  'Scanning local mailbox threads...'
                )}
              </span>
            </div>
          ) : isClean ? (
            <div className="py-10 px-4 text-center flex flex-col items-center gap-2">
              <div className="w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                {tr('收件箱已清爽整洁', 'Inbox is already tidy')}
              </div>
              <div className="text-xs text-slate-500 dark:text-tg-subtle max-w-xs">
                {tr(
                  '当前没有积压的未读验证码或待折叠的机器通知会话，重要人物对话始终留在最前排。',
                  'No unread OTPs or unarchived automated feeds remaining. People conversations stay front and center.'
                )}
              </div>
            </div>
          ) : (
            <>
              {/* 分组 1：未读验证码一键标为已读 */}
              {(activePlan?.unread_otp_count || 0) > 0 && (
                <div
                  data-anime-stagger
                  className="rounded-xl bg-slate-50 dark:bg-tg-surface border border-slate-200/80 dark:border-tg-border p-3"
                >
                  <div
                    role="checkbox"
                    aria-checked={markOTPsRead}
                    tabIndex={0}
                    onClick={() => setMarkOTPsRead((v) => !v)}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault();
                        setMarkOTPsRead((v) => !v);
                      }
                    }}
                    className="flex items-center justify-between gap-3 cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-5 h-5 rounded-md flex items-center justify-center border transition-colors shrink-0 ${
                          markOTPsRead
                            ? 'bg-tg-accent border-tg-accent text-white'
                            : 'bg-white dark:bg-tg-panel border-slate-300 dark:border-tg-border-strong'
                        }`}
                      >
                        {markOTPsRead && <Check className="w-3.5 h-3.5" />}
                      </span>

                      <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                        <KeyRound className="w-4 h-4" />
                      </div>

                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          {tr('登录与安全验证码', 'Verification Codes')}{' '}
                          <span className="text-slate-400 dark:text-tg-subtle font-normal tabular-nums">
                            ({activePlan?.unread_otp_count})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-tg-subtle truncate">
                          {(activePlan?.stale_unread_otp_count || 0) > 0
                            ? tr(
                                `含 ${activePlan?.stale_unread_otp_count} 封超过 24 小时的旧码 · 保留原信仅消除未读红点`,
                                `Includes ${activePlan?.stale_unread_otp_count} older than 24h · Marks as read safely`
                              )
                            : tr(
                                '安全保留原邮件，仅批量消除未读红点',
                                'Keeps emails intact and clears unread badges'
                              )}
                        </div>
                      </div>
                    </div>

                    <span className="shrink-0 text-[11px] font-semibold text-tg-accent-ink dark:text-tg-accent-soft">
                      {tr('标为已读', 'Mark Read')}
                    </span>
                  </div>
                </div>
              )}

              {/* 分组 2：机器通知与订阅会话批量归档折叠 */}
              {feedList.length > 0 && (
                <div
                  data-anime-stagger
                  className="rounded-xl bg-slate-50 dark:bg-tg-surface border border-slate-200/80 dark:border-tg-border overflow-hidden"
                >
                  <div className="px-3 py-2.5 border-b border-slate-200/70 dark:border-tg-border flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
                      <Rss className="w-3.5 h-3.5 text-tg-accent" />
                      <span>
                        {tr('机器通知与订阅发件人', 'Automated Feeds & Alerts')}{' '}
                        <span className="font-normal text-slate-400 dark:text-tg-subtle tabular-nums">
                          ({chosenFeedKeys.length}/{feedList.length})
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={toggleAllFeeds}
                      className="text-[11px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                    >
                      {chosenFeedKeys.length === feedList.length
                        ? tr('取消全选', 'Deselect all')
                        : tr('全选', 'Select all')}
                    </button>
                  </div>

                  <div className="max-h-60 overflow-y-auto divide-y divide-slate-200/60 dark:divide-tg-border">
                    {feedList.map((item) => {
                      const checked = Boolean(selectedFeeds[item.sender_key]);
                      const grad = getAvatarGradient(item.sender_key);
                      const ini = getAvatarInitials(
                        item.sender_name,
                        item.sender_address
                      );

                      return (
                        <div
                          key={item.sender_key}
                          onClick={() =>
                            setSelectedFeeds((prev) => ({
                              ...prev,
                              [item.sender_key]: !checked,
                            }))
                          }
                          className="px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100/80 dark:hover:bg-tg-hover cursor-pointer transition-colors"
                        >
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                              checked
                                ? 'bg-tg-accent border-tg-accent text-white'
                                : 'bg-white dark:bg-tg-panel border-slate-300 dark:border-tg-border-strong'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>

                          <div
                            className={`w-8 h-8 rounded-xl bg-gradient-to-br ${grad} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                          >
                            {ini}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                {item.sender_name}
                              </span>
                              <span className="text-[10.5px] text-slate-400 dark:text-tg-subtle shrink-0 tabular-nums">
                                {formatTGChatListTime(item.last_received_at)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-tg-subtle truncate">
                              {cleanPreviewText(item.last_subject) ||
                                item.sender_address}
                            </div>
                          </div>

                          <span className="shrink-0 inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-500 dark:text-tg-muted tabular-nums">
                            <Archive className="w-3 h-3 text-tg-accent" />
                            <span>{item.total_count}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* 底栏执行按钮 */}
        <div className="px-5 py-3 bg-slate-50 dark:bg-tg-canvas-deep border-t border-slate-200/80 dark:border-tg-canvas flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-slate-500 dark:text-tg-subtle">
            {tr(
              '置顶与含星标的会话已自动保护跳过',
              'Pinned and starred chats are automatically protected'
            )}
          </span>

          <button
            type="button"
            disabled={applying || totalSelectedActions === 0}
            onClick={handleApply}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-45 text-white text-xs font-semibold shadow-xs cursor-pointer mh-pressable"
          >
            {applying ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ListChecks className="w-3.5 h-3.5" />
            )}
            <span>
              {applying
                ? tr('正在整理...', 'Applying...')
                : tr(
                    `执行分拣计划 (${totalSelectedActions})`,
                    `Apply Triage Plan (${totalSelectedActions})`
                  )}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
