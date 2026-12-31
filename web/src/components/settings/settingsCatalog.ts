const IS_LITE_BUILD: boolean =
  typeof import.meta.env !== 'undefined' && import.meta.env.VITE_EDITION === 'lite';

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'notifications'
  | 'network'
  | 'security'
  | 'about';

export interface SettingsNavItemMeta {
  id: SettingsSectionId;
  cluster: 'prefs' | 'system';
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const SETTINGS_NAV_ITEMS: SettingsNavItemMeta[] = [
  {
    id: 'general',
    cluster: 'prefs',
    labelZh: '常规',
    labelEn: 'General',
    descZh: IS_LITE_BUILD
      ? '语言、主题、桌面行为、剪贴板清理与同步心跳'
      : '语言、主题、桌面行为、外文翻译与同步心跳',
    descEn: IS_LITE_BUILD
      ? 'Language, theme, desktop behavior, clipboard & IMAP sync'
      : 'Language, theme, desktop behavior, translation & IMAP sync',
  },
  {
    id: 'appearance',
    cluster: 'prefs',
    labelZh: '外观',
    labelEn: 'Appearance',
    descZh: IS_LITE_BUILD
      ? '界面视图切换、背景壁纸、分栏排版与阅读显示尺寸'
      : '背景壁纸、分栏排版、空态陪伴与阅读显示尺寸',
    descEn: IS_LITE_BUILD
      ? 'View mode, wallpaper, layout seams & reading sizes'
      : 'Wallpaper, layout seams, empty stage & reading sizes',
  },
  {
    id: 'notifications',
    cluster: 'prefs',
    labelZh: '通知与推送',
    labelEn: 'Notifications',
    descZh: IS_LITE_BUILD
      ? '本机弹窗、免打扰时段与验证码自动复制'
      : '本机弹窗、免打扰时段与 Bark / Telegram / NTFY / Webhook',
    descEn: IS_LITE_BUILD
      ? 'Desktop alerts, quiet hours & OTP auto-copy'
      : 'Desktop alerts, quiet hours & Bark / Telegram / NTFY / Webhook',
  },
  {
    id: 'network',
    cluster: 'system',
    labelZh: '网络与配对',
    labelEn: 'Network & Pairing',
    descZh: '海外代理路由、手机扫码直连、局域网与 Outlook OAuth2',
    descEn: 'Outbound proxy, mobile QR pairing, LAN & Outlook OAuth2',
  },
  {
    id: 'security',
    cluster: 'system',
    labelZh: '安全与隐私',
    labelEn: 'Security & Privacy',
    descZh: '隐私屏蔽、访问口令、两步验证、只读 API 与加密备份',
    descEn: 'Privacy shield, access PIN, 2FA, read-only API & backup',
  },
  {
    id: 'about',
    cluster: 'system',
    labelZh: '关于与诊断',
    labelEn: 'About & Logs',
    descZh: '软件版本、应用更新检查与本地脱敏诊断日志',
    descEn: 'App version, update checks & local diagnostic logs',
  },
];

export interface SettingsSearchEntry {
  id: string;
  section: SettingsSectionId;
  anchorId: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  keywords: string[];
  desktopOnly?: boolean;
  /** 仅在桌面宿主或支持本机 LaunchAgent 自启时可见 */
  desktopOrAutostartOnly?: boolean;
  /** 仅在桌面宿主或支持本机桌面通知（如 macOS）时可见 */
  desktopNotifyOnly?: boolean;
  /** 仅在 Full 完整版可见（Lite 纯收件版隐藏） */
  fullOnly?: boolean;
  /** 仅在 Lite 纯收件版可见（Full 完整版使用完整文案条目） */
  liteOnly?: boolean;
}

export interface SettingsSearchCapabilities {
  isHost: boolean;
  hasDesktopAutostart?: boolean;
  hasDesktopNotify?: boolean;
  isLite?: boolean;
}

export const SETTINGS_SEARCH_ENTRIES: SettingsSearchEntry[] = [
  {
    id: 'lang-theme',
    section: 'general',
    anchorId: 'settings-general-basics',
    titleZh: '界面语言与深浅主题',
    titleEn: 'Language & Color Theme',
    descZh: '切换简体中文 / English 以及浅色、深色或跟随系统',
    descEn: 'Switch Chinese / English and Light, Dark or System theme',
    keywords: ['语言', '英文', '中文', '深色', '暗黑', '浅色', '主题', 'language', 'theme', 'dark', 'light'],
  },
  {
    id: 'desktop-host',
    section: 'general',
    anchorId: 'settings-general-desktop',
    titleZh: '桌面窗口关闭策略、开机自启与数据目录',
    titleEn: 'Window Close Action, Launch at Login & Data Folder',
    descZh: '托盘常驻、省内存挂机、开机自启与数据目录迁移',
    descEn: 'Tray hide, low-memory standby, autostart & data migration',
    keywords: ['托盘', '关闭', '自启', '开机', '目录', '迁移', '内存', 'tray', 'autostart', 'launch', 'data dir', 'folder'],
    desktopOrAutostartOnly: true,
  },
  {
    id: 'translate',
    section: 'general',
    anchorId: 'settings-general-translate',
    titleZh: '外文翻译与隐私保护',
    titleEn: 'Translation & Privacy',
    descZh: '禁用在线翻译或开启普通外文邮件后台预翻译',
    descEn: 'Disable online translation or enable background pre-translation',
    keywords: ['翻译', '谷歌', 'google', 'translate', '外文', '预翻译'],
    fullOnly: true,
  },
  {
    id: 'imap-idle',
    section: 'general',
    anchorId: 'settings-general-sync',
    titleZh: 'IMAP IDLE 心跳与垃圾箱巡检',
    titleEn: 'IMAP IDLE Keepalive & Spam Check',
    descZh: '调整收信保活间隔与 Spam 文件夹无损巡检',
    descEn: 'Configure IMAP keepalive interval and Spam/Junk checks',
    keywords: ['imap', 'idle', '心跳', '保活', '垃圾箱', 'spam', 'sync', '同步'],
  },
  ...(IS_LITE_BUILD
    ? [
        {
          id: 'view-mode',
          section: 'appearance' as const,
          anchorId: 'settings-appearance-view',
          titleZh: '界面视图切换（TeleMail 对话 / 经典三栏）',
          titleEn: 'View Mode (TeleMail / Classic 3-Pane)',
          descZh: '在 TeleMail 对话视图与经典三栏视图之间即时切换',
          descEn: 'Switch between TeleMail chat view and Classic 3-pane view',
          keywords: ['视图', '切换', '三栏', '经典', '对话', 'telmail', 'view', 'mode', 'classic', 'pane'],
          liteOnly: true,
        },
        {
          id: 'clipboard-clear',
          section: 'general' as const,
          anchorId: 'settings-general-clipboard',
          titleZh: '自动复制验证码后清空剪贴板',
          titleEn: 'Clipboard Cleanup',
          descZh: '设置验证码复制后自动清空剪贴板的倒计时（30 / 60 / 90 秒或不自动清空）',
          descEn: 'Configure auto clipboard clear delay after copying OTP',
          keywords: ['剪贴板', '清空', '验证码', '自动复制', 'clipboard', 'clear', 'otp', 'clipboard_clear_sec'],
          liteOnly: true,
        },
      ]
    : []),
  {
    id: 'wallpaper',
    section: 'appearance',
    anchorId: 'settings-appearance-wallpaper',
    titleZh: '自定义背景壁纸与微透调节',
    titleEn: 'Custom Wallpaper & Translucency',
    descZh: '选择内置精选或本地图片，调节面板透底、模糊与护眼遮罩',
    descEn: 'Pick presets or upload images, tune panel tint, blur & overlay',
    keywords: ['壁纸', '背景', '毛玻璃', '透明', '模糊', 'wallpaper', 'background', 'blur', 'glass'],
  },
  {
    id: 'layout',
    section: 'appearance',
    anchorId: 'settings-appearance-layout',
    titleZh: '视图分栏排版与空态陪伴',
    titleEn: 'Pane Layout Style & Empty Stage Mood',
    descZh: '经典三栏布局、TeleMail 分栏交界衔接与空态情绪场景',
    descEn: 'Classic 3-pane style, TeleMail seam & ambient empty stage',
    keywords: ['布局', '三栏', '分栏', '衔接', '空态', '情绪', '小猫', 'layout', 'seam', 'mood', 'empty'],
    fullOnly: true,
  },
  {
    id: 'layout',
    section: 'appearance',
    anchorId: 'settings-appearance-layout',
    titleZh: '视图分栏排版',
    titleEn: 'Pane Layout Style',
    descZh: '经典三栏布局与 TeleMail 分栏交界衔接',
    descEn: 'Classic 3-pane style and TeleMail seam transition',
    keywords: ['布局', '三栏', '分栏', '衔接', 'layout', 'seam'],
    liteOnly: true,
  },
  {
    id: 'reading-size',
    section: 'appearance',
    anchorId: 'settings-appearance-reading',
    titleZh: '附件缩略图高度与消息气泡高度',
    titleEn: 'Attachment Thumbnails & Bubble Height',
    descZh: '自定义图片视频小图高度与 TeleMail 长邮件气泡折叠高度',
    descEn: 'Adjust attachment thumbnail height and long bubble collapse height',
    keywords: ['缩略图', '图片', '附件', '气泡', '折叠', '展开', '高度', 'thumbnail', 'bubble', 'height'],
  },
  {
    id: 'desktop-notify',
    section: 'notifications',
    anchorId: 'settings-notify-desktop',
    titleZh: '本机桌面通知与自动复制验证码',
    titleEn: 'Desktop Alerts & Auto-Copy OTP',
    descZh: '新邮件弹窗、提示音、验证码自动写入剪贴板与测试弹窗',
    descEn: 'System notification alerts, sound, auto-copy OTP & alert test',
    keywords: ['通知', '弹窗', '提示音', '验证码', '剪贴板', 'otp', 'notify', 'alert', 'sound', 'clipboard'],
    desktopNotifyOnly: true,
  },
  {
    id: 'dnd',
    section: 'notifications',
    anchorId: 'settings-notify-dnd',
    titleZh: '免打扰时段',
    titleEn: 'Do Not Disturb Schedule',
    descZh: '在夜间或自定义时间段内静默跳过全部外部推送',
    descEn: 'Silence all push channels during quiet hours',
    keywords: ['免打扰', '静音', '夜间', '时段', 'dnd', 'quiet', 'schedule'],
  },
  {
    id: 'push-channels',
    section: 'notifications',
    anchorId: 'settings-notify-channels',
    titleZh: '外部推送通道（Bark / Telegram / NTFY / Webhook）',
    titleEn: 'Push Channels (Bark / Telegram / NTFY / Webhook)',
    descZh: '配置并测试 iOS Bark、Telegram Bot、NTFY 与 HMAC Webhook 推送',
    descEn: 'Configure and test iOS Bark, Telegram Bot, NTFY & Webhook',
    keywords: ['bark', 'iphone', 'telegram', 'bot', 'tg', 'ntfy', 'webhook', 'hmac', '推送', 'push', '/otp'],
    fullOnly: true,
  },
  {
    id: 'proxy',
    section: 'network',
    anchorId: 'settings-network-proxy',
    titleZh: '海外邮箱代理路由与自动探测',
    titleEn: 'Outbound Proxy & Local Detection',
    descZh: '配置 Gmail 等海外邮箱代理地址，国内邮箱自动直连',
    descEn: 'Configure proxy for Gmail/global mail while domestic mail stays direct',
    keywords: ['代理', 'socks', 'http', 'gmail', 'tun', '路由', '探测', 'proxy', 'routing'],
  },
  {
    id: 'mobile-pairing',
    section: 'network',
    anchorId: 'settings-network-pairing',
    titleZh: '局域网访问与手机扫码配对',
    titleEn: 'LAN Access & Mobile QR Pairing',
    descZh: '允许同 Wi-Fi / Tailscale 访问，生成一次性扫码登录二维码',
    descEn: 'Allow LAN/Tailscale access and generate one-time QR login',
    keywords: ['手机', '扫码', '二维码', '局域网', '反代', '公网', 'tailscale', 'pwa', 'lan', 'qr', 'mobile', 'pairing'],
  },
  {
    id: 'remote-server',
    section: 'network',
    anchorId: 'settings-network-remote',
    titleZh: '桌面端服务器连接模式（本机 / 远程 NAS）',
    titleEn: 'Connection Mode (Local Kernel / Remote NAS)',
    descZh: '在内置本地内核与远程 Docker / NAS 服务端之间切换',
    descEn: 'Switch between local embedded kernel and remote NAS/Docker server',
    keywords: ['远程', '服务器', 'nas', 'docker', '连接模式', 'remote', 'server', 'kernel'],
    desktopOnly: true,
  },
  {
    id: 'outlook-oauth',
    section: 'network',
    anchorId: 'settings-network-outlook',
    titleZh: 'Outlook OAuth2 默认应用',
    titleEn: 'Outlook OAuth2 Default App',
    descZh: '配置默认 Microsoft Entra Client ID 或一键使用 Thunderbird 公共兼容 ID',
    descEn: 'Configure default Entra Client ID or Thunderbird public compat ID',
    keywords: ['outlook', 'hotmail', 'microsoft', 'oauth', 'entra', 'azure', 'thunderbird', 'client id'],
  },
  {
    id: 'privacy-mask',
    section: 'security',
    anchorId: 'settings-security-privacy',
    titleZh: '截屏与录屏隐私屏蔽',
    titleEn: 'Privacy Shield (Share & Record)',
    descZh: 'Alt+P 一键遮蔽邮箱、发件人与正文，支持模糊或涂抹风格',
    descEn: 'Mask emails, senders & bodies with Alt+P for safe screen sharing',
    keywords: ['隐私', '打码', '遮蔽', '录屏', '截屏', '模糊', '涂抹', 'privacy', 'mask', 'shield', 'redact', 'alt+p'],
  },
  {
    id: 'access-pin',
    section: 'security',
    anchorId: 'settings-security-access',
    titleZh: '外部访问口令 PIN 与设备会话管理',
    titleEn: 'External Access PIN & Device Sessions',
    descZh: '设置远程访问口令、解除登录冷却与踢出外部已登录设备',
    descEn: 'Set access PIN, clear failed-login cooldown & revoke sessions',
    keywords: ['口令', '密码', 'pin', '会话', '踢出', '冷却', '吊销', 'session', 'revoke', 'cooldown', 'auth'],
  },
  {
    id: 'totp-2fa',
    section: 'security',
    anchorId: 'settings-security-2fa',
    titleZh: 'TOTP 两步验证 (2FA)',
    titleEn: 'TOTP Two-Factor Auth (2FA)',
    descZh: '绑定验证器 App 6 位动态码，保护公网/反代访问',
    descEn: 'Bind authenticator app for 6-digit 2FA protection',
    keywords: ['2fa', 'totp', '两步验证', '动态码', '验证器', 'authenticator'],
  },
  {
    id: 'api-token',
    section: 'security',
    anchorId: 'settings-security-api',
    titleZh: '自动化只读接码 API Token',
    titleEn: 'Read-Only OTP Automation API Token',
    descZh: '生成、轮换或吊销只读接口令牌，支持长轮询取码',
    descEn: 'Generate, rotate or revoke read-only API token for OTP long-polling',
    keywords: ['api', 'token', '令牌', '自动化', 'curl', '接码', '轮询', 'bot'],
  },
  {
    id: 'calendar-inbound',
    section: 'security',
    anchorId: 'settings-security-integrations',
    titleZh: '私有日历订阅与 Cloudflare 实时入站桥接',
    titleEn: 'Calendar Feed (.ics) & Cloudflare Inbound Bridge',
    descZh: '生成只读 .ics 日程订阅链接，配置 Cloudflare Email Routing HMAC 实时推送',
    descEn: 'Generate read-only .ics calendar feed and configure Cloudflare Email Routing HMAC inbound',
    keywords: ['日历', 'ics', '订阅', '日程', 'cloudflare', 'cf', 'worker', '入站', '桥接', 'hmac', 'calendar', 'feed', 'inbound', 'routing'],
    fullOnly: true,
  },
  {
    id: 'cf-inbound',
    section: 'security',
    anchorId: 'settings-security-integrations',
    titleZh: 'Cloudflare Email Routing 实时入站',
    titleEn: 'Cloudflare Email Routing Inbound',
    descZh: '配置 Cloudflare Email Routing Worker 与 HMAC 实时推送入站',
    descEn: 'Configure Cloudflare Email Routing Worker HMAC real-time inbound',
    keywords: ['cloudflare', 'cf', 'worker', '入站', '桥接', 'hmac', 'inbound', 'routing'],
    liteOnly: true,
  },
  {
    id: 'backup',
    section: 'security',
    anchorId: 'settings-security-backup',
    titleZh: '邮箱口令加密备份与迁移 (.mlbak)',
    titleEn: 'Encrypted Mailbox Backup & Restore',
    descZh: '导出或导入加密的邮箱账号备份文件',
    descEn: 'Export or import encrypted .mlbak mailbox backup archives',
    keywords: ['备份', '导入', '导出', '迁移', 'mlbak', 'backup', 'restore', 'export', 'import'],
  },
  {
    id: 'version-update',
    section: 'about',
    anchorId: 'settings-about-version',
    titleZh: '软件版本与检查更新',
    titleEn: 'App Version & Check for Updates',
    descZh: '查看当前版本、SHA-256 验签升级与自动更新选项',
    descEn: 'View current version, SHA-256 verified upgrades & auto-update',
    keywords: ['版本', '更新', '升级', '检查更新', 'version', 'update', 'upgrade', 'release'],
  },
  {
    id: 'diagnostics',
    section: 'about',
    anchorId: 'settings-about-diagnostics',
    titleZh: '本地诊断日志',
    titleEn: 'Local Diagnostic Logs',
    descZh: '按需脱敏查看或导出本地运行日志，绝不自动上传',
    descEn: 'Inspect or export sanitized local diagnostic logs on demand',
    keywords: ['日志', '诊断', '排错', '导出日志', 'log', 'diagnostics', 'debug'],
  },
];

export function filterSettingsSearch(
  query: string,
  capsOrIsHost: boolean | SettingsSearchCapabilities
): SettingsSearchEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const caps: SettingsSearchCapabilities =
    typeof capsOrIsHost === 'boolean'
      ? {
          isHost: capsOrIsHost,
          hasDesktopAutostart: capsOrIsHost,
          hasDesktopNotify: capsOrIsHost,
        }
      : capsOrIsHost;
  const isLite = caps.isLite ?? IS_LITE_BUILD;
  const terms = q.split(/\s+/).filter(Boolean);
  return SETTINGS_SEARCH_ENTRIES.filter((entry) => {
    if (entry.fullOnly && isLite) return false;
    if (entry.liteOnly && !isLite) return false;
    if (entry.desktopOnly && !caps.isHost) return false;
    if (
      entry.desktopOrAutostartOnly &&
      !(caps.isHost || caps.hasDesktopAutostart)
    ) {
      return false;
    }
    if (entry.desktopNotifyOnly && !(caps.isHost || caps.hasDesktopNotify)) {
      return false;
    }
    const haystack = [
      entry.titleZh,
      entry.titleEn,
      entry.descZh,
      entry.descEn,
      ...entry.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((t) => haystack.includes(t));
  });
}
