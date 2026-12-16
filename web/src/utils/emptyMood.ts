export type EmptyMoodScene = 'ambient' | 'postmark' | 'companion' | 'breathe';

export type DayPeriod =
  | 'dawn'
  | 'morning'
  | 'afternoon'
  | 'evening'
  | 'lateNight';

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter';

export interface EmptyMoodPrefs {
  enabled: boolean;
}

export const EMPTY_MOOD_STORAGE_KEY = 'mh_empty_mood_prefs_v1';
export const EMPTY_MOOD_CHANGE_EVENT = 'mh:empty-mood-change';

export const DEFAULT_EMPTY_MOOD_PREFS: EmptyMoodPrefs = {
  enabled: true,
};

export const ALL_EMPTY_MOOD_SCENES: readonly EmptyMoodScene[] = [
  'ambient',
  'postmark',
  'companion',
  'breathe',
] as const;

export function normalizeEmptyMoodPrefs(raw: unknown): EmptyMoodPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_EMPTY_MOOD_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled:
      typeof obj.enabled === 'boolean'
        ? obj.enabled
        : DEFAULT_EMPTY_MOOD_PREFS.enabled,
  };
}

export function readEmptyMoodPrefs(): EmptyMoodPrefs {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_EMPTY_MOOD_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(EMPTY_MOOD_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EMPTY_MOOD_PREFS };
    return normalizeEmptyMoodPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_EMPTY_MOOD_PREFS };
  }
}

export function writeEmptyMoodPrefs(
  patch: Partial<EmptyMoodPrefs>
): EmptyMoodPrefs {
  const next = normalizeEmptyMoodPrefs({
    ...readEmptyMoodPrefs(),
    ...patch,
  });
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(EMPTY_MOOD_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 忽略受限存储上下文错误
    }
    window.dispatchEvent(new CustomEvent(EMPTY_MOOD_CHANGE_EVENT));
  }
  return next;
}

/**
 * 随机抽取一种空态情绪场景；传入上次场景时避开连撞，让每次回到空态都有新鲜感。
 */
export function pickRandomEmptyMoodScene(
  exclude?: EmptyMoodScene | null,
  rng: () => number = Math.random
): EmptyMoodScene {
  const candidates = exclude
    ? ALL_EMPTY_MOOD_SCENES.filter((scene) => scene !== exclude)
    : ALL_EMPTY_MOOD_SCENES;
  const pool = candidates.length > 0 ? candidates : ALL_EMPTY_MOOD_SCENES;
  const raw = rng();
  const safe = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999) : 0;
  const idx = Math.floor(safe * pool.length);
  return pool[idx] ?? pool[0];
}

export function resolveDayPeriod(hour: number): DayPeriod {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 9) return 'dawn';
  if (h >= 9 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  if (h >= 18 && h < 22) return 'evening';
  return 'lateNight';
}

export function resolveSeason(monthZeroBased: number): SeasonKey {
  const m = ((Math.floor(monthZeroBased) % 12) + 12) % 12;
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 5 && m <= 7) return 'summer';
  if (m >= 8 && m <= 10) return 'autumn';
  return 'winter';
}

