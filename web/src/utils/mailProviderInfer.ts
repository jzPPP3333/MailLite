import type { ProviderPreset } from '../api/client';

export interface InferredMailConfig {
  provider: string;
  imapHost: string;
  imapPort: number;
  proxyMode: 'auto_proxy' | 'direct';
  authType: 'password' | 'oauth2';
  personalMicrosoft: boolean;
  matchedKnownDomain: boolean;
  customHintZh?: string;
  customHintEn?: string;
  customAuthUrl?: string;
}

const RESERVED_MICROSOFT_HOST_SUFFIXES = new Set([
  'office.com',
  'office365.com',
  'microsoft.com',
  'mschina.cn',
  'onmschina.cn',
  'onmicrosoft.com',
]);

const SECOND_LEVEL_TLDS = new Set([
  'co',
  'com',
  'net',
  'org',
  'ne',
  'or',
  'ac',
  'gov',
  'edu',
]);

const MAIL_COM_DOMAINS = new Set([
  'mail.com',
  'email.com',
  'usa.com',
  'myself.com',
  'consultant.com',
  'post.com',
  'europe.com',
  'asia.com',
  'iname.com',
  'writeme.com',
  'dr.com',
  'engineer.com',
  'cheerful.com',
  'accountant.com',
  'techie.com',
  'linuxmail.org',
  'uymail.com',
]);

const FASTMAIL_DOMAINS = new Set([
  'fastmail.com',
  'fastmail.fm',
  'fastmail.cn',
  'fastmail.co.uk',
  'fastmail.de',
  'fastmail.es',
  'fastmail.fr',
  'fastmail.im',
  'fastmail.in',
  'fastmail.jp',
  'fastmail.mx',
  'fastmail.net',
  'fastmail.nl',
  'fastmail.org',
  'fastmail.se',
  'fastmail.to',
  'fastmail.tw',
  'fastmail.uk',
  'fastmail.us',
  'messagingengine.com',
]);

export function extractDomainFromEmail(email?: string | null): string {
  const cleaned = (email || '').trim().toLowerCase();
  const at = cleaned.lastIndexOf('@');
  if (at < 0 || at + 1 >= cleaned.length) {
    return '';
  }
  return cleaned.slice(at + 1).replace(/\.+$/, '').trim();
}

export function isCountryOrGenericTld(suffix: string): boolean {
  if (!suffix || RESERVED_MICROSOFT_HOST_SUFFIXES.has(suffix)) {
    return false;
  }
  const parts = suffix.split('.');
  if (parts.length === 0 || parts.length > 2) {
    return false;
  }
  for (const p of parts) {
    if (p.length < 2 || p.length > 6 || !/^[a-z]+$/.test(p)) {
      return false;
    }
  }
  if (parts.length === 2 && !SECOND_LEVEL_TLDS.has(parts[0])) {
    return false;
  }
  return true;
}

/**
 * 判断邮箱或域名是否属于微软全球个人账户体系（Outlook / Hotmail / Live / MSN 含全部国家级后缀）。
 * 微软已对全球个人账户永久关闭 IMAP/SMTP 基本身份验证（密码与旧版应用密码均不可用，必须使用 OAuth2）。
 */
