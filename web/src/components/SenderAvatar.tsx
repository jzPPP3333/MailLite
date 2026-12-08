import React from 'react';

export interface BrandMatch {
  id: string;
  renderSvg: () => React.ReactNode;
}

function extractDomain(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  const angle = trimmed.match(/<([^>]+)>/);
  const email = angle ? angle[1] : trimmed;
  const atIdx = email.lastIndexOf('@');
  if (atIdx < 0) {
    // 兼容仅传域名或 sender_key 的场景
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) return email;
    return '';
  }
  return email.slice(atIdx + 1).replace(/[>\s]+$/g, '');
}

function domainEndsWith(domain: string, targets: string[]): boolean {
  if (!domain) return false;
  for (const t of targets) {
    if (domain === t || domain.endsWith(`.${t}`)) return true;
  }
  return false;
}

const BRAND_RENDERERS: Record<string, (() => React.ReactNode) | undefined> = {
  github: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#18181B" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M18 8C12.475 8 8 12.588 8 18.253C8 22.785 10.865 26.625 14.838 27.983C15.338 28.078 15.525 27.762 15.525 27.49C15.525 27.246 15.513 26.438 15.513 25.58C13 26.058 12.35 24.962 12.15 24.388C12.038 24.093 11.55 23.185 11.125 22.94C10.775 22.748 10.275 22.275 11.113 22.263C11.9 22.25 12.463 23.005 12.65 23.313C13.55 24.868 14.988 24.43 15.563 24.16C15.65 23.49 15.913 23.04 16.2 22.783C13.975 22.525 11.65 21.643 11.65 17.723C11.65 16.608 12.038 15.688 12.675 14.97C12.575 14.713 12.225 13.665 12.775 12.255C12.775 12.255 13.613 11.98 15.525 13.305C16.325 13.078 17.175 12.963 18.025 12.963C18.875 12.963 19.725 13.078 20.525 13.305C22.438 11.968 23.275 12.255 23.275 12.255C23.825 13.665 23.475 14.713 23.375 14.97C24.013 15.688 24.4 16.595 24.4 17.723C24.4 21.655 22.063 22.525 19.838 22.783C20.2 23.103 20.513 23.718 20.513 24.678C20.513 26.048 20.5 27.15 20.5 27.49C20.5 27.762 20.688 28.09 21.188 27.983C25.138 26.622 28 22.782 28 18.253C28 12.588 23.525 8 18 8Z"
        fill="white"
      />
    </svg>
  ),
  openai: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#10A37F" />
      <g stroke="white" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="18" cy="18" r="4.2" />
        <path d="M18 8.8C21.2 8.8 23.8 11.2 23.8 14.2V18" />
        <path d="M26 13.4C27.6 16.1 26.8 19.6 24.2 21.1L20.9 23" />
        <path d="M26 22.6C24.4 25.3 20.9 26.3 18.3 24.8L15 22.9" />
        <path d="M18 27.2C14.8 27.2 12.2 24.8 12.2 21.8V18" />
        <path d="M10 22.6C8.4 19.9 9.2 16.4 11.8 14.9L15.1 13" />
        <path d="M10 13.4C11.6 10.7 15.1 9.7 17.7 11.2L21 13.1" />
      </g>
    </svg>
  ),
  anthropic: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#D97757" />
      <path d="M15.2 11L9.5 25H12.4L13.6 21.8H19.1L20.3 25H23.2L17.5 11H15.2ZM14.5 19.3L16.35 14.2L18.2 19.3H14.5Z" fill="white" />
      <path d="M21.4 11L25.8 25H28.5L24.1 11H21.4Z" fill="white" fillOpacity="0.85" />
    </svg>
  ),
  cloudflare: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#FFF7ED" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#FED7AA" />
      <path d="M23.8 22.5H11.6C9.9 22.5 8.5 21.2 8.5 19.5C8.5 18 9.6 16.7 11.1 16.5C11.5 13.7 13.9 11.5 16.9 11.5C19.6 11.5 21.9 13.3 22.6 15.8C23 15.6 23.5 15.5 24 15.5C26 15.5 27.5 17.1 27.5 19C27.5 20.9 25.8 22.5 23.8 22.5Z" fill="#F97316" />
    </svg>
  ),
  stripe: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#635BFF" />
      <path d="M17.3 15.1C17.3 14.2 18.1 13.8 19.3 13.8C20.9 13.8 22.8 14.3 24.3 15.2V11.1C22.6 10.4 21 10.1 19.3 10.1C15.2 10.1 12.5 12.2 12.5 15.6C12.5 20.9 19.8 20.1 19.8 22.4C19.8 23.5 18.8 23.9 17.5 23.9C15.6 23.9 13.4 23.1 11.7 22V26.2C13.6 27 15.6 27.4 17.5 27.4C21.7 27.4 24.6 25.3 24.6 21.8C24.5 16.1 17.3 17.1 17.3 15.1Z" fill="white" />
    </svg>
  ),
  vercel: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#111827" />
      <path d="M18 10.5L26.5 25H9.5L18 10.5Z" fill="white" />
    </svg>
  ),
  linear: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#5E6AD2" />
      <circle cx="18" cy="18" r="8" stroke="white" strokeWidth="2.1" />
      <path d="M12.5 23.5L23.5 12.5" stroke="white" strokeWidth="2" />
    </svg>
  ),
  google: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#FFFFFF" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#E2E8F0" />
      <path d="M25.6 18.2C25.6 17.6 25.5 17.1 25.4 16.6H18V19.7H22.3C22.1 20.7 21.5 21.6 20.6 22.2V24.2H23.2C24.7 22.8 25.6 20.7 25.6 18.2Z" fill="#4285F4" />
      <path d="M18 26C20.1 26 21.9 25.3 23.2 24.2L20.6 22.2C19.9 22.7 19 23 18 23C15.9 23 14.2 21.6 13.6 19.7H10.9V21.8C12.2 24.3 14.9 26 18 26Z" fill="#34A853" />
      <path d="M13.6 19.7C13.4 19.2 13.3 18.6 13.3 18C13.3 17.4 13.4 16.8 13.6 16.3V14.2H10.9C10.3 15.3 10 16.6 10 18C10 19.4 10.3 20.7 10.9 21.8L13.6 19.7Z" fill="#FBBC05" />
      <path d="M18 13C19.2 13 20.2 13.4 21 14.2L23.3 11.9C21.9 10.6 20.1 9.9 18 9.9C14.9 9.9 12.2 11.7 10.9 14.2L13.6 16.3C14.2 14.4 15.9 13 18 13Z" fill="#EA4335" />
    </svg>
  ),
  apple: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#18181B" />
      <path d="M21.9 19.1C21.9 16.9 23.7 15.8 23.8 15.7C22.8 14.2 21.2 14 20.6 13.9C19.3 13.8 18 14.7 17.3 14.7C16.6 14.7 15.6 13.9 14.5 13.9C13.1 13.9 11.8 14.8 11.1 16C9.6 18.6 10.7 22.4 12.1 24.4C12.8 25.4 13.6 26.5 14.7 26.5C15.8 26.4 16.2 25.8 17.5 25.8C18.8 25.8 19.1 26.5 20.3 26.4C21.4 26.4 22.2 25.4 22.9 24.4C23.7 23.2 24 22.1 24.1 22C24 21.9 21.9 21.1 21.9 19.1ZM19.7 12.2C20.3 11.5 20.7 10.5 20.6 9.5C19.7 9.6 18.6 10.1 18 10.8C17.5 11.4 17 12.5 17.1 13.4C18.1 13.5 19.1 12.9 19.7 12.2Z" fill="white" />
    </svg>
  ),
  microsoft: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#F8FAFC" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#E2E8F0" />
      <rect x="10" y="10" width="7.2" height="7.2" rx="1" fill="#F25022" />
      <rect x="18.8" y="10" width="7.2" height="7.2" rx="1" fill="#7FBA00" />
      <rect x="10" y="18.8" width="7.2" height="7.2" rx="1" fill="#00A4EF" />
      <rect x="18.8" y="18.8" width="7.2" height="7.2" rx="1" fill="#FFB900" />
    </svg>
  ),
  feishu: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#EFF6FF" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#DBEAFE" />
      <path d="M10 13.5L18.5 9.5L26.5 16.5L17.5 21L10 13.5Z" fill="#00D6B9" />
      <path d="M10 13.5L17.5 21L14.5 27L9.5 20.5L10 13.5Z" fill="#3370FF" />
      <path d="M17.5 21L26.5 16.5L23.5 25.5L14.5 27L17.5 21Z" fill="#2563EB" />
    </svg>
  ),
  notion: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#FFFFFF" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#CBD5E1" />
      <path d="M12 10.5H21.5L24.5 13V25.5H12V10.5Z" stroke="#18181B" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M15.2 22V14.5L20.8 22V14.5" stroke="#18181B" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  discord: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#5865F2" />
      <path d="M23.5 12.5C22.3 11.9 21 11.5 19.6 11.3L19.1 12.3C18.4 12.2 17.6 12.2 16.9 12.3L16.4 11.3C15 11.5 13.7 11.9 12.5 12.5C10.1 16.1 9.5 19.6 9.8 23C11.4 24.2 13 24.9 14.5 25.4L15.5 23.9C14.9 23.7 14.4 23.4 13.9 23.1C15.2 23.7 16.6 24 18 24C19.4 24 20.8 23.7 22.1 23.1C21.6 23.4 21.1 23.7 20.5 23.9L21.5 25.4C23 24.9 24.6 24.2 26.2 23C26.6 19.1 25.6 15.6 23.5 12.5ZM15.2 20.8C14.3 20.8 13.6 20 13.6 19C13.6 18 14.3 17.2 15.2 17.2C16.1 17.2 16.8 18 16.8 19C16.8 20 16.1 20.8 15.2 20.8ZM20.8 20.8C19.9 20.8 19.2 20 19.2 19C19.2 18 19.9 17.2 20.8 17.2C21.7 17.2 22.4 18 22.4 19C22.4 20 21.7 20.8 20.8 20.8Z" fill="white" />
    </svg>
  ),
  telegram: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#0EA5E9" />
      <path d="M25.5 11.5L9.5 17.7L14.6 19.6L22.5 14.5L16.7 20.4L16.5 24.5L19.2 21.8L23.2 24.8L25.5 11.5Z" fill="white" />
    </svg>
  ),
  slack: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#4A154B" />
      <rect x="11" y="16.2" width="6" height="2.6" rx="1.3" fill="#36C5F0" />
      <rect x="16.2" y="11" width="2.6" height="6" rx="1.3" fill="#2EB67D" />
      <rect x="19" y="17.2" width="6" height="2.6" rx="1.3" fill="#ECB22E" />
      <rect x="17.2" y="19" width="2.6" height="6" rx="1.3" fill="#E01E5A" />
    </svg>
  ),
  aws: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#232F3E" />
      <text x="18" y="19.5" textAnchor="middle" fill="white" fontSize="10.5" fontWeight="800" fontFamily="system-ui, sans-serif">aws</text>
      <path d="M11 23C14.8 25.4 21.2 25.4 25 23" stroke="#FF9900" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  ),
  aliyun: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#FFF7ED" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#FED7AA" />
      <path d="M10.5 14.5L14 12H22L25.5 14.5V21.5L22 24H14L10.5 21.5V14.5Z" stroke="#FF6A00" strokeWidth="2.1" />
      <line x1="15" y1="18" x2="21" y2="18" stroke="#FF6A00" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  ),
  tencent: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#EFF6FF" />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke="#BFDBFE" />
      <path d="M11 13.5H25L20 18.5H24L15 25L17 18.5H11V13.5Z" fill="#0052D9" />
    </svg>
  ),
  netease: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#DC2626" />
      <text x="18" y="22.5" textAnchor="middle" fill="white" fontSize="14.5" fontWeight="800" fontFamily="PingFang SC, sans-serif">網</text>
    </svg>
  ),
  x: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#0F1419" />
      <path d="M19.6 16.8L24.8 10.8H23.5L19 16L15.4 10.8H11.2L16.7 18.8L11.2 25.2H12.5L17.3 19.6L21.1 25.2H25.3L19.6 16.8ZM13 11.8H14.9L23.5 24.2H21.6L13 11.8Z" fill="white" />
    </svg>
  ),
  paypal: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#003087" />
      <path d="M14.5 25H12L14.2 11H19.8C22.5 11 24 12.4 23.6 15.1C23.2 17.9 21.1 19.5 18.2 19.5H15.4L14.5 25Z" fill="#009CDE" />
      <path d="M16.2 26.5H14L15.8 14.5H20.5C22.8 14.5 24 15.7 23.7 18C23.3 20.4 21.6 21.7 19.1 21.7H17L16.2 26.5Z" fill="white" fillOpacity="0.9" />
    </svg>
  ),
  supabase: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#18181B" />
      <path d="M19.5 9.5L11 20H18L16.5 26.5L25 16H18L19.5 9.5Z" fill="#3ECF8E" />
    </svg>
  ),
  figma: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#1E1E1E" />
      <circle cx="20.6" cy="18" r="2.6" fill="#1ABCFE" />
      <rect x="12.8" y="10.2" width="5.2" height="5.2" rx="2.6" fill="#F24E1E" />
      <rect x="18" y="10.2" width="5.2" height="5.2" rx="2.6" fill="#FF7262" />
      <rect x="12.8" y="15.4" width="5.2" height="5.2" rx="2.6" fill="#A259FF" />
      <path d="M12.8 23.2C12.8 21.76 13.96 20.6 15.4 20.6H18V23.2C18 24.64 16.84 25.8 15.4 25.8C13.96 25.8 12.8 24.64 12.8 23.2Z" fill="#0ACF83" />
    </svg>
  ),
  docker: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#0EA5E9" />
      <rect x="10.5" y="16" width="3" height="2.6" rx="0.5" fill="white" />
      <rect x="14.2" y="16" width="3" height="2.6" rx="0.5" fill="white" />
      <rect x="17.9" y="16" width="3" height="2.6" rx="0.5" fill="white" />
      <rect x="14.2" y="12.8" width="3" height="2.6" rx="0.5" fill="white" />
      <rect x="17.9" y="12.8" width="3" height="2.6" rx="0.5" fill="white" />
      <path d="M9.5 19.5H23.5C24.8 19.5 25.8 18.9 26.5 17.8C26.9 18.8 26.5 20.2 25.3 20.8C24.3 23.5 21.3 25 17 25C12.5 25 9.8 22.8 9.5 19.5Z" fill="white" />
    </svg>
  ),
  gitlab: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#292961" />
      <path d="M18 25.5L23.5 16.5H12.5L18 25.5Z" fill="#E24329" />
      <path d="M12.5 16.5L10 19.8L18 25.5L12.5 16.5ZM23.5 16.5L26 19.8L18 25.5L23.5 16.5Z" fill="#FCA326" />
      <path d="M12.5 16.5H15.5L13.8 11L12.5 16.5ZM23.5 16.5H20.5L22.2 11L23.5 16.5Z" fill="#E24329" />
    </svg>
  ),
  steam: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <rect width="36" height="36" rx="9" fill="#171A21" />
      <circle cx="21.5" cy="14.8" r="3.6" stroke="white" strokeWidth="2" />
      <circle cx="14.2" cy="21.8" r="2.5" fill="white" />
      <path d="M9.5 19.8L14.2 21.8L19.2 17.2" stroke="white" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  ),
  maillite: () => (
    <svg viewBox="0 0 36 36" fill="none" className="w-full h-full">
      <defs>
        <linearGradient id="mlAvBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#0f172a" />
          <stop offset="52%" stopColor="#172554" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>
        <linearGradient id="mlAvPL" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#60a5fa" />
          <stop offset="100%" stopColor="#2563eb" />
        </linearGradient>
        <linearGradient id="mlAvPR" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="100%" stopColor="#0284c7" />
        </linearGradient>
      </defs>
      <rect width="36" height="36" fill="url(#mlAvBg)" />
      <rect x="7.6" y="10.7" width="4.2" height="15.2" rx="2.1" fill="url(#mlAvPL)" />
      <rect x="24.2" y="10.7" width="4.2" height="15.2" rx="2.1" fill="url(#mlAvPR)" />
      <path d="M26.3 12.8L18 20.1" stroke="#38bdf8" strokeWidth="4.2" strokeLinecap="round" />
      <path d="M9.7 12.8L18 20.1" stroke="#ffffff" strokeWidth="4.2" strokeLinecap="round" />
    </svg>
  ),
};

