import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CalendarPlus,
  Check,
  Clock,
  Download,
  ExternalLink,
  HelpCircle,
  ListTodo,
  Loader2,
  MapPin,
  Menu,
  Plus,
  Search,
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
import type { ClassicLayoutStyle } from '../../utils/classicLayoutPrefs';
import {
  clampTaskPriority,
  computeDefaultCalendarSlot,
  filterTasksByStatusView,
  formatMeetingVendor,
  formatUnixDateTime,
  formatUnixTimeRange,
  formatUnixToLocalInput,
  groupCalendarEventsByPeriod,
  groupTasksByStatus,
  isSafeMeetingUrl,
  parseLocalDateTimeInputToUnix,
  resolveRSVPStatus,
  rsvpStatusLabel,
  rsvpToneClass,
  taskPriorityLabel,
  type TaskStatusView,
} from '../../utils/actionsHelpers';

export interface ClassicActionCenterPaneProps {
  filter: 'tasks' | 'calendar' | 'meetings';
  accountId?: number;
  layoutStyle?: ClassicLayoutStyle;
  listWidth?: number;
  refreshTick?: number;
  onOpenMessageById?: (messageId: number) => void;
  onChanged?: () => void;
  onOpenMobileMenu?: () => void;
  onOpenPalette?: () => void;
}

