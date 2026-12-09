import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILTIN_WALLPAPER_PRESETS,
  DEFAULT_WALLPAPER_PREFS,
  WALLPAPER_TRANSLUCENCY_DEFAULT,
  computeWallpaperOpacityTokens,
  computeWallpaperScrimAlpha,
  cycleWallpaperSelection,
  isSafeLocalWallpaperUrl,
  isWallpaperActive,
  normalizeWallpaperPrefs,
} from '../src/utils/wallpaperPrefs.ts';

test('normalizeWallpaperPrefs clamps out-of-range sliders and validates custom fallback', () => {
  const norm = normalizeWallpaperPrefs({
    scope: 'both',
    sourceKind: 'custom',
    customId: '', // 空 customId 应自动安全回退为 none
    blurPx: 99,
    dimPct: -12,
    translucencyPct: 85,
  });

  assert.equal(norm.sourceKind, 'none');
  assert.equal(norm.blurPx, 24);
  assert.equal(norm.dimPct, 0);
  assert.equal(norm.translucencyPct, 40);
  assert.equal(isWallpaperActive(norm), false);
});

test('default translucency provides subtle micro-translucent hierarchy (panel < reading)', () => {
  assert.equal(WALLPAPER_TRANSLUCENCY_DEFAULT, 16);
  const subtle = computeWallpaperOpacityTokens(WALLPAPER_TRANSLUCENCY_DEFAULT);
  // 经典三岛左/中栏约 0.72 微透，/tg 左栏、中栏顶栏与右栏约 0.60~0.67 同源通透，阅读面板约 0.78 兼顾通透与护眼可读性
  assert.ok(subtle.panelLight >= 0.68 && subtle.panelLight <= 0.75);
  assert.equal(subtle.tgSidebarLight, 0.62);
  assert.ok(
    subtle.chromeDark >= 0.58 && subtle.chromeDark <= 0.66,
    'stream topbar chrome should align closely with tg sidebar translucency'
  );
  assert.ok(
    subtle.inspectorDark >= 0.60 && subtle.inspectorDark <= 0.68,
    'right inspector drawer should remain micro-translucent'
  );
  assert.ok(
    subtle.readingLight > subtle.panelLight,
    'reading surface should remain less transparent than sidebar for text legibility'
  );
  assert.ok(subtle.readingLight >= 0.74 && subtle.readingLight <= 0.82);

  const solid = computeWallpaperOpacityTokens(0);
  assert.equal(solid.panelLight, 1);
  assert.equal(solid.tgSidebarLight, 1);
  assert.equal(solid.readingLight, 1);
  assert.ok(solid.chromeDark >= 0.94);
  assert.ok(solid.inspectorDark >= 0.95);
});

test('computeWallpaperScrimAlpha adapts smoothly between light and dark themes', () => {
  const lightAlpha = computeWallpaperScrimAlpha(20, false);
  const darkAlpha = computeWallpaperScrimAlpha(20, true);
  assert.ok(lightAlpha > 0.15 && lightAlpha < 0.25);
  assert.ok(
    darkAlpha > lightAlpha,
    'dark mode scrim should be slightly deeper to prevent bright wallpaper glare'
  );
  assert.equal(computeWallpaperScrimAlpha(0, false), 0);
  assert.equal(computeWallpaperScrimAlpha(0, true), 0);
});

test('cycleWallpaperSelection loops through custom items, builtin presets, and none', () => {
  const customs = [{ id: 'wp_custom_1' }];
  let state = { ...DEFAULT_WALLPAPER_PREFS };

  // 从默认 none 出发，第一步应切入已上传的自定义壁纸并保持开启
  state = cycleWallpaperSelection(state, customs);
  assert.equal(state.sourceKind, 'custom');
  assert.equal(state.customId, 'wp_custom_1');
  assert.equal(isWallpaperActive(state), true);

  // 下一步进入第一款内置精选壁纸
  state = cycleWallpaperSelection(state, customs);
  assert.equal(state.sourceKind, 'preset');
  assert.equal(state.presetId, BUILTIN_WALLPAPER_PRESETS[0].id);

  // 遍历完所有内置预设后回到纯净无图 none
  for (let i = 1; i < BUILTIN_WALLPAPER_PRESETS.length; i++) {
    state = cycleWallpaperSelection(state, customs);
    assert.equal(state.sourceKind, 'preset');
    assert.equal(state.presetId, BUILTIN_WALLPAPER_PRESETS[i].id);
  }
  state = cycleWallpaperSelection(state, customs);
  assert.equal(state.sourceKind, 'none');
  assert.equal(isWallpaperActive(state), false);
});

test('isSafeLocalWallpaperUrl allows local blob/data images and rejects remote or script URLs', () => {
  assert.equal(isSafeLocalWallpaperUrl('blob:http://127.0.0.1:18888/abc-123'), true);
  assert.equal(isSafeLocalWallpaperUrl('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(isSafeLocalWallpaperUrl('data:image/svg+xml;utf8,<svg/>'), true);
  assert.equal(isSafeLocalWallpaperUrl('https://evil.example/track.png'), false);
  assert.equal(isSafeLocalWallpaperUrl('javascript:alert(1)'), false);
  assert.equal(isSafeLocalWallpaperUrl('data:text/html;base64,PHNjcmlwdD4='), false);
  assert.equal(isSafeLocalWallpaperUrl(''), false);
});
