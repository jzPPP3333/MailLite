import {
  ACTION_BOT_SEGMENTS,
  CALENDAR_PERIOD_ORDER,
  SIDEBAR_ACTION_ITEMS,
  SNOOZE_PRESETS,
  actionBotIncludesEvents,
  actionBotIncludesSnoozed,
  actionBotIncludesTasks,
  aggregateActionBadges,
  buildTaskTitleFromMessage,
  clampTaskPriority,
  computeDefaultCalendarSlot,
  computeSnoozePresetUnix,
  filterTasksByStatusView,
  formatActionBadgeCount,
  formatMeetingVendor,
  formatSnoozeRemainingLabel,
  formatUnixDateTime,
  formatUnixTimeRange,
  formatUnixToLocalInput,
  groupCalendarEventsByPeriod,
  groupTasksByStatus,
  isActionCenterFilter,
  isActionFilter,
  isSafeMeetingUrl,
  parseLocalDateTimeInputToUnix,
  resolveCalendarPeriodKey,
  resolveRSVPStatus,
  rsvpStatusLabel,
  rsvpToneClass,
  snoozeIsActive,
  summarizeActionBot,
  taskPriorityLabel,
} from '../src/utils/actionsHelpers.ts';
import type { CalendarEventItem, TaskItem } from '../src/api/client.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}
function eq<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`Assertion failed: ${msg} (got ${String(actual)}, want ${String(expected)})`);
  }
}

const ts = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  Math.floor(new Date(y, mo - 1, d, h, mi, 0, 0).getTime() / 1000);
const ms = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

// 1. 预设稍后处理：跨日 / 跨周边界（2026-12-30 周三 10:00）
const wed10 = ms(2026, 12, 30, 10, 0);
eq(computeSnoozePresetUnix('later_3h', wed10), ts(2026, 12, 30, 13, 0), '3 小时后应为 13:00');
eq(computeSnoozePresetUnix('tonight_20', wed10), ts(2026, 12, 30, 20, 0), '今晚 20:00 应为当日 20:00');
eq(computeSnoozePresetUnix('tomorrow_9', wed10), ts(2026, 12, 31, 9, 0), '明早 09:00 应为次日 09:00');
// 周三 → 下周一（2027-01-04 09:00，跨年跨周）
eq(computeSnoozePresetUnix('next_monday_9', wed10), ts(2027, 1, 4, 9, 0), '周三的下周一应为 1 月 4 日 09:00');

// 晚上 21:00 选「今晚 20:00」应顺延到次日 20:00
eq(computeSnoozePresetUnix('tonight_20', ms(2026, 12, 30, 21, 0)), ts(2026, 12, 31, 20, 0), '超过 20:00 的今晚预设应顺延次日');
// 恰好 20:00 也应顺延（<= now 判定）
eq(computeSnoozePresetUnix('tonight_20', ms(2026, 12, 30, 20, 0)), ts(2026, 12, 31, 20, 0), '恰好 20:00 应顺延次日');
// 周一选下周一：严格顺延 7 天而非当天
eq(computeSnoozePresetUnix('next_monday_9', ms(2027, 1, 4, 8, 0)), ts(2027, 1, 11, 9, 0), '周一的下周一应为 7 天后');
// 周日选下周一：次日
eq(computeSnoozePresetUnix('next_monday_9', ms(2027, 1, 3, 12, 0)), ts(2027, 1, 4, 9, 0), '周日的下周一应为次日 09:00');
// 跨月/跨年：12-31 23:30 选明早 09:00 → 2027-01-01 09:00
eq(computeSnoozePresetUnix('tomorrow_9', ms(2026, 12, 31, 23, 30)), ts(2027, 1, 1, 9, 0), '跨年明早应落 2027-01-01');
eq(SNOOZE_PRESETS.length, 4, '应有 4 个稍后处理预设');
eq(SNOOZE_PRESETS.map((p) => p.key).join(','), 'later_3h,tonight_20,tomorrow_9,next_monday_9', '预设顺序稳定');

// 2. 日期时间解析与格式化
eq(parseLocalDateTimeInputToUnix('2026-12-31T20:30'), ts(2026, 12, 31, 20, 30), '解析 datetime-local');
eq(parseLocalDateTimeInputToUnix('2026-12-31 08:05'), ts(2026, 12, 31, 8, 5), '解析空格分隔');
eq(parseLocalDateTimeInputToUnix(''), 0, '空字符串返回 0');
eq(parseLocalDateTimeInputToUnix('not-a-date'), 0, '非法输入返回 0');
eq(formatUnixToLocalInput(ts(2026, 12, 31, 8, 5)), '2026-12-31T08:05', '格式化 datetime-local');
eq(formatUnixToLocalInput(0), '', '零时间返回空串');
eq(formatUnixDateTime(ts(2026, 12, 30, 9, 7)), '2026-12-30 09:07', '格式化 YYYY-MM-DD HH:mm');
eq(formatUnixDateTime(0), '', '零时间格式化为空');
eq(formatUnixTimeRange(ts(2026, 12, 30, 9, 0), ts(2026, 12, 30, 10, 30)), '09:00–10:30', '时间区间格式化');
eq(formatUnixTimeRange(ts(2026, 12, 30, 9, 0), 0), '09:00', '无结束时间只显示开始');

