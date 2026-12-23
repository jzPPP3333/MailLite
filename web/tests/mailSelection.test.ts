import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  toggleMailSelectionId,
  selectMailIdRange,
  pruneSelectedMailIds,
  toggleSelectAllMailIds,
  selectUnreadMailIds,
  summarizeMailSelection,
  type SelectableMailItem,
} from '../src/utils/mailSelection.ts';

test('toggleMailSelectionId 单选切换且不可变', () => {
  const base = new Set<number>([1, 2]);
  const added = toggleMailSelectionId(base, 3);
  assert.deepEqual([...base], [1, 2]);
  assert.deepEqual([...added].sort((a, b) => a - b), [1, 2, 3]);
  const removed = toggleMailSelectionId(added, 2);
  assert.deepEqual([...removed].sort((a, b) => a - b), [1, 3]);
  // 非法 id 被过滤忽略
  const invalid = toggleMailSelectionId(new Set([1]), 0);
  assert.deepEqual([...invalid], [1]);
  const invalidNeg = toggleMailSelectionId(new Set([1]), -5);
  assert.deepEqual([...invalidNeg], [1]);
  const invalidNaN = toggleMailSelectionId(new Set([1]), Number.NaN);
  assert.deepEqual([...invalidNaN], [1]);
});

test('selectMailIdRange 支持正向与反向 Shift 连选', () => {
  const ordered = [10, 20, 30, 40, 50];
  const forward = selectMailIdRange(new Set([10]), ordered, 10, 40);
  assert.deepEqual([...forward].sort((a, b) => a - b), [10, 20, 30, 40]);
  const backward = selectMailIdRange(new Set<number>(), ordered, 40, 20);
  assert.deepEqual([...backward].sort((a, b) => a - b), [20, 30, 40]);
  const single = selectMailIdRange(new Set<number>(), ordered, 30, 30);
  assert.deepEqual([...single], [30]);
});

test('selectMailIdRange 失效锚点回退为单选切换', () => {
  const ordered = [10, 20, 30];
  const fallback = selectMailIdRange(new Set([10]), ordered, 999, 30);
  assert.deepEqual([...fallback].sort((a, b) => a - b), [10, 30]);
  const nullAnchor = selectMailIdRange(new Set([10]), ordered, null, 30);
  assert.deepEqual([...nullAnchor].sort((a, b) => a - b), [10, 30]);
  const targetMissing = selectMailIdRange(new Set([10]), ordered, 10, 99);
  assert.deepEqual([...targetMissing].sort((a, b) => a - b), [10, 99]);
});

test('pruneSelectedMailIds 列表刷新剪除失效项', () => {
  const pruned = pruneSelectedMailIds(new Set([1, 2, 3]), [2, 3, 4]);
  assert.deepEqual([...pruned].sort((a, b) => a - b), [2, 3]);
});

test('toggleSelectAllMailIds 全选与反选', () => {
  const visible = [1, 2, 3];
  const all = toggleSelectAllMailIds(new Set([1]), visible);
  assert.deepEqual([...all].sort((a, b) => a - b), [1, 2, 3]);
  const cleared = toggleSelectAllMailIds(all, visible);
  assert.equal(cleared.size, 0);
  const emptyVisible = toggleSelectAllMailIds(new Set(), []);
  assert.equal(emptyVisible.size, 0);
});

test('selectUnreadMailIds 仅选未读入站邮件并排除出站', () => {
  const messages: SelectableMailItem[] = [
    { id: 1, is_read: false, is_starred: false, direction: 'inbound' },
    { id: 2, is_read: true, is_starred: false, direction: 'inbound' },
    { id: 3, is_read: false, is_starred: false, direction: 'outbound' },
    { id: 4, is_read: false, is_starred: true },
  ];
  const unread = selectUnreadMailIds(messages);
  assert.deepEqual([...unread].sort((a, b) => a - b), [1, 4]);
});

