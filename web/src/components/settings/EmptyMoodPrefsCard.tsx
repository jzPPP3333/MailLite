import React from 'react';
import { Sparkles } from 'lucide-react';
import { useEmptyMoodPrefs } from '../../hooks/useEmptyMoodPrefs';
import { useI18n } from '../../i18n';
import { SettingsRow, SettingsToggle } from './SettingsUI';

/**
 * 阅读区空态情绪陪伴设置行（统一接入 SettingsGroup 与原生拨动开关）
 */
export const EmptyMoodPrefsCard: React.FC = () => {
  const { tr } = useI18n();
  const { enabled, setEnabled } = useEmptyMoodPrefs();

  return (
    <SettingsRow
      icon={<Sparkles className="w-4 h-4" />}
      title={tr('阅读区空态情绪陪伴', 'Empty Stage Mood Companion')}
      description={
        enabled
          ? tr(
              '未打开邮件时在时光问候、纸笺邮戳、守信小猫与呼吸时钟间随机轮换',
              'Rotates between ambient greetings, postmark note, quiet cat & breathing clock'
            )
          : tr(
              '极简静默空态，经典三栏与 TeleMail 同步生效',
              'Minimal quiet empty state across Classic and TeleMail views'
            )
      }
      control={
        <SettingsToggle
          checked={enabled}
          ariaLabel={tr('阅读区空态情绪陪伴', 'Empty Stage Mood Companion')}
          onChange={setEnabled}
        />
      }
    />
  );
};
