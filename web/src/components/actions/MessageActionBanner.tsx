import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Check,
  Clock,
  Download,
  HelpCircle,
  MapPin,
  RotateCcw,
  Square,
  SquareCheck,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  api,
  type CalendarEventItem,
  type TaskItem,
} from '../../api/client';
import { useI18n } from '../../i18n';
import {
  formatMeetingVendor,
  formatSnoozeRemainingLabel,
  formatUnixDateTime,
  formatUnixTimeRange,
  isSafeMeetingUrl,
  resolveRSVPStatus,
  rsvpStatusLabel,
  snoozeIsActive,
} from '../../utils/actionsHelpers';

export interface MessageActionBannerProps {
  messageId: number | null;
  snoozedUntil?: number;
  snoozeNote?: string;
  /** 外部刷新信号（SSE actions_changed 或局部操作后自增） */
  refreshTick?: number;
  onOpenSnooze?: (messageId: number) => void;
  onClearSnooze?: (messageId: number) => void | Promise<void>;
  onChanged?: () => void;
}

export const MessageActionBanner: React.FC<MessageActionBannerProps> = ({
  messageId,
  snoozedUntil,
  snoozeNote,
  refreshTick = 0,
  onOpenSnooze,
  onClearSnooze,
  onChanged,
}) => {
  const { isEn, tr } = useI18n();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const bump = useCallback(() => {
    setTick((v) => v + 1);
    onChanged?.();
  }, [onChanged]);

  useEffect(() => {
    if (!messageId || messageId <= 0) {
      setTasks([]);
      setEvents([]);
      return;
    }
    let cancelled = false;
    Promise.all([
      api.listTasks({ message_id: messageId }).catch(() => ({ items: [] as TaskItem[], total: 0 })),
      api
        .listCalendarEvents({ message_id: messageId, include_cancelled: true })
        .catch(() => ({ items: [] as CalendarEventItem[], total: 0 })),
    ]).then(([taskRes, evRes]) => {
      if (cancelled) return;
      setTasks(Array.isArray(taskRes.items) ? taskRes.items : []);
      setEvents(Array.isArray(evRes.items) ? evRes.items : []);
    });
    return () => {
      cancelled = true;
    };
  }, [messageId, refreshTick, tick]);

  const nowMs = Date.now();
  const hasSnooze = snoozeIsActive(snoozedUntil, nowMs);

  const toggleTask = async (task: TaskItem) => {
    if (busyId) return;
    setBusyId(`task:${task.id}`);
    try {
      const nextStatus = task.status === 'done' ? 'open' : 'done';
      const updated = await api.updateTask(task.id, { status: nextStatus });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      bump();
    } catch {
      // ignore, keep old state
    } finally {
      setBusyId(null);
    }
  };

  const removeTask = async (task: TaskItem) => {
    if (busyId) return;
    setBusyId(`task:${task.id}`);
    try {
      await api.deleteTask(task.id);
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
      bump();
    } catch {
      // ignore
    } finally {
      setBusyId(null);
    }
  };

  const handleRsvp = async (
    ev: CalendarEventItem,
    status: 'accepted' | 'tentative' | 'declined'
  ) => {
    if (busyId) return;
    setBusyId(`ev:${ev.id}`);
    try {
      const res = await api.rsvpCalendarEvent(ev.id, status);
      if (res?.event) {
        setEvents((prev) => prev.map((x) => (x.id === ev.id ? res.event : x)));
      }
      bump();
    } catch {
      // ignore
    } finally {
      setBusyId(null);
    }
  };

  const removeEvent = async (ev: CalendarEventItem) => {
    if (busyId) return;
    setBusyId(`ev:${ev.id}`);
    try {
      await api.deleteCalendarEvent(ev.id);
      setEvents((prev) => prev.filter((x) => x.id !== ev.id));
      bump();
    } catch {
      // ignore
    } finally {
      setBusyId(null);
    }
  };

  if (!messageId || messageId <= 0) return null;
  if (!hasSnooze && tasks.length === 0 && events.length === 0) return null;

  return (
    <div
      data-message-action-banner="1"
      className="classic-detail-surface px-5 md:px-7 py-2.5 border-b border-black/[0.055] dark:border-white/[0.065] bg-[#FBFAF7] dark:bg-[#1B1B1F] shrink-0 flex flex-wrap items-center gap-1.5"
    >
      {hasSnooze && snoozedUntil ? (
        <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-amber-500/12 text-amber-800 dark:text-amber-200 text-[11.5px] font-medium">
          <Clock className="w-3 h-3 shrink-0" />
          <span className="tabular-nums">
            {tr(
              `将于 ${formatUnixDateTime(snoozedUntil)} 回流 · ${formatSnoozeRemainingLabel(
                snoozedUntil,
                nowMs,
                false
              )}`,
              `Returns ${formatUnixDateTime(snoozedUntil)} · ${formatSnoozeRemainingLabel(
                snoozedUntil,
                nowMs,
                true
              )}`
            )}
          </span>
          {snoozeNote ? (
            <span className="opacity-75 max-w-[180px] truncate" title={snoozeNote}>
              · {snoozeNote}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => onOpenSnooze?.(messageId)}
            className="ml-0.5 px-1.5 py-0.5 rounded-md bg-white/70 dark:bg-white/[0.1] hover:bg-white dark:hover:bg-white/[0.16] text-[10.5px] font-semibold cursor-pointer"
          >
            {tr('改期', 'Reschedule')}
          </button>
          {onClearSnooze && (
            <button
              type="button"
              onClick={() => void onClearSnooze(messageId)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/70 dark:bg-white/[0.1] hover:bg-white dark:hover:bg-white/[0.16] text-[10.5px] font-semibold cursor-pointer"
            >
              <RotateCcw className="w-2.5 h-2.5" />
              <span>{tr('立即回流', 'Return now')}</span>
            </button>
          )}
        </div>
      ) : null}

      {tasks.map((task) => {
        const done = task.status === 'done';
        return (
          <div
            key={`t-${task.id}`}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11.5px] font-medium border ${
              done
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-black/[0.07] dark:border-white/[0.09] bg-black/[0.03] dark:bg-white/[0.05] text-[#3B3935] dark:text-[#DEDCD5]'
            }`}
          >
            <button
              type="button"
              disabled={busyId === `task:${task.id}`}
              onClick={() => void toggleTask(task)}
              title={done ? tr('标记为进行中', 'Reopen task') : tr('勾选完成', 'Complete task')}
              className="shrink-0 disabled:opacity-50 cursor-pointer"
            >
              {done ? (
                <SquareCheck className="w-3.5 h-3.5" />
              ) : (
                <Square className="w-3.5 h-3.5" />
              )}
            </button>
            <span className={`max-w-[240px] truncate ${done ? 'line-through opacity-70' : ''}`}>
              {task.title}
            </span>
            {task.due_at ? (
              <span className="text-[10.5px] opacity-70 tabular-nums">
                {formatUnixDateTime(task.due_at)}
              </span>
            ) : null}
            <button
              type="button"
              disabled={busyId === `task:${task.id}`}
              onClick={() => void removeTask(task)}
              title={tr('删除待办', 'Delete task')}
              className="shrink-0 opacity-60 hover:opacity-100 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        );
      })}

      {events.map((ev) => {
        const vendor = formatMeetingVendor(ev.meeting_vendor, ev.meeting_url);
        const hasJoin = isSafeMeetingUrl(ev.meeting_url);
        const rsvp = resolveRSVPStatus(ev.rsvp_status);
        const hasConflict = Array.isArray(ev.conflicts) && ev.conflicts.length > 0;
        const busy = busyId === `ev:${ev.id}`;
        return (
          <div
            key={`e-${ev.id}`}
            className="inline-flex items-center flex-wrap gap-1.5 px-2 py-1 rounded-lg text-[11.5px] border border-sky-500/20 bg-sky-500/[0.07] dark:bg-sky-500/[0.12] text-[#24425C] dark:text-[#BBD8EE] max-w-full"
          >
            <CalendarDays className="w-3.5 h-3.5 shrink-0" />
            <span className="font-semibold max-w-[200px] truncate">{ev.title}</span>
            <span className="tabular-nums opacity-85">
              {formatUnixTimeRange(ev.start_at, ev.end_at)}
            </span>
            {ev.location ? (
              <span className="inline-flex items-center gap-0.5 opacity-80 max-w-[140px] truncate">
                <MapPin className="w-2.5 h-2.5 shrink-0" />
                {ev.location}
              </span>
            ) : null}
            {hasConflict ? (
              <span
                className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[10px] font-semibold"
                title={ev.conflicts!.map((c) => c.title).join('、')}
              >
                <AlertTriangle className="w-2.5 h-2.5" />
                <span>{tr('时间冲突', 'Conflict')}</span>
              </span>
            ) : null}
            {hasJoin ? (
              <a
                href={ev.meeting_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-[10.5px] font-semibold"
              >
                <Video className="w-2.5 h-2.5" />
                <span>{tr(`入会 · ${vendor.labelZh}`, `Join · ${vendor.labelEn}`)}</span>
              </a>
            ) : null}
            <span className="inline-flex items-center gap-0.5">
              {(
                [
                  { key: 'accepted', icon: <Check className="w-2.5 h-2.5" /> },
                  { key: 'tentative', icon: <HelpCircle className="w-2.5 h-2.5" /> },
                  { key: 'declined', icon: <X className="w-2.5 h-2.5" /> },
                ] as const
              ).map((opt) => {
                const active = rsvp === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRsvp(ev, opt.key)}
                    title={rsvpStatusLabel(opt.key, isEn)}
                    className={`inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416]'
                        : 'hover:bg-black/[0.07] dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    {opt.icon}
                    <span>{rsvpStatusLabel(opt.key, isEn)}</span>
                  </button>
                );
              })}
            </span>
            <a
              href={api.getCalendarEventDownloadUrl(ev.id)}
              download
              title={tr('下载 .ics', 'Download .ics')}
              className="p-0.5 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <Download className="w-3 h-3" />
            </a>
            <button
              type="button"
              disabled={busy}
              onClick={() => void removeEvent(ev)}
              title={tr('删除日程', 'Delete event')}
              className="p-0.5 rounded opacity-70 hover:opacity-100 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
};