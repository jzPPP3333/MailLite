import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Paperclip,
  Trash2,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { formatTGBytes } from '../tg/tgUtils';
import { isVideoFile } from '../utils/clipboardFiles';
import {
  createFileObjectUrlPool,
  partitionOutgoingFiles,
} from '../utils/composeAttachments';
import { VideoThumbnailPreview } from './VideoThumbnailPreview';

export interface ComposeAttachmentStripProps {
  files: File[];
  variant: 'modal' | 'dock';
  onRemoveFile: (originalIndex: number) => void;
  /** 仅 modal 转发模式下的原信附件自动复用提示 */
  forwardedHint?: React.ReactNode;
}

/**
 * 写信弹窗（modal）与 TeleMail 快捷回复栏（dock）共享的待发附件展示条：
 * - 图片与视频附件直接显示清晰缩略图与紧凑角标，编辑正文时一眼可对照内容；
 * - 点击任意缩略图打开高清大图/视频预览灯箱（支持键盘左右切换与 Esc 独立关闭，不误关写信窗）；
 * - 非媒体附件或解码失败的媒体保持紧凑文件胶囊。
 */
export const ComposeAttachmentStrip: React.FC<ComposeAttachmentStripProps> = ({
  files,
  variant,
  onRemoveFile,
  forwardedHint,
}) => {
  const { tr } = useI18n();
  const poolRef = useRef<ReturnType<typeof createFileObjectUrlPool> | null>(
    null
  );
  if (!poolRef.current) {
    poolRef.current = createFileObjectUrlPool();
  }

  const [failedFiles, setFailedFiles] = useState<Set<File>>(() => new Set());
  const [urlMap, setUrlMap] = useState<Map<File, string>>(() => new Map());
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [previewVideoError, setPreviewVideoError] = useState(false);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  // 清理已移出列表的 failedFiles 引用，避免集合无限增长
  useEffect(() => {
    setFailedFiles((prev) => {
      if (prev.size === 0) return prev;
      const active = new Set(files);
      let changed = false;
      const next = new Set<File>();
      for (const f of prev) {
        if (active.has(f)) {
          next.add(f);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [files]);

  const { mediaItems, fileItems } = useMemo(
    () => partitionOutgoingFiles(files, failedFiles),
    [files, failedFiles]
  );

  const mediaFiles = useMemo(
    () => mediaItems.map((item) => item.file),
    [mediaItems]
  );

  // 绘制前增量同步图片/视频 Object URL，避免首帧空白与增删其它附件时的闪烁；StrictMode 重挂时也会自动重建
  useLayoutEffect(() => {
    const pool = poolRef.current;
    if (!pool) return;
    setUrlMap(pool.sync(mediaFiles));
  }, [mediaFiles]);

  // 组件真正卸载时释放全部 Object URL
  useEffect(() => {
    const pool = poolRef.current;
    return () => {
      pool?.dispose();
    };
  }, []);

  // 如果正在预览的媒体被移除或降级失败，自动收起灯箱
  const previewIndex = useMemo(() => {
    if (!previewFile) return -1;
    return mediaItems.findIndex((item) => item.file === previewFile);
  }, [mediaItems, previewFile]);

  useEffect(() => {
    if (previewFile && previewIndex === -1) {
      setPreviewFile(null);
    }
  }, [previewFile, previewIndex]);

  // 媒体预览灯箱快捷键：Esc 优先独立关闭灯箱（捕获阶段拦截，绝不联动关闭写信弹窗），←/→ 切项（避免与聚焦 <video> 快进冲突）
  useEffect(() => {
    if (previewIndex < 0) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setPreviewFile(null);
        return;
      }
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'VIDEO') return;
      if (mediaItems.length > 1 && ev.key === 'ArrowLeft') {
        ev.preventDefault();
        ev.stopPropagation();
        const prevIdx =
          (previewIndex - 1 + mediaItems.length) % mediaItems.length;
        setPreviewFile(mediaItems[prevIdx].file);
      } else if (mediaItems.length > 1 && ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        const nextIdx = (previewIndex + 1) % mediaItems.length;
        setPreviewFile(mediaItems[nextIdx].file);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [previewIndex, mediaItems]);

  const handleMediaError = (file: File) => {
    setFailedFiles((prev) => {
      if (prev.has(file)) return prev;
      const next = new Set(prev);
      next.add(file);
      return next;
    });
  };

  const isDock = variant === 'dock';
  const activePreviewItem =
    previewIndex >= 0 ? mediaItems[previewIndex] : null;
  const activePreviewUrl = activePreviewItem
    ? urlMap.get(activePreviewItem.file) || ''
    : '';
  const activePreviewKind = activePreviewItem?.kind ?? null;

  // 待发视频灯箱切项、关闭或移除时显式暂停并释放媒体管线，防止残留声音与解码器泄漏
  useEffect(() => {
    setPreviewVideoError(false);
    if (activePreviewKind !== 'video' || !activePreviewUrl) {
      return;
    }
    const videoEl = previewVideoRef.current;
    return () => {
      if (videoEl) {
        try {
          videoEl.pause();
          videoEl.removeAttribute('src');
          videoEl.load();
        } catch {
          // 忽略卸载阶段媒体管线重置异常
        }
      }
    };
  }, [activePreviewKind, activePreviewUrl]);

  if (!forwardedHint && files.length === 0) {
    return null;
  }

  const activeOrderBadge = activePreviewItem
    ? activePreviewItem.kind === 'video'
      ? tr(
          `视频 ${activePreviewItem.videoOrder}`,
          `Video ${activePreviewItem.videoOrder}`
        )
      : tr(
          `图 ${activePreviewItem.imageOrder}`,
          `Img ${activePreviewItem.imageOrder}`
        )
    : '';

  return (
    <>
      <div className={isDock ? 'px-3 pt-1.5 space-y-1.5' : 'pt-1 space-y-1.5'}>
        {/* 图片与视频附件紧凑直显缩略图（对齐微信引用高度：小小的也能看清，带贴边编号角标 + 点击灯箱预览/播放） */}
        {mediaItems.length > 0 && (
          <div
            className={
              isDock
                ? 'flex items-center gap-2.5 overflow-x-auto pt-1.5 pb-0.5 pr-1.5'
                : 'flex flex-wrap items-center gap-2.5 pt-1.5 pr-1.5 max-h-[144px] overflow-y-auto'
            }
          >
            {mediaItems.map((item) => {
              const src = urlMap.get(item.file);
              const isVideo = item.kind === 'video';
              const badgeText = isVideo
                ? tr(`视频 ${item.videoOrder}`, `Video ${item.videoOrder}`)
                : tr(`图 ${item.imageOrder}`, `Img ${item.imageOrder}`);
              const compactBadgeText = isVideo
                ? tr(`视频${item.videoOrder}`, `V${item.videoOrder}`)
                : tr(`图${item.imageOrder}`, `#${item.imageOrder}`);
              const sizeText = formatTGBytes(item.file.size);
              return (
                <div
                  key={`${item.file.name}-${item.originalIndex}`}
                  data-compose-image-order={
                    item.kind === 'image' ? item.imageOrder : undefined
                  }
                  data-compose-video-order={
                    item.kind === 'video' ? item.videoOrder : undefined
                  }
                  className={`${
                    isVideo ? 'group/attvid' : 'group/cimg'
                  } relative shrink-0`}
                >
                  {/* 媒体缩略图画布：固定紧凑高度、无冗余底栏 */}
                  <button
                    type="button"
                    onClick={() => setPreviewFile(item.file)}
                    title={
                      isVideo
                        ? tr(
                            `点击播放视频（${badgeText} · ${item.file.name} · ${sizeText}）`,
                            `Click to play video (${badgeText} · ${item.file.name} · ${sizeText})`
                          )
                        : tr(
                            `点击查看大图（${badgeText} · ${item.file.name} · ${sizeText}）`,
                            `Click to view full image (${badgeText} · ${item.file.name} · ${sizeText})`
                          )
                    }
                    className={`relative flex items-center justify-center overflow-hidden border transition-colors ${
                      isVideo ? 'cursor-pointer' : 'cursor-zoom-in'
                    } ${
                      isDock
                        ? isVideo
                          ? 'h-[40px] w-[66px] rounded-[8px] bg-slate-900/90 border-black/[0.12] hover:border-tg-accent/65 dark:border-white/[0.16] dark:hover:border-tg-accent-soft/70'
                          : 'h-[40px] min-w-[40px] max-w-[88px] rounded-[8px] bg-black/[0.035] dark:bg-white/[0.07] border-black/[0.10] hover:border-tg-accent/65 dark:border-white/[0.14] dark:hover:border-tg-accent-soft/70'
                        : isVideo
                        ? 'h-[48px] sm:h-[52px] w-[80px] sm:w-[88px] rounded-[9px] bg-slate-900/90 border-slate-200/90 hover:border-blue-500/60 dark:border-white/[0.16] dark:hover:border-tg-accent-soft/70'
                        : 'h-[48px] sm:h-[52px] min-w-[48px] max-w-[112px] rounded-[9px] bg-slate-100/90 dark:bg-white/[0.07] border-slate-200/90 hover:border-blue-500/60 dark:border-white/[0.14] dark:hover:border-tg-accent-soft/70'
                    }`}
                  >
                    {isVideo ? (
                      src ? (
                        <VideoThumbnailPreview
                          src={src}
                          variant="compose"
                          onError={() => handleMediaError(item.file)}
                        />
                      ) : (
                        <Film className="w-4 h-4 text-white/60" />
                      )
                    ) : src ? (
                      <img
                        src={src}
                        alt={`${badgeText} ${item.file.name}`}
                        decoding="async"
                        onError={() => handleMediaError(item.file)}
                        className="block max-h-full max-w-full w-auto h-auto object-contain"
                      />
                    ) : (
                      <ImageIcon className="w-4 h-4 text-slate-400/70 dark:text-tg-subtle" />
                    )}

                    {/* 左下角极简贴边编号角标 */}
                    <span className="pointer-events-none absolute bottom-0 left-0 px-1 py-[1.5px] rounded-tr-[5px] bg-slate-950/72 dark:bg-black/78 text-white text-[9.5px] font-semibold leading-none tracking-tight tabular-nums">
                      {compactBadgeText}
                    </span>
                  </button>

                  {/* 右上角轻巧外挂移除按钮 */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFile(item.originalIndex);
                    }}
                    title={tr(`移除${badgeText}`, `Remove ${badgeText}`)}
                    aria-label={tr(
                      `移除${badgeText} ${item.file.name}`,
                      `Remove ${badgeText} ${item.file.name}`
                    )}
                    className="absolute -top-1.5 -right-1.5 z-10 w-4 h-4 rounded-full bg-slate-800/85 hover:bg-rose-500 dark:bg-[#2c2c2e] dark:hover:bg-rose-500 text-white border border-white/85 dark:border-[#1c1c1e] flex items-center justify-center shadow-xs transition-colors cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5 stroke-[2.5]" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 转发原信提示与普通文件附件（保持紧凑胶囊） */}
        {(forwardedHint || fileItems.length > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {forwardedHint}

            {fileItems.map((item) =>
              isDock ? (
                <span
                  key={`${item.file.name}-${item.originalIndex}`}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-[#3a3a3c] dark:text-tg-text"
                >
                  {isVideoFile(item.file) ? (
                    <Film className="w-3 h-3 text-tg-accent shrink-0" />
                  ) : (
                    <Paperclip className="w-3 h-3 text-tg-accent shrink-0" />
                  )}
                  <span className="max-w-[140px] truncate">
                    {item.file.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveFile(item.originalIndex)}
                    title={tr('移除附件', 'Remove attachment')}
                    className="text-[#8e8e93] hover:text-rose-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ) : (
                <span
                  key={`${item.file.name}-${item.originalIndex}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-tg-input border border-slate-200/70 dark:border-tg-border text-slate-700 dark:text-slate-200"
                >
                  {isVideoFile(item.file) ? (
                    <Film className="w-3 h-3 text-blue-600 dark:text-tg-accent-soft shrink-0" />
                  ) : (
                    <Paperclip className="w-3 h-3 text-blue-600 dark:text-tg-accent-soft shrink-0" />
                  )}
                  <span className="max-w-[160px] truncate">
                    {item.file.name}
                  </span>
                  <span className="text-[10px] text-slate-400 tabular-nums">
                    ({formatTGBytes(item.file.size)})
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveFile(item.originalIndex)}
                    title={tr('移除附件', 'Remove attachment')}
                    className="text-slate-400 hover:text-rose-500 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              )
            )}
          </div>
        )}
      </div>

      {/* 本地待发媒体高清预览灯箱（Portal 挂载至 body，隔离写信窗层叠上下文） */}
      {activePreviewItem &&
        activePreviewUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-mh-modal-open="1"
            role="dialog"
            aria-modal="true"
            aria-label={activePreviewItem.file.name}
            onClick={(e) => {
              e.stopPropagation();
              setPreviewFile(null);
            }}
            className="fixed inset-0 z-[80] bg-black/82 backdrop-blur-md flex flex-col select-none desktop-no-drag"
          >
            {/* 顶部极简控制栏（对齐 AttachmentPreviewModal 与桌面端交通灯留空） */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-white/10 bg-tg-canvas-deep/80 text-white shrink-0 desktop-modal-topbar desktop-no-drag"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                  {activePreviewItem.kind === 'video' ? (
                    <Film className="w-4 h-4 text-sky-300" />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-sky-300" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-1.5 py-0.5 rounded-md bg-white/15 text-[11px] font-semibold text-white shrink-0 tabular-nums">
                      {activeOrderBadge}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-white truncate">
                      {activePreviewItem.file.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-white/60 tabular-nums">
                    {mediaItems.length > 1
                      ? tr(
                          `第 ${previewIndex + 1} / ${mediaItems.length} 项 · ${formatTGBytes(activePreviewItem.file.size)}`,
                          `${previewIndex + 1} / ${mediaItems.length} · ${formatTGBytes(activePreviewItem.file.size)}`
                        )
                      : activePreviewItem.kind === 'video'
                      ? tr(
                          `待发视频预览 · ${formatTGBytes(activePreviewItem.file.size)}`,
                          `Video Preview · ${formatTGBytes(activePreviewItem.file.size)}`
                        )
                      : tr(
                          `待发图片预览 · ${formatTGBytes(activePreviewItem.file.size)}`,
                          `Image Preview · ${formatTGBytes(activePreviewItem.file.size)}`
                        )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const idxToRemove = activePreviewItem.originalIndex;
                    if (mediaItems.length > 1) {
                      const nextCandidate =
                        mediaItems[previewIndex + 1] ||
                        mediaItems[previewIndex - 1];
                      setPreviewFile(nextCandidate ? nextCandidate.file : null);
                    } else {
                      setPreviewFile(null);
                    }
                    onRemoveFile(idxToRemove);
                  }}
                  title={
                    activePreviewItem.kind === 'video'
                      ? tr('移除这段视频', 'Remove this video')
                      : tr('移除这张图片', 'Remove this image')
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-rose-500/85 text-white/90 hover:text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{tr('移除', 'Remove')}</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPreviewFile(null);
                  }}
                  title={tr('关闭预览 (Esc)', 'Close preview (Esc)')}
                  aria-label={tr('关闭预览', 'Close preview')}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 预览画布主体（多媒体时支持左右切换） */}
            <div className="relative flex-1 min-h-0 p-3 sm:p-6 flex items-center justify-center overflow-hidden">
              {mediaItems.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const prevIdx =
                      (previewIndex - 1 + mediaItems.length) %
                      mediaItems.length;
                    setPreviewFile(mediaItems[prevIdx].file);
                  }}
                  title={tr('上一项 (←)', 'Previous (←)')}
                  aria-label={tr('上一项', 'Previous media')}
                  className="absolute left-3 sm:left-5 z-10 w-10 h-10 rounded-full bg-white/12 hover:bg-white/24 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              <div
                onClick={(e) => e.stopPropagation()}
                className="relative max-w-full max-h-full flex items-center justify-center"
              >
                {activePreviewItem.kind === 'video' ? (
                  previewVideoError ? (
                    <div className="px-6 py-5 rounded-2xl bg-tg-panel/95 border border-white/12 text-center space-y-2.5 max-w-sm">
                      <Film className="w-6 h-6 text-sky-300/80 mx-auto" />
                      <p className="text-xs text-white/85 leading-relaxed">
                        {tr(
                          '当前浏览器暂不支持直接播放此待发视频编码，仍可正常作为原文件附件发送',
                          'This video codec cannot be played inline here. You can still send it as a regular file attachment.'
                        )}
                      </p>
                    </div>
                  ) : (
                    <video
                      key={activePreviewUrl}
                      ref={previewVideoRef}
                      src={activePreviewUrl}
                      controls
                      autoPlay
                      playsInline
                      onError={() => setPreviewVideoError(true)}
                      className="max-w-[90vw] max-h-[82vh] min-w-[260px] min-h-[160px] rounded-xl bg-black shadow-2xl outline-none"
                    />
                  )
                ) : (
                  <img
                    src={activePreviewUrl}
                    alt={activePreviewItem.file.name}
                    className="max-w-[90vw] max-h-[82vh] object-contain rounded-lg shadow-2xl"
                  />
                )}
              </div>

              {mediaItems.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const nextIdx = (previewIndex + 1) % mediaItems.length;
                    setPreviewFile(mediaItems[nextIdx].file);
                  }}
                  title={tr('下一项 (→)', 'Next (→)')}
                  aria-label={tr('下一项', 'Next media')}
                  className="absolute right-3 sm:right-5 z-10 w-10 h-10 rounded-full bg-white/12 hover:bg-white/24 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
