import React from 'react';
import { useWallpaper } from '../hooks/useWallpaper';
import type { ResolvedTheme } from '../theme';
import {
  computeWallpaperScrimAlpha,
  isSafeLocalWallpaperUrl,
} from '../utils/wallpaperPrefs';

export interface WallpaperStageProps {
  /**
   * 挂载位置：
   * - 'classic': 经典三岛工作台 (/) 根容器底层（仅在 scope === 'both' 时激活）
   * - 'tg-root': TeleMail (/tg) 全屏根容器底层（仅在 scope === 'both' 时激活，使左侧会话栏与右侧对话舞台共享连贯壁纸）
   * - 'tg-chat': TeleMail (/tg) 右侧对话主舞台底层（仅在 scope === 'tg' 局部模式时激活，左栏保持纯色）
   */
  target: 'classic' | 'tg-root' | 'tg-chat';
  resolvedTheme: ResolvedTheme;
}

export const WallpaperStage: React.FC<WallpaperStageProps> = ({
  target,
  resolvedTheme,
}) => {
  const { prefs, active, resolvedImageUrl } = useWallpaper();

  if (!active || !resolvedImageUrl || !isSafeLocalWallpaperUrl(resolvedImageUrl)) {
    return null;
  }

  const shouldRender =
    target === 'classic'
      ? prefs.scope === 'both'
      : target === 'tg-root'
      ? prefs.scope === 'both' || prefs.scope === 'tg'
      : false;

  if (!shouldRender) {
    return null;
  }

  const isDark = resolvedTheme === 'dark';
  const scrimAlpha = computeWallpaperScrimAlpha(prefs.dimPct, isDark);
  // 静态光学模糊直接施加在独立底层图像上，配合微幅放大彻底消除高斯模糊边缘漏白，
  // 从而无需在滚动列表行与沙箱 iframe 容器上叠加实时 backdrop-filter（规避 macOS WKWebView 瓦片残影与闪黑）
  const blurPx = prefs.blurPx;
  const edgeScale = blurPx > 0 ? +(1 + Math.min(0.14, blurPx * 0.0055)).toFixed(4) : 1;

  return (
    <div
      aria-hidden="true"
      data-mh-wallpaper-stage={target}
      className="pointer-events-none select-none absolute inset-0 z-0 overflow-hidden"
    >
      <div
        style={{
          backgroundImage: `url(${JSON.stringify(resolvedImageUrl)})`,
          filter: blurPx > 0 ? `blur(${blurPx}px)` : undefined,
          transform: edgeScale > 1 ? `scale(${edgeScale})` : undefined,
        }}
        className="absolute inset-0 bg-cover bg-center bg-no-repeat will-change-transform"
      />
      {scrimAlpha > 0 && (
        <div
          style={{
            backgroundColor: isDark
              ? `rgba(14, 15, 19, ${scrimAlpha})`
              : `rgba(255, 255, 255, ${scrimAlpha})`,
          }}
          className="absolute inset-0 transition-colors duration-200"
        />
      )}
    </div>
  );
};
