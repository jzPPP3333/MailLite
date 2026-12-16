// 经典三栏 (/) 专属布局风格偏好（完全独立于 TeleMail /tg 的分栏交界样式）
// 默认采用「浮纸雕版」，同时保留经典「三岛工作台」供一键自由切换。

export type ClassicLayoutStyle = 'floating-paper' | 'tri-islands';

export type ClassicLayoutAutoMode = 'off' | 'on-launch' | 'daily';

export interface ClassicLayoutOptionMeta {
  key: ClassicLayoutStyle;
  code: '1' | '2';
  shortZh: string;
  shortEn: string;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export interface ClassicLayoutAutoOptionMeta {
  key: ClassicLayoutAutoMode;
  shortZh: string;
  shortEn: string;
  descZh: string;
  descEn: string;
}

export const CLASSIC_LAYOUT_STORAGE_KEY = 'mh_classic_layout_style_v1';
export const CLASSIC_LAYOUT_AUTO_MODE_KEY = 'mh_classic_layout_auto_mode_v1';
export const CLASSIC_LAYOUT_LAST_ROTATE_DATE_KEY =
  'mh_classic_layout_last_rotate_date_v1';
export const CLASSIC_LAYOUT_LAUNCH_ROTATED_SESSION_KEY =
  'mh_classic_layout_launch_rotated_v1';
export const CLASSIC_LAYOUT_CHANGE_EVENT = 'mh:classic-layout-style-change';

export const DEFAULT_CLASSIC_LAYOUT_STYLE: ClassicLayoutStyle =
  'floating-paper';
export const DEFAULT_CLASSIC_LAYOUT_AUTO_MODE: ClassicLayoutAutoMode = 'off';

export const CLASSIC_LAYOUT_OPTIONS: readonly ClassicLayoutOptionMeta[] = [
  {
    key: 'floating-paper',
    code: '1',
    shortZh: '浮纸雕版',
    shortEn: 'Floating Paper',
    labelZh: '浮纸雕版（默认）',
    labelEn: 'Floating Editorial Paper (Default)',
    descZh:
      '温润暖石膏 / 阳极氧化暖石墨三阶底盘，左中自然贯通、右栏四周留白托盘承载悬浮精装信纸，配实体微键帽与暖象牙验证码微卡',
    descEn:
      'Warm alabaster / anodized graphite three-step chassis with a seamless left-middle flow and a floating editorial reading sheet on the right',
  },
  {
    key: 'tri-islands',
    code: '2',
    shortZh: '经典三岛',
    shortEn: 'Tri-Islands',
    labelZh: '经典三岛工作台',
    labelEn: 'Classic Tri-Islands',
    descZh:
      '四周保持 10px 均匀呼吸边距，左、中、右三栏呈独立 16px 圆角悬浮岛并列对齐，保留熟悉的经典三岛空间感与隐形调宽微缝',
    descEn:
      'Three independent 16px rounded floating islands framed by uniform 10px ambient margins and subtle resize gaps',
  },
] as const;

export const CLASSIC_LAYOUT_AUTO_OPTIONS: readonly ClassicLayoutAutoOptionMeta[] =
  [
    {
      key: 'off',
      shortZh: '关闭',
      shortEn: 'Off',
      descZh: '固定当前三栏风格，仅在你主动点击或按快捷键时切换',
      descEn: 'Keep the selected classic layout fixed until you change it manually',
    },
    {
      key: 'on-launch',
      shortZh: '每次启动',
      shortEn: 'On Launch',
      descZh: '每次重新打开应用或新标签页时，自动轮换另一种三栏风格',
      descEn: 'Alternate classic layout styles each time you launch the app or a new tab',
    },
    {
      key: 'daily',
      shortZh: '每日一换',
      shortEn: 'Daily',
      descZh: '按本地日期每天自动轮换一次三栏风格，跨天回到窗口时无感切换',
      descEn: 'Rotate classic layout style once per local calendar day on window focus',
    },
  ] as const;

export function normalizeClassicLayoutStyle(raw: unknown): ClassicLayoutStyle {
  if (typeof raw !== 'string') return DEFAULT_CLASSIC_LAYOUT_STYLE;
  const val = raw.trim().toLowerCase();
  if (
    val === '2' ||
    val === 'tri-islands' ||
    val === 'islands' ||
    val === 'three-islands' ||
    val === 'classic'
  ) {
    return 'tri-islands';
  }
  if (
    val === '1' ||
    val === 'floating-paper' ||
    val === 'editorial' ||
    val === 'paper'
  ) {
    return 'floating-paper';
  }
  return DEFAULT_CLASSIC_LAYOUT_STYLE;
}

export function normalizeClassicLayoutAutoMode(
  raw: unknown
): ClassicLayoutAutoMode {
  if (typeof raw !== 'string') return DEFAULT_CLASSIC_LAYOUT_AUTO_MODE;
  const val = raw.trim().toLowerCase();
  if (val === 'on-launch' || val === 'launch') return 'on-launch';
  if (val === 'daily' || val === 'day') return 'daily';
  return 'off';
}

export function resolveClassicLayoutShortcutDigit(
  code: string,
  key: string
): ClassicLayoutStyle | null {
  if (code === 'Digit1' || key === '1') return 'floating-paper';
  if (code === 'Digit2' || key === '2') return 'tri-islands';
  return null;
}

export function getNextClassicLayoutStyle(
  current: ClassicLayoutStyle
): ClassicLayoutStyle {
  const idx = CLASSIC_LAYOUT_OPTIONS.findIndex((o) => o.key === current);
  if (idx < 0) return CLASSIC_LAYOUT_OPTIONS[0].key;
  return CLASSIC_LAYOUT_OPTIONS[(idx + 1) % CLASSIC_LAYOUT_OPTIONS.length].key;
}

export function parseClassicLayoutQueryOverride(
  search: string
): ClassicLayoutStyle | null {
  if (!search) return null;
  const q = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const raw = q.get('classic_layout') ?? q.get('layout');
  if (!raw) return null;
  const val = raw.trim().toLowerCase();
  if (
    [
      '1',
      '2',
      'floating-paper',
      'editorial',
      'paper',
      'tri-islands',
      'islands',
      'three-islands',
      'classic',
    ].includes(val)
  ) {
    return normalizeClassicLayoutStyle(val);
  }
  return null;
}

function formatLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function readClassicLayoutStyle(): ClassicLayoutStyle {
  if (typeof window !== 'undefined') {
    const queryOverride = parseClassicLayoutQueryOverride(window.location.search);
    if (queryOverride) return queryOverride;
  }
  try {
    return normalizeClassicLayoutStyle(
      localStorage.getItem(CLASSIC_LAYOUT_STORAGE_KEY)
    );
  } catch {
    return DEFAULT_CLASSIC_LAYOUT_STYLE;
  }
}

export function readClassicLayoutAutoMode(): ClassicLayoutAutoMode {
  try {
    return normalizeClassicLayoutAutoMode(
      localStorage.getItem(CLASSIC_LAYOUT_AUTO_MODE_KEY)
    );
  } catch {
    return DEFAULT_CLASSIC_LAYOUT_AUTO_MODE;
  }
}

function dispatchClassicLayoutChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLASSIC_LAYOUT_CHANGE_EVENT));
  }
}

