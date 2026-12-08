import {
  ORIG_PAPER_BASE_FONT_PX,
  RICH_BODY_BASE_FONT_PX,
  clampOversizedHorizontalPadding,
  computeBoostedRichFontSizePx,
  isFinePrintOrCodeContext,
  isMultiColumnRowMetrics,
  shouldRelaxTightLineHeight,
} from '../src/tg/mailTypography.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 基准字号与偏小内联字号可读性托底测试
assert(RICH_BODY_BASE_FONT_PX === 15, '智能富文本默认基准字号应为 15px');
assert(ORIG_PAPER_BASE_FONT_PX === 14, '原信纸张默认基准字号应保持 14px');

assert(
  computeBoostedRichFontSizePx(13) === 15 &&
    computeBoostedRichFontSizePx(13.5) === 15 &&
    computeBoostedRichFontSizePx(14) === 15,
  '13px~14.9px 硬编码偏小主正文应统一提升至 15px'
);
assert(
  computeBoostedRichFontSizePx(12) === 13.5 &&
    computeBoostedRichFontSizePx(12.5) === 13.5,
  '12px~12.9px 次级说明正文应温和提升至 13.5px 保留主次层次'
);
assert(
  computeBoostedRichFontSizePx(11) === null &&
    computeBoostedRichFontSizePx(10) === null,
  '小于 12px 的版权/退订极小注释应原样保留不放大'
);
assert(
  computeBoostedRichFontSizePx(15) === null &&
    computeBoostedRichFontSizePx(18) === null &&
    computeBoostedRichFontSizePx(24) === null,
  '已达 15px 及以上的正文与标题应原样保留'
);

// 2. 页脚、免责声明与代码上下文保护测试
assert(isFinePrintOrCodeContext('small'), '<small> 标签应跳过字号放大');
assert(isFinePrintOrCodeContext('PRE'), '<pre> 代码块应跳过字号放大');
assert(
  isFinePrintOrCodeContext('div', 'email-footer unsubscribe-links'),
  '含 footer/unsubscribe 类名的容器应保留页脚小字层次'
);
assert(
  isFinePrintOrCodeContext('td', '', 'legal-disclaimer'),
  '含 disclaimer ID 的节点应跳过字号放大'
);
assert(
  !isFinePrintOrCodeContext('p', 'mail-paragraph', 'main-content'),
  '普通正文段落不应被误判为 fine-print'
);

// 3. 紧凑固定行高自适应放宽测试
assert(
  shouldRelaxTightLineHeight(18, 15) === true &&
    shouldRelaxTightLineHeight(20, 15) === true,
  '字号提升至 15px 后，原 18~20px 过紧像素行高应自动放宽'
);
assert(
  shouldRelaxTightLineHeight(24, 15) === false &&
    shouldRelaxTightLineHeight(NaN, 15) === false,
  '24px 舒展行高或 normal 行高不应被覆盖'
);

// 4. 单列定宽信函 vs 多列宽版海报/报表判定测试
assert(
  isMultiColumnRowMetrics([
    { hasReadableText: true, hasMeaningfulMedia: false, widthPx: 600 },
  ]) === false,
  '单列 600px 定宽信函（如 Privatemode）应允许流式折行免除 zoom 缩字'
);

assert(
  isMultiColumnRowMetrics([
    { hasReadableText: false, hasMeaningfulMedia: false, widthPx: 24 },
    { hasReadableText: true, hasMeaningfulMedia: false, widthPx: 552 },
    { hasReadableText: false, hasMeaningfulMedia: false, widthPx: 24 },
  ]) === false,
  '传统左右空留白垫片 td + 中间单列正文的居中邮件应识别为单列并允许流式折行'
);

assert(
  isMultiColumnRowMetrics([
    { hasReadableText: false, hasMeaningfulMedia: true, widthPx: 44 },
    { hasReadableText: true, hasMeaningfulMedia: false, widthPx: 556 },
  ]) === false,
  '左窄头像/图标列 (<=110px) + 右主正文列的通知邮件应允许流式折行'
);

assert(
  isMultiColumnRowMetrics([
    { hasReadableText: true, hasMeaningfulMedia: true, widthPx: 280 },
    { hasReadableText: true, hasMeaningfulMedia: true, widthPx: 280 },
  ]) === true,
  '双栏宽图文卡片（两列均 >110px）应识别为多列布局以保留 zoom 等比微缩'
);

assert(
  isMultiColumnRowMetrics([
    { hasReadableText: true, hasMeaningfulMedia: false, widthPx: 220 },
    { hasReadableText: true, hasMeaningfulMedia: false, widthPx: 90 },
    { hasReadableText: true, hasMeaningfulMedia: false, widthPx: 90 },
  ]) === true,
  '三列及以上账单明细数据表应识别为多列布局以保留 zoom 等比微缩'
);

// 5. 超大水平内边距收敛测试
assert(
  clampOversizedHorizontalPadding(56, 460) === 20,
  '窄气泡下桌面模板 56px 超大左右内边距应收敛至 20px'
);
assert(
  clampOversizedHorizontalPadding(16, 460) === null,
  '常规 16px 水平内边距应原样保留'
);

console.log('mailTypography unit tests passed');
