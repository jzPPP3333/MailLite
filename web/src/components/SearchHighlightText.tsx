import React from 'react';
import { splitHighlightSegments } from '../utils/searchQuery';

interface SearchHighlightTextProps {
  text: string;
  terms: readonly string[];
  className?: string;
}

/**
 * 轻量纯文本搜索关键词高亮组件：零 HTML 拼接，浅/深色主题统一柔和暖琥珀高亮。
 */
export const SearchHighlightText: React.FC<SearchHighlightTextProps> = React.memo(
  ({ text, terms, className }) => {
    if (!text) return null;
    if (!terms || terms.length === 0) {
      return className ? <span className={className}>{text}</span> : <>{text}</>;
    }
    const segments = splitHighlightSegments(text, terms);
    if (segments.length === 1 && !segments[0].match) {
      return className ? <span className={className}>{text}</span> : <>{text}</>;
    }
    return (
      <span className={className}>
        {segments.map((seg, idx) =>
          seg.match ? (
            <mark
              key={idx}
              className="mh-search-mark bg-amber-300/60 dark:bg-amber-400/30 text-inherit rounded-[3px] px-[1.5px] -mx-[0.5px] font-medium"
            >
              {seg.text}
            </mark>
          ) : (
            <React.Fragment key={idx}>{seg.text}</React.Fragment>
          )
        )}
      </span>
    );
  }
);
SearchHighlightText.displayName = 'SearchHighlightText';