const DOMAIN_RULES: Array<{ brand: string; domains: string[] }> = [
  { brand: 'maillite', domains: ['maillite.dev'] },
  { brand: 'github', domains: ['github.com', 'githubusercontent.com', 'githubmail.com'] },
  { brand: 'openai', domains: ['openai.com', 'chatgpt.com'] },
  { brand: 'anthropic', domains: ['anthropic.com', 'claude.ai'] },
  { brand: 'cloudflare', domains: ['cloudflare.com'] },
  { brand: 'stripe', domains: ['stripe.com'] },
  { brand: 'vercel', domains: ['vercel.com', 'zeit.co'] },
  { brand: 'linear', domains: ['linear.app'] },
  { brand: 'google', domains: ['google.com', 'gmail.com', 'youtube.com', 'googlemail.com', 'accounts.google.com'] },
  { brand: 'apple', domains: ['apple.com', 'icloud.com', 'me.com'] },
  { brand: 'microsoft', domains: ['microsoft.com', 'outlook.com', 'hotmail.com', 'live.com', 'office.com', 'azure.com'] },
  { brand: 'feishu', domains: ['feishu.cn', 'larksuite.com', 'larkoffice.com'] },
  { brand: 'notion', domains: ['notion.so', 'makenotion.com'] },
  { brand: 'discord', domains: ['discord.com', 'discordapp.com'] },
  { brand: 'telegram', domains: ['telegram.org', 't.me'] },
  { brand: 'slack', domains: ['slack.com'] },
  { brand: 'aws', domains: ['amazonaws.com', 'amazon.com', 'aws.amazon.com'] },
  { brand: 'aliyun', domains: ['aliyun.com', 'alibaba.com', 'alibabacloud.com', 'alipay.com', 'taobao.com'] },
  { brand: 'tencent', domains: ['qq.com', 'tencent.com', 'weixin.qq.com', 'wechat.com', 'qcloud.com', 'tencentcloud.com'] },
  { brand: 'netease', domains: ['163.com', '126.com', 'yeah.net', 'netease.com'] },
  { brand: 'x', domains: ['x.com', 'twitter.com'] },
  { brand: 'paypal', domains: ['paypal.com'] },
  { brand: 'supabase', domains: ['supabase.io', 'supabase.com'] },
  { brand: 'figma', domains: ['figma.com'] },
  { brand: 'docker', domains: ['docker.com', 'docker.io'] },
  { brand: 'gitlab', domains: ['gitlab.com'] },
  { brand: 'steam', domains: ['steampowered.com', 'steamcommunity.com', 'valvesoftware.com'] },
];

