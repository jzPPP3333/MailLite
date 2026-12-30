import assert from 'node:assert/strict';
import {
  formatOtpDisplayCode,
  mergeSenderAccountIds,
  resolveAccountToggleClick,
  resolveContactMessageListFilter,
  resolveContactRetentionOnScopeChange,
  resolveSidebarDisplayCounts,
  resolveSmartMailboxClick,
  shouldClearSelectedMessageOnScopeChange,
} from '../src/utils/classicScope.ts';
import type { Account, OverviewCounts } from '../src/api/client.ts';

// 1. 未选中账号时，点击左栏智能信箱看全部邮箱
assert.deepEqual(resolveSmartMailboxClick('unread', 0), {
  filter: 'unread',
  accountId: 0,
});
assert.deepEqual(resolveSmartMailboxClick('otp', 0), {
  filter: 'otp',
  accountId: 0,
});

// 2. 已选中账号时：
//    - 点击「全部收件」(all) 一步退出单邮箱限定回到全部邮箱；
//    - 首次点击其他专项智能信箱按当前选中账号筛选，再次点击同一已激活专项信箱退出单邮箱限定
assert.deepEqual(resolveSmartMailboxClick('all', 7, 'all', 0), {
  filter: 'all',
  accountId: 0,
});
assert.deepEqual(resolveSmartMailboxClick('all', 7, 'otp', 0), {
  filter: 'all',
  accountId: 0,
});
assert.deepEqual(resolveSmartMailboxClick('all', 7, 'all', 3), {
  filter: 'all',
  accountId: 0,
});
assert.deepEqual(resolveSmartMailboxClick('otp', 7, 'all', 0), {
  filter: 'otp',
  accountId: 7,
});
assert.deepEqual(resolveSmartMailboxClick('spam', 7, 'all', 0), {
  filter: 'spam',
  accountId: 7,
});
assert.deepEqual(resolveSmartMailboxClick('otp', 7, 'otp', 0), {
  filter: 'otp',
  accountId: 0,
});
assert.deepEqual(resolveSmartMailboxClick('otp', 7, 'otp', 5), {
  filter: 'otp',
  accountId: 7,
});

// 3. 点击账号可选中或再次点击取消回到全部邮箱，并保留当前智能信箱条件
assert.deepEqual(resolveAccountToggleClick(7, 0, 'unread'), {
  filter: 'unread',
  accountId: 7,
});
assert.deepEqual(resolveAccountToggleClick(7, 7, 'unread'), {
  filter: 'unread',
  accountId: 0,
});
assert.deepEqual(resolveAccountToggleClick(9, 7, 'otp'), {
  filter: 'otp',
  accountId: 9,
});
assert.deepEqual(resolveAccountToggleClick(7, 0, 'feedback'), {
  filter: 'all',
  accountId: 7,
});

// 4. 左栏智能信箱统计计数在全局与单账号间精确切换
const globalCounts: OverviewCounts = {
  total: 10,
  unread: 5,
  otp: 3,
  starred: 2,
  sent: 4,
  spam: 2,
  spam_unread: 1,
  feedback: 1,
  feedback_unread: 1,
};
const scopedAcc7: OverviewCounts = {
  total: 6,
  unread: 2,
  otp: 2,
  starred: 1,
  sent: 1,
  spam: 1,
  spam_unread: 0,
  feedback: 1,
  feedback_unread: 1,
};
const acc7 = {
  id: 7,
  total_count: 6,
  unread_count: 2,
} as Account;

assert.deepEqual(
  resolveSidebarDisplayCounts({
    globalCounts,
    scopedCounts: scopedAcc7,
    scopedAccountId: 7,
    selectedAccountId: 0,
    activeAccount: null,
  }),
  globalCounts
);

assert.deepEqual(
  resolveSidebarDisplayCounts({
    globalCounts,
    scopedCounts: scopedAcc7,
    scopedAccountId: 7,
    selectedAccountId: 7,
    activeAccount: acc7,
  }),
  scopedAcc7
);

// 单账号切换尚未返回 scopedCounts 时，用 activeAccount 兜底，不误显示全局 10 封
const pendingFallback = resolveSidebarDisplayCounts({
  globalCounts,
  scopedCounts: scopedAcc7,
  scopedAccountId: 7,
  selectedAccountId: 8,
  activeAccount: { id: 8, total_count: 4, unread_count: 3 } as Account,
});
assert.equal(pendingFallback.total, 4);
assert.equal(pendingFallback.unread, 3);
assert.equal(pendingFallback.otp, 0);

// 5. 6 位验证码视觉分组显示
assert.equal(formatOtpDisplayCode('849206'), '849 206');
assert.equal(formatOtpDisplayCode('1234'), '1234');
assert.equal(formatOtpDisplayCode('AB1234'), 'AB1234');

