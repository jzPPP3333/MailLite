import assert from 'node:assert/strict';
import {
  formatOtpDisplayCode,
  resolveAccountToggleClick,
  resolveSidebarDisplayCounts,
  resolveSmartMailboxClick,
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

console.log('classicScope tests passed');