// 3. 稍后处理倒计时
eq(formatSnoozeRemainingLabel(ts(2026, 12, 30, 13, 0), wed10, false), '3 小时 0 分', '3 小时倒计时');
eq(formatSnoozeRemainingLabel(ts(2026, 12, 30, 13, 0), wed10, true), '3h 0m', '英文 3h 倒计时');
eq(formatSnoozeRemainingLabel(ts(2026, 12, 31, 13, 0), wed10, false), '1 天 3 小时', '跨日倒计时');
eq(formatSnoozeRemainingLabel(ts(2026, 12, 30, 10, 20), wed10, false), '20 分钟', '分钟级倒计时');
eq(formatSnoozeRemainingLabel(ts(2026, 12, 30, 9, 0), wed10, false), '即将回流', '已到期显示即将回流');
eq(formatSnoozeRemainingLabel(ts(2026, 12, 30, 9, 0), wed10, true), 'Due now', '英文到期');
assert(snoozeIsActive(ts(2026, 12, 30, 13, 0), wed10), '未来时间应处于挂起');
assert(!snoozeIsActive(ts(2026, 12, 30, 9, 0), wed10), '过去时间不挂起');
assert(!snoozeIsActive(0, wed10), '0 不挂起');
assert(!snoozeIsActive(undefined, wed10), 'undefined 不挂起');

// 4. 日程分组：今天 / 明天 / 本周 / 更晚
const mkEvent = (id: number, start: number, end?: number, extra?: Partial<CalendarEventItem>): CalendarEventItem => ({
  id,
  account_id: 1,
  title: `E${id}`,
  start_at: start,
  end_at: end ?? start + 3600,
  ...extra,
});
eq(resolveCalendarPeriodKey(ts(2026, 12, 29, 12, 0) * 1000, wed10), 'today', '过去事件归入今天');
eq(resolveCalendarPeriodKey(ts(2026, 12, 30, 23, 59) * 1000, wed10), 'today', '今天 23:59 归今天');
eq(resolveCalendarPeriodKey(ts(2026, 12, 31, 0, 0) * 1000, wed10), 'tomorrow', '明天 00:00 归明天');
eq(resolveCalendarPeriodKey(ts(2027, 1, 1, 10, 0) * 1000, wed10), 'thisWeek', '周五归本周');
eq(resolveCalendarPeriodKey(ts(2027, 1, 3, 23, 59) * 1000, wed10), 'thisWeek', '周日 23:59 仍归本周');
eq(resolveCalendarPeriodKey(ts(2027, 1, 4, 0, 0) * 1000, wed10), 'later', '下周一归更晚');

const grouped = groupCalendarEventsByPeriod(
  [
    mkEvent(5, ts(2027, 1, 6, 9, 0)),
    mkEvent(1, ts(2026, 12, 30, 15, 0)),
    mkEvent(3, ts(2027, 1, 1, 10, 0)),
    mkEvent(2, ts(2026, 12, 30, 11, 0)),
    mkEvent(4, ts(2026, 12, 31, 9, 30)),
  ],
  wed10
);
eq(grouped.length, 4, '应始终返回 4 个分组');
eq(grouped.map((g) => g.key).join(','), CALENDAR_PERIOD_ORDER.join(','), '分组顺序固定');
eq(grouped[0].items.map((e) => e.id).join(','), '2,1', '今天组内按时间升序');
eq(grouped[1].items.map((e) => e.id).join(','), '4', '明天分组');
eq(grouped[2].items.map((e) => e.id).join(','), '3', '本周分组');
eq(grouped[3].items.map((e) => e.id).join(','), '5', '更晚分组');
eq(grouped[0].labelZh, '今天', '中文分组标题');
eq(grouped[3].labelEn, 'Later', '英文分组标题');

const emptyGrouped = groupCalendarEventsByPeriod([], wed10);
eq(emptyGrouped.length, 4, '空态仍保留 4 组');
assert(emptyGrouped.every((g) => g.items.length === 0), '空态各组均为空');

// 周六视角：明天 = 周日；下周一属于更晚
const sat10 = ms(2027, 1, 2, 10, 0);
const satGrouped = groupCalendarEventsByPeriod(
  [
    mkEvent(10, ts(2027, 1, 3, 9, 0)),
    mkEvent(11, ts(2027, 1, 4, 9, 0)),
  ],
  sat10
);
eq(satGrouped[1].items.map((e) => e.id).join(','), '10', '周六时周日归明天');
eq(satGrouped[3].items.map((e) => e.id).join(','), '11', '周六时下周一归更晚');
assert(satGrouped[2].items.length === 0, '周六时本周组为空');

