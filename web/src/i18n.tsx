import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Languages } from 'lucide-react';
import { isHostApp, updateHostPrefs } from './platform/bridge';

export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'mh_lang';

export function detectInitialLocale(): Locale {
  try {
    if (typeof window !== 'undefined') {
      const q = (
        new URLSearchParams(window.location.search).get('lang') || ''
      ).toLowerCase();
      if (q === 'en' || q.startsWith('en-')) return 'en';
      if (q === 'zh' || q.startsWith('zh-')) return 'zh';
    }
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
    if (typeof navigator !== 'undefined') {
      const nav = (
        navigator.language ||
        (navigator.languages && navigator.languages[0]) ||
        'zh-CN'
      ).toLowerCase();
      return nav.startsWith('zh') ? 'zh' : 'en';
    }
  } catch {
    // ignore
  }
  return 'zh';
}

let currentLocaleSnapshot: Locale = detectInitialLocale();

export function getCurrentLocale(): Locale {
  return currentLocaleSnapshot;
}

export function trStatic(
  zh: string,
  en: string,
  locale: Locale = currentLocaleSnapshot
): string {
  return locale === 'en' ? en : zh;
}

export interface I18nContextValue {
  lang: Locale;
  isEn: boolean;
  setLang: (next: Locale) => void;
  toggleLang: () => void;
  tr: (zh: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [lang, setLangState] = useState<Locale>(() => detectInitialLocale());

  const setLang = useCallback((next: Locale) => {
    currentLocaleSnapshot = next;
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
    if (isHostApp()) {
      void updateHostPrefs({ language: next });
    }
  }, []);

  useEffect(() => {
    const onSyncLang = (ev: Event) => {
      const next = (ev as CustomEvent<Locale>).detail;
      if (next === 'zh' || next === 'en') {
        currentLocaleSnapshot = next;
        setLangState(next);
      }
    };
    window.addEventListener('maillite:sync-lang', onSyncLang);
    return () => window.removeEventListener('maillite:sync-lang', onSyncLang);
  }, []);

  const toggleLang = useCallback(() => {
    setLang(lang === 'zh' ? 'en' : 'zh');
  }, [lang, setLang]);

  useEffect(() => {
    currentLocaleSnapshot = lang;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    }
  }, [lang]);

  const tr = useCallback(
    (zh: string, en: string) => (lang === 'en' ? en : zh),
    [lang]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      isEn: lang === 'en',
      setLang,
      toggleLang,
      tr,
    }),
    [lang, setLang, toggleLang, tr]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    const isEn = currentLocaleSnapshot === 'en';
    return {
      lang: currentLocaleSnapshot,
      isEn,
      setLang: (next: Locale) => {
        currentLocaleSnapshot = next;
      },
      toggleLang: () => {
        currentLocaleSnapshot = currentLocaleSnapshot === 'zh' ? 'en' : 'zh';
      },
      tr: (zh: string, en: string) => (isEn ? en : zh),
    };
  }
  return ctx;
}

export const LangSwitchButton: React.FC<{
  className?: string;
  compact?: boolean;
}> = ({ className = '', compact = false }) => {
  const { isEn, toggleLang } = useI18n();
  return (
    <button
      type="button"
      onClick={toggleLang}
      title={isEn ? '切换为简体中文' : 'Switch to English'}
      aria-label={isEn ? '切换为简体中文' : 'Switch to English'}
      className={`inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer select-none ${
        compact
          ? 'w-7 h-7 text-[11px] font-bold tracking-tight'
          : 'gap-1 px-2 py-1 text-[11px] font-semibold'
      } ${
        className ||
        'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800'
      }`}
    >
      {!compact && <Languages className="w-3.5 h-3.5 shrink-0" />}
      <span>{compact ? (isEn ? '中' : 'EN') : isEn ? '中文' : 'EN'}</span>
    </button>
  );
};

interface PresetTrans {
  label: string;
  domain_desc: string;
  badge: string;
  auth_hint: string;
  auth_button_label: string;
  secondary_label?: string;
}

