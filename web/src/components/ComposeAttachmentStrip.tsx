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
  Trash2,
  X,
} from 'lucide-react';
import {
  useAnimeAutoLayout,
  useModalPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import { formatTGBytes } from '../tg/tgUtils';
import {
  createFileObjectUrlPool,
  partitionOutgoingFiles,
} from '../utils/composeAttachments';
import { AttachmentFileIcon } from './AttachmentFileIcon';
import {
  ImageLightboxStage,
  type LightboxImageMeta,
} from './ImageLightboxStage';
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
  const [previewImageMeta, setPreviewImageMeta] =
    useState<LightboxImageMeta | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const fileIdMapRef = useRef<WeakMap<File, number>>(new WeakMap());
  const nextFileIdRef = useRef<number>(1);
  const getFileStableId = (file: File): number => {
    const existing = fileIdMapRef.current.get(file);
    if (existing !== undefined) return existing;
    const assigned = nextFileIdRef.current++;
    fileIdMapRef.current.set(file, assigned);
    return assigned;
  };
  const layoutKey = files.map((f) => getFileStableId(f)).join(',');
  const { rootRef: stripLayoutRef, recordBeforeChange } =
    useAnimeAutoLayout<HTMLDivElement>(layoutKey);

  const handleRemoveWithLayout = (originalIndex: number) => {
    recordBeforeChange();
    onRemoveFile(originalIndex);
  };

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
    setPreviewImageMeta(null);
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

  const liveLightboxSnap =
    activePreviewItem && activePreviewUrl
      ? {
          item: activePreviewItem,
          url: activePreviewUrl,
          index: previewIndex,
          total: mediaItems.length,
          orderBadge: activeOrderBadge,
        }
      : null;
  const retainedLightboxSnap = useRetainedValue(liveLightboxSnap);
  const {
    mounted: lightboxMounted,
    backdropRef: lightboxBackdropRef,
    panelRef: lightboxPanelRef,
  } = useModalPresence(Boolean(liveLightboxSnap), { variant: 'lightbox' });
  const effectiveLightbox = liveLightboxSnap ?? retainedLightboxSnap;

  useEffect(() => {
    if (!liveLightboxSnap && previewVideoRef.current) {
      try {
        previewVideoRef.current.pause();
      } catch {
        // ignore
      }
    }
  }, [liveLightboxSnap]);

  if (!forwardedHint && files.length === 0 && !lightboxMounted) {
    return null;
  }

  return (
    <>
      {(Boolean(forwardedHint) || files.length > 0) && (
        <div
          ref={stripLayoutRef}
          className={isDock ? 'px-3 pt-1.5 space-y-1.5' : 'pt-1 space-y-1.5'}
        >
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
                    key={getFileStableId(item.file)}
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
                      className={`relative flex items-center justify-center overflow-hidden border transition-colors duration-150 mh-pressable ${
                        isVideo ? 'cursor-pointer' : 'cursor-zoom-in'
                      } ${
                        isDock
                          ? isVideo
                            ? 'h-[44px] w-[72px] rounded-[11px] bg-slate-900/92 border-black/[0.10] hover:border-black/[0.20] dark:border-white/[0.15] dark:hover:border-white/[0.26] shadow-[0_1px_3px_rgba(15,23,42,0.08)]'
                            : 'h-[44px] min-w-[44px] max-w-[92px] rounded-[11px] bg-white dark:bg-[#2a2a2d] border-black/[0.09] hover:border-black/[0.18] dark:border-white/[0.13] dark:hover:border-white/[0.24] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_2px_8px_rgba(15,23,42,0.04)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.3)]'
                          : isVideo
                          ? 'h-[52px] sm:h-[56px] w-[86px] sm:w-[92px] rounded-[12px] bg-slate-900/92 border-black/[0.10] hover:border-black/[0.20] dark:border-white/[0.15] dark:hover:border-white/[0.26] shadow-[0_1px_3px_rgba(15,23,42,0.08)]'
                          : 'h-[52px] sm:h-[56px] min-w-[52px] max-w-[116px] rounded-[12px] bg-white dark:bg-[#2a2a2d] border-black/[0.09] hover:border-black/[0.18] dark:border-white/[0.13] dark:hover:border-white/[0.24] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_2px_8px_rgba(15,23,42,0.04)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.3)]'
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
                          className="block h-full w-auto max-w-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="w-4 h-4 text-slate-400/70 dark:text-tg-subtle" />
                      )}

                      {/* 左下角极简毛玻璃编号角标 */}
                      <span className="pointer-events-none absolute bottom-0.5 left-0.5 px-1 py-[1.5px] rounded-[5px] bg-slate-950/60 dark:bg-black/72 text-white/95 text-[9px] font-medium leading-none tracking-tight tabular-nums backdrop-blur-[3px]">
                        {compactBadgeText}
                      </span>
                    </button>

                    {/* 右上角轻巧外挂移除按钮 */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveWithLayout(item.originalIndex);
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

          {/* 转发原信提示与普通文件附件（对齐 zcode 单行圆角药丸芯片与彩色语义图标） */}
          {(forwardedHint || fileItems.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {forwardedHint}

              {fileItems.map((item) => {
                const sizeText = formatTGBytes(item.file.size);
                return (
                  <span
                    key={getFileStableId(item.file)}
                    title={`${item.file.name} (${sizeText})`}
                    className={`inline-flex items-center gap-1.5 rounded-full bg-[#f2f3f5] dark:bg-white/[0.08] border border-black/[0.06] dark:border-white/[0.10] text-[#1d1d1f] dark:text-tg-text ${
                      isDock ? 'h-[26px] pl-2.5 pr-1.5 text-[11px]' : 'h-[28px] pl-2.5 pr-2 text-xs'
                    }`}
                  >
                    <AttachmentFileIcon
                      filename={item.file.name}
                      contentType={item.file.type}
                      className={isDock ? 'w-3 h-3' : 'w-3.5 h-3.5'}
                    />
                    <span
                      className={`${
                        isDock ? 'max-w-[144px]' : 'max-w-[168px]'
                      } truncate font-medium leading-none`}
                    >
                      {item.file.name}
                    </span>
                    <span className="text-[10px] text-[#86868b] dark:text-tg-muted tabular-nums shrink-0 leading-none">
                      {sizeText}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveWithLayout(item.originalIndex)}
                      title={tr('移除附件', 'Remove attachment')}
                      aria-label={`${tr('移除附件', 'Remove attachment')} ${item.file.name}`}
                      className="w-4 h-4 rounded-full flex items-center justify-center text-[#8e8e93] hover:text-rose-500 hover:bg-black/[0.06] dark:hover:bg-white/[0.10] transition-colors cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 本地待发媒体高清预览灯箱（Portal 挂载至 body，隔离写信窗层叠上下文） */}
      {lightboxMounted &&
        effectiveLightbox &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={lightboxBackdropRef}
            data-mh-modal-open={liveLightboxSnap ? '1' : undefined}
            role="dialog"
            aria-modal={liveLightboxSnap ? 'true' : undefined}
            aria-label={effectiveLightbox.item.file.name}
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
                  {effectiveLightbox.item.kind === 'video' ? (
                    <Film className="w-4 h-4 text-sky-300" />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-sky-300" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-1.5 py-0.5 rounded-md bg-white/15 text-[11px] font-semibold text-white shrink-0 tabular-nums">
                      {effectiveLightbox.orderBadge}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-white truncate">
                      {effectiveLightbox.item.file.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-white/60 tabular-nums">
                    {effectiveLightbox.total > 1
                      ? `${tr(
                          `第 ${effectiveLightbox.index + 1} / ${effectiveLightbox.total} 项`,
                          `${effectiveLightbox.index + 1} / ${effectiveLightbox.total}`
                        )} · `
                      : ''}
                    {effectiveLightbox.item.kind === 'image' && previewImageMeta
                      ? `${previewImageMeta.naturalWidth} × ${previewImageMeta.naturalHeight} · `
                      : ''}
                    {effectiveLightbox.item.kind === 'video'
                      ? `${tr('待发视频预览', 'Video Preview')} · `
                      : `${tr('待发图片预览', 'Image Preview')} · `}
                    {formatTGBytes(effectiveLightbox.item.file.size)}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const idxToRemove = effectiveLightbox.item.originalIndex;
                    if (mediaItems.length > 1 && previewIndex >= 0) {
                      const nextCandidate =
                        mediaItems[previewIndex + 1] ||
                        mediaItems[previewIndex - 1];
                      setPreviewFile(nextCandidate ? nextCandidate.file : null);
                    } else {
                      setPreviewFile(null);
                    }
                    handleRemoveWithLayout(idxToRemove);
                  }}
                  title={
                    effectiveLightbox.item.kind === 'video'
                      ? tr('移除这段视频', 'Remove this video')
                      : tr('移除这张图片', 'Remove this image')
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-rose-500/85 text-white/90 hover:text-white text-xs font-medium cursor-pointer mh-pressable"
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
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white cursor-pointer mh-pressable"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 预览画布主体（多媒体时支持左右切换） */}
            <div
              ref={lightboxPanelRef}
              className={`relative flex-1 min-h-0 flex items-center justify-center overflow-hidden ${
                effectiveLightbox.item.kind === 'image' ? '' : 'p-3 sm:p-6'
              }`}
            >
              {mediaItems.length > 1 && previewIndex >= 0 && (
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
                  className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-black/72 border border-white/15 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-xs cursor-pointer mh-pressable"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              {effectiveLightbox.item.kind === 'video' ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="relative max-w-full max-h-full flex items-center justify-center"
                >
                  {previewVideoError ? (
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
                      key={effectiveLightbox.url}
                      ref={previewVideoRef}
                      src={effectiveLightbox.url}
                      controls
                      autoPlay
                      playsInline
                      onError={() => setPreviewVideoError(true)}
                      className="max-w-[90vw] max-h-[82vh] min-w-[260px] min-h-[160px] rounded-xl bg-black shadow-2xl outline-none"
                    />
                  )}
                </div>
              ) : (
                <ImageLightboxStage
                  src={effectiveLightbox.url}
                  alt={effectiveLightbox.item.file.name}
                  resetKey={effectiveLightbox.url}
                  hasGalleryNav={mediaItems.length > 1}
                  onBackdropClick={() => setPreviewFile(null)}
                  onImageMeta={setPreviewImageMeta}
                />
              )}

              {mediaItems.length > 1 && previewIndex >= 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const nextIdx = (previewIndex + 1) % mediaItems.length;
                    setPreviewFile(mediaItems[nextIdx].file);
                  }}
                  title={tr('下一项 (→)', 'Next (→)')}
                  aria-label={tr('下一项', 'Next media')}
                  className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-black/72 border border-white/15 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-xs cursor-pointer mh-pressable"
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
