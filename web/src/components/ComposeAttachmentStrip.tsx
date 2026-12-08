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

export interface ComposeAttachmentStripProps {
  files: File[];
  variant: 'modal' | 'dock';
  onRemoveFile: (originalIndex: number) => void;
  /** 仅 modal 转发模式下的原信附件自动复用提示 */
  forwardedHint?: React.ReactNode;
}

/**
 * 写信弹窗（modal）与 TeleMail 快捷回复栏（dock）共享的待发附件展示条：
 * - 图片附件直接显示清晰缩略图与“图 1 / 图 2”序号角标，编辑正文时一眼可对照内容；
 * - 点击任意缩略图打开高清大图预览灯箱（支持键盘左右切图与 Esc 独立关闭，不误关写信窗）；
 * - 非图片附件或解码失败的图片保持紧凑文件胶囊。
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

  const { imageItems, fileItems } = useMemo(
    () => partitionOutgoingFiles(files, failedFiles),
    [files, failedFiles]
  );

  const imageFiles = useMemo(
    () => imageItems.map((item) => item.file),
    [imageItems]
  );

  // 绘制前增量同步图片 Object URL，避免首帧空白与增删其它附件时的闪烁；StrictMode 重挂时也会自动重建
  useLayoutEffect(() => {
    const pool = poolRef.current;
    if (!pool) return;
    setUrlMap(pool.sync(imageFiles));
  }, [imageFiles]);

  // 组件真正卸载时释放全部 Object URL
  useEffect(() => {
    const pool = poolRef.current;
    return () => {
      pool?.dispose();
    };
  }, []);

  // 如果正在预览的图片被移除或降级失败，自动收起灯箱或切换到相邻图片
  const previewIndex = useMemo(() => {
    if (!previewFile) return -1;
    return imageItems.findIndex((item) => item.file === previewFile);
  }, [imageItems, previewFile]);

  useEffect(() => {
    if (previewFile && previewIndex === -1) {
      setPreviewFile(null);
    }
  }, [previewFile, previewIndex]);

  // 大图预览灯箱快捷键：Esc 优先独立关闭灯箱（捕获阶段拦截，绝不联动关闭写信弹窗），←/→ 切图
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
      if (imageItems.length > 1 && ev.key === 'ArrowLeft') {
        ev.preventDefault();
        ev.stopPropagation();
        const prevIdx =
          (previewIndex - 1 + imageItems.length) % imageItems.length;
        setPreviewFile(imageItems[prevIdx].file);
      } else if (imageItems.length > 1 && ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        const nextIdx = (previewIndex + 1) % imageItems.length;
        setPreviewFile(imageItems[nextIdx].file);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [previewIndex, imageItems]);

  const handleImageError = (file: File) => {
    setFailedFiles((prev) => {
      if (prev.has(file)) return prev;
      const next = new Set(prev);
      next.add(file);
      return next;
    });
  };

  if (!forwardedHint && files.length === 0) {
    return null;
  }

  const isDock = variant === 'dock';
  const activePreviewItem =
    previewIndex >= 0 ? imageItems[previewIndex] : null;
  const activePreviewUrl = activePreviewItem
    ? urlMap.get(activePreviewItem.file) || ''
    : '';

  return (
    <>
      <div className={isDock ? 'px-3 pt-2 space-y-1.5' : 'pt-1 space-y-2'}>
        {/* 图片附件直显缩略图（带“图 1 / 图 2”编号角标 + 点击查看大图） */}
        {imageItems.length > 0 && (
          <div
            className={
              isDock
                ? 'flex items-center gap-2 overflow-x-auto pb-0.5'
                : 'flex flex-wrap gap-2 max-h-[212px] overflow-y-auto pr-0.5'
            }
          >
            {imageItems.map((item) => {
              const src = urlMap.get(item.file);
              const badgeText = tr(`图 ${item.imageOrder}`, `Img ${item.imageOrder}`);
              const sizeText = formatTGBytes(item.file.size);
              return (
                <div
                  key={`${item.file.name}-${item.originalIndex}`}
                  data-compose-image-order={item.imageOrder}
                  className={`group/cimg relative flex flex-col rounded-xl border transition-colors overflow-hidden shrink-0 ${
                    isDock
                      ? 'w-[104px] bg-[#f6f6f8] hover:bg-[#efeff2] dark:bg-white/[0.06] dark:hover:bg-white/[0.09] border-black/[0.09] dark:border-white/[0.12]'
                      : 'w-[136px] sm:w-[152px] bg-slate-100/90 hover:bg-slate-200/75 dark:bg-tg-input dark:hover:bg-tg-elevated border-slate-200/90 dark:border-tg-border'
                  }`}
                >
                  {/* 左上角图片序号徽标（方便对照编写“如图1”、“如图2”） */}
                  <span
                    className="pointer-events-none absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded-md bg-slate-900/72 dark:bg-black/75 text-white text-[10px] font-semibold leading-none tracking-tight backdrop-blur-[2px] tabular-nums shadow-2xs"
                  >
                    {badgeText}
                  </span>

                  {/* 右上角移除按钮 */}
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
                    className="absolute top-1.5 right-1.5 z-10 w-5 h-5 rounded-full bg-slate-900/62 hover:bg-rose-500 text-white/95 flex items-center justify-center backdrop-blur-[2px] transition-colors cursor-pointer shadow-2xs"
                  >
                    <X className="w-3 h-3" />
                  </button>

                  {/* 图片缩略图画布（object-contain 完整展示内容，点击放大查看） */}
                  <button
                    type="button"
                    onClick={() => setPreviewFile(item.file)}
                    title={tr(
                      `点击查看大图（${badgeText} · ${item.file.name}）`,
                      `Click to view full image (${badgeText} · ${item.file.name})`
                    )}
                    className={`w-full flex items-center justify-center overflow-hidden cursor-zoom-in ${
                      isDock
                        ? 'h-[62px] bg-white/90 dark:bg-tg-canvas-deep'
                        : 'h-[82px] sm:h-[90px] bg-white/95 dark:bg-tg-canvas-deep'
                    }`}
                  >
                    {src ? (
                      <img
                        src={src}
                        alt={`${badgeText} ${item.file.name}`}
                        decoding="async"
                        onError={() => handleImageError(item.file)}
                        className="max-w-full max-h-full w-auto h-auto object-contain"
                      />
                    ) : (
                      <ImageIcon className="w-5 h-5 text-slate-400/70 dark:text-tg-subtle" />
                    )}
                  </button>

                  {/* 底部极简信息栏 */}
                  <button
                    type="button"
                    onClick={() => setPreviewFile(item.file)}
                    title={`${item.file.name} (${sizeText})`}
                    className={`w-full text-left flex items-center justify-between gap-1 border-t cursor-zoom-in ${
                      isDock
                        ? 'px-1.5 py-1 border-black/[0.06] dark:border-white/[0.08] text-[10px] text-[#3a3a3c] dark:text-tg-text'
                        : 'px-2 py-1 border-slate-200/80 dark:border-tg-border text-[10.5px] text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <span className="truncate font-medium min-w-0">
                      {item.file.name}
                    </span>
                    {!isDock && (
                      <span className="text-[10px] text-slate-400 dark:text-tg-subtle shrink-0 tabular-nums">
                        {sizeText}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 转发原信提示与非图片附件（保持紧凑胶囊） */}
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

      {/* 本地待发图片高清大图预览灯箱（Portal 挂载至 body，隔离写信窗层叠上下文） */}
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
                  <ImageIcon className="w-4 h-4 text-sky-300" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-1.5 py-0.5 rounded-md bg-white/15 text-[11px] font-semibold text-white shrink-0 tabular-nums">
                      {tr(
                        `图 ${activePreviewItem.imageOrder}`,
                        `Img ${activePreviewItem.imageOrder}`
                      )}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-white truncate">
                      {activePreviewItem.file.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-white/60 tabular-nums">
                    {imageItems.length > 1
                      ? tr(
                          `第 ${activePreviewItem.imageOrder} / ${imageItems.length} 张 · ${formatTGBytes(activePreviewItem.file.size)}`,
                          `${activePreviewItem.imageOrder} / ${imageItems.length} · ${formatTGBytes(activePreviewItem.file.size)}`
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
                    if (imageItems.length > 1) {
                      const nextCandidate =
                        imageItems[previewIndex + 1] ||
                        imageItems[previewIndex - 1];
                      setPreviewFile(nextCandidate ? nextCandidate.file : null);
                    } else {
                      setPreviewFile(null);
                    }
                    onRemoveFile(idxToRemove);
                  }}
                  title={tr('移除这张图片', 'Remove this image')}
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

            {/* 预览画布主体（多图时支持左右切换） */}
            <div className="relative flex-1 min-h-0 p-3 sm:p-6 flex items-center justify-center overflow-hidden">
              {imageItems.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const prevIdx =
                      (previewIndex - 1 + imageItems.length) %
                      imageItems.length;
                    setPreviewFile(imageItems[prevIdx].file);
                  }}
                  title={tr('上一张 (←)', 'Previous (←)')}
                  aria-label={tr('上一张', 'Previous image')}
                  className="absolute left-3 sm:left-5 z-10 w-10 h-10 rounded-full bg-white/12 hover:bg-white/24 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              <div
                onClick={(e) => e.stopPropagation()}
                className="relative max-w-full max-h-full flex items-center justify-center"
              >
                <img
                  src={activePreviewUrl}
                  alt={activePreviewItem.file.name}
                  className="max-w-[90vw] max-h-[82vh] object-contain rounded-lg shadow-2xl"
                />
              </div>

              {imageItems.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const nextIdx = (previewIndex + 1) % imageItems.length;
                    setPreviewFile(imageItems[nextIdx].file);
                  }}
                  title={tr('下一张 (→)', 'Next (→)')}
                  aria-label={tr('下一张', 'Next image')}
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