const EN_PRESETS: Record<string, PresetTrans> = {
  gmail: {
    label: 'Gmail',
    domain_desc: 'gmail.com · Google Account',
    badge: '16-char App Password',
    auth_hint:
      'Ensure 2-Step Verification is enabled on your Google Account, then generate a 16-character App Password below (spaces are stripped automatically when pasted).',
    auth_button_label: 'Generate Google App Password',
    secondary_label: 'Enable 2-Step Verification',
  },
  qq: {
    label: 'QQ Mail',
    domain_desc: 'qq.com / foxmail.com',
    badge: '16-char Auth Code',
    auth_hint:
      'Open QQ Mail Security Settings below, enable POP3/IMAP service, and generate a 16-letter client authorization code.',
    auth_button_label: 'Open QQ Mail Auth Code Settings',
  },
  '163': {
    label: 'NetEase 163',
    domain_desc: '163.com / yeah.net',
    badge: 'Client Auth Code',
    auth_hint:
      'Sign in to 163 Webmail → Settings → POP3/SMTP/IMAP, enable IMAP/SMTP service, and create a client authorization password (RFC 2971 handshake built in).',
    auth_button_label: 'Open 163 Mail IMAP Settings',
  },
  '126': {
    label: 'NetEase 126',
    domain_desc: '126.com · NetEase Mail',
    badge: 'Client Auth Code',
    auth_hint:
      'Sign in to 126 Webmail → Settings → POP3/SMTP/IMAP, enable IMAP service, and generate a client authorization password.',
    auth_button_label: 'Open 126 Mail IMAP Settings',
  },
  icloud: {
    label: 'iCloud Mail',
    domain_desc: 'icloud.com / me.com',
    badge: 'App-Specific Password',
    auth_hint:
      'Sign in to Apple Account Management → Sign-In and Security → App-Specific Passwords to generate a dedicated mail password.',
    auth_button_label: 'Generate Apple App-Specific Password',
  },
  outlook: {
    label: 'Outlook / Hotmail',
    domain_desc: 'outlook.com / hotmail.com',
    badge: 'OAuth2 Sign-In',
    auth_hint:
      'Connect personal Outlook / Hotmail and Microsoft 365 mailboxes passwordlessly via native OAuth2 (XOAUTH2) using either the no-setup public compatibility profile or your own Entra app, or switch to password mode for Exchange accounts with Basic Auth enabled.',
    auth_button_label: 'Check Outlook IMAP Setting',
    secondary_label: 'Entra App Registration (Tenant Required)',
  },
  linuxdo: {
    label: 'LINUX DO Mail',
    domain_desc: 'linux.do · Community Mail',
    badge: 'Auth Token',
    auth_hint:
      'Use an Auth Token generated in the LINUX DO Mail console (recommended) or your mailbox password — not your forum login password. Both IMAP (993) and SMTP (465) use mail.linux.do over TLS.',
    auth_button_label: 'Generate Auth Token',
    secondary_label: 'Client Config',
  },
  yahoo: {
    label: 'Yahoo Mail',
    domain_desc: 'yahoo.com · Yahoo Mail',
    badge: 'App Password',
    auth_hint:
      'Open Yahoo Account Security settings and click "Generate app password" at the bottom.',
    auth_button_label: 'Generate Yahoo App Password',
  },
  yandex: {
    label: 'Yandex Mail',
    domain_desc: 'yandex.com / yandex.ru',
    badge: 'App Password',
    auth_hint:
      'Enable the IMAP protocol in Yandex Mail settings first, then generate a mail app password below.',
    auth_button_label: 'Generate Yandex App Password',
  },
  exmail_qq: {
    label: 'Tencent Exmail',
    domain_desc: 'exmail.qq.com · WeCom Mail',
    badge: 'Client Password',
    auth_hint:
      'Sign in to Tencent Exmail web → Settings → Client Settings, enable WeChat-bound secure login, and generate a dedicated client password.',
    auth_button_label: 'Open Tencent Exmail Console',
  },
  aliyun_qiye: {
    label: 'Alibaba Enterprise Mail',
    domain_desc: 'qiye.aliyun.com · DingTalk Mail',
    badge: 'Client Password',
    auth_hint:
      'Sign in to Alibaba Mail web → Settings → Account & Security to create a third-party client password.',
    auth_button_label: 'Open Alibaba Mail Console',
  },
  feishu: {
    label: 'Feishu / Lark Mail',
    domain_desc: 'feishu.cn / larksuite.com',
    badge: 'Client Password',
    auth_hint:
      'Generate a dedicated password under Feishu/Lark Mail Settings → Third-Party Client Login.',
    auth_button_label: 'View Feishu Mail Password Guide',
  },
  fastmail: {
    label: 'Fastmail',
    domain_desc: 'fastmail.com · Privacy Mail',
    badge: 'App Password',
    auth_hint:
      'Go to Fastmail Settings → Privacy & Security → Integrations to create an IMAP App Password.',
    auth_button_label: 'Create Fastmail App Password',
  },
  zoho: {
    label: 'Zoho Mail',
    domain_desc: 'zoho.com / zohomail.cn',
    badge: 'App-Specific Password',
    auth_hint:
      'Enable IMAP access in Zoho Mail settings first, then generate an App-Specific Password in Zoho Security (use imap.zoho.com.cn for CN accounts).',
    auth_button_label: 'Open Zoho Security Settings',
  },
  custom: {
    label: 'Custom IMAP Server',
    domain_desc: 'Self-hosted / Any IMAP SSL',
    badge: 'Standard IMAP',
    auth_hint:
      'Enter your standard IMAP SSL/TLS hostname, port (typically 993), and mailbox password or app token.',
    auth_button_label: '',
  },
};

export function localizePreset<
  T extends {
    provider: string;
    label: string;
    domain_desc: string;
    badge: string;
    auth_hint: string;
    auth_button_label: string;
    secondary_label?: string;
  },
>(preset: T, isEn: boolean): T {
  if (!isEn) return preset;
  const hit = EN_PRESETS[preset.provider];
  if (!hit) return preset;
  return {
    ...preset,
    label: hit.label,
    domain_desc: hit.domain_desc,
    badge: hit.badge,
    auth_hint: hit.auth_hint,
    auth_button_label: hit.auth_button_label || preset.auth_button_label,
    secondary_label: hit.secondary_label ?? preset.secondary_label,
  };
}

export function localizeProxyLabel(label: string, isEn: boolean): string {
  if (!isEn || !label) return label;
  // 先替换完整短语，再替换通用词，避免“免填端口”被提前拆成“免填Port”导致失配
  return label
    .replace(
      '系统直连 / TUN 虚拟网卡模式（免填端口）',
      'Direct / TUN Virtual NIC Mode (No port needed)'
    )
    .replace('macOS 系统代理', 'macOS System Proxy')
    .replace('Windows 系统代理', 'Windows System Proxy')
    .replace('系统环境变量代理', 'Env System Proxy')
    .replace('混合端口', 'Mixed Port')
    .replace('端口', 'Port')
    .replace('代理', 'Proxy')
    .replace('本地通用', 'Local Generic');
}
