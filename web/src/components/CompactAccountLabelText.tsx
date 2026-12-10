import React from 'react';
import { splitCompactLabelParts } from '../utils/accountCompactLabel';

interface CompactAccountLabelTextProps {
  label: string;
  className?: string;
  /** 默认 true：在隐私屏蔽开启时按身份信息遮蔽；如「全部邮箱」等通用标签可传 false */
  privacyMask?: boolean;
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
  privacyMask = true,
}) => {
  const { head, domainSuffix } = splitCompactLabelParts(label);
  const privacyAttr = privacyMask ? 'identity' : undefined;
  if (!domainSuffix) {
    return (
      <span data-privacy={privacyAttr} className={`truncate ${className}`.trim()}>
        {head}
      </span>
    );
  }
  return (
    <span
      data-privacy={privacyAttr}
      className={`inline-flex items-baseline min-w-0 max-w-full ${className}`.trim()}
    >
      <span className="truncate min-w-[2.5ch]">{head}</span>
      <span className="shrink-0 truncate max-w-[112px]">{domainSuffix}</span>
    </span>
  );
};
