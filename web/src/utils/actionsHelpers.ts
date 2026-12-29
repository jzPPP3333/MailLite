import type {
  CalendarEventItem,
  MailFilter,
  OverviewCounts,
  TaskItem,
} from '../api/client';

export type SnoozePresetKey = 'later_3h' | 'tonight_20' | 'tomorrow_9' | 'next_monday_9';

export interface SnoozePresetOption {
  key: SnoozePresetKey;
  labelZh: string;
  labelEn: string;
}

export const SNOOZE_PRESETS: readonly SnoozePresetOption[] = [
  { key: 'later_3h', labelZh: '3 小时后', labelEn: 'In 3 hours' },
  { key: 'tonight_20', labelZh: '今晚 20:00', labelEn: 'Tonight 20:00' },
  { key: 'tomorrow_9', labelZh: '明早 09:00', labelEn: 'Tomorrow 09:00' },
  { key: 'next_monday_9', labelZh: '下周一 09:00', labelEn: 'Next Monday 09:00' },
];

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

function startOfLocalDay(ms: number): Date {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

/** 计算预设稍后处理时间，返回 Unix 秒 */
export function computeSnoozePresetUnix(key: SnoozePresetKey, nowMs: number): number {
  const now = new Date(nowMs);
  if (key === 'later_3h') {
    return Math.floor((nowMs + 3 * HOUR_MS) / 1000);
  }
  if (key === 'tonight_20') {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0, 0, 0);
    if (target.getTime() <= nowMs) {
      target.setTime(target.getTime() + DAY_MS);
    }
    return Math.floor(target.getTime() / 1000);
  }
  if (key === 'tomorrow_9') {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0);
    target.setTime(target.getTime() + DAY_MS);
    return Math.floor(target.getTime() / 1000);
  }
  // next_monday_9：严格取“下一个周一”09:00（今天若是周一也顺延到 7 天后）
  const day = now.getDay(); // 0=周日 1=周一 ... 6=周六
  let deltaDays = (8 - day) % 7;
  if (deltaDays === 0) deltaDays = 7;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + deltaDays, 9, 0, 0, 0);
  return Math.floor(target.getTime() / 1000);
}

/** 将本地 datetime-local 输入值解析为 Unix 秒（无效返回 0） */
export function parseLocalDateTimeInputToUnix(raw: string): number {
  const v = (raw || '').trim();
  if (!v) return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(v);
  if (!m) return 0;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    0,
    0
  );
  const t = d.getTime();
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}

