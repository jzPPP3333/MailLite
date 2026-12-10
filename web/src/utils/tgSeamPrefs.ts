// TeleMail (/tg) 左栏与中栏交界衔接样式偏好（默认采用方案二：悬浮侧栏水晶岛，同时保留渐融无界、对称双岛与经典细线备选）

export type TGSeamStyle =
  | 'floating-left'
  | 'atmospheric'
  | 'twin-islands'
  | 'classic';

export type TGSeamAutoMode = 'off' | 'on-launch' | 'daily' | 'adaptive';

export interface TGSeamAutoOptionMeta {
  key: TGSeamAutoMode;
  shortZh: string;
  shortEn: string;
  descZh: string;
  descEn: string;
}

export interface TGSeamOptionMeta {
  key: TGSeamStyle;
  code: '2' | '1' | '4' | '0';
  shortZh: string;
  shortEn: string;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

// v2 存储键：切换默认值为 floating-left（悬浮侧栏水晶岛），避免旧测试会话残留 v1 默认值覆盖
export const TG_SEAM_STORAGE_KEY = 'mh_tg_seam_style_v2';
export const TG_SEAM_AUTO_MODE_KEY = 'mh_tg_seam_auto_mode_v1';
export const TG_SEAM_LAST_ROTATE_DATE_KEY = 'mh_tg_seam_last_rotate_date_v1';
export const TG_SEAM_LAUNCH_ROTATED_SESSION_KEY = 'mh_tg_seam_launch_rotated_v1';
export const TG_SEAM_LAB_HIDDEN_KEY = 'mh_tg_seam_lab_hidden_v2';
export const TG_SEAM_CHANGE_EVENT = 'mh:tg-seam-style-change';

export const DEFAULT_TG_SEAM_STYLE: TGSeamStyle = 'floating-left';
export const DEFAULT_TG_SEAM_AUTO_MODE: TGSeamAutoMode = 'off';

export const TG_SEAM_AUTO_OPTIONS: readonly TGSeamAutoOptionMeta[] = [
  {
    key: 'off',
    shortZh: '关闭',
    shortEn: 'Off',
    descZh: '手动固定当前样式，仅在你主动点击或按快捷键时变更',
    descEn: 'Keep the selected seam style fixed until you change it manually',
  },
  {
    key: 'on-launch',
    shortZh: '每次启动',
    shortEn: 'On Launch',
    descZh: '每次重新打开应用或新标签页时，自动轮换下一种衔接样式（同会话内不打扰）',
    descEn: 'Rotate to the next seam style each time you open the app or a new tab',
  },
  {
    key: 'daily',
    shortZh: '每日一换',
    shortEn: 'Daily',
    descZh: '按本地日期每天自动轮换下一种样式，跨天回到窗口时无感切换',
    descEn: 'Automatically rotate once per local calendar day when you return to the window',
  },
  {
    key: 'adaptive',
    shortZh: '智能适配',
    shortEn: 'Adaptive',
    descZh: '有壁纸时深色用「悬浮左岛」/ 浅色用「对称双岛」；无壁纸时深色用「渐融无界」/ 浅色用「经典细线」',
    descEn: 'Wallpaper: Floating Rail (dark) / Twin Islands (light); Solid canvas: Atmospheric (dark) / Classic (light)',
  },
] as const;

export const TG_SEAM_OPTIONS: readonly TGSeamOptionMeta[] = [
  {
    key: 'floating-left',
    code: '2',
    shortZh: '悬浮左岛',
    shortEn: 'Floating Rail',
    labelZh: '悬浮侧栏水晶岛（默认）',
    labelEn: 'Floating Left Island (Default)',
    descZh: '画布全屏贯通，左栏离边 10px 呈 20px 圆角悬浮水晶岛（窄轨化为侧边悬浮坞），左右顶底基准线与材质同源对齐',
    descEn: 'Full-bleed stage with a 20px rounded floating sidebar / mini dock and aligned headers',
  },
  {
    key: 'atmospheric',
    code: '1',
    shortZh: '渐融无界',
    shortEn: 'Atmospheric',
    labelZh: '同源渐融无界玻璃',
    labelEn: 'Atmospheric Glass',
    descZh: '左栏贴边横向微渐变磨砂 + 顶底渐隐丝线，无硬框连续过渡',
    descEn: 'Edge-docked lateral frost gradient with top/bottom faded optical seam',
  },
  {
    key: 'twin-islands',
    code: '4',
    shortZh: '对称双岛',
    shortEn: 'Twin Islands',
    labelZh: '对称微距双圆角岛',
    labelEn: 'Symmetric Twin Islands',
    descZh: '左右并立圆角双岛、留 8px 自然透壁纸呼吸微缝，与经典三栏统一',
    descEn: 'Paired rounded islands separated by an 8px ambient gap',
  },
  {
    key: 'classic',
    code: '0',
    shortZh: '经典细线',
    shortEn: 'Classic Line',
    labelZh: '传统平铺细线',
    labelEn: 'Classic Hairline',
    descZh: '保留原始直角平铺 1px 分栏细线与独立顶栏底边线',
    descEn: 'Original edge-to-edge 1px hairline divider and solid header border',
  },
] as const;

export function normalizeTGSeamStyle(raw: unknown): TGSeamStyle {
  if (typeof raw !== 'string') return DEFAULT_TG_SEAM_STYLE;
  const val = raw.trim().toLowerCase();
  if (val === '2' || val === 'floating-left' || val === 'floating') {
    return 'floating-left';
  }
  if (val === '1' || val === 'atmospheric' || val === 'seamless') {
    return 'atmospheric';
  }
  if (val === '4' || val === 'twin-islands' || val === 'islands' || val === 'twin') {
    return 'twin-islands';
  }
  if (val === '0' || val === 'classic' || val === 'before' || val === 'line') {
    return 'classic';
  }
  return DEFAULT_TG_SEAM_STYLE;
}

export function parseTGSeamQueryOverride(search: string): {
  styleOverride: TGSeamStyle | null;
  forceShowLab: boolean;
} {
  if (!search) return { styleOverride: null, forceShowLab: false };
  const q = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const rawSeam = q.get('seam');
  const rawLab = q.get('seam_lab');
  const hasKnownSeam =
    rawSeam !== null &&
    [
      '0',
      '1',
      '2',
      '4',
      'atmospheric',
      'floating-left',
      'twin-islands',
      'classic',
      'before',
    ].includes(rawSeam.trim().toLowerCase());
  return {
    styleOverride: hasKnownSeam ? normalizeTGSeamStyle(rawSeam) : null,
    forceShowLab: rawLab === '1' || rawLab === 'true',
  };
}

export function resolveSeamShortcutDigit(
  code: string,
  key: string
): TGSeamStyle | null {
  if (code === 'Digit2' || key === '2') return 'floating-left';
  if (code === 'Digit1' || key === '1') return 'atmospheric';
  if (code === 'Digit4' || key === '4') return 'twin-islands';
  if (code === 'Digit0' || key === '0') return 'classic';
  return null;
}

export function normalizeTGSeamAutoMode(raw: unknown): TGSeamAutoMode {
  if (typeof raw !== 'string') return DEFAULT_TG_SEAM_AUTO_MODE;
  const val = raw.trim().toLowerCase();
  if (val === 'on-launch' || val === 'launch') return 'on-launch';
  if (val === 'daily' || val === 'day') return 'daily';
  if (val === 'adaptive' || val === 'auto' || val === 'smart') return 'adaptive';
  return 'off';
}

export function getNextTGSeamStyle(current: TGSeamStyle): TGSeamStyle {
  const idx = TG_SEAM_OPTIONS.findIndex((o) => o.key === current);
  if (idx < 0) return TG_SEAM_OPTIONS[0].key;
  return TG_SEAM_OPTIONS[(idx + 1) % TG_SEAM_OPTIONS.length].key;
}

export function formatLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface TGSeamAdaptiveContext {
  wallpaperActive: boolean;
  isDark: boolean;
}

export function resolveAdaptiveTGSeamStyle(
  ctx: TGSeamAdaptiveContext
): TGSeamStyle {
  if (ctx.wallpaperActive) {
    return ctx.isDark ? 'floating-left' : 'twin-islands';
  }
  return ctx.isDark ? 'atmospheric' : 'classic';
}

export interface TGSeamAutoEvalInput {
  currentStyle: TGSeamStyle;
  autoMode: TGSeamAutoMode;
  lastRotateDate: string | null;
  launchRotated: boolean;
  todayKey: string;
  adaptiveCtx: TGSeamAdaptiveContext;
  hasQueryOverride?: boolean;
}

export interface TGSeamAutoEvalResult {
  nextStyle: TGSeamStyle;
  changed: boolean;
  nextLastRotateDate: string | null;
  markLaunchRotated: boolean;
}

export function evaluateTGSeamAutoSwitch(
  input: TGSeamAutoEvalInput
): TGSeamAutoEvalResult {
  const {
    currentStyle,
    autoMode,
    lastRotateDate,
    launchRotated,
    todayKey,
    adaptiveCtx,
    hasQueryOverride,
  } = input;

  if (hasQueryOverride || autoMode === 'off') {
    return {
      nextStyle: currentStyle,
      changed: false,
      nextLastRotateDate: lastRotateDate,
      markLaunchRotated: launchRotated,
    };
  }

  if (autoMode === 'adaptive') {
    const target = resolveAdaptiveTGSeamStyle(adaptiveCtx);
    return {
      nextStyle: target,
      changed: target !== currentStyle,
      nextLastRotateDate: lastRotateDate,
      markLaunchRotated: launchRotated,
    };
  }

  if (autoMode === 'on-launch') {
    if (launchRotated) {
      return {
        nextStyle: currentStyle,
        changed: false,
        nextLastRotateDate: lastRotateDate,
        markLaunchRotated: true,
      };
    }
    const target = getNextTGSeamStyle(currentStyle);
    return {
      nextStyle: target,
      changed: target !== currentStyle,
      nextLastRotateDate: lastRotateDate,
      markLaunchRotated: true,
    };
  }

  // autoMode === 'daily'
  if (lastRotateDate === todayKey) {
    return {
      nextStyle: currentStyle,
      changed: false,
      nextLastRotateDate: lastRotateDate,
      markLaunchRotated: launchRotated,
    };
  }
  // 首次初始化日期为空时仅记录今天作为基准，不突兀跳变；已记录过旧日期则跨天轮换
  if (!lastRotateDate) {
    return {
      nextStyle: currentStyle,
      changed: false,
      nextLastRotateDate: todayKey,
      markLaunchRotated: launchRotated,
    };
  }
  const target = getNextTGSeamStyle(currentStyle);
  return {
    nextStyle: target,
    changed: target !== currentStyle,
    nextLastRotateDate: todayKey,
    markLaunchRotated: launchRotated,
  };
}

export function readTGSeamAutoMode(): TGSeamAutoMode {
  if (typeof window === 'undefined') return DEFAULT_TG_SEAM_AUTO_MODE;
  try {
    return normalizeTGSeamAutoMode(localStorage.getItem(TG_SEAM_AUTO_MODE_KEY));
  } catch {
    return DEFAULT_TG_SEAM_AUTO_MODE;
  }
}

export function readTGSeamStyle(): TGSeamStyle {
  if (typeof window === 'undefined') return DEFAULT_TG_SEAM_STYLE;
  const { styleOverride } = parseTGSeamQueryOverride(window.location.search);
  if (styleOverride) {
    try {
      localStorage.setItem(TG_SEAM_STORAGE_KEY, styleOverride);
    } catch {
      // ignore
    }
    return styleOverride;
  }
  try {
    return normalizeTGSeamStyle(localStorage.getItem(TG_SEAM_STORAGE_KEY));
  } catch {
    return DEFAULT_TG_SEAM_STYLE;
  }
}

export function writeTGSeamStyle(
  next: TGSeamStyle,
  opts?: { fromManual?: boolean }
): TGSeamStyle {
  const normalized = normalizeTGSeamStyle(next);
  const fromManual = opts?.fromManual !== false;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(TG_SEAM_STORAGE_KEY, normalized);
      if (fromManual) {
        const curAuto = readTGSeamAutoMode();
        if (curAuto === 'adaptive') {
          // 智能适配模式下用户主动指定样式，自动退回手动固定避免被环境覆盖
          localStorage.setItem(TG_SEAM_AUTO_MODE_KEY, 'off');
        } else if (curAuto === 'daily') {
          // 每日轮换模式下手动挑选样式，记为今日基准，明天继续顺次轮换
          localStorage.setItem(TG_SEAM_LAST_ROTATE_DATE_KEY, formatLocalDateKey());
        } else if (curAuto === 'on-launch') {
          sessionStorage.setItem(TG_SEAM_LAUNCH_ROTATED_SESSION_KEY, '1');
        }
      }
    } catch {
      // ignore
    }
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-mh-tg-seam', normalized);
    }
    window.dispatchEvent(new Event(TG_SEAM_CHANGE_EVENT));
  }
  return normalized;
}

