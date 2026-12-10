import React, { useEffect, useRef, useState } from 'react';
import { Film, Play } from 'lucide-react';
import {
  buildVideoPosterSrc,
  formatMediaDuration,
} from '../utils/attachmentPreview';

export interface VideoThumbnailPreviewProps {
  src: string;
  variant: 'bubble' | 'detail' | 'inspector' | 'compose' | 'quote';
  /** 仅 bubble 多媒体网格时填满父容器高度 */
  fillContainer?: boolean;
  onReady?: () => void;
  onError?: () => void;
}

/**
 * 统一的轻量视频首帧缩略预览组件：
 * - 使用 `preload="metadata"` + `#t=0.001` 仅探测首帧与时长，不在消息流中自动播放或拖垮带宽；
 * - 首帧解码前展示克制胶片占位底板与播放徽章，解码失败或非法协议自动触发 `onError` 回退普通文件卡片；
 * - 卸载或切换源时显式暂停并清空 `src` 释放 WKWebView 硬件解码管线；
 * - 首帧就绪后叠加居中毛玻璃播放图标与右下角等宽时长角标。
 */
export const VideoThumbnailPreview: React.FC<VideoThumbnailPreviewProps> = ({
  src,
  variant,
  fillContainer = false,
  onReady,
  onError,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const readyFiredRef = useRef(false);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  onReadyRef.current = onReady;
  onErrorRef.current = onError;

  const [frameReady, setFrameReady] = useState(false);
  const [durationLabel, setDurationLabel] = useState('');

  const posterSrc = buildVideoPosterSrc(src);
  const isMini = variant === 'compose' || variant === 'quote';

  useEffect(() => {
    readyFiredRef.current = false;
    setFrameReady(false);
    setDurationLabel('');

    if (!posterSrc) {
      onErrorRef.current?.();
      return;
    }

    const el = videoRef.current;
    if (el && el.readyState >= 2) {
      const dur = formatMediaDuration(el.duration);
      if (dur) {
        setDurationLabel(dur);
      }
      setFrameReady(true);
      if (!readyFiredRef.current) {
        readyFiredRef.current = true;
        onReadyRef.current?.();
      }
    }

    return () => {
      if (el) {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          // 忽略卸载阶段媒体管线重置异常
        }
      }
    };
  }, [posterSrc]);

  const syncDuration = (el: HTMLVideoElement) => {
    const dur = formatMediaDuration(el.duration);
    if (dur) {
      setDurationLabel(dur);
    }
  };

  const handleMeta = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    syncDuration(e.currentTarget);
  };

  const handleLoadedData = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    syncDuration(e.currentTarget);
    setFrameReady(true);
    if (!readyFiredRef.current) {
      readyFiredRef.current = true;
      onReadyRef.current?.();
    }
  };

  const videoSizeCls =
    variant === 'bubble'
      ? fillContainer
        ? 'w-full h-full object-cover'
        : 'max-w-full max-h-[220px] min-w-[180px] min-h-[104px] w-auto h-auto object-contain'
      : 'w-full h-full object-cover';

  return (
    <div className="relative w-full h-full flex items-center justify-center bg-slate-900/92 dark:bg-black/75 overflow-hidden">
      {!frameReady && (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-slate-800/90 to-slate-950/95 pointer-events-none">
          {!isMini && <Film className="w-5 h-5 text-white/25" />}
        </div>
      )}

      {posterSrc && (
        <video
          key={posterSrc}
          ref={videoRef}
          src={posterSrc}
          muted
          playsInline
          preload="metadata"
          disablePictureInPicture
          tabIndex={-1}
          aria-hidden="true"
          onLoadedMetadata={handleMeta}
          onLoadedData={handleLoadedData}
          onCanPlay={handleLoadedData}
          onSeeked={handleLoadedData}
          onError={() => onErrorRef.current?.()}
          className={`block pointer-events-none transition-opacity duration-150 ${videoSizeCls} ${
            frameReady ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      {/* 居中半透明毛玻璃播放按钮 */}
      <span
        className={`pointer-events-none absolute inset-0 flex items-center justify-center ${
          frameReady ? 'bg-black/15 group-hover/attvid:bg-black/10' : ''
        } transition-colors duration-150`}
      >
        <span
          className={`rounded-full bg-slate-950/65 text-white border border-white/25 backdrop-blur-xs shadow-md flex items-center justify-center transition-colors duration-150 group-hover/attvid:bg-slate-950/80 group-hover/attvid:border-white/45 ${
            variant === 'quote'
              ? 'w-5 h-5'
              : variant === 'compose'
              ? 'w-6 h-6'
              : variant === 'inspector' || variant === 'detail'
              ? 'w-8 h-8'
              : 'w-10 h-10'
          }`}
        >
          <Play
            className={`fill-current translate-x-[0.5px] ${
              variant === 'quote'
                ? 'w-2.5 h-2.5'
                : variant === 'compose'
                ? 'w-3 h-3'
                : variant === 'inspector' || variant === 'detail'
                ? 'w-3.5 h-3.5'
                : 'w-4 h-4'
            }`}
          />
        </span>
      </span>

      {/* 右下角时长角标（quote 迷你 36px 不显示以免遮挡画面） */}
      {durationLabel && variant !== 'quote' && (
        <span
          className={`pointer-events-none absolute rounded bg-slate-950/75 text-white font-semibold leading-none tabular-nums backdrop-blur-xs ${
            variant === 'compose'
              ? 'bottom-0 right-0 px-1 py-[1.5px] rounded-tl-[5px] rounded-br-none text-[9px]'
              : 'bottom-1.5 right-1.5 px-1.5 py-0.5 text-[10px]'
          }`}
        >
          {durationLabel}
        </span>
      )}
    </div>
  );
};
