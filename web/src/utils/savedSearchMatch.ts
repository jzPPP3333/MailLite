import type { MailFilter, SavedSearch } from '../api/client';

/**
 * 在当前账号范围与当前过滤器下查找与输入条件完全一致的已保存搜索。
 * 只做精确范围匹配，绝不跨邮箱/跨过滤器回退匹配同名或同关键词搜索，
 * 避免经典视图的快捷保存切换误删其他邮箱下的保存搜索。
 */
export function findMatchingSavedSearch(
  savedSearches: SavedSearch[],
  rawQuery: string,
  accountId: number,
  filter: MailFilter
): SavedSearch | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return null;
  return (
    savedSearches.find(
      (s) =>
        s.query.trim().toLowerCase() === q &&
        (s.account_id || 0) === accountId &&
        (s.filter || 'all') === filter
    ) || null
  );
}