test('summarizeMailSelection 汇总顺序与动作推荐', () => {
  const messages: SelectableMailItem[] = [
    { id: 1, is_read: false, is_starred: true, direction: 'inbound' },
    { id: 2, is_read: true, is_starred: false, direction: 'inbound' },
    { id: 3, is_read: false, is_starred: false, direction: 'outbound' },
    { id: 4, is_read: true, is_starred: true, direction: 'inbound' },
  ];
  const summary = summarizeMailSelection(new Set([4, 2, 3, 1, 99]), messages);
  assert.equal(summary.totalCount, 4);
  assert.equal(summary.selectedCount, 4);
  assert.equal(summary.allSelected, true);
  assert.deepEqual(summary.selectedIds, [1, 2, 3, 4]);
  assert.deepEqual(summary.inboundSelectedIds, [1, 2, 4]);
  assert.deepEqual(summary.unreadSelectedIds, [1]);
  assert.deepEqual(summary.readSelectedIds, [2, 4]);
  assert.deepEqual(summary.starredSelectedIds, [1, 4]);
  assert.deepEqual(summary.unstarredSelectedIds, [2, 3]);
  assert.equal(summary.primaryReadAction, 'mark_read');
  assert.equal(summary.primaryStarAction, 'star');

  // 仅选中已读入站邮件时推荐 mark_unread
  const onlyRead = summarizeMailSelection(new Set([2, 4]), messages);
  assert.equal(onlyRead.selectedCount, 2);
  assert.equal(onlyRead.allSelected, false);
  assert.equal(onlyRead.primaryReadAction, 'mark_unread');
  assert.equal(onlyRead.primaryStarAction, 'star');

  // 仅选中全部已加星标邮件时推荐 unstar
  const onlyStarred = summarizeMailSelection(new Set([1, 4]), messages);
  assert.equal(onlyStarred.primaryStarAction, 'unstar');

  // 出站邮件不计入已读/未读动作统计
  const outboundOnly = summarizeMailSelection(new Set([3]), messages);
  assert.deepEqual(outboundOnly.inboundSelectedIds, []);
  assert.deepEqual(outboundOnly.unreadSelectedIds, []);
  assert.deepEqual(outboundOnly.readSelectedIds, []);
  assert.equal(outboundOnly.primaryReadAction, 'mark_unread');

  // 空列表 allSelected 为 false
  const empty = summarizeMailSelection(new Set(), []);
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.selectedCount, 0);
  assert.equal(empty.allSelected, false);
});
import {
  invertMailSelectionIds,
  selectStarredMailIds,
  selectAttachmentMailIds,
  toggleThreadSelectionKey,
  selectThreadKeyRange,
  pruneSelectedThreadKeys,
  toggleSelectAllThreadKeys,
  selectUnreadThreadKeys,
  invertThreadSelectionKeys,
  summarizeThreadSelection,
  type SelectableThreadItem,
} from '../src/utils/mailSelection.ts';

test('invertMailSelectionIds 在可见集合内反选并忽略非法 ID', () => {
  const inverted = invertMailSelectionIds(new Set([2, 99]), [1, 2, 3, 3, 0, -4]);
  assert.deepEqual([...inverted].sort((a, b) => a - b), [1, 3]);
  const emptyVisible = invertMailSelectionIds(new Set([1, 2]), []);
  assert.equal(emptyVisible.size, 0);
  const allSelected = invertMailSelectionIds(new Set([1, 2]), [1, 2]);
  assert.equal(allSelected.size, 0);
});

test('selectStarredMailIds 与 selectAttachmentMailIds 快捷选择', () => {
  const messages: SelectableMailItem[] = [
    { id: 1, is_read: false, is_starred: true, has_attachments: true },
    { id: 2, is_read: true, is_starred: false, has_attachments: false },
    { id: 3, is_read: false, is_starred: true, has_attachments: undefined },
    { id: 0, is_read: false, is_starred: true, has_attachments: true },
  ];
  assert.deepEqual([...selectStarredMailIds(messages)].sort((a, b) => a - b), [1, 3]);
  assert.deepEqual([...selectAttachmentMailIds(messages)].sort((a, b) => a - b), [1]);
});

test('summarizeMailSelection 提取附件、发件人、验证码与地址字段', () => {
  const messages: SelectableMailItem[] = [
    {
      id: 1,
      is_read: false,
      is_starred: false,
      direction: 'inbound',
      has_attachments: true,
      otp_code: ' 123456 ',
      from_address: 'Alice@Example.com',
      sender_key: ' Alice@Example.com ',
    },
    {
      id: 2,
      is_read: false,
      is_starred: false,
      direction: 'inbound',
      has_attachments: false,
      otp_code: '123456',
      from_address: ' alice@example.com ',
    },
    {
      id: 3,
      is_read: true,
      is_starred: true,
      direction: 'outbound',
      has_attachments: true,
      otp_code: '654321',
      from_address: 'me@example.com',
      to_address: 'Bob@Example.com',
    },
    {
      id: 4,
      is_read: false,
      is_starred: false,
      direction: 'inbound',
      from_address: 'carol@example.com',
      otp_code: '   ',
    },
  ];
  const summary = summarizeMailSelection(new Set([1, 2, 3, 4]), messages);
  assert.deepEqual(summary.attachmentSelectedIds, [1, 3]);
  assert.deepEqual(summary.selectedSenderKeys, ['alice@example.com', 'bob@example.com', 'carol@example.com']);
  assert.deepEqual(summary.selectedOtpCodes, ['123456', '654321']);
  assert.deepEqual(summary.selectedAddresses, ['Alice@Example.com', 'Bob@Example.com', 'carol@example.com']);
});

