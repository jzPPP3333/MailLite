import React from 'react';
import { useI18n } from '../i18n';

interface ProviderBadgeProps {
  provider: string;
  size?: 'sm' | 'md';
}

interface ProviderStyle {
  zhLabel: string;
  enLabel: string;
  smClass: string;
  mdClass: string;
}

const PROVIDER_STYLES: Record<string, ProviderStyle> = {
  gmail: {
    zhLabel: 'G',
    enLabel: 'G',
    smClass:
      'bg-rose-500/15 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400',
    mdClass:
      'bg-rose-50 text-rose-600 border border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/30',
  },
  qq: {
    zhLabel: 'Q',
    enLabel: 'Q',
    smClass:
      'bg-sky-500/15 text-sky-600 dark:bg-sky-500/20 dark:text-sky-400',
    mdClass:
      'bg-sky-50 text-sky-600 border border-sky-200/80 dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30',
  },
  exmail_qq: {
    zhLabel: '企',
    enLabel: 'Ex',
    smClass:
      'bg-sky-500/15 text-sky-600 dark:bg-sky-500/20 dark:text-sky-400',
    mdClass:
      'bg-sky-50 text-sky-600 border border-sky-200/80 dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30',
  },
  '163': {
    zhLabel: '網',
    enLabel: 'N',
    smClass:
      'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400',
    mdClass:
      'bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30',
  },
  '126': {
    zhLabel: '網',
    enLabel: 'N',
    smClass:
      'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400',
    mdClass:
      'bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30',
  },
  icloud: {
    zhLabel: 'iC',
    enLabel: 'iC',
    smClass:
      'bg-cyan-500/15 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-400',
    mdClass:
      'bg-cyan-50 text-cyan-700 border border-cyan-200/80 dark:bg-cyan-500/15 dark:text-cyan-400 dark:border-cyan-500/30',
  },
  outlook: {
    zhLabel: 'O',
    enLabel: 'O',
    smClass:
      'bg-blue-500/15 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400',
    mdClass:
      'bg-blue-50 text-blue-600 border border-blue-200/80 dark:bg-blue-500/15 dark:text-blue-400 dark:border-blue-500/30',
  },
  yahoo: {
    zhLabel: 'Y!',
    enLabel: 'Y!',
    smClass:
      'bg-purple-500/15 text-purple-600 dark:bg-purple-500/20 dark:text-purple-400',
    mdClass:
      'bg-purple-50 text-purple-600 border border-purple-200/80 dark:bg-purple-500/15 dark:text-purple-400 dark:border-purple-500/30',
  },
  yandex: {
    zhLabel: 'Ya',
    enLabel: 'Ya',
    smClass:
      'bg-orange-500/15 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400',
    mdClass:
      'bg-orange-50 text-orange-600 border border-orange-200/80 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30',
  },
  aliyun_qiye: {
    zhLabel: '阿',
    enLabel: 'Ali',
    smClass:
      'bg-orange-500/15 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400',
    mdClass:
      'bg-orange-50 text-orange-600 border border-orange-200/80 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30',
  },
  feishu: {
    zhLabel: '飞',
    enLabel: 'FS',
    smClass:
      'bg-indigo-500/15 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-400',
    mdClass:
      'bg-indigo-50 text-indigo-600 border border-indigo-200/80 dark:bg-indigo-500/15 dark:text-indigo-400 dark:border-indigo-500/30',
  },
  fastmail: {
    zhLabel: 'FM',
    enLabel: 'FM',
    smClass:
      'bg-blue-500/15 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400',
    mdClass:
      'bg-blue-50 text-blue-600 border border-blue-200/80 dark:bg-blue-500/15 dark:text-blue-400 dark:border-blue-500/30',
  },
  zoho: {
    zhLabel: 'Z',
    enLabel: 'Z',
    smClass:
      'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400',
    mdClass:
      'bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30',
  },
};

const DEFAULT_STYLE: ProviderStyle = {
  zhLabel: '@',
  enLabel: '@',
  smClass:
    'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  mdClass:
    'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

// 统一全站邮箱服务商徽章（消除侧边栏与账号弹窗之间的缩写/配色分歧）
export const ProviderBadge: React.FC<ProviderBadgeProps> = ({
  provider,
  size = 'sm',
}) => {
  const { tr } = useI18n();
  const style = PROVIDER_STYLES[provider] || DEFAULT_STYLE;
  const label = tr(style.zhLabel, style.enLabel);

  if (size === 'md') {
    return (
      <div
        className={`w-9 h-9 rounded-xl text-xs font-bold flex items-center justify-center shrink-0 ${style.mdClass}`}
      >
        {label}
      </div>
    );
  }

  return (
    <span
      className={`w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center shrink-0 ${style.smClass}`}
    >
      {label}
    </span>
  );
};

export function getProviderDotColor(provider?: string): string {
  switch (provider) {
    case 'gmail':
      return 'bg-rose-500';
    case 'qq':
    case 'exmail_qq':
    case 'icloud':
      return 'bg-sky-500';
    case 'outlook':
    case 'fastmail':
      return 'bg-blue-500';
    case 'feishu':
      return 'bg-indigo-500';
    case 'zoho':
      return 'bg-emerald-500';
    default:
      return 'bg-amber-500';
  }
}

export const AccountStatusDot: React.FC<{ status: string; error?: string }> = ({
  status,
  error,
}) => {
  const { tr } = useI18n();
  switch (status) {
    case 'listening':
      return (
        <span
          title={tr('IMAP IDLE 实时监听中', 'IMAP IDLE Live Listening')}
          className="w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 shrink-0"
        />
      );
    case 'syncing':
    case 'connecting':
      return (
        <span
          title={tr('正在同步邮件...', 'Syncing messages...')}
          className="w-1.5 h-1.5 rounded-full bg-blue-500 dark:bg-blue-400 animate-ping shrink-0"
        />
      );
    case 'error':
      return (
        <span
          title={error || tr('连接错误', 'Connection error')}
          className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0"
        />
      );
    default:
      return (
        <span
          title={tr('已停用或空闲', 'Disabled or idle')}
          className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 shrink-0"
        />
      );
  }
};
