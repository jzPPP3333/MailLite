import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  CheckCheck,
  Copy,
  Link2,
  Loader2,
  Menu,
  Send,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import type { ChatBubbleMessage, OTPBotSummary } from '../../api/client';
import { useI18n } from '../../i18n';

export type OTPBotSubFilter = 'all' | 'fresh' | 'unconsumed' | 'magic';

interface BotCommandSpec {
  command: string;
  argHint?: string;
  descZh: string;
  descEn: string;
  takesArg: boolean;
}

const BOT_COMMANDS: BotCommandSpec[] = [
  {
    command: '/mybots',
    descZh: '流内原地管理 Agent 子 Bot 令牌与邮箱白名单',
    descEn: 'In-place card panel to manage Agent sub-bots & whitelists',
    takesArg: false,
  },
  {
    command: '/newbot',
    descZh: '向导式签发「零 AI 读信」隔离 mhb_* 子 Bot 令牌',
    descEn: 'Guided wizard to issue isolated zero-content mhb_* token',
    takesArg: false,
  },
  {
    command: '/fresh',
    descZh: '筛选当前仍处于有效期内的新鲜验证码',
    descEn: 'Filter active unexpired OTPs',
    takesArg: false,
  },
  {
    command: '/otp',
    argHint: '[邮箱/域名]',
    descZh: '按收件子地址或发件平台域名精准检索最新验证码',
    descEn: 'Find latest OTP by recipient address or sender domain',
    takesArg: true,
  },
  {
    command: '/audit',
    descZh: '查看零正文隔离舱近期调用与越权拦截审计流水',
    descEn: 'Inspect Zero-Content Airlock audit & blocked attempts',
    takesArg: false,
  },
  {
    command: '/test',
    argHint: '[示例文本]',
    descZh: '离线诊断提码规则命中梯队与有效期 TTL 解析',
    descEn: 'Diagnose local OTP extraction rules & TTL parser',
    takesArg: true,
  },
  {
    command: '/all',
    descZh: '清除时效与关键字过滤，恢复显示全部验证码',
    descEn: 'Reset filters and show all OTP messages',
    takesArg: false,
  },
  {
    command: '/help',
    descZh: '查看验证码速递 Bot 完整指令说明与实时状态',
    descEn: 'Show OTP Express Bot command guide & live stats',
    takesArg: false,
  },
];

interface TelegramBotComposerProps {
  otpSummary?: OTPBotSummary;
  subFilter: OTPBotSubFilter;
  unreadInLoaded: number;
  latestOTPMessage: ChatBubbleMessage | null;
  copiedId: string | number | null;
  inspectorOpen?: boolean;
  busy?: boolean;
  wizardStep: string;
  wizardHint: string;
  onChangeSubFilter: (next: OTPBotSubFilter) => void;
  onSendCommand: (text: string) => void;
  onCancelWizard: () => void;
  onCopyTextWithKey: (text: string, key: string | number) => void;
  onToggleInspector?: () => void;
  onMarkChatAllRead: () => void;
}

/**
 * 复刻 Telegram Web A BotMenuButton + SlashCommandTooltip：
 * 左侧电报蓝 Menu ↔ ✕ 胶囊菜单、敲 / 实时模糊补全（Tab 补全带参指令、Enter 直发无参指令），配合顶部快捷筛选坞。
 */