export function writeTGSeamAutoMode(
  next: TGSeamAutoMode,
  adaptiveCtx?: TGSeamAdaptiveContext
): TGSeamAutoMode {
  const normalized = normalizeTGSeamAutoMode(next);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(TG_SEAM_AUTO_MODE_KEY, normalized);
      if (normalized === 'on-launch') {
        // 开启“每次启动”时标记当前会话已就绪，从下次启动起开始轮换
        sessionStorage.setItem(TG_SEAM_LAUNCH_ROTATED_SESSION_KEY, '1');
      } else if (normalized === 'daily') {
        // 开启“每日一换”时以今天为基准日期，次日自动轮换
        localStorage.setItem(TG_SEAM_LAST_ROTATE_DATE_KEY, formatLocalDateKey());
      } else if (normalized === 'adaptive' && adaptiveCtx) {
        const target = resolveAdaptiveTGSeamStyle(adaptiveCtx);
        localStorage.setItem(TG_SEAM_STORAGE_KEY, target);
        if (typeof document !== 'undefined') {
          document.documentElement.setAttribute('data-mh-tg-seam', target);
        }
      }
    } catch {
      // ignore
    }
    window.dispatchEvent(new Event(TG_SEAM_CHANGE_EVENT));
  }
  return normalized;
}

