// 纯本地背景壁纸偏好与 IndexedDB 多图图库引擎（零外部网络请求，Lite / Full 双版本通用）

export type WallpaperScope = 'both' | 'tg' | 'off';
export type WallpaperSourceKind = 'none' | 'preset' | 'custom';

export interface WallpaperPrefs {
  scope: WallpaperScope;
  sourceKind: WallpaperSourceKind;
  presetId: string;
  customId: string;
  blurPx: number;
  dimPct: number;
  translucencyPct: number;
}

export interface BuiltinWallpaperPreset {
  id: string;
  nameZh: string;
  nameEn: string;
  previewCss: string;
  svgDataUrl: string;
}

export interface CustomWallpaperItem {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
  createdAt: number;
  thumbDataUrl: string;
  blob?: Blob;
}

export interface WallpaperOpacityTokens {
  panelLight: number;
  panelDark: number;
  tgSidebarLight: number;
  tgSidebarDark: number;
  rowLight: number;
  rowDark: number;
  pinnedRowLight: number;
  pinnedRowDark: number;
  readingLight: number;
  readingDark: number;
  chromeLight: number;
  chromeDark: number;
  inspectorLight: number;
  inspectorDark: number;
  bubbleInLight: number;
  bubbleInDark: number;
  bubbleOutLight: number;
  bubbleOutDark: number;
}

export const WALLPAPER_STORAGE_KEY = 'mh_wallpaper_prefs_v1';
export const WALLPAPER_THUMB_CACHE_KEY = 'mh_wallpaper_active_thumb_v1';
export const WALLPAPER_CHANGE_EVENT = 'mh:wallpaper-prefs-change';

export const WALLPAPER_BLUR_MIN = 0;
export const WALLPAPER_BLUR_MAX = 24;
export const WALLPAPER_BLUR_DEFAULT = 8;

export const WALLPAPER_DIM_MIN = 0;
export const WALLPAPER_DIM_MAX = 80;
export const WALLPAPER_DIM_DEFAULT = 18;

export const WALLPAPER_TRANSLUCENCY_MIN = 0;
export const WALLPAPER_TRANSLUCENCY_MAX = 40;
// 默认采用温润克制的「微透」质感（16% 透光 / 84% 侧栏底色 / ~90% 阅读面板底色）
export const WALLPAPER_TRANSLUCENCY_DEFAULT = 16;

export const WALLPAPER_TRANSLUCENCY_PRESETS = [
  { key: 'solid', value: 0, labelZh: '实底', labelEn: 'Solid' },
  { key: 'subtle', value: 16, labelZh: '微透', labelEn: 'Subtle' },
  { key: 'clear', value: 28, labelZh: '清透', labelEn: 'Clear' },
] as const;

export const MAX_CUSTOM_WALLPAPERS = 6;
export const MAX_WALLPAPER_FILE_BYTES = 25 * 1024 * 1024; // 25MB

function encodeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

