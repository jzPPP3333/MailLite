import React, { useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { formatTGBubbleFullDateTime, formatTGBubbleTime } from '../tg/tgUtils';
import {
  getShowFullTimestamp,
  subscribeShowFullTimestamp,
  toggleShowFullTimestamp,
} from '../utils/timestampPrefs';

interface ToggleableTimestampProps {
  iso: string;
  className?: string;
}

// 默认展示紧凑时分（HH:mm），点击任一时间戳后全局同步切换为完整年月日与时分，再次点击全部恢复
export const ToggleableTimestamp: React.FC<ToggleableTimestampProps> = ({
  iso,
  className = '',
}) => {
  const { tr } = useI18n();
  const showFullDate = useSyncExternalStore(
    subscribeShowFullTimestamp,
    getShowFullTimestamp,
    () => false
  );

  const shortText = formatTGBubbleTime(iso);
  const fullText = formatTGBubbleFullDateTime(iso);

  if (!shortText && !fullText) return null;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        toggleShowFullTimestamp();
      }}
      aria-pressed={showFullDate}
      title={
        showFullDate
          ? tr('点击全部收起具体日期', 'Click to show time only for all')
          : tr(
              `${fullText} · 点击全部显示具体日期`,
              `${fullText} · Click to show full date for all`
            )
      }
      className={`inline-flex items-center whitespace-nowrap shrink-0 rounded px-1 -mx-1 py-0.5 -my-0.5 tabular-nums cursor-pointer transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08] hover:text-[#1d1d1f] dark:hover:text-tg-text ${
        showFullDate
          ? 'text-[#48484a] dark:text-tg-muted bg-black/[0.04] dark:bg-white/[0.06]'
          : ''
      } ${className}`}
    >
      {showFullDate ? fullText : shortText}
    </button>
  );
};
