import React from 'react';
import { useI18n } from '../i18n';

interface ProviderBadgeProps {
  provider: string;
  size?: 'xs' | 'sm' | 'md';
}

function renderProviderSvg(provider: string): React.ReactNode | null {
  switch (provider) {
    case 'gmail':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-rose-50 dark:fill-rose-500/15" />
          <path
            d="M4.6 7.1L10 11L15.4 7.1M4.6 13.8V7.1L10 11L15.4 7.1V13.8"
            className="stroke-rose-600 dark:stroke-rose-400"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'icloud':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-sky-50 dark:fill-sky-500/15" />
          <path
            d="M13.7 13.5H7.2C5.7 13.5 4.6 12.4 4.6 11C4.6 9.8 5.5 8.8 6.6 8.6C7 6.8 8.6 5.6 10.5 5.6C12.4 5.6 14 6.9 14.3 8.8C15.2 9.1 15.9 9.9 15.9 11C15.9 12.4 14.9 13.5 13.7 13.5Z"
            className="fill-sky-600 dark:fill-sky-400"
          />
        </svg>
      );
    case 'qq':
    case 'exmail_qq':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-sky-50 dark:fill-sky-500/15" />
          <circle
            cx="9.8"
            cy="9.6"
            r="4.1"
            className="stroke-sky-600 dark:stroke-sky-400"
            strokeWidth="1.75"
          />
          <path
            d="M11.4 11.4L13.8 13.8"
            className="stroke-sky-600 dark:stroke-sky-400"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );
    case '163':
    case '126':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-amber-50 dark:fill-amber-500/15" />
          <text
            x="10"
            y="13.7"
            textAnchor="middle"
            className="fill-red-700 dark:fill-amber-300"
            fontSize="10.5"
            fontWeight="800"
            fontFamily="PingFang SC, system-ui, sans-serif"
          >
            網
          </text>
        </svg>
      );
    case 'outlook':
    case 'fastmail':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-blue-50 dark:fill-blue-500/15" />
          <rect
            x="4.8"
            y="5.6"
            width="10.4"
            height="8.8"
            rx="2"
            className="stroke-blue-600 dark:stroke-blue-400"
            strokeWidth="1.65"
          />
          <circle cx="10" cy="10" r="1.9" className="fill-blue-600 dark:fill-blue-400" />
        </svg>
      );
    case 'linuxdo':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-amber-50 dark:fill-amber-500/15" />
          <path d="M4.72 8.13A5.6 5.6 0 0 1 15.28 8.13Z" fill="#1C1C1E" />
          <path
            d="M4.72 8.13H15.28A5.6 5.6 0 0 1 15.28 11.87H4.72A5.6 5.6 0 0 1 4.72 8.13Z"
            fill="#F4F4F5"
          />
          <path d="M15.28 11.87A5.6 5.6 0 0 1 4.72 11.87Z" fill="#FFB003" />
          <circle
            cx="10"
            cy="10"
            r="5.6"
            className="stroke-amber-900/20 dark:stroke-white/20"
            strokeWidth="0.9"
          />
        </svg>
      );
    case 'feishu':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-indigo-50 dark:fill-indigo-500/15" />
          <path d="M5.4 8L10.4 5.4L15 9.5L10 12L5.4 8Z" fill="#00D6B9" />
          <path d="M10 12L15 9.5L13.1 14.8L8 15.4L10 12Z" fill="#3370FF" />
        </svg>
      );
    case 'aliyun_qiye':
      return (
        <svg viewBox="0 0 20 20" fill="none" className="w-full h-full">
          <rect width="20" height="20" rx="5" className="fill-orange-50 dark:fill-orange-500/15" />
          <path
            d="M5.5 8L7.6 6.4H12.4L14.5 8V12L12.4 13.6H7.6L5.5 12V8Z"
            className="stroke-orange-600 dark:stroke-orange-400"
            strokeWidth="1.65"
          />
          <line
            x1="8.2"
            y1="10"
            x2="11.8"
            y2="10"
            className="stroke-orange-600 dark:stroke-orange-400"
            strokeWidth="1.65"
            strokeLinecap="round"
          />
        </svg>
      );
    default:
      return null;
  }
}

interface ProviderStyle {
  zhLabel: string;
  enLabel: string;
  smClass: string;
  mdClass: string;
}

const PROVIDER_STYLES: Record<string, ProviderStyle> = {
  yahoo: {
    zhLabel: 'Y!',
    enLabel: 'Y!',
    smClass: 'bg-purple-500/15 text-purple-600 dark:bg-purple-500/20 dark:text-purple-400',
    mdClass: 'bg-purple-50 text-purple-600 border border-purple-200/80 dark:bg-purple-500/15 dark:text-purple-400 dark:border-purple-500/30',
  },
  yandex: {
    zhLabel: 'Ya',
    enLabel: 'Ya',
    smClass: 'bg-orange-500/15 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400',
    mdClass: 'bg-orange-50 text-orange-600 border border-orange-200/80 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30',
  },
  zoho: {
    zhLabel: 'Z',
    enLabel: 'Z',
    smClass: 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400',
    mdClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30',
  },
};

const DEFAULT_STYLE: ProviderStyle = {
  zhLabel: '@',
  enLabel: '@',
  smClass: 'bg-slate-200/80 text-slate-600 dark:bg-tg-surface dark:text-tg-text',
  mdClass: 'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-tg-surface dark:text-tg-text dark:border-white/12',
};

export const ProviderBadge: React.FC<ProviderBadgeProps> = ({
  provider,
  size = 'sm',
}) => {
  const { tr } = useI18n();
  const svgNode = renderProviderSvg(provider);

  if (svgNode) {
    const sizeCls =
      size === 'md'
        ? 'w-9 h-9 rounded-xl p-1'
        : size === 'xs'
        ? 'w-3.5 h-3.5 rounded-[4px]'
        : 'w-5 h-5 rounded-[5px]';
    return (
      <span
        className={`${sizeCls} inline-flex items-center justify-center shrink-0 overflow-hidden select-none`}
      >
        {svgNode}
      </span>
    );
  }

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

  if (size === 'xs') {
    return (
      <span
        className={`w-3.5 h-3.5 rounded-[4px] text-[8px] leading-none font-extrabold flex items-center justify-center shrink-0 ${style.smClass}`}
      >
        {label}
      </span>
    );
  }

  return (
    <span
      className={`w-5 h-5 rounded-[5px] text-[10px] font-bold flex items-center justify-center shrink-0 ${style.smClass}`}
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
    case 'linuxdo':
      return 'bg-amber-500';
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
          className="block w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 shrink-0"
        />
      );
    case 'syncing':
    case 'connecting':
      return (
        <span
          title={tr('正在同步邮件...', 'Syncing messages...')}
          className="relative inline-flex w-1.5 h-1.5 shrink-0"
        >
          <span className="absolute inset-0 rounded-full bg-blue-500/75 dark:bg-blue-400/75 animate-ping" />
          <span className="relative block w-1.5 h-1.5 rounded-full bg-blue-500 dark:bg-blue-400" />
        </span>
      );
    case 'error':
      return (
        <span
          title={error || tr('连接异常', 'Connection error')}
          className="block w-1.5 h-1.5 rounded-full bg-rose-500 dark:bg-rose-400 shrink-0"
        />
      );
    default:
      return (
        <span
          title={tr('未启用或待机中', 'Disabled or idle')}
          className="block w-1.5 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600 shrink-0"
        />
      );
  }
};