export function formatClockHHMM(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export interface PeriodCopy {
  tagZh: string;
  tagEn: string;
  greetingZh: string;
  greetingEn: string;
  breatheTitleZh: string;
  breatheTitleEn: string;
  postmarkPeriodZh: string;
  postmarkPeriodEn: string;
}

const PERIOD_COPY_MAP: Record<DayPeriod, PeriodCopy> = {
  dawn: {
    tagZh: '清晨',
    tagEn: 'DAWN',
    greetingZh: '早安，今天也从容开始',
    greetingEn: 'Good morning — take the day at your pace',
    breatheTitleZh: '打开世界前，先深吸一口清晨的空气',
    breatheTitleEn: 'Take one quiet breath before the day begins',
    postmarkPeriodZh: '晨笺',
    postmarkPeriodEn: 'MORNING POST',
  },
  morning: {
    tagZh: '上午',
    tagEn: 'MORNING',
    greetingZh: '上午好，按自己的节奏来',
    greetingEn: 'Good morning — steady and unhurried',
    breatheTitleZh: '处理邮件的间隙，让眼睛稍作停留',
    breatheTitleEn: 'Pause for a moment between messages',
    postmarkPeriodZh: '晴笺',
    postmarkPeriodEn: 'DAYLIGHT POST',
  },
  afternoon: {
    tagZh: '午后',
    tagEn: 'AFTERNOON',
    greetingZh: '午后安好，歇口气再看也不迟',
    greetingEn: 'Good afternoon — no rush to catch up',
    breatheTitleZh: '午后容易走神，松一口气再继续',
    breatheTitleEn: 'Reset your pace with a brief afternoon pause',
    postmarkPeriodZh: '午笺',
    postmarkPeriodEn: 'AFTERNOON POST',
  },
  evening: {
    tagZh: '傍晚',
    tagEn: 'EVENING',
    greetingZh: '辛苦了一天，准备慢慢收尾吧',
    greetingEn: 'Good evening — time to wind down gently',
    breatheTitleZh: '把白天的喧嚣折好，留一段松弛给傍晚',
    breatheTitleEn: 'Set the day down and let your shoulders drop',
    postmarkPeriodZh: '暮笺',
    postmarkPeriodEn: 'EVENING POST',
  },
  lateNight: {
    tagZh: '深夜',
    tagEn: 'LATE NIGHT',
    greetingZh: '夜深了，慢一点也没关系',
    greetingEn: 'Late night — go gently with yourself',
    breatheTitleZh: '合上邮件的间隙，先松一口气',
    breatheTitleEn: 'In the quiet between emails, take a soft breath',
    postmarkPeriodZh: '夜笺',
    postmarkPeriodEn: 'NIGHT POST',
  },
};

export function getPeriodCopy(period: DayPeriod): PeriodCopy {
  return PERIOD_COPY_MAP[period];
}

const SEASON_LABEL_ZH: Record<SeasonKey, string> = {
  spring: '春日',
  summer: '夏日',
  autumn: '秋日',
  winter: '冬日',
};

const WEEKDAY_EN = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
] as const;

const MONTH_SHORT_EN = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

export interface PostmarkDateMeta {
  datelineEn: string;
  headingZh: string;
  headingEn: string;
  dayNum: string;
  monthShort: string;
}

export function buildPostmarkDateMeta(date: Date): PostmarkDateMeta {
  const period = resolveDayPeriod(date.getHours());
  const season = resolveSeason(date.getMonth());
  const weekday = WEEKDAY_EN[date.getDay()] ?? 'TODAY';
  const monthShort = MONTH_SHORT_EN[date.getMonth()] ?? 'JAN';
  const dayNum = String(date.getDate()).padStart(2, '0');
  const clock = formatClockHHMM(date);
  const periodCopy = getPeriodCopy(period);

  return {
    datelineEn: `${weekday} · ${monthShort} ${dayNum} · ${clock}`,
    headingZh: `${SEASON_LABEL_ZH[season]}${periodCopy.postmarkPeriodZh} · 收件箱静候中`,
    headingEn: `${periodCopy.postmarkPeriodEn} · QUIETLY WAITING`,
    dayNum,
    monthShort,
  };
}

export interface InboxMoodInput {
  unreadCount?: number;
  accountCount?: number;
  privacyMasked: boolean;
  isEn: boolean;
  tgViewMode?: 'sender' | 'channel';
  tgViewingArchived?: boolean;
  tgCustomFolderName?: string;
  tgScopedAccountLabel?: string;
}

export interface InboxMoodLine {
  text: string;
  tone: 'calm' | 'gentle' | 'neutral';
  footSummary: string;
  badgePill: string;
}

/**
 * 结合实时未读数与上下文生成温和的状态句；
 * 隐私屏蔽开启时严格隐藏具体数字、账号名与自定义文件夹名。
 */
