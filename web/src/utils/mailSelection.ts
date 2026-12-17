export interface SelectableMailItem {
  id: number;
  is_read: boolean;
  is_starred: boolean;
  direction?: string;
  has_attachments?: boolean;
  otp_code?: string;
  from_address?: string;
  to_address?: string;
  sender_key?: string;
}

export interface MailSelectionSummary {
  totalCount: number;
  selectedCount: number;
  allSelected: boolean;
  selectedIds: number[];
  inboundSelectedIds: number[];
  unreadSelectedIds: number[];
  readSelectedIds: number[];
  starredSelectedIds: number[];
  unstarredSelectedIds: number[];
  attachmentSelectedIds: number[];
  selectedSenderKeys: string[];
  selectedOtpCodes: string[];
  selectedAddresses: string[];
  primaryReadAction: 'mark_read' | 'mark_unread';
  primaryStarAction: 'star' | 'unstar';
}

export interface SelectableThreadItem {
  sender_key: string;
  unread_count: number;
  is_pinned?: boolean;
  is_muted?: boolean;
  is_archived?: boolean;
  is_blocked?: boolean;
}

export interface ThreadSelectionSummary {
  totalCount: number;
  selectedCount: number;
  allSelected: boolean;
  selectedKeys: string[];
  unreadSelectedKeys: string[];
  unpinnedSelectedKeys: string[];
  pinnedSelectedKeys: string[];
  unmutedSelectedKeys: string[];
  mutedSelectedKeys: string[];
  unarchivedSelectedKeys: string[];
  archivedSelectedKeys: string[];
  primaryPinAction: 'pin' | 'unpin';
  primaryMuteAction: 'mute' | 'unmute';
  primaryArchiveAction: 'archive' | 'unarchive';
}

function isValidMailId(id: number): boolean {
  return Number.isFinite(id) && id > 0;
}

function isInbound(message: SelectableMailItem): boolean {
  return message.direction !== 'outbound';
}

function normalizeThreadKey(key: string): string {
  return typeof key === 'string' ? key.trim().toLowerCase() : '';
}

function resolveMessageSenderKey(message: SelectableMailItem): string {
  const explicit = normalizeThreadKey(message.sender_key || '');
  if (explicit) {
    return explicit;
  }
  const raw = isInbound(message) ? message.from_address : message.to_address;
  return normalizeThreadKey(raw || '');
}

