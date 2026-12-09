import React, { useRef, useState } from 'react';
import { ImagePlus, RotateCcw, Sparkles, X } from 'lucide-react';
import {
  useCustomWallpaperLibrary,
  useWallpaper,
} from '../../hooks/useWallpaper';
import { useI18n } from '../../i18n';
import {
  BUILTIN_WALLPAPER_PRESETS,
  WALLPAPER_BLUR_DEFAULT,
  WALLPAPER_BLUR_MAX,
  WALLPAPER_BLUR_MIN,
  WALLPAPER_DIM_DEFAULT,
  WALLPAPER_DIM_MAX,
  WALLPAPER_DIM_MIN,
  WALLPAPER_TRANSLUCENCY_DEFAULT,
  WALLPAPER_TRANSLUCENCY_MAX,
  WALLPAPER_TRANSLUCENCY_MIN,
  WALLPAPER_TRANSLUCENCY_PRESETS,
  type WallpaperScope,
} from '../../utils/wallpaperPrefs';

export const WallpaperPrefsCard: React.FC = () => {
  const { tr } = useI18n();
  const {
    prefs,
    active,
    updatePrefs,
    selectNone,
    selectPreset,
    selectCustom,
    importAndActivateFile,
  } = useWallpaper();
  const { items: customItems, removeItem } = useCustomWallpaperLibrary();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState('');

  const handleFiles = async (files: FileList | File[] | null | undefined) => {
    if (!files || files.length === 0) return;
    const imgFile = Array.from(files).find((f) => f.type.startsWith('image/'));
    if (!imgFile) {
      setUploadErr(
        tr(
          '未检测到有效图片文件（支持 JPG / PNG / WebP / GIF / SVG）',
          'Please select a valid image file (JPG / PNG / WebP / GIF / SVG)'
        )
      );
      return;
    }
    setUploadErr('');
    setUploading(true);
    try {
      await importAndActivateFile(imgFile);
    } catch (e: unknown) {
      setUploadErr(
        e instanceof Error
          ? e.message
          : tr('读取壁纸图片失败', 'Failed to import wallpaper image')
      );
    } finally {
      setUploading(false);
    }
  };

  const handleScopeChange = (nextScope: WallpaperScope) => {
    if (nextScope !== 'off' && prefs.sourceKind === 'none') {
      // 用户直接点「双视图」或「仅对话」且当前为无图时，智能启用首个精选壁纸（或最近一张自定义图）即时呈现效果
      if (customItems.length > 0) {
        selectCustom(customItems[0]);
        updatePrefs({ scope: nextScope });
      } else {
        updatePrefs({
          scope: nextScope,
          sourceKind: 'preset',
          presetId: prefs.presetId || BUILTIN_WALLPAPER_PRESETS[0].id,
        });
      }
      return;
    }
    updatePrefs({ scope: nextScope });
  };

  const isDefaultTuning =
    prefs.translucencyPct === WALLPAPER_TRANSLUCENCY_DEFAULT &&
    prefs.blurPx === WALLPAPER_BLUR_DEFAULT &&
    prefs.dimPct === WALLPAPER_DIM_DEFAULT;

  const resetTuning = () => {
    updatePrefs({
      translucencyPct: WALLPAPER_TRANSLUCENCY_DEFAULT,
      blurPx: WALLPAPER_BLUR_DEFAULT,
      dimPct: WALLPAPER_DIM_DEFAULT,
    });
  };

  const scopeTabs: Array<{ key: WallpaperScope; label: string; tip: string }> = [
    {
      key: 'both',
      label: tr('双视图', 'Both Views'),
      tip: tr(
        '经典三岛工作台 (/) 与 TeleMail 对话视图 (/tg) 同步启用微透壁纸',
        'Enable wallpaper across Classic 3-pane (/) and TeleMail (/tg)'
      ),
    },
    {
      key: 'tg',
      label: tr('仅对话', 'TeleMail Only'),
      tip: tr(
        '仅在 TeleMail (/tg) 全界面（含透明左栏与对话区）显示壁纸，经典三栏保持原生纯色',
        'Enable transparent wallpaper across TeleMail (/tg) sidebar & chat; keep Classic pure solid'
      ),
    },
    {
      key: 'off',
      label: tr('关闭', 'Off'),
      tip: tr(
        '暂时关闭壁纸回到纯净默认画布（保留已选壁纸配置）',
        'Pause wallpaper and return to pure default surface'
      ),
    },
  ];

  const isNoneSelected = prefs.sourceKind === 'none' || prefs.scope === 'off';

  return (
    <div
      data-mh-wallpaper-card="1"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
          if (!draggingFile) setDraggingFile(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDraggingFile(false);
        }
      }}
      onDrop={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
          setDraggingFile(false);
          void handleFiles(e.dataTransfer.files);
        }
      }}
      onPaste={(e) => {
        const pastedFiles = Array.from(e.clipboardData?.files || []).filter(
          (f) => f.type.startsWith('image/')
        );
        if (pastedFiles.length > 0) {
          e.preventDefault();
          void handleFiles(pastedFiles);
        }
      }}
      className="space-y-2 pb-3.5 border-b border-slate-100 dark:border-tg-border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr('自定义背景壁纸', 'Custom Wallpaper')}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 dark:bg-sky-500/15 dark:text-sky-300 font-medium text-[10.5px]">
            {tr('纯本地零外联', 'Local-Only')}
          </span>
        </div>

        <div className="flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl">
          {scopeTabs.map((tab) => {
            const tabActive =
              tab.key === 'off'
                ? !active
                : active && prefs.scope === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleScopeChange(tab.key)}
                title={tab.tip}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  tabActive
                    ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className={`rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border px-3 py-2.5 space-y-3 transition-colors ${
          draggingFile
            ? 'border-dashed border-2 border-tg-accent bg-blue-50/60 dark:bg-sky-950/30'
            : 'border-slate-200/80 dark:border-tg-border'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/svg+xml"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.currentTarget.value = '';
          }}
          className="hidden"
        />

        {/* 壁纸画廊矩阵：纯净无图 + 已上传自定义图库 + 5 款内置精选 + 本地传图槽 */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          <button
            type="button"
            onClick={selectNone}
            title={tr('恢复纯净无壁纸画布', 'Pure solid canvas without wallpaper')}
            className={`h-13 rounded-xl border text-[11px] font-medium flex flex-col items-center justify-center transition-all cursor-pointer ${
              isNoneSelected
                ? 'bg-white dark:bg-tg-panel text-slate-900 dark:text-white border-tg-accent ring-2 ring-tg-accent/35 shadow-2xs'
                : 'bg-white/90 dark:bg-tg-panel/80 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-tg-border-strong hover:border-slate-300 dark:hover:border-slate-500'
            }`}
          >
            <span>{tr('纯净无图', 'None')}</span>
          </button>

          {customItems.map((item) => {
            const selected =
              active &&
              prefs.sourceKind === 'custom' &&
              prefs.customId === item.id;
            return (
              <div
                key={item.id}
                className={`group relative h-13 rounded-xl overflow-hidden transition-all ${
                  selected
                    ? 'ring-2 ring-tg-accent ring-offset-1 ring-offset-white dark:ring-offset-tg-panel shadow-xs'
                    : 'border border-black/[0.1] dark:border-white/[0.12] hover:scale-[1.02]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => selectCustom(item)}
                  title={`${item.name} (${item.width}×${item.height})`}
                  style={{
                    backgroundImage: `url(${JSON.stringify(item.thumbDataUrl)})`,
                  }}
                  className="w-full h-full bg-cover bg-center block cursor-pointer"
                >
                  <span className="pointer-events-none absolute bottom-1 left-1 max-w-[calc(100%-8px)] truncate px-1.5 py-[1px] rounded-[5px] bg-black/60 text-white text-[9.5px] font-medium leading-tight">
                    {item.name}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void removeItem(item.id);
                  }}
                  title={tr('移除这张自定义壁纸', 'Remove this custom wallpaper')}
                  aria-label={tr('移除壁纸', 'Remove wallpaper')}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 absolute top-1 right-1 w-4.5 h-4.5 rounded-full bg-black/65 hover:bg-rose-600 text-white flex items-center justify-center transition-opacity cursor-pointer"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}

          {BUILTIN_WALLPAPER_PRESETS.map((preset) => {
            const selected =
              active &&
              prefs.sourceKind === 'preset' &&
              prefs.presetId === preset.id;
            const label = tr(preset.nameZh, preset.nameEn);
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => selectPreset(preset.id)}
                title={label}
                style={{ background: preset.previewCss }}
                className={`relative h-13 rounded-xl overflow-hidden transition-all cursor-pointer text-left ${
                  selected
                    ? 'ring-2 ring-tg-accent ring-offset-1 ring-offset-white dark:ring-offset-tg-panel shadow-xs'
                    : 'border border-black/[0.08] dark:border-white/[0.12] hover:scale-[1.02]'
                }`}
              >
                <span className="pointer-events-none absolute bottom-1 left-1 max-w-[calc(100%-8px)] truncate px-1.5 py-[1px] rounded-[5px] bg-black/52 text-white text-[9.5px] font-medium leading-tight">
                  {label}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            title={tr(
              '选择本地图片，或直接将图片拖入此区域 / 按 ⌘V 粘贴截图',
              'Choose local image, or drag & drop / paste image here'
            )}
            className="h-13 rounded-xl border border-dashed border-blue-400/90 dark:border-sky-400/60 bg-blue-50/65 hover:bg-blue-100/70 dark:bg-sky-500/10 dark:hover:bg-sky-500/18 text-blue-600 dark:text-sky-300 text-[10.5px] font-semibold flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer disabled:opacity-60"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            <span>
              {uploading
                ? tr('导入中…', 'Loading…')
                : tr('本地传图', 'Upload')}
            </span>
          </button>
        </div>

        {uploadErr && (
          <div className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
            {uploadErr}
          </div>
        )}

        {/* 质感微调区：已启用壁纸时展开（微透/清透/实底快捷档 + 面板透底度、磨砂模糊度、护眼遮罩度三滑块） */}
        {prefs.sourceKind !== 'none' && prefs.scope !== 'off' && (
          <div className="pt-2 border-t border-slate-200/70 dark:border-tg-border space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                <Sparkles className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft" />
                <span>{tr('微透质感与护眼精调', 'Translucency & Comfort Tuning')}</span>
              </span>

              <div className="flex items-center gap-1">
                <div className="flex items-center bg-slate-200/70 dark:bg-tg-panel p-0.5 rounded-lg">
                  {WALLPAPER_TRANSLUCENCY_PRESETS.map((p) => {
                    const isHit = Math.abs(prefs.translucencyPct - p.value) <= 2;
                    return (
                      <button
                        key={p.key}
                        type="button"
                        onClick={() => updatePrefs({ translucencyPct: p.value })}
                        className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer ${
                          isHit
                            ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {tr(p.labelZh, p.labelEn)}
                      </button>
                    );
                  })}
                </div>

                {!isDefaultTuning && (
                  <button
                    type="button"
                    onClick={resetTuning}
                    title={tr('恢复默认微透参数', 'Reset to default subtle tuning')}
                    aria-label={tr('恢复默认微透参数', 'Reset tuning')}
                    className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <label
                htmlFor="mh-wp-translucency-range"
                className="w-17 text-[11px] text-slate-500 dark:text-slate-400 shrink-0"
              >
                {tr('面板透底度', 'Panel Tint')}
              </label>
              <input
                id="mh-wp-translucency-range"
                type="range"
                min={WALLPAPER_TRANSLUCENCY_MIN}
                max={WALLPAPER_TRANSLUCENCY_MAX}
                step={1}
                value={prefs.translucencyPct}
                onChange={(e) =>
                  updatePrefs({ translucencyPct: Number(e.target.value) })
                }
                className="flex-1 h-1.5 rounded-lg accent-blue-600 dark:accent-sky-400 cursor-pointer"
              />
              <span className="w-9 text-right text-[11px] font-semibold text-slate-700 dark:text-slate-200 tabular-nums shrink-0">
                {prefs.translucencyPct}%
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              <label
                htmlFor="mh-wp-blur-range"
                className="w-17 text-[11px] text-slate-500 dark:text-slate-400 shrink-0"
              >
                {tr('磨砂模糊度', 'Blur')}
              </label>
              <input
                id="mh-wp-blur-range"
                type="range"
                min={WALLPAPER_BLUR_MIN}
                max={WALLPAPER_BLUR_MAX}
                step={1}
                value={prefs.blurPx}
                onChange={(e) => updatePrefs({ blurPx: Number(e.target.value) })}
                className="flex-1 h-1.5 rounded-lg accent-blue-600 dark:accent-sky-400 cursor-pointer"
              />
              <span className="w-9 text-right text-[11px] font-semibold text-slate-700 dark:text-slate-200 tabular-nums shrink-0">
                {prefs.blurPx}px
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              <label
                htmlFor="mh-wp-dim-range"
                className="w-17 text-[11px] text-slate-500 dark:text-slate-400 shrink-0"
              >
                {tr('护眼遮罩度', 'Overlay')}
              </label>
              <input
                id="mh-wp-dim-range"
                type="range"
                min={WALLPAPER_DIM_MIN}
                max={WALLPAPER_DIM_MAX}
                step={1}
                value={prefs.dimPct}
                onChange={(e) => updatePrefs({ dimPct: Number(e.target.value) })}
                className="flex-1 h-1.5 rounded-lg accent-blue-600 dark:accent-sky-400 cursor-pointer"
              />
              <span className="w-9 text-right text-[11px] font-semibold text-slate-700 dark:text-slate-200 tabular-nums shrink-0">
                {prefs.dimPct}%
              </span>
            </div>
          </div>
        )}

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {tr(
            '支持点击传图、拖拽图片或按 ⌘V 粘贴截图（自动保留最近 6 张历史壁纸于本地 IndexedDB）；亦可通过 ⌘K 命令面板一键换图。',
            'Upload, drag & drop, or paste (⌘V) local images (keeps 6 recent wallpapers in local IndexedDB); also switchable anytime via ⌘K.'
          )}
        </p>
      </div>
    </div>
  );
};