export const BUILTIN_WALLPAPER_PRESETS: BuiltinWallpaperPreset[] = [
  {
    id: 'twilight-peaks',
    nameZh: '暮光山峦',
    nameEn: 'Twilight',
    previewCss: 'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 38%, #ec4899 72%, #f59e0b 100%)',
    svgDataUrl: encodeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="sky" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#1e3a8a"/>
            <stop offset="38%" stop-color="#3b82f6"/>
            <stop offset="72%" stop-color="#ec4899"/>
            <stop offset="100%" stop-color="#f59e0b"/>
          </linearGradient>
          <radialGradient id="g1" cx="24%" cy="22%" r="48%">
            <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.7"/>
            <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="g2" cx="80%" cy="34%" r="46%">
            <stop offset="0%" stop-color="#f472b6" stop-opacity="0.62"/>
            <stop offset="100%" stop-color="#f472b6" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="m1" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#312e81" stop-opacity="0.86"/>
            <stop offset="100%" stop-color="#0f172a" stop-opacity="0.96"/>
          </linearGradient>
          <linearGradient id="m2" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#1e1b4b" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="#090d16" stop-opacity="0.99"/>
          </linearGradient>
        </defs>
        <rect width="1600" height="1000" fill="url(#sky)"/>
        <rect width="1600" height="1000" fill="url(#g1)"/>
        <rect width="1600" height="1000" fill="url(#g2)"/>
        <circle cx="1180" cy="245" r="92" fill="#fef08a" fill-opacity="0.8"/>
        <path d="M0 640 Q 260 470 520 590 T 1060 540 T 1600 610 L 1600 1000 L 0 1000 Z" fill="#4338ca" fill-opacity="0.46"/>
        <path d="M0 715 Q 340 535 680 680 T 1320 605 T 1600 675 L 1600 1000 L 0 1000 Z" fill="url(#m1)"/>
        <path d="M0 805 Q 420 685 860 770 T 1600 735 L 1600 1000 L 0 1000 Z" fill="url(#m2)"/>
      </svg>
    `),
  },
  {
    id: 'aurora-mist',
    nameZh: '极光薄雾',
    nameEn: 'Aurora',
    previewCss: 'linear-gradient(135deg, #0f172a 0%, #0369a1 46%, #10b981 100%)',
    svgDataUrl: encodeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#0b132b"/>
            <stop offset="48%" stop-color="#0c4a6e"/>
            <stop offset="100%" stop-color="#065f46"/>
          </linearGradient>
          <radialGradient id="a1" cx="28%" cy="32%" r="55%">
            <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.66"/>
            <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="a2" cx="76%" cy="28%" r="52%">
            <stop offset="0%" stop-color="#34d399" stop-opacity="0.62"/>
            <stop offset="100%" stop-color="#34d399" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="a3" cx="54%" cy="76%" r="50%">
            <stop offset="0%" stop-color="#818cf8" stop-opacity="0.44"/>
            <stop offset="100%" stop-color="#818cf8" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="1600" height="1000" fill="url(#bg)"/>
        <rect width="1600" height="1000" fill="url(#a1)"/>
        <rect width="1600" height="1000" fill="url(#a2)"/>
        <rect width="1600" height="1000" fill="url(#a3)"/>
        <path d="M0 540 C 360 360, 720 680, 1120 460 C 1340 340, 1480 420, 1600 390 L 1600 1000 L 0 1000 Z" fill="#0ea5e9" fill-opacity="0.22"/>
        <path d="M0 690 C 420 560, 860 820, 1600 620 L 1600 1000 L 0 1000 Z" fill="#0f172a" fill-opacity="0.52"/>
      </svg>
    `),
  },
  {
    id: 'nebula-glow',
    nameZh: '星云微光',
    nameEn: 'Nebula',
    previewCss: 'linear-gradient(135deg, #2e1065 0%, #6d28d9 48%, #ec4899 100%)',
    svgDataUrl: encodeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="nbg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#1e1b4b"/>
            <stop offset="50%" stop-color="#4c1d95"/>
            <stop offset="100%" stop-color="#831843"/>
          </linearGradient>
          <radialGradient id="n1" cx="72%" cy="26%" r="50%">
            <stop offset="0%" stop-color="#f472b6" stop-opacity="0.68"/>
            <stop offset="100%" stop-color="#f472b6" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="n2" cx="22%" cy="68%" r="54%">
            <stop offset="0%" stop-color="#60a5fa" stop-opacity="0.58"/>
            <stop offset="100%" stop-color="#60a5fa" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="n3" cx="52%" cy="48%" r="42%">
            <stop offset="0%" stop-color="#c084fc" stop-opacity="0.5"/>
            <stop offset="100%" stop-color="#c084fc" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="1600" height="1000" fill="url(#nbg)"/>
        <rect width="1600" height="1000" fill="url(#n1)"/>
        <rect width="1600" height="1000" fill="url(#n2)"/>
        <rect width="1600" height="1000" fill="url(#n3)"/>
      </svg>
    `),
  },
  {
    id: 'deep-ocean',
    nameZh: '深海静谧',
    nameEn: 'Ocean',
    previewCss: 'linear-gradient(135deg, #0c192c 0%, #1d4ed8 52%, #38bdf8 100%)',
    svgDataUrl: encodeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="obg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#0a192f"/>
            <stop offset="52%" stop-color="#1e3a8a"/>
            <stop offset="100%" stop-color="#0284c7"/>
          </linearGradient>
          <radialGradient id="o1" cx="80%" cy="18%" r="52%">
            <stop offset="0%" stop-color="#7dd3fc" stop-opacity="0.65"/>
            <stop offset="100%" stop-color="#7dd3fc" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="o2" cx="20%" cy="80%" r="55%">
            <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.48"/>
            <stop offset="100%" stop-color="#3b82f6" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="1600" height="1000" fill="url(#obg)"/>
        <rect width="1600" height="1000" fill="url(#o1)"/>
        <rect width="1600" height="1000" fill="url(#o2)"/>
        <path d="M0 620 Q 400 500 800 610 T 1600 570 L 1600 1000 L 0 1000 Z" fill="#075985" fill-opacity="0.38"/>
        <path d="M0 760 Q 450 670 900 755 T 1600 725 L 1600 1000 L 0 1000 Z" fill="#082f49" fill-opacity="0.65"/>
      </svg>
    `),
  },
  {
    id: 'warm-rice-paper',
    nameZh: '暖砂宣纸',
    nameEn: 'Warm Sand',
    previewCss: 'linear-gradient(135deg, #f3ece1 0%, #e4d5c1 48%, #c5ad92 100%)',
    svgDataUrl: encodeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="wbg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#f5efe6"/>
            <stop offset="50%" stop-color="#e6d7c3"/>
            <stop offset="100%" stop-color="#cbb499"/>
          </linearGradient>
          <radialGradient id="w1" cx="25%" cy="25%" r="55%">
            <stop offset="0%" stop-color="#fde68a" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="#fde68a" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="w2" cx="78%" cy="72%" r="52%">
            <stop offset="0%" stop-color="#fda4af" stop-opacity="0.32"/>
            <stop offset="100%" stop-color="#fda4af" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="1600" height="1000" fill="url(#wbg)"/>
        <rect width="1600" height="1000" fill="url(#w1)"/>
        <rect width="1600" height="1000" fill="url(#w2)"/>
        <path d="M0 680 Q 420 560 860 665 T 1600 620 L 1600 1000 L 0 1000 Z" fill="#b69b7d" fill-opacity="0.28"/>
      </svg>
    `),
  },
];

export const DEFAULT_WALLPAPER_PREFS: WallpaperPrefs = {
  scope: 'both',
  sourceKind: 'none',
  presetId: BUILTIN_WALLPAPER_PRESETS[0].id,
  customId: '',
  blurPx: WALLPAPER_BLUR_DEFAULT,
  dimPct: WALLPAPER_DIM_DEFAULT,
  translucencyPct: WALLPAPER_TRANSLUCENCY_DEFAULT,
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizeWallpaperPrefs(
  raw?: Partial<WallpaperPrefs> | null
): WallpaperPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WALLPAPER_PREFS };
  }
  const scope: WallpaperScope =
    raw.scope === 'both' || raw.scope === 'tg' || raw.scope === 'off'
      ? raw.scope
      : DEFAULT_WALLPAPER_PREFS.scope;

  const sourceKind: WallpaperSourceKind =
    raw.sourceKind === 'none' ||
    raw.sourceKind === 'preset' ||
    raw.sourceKind === 'custom'
      ? raw.sourceKind
      : DEFAULT_WALLPAPER_PREFS.sourceKind;

  const validPreset = BUILTIN_WALLPAPER_PRESETS.some((p) => p.id === raw.presetId)
    ? String(raw.presetId)
    : BUILTIN_WALLPAPER_PRESETS[0].id;

  const customId = typeof raw.customId === 'string' ? raw.customId.trim() : '';

  return {
    scope,
    sourceKind: sourceKind === 'custom' && !customId ? 'none' : sourceKind,
    presetId: validPreset,
    customId,
    blurPx: clampInt(raw.blurPx, WALLPAPER_BLUR_MIN, WALLPAPER_BLUR_MAX, WALLPAPER_BLUR_DEFAULT),
    dimPct: clampInt(raw.dimPct, WALLPAPER_DIM_MIN, WALLPAPER_DIM_MAX, WALLPAPER_DIM_DEFAULT),
    translucencyPct: clampInt(
      raw.translucencyPct,
      WALLPAPER_TRANSLUCENCY_MIN,
      WALLPAPER_TRANSLUCENCY_MAX,
      WALLPAPER_TRANSLUCENCY_DEFAULT
    ),
  };
}

export function isWallpaperActive(prefs: WallpaperPrefs): boolean {
  if (prefs.scope === 'off' || prefs.sourceKind === 'none') {
    return false;
  }
  if (prefs.sourceKind === 'custom' && !prefs.customId) {
    return false;
  }
  return true;
}

export function resolveBuiltinPreset(presetId: string): BuiltinWallpaperPreset {
  return (
    BUILTIN_WALLPAPER_PRESETS.find((p) => p.id === presetId) ||
    BUILTIN_WALLPAPER_PRESETS[0]
  );
}

/**
 * 根据面板透底度（0% ~ 40%，默认 16% 微透）计算各层级面板与阅读区的精细不透明度：
 * - 0%（实底）：侧栏/列表/阅读区均为 1.0 完全不透明，仅背景画布或 /tg 对话流舞台露壁纸；
 * - 16%（微透默认）：/tg 左栏、中栏顶栏与右栏约 0.60~0.66 连贯通透，经典三栏侧栏/中栏约 0.70~0.72，阅读面板与气泡约 0.76~0.81 兼顾透色与锐利阅读；
 * - 40%（高透上限）：全工作台呈现清透水晶玻璃态，同时保留阅读面板高于侧栏的对比度梯度。
 */
export function computeWallpaperOpacityTokens(
  translucencyPct: number
): WallpaperOpacityTokens {
  const t =
    clampInt(
      translucencyPct,
      WALLPAPER_TRANSLUCENCY_MIN,
      WALLPAPER_TRANSLUCENCY_MAX,
      WALLPAPER_TRANSLUCENCY_DEFAULT
    ) / 100;

  const round3 = (n: number) => Math.round(Math.min(1, Math.max(0.15, n)) * 1000) / 1000;

  if (t <= 0) {
    return {
      panelLight: 1,
      panelDark: 1,
      tgSidebarLight: 1,
      tgSidebarDark: 1,
      rowLight: 1,
      rowDark: 1,
      pinnedRowLight: 1,
      pinnedRowDark: 1,
      readingLight: 1,
      readingDark: 1,
      chromeLight: 0.95,
      chromeDark: 0.95,
      inspectorLight: 0.96,
      inspectorDark: 0.96,
      bubbleInLight: 0.96,
      bubbleInDark: 0.96,
      bubbleOutLight: 0.96,
      bubbleOutDark: 0.96,
    };
  }

  return {
    // 经典三岛左栏与中栏（默认 16% -> ~0.716 / ~0.696，直观呈现微透壁纸色温）
    panelLight: round3(Math.max(0.38, 0.9 - t * 1.15)),
    panelDark: round3(Math.max(0.36, 0.88 - t * 1.15)),
    // TeleMail (/tg) 左栏紧贴视口三边无裸露缝隙参照，保持 ~0.62 / ~0.60 通透磨砂
    tgSidebarLight: round3(Math.max(0.24, 0.86 - t * 1.5)),
    tgSidebarDark: round3(Math.max(0.24, 0.84 - t * 1.5)),
    // 会话行叠加在已半透明的侧栏之上，因此自身透度更高以防双重叠加变实色
    rowLight: round3(Math.max(0.22, 0.72 - t * 1.15)),
    rowDark: round3(Math.max(0.22, 0.72 - t * 1.15)),
    pinnedRowLight: round3(Math.max(0.42, 0.84 - t * 0.9)),
    pinnedRowDark: round3(Math.max(0.42, 0.84 - t * 0.9)),
    // 经典三岛右栏阅读面板（非原信 iframe）保持略高于左/中栏的微透梯度（默认 16% -> ~0.778 / ~0.758），兼顾通透与长文可读性
    readingLight: round3(Math.max(0.48, 0.93 - t * 0.95)),
    readingDark: round3(Math.max(0.46, 0.91 - t * 0.95)),
    // /tg 中栏顶栏、附属顶栏条与底部回复浮岛：与左栏顶栏保持同源微透色温（默认 16% -> ~0.636 / ~0.616），消除左右顶栏实黑断层
    chromeLight: round3(Math.max(0.28, 0.86 - t * 1.4)),
    chromeDark: round3(Math.max(0.28, 0.84 - t * 1.4)),
    // /tg 右栏联系人/Bot详情悬浮抽屉（默认 16% -> ~0.664 / ~0.644）
    inspectorLight: round3(Math.max(0.32, 0.88 - t * 1.35)),
    inspectorDark: round3(Math.max(0.32, 0.86 - t * 1.35)),
    // 对话气泡与流内引导卡片：告别 0.91 死灰铁板，呈现温润呼吸感微透（默认 16% -> ~0.788 / ~0.758）
    bubbleInLight: round3(Math.max(0.48, 0.94 - t * 0.95)),
    bubbleInDark: round3(Math.max(0.46, 0.91 - t * 0.95)),
    bubbleOutLight: round3(Math.max(0.52, 0.95 - t * 0.85)),
    bubbleOutDark: round3(Math.max(0.5, 0.92 - t * 0.85)),
  };
}

/**
 * 计算日间 / 夜间自适应护眼遮罩 Alpha（0 ~ 0.88）
 */
export function computeWallpaperScrimAlpha(
  dimPct: number,
  isDark: boolean
): number {
  const d =
    clampInt(dimPct, WALLPAPER_DIM_MIN, WALLPAPER_DIM_MAX, WALLPAPER_DIM_DEFAULT) /
    100;
  // 夜间模式自动适当加深底幕防亮图刺眼，同时保留用户调至 0% 时的原画自由
  const raw = isDark ? (d === 0 ? 0 : Math.min(0.88, d * 0.92 + 0.14)) : Math.min(0.85, d * 0.95);
  return Math.round(raw * 1000) / 1000;
}

/**
 * 在「纯净无图 -> 已上传的自定义壁纸 -> 内置精选壁纸」之间顺序循环切换（供 ⌘K 命令面板一键换图）
 */
export function cycleWallpaperSelection(
  current: WallpaperPrefs,
  customItems: Pick<CustomWallpaperItem, 'id'>[]
): WallpaperPrefs {
  type Candidate =
    | { kind: 'none' }
    | { kind: 'custom'; id: string }
    | { kind: 'preset'; id: string };

  const ring: Candidate[] = [
    ...customItems.map((c) => ({ kind: 'custom' as const, id: c.id })),
    ...BUILTIN_WALLPAPER_PRESETS.map((p) => ({ kind: 'preset' as const, id: p.id })),
    { kind: 'none' },
  ];

  const activeScope: WallpaperScope =
    current.scope === 'off' ? 'both' : current.scope;

  let curIdx = -1;
  if (current.scope === 'off' || current.sourceKind === 'none') {
    curIdx = ring.findIndex((c) => c.kind === 'none');
  } else if (current.sourceKind === 'custom') {
    curIdx = ring.findIndex(
      (c) => c.kind === 'custom' && c.id === current.customId
    );
  } else if (current.sourceKind === 'preset') {
    curIdx = ring.findIndex(
      (c) => c.kind === 'preset' && c.id === current.presetId
    );
  }

  const next = ring[(curIdx + 1) % ring.length];
  if (next.kind === 'none') {
    return normalizeWallpaperPrefs({
      ...current,
      sourceKind: 'none',
    });
  }
  if (next.kind === 'custom') {
    return normalizeWallpaperPrefs({
      ...current,
      scope: activeScope,
      sourceKind: 'custom',
      customId: next.id,
    });
  }
  return normalizeWallpaperPrefs({
    ...current,
    scope: activeScope,
    sourceKind: 'preset',
    presetId: next.id,
  });
}

export function readWallpaperPrefs(): WallpaperPrefs {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_WALLPAPER_PREFS };
    }
    const raw = localStorage.getItem(WALLPAPER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WALLPAPER_PREFS };
    return normalizeWallpaperPrefs(JSON.parse(raw) as Partial<WallpaperPrefs>);
  } catch {
    return { ...DEFAULT_WALLPAPER_PREFS };
  }
}

export function writeWallpaperPrefs(
  patch: Partial<WallpaperPrefs>
): WallpaperPrefs {
  const cur = readWallpaperPrefs();
  const next = normalizeWallpaperPrefs({ ...cur, ...patch });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WALLPAPER_STORAGE_KEY, JSON.stringify(next));
      if (next.sourceKind !== 'custom') {
        localStorage.removeItem(WALLPAPER_THUMB_CACHE_KEY);
      }
    }
  } catch {
    // ignore storage quota errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(WALLPAPER_CHANGE_EVENT, { detail: next })
    );
  }
  return next;
}

const SAFE_LOCAL_WALLPAPER_URL_RE =
  /^(?:blob:|data:image\/(?:png|jpeg|jpg|webp|gif|avif|svg\+xml)[;,])/i;

export function isSafeLocalWallpaperUrl(raw: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  return SAFE_LOCAL_WALLPAPER_URL_RE.test(trimmed);
}

export function readCachedActiveThumb(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const raw = localStorage.getItem(WALLPAPER_THUMB_CACHE_KEY) || '';
    return isSafeLocalWallpaperUrl(raw) ? raw : '';
  } catch {
    return '';
  }
}

export function writeCachedActiveThumb(thumbDataUrl: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!thumbDataUrl || !isSafeLocalWallpaperUrl(thumbDataUrl)) {
      localStorage.removeItem(WALLPAPER_THUMB_CACHE_KEY);
    } else {
      localStorage.setItem(WALLPAPER_THUMB_CACHE_KEY, thumbDataUrl);
    }
  } catch {
    // ignore
  }
}

// ---------------- IndexedDB 纯本地壁纸图库 ----------------

const IDB_NAME = 'mh_wallpapers_db';
const IDB_VERSION = 1;
const IDB_STORE = 'custom_wallpapers';

function openWallpaperDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function listCustomWallpapers(): Promise<CustomWallpaperItem[]> {
  try {
    const db = await openWallpaperDB();
    return await new Promise<CustomWallpaperItem[]>((resolve, reject) => {
      let closed = false;
      const closeDB = () => {
        if (!closed) {
          closed = true;
          db.close();
        }
      };
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result)
          ? (req.result as CustomWallpaperItem[])
          : [];
        items.sort((a, b) => b.createdAt - a.createdAt);
        resolve(items);
      };
      req.onerror = () => {
        closeDB();
        reject(req.error);
      };
      tx.oncomplete = closeDB;
      tx.onerror = () => {
        closeDB();
        reject(tx.error);
      };
      tx.onabort = () => {
        closeDB();
        reject(tx.error || new Error('IndexedDB transaction aborted'));
      };
    });
  } catch {
    return [];
  }
}

export async function getCustomWallpaperById(
  id: string
): Promise<CustomWallpaperItem | null> {
  if (!id) return null;
  try {
    const db = await openWallpaperDB();
    return await new Promise<CustomWallpaperItem | null>((resolve, reject) => {
      let closed = false;
      const closeDB = () => {
        if (!closed) {
          closed = true;
          db.close();
        }
      };
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as CustomWallpaperItem) || null);
      req.onerror = () => {
        closeDB();
        reject(req.error);
      };
      tx.oncomplete = closeDB;
      tx.onerror = () => {
        closeDB();
        reject(tx.error);
      };
      tx.onabort = () => {
        closeDB();
        reject(tx.error || new Error('IndexedDB transaction aborted'));
      };
    });
  } catch {
    return null;
  }
}

export async function deleteCustomWallpaperById(id: string): Promise<void> {
  if (!id) return;
  const db = await openWallpaperDB();
  await new Promise<void>((resolve, reject) => {
    let closed = false;
    const closeDB = () => {
      if (!closed) {
        closed = true;
        db.close();
      }
    };
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => {
      closeDB();
      resolve();
    };
    tx.onerror = () => {
      closeDB();
      reject(tx.error);
    };
    tx.onabort = () => {
      closeDB();
      reject(tx.error || new Error('IndexedDB transaction aborted'));
    };
  });
}

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法解码该图片格式 / Unsupported image file'));
    };
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Canvas encode failed'));
      },
      mimeType,
      quality
    );
  });
}

/**
 * 导入本地图片文件为自定义壁纸：
 * - 支持 JPG / PNG / WebP / GIF / AVIF / SVG（最高 25MB）；
 * - GIF 与 SVG 保留原始字节支持动态壁纸与矢量无损渲染；
 * - 超大静态位图自动等比收敛至长边 <= 2560px，兼顾 Retina 高清锐度与极低内存占用；
 * - 自动维护最近 MAX_CUSTOM_WALLPAPERS (6) 张历史图库。
 */
export async function saveCustomWallpaperFile(
  file: File
): Promise<CustomWallpaperItem> {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('请选择有效的图片文件（JPG / PNG / WebP / GIF / SVG）');
  }
  if (file.size > MAX_WALLPAPER_FILE_BYTES) {
    throw new Error('图片体积超过 25MB 上限，请选择更轻量的壁纸图片');
  }

  const img = await loadImageElement(file);
  const srcW = Math.max(1, img.naturalWidth || img.width || 1600);
  const srcH = Math.max(1, img.naturalHeight || img.height || 1000);

  // 生成轻量缩略图（用于设置面板卡片与首帧防闪白过渡）
  const thumbMax = 180;
  const thumbScale = Math.min(1, thumbMax / Math.max(srcW, srcH));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = Math.max(1, Math.round(srcW * thumbScale));
  thumbCanvas.height = Math.max(1, Math.round(srcH * thumbScale));
  const thumbCtx = thumbCanvas.getContext('2d');
  if (thumbCtx) {
    thumbCtx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);
  }
  const thumbDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.76);

  const isAnimatedGif = file.type === 'image/gif';
  const isSvg = file.type === 'image/svg+xml';
  const maxMainEdge = 2560;
  let storedBlob: Blob = file;
  let finalW = srcW;
  let finalH = srcH;

  if (
    !isAnimatedGif &&
    (isSvg ||
      srcW > maxMainEdge ||
      srcH > maxMainEdge ||
      file.size > 4.5 * 1024 * 1024)
  ) {
    const mainScale = Math.min(1, maxMainEdge / Math.max(srcW, srcH));
    finalW = Math.max(1, Math.round(srcW * mainScale));
    finalH = Math.max(1, Math.round(srcH * mainScale));
    const mainCanvas = document.createElement('canvas');
    mainCanvas.width = finalW;
    mainCanvas.height = finalH;
    const mainCtx = mainCanvas.getContext('2d');
    if (mainCtx) {
      mainCtx.imageSmoothingEnabled = true;
      mainCtx.imageSmoothingQuality = 'high';
      mainCtx.drawImage(img, 0, 0, finalW, finalH);
      try {
        storedBlob = await canvasToBlob(mainCanvas, 'image/webp', 0.88);
      } catch {
        storedBlob = await canvasToBlob(
          mainCanvas,
          isSvg ? 'image/png' : 'image/jpeg',
          0.88
        );
      }
    }
  }

  const item: CustomWallpaperItem = {
    id: `wp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: (file.name || 'Custom Wallpaper').replace(/\.[^.]+$/, '').slice(0, 36) || '自定义壁纸',
    mimeType: storedBlob.type || file.type,
    width: finalW,
    height: finalH,
    createdAt: Date.now(),
    thumbDataUrl,
    blob: storedBlob,
  };

  const existing = await listCustomWallpapers();
  const db = await openWallpaperDB();
  await new Promise<void>((resolve, reject) => {
    let closed = false;
    const closeDB = () => {
      if (!closed) {
        closed = true;
        db.close();
      }
    };
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put(item);

    // 超出 6 张上限时清理最旧的历史壁纸
    if (existing.length >= MAX_CUSTOM_WALLPAPERS) {
      const toPrune = existing.slice(MAX_CUSTOM_WALLPAPERS - 1);
      for (const old of toPrune) {
        store.delete(old.id);
      }
    }

    tx.oncomplete = () => {
      closeDB();
      resolve();
    };
    tx.onerror = () => {
      closeDB();
      reject(tx.error || new Error('保存壁纸到本地数据库失败 / Failed to save wallpaper'));
    };
    tx.onabort = () => {
      closeDB();
      reject(
        tx.error ||
          new Error('本地存储空间不足，保存壁纸已中止 / Storage quota exceeded')
      );
    };
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mh:wallpaper-library-change'));
  }

  return item;
}
