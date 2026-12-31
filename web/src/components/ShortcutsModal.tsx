import React, { useEffect } from 'react';
import { Copy, Keyboard, PanelLeftClose, Search, X } from 'lucide-react';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  zh: string;
  en: string;
}

interface OperatorRow {
  syntax: string;
  zh: string;
  en: string;
}

const SHORTCUT_ROWS: ShortcutRow[] = [
  {
    keys: ['/'],
    zh: '快速展开并聚焦邮件列表搜索框',
    en: 'Open and focus the mail list search bar',
  },
  {
    keys: ['⌘K', 'Ctrl+K'],
    zh: '打开或关闭聚光灯搜索与快捷指令面板',
    en: 'Open or close the spotlight search & command palette',
  },
  {
    keys: ['Alt+F', 'Option+F'],
    zh: '切换侧栏折叠 / 沉浸宽屏阅读状态',
    en: 'Toggle sidebar collapse / immersive wide reading',
  },
  {
    keys: ['Alt+C', 'Option+C'],
    zh: '一键复制当前或最新一封邮件的验证码',
    en: 'Copy OTP from the current or latest email',
  },
  {
    keys: ['?'],
    zh: '打开或关闭本快捷键与搜索算子速查面板',
    en: 'Open or close this shortcuts & search operators cheatsheet',
  },
  {
    keys: ['J', 'K'],
    zh: '在邮件列表中切换到下一封 / 上一封',
    en: 'Select next / previous email in the list',
  },
  {
    keys: ['S'],
    zh: '为当前邮件切换星标',
    en: 'Toggle star on the current email',
  },
  {
    keys: ['U'],
    zh: '切换当前邮件的已读 / 未读状态',
    en: 'Toggle read / unread on the current email',
  },
  ...(!IS_LITE_EDITION
    ? [
        {
          keys: ['H'],
          zh: '为当前邮件打开「稍后处理」改期弹层',
          en: 'Snooze the current email (open snooze picker)',
        },
        {
          keys: ['T'],
          zh: '将当前邮件转为待办',
          en: 'Convert the current email to a task',
        },
        {
          keys: ['C', 'R', 'A', 'F'],
          zh: '写信 / 回复 / 全部回复 / 转发（完整版）',
          en: 'Compose / Reply / Reply All / Forward (Full edition)',
        },
      ]
    : []),
  {
    keys: ['#'],
    zh: '删除当前邮件',
    en: 'Delete the current email',
  },
  {
    keys: ['Esc'],
    zh: '关闭面板，或清空当前搜索条件',
    en: 'Close the modal or clear the current search',
  },
];

