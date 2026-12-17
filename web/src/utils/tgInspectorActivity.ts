/**
 * 右栏联系人详情「近 7 天往来节奏条」纯函数：
 * 以锚点日为最右端构建连续 7 天窗口，聚合每天的往来封数与当天最新一条消息 ID，
 * 供 TelegramContactInspector 渲染周历胶囊条与点击平滑滚动定位使用。
 */

export interface InspectorActivityDay {
  /** YYYY-MM-DD 本地日期键 */
  dayKey: string;
  /** 星期单字/双字缩写（英文单字母 M/T/W/T/F/S/S，中文 一/二/三/四/五/六/日） */
  weekdayShort: string;
  /** 日期数字（1..31） */
  dayNum: number;
  /** 当天消息总数 */
  count: number;
  /** 当天最新一条消息 ID（用于点击平滑滚动定位 #tg-msg-<id>） */
  latestMessageId: number | null;
  /** 是否为今天 */
  isToday: boolean;
}

export interface InspectorActivityStrip {
  days: InspectorActivityDay[];
  /** 默认高亮日（优先最新一条消息所在日，否则今天） */
  defaultActiveKey: string;
  /** 本 7 天窗口内总往来封数 */
  windowTotal: number;
  /** 有往来的天数 */
  activeDaysCount: number;
  /** 窗口锚点日期（用于展示月份/年份副标，例如 2026-12） */
  anchorDate: Date;
}

const ZH_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const EN_WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

const WINDOW_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function toDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function buildInspectorActivityStrip(
  messages: ReadonlyArray<{ id: number; received_at: string }>,
  options?: { isZh?: boolean; now?: Date }
): InspectorActivityStrip {
  const isZh = options?.isZh === true;
  const now = options?.now instanceof Date ? options.now : new Date();
  const today = startOfLocalDay(now);

  const list: ReadonlyArray<{ id: number; received_at: string }> = Array.isArray(
    messages
  )
    ? messages
    : [];

  // 找出最新一条可解析消息的时间戳（非法 received_at 一律安全忽略）
  let latestTs = Number.NEGATIVE_INFINITY;
  for (const m of list) {
    const ts = new Date(m?.received_at ?? '').getTime();
    if (Number.isNaN(ts)) continue;
    if (ts > latestTs) latestTs = ts;
  }

  // 锚点：最新消息仍在近 6 天内则贴今天，否则回落到最新消息所在自然日，保证历史联系人也看得到有数据的节奏
  let anchor = today;
  if (Number.isFinite(latestTs)) {
    const latestDay = startOfLocalDay(new Date(latestTs));
    const dayDiff = Math.round(
      (today.getTime() - latestDay.getTime()) / MS_PER_DAY
    );
    if (dayDiff < 0 || dayDiff > WINDOW_DAYS - 1) {
      anchor = latestDay;
    }
  }

  const weekdays = isZh ? ZH_WEEKDAYS : EN_WEEKDAYS;
  const days: InspectorActivityDay[] = [];
  const indexByKey = new Map<string, number>();
  const latestTsByKey = new Map<string, number>();

  for (let i = WINDOW_DAYS - 1; i >= 0; i--) {
    const d = new Date(
      anchor.getFullYear(),
      anchor.getMonth(),
      anchor.getDate() - i
    );
    const dayKey = toDayKey(d);
    indexByKey.set(dayKey, days.length);
    days.push({
      dayKey,
      weekdayShort: weekdays[d.getDay()],
      dayNum: d.getDate(),
      count: 0,
      latestMessageId: null,
      isToday: d.getTime() === today.getTime(),
    });
  }

  for (const m of list) {
    const parsed = new Date(m?.received_at ?? '');
    const ts = parsed.getTime();
    if (Number.isNaN(ts)) continue;
    const key = toDayKey(parsed);
    const idx = indexByKey.get(key);
    if (idx === undefined) continue;
    const day = days[idx];
    day.count += 1;
    const knownTs = latestTsByKey.get(key);
    if (knownTs === undefined || ts > knownTs) {
      latestTsByKey.set(key, ts);
      day.latestMessageId = m.id;
    }
  }

  let defaultActiveKey = days[days.length - 1].dayKey;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].count > 0) {
      defaultActiveKey = days[i].dayKey;
      break;
    }
  }

  let windowTotal = 0;
  let activeDaysCount = 0;
  for (const day of days) {
    windowTotal += day.count;
    if (day.count > 0) activeDaysCount += 1;
  }

  return {
    days,
    defaultActiveKey,
    windowTotal,
    activeDaysCount,
    anchorDate: anchor,
  };
}