// 6. 合并联系人所属邮箱 ID 集合：局部查询不覆盖已有全局 account_ids
assert.deepEqual(
  mergeSenderAccountIds({
    prevIds: [1, 2],
    incomingIds: [2],
    fallbackAccountId: 2,
    replaceAuthoritative: false,
  }),
  [1, 2]
);
assert.deepEqual(
  mergeSenderAccountIds({
    prevIds: [1, 2],
    incomingIds: [2, 3],
    replaceAuthoritative: true,
  }),
  [2, 3]
);
assert.deepEqual(
  mergeSenderAccountIds({
    prevIds: [1],
    incomingIds: undefined,
    fallbackAccountId: 4,
    replaceAuthoritative: false,
  }),
  [1, 4]
);

// 7. 切邮箱时按「是否共同拥有该联系人」决定保留或跳变
// 7.1 两个邮箱共同拥有（account_ids 含目标账号 2）→ 保留不跳变
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'account',
    nextFilter: 'all',
    nextAccountId: 2,
    hasActiveContact: true,
    contactAccountIds: [1, 2],
    contactAccountIdsAuthoritative: true,
  }),
  { keepContact: true, needsVerify: false }
);
// 7.2 目标邮箱不包含该联系人且数据权威 → 立即跳变
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'account',
    nextFilter: 'all',
    nextAccountId: 3,
    hasActiveContact: true,
    contactAccountIds: [1, 2],
    contactAccountIdsAuthoritative: true,
  }),
  { keepContact: false, needsVerify: false }
);
// 7.3 冷门联系人尚未掌握权威 account_ids → 乐观保留并触发异步核验
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'account',
    nextFilter: 'all',
    nextAccountId: 3,
    hasActiveContact: true,
    contactAccountIds: [1],
    contactAccountIdsAuthoritative: false,
  }),
  { keepContact: true, needsVerify: true }
);
// 7.4 切回全部邮箱（accountId = 0）→ 始终保留
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'clear_account',
    nextFilter: 'all',
    nextAccountId: 0,
    hasActiveContact: true,
    contactAccountIds: [1],
    contactAccountIdsAuthoritative: true,
  }),
  { keepContact: true, needsVerify: false }
);
// 7.5 智能信箱：点「全部收件」退出联系人；点专项智能信箱保留并二次过滤；点行动项/反馈退出
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'smart_mailbox',
    nextFilter: 'all',
    nextAccountId: 0,
    hasActiveContact: true,
    contactAccountIds: [1, 2],
    contactAccountIdsAuthoritative: true,
  }),
  { keepContact: false, needsVerify: false }
);
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'smart_mailbox',
    nextFilter: 'unread',
    nextAccountId: 2,
    hasActiveContact: true,
    contactAccountIds: [1, 2],
    contactAccountIdsAuthoritative: true,
  }),
  { keepContact: true, needsVerify: false }
);
assert.deepEqual(
  resolveContactRetentionOnScopeChange({
    source: 'smart_mailbox',
    nextFilter: 'tasks',
    nextAccountId: 2,
    hasActiveContact: true,
    contactAccountIds: [1, 2],
    contactAccountIdsAuthoritative: true,
  }),
  { keepContact: false, needsVerify: false }
);

// 8. 跨邮箱切换时清理旧邮件残影
assert.equal(
  shouldClearSelectedMessageOnScopeChange({
    prevAccountId: 1,
    nextAccountId: 2,
    currentMessageAccountId: 1,
    prevHasContact: true,
    nextHasContact: true,
  }),
  true
);
assert.equal(
  shouldClearSelectedMessageOnScopeChange({
    prevAccountId: 1,
    nextAccountId: 0,
    currentMessageAccountId: 1,
    prevHasContact: true,
    nextHasContact: true,
  }),
  false
);
assert.equal(
  shouldClearSelectedMessageOnScopeChange({
    prevAccountId: 1,
    nextAccountId: 3,
    currentMessageAccountId: 1,
    prevHasContact: true,
    nextHasContact: false,
  }),
  true
);
// 同账号（含全部邮箱 0 -> 0）退出联系人聚合时也必须清理旧邮件，避免右侧聚合视图反推旧联系人
assert.equal(
  shouldClearSelectedMessageOnScopeChange({
    prevAccountId: 0,
    nextAccountId: 0,
    currentMessageAccountId: 1,
    prevHasContact: true,
    nextHasContact: false,
  }),
  true
);
assert.equal(
  shouldClearSelectedMessageOnScopeChange({
    prevAccountId: 2,
    nextAccountId: 2,
    currentMessageAccountId: 2,
    prevHasContact: true,
    nextHasContact: false,
  }),
  true
);

// 9. 单联系人邮件目录允许专项智能信箱联合过滤
assert.equal(resolveContactMessageListFilter(true, 'unread'), 'unread');
assert.equal(resolveContactMessageListFilter(true, 'sent'), 'sent');
assert.equal(resolveContactMessageListFilter(true, 'spam'), 'spam');
assert.equal(resolveContactMessageListFilter(true, 'tasks'), 'all');
assert.equal(resolveContactMessageListFilter(false, 'tasks'), 'tasks');

console.log('classicScope tests passed');