export const ClassicActionCenterPane: React.FC<ClassicActionCenterPaneProps> = ({
  filter,
  accountId = 0,
  layoutStyle = 'floating-paper',
  listWidth = 388,
  refreshTick = 0,
  onOpenMessageById,
  onChanged,
  onOpenMobileMenu,
  onOpenPalette,
}) => {
  const { isEn, tr } = useI18n();
  const isTriIslands = layoutStyle === 'tri-islands';
  const isTaskMode = filter === 'tasks';
  const isMeetingMode = filter === 'meetings';

  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [tick, setTick] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  // 待办状态视图与快速新增
  const [taskView, setTaskView] = useState<TaskStatusView>('open');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<1 | 2 | 3>(1);
  const [newTaskDue, setNewTaskDue] = useState('');

  // 日程新建表单
  const [showEventForm, setShowEventForm] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evStart, setEvStart] = useState('');
  const [evEnd, setEvEnd] = useState('');
  const [evLocation, setEvLocation] = useState('');
  const [evUrl, setEvUrl] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? '' : prev));
    }, 2600);
  }, []);

  const bump = useCallback(() => {
    setTick((v) => v + 1);
    onChanged?.();
  }, [onChanged]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadErr('');
    const req = isTaskMode
      ? api.listTasks({ account_id: accountId > 0 ? accountId : undefined }).then((res) => {
          if (cancelled) return;
          setTasks(Array.isArray(res.items) ? res.items : []);
        })
      : api
          .listCalendarEvents({
            account_id: accountId > 0 ? accountId : undefined,
            only_meetings: isMeetingMode ? true : undefined,
          })
          .then((res) => {
            if (cancelled) return;
            setEvents(Array.isArray(res.items) ? res.items : []);
          });
    req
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTaskMode, isMeetingMode, accountId, refreshTick, tick]);

  // 打开日程表单时给一个默认时段（下一个整点起 1 小时）
  useEffect(() => {
    if (!showEventForm) return;
    if (evStart || evEnd) return;
    const slot = computeDefaultCalendarSlot(Date.now());
    setEvStart(formatUnixToLocalInput(slot.start_at));
    setEvEnd(formatUnixToLocalInput(slot.end_at));
  }, [showEventForm, evStart, evEnd]);

  const groupedTasks = useMemo(() => groupTasksByStatus(tasks), [tasks]);
  const visibleTasks = useMemo(
    () => filterTasksByStatusView(tasks, taskView),
    [tasks, taskView]
  );
  const groupedEvents = useMemo(
    () => groupCalendarEventsByPeriod(events, Date.now()),
    [events]
  );

  const title = isTaskMode
    ? tr('待办', 'Tasks')
    : isMeetingMode
    ? tr('会议', 'Meetings')
    : tr('日程', 'Calendar');

  const handleAddTask = async () => {
    const clean = newTaskTitle.trim();
    if (!clean || busyKey) return;
    setBusyKey('new-task');
    try {
      const dueUnix = newTaskDue ? parseLocalDateTimeInputToUnix(newTaskDue) : 0;
      const created = await api.createTask({
        title: clean,
        priority: newTaskPriority,
        ...(dueUnix > 0 ? { due_at: dueUnix } : {}),
      });
      setTasks((prev) => [created, ...prev]);
      setNewTaskTitle('');
      setNewTaskDue('');
      showToast(tr('已添加待办', 'Task added'));
      bump();
    } catch (e: unknown) {
      showToast(
        e instanceof Error && e.message ? e.message : tr('添加待办失败', 'Failed to add task')
      );
    } finally {
      setBusyKey(null);
    }
  };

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

  const handleCreateEvent = async () => {
    const clean = evTitle.trim();
    if (!clean || busyKey) return;
    const startUnix = parseLocalDateTimeInputToUnix(evStart);
    const endUnix = evEnd ? parseLocalDateTimeInputToUnix(evEnd) : 0;
    if (!startUnix) {
      showToast(tr('请填写有效的开始时间', 'Please enter a valid start time'));
      return;
    }
    setBusyKey('new-event');
    try {
      const created = await api.createCalendarEvent({
        title: clean,
        start_at: startUnix,
        ...(endUnix > startUnix ? { end_at: endUnix } : {}),
        ...(accountId > 0 ? { account_id: accountId } : {}),
        ...(evLocation.trim() ? { location: evLocation.trim() } : {}),
        ...(evUrl.trim() ? { meeting_url: evUrl.trim() } : {}),
      });
      setEvents((prev) => [...prev, created]);
      setEvTitle('');
      setEvLocation('');
      setEvUrl('');
      setShowEventForm(false);
      showToast(tr('已创建日程', 'Event created'));
      bump();
    } catch (e: unknown) {
      showToast(
        e instanceof Error && e.message
          ? e.message
          : tr('创建日程失败', 'Failed to create event')
      );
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
      bump();
    } catch {
      // keep old state
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteEvent = async (ev: CalendarEventItem) => {
    if (busyKey) return;
    setBusyKey(`ev:${ev.id}`);
    try {
      await api.deleteCalendarEvent(ev.id);
      setEvents((prev) => prev.filter((x) => x.id !== ev.id));
      bump();
    } catch {
      // keep old state
    } finally {
      setBusyKey(null);
    }
  };

  const renderTaskCard = (task: TaskItem) => {
            const done = task.status === 'done';
            const p = clampTaskPriority(task.priority);
            return (
              <div
                key={task.id}
                className={`group rounded-xl border px-3 py-2 flex items-start gap-2 transition-colors ${
                  done
                    ? 'border-black/[0.05] dark:border-white/[0.06] bg-black/[0.02] dark:bg-white/[0.02] opacity-75'
                    : 'border-black/[0.07] dark:border-white/[0.08] bg-white/75 dark:bg-white/[0.04] hover:bg-white dark:hover:bg-white/[0.07]'
                }`}
              >
                <button
                  type="button"
                  disabled={busyKey === `task:${task.id}`}
                  onClick={() => void handleToggleTask(task)}
                  title={done ? tr('标记为进行中', 'Reopen') : tr('完成待办', 'Complete')}
                  className="mt-0.5 shrink-0 text-[#6B6963] dark:text-[#A3A19A] hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer disabled:opacity-50"
                >
                  {done ? (
                    <Check className="w-4 h-4" />
                  ) : (
                    <span className="block w-4 h-4 rounded-full border-[1.5px] border-current" />
                  )}
                </button>
                <div
                  className={`min-w-0 flex-1 ${
                    task.message_id && task.message_id > 0 && onOpenMessageById
                      ? 'cursor-pointer group/task'
                      : ''
                  }`}
                  onClick={() => {
                    if (task.message_id && task.message_id > 0) {
                      onOpenMessageById?.(task.message_id);
                    }
                  }}
                  title={
                    task.message_id && task.message_id > 0 && onOpenMessageById
                      ? tr('点击打开原邮件', 'Click to open the original email')
                      : undefined
                  }
                >
                  <div
                    className={`text-[13px] font-medium text-[#18181B] dark:text-[#F2F1ED] break-words leading-snug ${
                      done ? 'line-through' : ''
                    } ${
                      task.message_id && task.message_id > 0 && onOpenMessageById
                        ? 'group-hover/task:underline'
                        : ''
                    }`}
                  >
                    {task.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px]">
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
                      <span className="inline-flex items-center gap-0.5 text-[#8A8780] dark:text-[#8E8C86] tabular-nums">
                        <Clock className="w-2.5 h-2.5" />
                        {formatUnixDateTime(task.due_at)}
                      </span>
                    ) : null}
                    {task.source && task.source !== 'manual' ? (
                      <span className="text-[#8A8780] dark:text-[#8E8C86]">
                        {task.source === 'email' || task.source === 'mail'
                          ? tr('来自邮件', 'From mail')
                          : task.source}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {task.message_id && task.message_id > 0 && onOpenMessageById && (
                    <button
                      type="button"
                      onClick={() => onOpenMessageById(task.message_id!)}
                      title={tr('打开原邮件', 'Open original email')}
                      className="p-1 rounded-md text-[#8A8780] hover:text-[#18181B] hover:bg-black/[0.06] dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.08] cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyKey === `task:${task.id}`}
                    onClick={() => void handleDeleteTask(task)}
                    title={tr('删除待办', 'Delete task')}
                    className="p-1 rounded-md text-[#8A8780] hover:text-rose-600 dark:text-[#8E8C86] dark:hover:text-rose-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
  };

  return (
    <section
      style={{ '--mh-list-w': `${listWidth}px` } as React.CSSProperties}
      data-action-center-pane={filter}
      className={`classic-list-island @container w-full md:w-[var(--mh-list-w)] shrink-0 flex flex-col h-full safe-area-top ${
        isTriIslands
          ? 'bg-white dark:bg-tg-canvas border-r border-black/[0.08] dark:border-white/[0.09] md:border md:border-[#dce1e9] md:dark:border-white/[0.10] md:rounded-2xl md:shadow-2xs md:dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)] md:overflow-hidden'
          : 'bg-[#F7F6F3] dark:bg-[#19191C] border-r border-black/[0.055] dark:border-white/[0.06]'
      }`}
    >
      <div
        className={`classic-list-topbar h-14 px-3 flex items-center justify-between gap-2 shrink-0 desktop-drag-region ${
          isTriIslands ? 'border-b border-[#eef1f6] dark:border-white/[0.08]' : ''
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {onOpenMobileMenu && (
            <button
              type="button"
              onClick={onOpenMobileMenu}
              title={tr('打开邮箱导航', 'Open mailbox menu')}
              className="md:hidden p-1.5 -ml-1 rounded-lg text-[#57554F] hover:bg-black/[0.06] dark:text-[#BDBBB4] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
          )}
          <span className="w-7 h-7 rounded-lg bg-black/[0.055] dark:bg-white/[0.08] flex items-center justify-center shrink-0">
            {isTaskMode ? (
              <ListTodo className="w-3.5 h-3.5 text-[#4B4944] dark:text-[#C5C3BC]" />
            ) : isMeetingMode ? (
              <Video className="w-3.5 h-3.5 text-[#4B4944] dark:text-[#C5C3BC]" />
            ) : (
              <CalendarDays className="w-3.5 h-3.5 text-[#4B4944] dark:text-[#C5C3BC]" />
            )}
          </span>
          <h2 className="text-[15px] font-semibold text-[#18181B] dark:text-[#F2F1ED] truncate">
            {title}
          </h2>
          <span className="text-[11.5px] text-[#8A8780] dark:text-[#8E8C86] tabular-nums shrink-0">
            {isTaskMode ? tasks.length : events.length}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {isTaskMode ? (
            <button
              type="button"
              onClick={() => {
                const el = document.getElementById('action-center-new-task-input') as HTMLInputElement | null;
                el?.focus();
              }}
              title={tr('新建待办', 'New task')}
              className="p-1.5 rounded-lg text-[#57554F] hover:bg-black/[0.06] dark:text-[#BDBBB4] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowEventForm((v) => !v)}
              title={tr('新建日程', 'New event')}
              className="p-1.5 rounded-lg text-[#57554F] hover:bg-black/[0.06] dark:text-[#BDBBB4] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              {showEventForm ? <X className="w-4 h-4" /> : <CalendarPlus className="w-4 h-4" />}
            </button>
          )}
          {onOpenPalette && (
            <button
              type="button"
              onClick={onOpenPalette}
              title={tr('搜索与命令 (⌘K)', 'Search & commands (⌘K)')}
              className="p-1.5 rounded-lg text-[#57554F] hover:bg-black/[0.06] dark:text-[#BDBBB4] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="px-3 pt-2.5 pb-2 space-y-2 shrink-0 border-b border-black/[0.05] dark:border-white/[0.06]">
        {isTaskMode ? (
          <>
            <div className="flex items-center gap-1 p-0.5 rounded-xl bg-black/[0.045] dark:bg-white/[0.06]">
              {(
                [
                  { key: 'open', zh: '进行中', en: 'In Progress', count: groupedTasks.open.length },
                  { key: 'done', zh: '已完成', en: 'Done', count: groupedTasks.done.length },
                  { key: 'all', zh: '全部', en: 'All', count: tasks.length },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setTaskView(tab.key)}
                  className={`flex-1 px-2 py-1 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer ${
                    taskView === tab.key
                      ? 'bg-white dark:bg-white/[0.12] text-[#18181B] dark:text-white shadow-2xs'
                      : 'text-[#6B6963] dark:text-[#A3A19A] hover:text-[#18181B] dark:hover:text-white'
                  }`}
                >
                  {tr(tab.zh, tab.en)}
                  <span className="ml-1 tabular-nums opacity-70">{tab.count}</span>
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                id="action-center-new-task-input"
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAddTask();
                  }
                }}
                placeholder={tr('快速添加待办，回车保存', 'Quick add task, press Enter')}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.10] bg-white/80 dark:bg-white/[0.04] text-[12px] outline-none focus:border-tg-accent"
              />
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(clampTaskPriority(Number(e.target.value)))}
                title={tr('优先级', 'Priority')}
                className="shrink-0 px-1.5 py-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.10] bg-white/80 dark:bg-white/[0.04] text-[11.5px] outline-none"
              >
                <option value={1}>{taskPriorityLabel(1, isEn)}</option>
                <option value={2}>{taskPriorityLabel(2, isEn)}</option>
                <option value={3}>{taskPriorityLabel(3, isEn)}</option>
              </select>
              <input
                type="datetime-local"
                value={newTaskDue}
                onChange={(e) => setNewTaskDue(e.target.value)}
                title={tr('截止时间（可选）', 'Due time (optional)')}
                className="hidden @[340px]:block w-[124px] shrink-0 px-1.5 py-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.10] bg-white/80 dark:bg-white/[0.04] text-[11px] outline-none"
              />
              <button
                type="button"
                disabled={!newTaskTitle.trim() || busyKey === 'new-task'}
                onClick={() => void handleAddTask()}
                className="shrink-0 p-1.5 rounded-lg bg-[#1C1B19] text-white hover:bg-black dark:bg-[#ECEAE3] dark:text-[#141416] cursor-pointer disabled:opacity-40"
                title={tr('添加待办', 'Add task')}
              >
                {busyKey === 'new-task' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </>
        ) : showEventForm ? (
          <div className="space-y-1.5 p-2 rounded-xl border border-black/[0.07] dark:border-white/[0.09] bg-white/70 dark:bg-white/[0.04]">
            <input
              type="text"
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              placeholder={tr('日程标题', 'Event title')}
              className="w-full px-2 py-1 rounded-md border border-black/[0.08] dark:border-white/[0.10] bg-white dark:bg-white/[0.05] text-[12px] outline-none focus:border-tg-accent"
            />
            <div className="flex items-center gap-1.5">
              <input
                type="datetime-local"
                value={evStart}
                onChange={(e) => setEvStart(e.target.value)}
                title={tr('开始时间', 'Start')}
                className="flex-1 min-w-0 px-1.5 py-1 rounded-md border border-black/[0.08] dark:border-white/[0.10] bg-white dark:bg-white/[0.05] text-[11px] outline-none"
              />
              <input
                type="datetime-local"
                value={evEnd}
                onChange={(e) => setEvEnd(e.target.value)}
                title={tr('结束时间', 'End')}
                className="flex-1 min-w-0 px-1.5 py-1 rounded-md border border-black/[0.08] dark:border-white/[0.10] bg-white dark:bg-white/[0.05] text-[11px] outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={evLocation}
                onChange={(e) => setEvLocation(e.target.value)}
                placeholder={tr('地点（可选）', 'Location (optional)')}
                className="flex-1 min-w-0 px-2 py-1 rounded-md border border-black/[0.08] dark:border-white/[0.10] bg-white dark:bg-white/[0.05] text-[11.5px] outline-none"
              />
              <input
                type="url"
                value={evUrl}
                onChange={(e) => setEvUrl(e.target.value)}
                placeholder={tr('会议链接（可选）', 'Meeting URL (optional)')}
                className="flex-1 min-w-0 px-2 py-1 rounded-md border border-black/[0.08] dark:border-white/[0.10] bg-white dark:bg-white/[0.05] text-[11.5px] outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowEventForm(false)}
                className="px-2.5 py-1 rounded-md text-[11.5px] font-medium text-[#57554F] hover:bg-black/[0.05] dark:text-[#BDBBB4] dark:hover:bg-white/[0.08] cursor-pointer"
              >
                {tr('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={!evTitle.trim() || busyKey === 'new-event'}
                onClick={() => void handleCreateEvent()}
                className="px-3 py-1 rounded-md bg-[#1C1B19] text-white hover:bg-black dark:bg-[#ECEAE3] dark:text-[#141416] text-[11.5px] font-semibold cursor-pointer disabled:opacity-40"
              >
                {tr('创建', 'Create')}
              </button>
            </div>
          </div>
        ) : (
          <div className="text-[11.5px] text-[#8A8780] dark:text-[#8E8C86] leading-relaxed">
            {isMeetingMode
              ? tr(
                  '自动汇总邮件中的会议邀请，支持一键接受/暂定/拒绝与入会',
                  'Meeting invites from your mail — accept, tentatively reply, decline, or join'
                )
              : tr(
                  '按 今天 / 明天 / 本周 / 更晚 展示全部日程',
                  'All events grouped by Today / Tomorrow / This Week / Later'
                )}
          </div>
        )}
      </div>

      <div className="pane-quiet-scrollbar flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2">
        {loading && (isTaskMode ? tasks.length === 0 : events.length === 0) ? (
          <div className="py-10 flex items-center justify-center text-[#8A8780] dark:text-[#8E8C86] gap-2 text-[12px]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{tr('加载中...', 'Loading...')}</span>
          </div>
        ) : loadErr ? (
          <div className="py-8 px-3 text-center space-y-2">
            <div className="text-[12px] text-rose-600 dark:text-rose-400">{loadErr}</div>
            <button
              type="button"
              onClick={() => bump()}
              className="px-3 py-1 rounded-lg text-[11.5px] font-medium bg-black/[0.055] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.12] cursor-pointer"
            >
              {tr('重试', 'Retry')}
            </button>
          </div>
        ) : isTaskMode ? (
          visibleTasks.length === 0 ? (
            <div className="py-12 text-center text-[12px] text-[#8A8780] dark:text-[#8E8C86]">
              {taskView === 'done'
                ? tr('还没有已完成的待办', 'No completed tasks yet')
                : tr('暂时没有待办，可在上方快速添加', 'No tasks yet — add one above')}
            </div>
          ) : (
            (taskView === 'all'
              ? [
                  { key: 'open', label: tr('进行中', 'In Progress'), items: groupedTasks.open },
                  { key: 'done', label: tr('已完成', 'Completed'), items: groupedTasks.done },
                ].filter((section) => section.items.length > 0)
              : [
                  {
                    key: taskView,
                    label:
                      taskView === 'done'
                        ? tr('已完成', 'Completed')
                        : tr('进行中', 'In Progress'),
                    items: visibleTasks,
                  },
                ]
            ).map((section) => (
              <div key={section.key} className="space-y-1.5">
                <div className="flex items-center gap-1.5 px-1 pt-1">
                  <span className="text-[11px] font-semibold text-[#6B6963] dark:text-[#A3A19A]">
                    {section.label}
                  </span>
                  <span className="text-[10.5px] text-[#A09D96] dark:text-[#7C7A75] tabular-nums">
                    {section.items.length}
                  </span>
                  <span className="flex-1 h-px bg-black/[0.055] dark:bg-white/[0.07]" />
                </div>
                {section.items.map((task) => renderTaskCard(task))}
              </div>
            ))
          )
        ) : events.length === 0 ? (
          <div className="py-12 px-4 text-center text-[12px] text-[#8A8780] dark:text-[#8E8C86] leading-relaxed">
            {isMeetingMode
              ? tr('暂时没有会议邀请', 'No meeting invites yet')
              : tr('暂时没有日程', 'No events yet')}
          </div>
        ) : (
          groupedEvents.map((group) => (
            <div key={group.key} className="space-y-1.5">
              <div className="flex items-center gap-1.5 px-1 pt-1">
                <span className="text-[11px] font-semibold text-[#6B6963] dark:text-[#A3A19A]">
                  {tr(group.labelZh, group.labelEn)}
                </span>
                <span className="text-[10.5px] text-[#A09D96] dark:text-[#7C7A75] tabular-nums">
                  {group.items.length}
                </span>
                <span className="flex-1 h-px bg-black/[0.055] dark:bg-white/[0.07]" />
              </div>
              {group.items.length === 0 ? (
                <div className="px-2 py-1.5 text-[11px] text-[#A09D96] dark:text-[#7C7A75]">
                  {tr('暂无安排', 'Nothing scheduled')}
                </div>
              ) : (
                group.items.map((ev) => {
                  const vendor = formatMeetingVendor(ev.meeting_vendor, ev.meeting_url);
                  const hasJoin = isSafeMeetingUrl(ev.meeting_url);
                  const rsvp = resolveRSVPStatus(ev.rsvp_status);
                  const hasConflict = Array.isArray(ev.conflicts) && ev.conflicts.length > 0;
                  const busy = busyKey === `ev:${ev.id}`;
                  return (
                    <div
                      key={ev.id}
                      className={`rounded-xl border px-3 py-2 space-y-1.5 transition-colors ${
                        hasConflict
                          ? 'border-rose-500/30 bg-rose-500/[0.045] dark:bg-rose-500/[0.08]'
                          : 'border-black/[0.07] dark:border-white/[0.08] bg-white/75 dark:bg-white/[0.04] hover:bg-white dark:hover:bg-white/[0.07]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div
                            className={`text-[13px] font-semibold text-[#18181B] dark:text-[#F2F1ED] break-words leading-snug ${
                              ev.message_id && ev.message_id > 0 && onOpenMessageById
                                ? 'cursor-pointer hover:underline'
                                : ''
                            }`}
                            onClick={() => {
                              if (ev.message_id && ev.message_id > 0) {
                                onOpenMessageById?.(ev.message_id);
                              }
                            }}
                            title={
                              ev.message_id && ev.message_id > 0 && onOpenMessageById
                                ? tr('点击打开原邮件', 'Click to open the original email')
                                : undefined
                            }
                          >
                            {ev.title}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#6B6963] dark:text-[#A3A19A]">
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Clock className="w-3 h-3 shrink-0" />
                              {formatUnixDateTime(ev.start_at).split(' ')[0]}{' '}
                              {formatUnixTimeRange(ev.start_at, ev.end_at)}
                            </span>
                            {ev.location ? (
                              <span className="inline-flex items-center gap-0.5 max-w-[160px] truncate">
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
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[10.5px] font-semibold"
                          >
                            <Video className="w-3 h-3" />
                            {tr('入会', 'Join')}
                          </a>
                        )}
                        {ev.message_id && ev.message_id > 0 && onOpenMessageById && (
                          <button
                            type="button"
                            onClick={() => onOpenMessageById(ev.message_id!)}
                            title={tr('打开原邮件', 'Open original email')}
                            className="p-1 rounded-md text-[#8A8780] hover:text-[#18181B] hover:bg-black/[0.06] dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                        <a
                          href={api.getCalendarEventDownloadUrl(ev.id)}
                          download
                          title={tr('下载 .ics', 'Download .ics')}
                          className="p-1 rounded-md text-[#8A8780] hover:text-[#18181B] hover:bg-black/[0.06] dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.08]"
                        >
                          <Download className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteEvent(ev)}
                          title={tr('删除日程', 'Delete event')}
                          className="p-1 rounded-md text-[#8A8780] hover:text-rose-600 dark:text-[#8E8C86] dark:hover:text-rose-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
                        >
                          {busy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Trash2 className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ))
        )}
      </div>

      {toast && (
        <div className="px-3 pb-2 shrink-0">
          <div className="px-2.5 py-1.5 rounded-xl bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416] text-[11.5px] font-medium text-center">
            {toast}
          </div>
        </div>
      )}
    </section>
  );
};