export const TelegramBotComposer: React.FC<TelegramBotComposerProps> = ({
  otpSummary,
  subFilter,
  unreadInLoaded,
  latestOTPMessage,
  copiedId,
  inspectorOpen,
  busy = false,
  wizardStep,
  wizardHint,
  onChangeSubFilter,
  onSendCommand,
  onCancelWizard,
  onCopyTextWithKey,
  onToggleInspector,
  onMarkChatAllRead,
}) => {
  const { tr, lang } = useI18n();
  const isEn = lang === 'en';
  const [input, setInput] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [dismissedSlash, setDismissedSlash] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const trimmed = input.trimStart();
  const isSlashTyping =
    trimmed.startsWith('/') && !trimmed.includes(' ') && trimmed.length >= 1;
  const slashPopupOpen = isSlashTyping && !dismissedSlash;

  const matchedCommands = useMemo(() => {
    if (menuOpen && !slashPopupOpen) {
      return BOT_COMMANDS;
    }
    if (!slashPopupOpen) return [];
    const kw = trimmed.toLowerCase();
    return BOT_COMMANDS.filter(
      (c) =>
        c.command.startsWith(kw) ||
        c.descZh.toLowerCase().includes(kw.slice(1)) ||
        c.descEn.toLowerCase().includes(kw.slice(1))
    );
  }, [menuOpen, slashPopupOpen, trimmed]);

  const popupVisible = matchedCommands.length > 0 && (menuOpen || slashPopupOpen);

  useEffect(() => {
    setActiveIdx(0);
  }, [trimmed, menuOpen]);

  useEffect(() => {
    if (!popupVisible) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
        setDismissedSlash(true);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [popupVisible]);

  const applyCommandSelection = (spec: BotCommandSpec, forceSend = false) => {
    setMenuOpen(false);
    setDismissedSlash(false);
    if (spec.takesArg && !forceSend) {
      setInput(`${spec.command} `);
      window.requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    setInput('');
    onSendCommand(spec.command);
  };

  const handleSubmit = () => {
    const val = input.trim();
    if (!val || busy) return;
    setMenuOpen(false);
    setDismissedSlash(false);
    setInput('');
    onSendCommand(val);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (popupVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((prev) => (prev + 1) % matchedCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx(
          (prev) => (prev - 1 + matchedCommands.length) % matchedCommands.length
        );
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const picked = matchedCommands[activeIdx] || matchedCommands[0];
        if (picked) {
          setInput(picked.takesArg ? `${picked.command} ` : picked.command);
          setMenuOpen(false);
          setDismissedSlash(true);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        setDismissedSlash(true);
        return;
      }
      if (e.key === 'Enter' && slashPopupOpen) {
        const picked = matchedCommands[activeIdx];
        if (picked && picked.command !== trimmed) {
          e.preventDefault();
          applyCommandSelection(picked, false);
          return;
        }
      }
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    }
  };

  const freshCount = otpSummary?.fresh_count || 0;
  const verifyOnlyCount = otpSummary?.verify_only_count || 0;

  return (
    <footer
      ref={containerRef}
      className="pointer-events-none tg-floating-dock-veil px-3 sm:px-6 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] shrink-0 relative z-20"
    >
      <div className="pointer-events-auto tg-dock-shrinkable-island relative">
        {/* 上弹斜杠指令匹配菜单 */}
        {popupVisible && (
          <div className="absolute left-0 right-0 sm:right-auto sm:w-[460px] bottom-full mb-2 rounded-2xl bg-white/96 dark:bg-tg-panel/96 backdrop-blur-xl border border-black/[0.09] dark:border-white/[0.12] shadow-xl overflow-hidden select-none">
            <div className="px-3.5 py-2 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between text-[11px] text-[#86868b] dark:text-tg-subtle">
              <span className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400">
                <Zap className="w-3 h-3" />
                <span>
                  {tr(
                    '斜杠指令匹配（↑↓ 选择 · Tab 补全 · Enter 直发）',
                    'Slash Commands (↑↓ select · Tab complete · Enter send)'
                  )}
                </span>
              </span>
              <span className="tabular-nums">
                {tr(
                  `${matchedCommands.length} 个指令`,
                  `${matchedCommands.length} cmds`
                )}
              </span>
            </div>

            <div className="max-h-60 overflow-y-auto py-1">
              {matchedCommands.map((spec, idx) => {
                const active = idx === activeIdx;
                return (
                  <button
                    key={spec.command}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => applyCommandSelection(spec, false)}
                    className={`w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-tg-accent/12 dark:bg-tg-accent/22'
                        : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="min-w-0 flex items-baseline gap-2.5">
                      <span className="font-mono text-[12.5px] font-bold text-tg-accent dark:text-tg-accent-soft shrink-0">
                        {spec.command}
                        {spec.argHint ? (
                          <span className="ml-1 font-normal text-[11px] opacity-75">
                            {spec.argHint}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-[12px] text-[#6e6e73] dark:text-tg-muted truncate">
                        {isEn ? spec.descEn : spec.descZh}
                      </span>
                    </div>
                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.09] text-[10px] font-mono text-[#86868b] dark:text-tg-subtle">
                      {spec.takesArg ? 'Tab ⇥' : 'Enter ↵'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="rounded-[24px] tg-floating-island border border-black/[0.09] dark:border-white/[0.13] focus-within:border-tg-accent/40 dark:focus-within:border-tg-accent-soft/45 px-3.5 py-2.5 space-y-2">
          {/* 向导状态提示条 或 快捷筛选与操作胶囊坞 */}
          {wizardStep ? (
            <div className="flex items-center justify-between gap-2 px-1 text-[11.5px]">
              <span className="inline-flex items-center gap-1.5 text-tg-accent-ink dark:text-tg-accent-soft font-medium truncate">
                <Bot className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{wizardHint}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setInput('');
                  setMenuOpen(false);
                  setDismissedSlash(false);
                  onCancelWizard();
                }}
                className="shrink-0 px-2 py-0.5 rounded-full bg-black/[0.06] hover:bg-black/[0.11] dark:bg-white/[0.09] dark:hover:bg-white/[0.15] text-[11px] text-[#6e6e73] dark:text-tg-muted cursor-pointer"
              >
                {tr('取消 (/cancel)', 'Cancel (/cancel)')}
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-1.5 overflow-x-auto no-scrollbar">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    onChangeSubFilter(subFilter === 'fresh' ? 'all' : 'fresh')
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    subFilter === 'fresh'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#3a3a3c] dark:text-tg-muted'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      subFilter === 'fresh' ? 'bg-white' : 'bg-emerald-500'
                    }`}
                  />
                  <span>
                    {tr(
                      `仅看有效期内${freshCount > 0 ? ` (${freshCount})` : ''}`,
                      `Fresh Only${freshCount > 0 ? ` (${freshCount})` : ''}`
                    )}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onChangeSubFilter(
                      subFilter === 'unconsumed' ? 'all' : 'unconsumed'
                    )
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    subFilter === 'unconsumed'
                      ? 'bg-tg-accent text-white'
                      : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#3a3a3c] dark:text-tg-muted'
                  }`}
                >
                  <Bot className="w-3 h-3" />
                  <span>
                    {tr('仅看未被 Bot 消费', 'Unclaimed by Bot')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onChangeSubFilter(subFilter === 'magic' ? 'all' : 'magic')
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    subFilter === 'magic'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#3a3a3c] dark:text-tg-muted'
                  }`}
                >
                  <Link2 className="w-3 h-3" />
                  <span>
                    {tr(
                      `含纯确认链接${
                        verifyOnlyCount > 0 ? ` (${verifyOnlyCount})` : ''
                      }`,
                      `Include Magic Links${
                        verifyOnlyCount > 0 ? ` (${verifyOnlyCount})` : ''
                      }`
                    )}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                {latestOTPMessage?.otp_code && (
                  <button
                    type="button"
                    onClick={() =>
                      onCopyTextWithKey(
                        latestOTPMessage.otp_code,
                        'footer_otp'
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold transition-colors cursor-pointer tabular-nums"
                  >
                    {copiedId === 'footer_otp' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>
                      {copiedId === 'footer_otp'
                        ? tr('已复制', 'Copied')
                        : latestOTPMessage.otp_code}
                    </span>
                  </button>
                )}

                {onToggleInspector && (
                  <button
                    type="button"
                    data-tg-inspector-toggle="1"
                    onClick={onToggleInspector}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                      inspectorOpen
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                        : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] border-transparent text-[#3a3a3c] dark:text-tg-muted'
                    }`}
                  >
                    <ShieldCheck className="w-3 h-3" />
                    <span>{tr('子 Bot 与审计', 'Bots & Audit')}</span>
                  </button>
                )}

                {unreadInLoaded > 0 && (
                  <button
                    type="button"
                    onClick={onMarkChatAllRead}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[11px] font-medium cursor-pointer"
                  >
                    <CheckCheck className="w-3 h-3" />
                    <span>{tr('全部已读', 'Mark Read')}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 主指令栏：蓝色 Menu 按钮 + 斜杠输入框 + 发送按钮 */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setMenuOpen((v) => !v);
                setDismissedSlash(false);
              }}
              className="h-8.5 px-3 rounded-full bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 shadow-2xs transition-colors cursor-pointer"
            >
              {menuOpen ? (
                <X className="w-3.5 h-3.5" />
              ) : (
                <Menu className="w-3.5 h-3.5" />
              )}
              <span>Menu</span>
            </button>

            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setDismissedSlash(false);
              }}
              onKeyDown={handleKeyDown}
              placeholder={
                wizardStep
                  ? wizardHint
                  : tr(
                      '输入 / 唤起 Bot 指令（如 /newbot 创建子 Bot、/mybots 管理权限、/otp github.com）...',
                      'Type / for Bot commands (e.g. /newbot, /mybots, /otp github.com)...'
                    )
              }
              className="flex-1 min-w-0 h-8.5 px-3 rounded-full bg-white dark:bg-tg-canvas border border-black/[0.07] dark:border-white/[0.09] text-[13px] text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] dark:placeholder:text-tg-faint outline-none focus:border-tg-accent transition-colors"
            />

            <button
              type="button"
              disabled={busy || !input.trim()}
              onClick={handleSubmit}
              title={tr('执行本地 Bot 指令（零网络外传）', 'Run local Bot command')}
              className="w-8.5 h-8.5 rounded-full bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-40 disabled:pointer-events-none text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
};