export function buildInboxMoodLine(input: InboxMoodInput): InboxMoodLine {
  const {
    unreadCount,
    accountCount,
    privacyMasked,
    isEn,
    tgViewMode,
    tgViewingArchived,
    tgCustomFolderName,
    tgScopedAccountLabel,
  } = input;

  if (privacyMasked) {
    return {
      text: isEn
        ? 'Your inbox is waiting quietly on the left.'
        : '信件已在左侧安静排好，随时挑一封看看',
      tone: 'neutral',
      footSummary: isEn ? 'Privacy shield active' : '隐私屏蔽保护中 · 各邮箱已安静同步',
      badgePill: isEn ? 'Quiet mode' : '安静守候中',
    };
  }

  const safeAccounts = typeof accountCount === 'number' && accountCount > 0 ? accountCount : 0;
  const safeUnread = typeof unreadCount === 'number' && unreadCount >= 0 ? unreadCount : undefined;

  const footSummary = isEn
    ? safeAccounts > 0 && safeUnread === 0
      ? `All caught up · ${safeAccounts} ${safeAccounts === 1 ? 'inbox' : 'inboxes'} synced`
      : safeAccounts > 0 && safeUnread !== undefined
      ? `${safeUnread} unread · ${safeAccounts} ${safeAccounts === 1 ? 'inbox' : 'inboxes'} synced`
      : safeAccounts > 0
      ? `${safeAccounts} ${safeAccounts === 1 ? 'inbox' : 'inboxes'} synced`
      : 'Standing by'
    : safeAccounts > 0 && safeUnread === 0
    ? `全部已读 · ${safeAccounts} 个邮箱已同步`
    : safeAccounts > 0 && safeUnread !== undefined
    ? `${safeUnread} 封待拆 · ${safeAccounts} 个邮箱已同步`
    : safeAccounts > 0
    ? `${safeAccounts} 个邮箱已同步`
    : '收件箱静候中';

  const badgePill = isEn
    ? safeAccounts > 0 && safeUnread === 0
      ? 'Inbox zero'
      : safeAccounts > 0 && safeUnread !== undefined
      ? `${safeUnread} unread`
      : 'Standing by'
    : safeAccounts > 0 && safeUnread === 0
    ? '已全部清空'
    : safeAccounts > 0 && safeUnread !== undefined
    ? `${safeUnread} 封待处理`
    : '静候拆阅';

  if (tgViewMode === 'channel') {
    return {
      text: isEn
        ? 'Pick a mailbox channel on the left to read at your own pace.'
        : '在左侧挑一个邮箱频道，按收件箱慢慢翻阅',
      tone: 'neutral',
      footSummary,
      badgePill,
    };
  }

  if (tgViewingArchived) {
    return {
      text: isEn
        ? 'Archived threads rest quietly here whenever you want to revisit.'
        : '已归档的旧对话都在这里安放着，随时可翻看',
      tone: 'calm',
      footSummary,
      badgePill,
    };
  }

  if (tgCustomFolderName) {
    return {
      text: isEn
        ? `Select a conversation in "${tgCustomFolderName}" on the left.`
        : `在左侧挑一段「${tgCustomFolderName}」里的对话吧`,
      tone: 'neutral',
      footSummary,
      badgePill,
    };
  }

  if (tgScopedAccountLabel) {
    return {
      text: isEn
        ? `Messages for ${tgScopedAccountLabel} are ready on the left.`
        : `「${tgScopedAccountLabel}」的对话已在左侧排好`,
      tone: 'neutral',
      footSummary,
      badgePill,
    };
  }

  if (safeAccounts > 0 && safeUnread === 0) {
    return {
      text: isEn
        ? 'Inbox zero — this quiet moment is all yours.'
        : '收件箱已清空，此刻属于你自己',
      tone: 'calm',
      footSummary,
      badgePill,
    };
  }

  if (safeAccounts > 0 && safeUnread !== undefined && safeUnread <= 5) {
    return {
      text: isEn
        ? `${safeUnread} unread ${safeUnread === 1 ? 'message' : 'messages'} waiting — no rush, one at a time.`
        : `还有 ${safeUnread} 封未读，不急，一封一封看`,
      tone: 'gentle',
      footSummary,
      badgePill,
    };
  }

  if (safeAccounts > 0 && safeUnread !== undefined && safeUnread > 5) {
    return {
      text: isEn
        ? `${safeUnread} unread on the left — start with whichever matters most.`
        : `左侧有 ${safeUnread} 封未读，先挑最在意的一封吧`,
      tone: 'gentle',
      footSummary,
      badgePill,
    };
  }

  return {
    text: isEn
      ? 'Pick a message on the left whenever you are ready.'
      : '在左侧挑一封想看的信，或者先在这里停一会儿',
    tone: 'neutral',
    footSummary,
    badgePill,
  };
}