export function writeClassicLayoutStyle(
  next: ClassicLayoutStyle,
  opts?: { fromManual?: boolean }
): ClassicLayoutStyle {
  const normalized = normalizeClassicLayoutStyle(next);
  try {
    localStorage.setItem(CLASSIC_LAYOUT_STORAGE_KEY, normalized);
    if (opts?.fromManual && readClassicLayoutAutoMode() === 'daily') {
      localStorage.setItem(
        CLASSIC_LAYOUT_LAST_ROTATE_DATE_KEY,
        formatLocalDateKey()
      );
    }
  } catch {
    // ignore
  }
  dispatchClassicLayoutChange();
  return normalized;
}

export function writeClassicLayoutAutoMode(
  mode: ClassicLayoutAutoMode
): ClassicLayoutAutoMode {
  const normalized = normalizeClassicLayoutAutoMode(mode);
  try {
    localStorage.setItem(CLASSIC_LAYOUT_AUTO_MODE_KEY, normalized);
    if (normalized === 'daily') {
      localStorage.setItem(
        CLASSIC_LAYOUT_LAST_ROTATE_DATE_KEY,
        formatLocalDateKey()
      );
    } else if (normalized === 'on-launch') {
      sessionStorage.setItem(CLASSIC_LAYOUT_LAUNCH_ROTATED_SESSION_KEY, '1');
    }
  } catch {
    // ignore
  }
  dispatchClassicLayoutChange();
  return normalized;
}

export function applyClassicLayoutAutoSwitchIfNeeded(
  now: Date = new Date()
): ClassicLayoutStyle {
  const current = readClassicLayoutStyle();
  if (typeof window !== 'undefined') {
    if (parseClassicLayoutQueryOverride(window.location.search)) {
      return current;
    }
  }
  const mode = readClassicLayoutAutoMode();
  if (mode === 'off') return current;

  if (mode === 'on-launch') {
    try {
      if (sessionStorage.getItem(CLASSIC_LAYOUT_LAUNCH_ROTATED_SESSION_KEY) === '1') {
        return current;
      }
      const next = getNextClassicLayoutStyle(current);
      sessionStorage.setItem(CLASSIC_LAYOUT_LAUNCH_ROTATED_SESSION_KEY, '1');
      return writeClassicLayoutStyle(next);
    } catch {
      return current;
    }
  }

  if (mode === 'daily') {
    const today = formatLocalDateKey(now);
    try {
      const lastDate = localStorage.getItem(CLASSIC_LAYOUT_LAST_ROTATE_DATE_KEY);
      if (!lastDate) {
        localStorage.setItem(CLASSIC_LAYOUT_LAST_ROTATE_DATE_KEY, today);
        return current;
      }
      if (lastDate !== today) {
        const next = getNextClassicLayoutStyle(current);
        localStorage.setItem(CLASSIC_LAYOUT_LAST_ROTATE_DATE_KEY, today);
        return writeClassicLayoutStyle(next);
      }
    } catch {
      return current;
    }
  }

  return current;
}
