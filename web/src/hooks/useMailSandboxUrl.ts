import { IS_LITE_EDITION } from '../edition';
import { isHostApp } from '../platform/bridge';

export interface MailSandboxUrlOptions {
  messageId: number;
  translatedMode?: 'off' | 'zh' | 'bilingual';
  transRev?: number;
  dark?: boolean;
  allowRemoteImages?: boolean;
  hostApp?: boolean;
}

// 统一构造隔离沙箱 HTML 邮件 iframe 地址（供 Classic MessageDetail 与 TeleMail HTMLModal 共享）
export function buildMailSandboxUrl({
  messageId,
  translatedMode = 'off',
  transRev = 0,
  dark = false,
  allowRemoteImages = false,
  hostApp = isHostApp(),
}: MailSandboxUrlOptions): string {
  const params = new URLSearchParams();
  if (translatedMode === 'zh') {
    params.set('translated', '1');
    params.set('r', String(transRev));
  } else if (translatedMode === 'bilingual') {
    params.set('translated', 'bilingual');
    params.set('r', String(transRev));
  }
  if (dark) {
    params.set('theme', 'dark');
  }
  if (IS_LITE_EDITION || !allowRemoteImages) {
    params.set('remote_img', '0');
  }
  if (hostApp) {
    params.set('desktop_host', '1');
  }
  const qs = params.toString();
  return `/api/messages/${messageId}/html${qs ? `?${qs}` : ''}`;
}