export interface BilingualNote {
  zh: string;
  en: string;
}

export const AMBIENT_QUOTES: readonly BilingualNote[] = [
  {
    zh: '世间很多事不必立刻回复，此刻的安静本身就是答案。',
    en: 'Not every message asks for an immediate reply; quiet has its own pace.',
  },
  {
    zh: '把第一杯热饮的时间留给自己，再慢慢打开世界。',
    en: 'Keep the warmth of your first cup before opening the rest of the world.',
  },
  {
    zh: '不急着把所有消息清零，留一点留白给今天。',
    en: 'You do not need to clear everything at once; leave some margin in the day.',
  },
  {
    zh: '落日把白天的喧嚣折好，留给你一段松弛的余温。',
    en: 'Evening folds away the daytime noise and leaves room to exhale.',
  },
  {
    zh: '重要的信总会等你，不必为了红点打乱呼吸。',
    en: 'What truly matters can wait a minute; protect your rhythm first.',
  },
  {
    zh: '整理完手头这一刻，就已经是很好的一天。',
    en: 'Tending gently to this one moment is already a good day.',
  },
  {
    zh: '窗外天气如何都好，案头这一方角落始终安静。',
    en: 'Whatever the weather outside, this quiet corner stays calm.',
  },
  {
    zh: '慢下来拆一封信，和认真生活其实是一回事。',
    en: 'Opening a letter without hurry is a small way of living deliberately.',
  },
];

export interface PostmarkStampVariant {
  id: string;
  topLabel: string;
  poemZh: [string, string];
  poemEn: [string, string];
  accentClass: string;
}

export const POSTMARK_VARIANTS: readonly PostmarkStampVariant[] = [
  {
    id: 'quiet-post',
    topLabel: 'POST',
    poemZh: ['远方寄来的消息都在案头放好了。', '挑一封想拆的，或者只是坐一会儿。'],
    poemEn: [
      'Everything from afar rests neatly on your desk.',
      'Open one when you feel ready, or simply stay a moment.',
    ],
    accentClass: 'postmark-accent-blue',
  },
  {
    id: 'air-mail',
    topLabel: 'AIR',
    poemZh: ['文字跨越山海落进收件箱里，', '不必仓促，好消息值得慢慢读。'],
    poemEn: [
      'Words travel far before landing in your inbox.',
      'Take your time — good letters deserve a calm read.',
    ],
    accentClass: 'postmark-accent-amber',
  },
  {
    id: 'local-ink',
    topLabel: 'INK',
    poemZh: ['每一封未拆的信都是一次轻轻叩门，', '什么时候应门，由你决定。'],
    poemEn: [
      'Each unread note is only a gentle knock at the door.',
      'You decide when to answer.',
    ],
    accentClass: 'postmark-accent-emerald',
  },
  {
    id: 'night-mail',
    topLabel: 'LATE',
    poemZh: ['把琐碎折叠收进邮戳之间，', '留一片干净的纸面给此刻的自己。'],
    poemEn: [
      'Fold the small errands neatly between postmarks.',
      'Keep a clean margin of the day for yourself.',
    ],
    accentClass: 'postmark-accent-indigo',
  },
];

