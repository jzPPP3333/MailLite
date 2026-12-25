// 关窗卸载或后台休眠后重开时，宿主用来重新加载并恢复“刚才在看的邮件/会话”的路由拼装。

export type ResumeChatTarget =
  | { kind: 'otp_bot' }
  | { kind: 'sender'; senderKey: string }
  | { kind: 'channel'; accountId: number }
  | null;

// buildTGResumeRoute 生成 /tg 可直接恢复的完整路由（与 parseInitialChatFromLocation 参数约定一致）。
export function buildTGResumeRoute(chat: ResumeChatTarget): string {
  if (!chat) return '/tg';
  const q = new URLSearchParams();
  if (chat.kind === 'sender' && chat.senderKey.trim()) {
    q.set('sender', chat.senderKey.trim().toLowerCase());
  } else if (chat.kind === 'channel' && Number.isFinite(chat.accountId) && chat.accountId > 0) {
    q.set('channel', String(Math.trunc(chat.accountId)));
  } else if (chat.kind === 'otp_bot') {
    q.set('chat', 'otp');
  } else {
    return '/tg';
  }
  return `/tg?${q.toString()}`;
}

// buildClassicResumeRoute 生成经典三栏可直接恢复指定邮件详情的路由（ui=classic 保证落回经典视图）。
export function buildClassicResumeRoute(selectedMessageId: number | null): string {
  if (selectedMessageId && Number.isInteger(selectedMessageId) && selectedMessageId > 0) {
    return `/?ui=classic&message_id=${selectedMessageId}`;
  }
  return '/';
}
