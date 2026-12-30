import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Check,
  Clock,
  Download,
  ExternalLink,
  HelpCircle,
  ListTodo,
  Loader2,
  MapPin,
  RotateCcw,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  api,
  type CalendarEventItem,
  type MessageSummary,
  type TaskItem,
} from '../api/client';
import { useI18n } from '../i18n';
import {
  ACTION_BOT_SEGMENTS,
  actionBotIncludesEvents,
  actionBotIncludesSnoozed,
  actionBotIncludesTasks,
  clampTaskPriority,
  formatMeetingVendor,
  formatSnoozeRemainingLabel,
  formatUnixDateTime,
  formatUnixTimeRange,
  groupCalendarEventsByPeriod,
  isSafeMeetingUrl,
  resolveRSVPStatus,
  rsvpStatusLabel,
  rsvpToneClass,
  taskPriorityLabel,
  type ActionBotSegment,
} from '../utils/actionsHelpers';
import { ActionSnoozePopover } from '../components/actions/ActionSnoozePopover';

export interface TelegramActionBotViewProps {
  /** 定位并跳转到对应发件人对话流 */
  onLocateMessage: (messageId: number) => void | Promise<void>;
  /** 外部刷新信号（SSE actions_changed 自增） */
  refreshTick?: number;
  onChanged?: () => void;
  onToast?: (message: string) => void;
}

