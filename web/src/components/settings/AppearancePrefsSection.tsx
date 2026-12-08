import React from 'react';
import {
  Sun,
  Moon,
  Monitor,
  Languages,
  Code2,
  FileText,
  MailOpen,
  Image as ImageIcon,
  ShieldCheck,
} from 'lucide-react';
import type { SystemSettings } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { useMailDisplayPrefs } from '../../mailPrefs';
import type { ThemeMode } from '../../theme';

export interface AppearancePrefsSectionProps {
  themeMode: ThemeMode;
  onChangeThemeMode: (mode: ThemeMode) => void;
  settings: SystemSettings;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
}

export const AppearancePrefsSection: React.FC<AppearancePrefsSectionProps> = ({
  themeMode,
  onChangeThemeMode,
  settings,
  onPatchSettings,
}) => {
  const { lang, setLang, tr } = useI18n();
  const {
    defaultBodyMode,
    allowRemoteImages,
    setDefaultBodyMode,
    setAllowRemoteImages,
  } = useMailDisplayPrefs();

  return (
    <>
      {/* 1. 外观主题与界面语言 */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr('界面外观主题', 'Appearance')}
          </label>
          <div className="flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl">
            {(
              [
                {
                  key: 'system',
                  label: tr('跟随系统', 'System'),
                  icon: <Monitor className="w-3.5 h-3.5" />,
                },
                {
                  key: 'light',
                  label: tr('浅色', 'Light'),
                  icon: <Sun className="w-3.5 h-3.5" />,
                },
                {
                  key: 'dark',
                  label: tr('深色', 'Dark'),
                  icon: <Moon className="w-3.5 h-3.5" />,
                },
              ] as const
            ).map((opt) => {
              const active = themeMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => onChangeThemeMode(opt.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.icon}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-1.5">
            <Languages className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>{tr('界面显示语言', 'Language')}</span>
          </label>
          <div className="flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl">
            {(
              [
                { key: 'zh', label: tr('简体中文', '中文') },
                { key: 'en', label: 'English' },
              ] as const
            ).map((opt) => {
              const active = lang === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setLang(opt.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 2. 默认邮件排版与外链图片策略 */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr('默认打开排版', 'Default Mail View')}
          </label>
          <div className="flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl">
            {(
              [
                {
                  key: 'rich',
                  label: tr('富文本', 'Rich'),
                  icon: <Code2 className="w-3.5 h-3.5" />,
                },
                {
                  key: 'original',
                  label: tr('原信排版', 'Original'),
                  icon: <MailOpen className="w-3.5 h-3.5" />,
                },
                {
                  key: 'plain',
                  label: tr('纯文本', 'Plain'),
                  icon: <FileText className="w-3.5 h-3.5" />,
                },
              ] as const
            ).map((opt) => {
              const active = defaultBodyMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setDefaultBodyMode(opt.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.icon}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr('邮件外链图片', 'Remote Images')}
          </label>
          <div className="flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl">
            {(
              [
                {
                  val: true,
                  label: tr('默认展示图片', 'Show Images'),
                  icon: <ImageIcon className="w-3.5 h-3.5" />,
                },
                {
                  val: false,
                  label: tr('默认屏蔽图片', 'Block Images'),
                  icon: <ShieldCheck className="w-3.5 h-3.5" />,
                },
              ] as const
            ).map((opt) => {
              const active = allowRemoteImages === opt.val;
              return (
                <button
                  key={String(opt.val)}
                  type="button"
                  onClick={() => setAllowRemoteImages(opt.val)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.icon}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {tr(
            '富文本与经典原信排版均默认跟随日夜间面板自动切换；单封邮件仍可在阅读菜单中临时切回原色白纸。',
            'Rich view and classic Original layout automatically follow light/dark panel switching; individual emails can still toggle light paper inline.'
          )}
        </p>
      </div>

      {/* 3. 外文翻译与隐私保护（仅 Full 完整版展示） */}
      {!IS_LITE_EDITION && (
        <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border space-y-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr('外文翻译与隐私保护', 'Translation & Privacy')}
            </span>
          </div>

          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">
              {tr(
                '禁用在线翻译（纯本地运行，不请求 Google Translate）',
                'Disable online translation (local-only mode, no Google Translate requests)'
              )}
            </span>
            <input
              type="checkbox"
              checked={Boolean(settings.disable_online_translate)}
              onChange={(e) =>
                onPatchSettings({ disable_online_translate: e.target.checked })
              }
              className="rounded border-slate-300 dark:border-slate-600 text-blue-600 shrink-0"
            />
          </label>

          {!settings.disable_online_translate && (
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-slate-700 dark:text-slate-300">
                {tr(
                  '后台预翻译普通外文邮件（验证码与密码重置邮件自动跳过）',
                  'Pre-translate regular foreign emails in background (OTP & password reset emails skipped)'
                )}
              </span>
              <input
                type="checkbox"
                checked={Boolean(settings.auto_pretranslate)}
                onChange={(e) =>
                  onPatchSettings({ auto_pretranslate: e.target.checked })
                }
                className="rounded border-slate-300 dark:border-slate-600 text-blue-600 shrink-0"
              />
            </label>
          )}

          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {tr(
              '安全说明：不含大模型或 AI SDK；翻译前会在本地自动遮罩验证码与带参私密链接。',
              'Security note: No LLM/AI SDKs included; OTP codes and private parameterized links are masked locally before translation.'
            )}
          </p>
        </div>
      )}

      {/* 4. IMAP IDLE 心跳与垃圾箱巡检策略 */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-medium text-slate-800 dark:text-slate-200">
              {tr(
                'IMAP IDLE 心跳与垃圾箱巡检',
                'IMAP IDLE Keepalive & Spam Check'
              )}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {tr(
                '每 2 分钟无损检查 Spam/Junk 文件夹，防止误判遗漏验证码邮件',
                'Checks Spam/Junk folders every 2 min without altering unread status'
              )}
            </div>
          </div>
          <select
            value={settings.idle_keepalive_sec}
            onChange={(e) =>
              onPatchSettings({ idle_keepalive_sec: Number(e.target.value) })
            }
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-tg-text shrink-0"
          >
            <option value={55}>
              {tr('每 55 秒（推荐）', 'Every 55s (Recommended)')}
            </option>
            <option value={120}>{tr('每 2 分钟', 'Every 2 min')}</option>
            <option value={180}>{tr('每 3 分钟', 'Every 3 min')}</option>
          </select>
        </div>
      </div>
    </>
  );
};