test('ThreadSelection 基础切换、连选、剪除与全选', () => {
  const base = new Set(['a@example.com']);
  const added = toggleThreadSelectionKey(base, ' B@Example.com ');
  assert.deepEqual([...base], ['a@example.com']);
  assert.deepEqual([...added].sort(), ['a@example.com', 'b@example.com']);
  assert.deepEqual([...toggleThreadSelectionKey(base, 'a@example.com')], []);

  const ordered = ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'];
  const range = selectThreadKeyRange(new Set(['a@example.com']), ordered, 'a@example.com', 'c@example.com');
  assert.deepEqual([...range].sort(), ['a@example.com', 'b@example.com', 'c@example.com']);
  const backward = selectThreadKeyRange(new Set(), ordered, 'c@example.com', 'b@example.com');
  assert.deepEqual([...backward].sort(), ['b@example.com', 'c@example.com']);
  const fallback = selectThreadKeyRange(new Set(['a@example.com']), ordered, 'missing', 'c@example.com');
  assert.deepEqual([...fallback].sort(), ['a@example.com', 'c@example.com']);

  const pruned = pruneSelectedThreadKeys(new Set(['a@example.com', 'b@example.com']), ['B@Example.com', 'c@example.com']);
  assert.deepEqual([...pruned], ['b@example.com']);

  const all = toggleSelectAllThreadKeys(new Set(['a@example.com']), ['a@example.com', 'b@example.com']);
  assert.deepEqual([...all].sort(), ['a@example.com', 'b@example.com']);
  const cleared = toggleSelectAllThreadKeys(all, ['a@example.com', 'b@example.com']);
  assert.equal(cleared.size, 0);
});

test('ThreadSelection 未读选择、反选与汇总动作推荐', () => {
  const threads: SelectableThreadItem[] = [
    { sender_key: 'a@example.com', unread_count: 2, is_pinned: true, is_muted: false, is_archived: false },
    { sender_key: 'b@example.com', unread_count: 0, is_pinned: false, is_muted: true, is_archived: true },
    { sender_key: 'c@example.com', unread_count: 1, is_pinned: false, is_muted: false, is_archived: true },
    { sender_key: 'd@example.com', unread_count: 0, is_pinned: true, is_muted: true, is_archived: false },
  ];
  const unread = selectUnreadThreadKeys(threads);
  assert.deepEqual([...unread].sort(), ['a@example.com', 'c@example.com']);

  const inverted = invertThreadSelectionKeys(new Set(['a@example.com', 'z@example.com']), ['a@example.com', 'b@example.com', 'c@example.com']);
  assert.deepEqual([...inverted].sort(), ['b@example.com', 'c@example.com']);

  const all = summarizeThreadSelection(
    new Set(['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']),
    threads
  );
  assert.equal(all.totalCount, 4);
  assert.equal(all.selectedCount, 4);
  assert.equal(all.allSelected, true);
  assert.deepEqual(all.selectedKeys, ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']);
  assert.deepEqual(all.unreadSelectedKeys, ['a@example.com', 'c@example.com']);
  assert.deepEqual(all.pinnedSelectedKeys, ['a@example.com', 'd@example.com']);
  assert.deepEqual(all.unpinnedSelectedKeys, ['b@example.com', 'c@example.com']);
  assert.deepEqual(all.mutedSelectedKeys, ['b@example.com', 'd@example.com']);
  assert.deepEqual(all.unmutedSelectedKeys, ['a@example.com', 'c@example.com']);
  assert.deepEqual(all.archivedSelectedKeys, ['b@example.com', 'c@example.com']);
  assert.deepEqual(all.unarchivedSelectedKeys, ['a@example.com', 'd@example.com']);
  assert.equal(all.primaryPinAction, 'pin');
  assert.equal(all.primaryMuteAction, 'mute');
  assert.equal(all.primaryArchiveAction, 'archive');

  // 仅选中已置顶/已静音/已归档的 a 与 b? a: pinned, unmuted, unarchived; d: pinned, muted, unarchived
  const pinnedMuted = summarizeThreadSelection(new Set(['a@example.com', 'd@example.com']), threads);
  assert.equal(pinnedMuted.primaryPinAction, 'unpin');
  assert.equal(pinnedMuted.primaryMuteAction, 'mute');
  assert.equal(pinnedMuted.primaryArchiveAction, 'archive');

  const mutedArchived = summarizeThreadSelection(new Set(['b@example.com']), threads);
  assert.equal(mutedArchived.primaryPinAction, 'pin');
  assert.equal(mutedArchived.primaryMuteAction, 'unmute');
  assert.equal(mutedArchived.primaryArchiveAction, 'unarchive');
  assert.equal(mutedArchived.allSelected, false);
});

test('经典三栏顶栏常驻一键已读且 Web 端手机窄屏顶栏精简收拢', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(path.resolve(dir, '../src/components/MessageList.tsx'), 'utf8');
  const topbarStart = src.indexOf('classic-list-topbar');
  const filterbarStart = src.indexOf('classic-list-filterbar');
  assert.ok(topbarStart > 0 && filterbarStart > topbarStart);
  const topbarSrc = src.slice(topbarStart, filterbarStart);

  // 桌面端与 Web 端手机窄屏顶栏均直接渲染一键已读，不再按 isContactListMode 切回多选槽位
  assert.equal(
    topbarSrc.includes('(isContactListMode || !canSwitchListView) && onMarkAllRead'),
    false,
    '顶栏一键已读不应仅限于联系人或不可切换视图时才显示'
  );
  assert.ok(
    (topbarSrc.match(/onClick=\{onMarkAllRead\}/g) || []).length >= 2,
    '桌面三栏与 Web 端手机窄屏顶栏都应常驻一键已读按钮'
  );
  // Web 端手机窄屏顶栏不再直接平铺独立 LangSwitchButton，而是收拢进更多菜单
  assert.equal(
    topbarSrc.includes('<LangSwitchButton'),
    false,
    'Web 端手机窄屏顶栏不应再直接堆叠语言按钮导致标题被挤压截断'
  );
  assert.ok(
    topbarSrc.includes('mobileMoreBtnRef'),
    'Web 端手机窄屏顶栏应提供更多操作菜单收拢低频项'
  );
});