// 5. 待办分组与状态过滤
const mkTask = (id: number, status: string, extra?: Partial<TaskItem>): TaskItem => ({
  id,
  account_id: 1,
  title: `T${id}`,
  priority: 1,
  status,
  created_at: 1000,
  updated_at: 1000,
  ...extra,
});
const tasks = [mkTask(1, 'open'), mkTask(2, 'done'), mkTask(3, 'open'), mkTask(4, 'done')];
const groupedTasks = groupTasksByStatus(tasks);
eq(groupedTasks.open.map((t) => t.id).join(','), '1,3', '未完成待办分组');
eq(groupedTasks.done.map((t) => t.id).join(','), '2,4', '已完成待办分组');
eq(filterTasksByStatusView(tasks, 'open').map((t) => t.id).join(','), '1,3', '状态视图 open');
eq(filterTasksByStatusView(tasks, 'done').map((t) => t.id).join(','), '2,4', '状态视图 done');
eq(filterTasksByStatusView(tasks, 'all').length, 4, '状态视图 all');
eq(clampTaskPriority(undefined), 1, '默认低优先级');
eq(clampTaskPriority(0), 1, '0 归为低');
eq(clampTaskPriority(2), 2, '中优先级');
eq(clampTaskPriority(9), 3, '超出归为高');
eq(taskPriorityLabel(1, false), '低', '中文低');
eq(taskPriorityLabel(2, true), 'Medium', '英文中');
eq(taskPriorityLabel(3, false), '高', '中文高');

// 6. RSVP 状态映射
eq(resolveRSVPStatus('ACCEPTED'), 'accepted', '大写 ACCEPTED 归一');
eq(resolveRSVPStatus('maybe'), 'tentative', 'maybe 映射暂定');
eq(resolveRSVPStatus('decline'), 'declined', 'decline 映射拒绝');
eq(resolveRSVPStatus(''), 'none', '空值映射未回复');
eq(resolveRSVPStatus('weird'), 'none', '未知值映射未回复');
eq(rsvpStatusLabel('accepted', false), '已接受', '已接受中文');
eq(rsvpStatusLabel('tentative', true), 'Tentative', '暂定英文');
eq(rsvpStatusLabel('declined', false), '已拒绝', '拒绝中文');
eq(rsvpStatusLabel('none', false), '未回复', '未回复中文');
assert(rsvpToneClass('accepted').includes('emerald'), '接受使用 emerald 色调');
assert(rsvpToneClass('declined').includes('rose'), '拒绝使用 rose 色调');
assert(rsvpToneClass('none').includes('dark:'), '未回复支持暗色主题');

// 7. 会议厂商格式化
eq(formatMeetingVendor('zoom', '').labelZh, 'Zoom', 'zoom 原样');
eq(formatMeetingVendor('', 'https://meet.google.com/abc-defg-hij').key, 'meet', 'Google Meet 按域名推断');
eq(formatMeetingVendor('microsoft_teams', '').key, 'teams', 'Microsoft Teams');
eq(formatMeetingVendor('tencent_meeting', '').key, 'tencent', '腾讯会议');
eq(formatMeetingVendor('lark', '').labelZh, '飞书会议', '飞书会议中文名');
eq(formatMeetingVendor('', 'https://meeting.tencent.com/dm/xyz').key, 'tencent', '腾讯会议按域名推断');
eq(formatMeetingVendor('', 'https://example.com/room').key, 'other', '未知域名归为在线会议');
eq(formatMeetingVendor(undefined, undefined).labelZh, '在线会议', '未知厂商中文回退');
eq(formatMeetingVendor(undefined, undefined).labelEn, 'Online Meeting', '未知厂商英文回退');
assert(isSafeMeetingUrl('https://zoom.us/j/123'), 'https URL 安全');
assert(!isSafeMeetingUrl('javascript:alert(1)'), 'javascript URL 不安全');
assert(!isSafeMeetingUrl(''), '空 URL 不安全');

