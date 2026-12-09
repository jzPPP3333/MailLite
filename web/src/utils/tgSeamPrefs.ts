// TeleMail (/tg) 左栏与中栏交界衔接样式偏好（默认采用方案二：悬浮侧栏水晶岛，同时保留渐融无界、对称双岛与经典细线备选）

export type TGSeamStyle =
  | 'floating-left'
  | 'atmospheric'
  | 'twin-islands'
  | 'classic';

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
export const TG_SEAM_LAB_HIDDEN_KEY = 'mh_tg_seam_lab_hidden_v2';
export const TG_SEAM_CHANGE_EVENT = 'mh:tg-seam-style-change';

export const DEFAULT_TG_SEAM_STYLE: TGSeamStyle = 'floating-left';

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

export function writeTGSeamStyle(next: TGSeamStyle): TGSeamStyle {
  const normalized = normalizeTGSeamStyle(next);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(TG_SEAM_STORAGE_KEY, normalized);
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
