import type { HostPlatform } from '../platform/bridge.ts';

export interface DesktopNotifyUiState {
  visible: boolean;
  effectivePlatform: HostPlatform;
  canOpenSystemSettings: boolean;
  cardTitleZh: string;
  cardTitleEn: string;
  toggleLabelZh: string;
  toggleLabelEn: string;
}

export function resolveDesktopNotifyUiState(params: {
  isHost: boolean;
  hostPlatform: HostPlatform;
  serverPlatform: string;
  isLoopback: boolean;
}): DesktopNotifyUiState {
  const { isHost, hostPlatform, serverPlatform, isLoopback } = params;
  const visible = isHost || serverPlatform === 'darwin';
  const effectivePlatform: HostPlatform = isHost
    ? hostPlatform
    : serverPlatform === 'darwin'
      ? 'macos'
      : 'web';
  const canOpenSystemSettings =
    isHost || (isLoopback && serverPlatform === 'darwin');

  switch (effectivePlatform) {
    case 'macos':
      return {
        visible,
        effectivePlatform,
        canOpenSystemSettings,
        cardTitleZh: 'macOS 系统通知与剪贴板',
        cardTitleEn: 'macOS Notifications & Clipboard',
        toggleLabelZh: '收到新邮件弹出 macOS 系统横幅通知',
        toggleLabelEn: 'Show macOS banner notification on new mail',
      };
    case 'windows':
      return {
        visible,
        effectivePlatform,
        canOpenSystemSettings,
        cardTitleZh: 'Windows 系统通知与剪贴板',
        cardTitleEn: 'Windows Notifications & Clipboard',
        toggleLabelZh: '收到新邮件弹出 Windows 系统横幅通知',
        toggleLabelEn: 'Show Windows banner notification on new mail',
      };
    case 'linux':
      return {
        visible,
        effectivePlatform,
        canOpenSystemSettings,
        cardTitleZh: 'Linux 系统通知与剪贴板',
        cardTitleEn: 'Linux Notifications & Clipboard',
        toggleLabelZh: '收到新邮件弹出系统桌面通知',
        toggleLabelEn: 'Show desktop notification on new mail',
      };
    default:
      return {
        visible,
        effectivePlatform,
        canOpenSystemSettings,
        cardTitleZh: '系统原生通知与剪贴板',
        cardTitleEn: 'Native Notifications & Clipboard',
        toggleLabelZh: '收到新邮件弹出系统横幅通知',
        toggleLabelEn: 'Show system banner notification on new mail',
      };
  }
}