export const TelegramActionBotView: React.FC<TelegramActionBotViewProps> = ({
  onLocateMessage,
  refreshTick = 0,
  onChanged,
  onToast,
}) => {
  const { isEn, tr } = useI18n();
  const [segment, setSegment] = useState<ActionBotSegment>('all');
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [snoozed, setSnoozed] = useState<MessageSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [tick, setTick] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [snoozeTarget, setSnoozeTarget] = useState<{
    messageId: number;
    subject?: string;
    snoozedUntil?: number;
    note?: string;
  } | null>(null);

  const bump = useCallback(() => {
    setTick((v) => v + 1);
    onChanged?.();
  }, [onChanged]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadErr('');
    Promise.all([
      api.listTasks({}).catch(() => ({ items: [] as TaskItem[], total: 0 })),
      api.listCalendarEvents({}).catch(() => ({ items: [] as CalendarEventItem[], total: 0 })),
      api
        .listMessages({ filter: 'snoozed', limit: 50, offset: 0 })
        .catch(() => ({ items: [] as MessageSummary[], total: 0 })),
    ])
      .then(([taskRes, evRes, msgRes]) => {
        if (cancelled) return;
        setTasks(Array.isArray(taskRes.items) ? taskRes.items : []);
        setEvents(Array.isArray(evRes.items) ? evRes.items : []);
        setSnoozed(Array.isArray(msgRes.items) ? msgRes.items : []);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoadErr(
          e instanceof Error && e.message
            ? e.message
            : tr('加载失败，请稍后重试', 'Failed to load. Please retry.')
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick, tick, tr]);

  const nowMs = Date.now();
  const openTasks = useMemo(() => tasks.filter((t) => t.status !== 'done'), [tasks]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === 'done'), [tasks]);
  const groupedEvents = useMemo(
    () => groupCalendarEventsByPeriod(events, nowMs),
    [events, nowMs]
  );

  const showTasks = actionBotIncludesTasks(segment);
  const showEvents = actionBotIncludesEvents(segment);
  const showSnoozed = actionBotIncludesSnoozed(segment);
  const isEmpty =
    (showTasks ? openTasks.length + doneTasks.length === 0 : true) &&
    (showEvents ? events.length === 0 : true) &&
    (showSnoozed ? snoozed.length === 0 : true);

  const handleToggleTask = async (task: TaskItem) => {
    if (busyKey) return;
    setBusyKey(`task:${task.id}`);
    try {
      const updated = await api.updateTask(task.id, {
        status: task.status === 'done' ? 'open' : 'done',
      });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      bump();
    } catch {
      // keep old state
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTask = async (task: TaskItem) => {
    if (busyKey) return;
    setBusyKey(`task:${task.id}`);
    try {
      await api.deleteTask(task.id);
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
      bump();
    } catch {
      // keep old state
    } finally {
      setBusyKey(null);
    }
  };

  const handleRsvp = async (
    ev: CalendarEventItem,
    status: 'accepted' | 'tentative' | 'declined'
  ) => {
    if (busyKey) return;
    setBusyKey(`ev:${ev.id}`);
    try {
      const res = await api.rsvpCalendarEvent(ev.id, status);
      if (res?.event) {
        setEvents((prev) => prev.map((x) => (x.id === ev.id ? res.event : x)));
      }
      onToast?.(
        res?.reply_queued
          ? tr(`已回复「${rsvpStatusLabel(status, false)}」并发送回执`, `Replied "${rsvpStatusLabel(status, true)}"`)
          : tr(`已标记为「${rsvpStatusLabel(status, false)}」`, `Marked as "${rsvpStatusLabel(status, true)}"`)
      );
      bump();
    } catch {
      // keep old state
    } finally {
      setBusyKey(null);
    }
  };

  const handleReturnNow = async (msg: MessageSummary) => {
    if (busyKey) return;
    setBusyKey(`msg:${msg.id}`);
    try {
      await api.clearMessageSnooze(msg.id);
      setSnoozed((prev) => prev.filter((x) => x.id !== msg.id));
      onToast?.(tr('已恢复收件', 'Returned to inbox'));
      bump();
    } catch (e: unknown) {
      onToast?.(
        e instanceof Error && e.message
          ? e.message
          : tr('提前回流失败', 'Failed to return message')
      );
    } finally {
      setBusyKey(null);
    }
  };

  const submitQuickTask = async () => {
    const title = quickTitle.trim();
    if (!title || quickBusy) return;
    setQuickBusy(true);
    try {
      const created = await api.createTask({
        title,
        priority: clampTaskPriority(1),
      });
      setQuickTitle('');
      setTasks((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
      onToast?.(tr('已新建待办', 'Task created'));
      bump();
    } catch (e: unknown) {
      onToast?.(
        e instanceof Error && e.message
          ? e.message
          : tr('新建待办失败', 'Failed to create task')
      );
    } finally {
      setQuickBusy(false);
    }
  };

  return (
    <div
      data-tg-action-bot="1"
      className="flex-1 min-h-0 min-w-0 flex flex-col bg-white dark:bg-tg-canvas"
    >
      {/* 顶部 Bot 身份栏 */}
      <div className="px-4 pt-4 pb-2 flex items-start gap-3 border-b border-black/[0.06] dark:border-white/[0.07] shrink-0">
        <div className="w-10 h-10 rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
          <ListTodo className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-bold text-[#1d1d1f] dark:text-tg-text truncate">
            {tr('行动助手 Bot', 'Actions Assistant Bot')}
          </div>
          <div className="text-[11.5px] text-[#86868b] dark:text-tg-muted leading-relaxed">
            {tr(
              '集中处理邮件里的待办、日程与稍后回流，一键定位原对话',
              'Handle tasks, events & snoozed mail from your inbox — jump back to the original chat'
            )}
          </div>
        </div>
      </div>

      {/* 分段过滤 */}
      <div className="px-4 py-2 flex items-center gap-1.5 overflow-x-auto shrink-0">
        {ACTION_BOT_SEGMENTS.map((seg) => {
          const active = segment === seg.key;
          const count =
            seg.key === 'all'
              ? openTasks.length + events.length + snoozed.length
              : seg.key === 'tasks'
              ? openTasks.length + doneTasks.length
              : seg.key === 'events'
              ? events.length
              : snoozed.length;
          return (
            <button
              key={seg.key}
              type="button"
              onClick={() => setSegment(seg.key)}
              data-action-bot-segment={seg.key}
              className={`px-2.5 py-1 rounded-full text-[11.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                active
                  ? 'bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416]'
                  : 'bg-black/[0.05] text-[#57554F] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:text-[#BDBBB4] dark:hover:bg-white/[0.12]'
              }`}
            >
              {tr(seg.labelZh, seg.labelEn)}
              <span className="ml-1 tabular-nums opacity-70">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="pane-quiet-scrollbar flex-1 min-h-0 overflow-y-auto px-4 pb-6 space-y-4">
        {loading && isEmpty ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px] text-[#86868b] dark:text-tg-muted">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{tr('加载中...', 'Loading...')}</span>
          </div>
        ) : loadErr ? (
          <div className="py-10 text-center space-y-2">
            <div className="text-[12px] text-rose-600 dark:text-rose-400">{loadErr}</div>
            <button
              type="button"
              onClick={() => bump()}
              className="px-3 py-1 rounded-lg text-[11.5px] font-medium bg-black/[0.055] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.12] cursor-pointer"
            >
              {tr('重试', 'Retry')}
            </button>
          </div>
        ) : isEmpty ? (
          <div className="py-12 text-center text-[12px] text-[#86868b] dark:text-tg-muted leading-relaxed">
            {tr(
              '这里暂时空空如也。在邮件或聊天里按 H 稍后处理、按 T 转为待办试试吧。',
              'Nothing here yet. Press H to snooze or T to convert a message into a task.'
            )}
          </div>
        ) : (
          <>
            {showTasks && (openTasks.length > 0 || doneTasks.length > 0) && (
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#6B6963] dark:text-[#A3A19A]">
                  <ListTodo className="w-3.5 h-3.5" />
                  <span>{tr('待办', 'Tasks')}</span>
                  <span className="tabular-nums opacity-70">{openTasks.length}</span>
                </div>
                {[...openTasks, ...doneTasks].map((task) => {
                  const done = task.status === 'done';
                  const p = clampTaskPriority(task.priority);
                  const busy = busyKey === `task:${task.id}`;
                  return (
                    <div
                      key={`at-${task.id}`}
                      data-action-bot-task={task.id}
                      className={`rounded-2xl border px-3.5 py-2.5 flex items-start gap-2.5 transition-colors ${
                        done
                          ? 'border-black/[0.05] dark:border-white/[0.06] bg-black/[0.02] dark:bg-white/[0.03] opacity-70'
                          : 'border-black/[0.07] dark:border-white/[0.08] bg-[#f8f8fa] dark:bg-tg-bubble-in hover:bg-white dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleTask(task)}
                        title={done ? tr('标记为未完成', 'Reopen') : tr('完成待办', 'Complete')}
                        className="mt-0.5 shrink-0 text-[#6B6963] dark:text-[#A3A19A] hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer disabled:opacity-50"
                      >
                        {done ? (
                          <Check className="w-4 h-4" />
                        ) : (
                          <span className="block w-4 h-4 rounded-full border-[1.5px] border-current" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[13.5px] font-medium text-[#1d1d1f] dark:text-tg-text break-words leading-snug ${
                            done ? 'line-through' : ''
                          }`}
                        >
                          {task.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#86868b] dark:text-tg-muted">
                          <span
                            className={`px-1.5 py-[0.5px] rounded-full font-semibold ${
                              p === 3
                                ? 'bg-rose-500/14 text-rose-600 dark:text-rose-300'
                                : p === 2
                                ? 'bg-amber-500/16 text-amber-700 dark:text-amber-300'
                                : 'bg-black/[0.055] text-[#6B6963] dark:bg-white/[0.08] dark:text-[#A3A19A]'
                            }`}
                          >
                            {taskPriorityLabel(p, isEn)}
                          </span>
                          {task.due_at ? (
                            <span className="inline-flex items-center gap-0.5 tabular-nums">
                              <Clock className="w-2.5 h-2.5" />
                              {formatUnixDateTime(task.due_at)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {task.message_id && task.message_id > 0 && (
                          <button
                            type="button"
                            onClick={() => void onLocateMessage(task.message_id!)}
                            title={tr('定位原对话', 'Locate original chat')}
                            className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-lg text-[10.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>{tr('定位', 'Locate')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteTask(task)}
                          title={tr('删除待办', 'Delete task')}
                          className="p-1 rounded-md text-[#86868b] hover:text-rose-600 dark:text-tg-muted dark:hover:text-rose-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {showEvents && events.length > 0 && (
              <section className="space-y-2">
                {groupedEvents.map((group) =>
                  group.items.length === 0 ? null : (
                    <div key={`ag-${group.key}`} className="space-y-1.5">
                      <div className="flex items-center gap-1.5 px-1">
                        <span className="text-[11.5px] font-semibold text-[#6B6963] dark:text-[#A3A19A]">
                          {tr(group.labelZh, group.labelEn)}
                        </span>
                        <span className="text-[10.5px] text-[#A09D96] dark:text-[#7C7A75] tabular-nums">
                          {group.items.length}
                        </span>
                        <span className="flex-1 h-px bg-black/[0.055] dark:bg-white/[0.07]" />
                      </div>
                      {group.items.map((ev) => {
                        const vendor = formatMeetingVendor(ev.meeting_vendor, ev.meeting_url);
                        const hasJoin = isSafeMeetingUrl(ev.meeting_url);
                        const rsvp = resolveRSVPStatus(ev.rsvp_status);
                        const hasConflict =
                          Array.isArray(ev.conflicts) && ev.conflicts.length > 0;
                        const busy = busyKey === `ev:${ev.id}`;
                        return (
                          <div
                            key={`ae-${ev.id}`}
                            data-action-bot-event={ev.id}
                            className={`rounded-2xl border px-3.5 py-2.5 space-y-1.5 ${
                              hasConflict
                                ? 'border-rose-500/30 bg-rose-500/[0.045] dark:bg-rose-500/[0.08]'
                                : 'border-black/[0.07] dark:border-white/[0.08] bg-[#f8f8fa] dark:bg-tg-bubble-in hover:bg-white dark:hover:bg-white/[0.06]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[13.5px] font-semibold text-[#1d1d1f] dark:text-tg-text break-words leading-snug">
                                  {ev.title}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#6B6963] dark:text-[#A3A19A]">
                                  <span className="inline-flex items-center gap-1 tabular-nums">
                                    <CalendarDays className="w-3 h-3 shrink-0" />
                                    {formatUnixDateTime(ev.start_at).split(' ')[0]}{' '}
                                    {formatUnixTimeRange(ev.start_at, ev.end_at)}
                                  </span>
                                  {ev.location ? (
                                    <span className="inline-flex items-center gap-0.5 max-w-[180px] truncate">
                                      <MapPin className="w-3 h-3 shrink-0" />
                                      {ev.location}
                                    </span>
                                  ) : null}
                                  {(ev.meeting_url || ev.meeting_vendor) && (
                                    <span className="inline-flex items-center gap-0.5">
                                      <Video className="w-3 h-3 shrink-0" />
                                      {tr(vendor.labelZh, vendor.labelEn)}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <span
                                className={`shrink-0 px-1.5 py-[1px] rounded-full text-[10px] font-semibold ${rsvpToneClass(
                                  rsvp
                                )}`}
                              >
                                {rsvpStatusLabel(rsvp, isEn)}
                              </span>
                            </div>

                            {hasConflict && (
                              <div className="flex items-start gap-1 px-2 py-1 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[10.5px] leading-snug">
                                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>
                                  {tr(
                                    `与「${ev.conflicts![0].title}」时间冲突`,
                                    `Conflicts with "${ev.conflicts![0].title}"`
                                  )}
                                </span>
                              </div>
                            )}

                            <div className="flex items-center flex-wrap gap-1">
                              {(
                                [
                                  { key: 'accepted', icon: <Check className="w-3 h-3" /> },
                                  { key: 'tentative', icon: <HelpCircle className="w-3 h-3" /> },
                                  { key: 'declined', icon: <X className="w-3 h-3" /> },
                                ] as const
                              ).map((opt) => {
                                const active = rsvp === opt.key;
                                return (
                                  <button
                                    key={opt.key}
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleRsvp(ev, opt.key)}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                                      active
                                        ? 'bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416]'
                                        : 'bg-black/[0.045] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.12] text-[#4B4944] dark:text-[#C5C3BC]'
                                    }`}
                                  >
                                    {opt.icon}
                                    <span>{rsvpStatusLabel(opt.key, isEn)}</span>
                                  </button>
                                );
                              })}
                              <span className="flex-1" />
                              {hasJoin && (
                                <a
                                  href={ev.meeting_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[10.5px] font-semibold"
                                >
                                  <Video className="w-3 h-3" />
                                  {tr('入会', 'Join')}
                                </a>
                              )}
                              {ev.message_id && ev.message_id > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void onLocateMessage(ev.message_id!)}
                                  title={tr('定位原对话', 'Locate original chat')}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-lg text-[10.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>{tr('定位', 'Locate')}</span>
                                </button>
                              )}
                              <a
                                href={api.getCalendarEventDownloadUrl(ev.id)}
                                download
                                title={tr('下载 .ics', 'Download .ics')}
                                className="p-1 rounded-md text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.05] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.08]"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                )}
              </section>
            )}

            {showSnoozed && snoozed.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#6B6963] dark:text-[#A3A19A]">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{tr('稍后处理', 'Snoozed')}</span>
                  <span className="tabular-nums opacity-70">{snoozed.length}</span>
                </div>
                {snoozed.map((msg) => {
                  const busy = busyKey === `msg:${msg.id}`;
                  const active = Boolean(msg.snoozed_until && msg.snoozed_until * 1000 > nowMs);
                  return (
                    <div
                      key={`as-${msg.id}`}
                      data-action-bot-snooze={msg.id}
                      className="rounded-2xl border border-black/[0.07] dark:border-white/[0.08] bg-[#f8f8fa] dark:bg-tg-bubble-in px-3.5 py-2.5 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold text-[#1d1d1f] dark:text-tg-text truncate">
                            {msg.subject || tr('（无主题）', '(No subject)')}
                          </div>
                          <div className="text-[11px] text-[#86868b] dark:text-tg-muted truncate mt-0.5">
                            {msg.from_name || msg.from_address}
                          </div>
                        </div>
                        <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-200 text-[10.5px] font-semibold tabular-nums">
                          <Clock className="w-2.5 h-2.5" />
                          {msg.snoozed_until
                            ? formatSnoozeRemainingLabel(msg.snoozed_until, nowMs, isEn)
                            : ''}
                        </span>
                      </div>
                      {msg.snooze_note ? (
                        <div className="text-[11px] text-[#6B6963] dark:text-[#A3A19A] leading-snug">
                          {msg.snooze_note}
                        </div>
                      ) : null}
                      <div className="flex items-center flex-wrap gap-1">
                        {msg.snoozed_until ? (
                          <span className="text-[10.5px] text-[#86868b] dark:text-tg-muted tabular-nums">
                            {tr('预定回流：', 'Scheduled: ')}
                            {formatUnixDateTime(msg.snoozed_until)}
                          </span>
                        ) : null}
                        <span className="flex-1" />
                        <button
                          type="button"
                          onClick={() =>
                            setSnoozeTarget({
                              messageId: msg.id,
                              subject: msg.subject,
                              snoozedUntil: msg.snoozed_until,
                              note: msg.snooze_note,
                            })
                          }
                          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[10.5px] font-semibold text-[#4B4944] hover:bg-black/[0.06] dark:text-[#C5C3BC] dark:hover:bg-white/[0.08] cursor-pointer"
                        >
                          <Clock className="w-3 h-3" />
                          <span>{tr('改期', 'Reschedule')}</span>
                        </button>
                        {active && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleReturnNow(msg)}
                            className="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[10.5px] font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-500/15 dark:hover:bg-amber-500/20 cursor-pointer disabled:opacity-50"
                          >
                            {busy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3 h-3" />
                            )}
                            <span>{tr('立即回流', 'Return now')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void onLocateMessage(msg.id)}
                          className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-lg text-[10.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>{tr('定位原对话', 'Locate')}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
          </>
        )}
      </div>

      {/* 底部输入栏：输入文字回车即快速新建本地待办 */}
      <form
        data-action-bot-quick-input="1"
        onSubmit={(e) => {
          e.preventDefault();
          void submitQuickTask();
        }}
        className="px-4 py-3 border-t border-black/[0.06] dark:border-white/[0.07] flex items-center gap-2 shrink-0 bg-white/90 dark:bg-tg-canvas"
      >
        <ListTodo className="w-4 h-4 text-[#86868b] dark:text-tg-muted shrink-0" />
        <input
          type="text"
          value={quickTitle}
          onChange={(e) => setQuickTitle(e.target.value)}
          placeholder={tr('输入待办标题，回车快速新建…', 'Add a task — press Enter to save…')}
          aria-label={tr('新建待办', 'New task')}
          className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-black/[0.08] dark:border-white/[0.1] bg-[#f5f5f7] dark:bg-white/[0.05] text-[13px] text-[#1d1d1f] dark:text-tg-text outline-none focus:border-tg-accent"
        />
        <button
          type="submit"
          disabled={!quickTitle.trim() || quickBusy}
          className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416] disabled:opacity-40 cursor-pointer disabled:cursor-default inline-flex items-center gap-1"
        >
          {quickBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
          <span>{tr('新建', 'Add')}</span>
        </button>
      </form>

      {snoozeTarget && (
        <ActionSnoozePopover
          open={Boolean(snoozeTarget)}
          messageId={snoozeTarget.messageId}
          messageSubject={snoozeTarget.subject}
          currentSnoozedUntil={snoozeTarget.snoozedUntil}
          currentSnoozeNote={snoozeTarget.note}
          onClose={() => setSnoozeTarget(null)}
          onDone={(res) => {
            const target = snoozeTarget;
            setSnoozeTarget(null);
            setSnoozed((prev) =>
              res.cleared
                ? prev.filter((m) => m.id !== target.messageId)
                : prev.map((m) =>
                    m.id === target.messageId
                      ? {
                          ...m,
                          snoozed_until: res.snoozedUntil,
                          snooze_note: res.cleared ? '' : res.note,
                        }
                      : m
                  )
            );
            onToast?.(
              res.cleared
                ? tr('已恢复收件', 'Returned to inbox')
                : tr('已稍后处理', 'Snoozed')
            );
            bump();
          }}
          onError={(msg) => onToast?.(msg)}
        />
      )}
    </div>
  );
};