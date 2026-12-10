import React from 'react';
import { splitCompactLabelParts } from '../utils/accountCompactLabel';

interface CompactAccountLabelTextProps {
  label: string;
  className?: string;
}

/**
 * 渲染紧凑邮箱标签文本：
 * - 无 @ 后缀时按常规单层 truncate 渲染；
 * - 含 @xxx.com 消歧后缀时采用「前缀弹性省略 + @后缀保底不裁切」双段内联布局，
 *   确保即使用户名超长或侧栏收窄，右侧邮局域名后缀依然清晰可辨。
 */
export const CompactAccountLabelText: React.FC<CompactAccountLabelTextProps> = ({
  label,
  className = '',
}) => {
  const { head, domainSuffix } = splitCompactLabelParts(label);
  if (!domainSuffix) {
    return <span className={`truncate ${className}`.trim()}>{head}</span>;
  }
  return (
    <span
      className={`inline-flex items-baseline min-w-0 max-w-full ${className}`.trim()}
    >
      <span className="truncate min-w-[2.5ch]">{head}</span>
      <span className="shrink-0 truncate max-w-[112px]">{domainSuffix}</span>
    </span>
  );
};
