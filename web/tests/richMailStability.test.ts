import assert from 'node:assert/strict';
import {
  RICH_EAGER_IMAGE_COUNT,
  buildRichCollapseCacheKey,
  clearRichMailStabilityCachesForTest,
  getCachedRichCollapseState,
  getCachedRichImageDimensions,
  rememberRichCollapseState,
  rememberRichImageDimensions,
  resolveImageReservationAttrs,
  shouldForceRefitOnImageLoad,
  shouldUseEagerImageLoad,
} from '../src/utils/richMailStability.ts';

clearRichMailStabilityCachesForTest();

// 1. 图片自然尺寸缓存与 1x1 追踪像素过滤
{
  rememberRichImageDimensions('https://cdn.example.com/pixel.gif', 1, 1);
  assert.equal(
    getCachedRichImageDimensions('https://cdn.example.com/pixel.gif'),
    null
  );

  rememberRichImageDimensions(
    'https://email.claude.com/hero-decks.png',
    1200,
    640
  );
  assert.deepEqual(
    getCachedRichImageDimensions('https://email.claude.com/hero-decks.png'),
    { width: 1200, height: 640 }
  );
}

// 2. 首帧图片占位尺寸与纵横比推算（覆盖 2x Retina 仅写 width 场景，绝不拉伸变形）
{
  // HTML 已显式提供 width + height
  assert.deepEqual(
    resolveImageReservationAttrs({
      htmlWidth: '600',
      htmlHeight: '320',
      cached: null,
    }),
    {
      aspectRatio: '600 / 320',
      fallbackWidth: null,
      fallbackHeight: null,
    }
  );

  // 营销邮件常见：仅写 width="600"（无 height），缓存命中 2x Retina 原图 1200x640 -> 按比例补 height=320
  assert.deepEqual(
    resolveImageReservationAttrs({
      htmlWidth: '600',
      htmlHeight: null,
      cached: { width: 1200, height: 640 },
    }),
    {
      aspectRatio: '1200 / 640',
      fallbackWidth: null,
      fallbackHeight: 320,
    }
  );

  // 宽高均未写（如 style="width:100%"），命中缓存 -> 补齐完整占位宽高与纵横比
  assert.deepEqual(
    resolveImageReservationAttrs({
      htmlWidth: '100%',
      htmlHeight: null,
      cached: { width: 1200, height: 640 },
    }),
    {
      aspectRatio: '1200 / 640',
      fallbackWidth: 1200,
      fallbackHeight: 640,
    }
  );
}

// 3. 首屏关键图同步解码策略（前 6 张或已缓存尺寸均走 eager+sync，长尾图保持 lazy）
{
  assert.equal(shouldUseEagerImageLoad(0, false), true);
  assert.equal(shouldUseEagerImageLoad(RICH_EAGER_IMAGE_COUNT - 1, false), true);
  assert.equal(shouldUseEagerImageLoad(RICH_EAGER_IMAGE_COUNT, false), false);
  assert.equal(shouldUseEagerImageLoad(RICH_EAGER_IMAGE_COUNT + 4, true), true);
  assert.equal(shouldUseEagerImageLoad(0, false, false), false);
  assert.equal(shouldUseEagerImageLoad(0, true, false), false);
  assert.equal(
    shouldUseEagerImageLoad(RICH_EAGER_IMAGE_COUNT - 1, false, true),
    true
  );
}

// 4. 折叠态结果缓存：切回已访问折叠邮件首帧直接以折叠态启动，零先展开再坍缩双提交
{
  const key = buildRichCollapseCacheKey({
    messageId: 4096,
    variant: 'rich',
    resolvedTheme: 'dark',
    allowRemoteImages: true,
    htmlLength: 14280,
  });
  assert.ok(key.length > 0);
  assert.equal(getCachedRichCollapseState(key), undefined);
  rememberRichCollapseState(key, true);
  assert.equal(getCachedRichCollapseState(key), true);
}

// 5. 图片加载后 forceRefit 判定：无水平溢出时不拆装已有 zoom/reflow，避免小图标加载引发整卡抖动
{
  assert.equal(
    shouldForceRefitOnImageLoad({
      lastFittedAvailWidth: -1,
      contentScrollWidth: 500,
      isZoomed: false,
      hasReflowRestorers: false,
    }),
    true
  );
  assert.equal(
    shouldForceRefitOnImageLoad({
      lastFittedAvailWidth: 600,
      contentScrollWidth: 580,
      isZoomed: false,
      hasReflowRestorers: true,
    }),
    false
  );
  assert.equal(
    shouldForceRefitOnImageLoad({
      lastFittedAvailWidth: 520,
      contentScrollWidth: 640,
      isZoomed: false,
      hasReflowRestorers: false,
    }),
    true
  );
}

console.log('richMailStability tests passed');
