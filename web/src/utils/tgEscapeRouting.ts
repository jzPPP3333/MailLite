/**
 * Esc 键在 /tg 主界面上的优先级路由：分享弹窗打开时只允许关闭弹窗，
 * 必须阻止事件继续落入清空搜索词/检查器/当前会话的默认逻辑。
 */
export type TelegramEscapeRoute = 'close_share_links' | 'continue';

export function resolveTelegramEscapeRoute(params: {
  shareLinksOpen: boolean;
}): TelegramEscapeRoute {
  return params.shareLinksOpen ? 'close_share_links' : 'continue';
}