export function applyTGSeamAutoSwitchIfNeeded(
  adaptiveCtx: TGSeamAdaptiveContext
): TGSeamStyle {
  const currentStyle = readTGSeamStyle();
  if (typeof window === 'undefined') return currentStyle;

  const { styleOverride } = parseTGSeamQueryOverride(window.location.search);
  const autoMode = readTGSeamAutoMode();
  let lastRotateDate: string | null = null;
  let launchRotated = false;
  try {
    lastRotateDate = localStorage.getItem(TG_SEAM_LAST_ROTATE_DATE_KEY);
    launchRotated =
      sessionStorage.getItem(TG_SEAM_LAUNCH_ROTATED_SESSION_KEY) === '1';
  } catch {
    // ignore
  }

  const evalRes = evaluateTGSeamAutoSwitch({
    currentStyle,
    autoMode,
    lastRotateDate,
    launchRotated,
    todayKey: formatLocalDateKey(),
    adaptiveCtx,
    hasQueryOverride: Boolean(styleOverride),
  });

  try {
    if (evalRes.nextLastRotateDate !== lastRotateDate && evalRes.nextLastRotateDate) {
      localStorage.setItem(TG_SEAM_LAST_ROTATE_DATE_KEY, evalRes.nextLastRotateDate);
    }
    if (evalRes.markLaunchRotated && !launchRotated) {
      sessionStorage.setItem(TG_SEAM_LAUNCH_ROTATED_SESSION_KEY, '1');
    }
  } catch {
    // ignore
  }

  if (evalRes.changed) {
    return writeTGSeamStyle(evalRes.nextStyle, { fromManual: false });
  }
  return currentStyle;
}
