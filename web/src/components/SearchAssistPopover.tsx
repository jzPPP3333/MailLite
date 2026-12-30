import React from 'react';
import { Bookmark, Clock, CornerDownLeft, Sparkles, Trash2, X } from 'lucide-react';
import type { SavedSearch } from '../api/client';
import { useI18n } from '../i18n';
import {
  QUICK_SEARCH_CHIPS,
  hasSearchOperatorToken,
  type SearchSuggestionItem,
} from '../utils/searchQuery';

interface SearchAssistPopoverProps {
  open: boolean;
  query: string;
  suggestions: SearchSuggestionItem[];
  activeSuggestionIndex: number;
  recentSearches: string[];
  savedSearches?: SavedSearch[];
  onApplySuggestion: (item: SearchSuggestionItem) => void;
  onToggleQuickChip: (token: string, group?: 'date') => void;
  onSelectHistory: (q: string) => void;
  onRemoveHistory: (q: string) => void;
  onClearHistory: () => void;
  onSelectSavedSearch?: (item: SavedSearch) => void;
}

/**
 * 渐进式披露搜索辅助面板：仅在搜索框聚焦时轻量展示自动补全、一键筛选芯片、最近搜索与已保存搜索。
 */
export const SearchAssistPopover: React.FC<SearchAssistPopoverProps> = ({
  open,
  query,
  suggestions,
  activeSuggestionIndex,
  recentSearches,
  savedSearches = [],
  onApplySuggestion,
  onToggleQuickChip,
  onSelectHistory,
  onRemoveHistory,
  onClearHistory,
  onSelectSavedSearch,
}) => {
  const { tr } = useI18n();
  if (!open) return null;

  const hasSuggestions = suggestions.length > 0;
  const visibleHistory = !hasSuggestions
    ? recentSearches.filter(
        (h) => !query.trim() || h.toLowerCase().includes(query.trim().toLowerCase())
      )
    : [];
  const visibleSaved = !hasSuggestions
    ? savedSearches
        .filter(
          (s) =>
            !query.trim() ||
            s.name.toLowerCase().includes(query.trim().toLowerCase()) ||
            s.query.toLowerCase().includes(query.trim().toLowerCase())
        )
        .slice(0, 4)
    : [];

  return (
    <div
      data-search-assist-popover="1"
      onMouseDown={(e) => {
        // 阻止点击面板按钮导致输入框失焦收起
        e.preventDefault();
      }}
      className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 rounded-2xl bg-white/96 dark:bg-[#222226]/96 backdrop-blur-xl border border-black/[0.09] dark:border-white/[0.11] shadow-[0_14px_34px_-10px_rgba(15,23,42,0.22)] dark:shadow-[0_18px_40px_-10px_rgba(0,0,0,0.62)] overflow-hidden"
    >
      {/* 1. 算子 / 联系人自动补全建议 */}
      {hasSuggestions && (
        <div className="p-1.5 border-b border-black/[0.06] dark:border-white/[0.07]">
          <div className="px-2 py-1 text-[10.5px] font-medium text-[#8A8780] dark:text-[#8E8C86] flex items-center justify-between">
            <span>{tr('智能补全', 'Suggestions')}</span>
            <span className="font-mono text-[10px] opacity-80">↑↓ / Tab</span>
          </div>
          <div className="space-y-0.5">
            {suggestions.map((item, idx) => {
              const active = idx === activeSuggestionIndex;
              const isIdentityItem =
                item.id.startsWith('from:') || item.id.startsWith('account:');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onApplySuggestion(item)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-[#E8F2FF]'
                      : 'text-[#1C1B19] dark:text-[#ECEBE6] hover:bg-black/[0.045] dark:hover:bg-white/[0.07]'
                  }`}
                >
                  <span
                    data-privacy={isIdentityItem ? 'identity' : undefined}
                    className="text-[12px] font-mono truncate"
                  >
                    {item.label}
                  </span>
                  <span
                    data-privacy={isIdentityItem ? 'identity' : undefined}
                    className="text-[11px] text-[#7A7770] dark:text-[#96948E] truncate shrink-0 max-w-[46%] flex items-center gap-1"
                  >
                    <span className="truncate">{tr(item.hintZh, item.hintEn)}</span>
                    {active && <CornerDownLeft className="w-3 h-3 shrink-0 opacity-75" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. 一键快捷筛选芯片 */}
      <div className="px-2.5 py-2 border-b border-black/[0.055] dark:border-white/[0.06]">
        <div className="text-[10.5px] font-medium text-[#8A8780] dark:text-[#8E8C86] mb-1.5 flex items-center gap-1">
          <Sparkles className="w-3 h-3 opacity-80" />
          <span>{tr('快捷筛选', 'Quick filters')}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {QUICK_SEARCH_CHIPS.map((chip) => {
            const active = hasSearchOperatorToken(query, chip.token);
            return (
              <button
                key={chip.id}
                type="button"
                data-search-quick-chip={chip.id}
                aria-pressed={active}
                onClick={() => onToggleQuickChip(chip.token, chip.group)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                  active
                    ? 'bg-tg-accent/14 text-tg-accent-ink border-tg-accent/35 dark:bg-tg-accent/25 dark:text-[#9FD0FF] dark:border-tg-accent/45'
                    : 'bg-black/[0.035] text-[#484641] border-transparent hover:bg-black/[0.07] dark:bg-white/[0.06] dark:text-[#CBC9C2] dark:hover:bg-white/[0.11]'
                }`}
              >
                <span>{tr(chip.labelZh, chip.labelEn)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. 最近搜索历史 */}
      {visibleHistory.length > 0 && (
        <div className="p-1.5 border-b border-black/[0.055] dark:border-white/[0.06]">
          <div className="px-2 py-1 flex items-center justify-between text-[10.5px] font-medium text-[#8A8780] dark:text-[#8E8C86]">
            <span>{tr('最近搜索', 'Recent searches')}</span>
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex items-center gap-0.5 text-[10.5px] hover:text-[#1C1B19] dark:hover:text-white transition-colors cursor-pointer"
            >
              <Trash2 className="w-2.5 h-2.5" />
              <span>{tr('清空', 'Clear')}</span>
            </button>
          </div>
          <div className="space-y-0.5">
            {visibleHistory.slice(0, 5).map((item) => (
              <div
                key={item}
                className="group flex items-center gap-1 rounded-xl hover:bg-black/[0.045] dark:hover:bg-white/[0.07] transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onSelectHistory(item)}
                  className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left text-[12px] text-[#2B2A27] dark:text-[#E8E7E2] cursor-pointer"
                >
                  <Clock className="w-3 h-3 text-[#8E8B84] shrink-0" />
                  <span data-privacy="content" className="truncate">{item}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveHistory(item)}
                  aria-label={tr('移除历史记录', 'Remove recent search')}
                  className="p-1.5 mr-0.5 text-[#8E8B84] opacity-0 group-hover:opacity-100 hover:text-[#1C1B19] dark:hover:text-white transition-opacity cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. 已保存搜索快捷入口 */}
      {visibleSaved.length > 0 && onSelectSavedSearch && (
        <div className="p-1.5 border-b border-black/[0.055] dark:border-white/[0.06]">
          <div className="px-2 py-1 text-[10.5px] font-medium text-[#8A8780] dark:text-[#8E8C86]">
            {tr('已保存搜索', 'Saved searches')}
          </div>
          <div className="space-y-0.5">
            {visibleSaved.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectSavedSearch(item)}
                className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl text-left hover:bg-black/[0.045] dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Bookmark className="w-3 h-3 text-amber-500 shrink-0" />
                  <span
                    data-privacy="identity"
                    className="text-[12px] text-[#2B2A27] dark:text-[#E8E7E2] truncate"
                  >
                    {item.name}
                  </span>
                </span>
                <span
                  data-privacy="identity"
                  className="text-[10.5px] font-mono text-[#8A8780] dark:text-[#8E8C86] truncate max-w-[44%]"
                >
                  {item.query}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 5. 极简语法提示底栏 */}
      <div className="px-3 py-1.5 bg-black/[0.02] dark:bg-white/[0.025] text-[10.5px] text-[#8A8780] dark:text-[#86847E] flex items-center justify-between gap-2">
        <span className="truncate">
          {tr(
            '支持 from: · has: · newer_than:7d · OR · -排除 · 译文与备注名',
            'Supports from: · has: · newer_than:7d · OR · -exclude · translations'
          )}
        </span>
      </div>
    </div>
  );
};