/** 将 Unix 秒格式化为本地 datetime-local 输入值 YYYY-MM-DDTHH:mm */
export function formatUnixToLocalInput(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return '';
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Unix 秒 → YYYY-MM-DD HH:mm（本地时区） */
export function formatUnixDateTime(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return '';
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 时间区间 HH:mm–HH:mm */
export function formatUnixTimeRange(startSec: number, endSec: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (sec: number) => {
    const d = new Date(sec * 1000);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  if (!endSec || endSec <= 0) return fmt(startSec);
  return `${fmt(startSec)}–${fmt(endSec)}`;
}

/** 稍后处理倒计时文本（归一化为秒级） */
export function formatSnoozeRemainingLabel(
  targetUnixSec: number,
  nowMs: number,
  isEn: boolean
): string {
  const diffSec = targetUnixSec - Math.floor(nowMs / 1000);
  if (diffSec <= 0) return isEn ? 'Due now' : '即将回流';
  const totalMin = Math.floor(diffSec / 60);
  if (totalMin < 1) return isEn ? '<1m' : '<1 分钟';
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin - days * 60 * 24) / 60);
  const mins = totalMin % 60;
  if (days > 0) {
    return isEn ? `${days}d ${hours}h` : `${days} 天 ${hours} 小时`;
  }
  if (hours > 0) {
    return isEn ? `${hours}h ${mins}m` : `${hours} 小时 ${mins} 分`;
  }
  return isEn ? `${mins}m` : `${mins} 分钟`;
}

export function snoozeIsActive(snoozedUntil: number | undefined, nowMs: number): boolean {
  return Boolean(snoozedUntil && snoozedUntil * 1000 > nowMs);
}

export type CalendarPeriodKey = 'today' | 'tomorrow' | 'thisWeek' | 'later';

export interface CalendarPeriodGroup {
  key: CalendarPeriodKey;
  labelZh: string;
  labelEn: string;
  items: CalendarEventItem[];
}

export const CALENDAR_PERIOD_ORDER: readonly CalendarPeriodKey[] = [
  'today',
  'tomorrow',
  'thisWeek',
  'later',
];

function dayDiffFromToday(ms: number, nowMs: number): number {
  const today = startOfLocalDay(nowMs).getTime();
  const target = startOfLocalDay(ms).getTime();
  return Math.round((target - today) / DAY_MS);
}

/** 判断时间戳归属 今天 / 明天 / 本周 / 更晚；过去事件归入今天 */
export function resolveCalendarPeriodKey(ms: number, nowMs: number): CalendarPeriodKey {
  const diff = dayDiffFromToday(ms, nowMs);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'tomorrow';
  const now = new Date(nowMs);
  // 周一为一周起点（0=周一 ... 6=周日）
  const weekday = (now.getDay() + 6) % 7;
  const daysToSunday = 6 - weekday;
  if (diff <= daysToSunday) return 'thisWeek';
  return 'later';
}

/** 按 今天/明天/本周/更晚 分组日程（组内按开始时间升序，空组也保留以便渲染空态） */
export function groupCalendarEventsByPeriod(
  events: CalendarEventItem[],
  nowMs: number
): CalendarPeriodGroup[] {
  const groups: Record<CalendarPeriodKey, CalendarEventItem[]> = {
    today: [],
    tomorrow: [],
    thisWeek: [],
    later: [],
  };
  for (const ev of events) {
    const key = resolveCalendarPeriodKey(ev.start_at * 1000, nowMs);
    groups[key].push(ev);
  }
  for (const key of CALENDAR_PERIOD_ORDER) {
    groups[key].sort((a, b) => a.start_at - b.start_at || a.id - b.id);
  }
  const meta: Record<CalendarPeriodKey, { labelZh: string; labelEn: string }> = {
    today: { labelZh: '今天', labelEn: 'Today' },
    tomorrow: { labelZh: '明天', labelEn: 'Tomorrow' },
    thisWeek: { labelZh: '本周', labelEn: 'This Week' },
    later: { labelZh: '更晚', labelEn: 'Later' },
  };
  return CALENDAR_PERIOD_ORDER.map((key) => ({
    key,
    labelZh: meta[key].labelZh,
    labelEn: meta[key].labelEn,
    items: groups[key],
  }));
}

export type TaskStatusView = 'open' | 'done' | 'all';

export function filterTasksByStatusView(tasks: TaskItem[], view: TaskStatusView): TaskItem[] {
  if (view === 'all') return tasks.slice();
  return tasks.filter((t) => (view === 'done' ? t.status === 'done' : t.status !== 'done'));
}

/** 待办按状态分组：未完成在前，已完成在后 */
export function groupTasksByStatus(tasks: TaskItem[]): {
  open: TaskItem[];
  done: TaskItem[];
} {
  const open: TaskItem[] = [];
  const done: TaskItem[] = [];
  for (const t of tasks) {
    if (t.status === 'done') done.push(t);
    else open.push(t);
  }
  return { open, done };
}

export function clampTaskPriority(priority: number | undefined): 1 | 2 | 3 {
  const p = Math.round(Number(priority) || 1);
  if (p >= 3) return 3;
  if (p <= 1) return 1;
  return 2;
}

export function taskPriorityLabel(priority: number | undefined, isEn: boolean): string {
  const p = clampTaskPriority(priority);
  if (p === 3) return isEn ? 'High' : '高';
  if (p === 2) return isEn ? 'Medium' : '中';
  return isEn ? 'Low' : '低';
}

export type MeetingVendorKey =
  | 'zoom'
  | 'meet'
  | 'teams'
  | 'tencent'
  | 'feishu'
  | 'webex'
  | 'dingtalk'
  | 'other';

export interface MeetingVendorInfo {
  key: MeetingVendorKey;
  labelZh: string;
  labelEn: string;
}

const VENDOR_TABLE: Record<Exclude<MeetingVendorKey, 'other'>, MeetingVendorInfo> = {
  zoom: { key: 'zoom', labelZh: 'Zoom', labelEn: 'Zoom' },
  meet: { key: 'meet', labelZh: 'Google Meet', labelEn: 'Google Meet' },
  teams: { key: 'teams', labelZh: 'Microsoft Teams', labelEn: 'Microsoft Teams' },
  tencent: { key: 'tencent', labelZh: '腾讯会议', labelEn: 'Tencent Meeting' },
  feishu: { key: 'feishu', labelZh: '飞书会议', labelEn: 'Feishu Meeting' },
  webex: { key: 'webex', labelZh: 'Webex', labelEn: 'Webex' },
  dingtalk: { key: 'dingtalk', labelZh: '钉钉会议', labelEn: 'DingTalk Meeting' },
};

/** 会议厂商名称格式化：优先后端 meeting_vendor，其次按入会链接域名推断 */
export function formatMeetingVendor(
  vendor?: string,
  meetingUrl?: string
): MeetingVendorInfo {
  const raw = (vendor || '').trim().toLowerCase();
  const fromVendor = (): Exclude<MeetingVendorKey, 'other'> | null => {
    if (!raw) return null;
    if (raw.includes('zoom')) return 'zoom';
    if (raw.includes('tencent') || raw.includes('voov') || raw.includes('wemeet')) return 'tencent';
    if (raw.includes('teams') || raw.includes('microsoft')) return 'teams';
    if (raw.includes('feishu') || raw.includes('lark')) return 'feishu';
    if (raw.includes('webex') || raw.includes('cisco')) return 'webex';
    if (raw.includes('dingtalk') || raw.includes('ding')) return 'dingtalk';
    if (raw.includes('meet') || raw.includes('google')) return 'meet';
    return null;
  };
  const fromUrl = (): Exclude<MeetingVendorKey, 'other'> | null => {
    let host = '';
    try {
      host = new URL(meetingUrl || '').hostname.toLowerCase();
    } catch {
      host = (meetingUrl || '').toLowerCase();
    }
    if (!host) return null;
    if (host.includes('zoom.us') || host.includes('zoom.com')) return 'zoom';
    if (host.includes('meet.google')) return 'meet';
    if (host.includes('teams.microsoft') || host.includes('teams.live')) return 'teams';
    if (host.includes('meeting.tencent') || host.includes('voovmeeting')) return 'tencent';
    if (host.includes('feishu.cn') || host.includes('larksuite') || host.includes('larkoffice')) return 'feishu';
    if (host.includes('webex')) return 'webex';
    if (host.includes('dingtalk')) return 'dingtalk';
    return null;
  };
  const key = fromVendor() || fromUrl();
  if (key) return VENDOR_TABLE[key];
  return {
    key: 'other',
    labelZh: '在线会议',
    labelEn: 'Online Meeting',
  };
}

export function isSafeMeetingUrl(url?: string): boolean {
  const v = (url || '').trim();
  return /^https?:\/\//i.test(v);
}

export type RSVPStatus = 'none' | 'accepted' | 'tentative' | 'declined';

export function resolveRSVPStatus(raw?: string): RSVPStatus {
  const v = (raw || '').trim().toLowerCase();
  if (v === 'accepted' || v === 'accept' || v === 'yes') return 'accepted';
  if (v === 'tentative' || v === 'maybe' || v === 'tentatively') return 'tentative';
  if (v === 'declined' || v === 'decline' || v === 'no') return 'declined';
  return 'none';
}

export function rsvpStatusLabel(status: RSVPStatus, isEn: boolean): string {
  if (status === 'accepted') return isEn ? 'Accepted' : '已接受';
  if (status === 'tentative') return isEn ? 'Tentative' : '暂定';
  if (status === 'declined') return isEn ? 'Declined' : '已拒绝';
  return isEn ? 'No reply' : '未回复';
}

export function rsvpToneClass(status: RSVPStatus): string {
  if (status === 'accepted') {
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
  }
  if (status === 'tentative') {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  }
  if (status === 'declined') {
    return 'bg-rose-500/15 text-rose-600 dark:text-rose-300';
  }
  return 'bg-black/[0.06] text-[#6A6862] dark:bg-white/[0.08] dark:text-[#B4B2AB]';
}

export type SidebarActionKey = 'tasks' | 'calendar' | 'meetings' | 'snoozed';

export interface SidebarActionDefinition {
  key: SidebarActionKey;
  filter: MailFilter;
  labelZh: string;
  labelEn: string;
  countField: 'tasks_open' | 'upcoming_events' | 'upcoming_meetings' | 'snoozed';
}

/** 左栏「行动」分组定义（待办 / 日程 / 会议 / 稍后处理） */
export const SIDEBAR_ACTION_ITEMS: readonly SidebarActionDefinition[] = [
  {
    key: 'tasks',
    filter: 'tasks',
    labelZh: '待办',
    labelEn: 'Tasks',
    countField: 'tasks_open',
  },
  {
    key: 'calendar',
    filter: 'calendar',
    labelZh: '日程',
    labelEn: 'Calendar',
    countField: 'upcoming_events',
  },
  {
    key: 'meetings',
    filter: 'meetings',
    labelZh: '会议',
    labelEn: 'Meetings',
    countField: 'upcoming_meetings',
  },
  {
    key: 'snoozed',
    filter: 'snoozed',
    labelZh: '稍后处理',
    labelEn: 'Snoozed',
    countField: 'snoozed',
  },
];

export interface ActionBadgeSummary {
  tasks: number;
  calendar: number;
  meetings: number;
  snoozed: number;
  total: number;
}

function safeCount(v: number | undefined): number {
  const n = Number(v || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 行动角标聚合：负数/NaN 归零，total 为四项之和 */
export function aggregateActionBadges(counts?: Partial<OverviewCounts> | null): ActionBadgeSummary {
  const tasks = safeCount(counts?.tasks_open);
  const calendar = safeCount(counts?.upcoming_events);
  const meetings = safeCount(counts?.upcoming_meetings);
  const snoozed = safeCount(counts?.snoozed);
  return {
    tasks,
    calendar,
    meetings,
    snoozed,
    // upcoming_meetings 为 upcoming_events 的子集，汇总总角标时取较大值避免重复计数
    total: tasks + Math.max(calendar, meetings) + snoozed,
  };
}

/** 该筛选是否为行动中心类筛选（tasks/calendar/meetings/snoozed） */
export function isActionFilter(filter: MailFilter | string | undefined | null): boolean {
  return (
    filter === 'tasks' ||
    filter === 'calendar' ||
    filter === 'meetings' ||
    filter === 'snoozed'
  );
}

/** 该筛选是否由 ClassicActionCenterPane 接管中栏（snoozed 仍走 MessageList） */
export function isActionCenterFilter(filter: MailFilter | string | undefined | null): boolean {
  return filter === 'tasks' || filter === 'calendar' || filter === 'meetings';
}

/** 行动助手 Bot 分段过滤 */
export type ActionBotSegment = 'all' | 'tasks' | 'events' | 'snoozed';

export const ACTION_BOT_SEGMENTS: readonly {
  key: ActionBotSegment;
  labelZh: string;
  labelEn: string;
}[] = [
  { key: 'all', labelZh: '全部', labelEn: 'All' },
  { key: 'tasks', labelZh: '待办', labelEn: 'Tasks' },
  { key: 'events', labelZh: '日程与会议', labelEn: 'Events & Meetings' },
  { key: 'snoozed', labelZh: '稍后处理', labelEn: 'Snoozed' },
];

export function actionBotIncludesTasks(segment: ActionBotSegment): boolean {
  return segment === 'all' || segment === 'tasks';
}

export function actionBotIncludesEvents(segment: ActionBotSegment): boolean {
  return segment === 'all' || segment === 'events';
}

export function actionBotIncludesSnoozed(segment: ActionBotSegment): boolean {
  return segment === 'all' || segment === 'snoozed';
}

/** 由待办与日程聚合行动助手 Bot 角标 */
export function summarizeActionBot(
  tasks: TaskItem[],
  events: CalendarEventItem[],
  snoozedCount: number,
  nowMs: number
): { tasksOpen: number; upcomingEvents: number; snoozed: number; total: number } {
  const tasksOpen = tasks.filter((t) => t.status !== 'done').length;
  const upcomingEvents = events.filter(
    (ev) => ev.end_at * 1000 >= nowMs || ev.start_at * 1000 >= nowMs
  ).length;
  const snoozed = safeCount(snoozedCount);
  return {
    tasksOpen,
    upcomingEvents,
    snoozed,
    total: tasksOpen + upcomingEvents + snoozed,
  };
}

/** 邮件转为待办时使用的标题（空主题回退） */
export function buildTaskTitleFromMessage(subject?: string, isEn = false): string {
  const clean = (subject || '').trim();
  if (clean) return clean.length > 120 ? `${clean.slice(0, 117)}…` : clean;
  return isEn ? 'Follow up email' : '跟进邮件';
}

/** 一键「加入日程」默认时间段：下一个整点开始，持续 1 小时，返回 Unix 秒 */
export function computeDefaultCalendarSlot(nowMs: number): {
  start_at: number;
  end_at: number;
} {
  const now = new Date(nowMs);
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours() + 1,
    0,
    0,
    0
  );
  const start = Math.floor(next.getTime() / 1000);
  return { start_at: start, end_at: start + 3600 };
}

export function formatActionBadgeCount(count: number | undefined): string {
  const n = safeCount(count);
  if (n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}
// 独立监听 SSE /api/events 的 actions_changed 事件（供经典邮箱与 TeleMail 页面共用）。
// 采用引用计数单例 EventSource，避免每个订阅组件重复建连。
let actionsSSEEsource: EventSource | null = null;
let actionsSSERefCount = 0;

function ensureActionsEventSource(): void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  if (!actionsSSEEsource) {
    try {
      actionsSSEEsource = new EventSource('/api/events');
      actionsSSEEsource.onmessage = (ev: MessageEvent) => {
        try {
          const data = JSON.parse(String(ev.data || '{}'));
          if (data && data.type === 'actions_changed') {
            window.dispatchEvent(
              new CustomEvent('maillite:actions-changed', { detail: data.payload })
            );
          }
        } catch {
          // ignore malformed packets
        }
      };
    } catch {
      actionsSSEEsource = null;
    }
  }
}

/** 订阅后端 actions_changed 事件，返回取消订阅函数 */
export function subscribeActionsChanged(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => handler();
  window.addEventListener('maillite:actions-changed', onCustom);
  ensureActionsEventSource();
  actionsSSERefCount += 1;
  return () => {
    window.removeEventListener('maillite:actions-changed', onCustom);
    actionsSSERefCount = Math.max(0, actionsSSERefCount - 1);
    if (actionsSSERefCount === 0 && actionsSSEEsource) {
      try {
        actionsSSEEsource.close();
      } catch {
        // ignore
      }
      actionsSSEEsource = null;
    }
  };
}
