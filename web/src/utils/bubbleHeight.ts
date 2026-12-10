/**
 * TeleMail (/tg) 消息气泡 / 邮件卡片最大折叠高度配置与联动推导工具。
 * 默认值 540px 与历史版本保持完全一致，确保存量用户零突变。
 */

export const BUBBLE_MAX_HEIGHT_MIN = 220;
export const BUBBLE_MAX_HEIGHT_MAX = 1200;
export const BUBBLE_MAX_HEIGHT_DEFAULT = 540;
export const BUBBLE_MAX_HEIGHT_STEP = 20;

export type BubbleMaxHeightPresetKey = 'compact' | 'standard' | 'large';

export interface BubbleMaxHeightPreset {
  key: BubbleMaxHeightPresetKey;
  height: number;
}

export const BUBBLE_MAX_HEIGHT_PRESETS: readonly BubbleMaxHeightPreset[] = [
  { key: 'compact', height: 320 },
  { key: 'standard', height: BUBBLE_MAX_HEIGHT_DEFAULT },
  { key: 'large', height: 840 },
] as const;

export interface BubbleCollapseMetrics {
  /** 折叠态最大可视高度（px） */
  maxHeight: number;
  /** 触发折叠的高度阈值（px，留出滞回缓冲避免仅超出 1~2 行就被裁切） */
  triggerHeight: number;
  /** 纯文本折叠态估算字符触发阈值（兜底与无 DOM 测量环境使用） */
  plainCharTrigger: number;
  /** 纯文本折叠态安全渲染字符上限（防止超长纯文本未展开时全量挂载 DOM） */
  plainSafeCharCap: number;
  /** 纯文本折叠态估算行数触发阈值 */
  plainLineTrigger: number;
  /** 纯文本折叠态安全渲染行数上限 */
  plainSafeLineCap: number;
}

/**
 * 归一化用户自定义的消息气泡最大高度（px），
 * 非法或缺失输入回退默认值 540px，合法数值取整并限制在 [220, 1200] 安全区间。
 */
export function normalizeBubbleMaxHeight(raw: unknown): number {
  if (raw === null || raw === undefined) {
    return BUBBLE_MAX_HEIGHT_DEFAULT;
  }
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
      ? Number(raw.trim())
      : NaN;
  if (!Number.isFinite(num)) {
    return BUBBLE_MAX_HEIGHT_DEFAULT;
  }
  const rounded = Math.round(num);
  if (rounded < BUBBLE_MAX_HEIGHT_MIN) {
    return BUBBLE_MAX_HEIGHT_MIN;
  }
  if (rounded > BUBBLE_MAX_HEIGHT_MAX) {
    return BUBBLE_MAX_HEIGHT_MAX;
  }
  return rounded;
}

/**
 * 判断当前高度是否命中内置快捷预设档位，否则归为自定义数值。
 */
export function resolveBubbleMaxHeightPresetKey(
  height: number
): BubbleMaxHeightPresetKey | 'custom' {
  const normalized = normalizeBubbleMaxHeight(height);
  const hit = BUBBLE_MAX_HEIGHT_PRESETS.find((p) => p.height === normalized);
  return hit ? hit.key : 'custom';
}

/**
 * 供 ⌘K 命令面板快速循环切换气泡最大高度预设（小 320px -> 中 540px -> 大 840px）。
 */
export function cycleBubbleMaxHeightPreset(currentHeight: number): number {
  const h = normalizeBubbleMaxHeight(currentHeight);
  if (h < 430) return BUBBLE_MAX_HEIGHT_DEFAULT;
  if (h < 690) return 840;
  return 320;
}

/**
 * 根据用户自定义气泡最大高度与展示形态（消息气泡 / 邮件卡片）联动计算折叠阈值。
 * - 气泡默认 540px -> maxHeight 540, triggerHeight 680（与历史常量完全一致）
 * - 卡片默认 540px -> maxHeight 640, triggerHeight 800（与历史常量完全一致）
 */
export function computeBubbleCollapseMetrics(
  rawHeight: number,
  variant: 'bubble' | 'card' = 'bubble'
): BubbleCollapseMetrics {
  const baseHeight = normalizeBubbleMaxHeight(rawHeight);
  const maxHeight = variant === 'card' ? baseHeight + 100 : baseHeight;
  const hysteresis =
    variant === 'card'
      ? Math.min(200, Math.max(80, Math.round(maxHeight * 0.25)))
      : Math.min(180, Math.max(60, Math.round(maxHeight * 0.26)));
  const triggerHeight = maxHeight + hysteresis;

  // 纯文本 15px / leading 1.6 约 24px/行；给出估算触发阈值与宽松 DOM 渲染上限
  const visibleLines = Math.max(8, Math.round(maxHeight / 24));
  const plainLineTrigger = Math.max(10, Math.round(triggerHeight / 24));
  const plainSafeLineCap = Math.max(visibleLines + 16, plainLineTrigger + 12);
  const plainCharTrigger = Math.max(420, Math.round((triggerHeight / 680) * 1150));
  const plainSafeCharCap = Math.max(1200, Math.round((maxHeight / 24) * 110));

  return {
    maxHeight,
    triggerHeight,
    plainCharTrigger,
    plainSafeCharCap,
    plainLineTrigger,
    plainSafeLineCap,
  };
}