export function isPersonalMicrosoftEmail(emailOrDomain?: string | null): boolean {
  const raw = (emailOrDomain || '').trim().toLowerCase();
  if (!raw) return false;
  const domain = raw.includes('@') ? extractDomainFromEmail(raw) : raw.replace(/\.+$/, '');
  if (!domain) return false;
  if (domain === 'outlook.cn' || domain === 'partner.outlook.cn') {
    return false;
  }
  if (
    domain === 'outlook.com' ||
    domain === 'hotmail.com' ||
    domain === 'live.com' ||
    domain === 'msn.com' ||
    domain === 'live.cn' ||
    domain === 'msn.cn' ||
    domain === 'passport.com'
  ) {
    return true;
  }
  for (const prefix of ['outlook.', 'hotmail.', 'live.', 'msn.']) {
    if (domain.startsWith(prefix)) {
      const rest = domain.slice(prefix.length);
      if (isCountryOrGenericTld(rest)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 与后端 internal/mail/presets.go InferPreset 100% 同构的本地零延迟域名推断规则。
 */
export function inferLocalProviderByEmail(
  email: string,
  presets: ProviderPreset[] = []
): InferredMailConfig | null {
  const domain = extractDomainFromEmail(email);
  if (!domain || !domain.includes('.')) {
    return null;
  }

  const fromPreset = (
    providerKey: string,
    overrides?: Partial<InferredMailConfig>
  ): InferredMailConfig => {
    const p = presets.find((x) => x.provider === providerKey);
    const defaultHostByKey: Record<string, string> = {
      gmail: 'imap.gmail.com',
      qq: 'imap.qq.com',
      '163': 'imap.163.com',
      '126': 'imap.126.com',
      icloud: 'imap.mail.me.com',
      outlook: 'outlook.office365.com',
      linuxdo: 'mail.linux.do',
      yahoo: 'imap.mail.yahoo.com',
      yandex: 'imap.yandex.com',
      exmail_qq: 'imap.exmail.qq.com',
      aliyun_qiye: 'imap.qiye.aliyun.com',
      feishu: 'imap.feishu.cn',
      fastmail: 'imap.fastmail.com',
      zoho: 'imap.zoho.com',
      custom: `imap.${domain}`,
    };
    const defaultProxyByKey: Record<string, 'auto_proxy' | 'direct'> = {
      gmail: 'auto_proxy',
      qq: 'direct',
      '163': 'direct',
      '126': 'direct',
      icloud: 'auto_proxy',
      outlook: 'auto_proxy',
      linuxdo: 'auto_proxy',
      yahoo: 'auto_proxy',
      yandex: 'auto_proxy',
      exmail_qq: 'direct',
      aliyun_qiye: 'direct',
      feishu: 'direct',
      fastmail: 'auto_proxy',
      zoho: 'auto_proxy',
      custom: 'direct',
    };
    return {
      provider: p?.provider || providerKey,
      imapHost: p?.imap_host || defaultHostByKey[providerKey] || `imap.${domain}`,
      imapPort: p?.imap_port || 993,
      proxyMode:
        (p?.default_proxy_mode as 'auto_proxy' | 'direct') ||
        defaultProxyByKey[providerKey] ||
        'direct',
      authType: providerKey === 'outlook' ? 'oauth2' : 'password',
      personalMicrosoft: false,
      matchedKnownDomain: providerKey !== 'custom',
      ...overrides,
    };
  };

  // 1. 微软全球个人号与 M365 / 世纪互联
  if (isPersonalMicrosoftEmail(domain)) {
    return fromPreset('outlook', {
      authType: 'oauth2',
      personalMicrosoft: true,
      matchedKnownDomain: true,
    });
  }
  if (domain === 'partner.outlook.cn' || domain.endsWith('.partner.onmschina.cn')) {
    return fromPreset('outlook', {
      imapHost: 'partner.outlook.cn',
      proxyMode: 'direct',
      authType: 'password',
      personalMicrosoft: false,
      matchedKnownDomain: true,
    });
  }
  if (domain.endsWith('.onmicrosoft.com')) {
    return fromPreset('outlook', {
      authType: 'oauth2',
      personalMicrosoft: false,
      matchedKnownDomain: true,
    });
  }

  // 2. Google / 腾讯 / 网易 / iCloud
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    return fromPreset('gmail');
  }
  if (domain === 'qq.com' || domain === 'foxmail.com' || domain === 'vip.qq.com') {
    return fromPreset('qq');
  }
  if (domain === '163.com') return fromPreset('163');
  if (domain === 'vip.163.com') return fromPreset('163', { imapHost: 'imap.vip.163.com' });
  if (domain === '126.com') return fromPreset('126');
  if (domain === 'vip.126.com') return fromPreset('126', { imapHost: 'imap.vip.126.com' });
  if (domain === '188.com') return fromPreset('163', { imapHost: 'imap.188.com' });
  if (domain === 'yeah.net') return fromPreset('163', { imapHost: 'imap.yeah.net' });
  if (domain === 'qiye.163.com') return fromPreset('163', { imapHost: 'imap.qiye.163.com' });
  if (domain === 'ym.163.com') return fromPreset('163', { imapHost: 'imap.ym.163.com' });

  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') {
    return fromPreset('icloud');
  }
  if (domain === 'linux.do') {
    return fromPreset('linuxdo');
  }

  // 3. Yahoo（区分日本 Yahoo 与国际多国后缀）& AOL
  if (domain === 'yahoo.co.jp' || domain === 'ymail.ne.jp') {
    return fromPreset('yahoo', {
      imapHost: 'imap.mail.yahoo.co.jp',
      customHintZh: '已匹配 Yahoo! JAPAN 独立服务器 (imap.mail.yahoo.co.jp)，请确认账户已启用 IMAP 访问。',
      customHintEn: 'Matched Yahoo! JAPAN server (imap.mail.yahoo.co.jp). Ensure IMAP access is enabled.',
    });
  }
  if (
    domain === 'yahoo.com' ||
    domain === 'ymail.com' ||
    domain === 'rocketmail.com' ||
    domain === 'myyahoo.com' ||
    (domain.startsWith('yahoo.') && isCountryOrGenericTld(domain.slice('yahoo.'.length)))
  ) {
    return fromPreset('yahoo');
  }
  if (domain === 'aol.com' || domain === 'aim.com') {
    return fromPreset('yahoo', {
      imapHost: 'imap.aol.com',
      customHintZh: '请在 AOL 账户安全页开启两步验证并生成 App Password 填入。',
      customHintEn: 'Enable 2FA in AOL Account Security and generate an App Password.',
      customAuthUrl: 'https://login.aol.com/account/security',
    });
  }

  // 4. Yandex / Fastmail / Zoho 全区域
  if (
    domain === 'yandex.com' ||
    domain === 'yandex.ru' ||
    domain === 'yandex.by' ||
    domain === 'yandex.kz' ||
    domain === 'yandex.uz' ||
    domain === 'ya.ru'
  ) {
    return fromPreset('yandex');
  }
  if (FASTMAIL_DOMAINS.has(domain)) {
    return fromPreset('fastmail');
  }
  if (domain === 'zoho.com' || domain === 'zohomail.com') return fromPreset('zoho');
  if (domain === 'zoho.eu' || domain === 'zohomail.eu') {
    return fromPreset('zoho', { imapHost: 'imap.zoho.eu' });
  }
  if (domain === 'zoho.in' || domain === 'zohomail.in') {
    return fromPreset('zoho', { imapHost: 'imap.zoho.in' });
  }
  if (domain === 'zoho.com.au' || domain === 'zohomail.com.au') {
    return fromPreset('zoho', { imapHost: 'imap.zoho.com.au' });
  }
  if (domain === 'zoho.jp' || domain === 'zohomail.jp') {
    return fromPreset('zoho', { imapHost: 'imap.zoho.jp' });
  }
  if (domain === 'zoho.com.cn' || domain === 'zohomail.cn') {
    return fromPreset('zoho', {
      imapHost: 'imap.zoho.com.cn',
      proxyMode: 'direct',
    });
  }

  // 5. 企业邮与阿里云个人邮严格区分
  if (domain === 'exmail.qq.com') return fromPreset('exmail_qq');
  if (domain === 'qiye.aliyun.com') return fromPreset('aliyun_qiye');
  if (domain === 'aliyun.com') {
    return fromPreset('custom', {
      imapHost: 'imap.aliyun.com',
      proxyMode: 'direct',
      matchedKnownDomain: true,
      customHintZh: '已匹配阿里云个人邮箱 (imap.aliyun.com)，请在 mail.aliyun.com 设置中开启 IMAP 服务。',
      customHintEn: 'Matched Aliyun Personal Mail (imap.aliyun.com). Enable IMAP in mail.aliyun.com settings.',
      customAuthUrl: 'https://mail.aliyun.com/',
    });
  }
  if (domain === 'feishu.cn') return fromPreset('feishu');
  if (domain === 'larksuite.com') {
    return fromPreset('feishu', {
      imapHost: 'imap.larksuite.com',
      proxyMode: 'auto_proxy',
    });
  }

  // 6. 国内门户与运营商邮箱
  const domesticMap: Record<string, { host: string; hintZh?: string; url?: string }> = {
    'sina.com': {
      host: 'imap.sina.com',
      hintZh: '请在新浪邮箱「设置 -> 客户端 pop/imap/smtp」开启 IMAP 并生成客户端授权码。',
      url: 'https://mail.sina.com.cn/',
    },
    'sina.cn': {
      host: 'imap.sina.cn',
      hintZh: '请在新浪邮箱「设置 -> 客户端 pop/imap/smtp」开启 IMAP 并生成客户端授权码。',
      url: 'https://mail.sina.com.cn/',
    },
    'vip.sina.com': { host: 'imap.vip.sina.com', url: 'https://vip.sina.com.cn/' },
    'vip.sina.com.cn': { host: 'imap.vip.sina.com', url: 'https://vip.sina.com.cn/' },
    'sohu.com': {
      host: 'imap.sohu.com',
      hintZh: '请在搜狐邮箱「设置 -> POP3/SMTP/IMAP」开启 IMAP 服务并生成独立授权码。',
      url: 'https://mail.sohu.com/',
    },
    'vip.sohu.com': { host: 'imap.vip.sohu.com' },
    '139.com': {
      host: 'imap.139.com',
      hintZh: '请在 139 邮箱「设置 -> 账户与安全 -> 客户端授权码」开启 IMAP 并获取授权码。',
      url: 'https://mail.10086.cn/',
    },
    '189.cn': {
      host: 'imap.189.cn',
      hintZh: '请在 189 邮箱「设置 -> 客户端授权密码」开启 IMAP 并生成授权密码。',
      url: 'https://mail.189.cn/',
    },
    'wo.cn': { host: 'imap.wo.cn', url: 'https://mail.wo.cn/' },
    '21cn.com': { host: 'imap.21cn.com', url: 'https://mail.21cn.com/' },
    'tom.com': { host: 'imap.tom.com', url: 'https://mail.tom.com/' },
    '263.net': { host: 'imap.263.net', url: 'https://mail.263.net/' },
    '263.net.cn': { host: 'imap.263.net', url: 'https://mail.263.net/' },
    '88.com': { host: 'imap.88.com', url: 'https://www.88.com/' },
    'email.cn': { host: 'imap.email.cn' },
  };
  if (domesticMap[domain]) {
    const d = domesticMap[domain];
    return fromPreset('custom', {
      imapHost: d.host,
      proxyMode: 'direct',
      matchedKnownDomain: true,
      customHintZh: d.hintZh,
      customAuthUrl: d.url,
    });
  }

  // 7. 海外地区常见邮箱与本地 Proton Bridge
  if (
    domain === 'mail.ru' ||
    domain === 'bk.ru' ||
    domain === 'inbox.ru' ||
    domain === 'list.ru' ||
    domain === 'internet.ru'
  ) {
    return fromPreset('custom', {
      imapHost: 'imap.mail.ru',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
      customHintZh: '请在 Mail.ru 安全设置「Passwords for external applications」中生成专用密码。',
      customHintEn: 'Generate an external app password in Mail.ru Security Settings.',
      customAuthUrl: 'https://account.mail.ru/user/2-step-auth/passwords/',
    });
  }
  if (
    domain === 'rambler.ru' ||
    domain === 'lenta.ru' ||
    domain === 'autorambler.ru' ||
    domain === 'myrambler.ru' ||
    domain === 'ro.ru'
  ) {
    return fromPreset('custom', {
      imapHost: 'imap.rambler.ru',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (
    domain === 'gmx.com' ||
    domain === 'gmx.us' ||
    domain === 'gmx.co.uk' ||
    domain === 'gmx.fr' ||
    domain === 'gmx.es'
  ) {
    return fromPreset('custom', {
      imapHost: 'imap.gmx.com',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (
    domain === 'gmx.de' ||
    domain === 'gmx.net' ||
    domain === 'gmx.at' ||
    domain === 'gmx.ch'
  ) {
    return fromPreset('custom', {
      imapHost: 'imap.gmx.net',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (domain === 'web.de') {
    return fromPreset('custom', {
      imapHost: 'imap.web.de',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (MAIL_COM_DOMAINS.has(domain)) {
    return fromPreset('custom', {
      imapHost: 'imap.mail.com',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (domain === 'naver.com') {
    return fromPreset('custom', {
      imapHost: 'imap.naver.com',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (domain === 'daum.net' || domain === 'hanmail.net') {
    return fromPreset('custom', {
      imapHost: 'imap.daum.net',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (domain === 'kakao.com') {
    return fromPreset('custom', {
      imapHost: 'imap.kakao.com',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (domain === 'purelymail.com') {
    return fromPreset('custom', {
      imapHost: 'imap.purelymail.com',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (domain === 'migadu.com') {
    return fromPreset('custom', {
      imapHost: 'imap.migadu.com',
      proxyMode: 'auto_proxy',
      matchedKnownDomain: true,
    });
  }
  if (
    domain === 'proton.me' ||
    domain === 'protonmail.com' ||
    domain === 'protonmail.ch' ||
    domain === 'pm.me'
  ) {
    return fromPreset('custom', {
      imapHost: '127.0.0.1',
      imapPort: 1143,
      proxyMode: 'direct',
      matchedKnownDomain: true,
      customHintZh:
        'Proton Mail 不开放公网 IMAP：请在本机启动官方 Proton Mail Bridge（默认 127.0.0.1:1143）并填入 Bridge 密码。',
      customHintEn:
        'Proton Mail requires Proton Mail Bridge running locally (default 127.0.0.1:1143) with your Bridge password.',
      customAuthUrl: 'https://proton.me/mail/bridge',
    });
  }

  // 8. 未知自定义企业/个人域名：先回退 custom + imap.<domain>（绝不残留在上一张 Gmail/QQ 预设主机上），随后由后端 MX 探测异步精确修正
  return fromPreset('custom', {
    imapHost: `imap.${domain}`,
    proxyMode: 'direct',
    matchedKnownDomain: false,
  });
}
