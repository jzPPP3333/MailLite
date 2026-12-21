import React, { useState } from 'react';
import {
  Bell,
  Loader2,
  Smartphone,
  Eye,
  EyeOff,
  Send,
  ExternalLink,
} from 'lucide-react';
import { api, type SystemSettings } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { useTimedValue } from './useTimedValue';

export interface PushChannelsSectionProps {
  settings: SystemSettings;
  inputClassName: string;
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

  const [showBarkKey, setShowBarkKey] = useState(false);
  const [testingBark, setTestingBark] = useState(false);
  const [barkToast, triggerBarkToast] = useTimedValue('');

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
        tr('✓ 测试通知已推送至 iPhone', '✓ Test notification sent to iPhone'),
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
          '✓ 测试消息已发送至 Telegram 会话',
          '✓ Test message sent to Telegram chat'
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

  return (
    <>
      {/* 1. iOS Bark 推送（Full 完整版） */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-rose-500" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr('iOS Bark 推送通知', 'iOS Bark Push')}
            </span>
          </div>
          <button
            type="button"
            disabled={testingBark}
            onClick={handleTestBark}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 dark:text-rose-300 font-medium cursor-pointer shrink-0"
          >
            {testingBark ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Smartphone className="w-3.5 h-3.5" />
            )}
            <span>{tr('测试 Bark', 'Test Bark')}</span>
          </button>
        </div>

        {barkToast && (
          <div className="text-emerald-600 dark:text-emerald-400 font-medium">
            {barkToast}
          </div>
        )}

        <label className="flex items-center justify-between cursor-pointer">
          <span className="text-slate-700 dark:text-slate-300 font-medium">
            {tr(
              '开启新邮件推送至 iPhone Bark',
              'Push new emails to iPhone via Bark'
            )}
          </span>
          <input
            type="checkbox"
            checked={settings.bark_enabled}
            onChange={(e) => onPatchSettings({ bark_enabled: e.target.checked })}
            className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
          />
        </label>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="font-medium text-slate-700 dark:text-slate-300">
              {tr('Bark 地址或 Key', 'Bark Server URL or Key')}
              {barkMasked && (
                <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                  {tr(`（已加密存储: ${barkMasked}）`, `(Encrypted: ${barkMasked})`)}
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
              className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
            >
              <span>{tr('下载 Bark', 'Get Bark App')}</span>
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
                      '留空保持已存 Key 不变；填入新值替换',
                      'Leave blank to keep saved Key; enter new value to replace'
                    )
                  : tr(
                      '粘贴 https://api.day.app/你的Key',
                      'Paste https://api.day.app/YOUR_KEY'
                    )
              }
              className={`${inputClassName} pr-9 font-mono`}
            />
            <button
              type="button"
              onClick={() => setShowBarkKey((v) => !v)}
              title={showBarkKey ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              {showBarkKey ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">
              {tr('下拉自动复制验证码', 'Auto-copy OTP on pull-down')}
            </span>
            <input
              type="checkbox"
              checked={settings.bark_auto_copy}
              onChange={(e) =>
                onPatchSettings({ bark_auto_copy: e.target.checked })
              }
              className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
            />
          </label>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">
              {tr('仅推送验证码邮件', 'Push OTP emails only')}
            </span>
            <input
              type="checkbox"
              checked={settings.bark_only_otp}
              onChange={(e) =>
                onPatchSettings({ bark_only_otp: e.target.checked })
              }
              className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
            />
          </label>
        </div>
      </div>

      {/* 2. Telegram Bot 推送与指令查码（Full 完整版） */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Send className="w-4 h-4 text-tg-accent" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr(
                'Telegram Bot 推送与 /otp 查码',
                'Telegram Bot Push & /otp Command'
              )}
            </span>
          </div>
          <button
            type="button"
            disabled={testingTg}
            onClick={handleTestTG}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 font-medium cursor-pointer shrink-0"
          >
            {testingTg ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{tr('测试 TG', 'Test TG')}</span>
          </button>
        </div>

        {tgToast && (
          <div className="text-emerald-600 dark:text-emerald-400 font-medium">
            {tgToast}
          </div>
        )}

        <label className="flex items-center justify-between cursor-pointer">
          <span className="text-slate-700 dark:text-slate-300 font-medium">
            {tr(
              '启用 Telegram Bot 实时推送与查码指令',
              'Enable Telegram Bot push & /otp commands'
            )}
          </span>
          <input
            type="checkbox"
            checked={Boolean(settings.tg_bot_enabled)}
            onChange={(e) =>
              onPatchSettings({ tg_bot_enabled: e.target.checked })
            }
            className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="sm:col-span-2">
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              Bot Token
              {tgMasked && (
                <span className="ml-1 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                  {tr(`（已存: ${tgMasked}）`, `(Saved: ${tgMasked})`)}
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
                    ? tr(
                        '留空保持不变；填新 Token 替换',
                        'Leave blank to keep saved Token; enter new value to replace'
                      )
                    : tr(
                        '来自 @BotFather 的 123456:ABC...',
                        '123456:ABC... from @BotFather'
                      )
                }
                className={`${inputClassName} pr-9 font-mono`}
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
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              {tr('接收 Chat ID', 'Target Chat ID')}
            </label>
            <input
              type="text"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={settings.tg_chat_id || ''}
              onChange={(e) => onPatchSettings({ tg_chat_id: e.target.value })}
              placeholder={tr('例如 612345678', 'e.g. 612345678')}
              className={`${inputClassName} font-mono`}
            />
          </div>
        </div>

        <label className="flex items-center justify-between cursor-pointer">
          <span className="text-slate-700 dark:text-slate-300">
            {tr(
              '仅推送包含验证码或确认链接的邮件',
              'Only push emails with OTP codes or verification links'
            )}
          </span>
          <input
            type="checkbox"
            checked={Boolean(settings.tg_only_otp)}
            onChange={(e) => onPatchSettings({ tg_only_otp: e.target.checked })}
            className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
          />
        </label>
      </div>
    </>
  );
};
