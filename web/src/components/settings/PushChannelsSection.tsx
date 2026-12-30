import React, { useState } from 'react';
import {
  Bell,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Send,
  Smartphone,
} from 'lucide-react';
import { api, type SystemSettings } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { useTimedValue } from './useTimedValue';
import {
  SETTINGS_BTN_SECONDARY_CLS,
  SETTINGS_INPUT_CLS,
  SettingsBadge,
  SettingsDisclosureRow,
  SettingsToggle,
} from './SettingsUI';

export interface PushChannelsSectionProps {
  settings: SystemSettings;
  inputClassName?: string;
  barkMasked: string;
  tgMasked: string;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
  onError: (msg: string) => void;
}

export const PushChannelsSection: React.FC<PushChannelsSectionProps> = ({
  settings,
  inputClassName,
  barkMasked,
  tgMasked,
  onPatchSettings,
  onError,
}) => {
  const { isEn, tr } = useI18n();
  const fieldCls = inputClassName || SETTINGS_INPUT_CLS;

  const [barkOpen, setBarkOpen] = useState(false);
  const [showBarkKey, setShowBarkKey] = useState(false);
  const [testingBark, setTestingBark] = useState(false);
  const [barkToast, triggerBarkToast] = useTimedValue('');

  const [tgOpen, setTgOpen] = useState(false);
  const [showTgToken, setShowTgToken] = useState(false);
  const [testingTg, setTestingTg] = useState(false);
  const [tgToast, triggerTgToast] = useTimedValue('');

  if (IS_LITE_EDITION) return null;

  const handleTestBark = async () => {
    setTestingBark(true);
    onError('');
    triggerBarkToast('');
    try {
      await api.testBark({
        bark_url: settings.bark_url,
        bark_auto_copy: settings.bark_auto_copy,
        public_url: settings.public_url,
      });
      triggerBarkToast(
        tr('已推送测试通知至 iPhone', 'Test notification sent to iPhone'),
        3000
      );
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('Bark 推送测试失败', 'Bark push test failed')
      );
    } finally {
      setTestingBark(false);
    }
  };

  const handleTestTG = async () => {
    setTestingTg(true);
    onError('');
    triggerTgToast('');
    try {
      await api.testTGBot({
        tg_bot_token: settings.tg_bot_token,
        tg_chat_id: settings.tg_chat_id,
        public_url: settings.public_url,
      });
      triggerTgToast(
        tr(
          '已发送测试消息至 Telegram 会话',
          'Test message sent to Telegram chat'
        ),
        3000
      );
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('Telegram Bot 推送测试失败', 'Telegram Bot push test failed')
      );
    } finally {
      setTestingTg(false);
    }
  };

  const barkConfigured = Boolean(barkMasked || settings.bark_url.trim());
  const tgConfigured = Boolean(
    (tgMasked || (settings.tg_bot_token || '').trim()) &&
      (settings.tg_chat_id || '').trim()
  );

  return (
    <>
      {/* 1. iOS Bark 推送（折叠行） */}
      <SettingsDisclosureRow
        icon={<Bell className="w-4 h-4" />}
        title={tr('iOS Bark 推送', 'iOS Bark')}
        description={tr(
          '原生 iOS 低延迟推送，支持下拉自动复制验证码',
          'Low-latency iOS notifications with OTP auto-copy'
        )}
        badge={
          settings.bark_enabled ? (
            <SettingsBadge tone="success">{tr('已启用', 'On')}</SettingsBadge>
          ) : barkConfigured ? (
            <SettingsBadge>{tr('已配置', 'Configured')}</SettingsBadge>
          ) : undefined
        }
        open={barkOpen}
        onToggleOpen={() => setBarkOpen((v) => !v)}
        rightSlot={
          <SettingsToggle
            checked={settings.bark_enabled}
            ariaLabel={tr('开启 iOS Bark 推送', 'Enable iOS Bark Push')}
            onChange={(next) => {
              onPatchSettings({ bark_enabled: next });
              if (next && !barkOpen) setBarkOpen(true);
            }}
          />
        }
      >
        <div className="space-y-3 pl-6">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="text-[11px] font-medium text-slate-600 dark:text-tg-muted">
                {tr('Bark 地址或 Key', 'Bark Server URL or Key')}
                {barkMasked && (
                  <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                    {tr(`已存: ${barkMasked}`, `Saved: ${barkMasked}`)}
                  </span>
                )}
              </label>
              <a
                href={
                  isEn
                    ? 'https://apps.apple.com/us/app/bark-customed-notifications/id1403753865'
                    : 'https://apps.apple.com/cn/app/bark-customed-notifications/id1403753865'
                }
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-tg-accent dark:text-tg-accent-soft hover:underline"
              >
                <span>{tr('获取 Bark', 'Get Bark')}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <div className="relative">
              <input
                type={showBarkKey ? 'text' : 'password'}
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={settings.bark_url}
                onChange={(e) => onPatchSettings({ bark_url: e.target.value })}
                placeholder={
                  barkMasked
                    ? tr(
                        '留空保持已存 Key；输入新值替换',
                        'Leave blank to keep saved Key'
                      )
                    : tr(
                        '粘贴 https://api.day.app/你的Key',
                        'Paste https://api.day.app/YOUR_KEY'
                      )
                }
                className={`${fieldCls} pr-9 font-mono`}
              />
              <button
                type="button"
                onClick={() => setShowBarkKey((v) => !v)}
                title={showBarkKey ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                {showBarkKey ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
              <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
                {tr('下拉自动复制验证码', 'Auto-copy OTP')}
              </span>
              <SettingsToggle
                checked={settings.bark_auto_copy}
                ariaLabel={tr('下拉自动复制验证码', 'Auto-copy OTP')}
                onChange={(next) => onPatchSettings({ bark_auto_copy: next })}
              />
            </div>
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
              <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
                {tr('仅推送验证码邮件', 'OTP emails only')}
              </span>
              <SettingsToggle
                checked={settings.bark_only_otp}
                ariaLabel={tr('仅推送验证码邮件', 'OTP emails only')}
                onChange={(next) => onPatchSettings({ bark_only_otp: next })}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
              {barkToast}
            </span>
            <button
              type="button"
              disabled={testingBark}
              onClick={handleTestBark}
              className={SETTINGS_BTN_SECONDARY_CLS}
            >
              {testingBark ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Smartphone className="w-3.5 h-3.5" />
              )}
              <span>{tr('发送测试', 'Test Bark')}</span>
            </button>
          </div>
        </div>
      </SettingsDisclosureRow>

      {/* 2. Telegram Bot 推送与指令查码（折叠行） */}
      <SettingsDisclosureRow
        icon={<Send className="w-4 h-4" />}
        title={tr('Telegram Bot', 'Telegram Bot')}
        description={tr(
          '实时推送新邮件并支持 /otp 指令查码',
          'Real-time push notifications and /otp lookup commands'
        )}
        badge={
          settings.tg_bot_enabled ? (
            <SettingsBadge tone="success">{tr('已启用', 'On')}</SettingsBadge>
          ) : tgConfigured ? (
            <SettingsBadge>{tr('已配置', 'Configured')}</SettingsBadge>
          ) : undefined
        }
        open={tgOpen}
        onToggleOpen={() => setTgOpen((v) => !v)}
        rightSlot={
          <SettingsToggle
            checked={Boolean(settings.tg_bot_enabled)}
            ariaLabel={tr('启用 Telegram Bot 推送', 'Enable Telegram Bot Push')}
            onChange={(next) => {
              onPatchSettings({ tg_bot_enabled: next });
              if (next && !tgOpen) setTgOpen(true);
            }}
          />
        }
      >
        <div className="space-y-3 pl-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-600 dark:text-tg-muted mb-1">
                Bot Token
                {tgMasked && (
                  <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                    {tr(`已存: ${tgMasked}`, `Saved: ${tgMasked}`)}
                  </span>
                )}
              </label>
              <div className="relative">
                <input
                  type={showTgToken ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={settings.tg_bot_token || ''}
                  onChange={(e) =>
                    onPatchSettings({ tg_bot_token: e.target.value })
                  }
                  placeholder={
                    tgMasked
                      ? tr('留空保持不变；填新 Token 替换', 'Leave blank to keep')
                      : tr('来自 @BotFather 的 123456:ABC...', '123456:ABC... from @BotFather')
                  }
                  className={`${fieldCls} pr-9 font-mono`}
                />
                <button
                  type="button"
                  onClick={() => setShowTgToken((v) => !v)}
                  title={showTgToken ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showTgToken ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-tg-muted mb-1">
                {tr('接收 Chat ID', 'Chat ID')}
              </label>
              <input
                type="text"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={settings.tg_chat_id || ''}
                onChange={(e) => onPatchSettings({ tg_chat_id: e.target.value })}
                placeholder="612345678"
                className={`${fieldCls} font-mono`}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
            <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
              {tr(
                '仅推送包含验证码或确认链接的邮件',
                'Only push emails with OTP codes or verification links'
              )}
            </span>
            <SettingsToggle
              checked={Boolean(settings.tg_only_otp)}
              ariaLabel={tr('仅推送验证码邮件', 'OTP emails only')}
              onChange={(next) => onPatchSettings({ tg_only_otp: next })}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
              {tgToast}
            </span>
            <button
              type="button"
              disabled={testingTg}
              onClick={handleTestTG}
              className={SETTINGS_BTN_SECONDARY_CLS}
            >
              {testingTg ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{tr('发送测试', 'Test TG')}</span>
            </button>
          </div>
        </div>
      </SettingsDisclosureRow>
    </>
  );
};