const NAME_KEYWORDS: Array<{ brand: string; pattern: RegExp }> = [
  { brand: 'github', pattern: /\bgithub\b/i },
  { brand: 'openai', pattern: /\b(openai|chatgpt)\b/i },
  { brand: 'anthropic', pattern: /\b(anthropic|claude)\b/i },
  { brand: 'cloudflare', pattern: /\bcloudflare\b/i },
  { brand: 'stripe', pattern: /\bstripe\b/i },
  { brand: 'vercel', pattern: /\bvercel\b/i },
  { brand: 'linear', pattern: /\blinear\b/i },
  { brand: 'feishu', pattern: /(飞书|feishu|lark)/i },
  { brand: 'aliyun', pattern: /(阿里云|支付宝|alibaba|aliyun|alipay)/i },
  { brand: 'tencent', pattern: /(腾讯云|微信团队|tencent|wechat)/i },
  { brand: 'netease', pattern: /(网易|netease)/i },
];

export function matchSenderBrand(address?: string, name?: string): BrandMatch | null {
  const domain = extractDomain(address);
  if (domain) {
    for (const rule of DOMAIN_RULES) {
      if (domainEndsWith(domain, rule.domains)) {
        const renderSvg = BRAND_RENDERERS[rule.brand];
        if (renderSvg) return { id: rule.brand, renderSvg };
      }
    }
  }
  const label = (name || '').trim();
  if (label) {
    for (const kw of NAME_KEYWORDS) {
      if (kw.pattern.test(label)) {
        const renderSvg = BRAND_RENDERERS[kw.brand];
        if (renderSvg) return { id: kw.brand, renderSvg };
      }
    }
  }
  return null;
}