function resolveMessageAddress(message: SelectableMailItem): string {
  const raw = isInbound(message) ? message.from_address : message.to_address;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function toggleMailSelectionId(selectedIds: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set<number>();
  for (const existing of selectedIds) {
    if (isValidMailId(existing)) {
      next.add(existing);
    }
  }
  if (!isValidMailId(id)) {
    return next;
  }
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export function selectMailIdRange(
  selectedIds: ReadonlySet<number>,
  orderedIds: readonly number[],
  anchorId: number | null,
  targetId: number
): Set<number> {
  const anchorIndex = anchorId == null ? -1 : orderedIds.indexOf(anchorId);
  const targetIndex = orderedIds.indexOf(targetId);
  if (anchorId == null || anchorIndex < 0 || targetIndex < 0) {
    return toggleMailSelectionId(selectedIds, targetId);
  }
  const next = new Set<number>();
  for (const existing of selectedIds) {
    if (isValidMailId(existing)) {
      next.add(existing);
    }
  }
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  for (let i = start; i <= end; i += 1) {
    const id = orderedIds[i];
    if (isValidMailId(id)) {
      next.add(id);
    }
  }
  return next;
}

export function pruneSelectedMailIds(
  selectedIds: ReadonlySet<number>,
  visibleIds: readonly number[]
): Set<number> {
  const visible = new Set<number>();
  for (const id of visibleIds) {
    if (isValidMailId(id)) {
      visible.add(id);
    }
  }
  const next = new Set<number>();
  for (const id of selectedIds) {
    if (visible.has(id)) {
      next.add(id);
    }
  }
  return next;
}

export function toggleSelectAllMailIds(
  selectedIds: ReadonlySet<number>,
  visibleIds: readonly number[]
): Set<number> {
  const validVisible: number[] = [];
  const seen = new Set<number>();
  for (const id of visibleIds) {
    if (!isValidMailId(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    validVisible.push(id);
  }
  if (validVisible.length === 0) {
    return new Set<number>();
  }
  const allSelected = validVisible.every((id) => selectedIds.has(id));
  if (allSelected) {
    return new Set<number>();
  }
  return new Set<number>(validVisible);
}

export function selectUnreadMailIds(messages: readonly SelectableMailItem[]): Set<number> {
  const next = new Set<number>();
  for (const message of messages) {
    if (isValidMailId(message.id) && isInbound(message) && !message.is_read) {
      next.add(message.id);
    }
  }
  return next;
}

export function invertMailSelectionIds(
  selectedIds: ReadonlySet<number>,
  visibleIds: readonly number[]
): Set<number> {
  const visible: number[] = [];
  const seen = new Set<number>();
  for (const id of visibleIds) {
    if (!isValidMailId(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    visible.push(id);
  }
  const next = new Set<number>();
  for (const id of visible) {
    if (!selectedIds.has(id)) {
      next.add(id);
    }
  }
  return next;
}

export function selectStarredMailIds(messages: readonly SelectableMailItem[]): Set<number> {
  const next = new Set<number>();
  for (const message of messages) {
    if (isValidMailId(message.id) && message.is_starred) {
      next.add(message.id);
    }
  }
  return next;
}

export function selectAttachmentMailIds(messages: readonly SelectableMailItem[]): Set<number> {
  const next = new Set<number>();
  for (const message of messages) {
    if (isValidMailId(message.id) && message.has_attachments) {
      next.add(message.id);
    }
  }
  return next;
}

export function summarizeMailSelection(
  selectedIds: ReadonlySet<number>,
  messages: readonly SelectableMailItem[]
): MailSelectionSummary {
  const selected: SelectableMailItem[] = [];
  const seen = new Set<number>();
  for (const message of messages) {
    if (seen.has(message.id) || !selectedIds.has(message.id)) {
      continue;
    }
    seen.add(message.id);
    selected.push(message);
  }

  const totalCount = messages.length;
  const selectedIdList = selected.map((m) => m.id);
  const inbound = selected.filter(isInbound);
  const inboundSelectedIds = inbound.map((m) => m.id);
  const unreadSelectedIds = inbound.filter((m) => !m.is_read).map((m) => m.id);
  const readSelectedIds = inbound.filter((m) => m.is_read).map((m) => m.id);
  const starredSelectedIds = selected.filter((m) => m.is_starred).map((m) => m.id);
  const unstarredSelectedIds = selected.filter((m) => !m.is_starred).map((m) => m.id);
  const attachmentSelectedIds = selected.filter((m) => m.has_attachments).map((m) => m.id);

  const senderKeySeen = new Set<string>();
  const selectedSenderKeys: string[] = [];
  const otpSeen = new Set<string>();
  const selectedOtpCodes: string[] = [];
  const addressSeen = new Set<string>();
  const selectedAddresses: string[] = [];
  for (const message of selected) {
    const senderKey = resolveMessageSenderKey(message);
    if (senderKey && !senderKeySeen.has(senderKey)) {
      senderKeySeen.add(senderKey);
      selectedSenderKeys.push(senderKey);
    }
    const otpCode = typeof message.otp_code === 'string' ? message.otp_code.trim() : '';
    if (otpCode && !otpSeen.has(otpCode)) {
      otpSeen.add(otpCode);
      selectedOtpCodes.push(otpCode);
    }
    const address = resolveMessageAddress(message);
    const addressKey = address.toLowerCase();
    if (address && !addressSeen.has(addressKey)) {
      addressSeen.add(addressKey);
      selectedAddresses.push(address);
    }
  }

  return {
    totalCount,
    selectedCount: selected.length,
    allSelected: totalCount > 0 && selected.length === totalCount,
    selectedIds: selectedIdList,
    inboundSelectedIds,
    unreadSelectedIds,
    readSelectedIds,
    starredSelectedIds,
    unstarredSelectedIds,
    attachmentSelectedIds,
    selectedSenderKeys,
    selectedOtpCodes,
    selectedAddresses,
    primaryReadAction: unreadSelectedIds.length > 0 ? 'mark_read' : 'mark_unread',
    primaryStarAction: unstarredSelectedIds.length > 0 ? 'star' : 'unstar',
  };
}

export function toggleThreadSelectionKey(
  selectedKeys: ReadonlySet<string>,
  key: string
): Set<string> {
  const next = new Set<string>();
  for (const existing of selectedKeys) {
    const normalized = normalizeThreadKey(existing);
    if (normalized) {
      next.add(normalized);
    }
  }
  const normalizedKey = normalizeThreadKey(key);
  if (!normalizedKey) {
    return next;
  }
  if (next.has(normalizedKey)) {
    next.delete(normalizedKey);
  } else {
    next.add(normalizedKey);
  }
  return next;
}

export function selectThreadKeyRange(
  selectedKeys: ReadonlySet<string>,
  orderedKeys: readonly string[],
  anchorKey: string | null,
  targetKey: string
): Set<string> {
  const normalizedOrdered = orderedKeys.map(normalizeThreadKey);
  const normalizedAnchor = anchorKey == null ? '' : normalizeThreadKey(anchorKey);
  const normalizedTarget = normalizeThreadKey(targetKey);
  const anchorIndex = normalizedAnchor ? normalizedOrdered.indexOf(normalizedAnchor) : -1;
  const targetIndex = normalizedTarget ? normalizedOrdered.indexOf(normalizedTarget) : -1;
  if (anchorKey == null || anchorIndex < 0 || targetIndex < 0) {
    return toggleThreadSelectionKey(selectedKeys, targetKey);
  }
  const next = new Set<string>();
  for (const existing of selectedKeys) {
    const normalized = normalizeThreadKey(existing);
    if (normalized) {
      next.add(normalized);
    }
  }
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  for (let i = start; i <= end; i += 1) {
    const key = normalizedOrdered[i];
    if (key) {
      next.add(key);
    }
  }
  return next;
}

export function pruneSelectedThreadKeys(
  selectedKeys: ReadonlySet<string>,
  visibleKeys: readonly string[]
): Set<string> {
  const visible = new Set<string>();
  for (const key of visibleKeys) {
    const normalized = normalizeThreadKey(key);
    if (normalized) {
      visible.add(normalized);
    }
  }
  const next = new Set<string>();
  for (const key of selectedKeys) {
    const normalized = normalizeThreadKey(key);
    if (normalized && visible.has(normalized)) {
      next.add(normalized);
    }
  }
  return next;
}

export function toggleSelectAllThreadKeys(
  selectedKeys: ReadonlySet<string>,
  visibleKeys: readonly string[]
): Set<string> {
  const validVisible: string[] = [];
  const seen = new Set<string>();
  for (const key of visibleKeys) {
    const normalized = normalizeThreadKey(key);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    validVisible.push(normalized);
  }
  if (validVisible.length === 0) {
    return new Set<string>();
  }
  const allSelected = validVisible.every((key) => selectedKeys.has(key));
  if (allSelected) {
    return new Set<string>();
  }
  return new Set<string>(validVisible);
}

export function selectUnreadThreadKeys(threads: readonly SelectableThreadItem[]): Set<string> {
  const next = new Set<string>();
  for (const thread of threads) {
    const key = normalizeThreadKey(thread.sender_key);
    if (key && thread.unread_count > 0) {
      next.add(key);
    }
  }
  return next;
}

export function invertThreadSelectionKeys(
  selectedKeys: ReadonlySet<string>,
  visibleKeys: readonly string[]
): Set<string> {
  const validVisible: string[] = [];
  const seen = new Set<string>();
  for (const key of visibleKeys) {
    const normalized = normalizeThreadKey(key);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    validVisible.push(normalized);
  }
  const next = new Set<string>();
  for (const key of validVisible) {
    if (!selectedKeys.has(key)) {
      next.add(key);
    }
  }
  return next;
}

export function summarizeThreadSelection(
  selectedKeys: ReadonlySet<string>,
  threads: readonly SelectableThreadItem[]
): ThreadSelectionSummary {
  const selected: SelectableThreadItem[] = [];
  const seen = new Set<string>();
  for (const thread of threads) {
    const key = normalizeThreadKey(thread.sender_key);
    if (!key || seen.has(key) || !selectedKeys.has(key)) {
      continue;
    }
    seen.add(key);
    selected.push(thread);
  }

  const totalCount = threads.length;
  const selectedKeyList = selected.map((t) => normalizeThreadKey(t.sender_key));
  const unreadSelectedKeys = selected
    .filter((t) => t.unread_count > 0)
    .map((t) => normalizeThreadKey(t.sender_key));
  const unpinnedSelectedKeys = selected
    .filter((t) => !t.is_pinned)
    .map((t) => normalizeThreadKey(t.sender_key));
  const pinnedSelectedKeys = selected
    .filter((t) => !!t.is_pinned)
    .map((t) => normalizeThreadKey(t.sender_key));
  const unmutedSelectedKeys = selected
    .filter((t) => !t.is_muted)
    .map((t) => normalizeThreadKey(t.sender_key));
  const mutedSelectedKeys = selected
    .filter((t) => !!t.is_muted)
    .map((t) => normalizeThreadKey(t.sender_key));
  const unarchivedSelectedKeys = selected
    .filter((t) => !t.is_archived)
    .map((t) => normalizeThreadKey(t.sender_key));
  const archivedSelectedKeys = selected
    .filter((t) => !!t.is_archived)
    .map((t) => normalizeThreadKey(t.sender_key));

  return {
    totalCount,
    selectedCount: selected.length,
    allSelected: totalCount > 0 && selected.length === totalCount,
    selectedKeys: selectedKeyList,
    unreadSelectedKeys,
    unpinnedSelectedKeys,
    pinnedSelectedKeys,
    unmutedSelectedKeys,
    mutedSelectedKeys,
    unarchivedSelectedKeys,
    archivedSelectedKeys,
    primaryPinAction: unpinnedSelectedKeys.length > 0 ? 'pin' : 'unpin',
    primaryMuteAction: unmutedSelectedKeys.length > 0 ? 'mute' : 'unmute',
    primaryArchiveAction: unarchivedSelectedKeys.length > 0 ? 'archive' : 'unarchive',
  };
}