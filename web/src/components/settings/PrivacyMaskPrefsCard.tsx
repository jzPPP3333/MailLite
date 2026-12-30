import React, { useState } from 'react';
import { Shield, SlidersHorizontal } from 'lucide-react';
import { usePrivacyMask } from '../../hooks/usePrivacyMask';
import { useI18n } from '../../i18n';
import {
  SettingsBadge,
  SettingsDisclosureRow,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
  SettingsToggle,
} from './SettingsUI';

export interface PrivacyMaskPrefsCardProps {
  highlighted?: boolean;
}

/**
 * 安全与隐私中的「隐私屏蔽（截屏与录屏）」配置组：
 * - 首行常驻总开关，二级屏蔽规则默认折叠（开启隐私屏蔽或手动点击即可展开调节）
 */
export const PrivacyMaskPrefsCard: React.FC<PrivacyMaskPrefsCardProps> = ({
  highlighted = false,
}) => {
  const { tr } = useI18n();
  const {
    enabled,
    scope,
    style,
    hoverPeek,
    hideIndicator,
    setEnabled,
    setScope,
    setStyle,
    setHoverPeek,
    setHideIndicator,
  } = usePrivacyMask();
  const [optionsOpen, setOptionsOpen] = useState(enabled);

  const summaryText = `${
    scope === 'full' ? tr('全部内容', 'Full') : tr('仅身份与验证码', 'Identity & OTP')
  } · ${style === 'blur' ? tr('柔雾模糊', 'Blur') : tr('安全涂抹', 'Redact')}`;

  return (
    <SettingsGroup
      id="settings-security-privacy"
      highlighted={highlighted}
      title={tr('截屏与录屏保护', 'Screen Share & Recording')}
      action={
        <span className="text-[11px] text-slate-400 dark:text-tg-faint font-mono">
          Alt+P / Alt+Shift+P
        </span>
      }
    >
      <SettingsRow
        icon={<Shield className="w-4 h-4" />}
        title={tr('隐私屏蔽模式', 'Privacy Shield')}
        badge={
          enabled ? (
            <SettingsBadge tone="success">{tr('已开启', 'Active')}</SettingsBadge>
          ) : undefined
        }
        description={tr(
          '一键遮蔽邮箱地址、发件人、验证码及正文内容，方便安全截屏或录屏分享',
          'Mask email addresses, senders, OTP codes and body content for safe sharing'
        )}
        control={
          <SettingsToggle
            checked={enabled}
            ariaLabel={tr('隐私屏蔽模式', 'Privacy Shield')}
            onChange={(next) => {
              setEnabled(next);
              if (next) setOptionsOpen(true);
            }}
          />
        }
      />

      <SettingsDisclosureRow
        icon={<SlidersHorizontal className="w-4 h-4" />}
        title={tr('遮蔽范围与风格', 'Masking Scope & Style')}
        summary={summaryText}
        open={optionsOpen}
        onToggleOpen={() => setOptionsOpen((v) => !v)}
      >
        <div className="space-y-3 pl-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] text-slate-700 dark:text-tg-text">
              {tr('屏蔽范围', 'Mask Scope')}
            </span>
            <SettingsSegmented
              size="xs"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'full', label: tr('全部内容', 'Full Content') },
                { value: 'identity', label: tr('仅身份与验证码', 'Identity & OTP') },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] text-slate-700 dark:text-tg-text">
              {tr('遮蔽风格', 'Mask Style')}
            </span>
            <SettingsSegmented
              size="xs"
              value={style}
              onChange={setStyle}
              options={[
                { value: 'blur', label: tr('柔雾模糊', 'Soft Blur') },
                { value: 'redact', label: tr('安全涂抹', 'Solid Redact') },
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
              <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
                {tr('悬停时临时清晰', 'Reveal on hover')}
              </span>
              <SettingsToggle
                checked={hoverPeek}
                ariaLabel={tr('鼠标悬停时临时清晰', 'Reveal on Hover')}
                onChange={setHoverPeek}
              />
            </div>

            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
              <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
                {tr('隐藏底部状态浮标', 'Hide status pill')}
              </span>
              <SettingsToggle
                checked={hideIndicator}
                ariaLabel={tr('隐藏底部状态浮标', 'Hide Bottom Status Pill')}
                onChange={setHideIndicator}
              />
            </div>
          </div>
        </div>
      </SettingsDisclosureRow>
    </SettingsGroup>
  );
};
