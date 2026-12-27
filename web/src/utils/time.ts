// 统一收口全站中英文相对时间、会话列表时间与日期格式化工具

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatRelativeTimeZh(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffSec >= 0 && diffSec < 45) return '刚刚';
  if (diffSec >= 0 && diffSec < 3600) {
    return `${Math.max(1, Math.floor(diffSec / 60))} 分钟前`;
  }

  if (isSameCalendarDay(date, now)) {
    return date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return date.toLocaleDateString('zh-CN');
}

export function formatLocalizedRelativeTime(
  iso: string,
  isEn: boolean,
  options?: { compactMinutes?: boolean }
): string {
  if (!isEn) return formatRelativeTimeZh(iso);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffSec >= 0 && diffSec < 45) return 'Just now';
  if (diffSec >= 0 && diffSec < 3600) {
    const mins = Math.max(1, Math.floor(diffSec / 60));
    return options?.compactMinutes ? `${mins}m` : `${mins}m ago`;
  }

  if (isSameCalendarDay(date, now)) {
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  if (!options?.compactMinutes) {
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (isSameCalendarDay(date, yesterday)) {
      return 'Yesterday';
    }
  }

  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
  }
  return date.toLocaleDateString('en-US');
}

export function formatCompactChatTime(iso: string | undefined, isEn: boolean): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const localeTag = isEn ? 'en-US' : 'zh-CN';
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 45) {
    return isEn ? 'Just now' : '刚刚';
  }

  if (isSameCalendarDay(date, now)) {
    return date.toLocaleTimeString(localeTag, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameCalendarDay(date, yesterday)) {
    return isEn ? 'Yesterday' : '昨天';
  }

  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
  if (diffDays >= 0 && diffDays < 6) {
    const weekdays = isEn
      ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return weekdays[date.getDay()];
  }

  if (date.getFullYear() === now.getFullYear()) {
    if (isEn) {
      return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
    }
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  if (isEn) {
    return `${date.getMonth() + 1}/${date.getDate()}/${String(
      date.getFullYear()
    ).slice(2)}`;
  }
  return `${String(date.getFullYear()).slice(2)}/${date.getMonth() + 1}/${date.getDate()}`;
}

// 气泡时间戳：始终同时展示日期与精确时分（跨年补全年份，避免仅看到 HH:mm 无法判断日期）
export function formatBubbleDateTime(iso: string, isEn: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const localeTag = isEn ? 'en-US' : 'zh-CN';
  const time = date.toLocaleTimeString(localeTag, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const sameYear = date.getFullYear() === now.getFullYear();

  if (isEn) {
    const datePart = date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
    return `${datePart}, ${time}`;
  }

  const datePart = sameYear
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  return `${datePart} ${time}`;
}

// 气泡点击展开后的完整具体日期时间（始终包含年份、月日与精确时分）
export function formatFullBubbleDateTime(iso: string, isEn: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const localeTag = isEn ? 'en-US' : 'zh-CN';
  const time = date.toLocaleTimeString(localeTag, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  if (isEn) {
    const datePart = date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    return `${datePart}, ${time}`;
  }

  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}