const OPERATOR_ROWS: OperatorRow[] = [
  {
    syntax: 'from:stripe  from：备注名',
    zh: '按发件人地址、名称或自定义备注名筛选（兼容中文冒号）',
    en: 'Filter by sender address, name or custom alias',
  },
  {
    syntax: 'to:finance@example.com  account:gmail',
    zh: '按收件人 / 抄送 / 投递地址或所属邮箱账号筛选',
    en: 'Filter by To / Cc / Delivered-To or mailbox account',
  },
  {
    syntax: 'subject:"monthly invoice"  body:账单',
    zh: '按主题或正文筛选（自动覆盖中文译文主题与译文正文）',
    en: 'Filter by subject or body (includes translated text)',
  },
  {
    syntax: 'has:attachment  has:otp  has:verify',
    zh: '筛选带附件、含验证码或含确认链接的邮件',
    en: 'Find emails with attachments, OTP codes or verify links',
  },
  {
    syntax: 'is:unread  is:starred  in:sent  in:spam',
    zh: '按状态或文件夹筛选（支持 is:read / is:snoozed / in:inbox）',
    en: 'Filter by status or folder (is:read / is:snoozed / in:inbox)',
  },
  {
    syntax: 'newer_than:7d  older_than:30d  after:today',
    zh: '支持相对时间（7d/2w/3m/today）与绝对日期（YYYY-MM-DD）',
    en: 'Relative time (7d/2w/3m/today) or absolute dates (YYYY-MM-DD)',
  },
  {
    syntax: 'filename:invoice  att:发票',
    zh: '按附件文件名搜索，自动排除内联图片',
    en: 'Search attachment filenames, excluding inline images',
  },
  {
    syntax: 'stripe OR paypal  -广告  -is:read',
    zh: '支持 OR 并集、-关键词 排除普通词或算子、引号短语精确匹配',
    en: 'Supports OR union, -keyword / -operator exclusion & quoted phrases',
  },
  {
    syntax: 're:(?i)order-[0-9]{4}  regex:合同',
    zh: 'RE2 线性安全正则匹配主题、正文、译文、发件人与附件名',
    en: 'RE2 linear-safe regex over subject, body, translation & attachments',
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => {
  const { tr } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-mh-modal-open="1"
      role="dialog"
      aria-modal="true"
      aria-label={tr('键盘快捷键与搜索算子速查', 'Keyboard shortcuts & search operators')}
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[70] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center px-3 py-6 desktop-no-drag"
    >
      <div className="w-full max-w-3xl max-h-[86vh] overflow-hidden rounded-2xl bg-white dark:bg-tg-panel border border-slate-200/90 dark:border-tg-elevated shadow-2xl flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-tg-canvas flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-tg-elevated text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
              <Keyboard className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {tr('键盘快捷键与搜索算子', 'Keyboard Shortcuts & Search Operators')}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-tg-subtle truncate">
                {tr(
                  '按 ? 可随时再次打开本面板，Esc 关闭',
                  'Press ? anytime to reopen this panel, Esc to close'
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('关闭快捷键面板', 'Close shortcuts')}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-faint dark:hover:text-white dark:hover:bg-tg-elevated transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto pane-quiet-scrollbar grid grid-cols-1 md:grid-cols-2 gap-5">
          <section>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-tg-muted mb-2.5">
              <Keyboard className="w-3.5 h-3.5" />
              {tr('全局快捷键', 'Global Shortcuts')}
            </div>
            <div className="space-y-1.5">
              {SHORTCUT_ROWS.map((row) => {
                const isImmersive = row.zh.includes('沉浸');
                const isCopy = row.zh.includes('验证码');
                return (
                  <div
                    key={row.zh}
                    className="rounded-xl border border-slate-200/75 dark:border-tg-elevated bg-slate-50/60 dark:bg-tg-canvas/60 px-3 py-2 flex items-start gap-2.5"
                  >
                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      {isImmersive && <PanelLeftClose className="w-3.5 h-3.5 text-blue-500" />}
                      {isCopy && <Copy className="w-3.5 h-3.5 text-emerald-500" />}
                      {row.keys.map((key) => (
                        <kbd
                          key={key}
                          className="px-1.5 py-0.5 rounded-md border border-slate-300/80 dark:border-tg-border bg-white dark:bg-tg-elevated text-[10px] font-mono text-slate-600 dark:text-slate-300 shadow-2xs"
                        >
                          {key}
                        </kbd>
                      ))}
                    </div>
                    <div className="text-[11.5px] leading-4 text-slate-600 dark:text-tg-subtle">
                      {tr(row.zh, row.en)}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-tg-muted mb-2.5">
              <Search className="w-3.5 h-3.5" />
              {tr('搜索算子与示例', 'Search Operators & Examples')}
            </div>
            <div className="space-y-1.5">
              {OPERATOR_ROWS.map((row) => (
                <div
                  key={row.syntax}
                  className="rounded-xl border border-slate-200/75 dark:border-tg-elevated bg-slate-50/60 dark:bg-tg-canvas/60 px-3 py-2"
                >
                  <code className="block text-[11px] font-mono text-emerald-700 dark:text-emerald-400 break-all">
                    {row.syntax}
                  </code>
                  <div className="text-[11px] leading-4 text-slate-500 dark:text-tg-subtle mt-1">
                    {tr(row.zh, row.en)}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 rounded-xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] leading-4 text-amber-800 dark:text-amber-200">
              {tr(
                '提示：支持在搜索框直接组合多个算子，例如 from:billing@stripe.com has:attachment after:2026-01-01；输入未闭合引号时自动降级为普通分词。',
                'Tip: combine operators in the search box, e.g. from:billing@stripe.com has:attachment after:2026-01-01. Unclosed quotes fall back to plain tokens.'
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};