const SOFT_PALETTES = [
  'bg-slate-100 text-slate-700 border-slate-200/80 dark:bg-tg-surface dark:text-tg-text dark:border-white/10',
  'bg-blue-50 text-blue-700 border-blue-200/70 dark:bg-tg-accent/18 dark:text-tg-accent-bright dark:border-tg-accent-soft/25',
  'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-400/20',
  'bg-indigo-50 text-indigo-700 border-indigo-200/70 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-400/20',
  'bg-amber-50 text-amber-700 border-amber-200/70 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-400/20',
  'bg-rose-50 text-rose-700 border-rose-200/70 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-400/20',
];

function computeInitial(name?: string, address?: string): string {
  const clean = (name || '').replace(/["'<>()[\]]/g, '').trim();
  if (clean) {
    const first = Array.from(clean)[0];
    if (first) return first.toUpperCase();
  }
  const addr = (address || '').trim();
  if (addr) {
    const local = addr.split('@')[0].replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '');
    if (local) return Array.from(local)[0].toUpperCase();
  }
  return '@';
}

function hashIndex(seed: string, mod: number): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return h % mod;
}

interface SenderAvatarProps {
  address?: string;
  name?: string;
  sizeClass?: string;
  roundedClass?: string;
  /** 若提供 tgFallback，则未命中品牌时原样渲染 /tg 渐变头像节点 */
  tgFallback?: React.ReactNode;
}

export const SenderAvatar: React.FC<SenderAvatarProps> = ({
  address,
  name,
  sizeClass = 'w-8.5 h-8.5',
  roundedClass = 'rounded-[9px]',
  tgFallback,
}) => {
  const matched = matchSenderBrand(address, name);
  if (matched) {
    return (
      <div className={`${sizeClass} ${roundedClass} overflow-hidden shrink-0 select-none`}>
        {matched.renderSvg()}
      </div>
    );
  }

  if (tgFallback !== undefined) {
    return <>{tgFallback}</>;
  }

  const seed = (address || name || 'mail').toLowerCase();
  const palette = SOFT_PALETTES[hashIndex(seed, SOFT_PALETTES.length)];
  const initial = computeInitial(name, address);

  return (
    <div
      className={`${sizeClass} ${roundedClass} border flex items-center justify-center font-semibold text-xs shrink-0 select-none ${palette}`}
    >
      {initial}
    </div>
  );
};
