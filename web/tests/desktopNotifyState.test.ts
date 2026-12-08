import { resolveDesktopNotifyUiState } from '../src/utils/desktopNotifyState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. Windows 桌面客户端（本地或远程连接 Linux Docker 后端）必须展示 Windows 通知与剪贴板卡片
{
  const winRemote = resolveDesktopNotifyUiState({
    isHost: true,
    hostPlatform: 'windows',
    serverPlatform: 'linux',
    isLoopback: false,
  });
  assert(
    winRemote.visible &&
      winRemote.effectivePlatform === 'windows' &&
      winRemote.canOpenSystemSettings &&
      winRemote.cardTitleZh === 'Windows 系统通知与剪贴板' &&
      winRemote.toggleLabelZh === '收到新邮件弹出 Windows 系统横幅通知',
    'Windows 桌面端连接 Linux 远程后端时必须显示 Windows 原生通知卡片'
  );
}

// 2. macOS 桌面客户端切换到远程 Linux NAS/Docker 服务器时，必须按客户端平台保持显示 macOS 系统通知卡片
{
  const macRemote = resolveDesktopNotifyUiState({
    isHost: true,
    hostPlatform: 'macos',
    serverPlatform: 'linux',
    isLoopback: false,
  });
  assert(
    macRemote.visible &&
      macRemote.effectivePlatform === 'macos' &&
      macRemote.canOpenSystemSettings &&
      macRemote.cardTitleZh === 'macOS 系统通知与剪贴板',
    'macOS 桌面端在远程 Linux 后端模式下仍必须展示 macOS 通知卡片并支持打开系统设置'
  );
}

// 3. Linux 桌面客户端显示 Linux 通知卡片
{
  const linuxLocal = resolveDesktopNotifyUiState({
    isHost: true,
    hostPlatform: 'linux',
    serverPlatform: 'linux',
    isLoopback: true,
  });
  assert(
    linuxLocal.visible &&
      linuxLocal.effectivePlatform === 'linux' &&
      linuxLocal.cardTitleZh === 'Linux 系统通知与剪贴板' &&
      linuxLocal.toggleLabelZh === '收到新邮件弹出系统桌面通知',
    'Linux 桌面端应展示 Linux 系统通知文案'
  );
}

// 4. 普通网页浏览器访问 Linux Docker 服务器时不显示桌面系统通知卡片；访问本机 macOS 后台服务时显示并支持打开系统设置，局域网远程访客不暴露打开宿主机系统设置按钮
{
  const webLinux = resolveDesktopNotifyUiState({
    isHost: false,
    hostPlatform: 'web',
    serverPlatform: 'linux',
    isLoopback: true,
  });
  assert(!webLinux.visible, '普通浏览器访问 Linux 后端不应展示桌面系统通知卡片');

  const webMacLocal = resolveDesktopNotifyUiState({
    isHost: false,
    hostPlatform: 'web',
    serverPlatform: 'darwin',
    isLoopback: true,
  });
  assert(
    webMacLocal.visible &&
      webMacLocal.effectivePlatform === 'macos' &&
      webMacLocal.canOpenSystemSettings,
    '本机浏览器访问 macOS 独立后台服务应展示通知卡片并允许一键打开系统通知设置'
  );

  const webMacLan = resolveDesktopNotifyUiState({
    isHost: false,
    hostPlatform: 'web',
    serverPlatform: 'darwin',
    isLoopback: false,
  });
  assert(
    webMacLan.visible && !webMacLan.canOpenSystemSettings,
    '局域网非回环访客不应显示打开宿主机系统通知设置按钮'
  );
}

console.log('desktopNotifyState tests passed');
