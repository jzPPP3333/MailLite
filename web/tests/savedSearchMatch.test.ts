import assert from 'node:assert/strict';
import type { SavedSearch } from '../src/api/client.ts';
import { findMatchingSavedSearch } from '../src/utils/savedSearchMatch.ts';

function makeSaved(overrides: Partial<SavedSearch> = {}): SavedSearch {
  return {
    id: 1,
    name: 'invoice',
    query: 'invoice',
    account_id: 0,
    filter: 'all',
    pinned: false,
    sort_order: 1,
    created_at: '2026-12-24T00:00:00Z',
    updated_at: '2026-12-24T00:00:00Z',
    ...overrides,
  };
}

const searches: SavedSearch[] = [
  makeSaved({ id: 11, query: 'invoice', account_id: 2, filter: 'all' }),
  makeSaved({ id: 12, query: 'receipt', account_id: 1, filter: 'starred' }),
];

// 1. 当前账号与过滤器精确命中才返回，用于快捷取消保存
assert.equal(
  findMatchingSavedSearch(searches, ' Invoice ', 2, 'all')?.id,
  11
);

// 2. 同关键词但属于其他账号：不得跨邮箱回退匹配，否则快捷保存切换会误删其他邮箱的保存搜索
assert.equal(findMatchingSavedSearch(searches, 'invoice', 1, 'all'), null);
assert.equal(findMatchingSavedSearch(searches, 'invoice', 0, 'all'), null);

// 3. 同关键词但过滤器不同：同样不得误匹配
assert.equal(findMatchingSavedSearch(searches, 'receipt', 1, 'all'), null);
assert.equal(findMatchingSavedSearch(searches, 'receipt', 1, 'starred')?.id, 12);

// 4. 空查询不匹配任何保存搜索
assert.equal(findMatchingSavedSearch(searches, '   ', 2, 'all'), null);

console.log('savedSearchMatch tests passed');