export function buildCompanionBubbles(input: {
  period: DayPeriod;
  unreadCount?: number;
  accountCount?: number;
  privacyMasked: boolean;
  isEn: boolean;
}): string[] {
  const { period, unreadCount, accountCount = 0, privacyMasked, isEn } = input;
  const isZero = !privacyMasked && accountCount > 0 && unreadCount === 0;
  const hasUnread =
    !privacyMasked && accountCount > 0 && typeof unreadCount === 'number' && unreadCount > 0;

  const first = isZero
    ? isEn
      ? 'All caught up — take a gentle stretch'
      : '收件箱全清空啦，伸个懒腰吧'
    : hasUnread
    ? isEn
      ? `Keeping watch on your ${unreadCount} unread ${unreadCount === 1 ? 'note' : 'notes'}`
      : `今天也辛苦啦，剩下 ${unreadCount} 封我帮你守着`
    : period === 'lateNight'
    ? isEn
      ? 'Still up? I will keep watch beside your inbox'
      : '夜深了，我在这儿陪你守着信箱'
    : isEn
    ? 'Your mailbox is tidy and calm today'
    : '信箱已经帮你理整齐啦，慢慢来';

  const extras: readonly BilingualNote[] = [
    {
      zh: '泡杯热茶再看下一封也不迟',
      en: 'A warm cup of tea can come before the next email',
    },
    {
      zh: '刚刚顺手把桌角扫干净了',
      en: 'Just tidied up the quiet corner of your desk',
    },
    {
      zh: '肩膀放松一点，不用一直绷着哦',
      en: 'Drop your shoulders a little — you are doing fine',
    },
    {
      zh: '新信来了我会第一时间轻轻叫你',
      en: 'I will nudge you softly when something new arrives',
    },
    {
      zh: '今天已经做得很棒了',
      en: 'You have already handled plenty today',
    },
  ];

  return [first, ...extras.map((item) => (isEn ? item.en : item.zh))];
}

export const BREATHE_SESSION_TOTAL_MS = 15000;

export interface BreathPhaseInfo {
  phase: 'idle' | 'inhale' | 'hold' | 'exhale' | 'rest' | 'done';
  labelZh: string;
  labelEn: string;
  /** 目标缩放系数，用于呼吸光环平滑过渡 */
  ringScale: number;
  remainingSec: number;
}

/**
 * 15 秒片刻呼吸引导状态机：
 * 0-4s 吸气 · 4-6s 停顿 · 6-11s 呼气 · 11-15s 舒缓回落
 */
export function resolveBreathPhase(
  elapsedMs: number,
  active: boolean
): BreathPhaseInfo {
  if (!active) {
    return {
      phase: 'idle',
      labelZh: '静息 · BREATHE',
      labelEn: 'CALM · BREATHE',
      ringScale: 1,
      remainingSec: 15,
    };
  }
  const clamped = Math.max(0, elapsedMs);
  if (clamped >= BREATHE_SESSION_TOTAL_MS) {
    return {
      phase: 'done',
      labelZh: '舒服一点了吗',
      labelEn: 'FEELING LIGHTER?',
      ringScale: 1,
      remainingSec: 0,
    };
  }
  const remainingSec = Math.ceil((BREATHE_SESSION_TOTAL_MS - clamped) / 1000);
  if (clamped < 4000) {
    return {
      phase: 'inhale',
      labelZh: '吸气 · INHALE',
      labelEn: 'INHALE SLOWLY',
      ringScale: 1.12,
      remainingSec,
    };
  }
  if (clamped < 6000) {
    return {
      phase: 'hold',
      labelZh: '轻停 · HOLD',
      labelEn: 'HOLD GENTLY',
      ringScale: 1.12,
      remainingSec,
    };
  }
  if (clamped < 11000) {
    return {
      phase: 'exhale',
      labelZh: '呼气 · EXHALE',
      labelEn: 'EXHALE SOFTLY',
      ringScale: 0.94,
      remainingSec,
    };
  }
  return {
    phase: 'rest',
    labelZh: '放松 · SETTLE',
    labelEn: 'SETTLE IN',
    ringScale: 1,
    remainingSec,
  };
}
