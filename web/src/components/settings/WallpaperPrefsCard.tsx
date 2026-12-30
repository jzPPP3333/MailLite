import React, { useRef, useState } from 'react';
import { ImagePlus, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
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
import { SettingsGroup, SettingsSegmented } from './SettingsUI';

export interface WallpaperPrefsCardProps {
  highlighted?: boolean;
}

export const WallpaperPrefsCard: React.FC<WallpaperPrefsCardProps> = ({
  highlighted = false,
}) => {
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

  const scopeValue: WallpaperScope = !active ? 'off' : prefs.scope;
  const isNoneSelected = prefs.sourceKind === 'none' || prefs.scope === 'off';

  return (
    <SettingsGroup
      id="settings-appearance-wallpaper"
      highlighted={highlighted}
      title={tr('背景壁纸', 'Wallpaper')}
      action={
        <SettingsSegmented
          size="xs"
          value={scopeValue}
          onChange={handleScopeChange}
          options={[
            {
              value: 'both',
              label: tr('双视图', 'Both'),
              title: tr('经典三栏与 TeleMail 同步显示壁纸', 'Classic & TeleMail'),
            },
            {
              value: 'tg',
              label: tr('仅对话', 'TeleMail'),
              title: tr('仅在 TeleMail 对话视图显示壁纸', 'TeleMail view only'),
            },
            {
              value: 'off',
              label: tr('关闭', 'Off'),
              title: tr('恢复纯净纯色画布', 'Pure solid canvas'),
            },
          ]}
        />
      }
      footer={tr(
        '纯本地存储，支持拖拽图片、按 ⌘V 粘贴截图或通过 ⌘K 快速切换（自动保留最近 6 张自定义壁纸）。',
        'Stored locally. Drag & drop, paste (⌘V) or switch via ⌘K (keeps 6 recent custom images).'
      )}
    >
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
        className={`p-3.5 space-y-3 rounded-xl transition-colors ${
          draggingFile ? 'bg-tg-accent/8' : ''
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

        <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
          <button
            type="button"
            onClick={selectNone}
            title={tr('恢复纯净无壁纸画布', 'Pure solid canvas without wallpaper')}
            className={`h-12 rounded-lg border text-[11px] font-medium flex items-center justify-center transition-all cursor-pointer ${
              isNoneSelected
                ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white border-tg-accent ring-2 ring-tg-accent/30 shadow-2xs'
                : 'bg-white/90 dark:bg-tg-panel/80 text-slate-500 dark:text-tg-muted border-slate-200 dark:border-tg-border-strong hover:border-slate-300 dark:hover:border-slate-500'
            }`}
          >
            {tr('无图', 'None')}
          </button>

          {customItems.map((item) => {
            const selected =
              active &&
              prefs.sourceKind === 'custom' &&
              prefs.customId === item.id;
            return (
              <div
                key={item.id}
                className={`group relative h-12 rounded-lg overflow-hidden transition-all ${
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
                  <span className="pointer-events-none absolute bottom-1 left-1 max-w-[calc(100%-8px)] truncate px-1 py-[1px] rounded-[4px] bg-black/60 text-white text-[9px] font-medium leading-tight">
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
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 absolute top-1 right-1 w-4 h-4 rounded-full bg-black/65 hover:bg-rose-600 text-white flex items-center justify-center transition-opacity cursor-pointer"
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
                className={`relative h-12 rounded-lg overflow-hidden transition-all cursor-pointer text-left ${
                  selected
                    ? 'ring-2 ring-tg-accent ring-offset-1 ring-offset-white dark:ring-offset-tg-panel shadow-xs'
                    : 'border border-black/[0.08] dark:border-white/[0.12] hover:scale-[1.02]'
                }`}
              >
                <span className="pointer-events-none absolute bottom-1 left-1 max-w-[calc(100%-8px)] truncate px-1 py-[1px] rounded-[4px] bg-black/52 text-white text-[9px] font-medium leading-tight">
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
            className="h-12 rounded-lg border border-dashed border-slate-300 dark:border-tg-border-strong bg-white/80 hover:bg-white dark:bg-tg-panel/70 dark:hover:bg-tg-elevated text-slate-600 dark:text-tg-text text-[10.5px] font-medium flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer disabled:opacity-60"
          >
            <ImagePlus className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
            <span>{uploading ? tr('导入…', 'Loading…') : tr('传图', 'Upload')}</span>
          </button>
        </div>

        {uploadErr && (
          <div className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
            {uploadErr}
          </div>
        )}

        {prefs.sourceKind !== 'none' && prefs.scope !== 'off' && (
          <div className="pt-3 border-t border-slate-200/70 dark:border-tg-border/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-slate-700 dark:text-tg-text">
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400 dark:text-tg-muted" />
                <span>{tr('微透质感调节', 'Translucency Tuning')}</span>
              </span>

              <div className="flex items-center gap-1.5">
                <div className="flex items-center bg-slate-200/75 dark:bg-tg-input p-0.5 rounded-lg">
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
                            : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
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
                    title={tr('恢复默认微透参数', 'Reset to default tuning')}
                    aria-label={tr('恢复默认微透参数', 'Reset tuning')}
                    className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label
                    htmlFor="mh-wp-translucency-range"
                    className="text-slate-500 dark:text-tg-muted"
                  >
                    {tr('面板透底', 'Panel Tint')}
                  </label>
                  <span className="font-medium text-slate-700 dark:text-tg-text tabular-nums">
                    {prefs.translucencyPct}%
                  </span>
                </div>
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
                  className="w-full h-1.5 rounded-lg accent-tg-accent dark:accent-tg-accent-soft cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label
                    htmlFor="mh-wp-blur-range"
                    className="text-slate-500 dark:text-tg-muted"
                  >
                    {tr('磨砂模糊', 'Blur')}
                  </label>
                  <span className="font-medium text-slate-700 dark:text-tg-text tabular-nums">
                    {prefs.blurPx}px
                  </span>
                </div>
                <input
                  id="mh-wp-blur-range"
                  type="range"
                  min={WALLPAPER_BLUR_MIN}
                  max={WALLPAPER_BLUR_MAX}
                  step={1}
                  value={prefs.blurPx}
                  onChange={(e) =>
                    updatePrefs({ blurPx: Number(e.target.value) })
                  }
                  className="w-full h-1.5 rounded-lg accent-tg-accent dark:accent-tg-accent-soft cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label
                    htmlFor="mh-wp-dim-range"
                    className="text-slate-500 dark:text-tg-muted"
                  >
                    {tr('护眼遮罩', 'Overlay')}
                  </label>
                  <span className="font-medium text-slate-700 dark:text-tg-text tabular-nums">
                    {prefs.dimPct}%
                  </span>
                </div>
                <input
                  id="mh-wp-dim-range"
                  type="range"
                  min={WALLPAPER_DIM_MIN}
                  max={WALLPAPER_DIM_MAX}
                  step={1}
                  value={prefs.dimPct}
                  onChange={(e) =>
                    updatePrefs({ dimPct: Number(e.target.value) })
                  }
                  className="w-full h-1.5 rounded-lg accent-tg-accent dark:accent-tg-accent-soft cursor-pointer"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </SettingsGroup>
  );
};