// 8. 行动角标聚合与左栏定义
const badges = aggregateActionBadges({
  tasks_open: 3,
  upcoming_events: 2,
  upcoming_meetings: 1,
  snoozed: 4,
});
eq(badges.tasks, 3, '待办角标');
eq(badges.calendar, 2, '日程角标');
eq(badges.meetings, 1, '会议角标');
eq(badges.snoozed, 4, '稍后处理角标');
eq(badges.total, 9, '行动角标总和（会议属于日程子集不重复叠加）');
const emptyBadges = aggregateActionBadges({ tasks_open: -2, snoozed: Number.NaN });
eq(emptyBadges.total, 0, '负数与 NaN 归零');
eq(aggregateActionBadges(null).total, 0, 'null 计数归零');
eq(SIDEBAR_ACTION_ITEMS.length, 4, '左栏行动项 4 个');
eq(SIDEBAR_ACTION_ITEMS.map((i) => i.key).join(','), 'tasks,calendar,meetings,snoozed', '左栏行动 key 顺序');
eq(SIDEBAR_ACTION_ITEMS.map((i) => i.countField).join(','), 'tasks_open,upcoming_events,upcoming_meetings,snoozed', '角标字段映射');
eq(formatActionBadgeCount(0), '', '0 不显示角标');
eq(formatActionBadgeCount(5), '5', '个位数角标');
eq(formatActionBadgeCount(120), '99+', '超 99 截断');

// 9. 过滤切换判定
assert(isActionFilter('tasks'), 'tasks 属行动筛选');
assert(isActionFilter('calendar'), 'calendar 属行动筛选');
assert(isActionFilter('meetings'), 'meetings 属行动筛选');
assert(isActionFilter('snoozed'), 'snoozed 属行动筛选');
assert(!isActionFilter('all'), 'all 不属行动筛选');
assert(!isActionFilter('unread'), 'unread 不属行动筛选');
assert(isActionCenterFilter('tasks'), 'tasks 走行动中心');
assert(isActionCenterFilter('calendar'), 'calendar 走行动中心');
assert(isActionCenterFilter('meetings'), 'meetings 走行动中心');
assert(!isActionCenterFilter('snoozed'), 'snoozed 复用 MessageList');
assert(!isActionCenterFilter('otp'), 'otp 不走行动中心');

// 10. 行动助手 Bot 分段聚合
eq(ACTION_BOT_SEGMENTS.length, 4, '行动助手 Bot 4 个分段');
eq(ACTION_BOT_SEGMENTS.map((s) => s.key).join(','), 'all,tasks,events,snoozed', '分段键顺序');
assert(actionBotIncludesTasks('all') && actionBotIncludesEvents('all') && actionBotIncludesSnoozed('all'), '全部分段包含三类');
assert(actionBotIncludesTasks('tasks') && !actionBotIncludesEvents('tasks') && !actionBotIncludesSnoozed('tasks'), '待办分段仅含待办');
assert(!actionBotIncludesTasks('events') && actionBotIncludesEvents('events'), '日程分段仅含日程');
assert(actionBotIncludesSnoozed('snoozed') && !actionBotIncludesTasks('snoozed'), '稍后处理分段仅含稍后处理');

const summary = summarizeActionBot(
  [mkTask(1, 'open'), mkTask(2, 'done'), mkTask(3, 'open')],
  [
    mkEvent(1, ts(2027, 1, 5, 10, 0)),
    mkEvent(2, ts(2026, 12, 29, 10, 0), ts(2026, 12, 29, 11, 0)),
    mkEvent(3, ts(2026, 12, 30, 9, 0), ts(2026, 12, 30, 23, 0)),
  ],
  2,
  wed10
);
eq(summary.tasksOpen, 2, 'Bot 未完成待办计数');
eq(summary.upcomingEvents, 2, 'Bot 未来日程计数（含进行中，不含已结束）');
eq(summary.snoozed, 2, 'Bot 稍后处理计数');
eq(summary.total, 6, 'Bot 角标总数');
eq(summarizeActionBot([], [], -3, wed10).total, 0, 'Bot 空态与负值归零');

// 11. 邮件转待办标题与默认日程时间段
eq(buildTaskTitleFromMessage('  明天前回复报价  '), '明天前回复报价', '待办标题去空白');
eq(buildTaskTitleFromMessage('', false), '跟进邮件', '空主题中文回退');
eq(buildTaskTitleFromMessage(undefined, true), 'Follow up email', '空主题英文回退');
const longTitle = buildTaskTitleFromMessage('x'.repeat(200));
eq(longTitle.length, 118, '过长标题截断为 117+省略号');
assert(longTitle.endsWith('…'), '截断标题带省略号');

const slot1 = computeDefaultCalendarSlot(ms(2026, 12, 30, 10, 15));
eq(slot1.start_at, ts(2026, 12, 30, 11, 0), '默认日程从下一整点开始');
eq(slot1.end_at - slot1.start_at, 3600, '默认日程持续 1 小时');
const slot2 = computeDefaultCalendarSlot(ms(2026, 12, 31, 23, 30));
eq(slot2.start_at, ts(2027, 1, 1, 0, 0), '跨日 23:30 应从次日 00:00 开始');
eq(slot2.end_at, ts(2027, 1, 1, 1, 0), '跨日默认日程结束时间');

console.log('actionsViewState tests passed');