test('经典三栏详情右栏（单封与聚合）顶栏启用容器查询并隔离防重叠', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const detailSrc = readFileSync(path.resolve(dir, '../src/components/MessageDetail.tsx'), 'utf8');
  const threadSrc = readFileSync(path.resolve(dir, '../src/components/ClassicContactThreadView.tsx'), 'utf8');

  const detailTopbarMatch = detailSrc.match(/classic-detail-topbar[\s\S]*?moreMenuRef/);
  assert.ok(detailTopbarMatch, 'MessageDetail 应包含 classic-detail-topbar 顶栏区域');
  const detailTopbar = detailTopbarMatch[0];
  assert.ok(detailTopbar.includes('@container'), 'MessageDetail 顶栏应启用 @container 按右栏净宽自适应');
  assert.ok(
    /classic-detail-topbar[\s\S]*?<div className="[^"]*shrink-0[^"]*">/.test(detailTopbar),
    'MessageDetail 顶栏左侧容器应锁定 shrink-0 避免被压窄溢出撞上右侧回复键'
  );
  assert.ok(detailTopbar.includes('hidden @[460px]:inline'), 'MessageDetail 回复按钮文字应在窄容器自动收为紧凑图标');
  assert.ok(detailTopbar.includes('hidden @[580px]:inline'), 'MessageDetail 移动端返回按钮文字应在窄屏自动收为箭头图标');

  const threadTopbarMatch = threadSrc.match(/classic-detail-topbar[\s\S]*?moreMenuRef/);
  assert.ok(threadTopbarMatch, 'ClassicContactThreadView 应包含 classic-detail-topbar 顶栏区域');
  const threadTopbar = threadTopbarMatch[0];
  assert.ok(threadTopbar.includes('@container'), 'ClassicContactThreadView 顶栏应启用 @container 按右栏净宽自适应');
  assert.ok(
    /classic-detail-topbar[\s\S]*?<div className="[^"]*overflow-hidden[^"]*">/.test(threadTopbar),
    'ClassicContactThreadView 顶栏左侧容器应启用 overflow-hidden 作为防重叠底线'
  );
  assert.ok(
    threadTopbar.includes('hidden @[560px]:flex'),
    'ClassicContactThreadView 联系人摘要应按容器宽度（而非视口宽度 sm:）决定显隐'
  );
  assert.ok(threadTopbar.includes('hidden @[460px]:inline'), 'ClassicContactThreadView 回复按钮文字应在窄容器自动收为紧凑图标');
});
