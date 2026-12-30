import React, { useEffect } from 'react';
import { Copy, Keyboard, PanelLeftClose, Search, X } from 'lucide-react';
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
    syntax: 'from:billing@stripe.com',
    zh: '按发件人地址或名称筛选（引号可包短语）',
    en: 'Filter by sender address or name (quotes support phrases)',
  },
  {
    syntax: 'to:finance@example.com',
    zh: '按收件人 / 抄送 / 实际投递地址筛选',
    en: 'Filter by To / Cc / Delivered-To address',
  },
  {
    syntax: 'subject:"monthly invoice"',
    zh: '按邮件主题筛选，支持引号短语',
    en: 'Filter by subject, with quoted phrase support',
  },
  {
    syntax: 'has:attachment  has:otp',
    zh: '筛选带附件或含验证码的邮件',
    en: 'Find emails with attachments or verification codes',
  },
  {
    syntax: 'is:unread  is:read  is:starred',
    zh: '按未读 / 已读 / 星标状态筛选；前缀 - 可取反',
    en: 'Filter by unread / read / starred; prefix with - to negate',
  },
  {
    syntax: 'after:2026-01-01  before:2026-02-01',
    zh: '按收件时间范围筛选（since / until 同义）',
    en: 'Filter by received date (since / until aliases)',
  },
  {
    syntax: 'filename:invoice  att:发票',
    zh: '按附件文件名搜索，排除内联图片附件',
    en: 'Search attachment filenames, excluding inline images',
  },
  {
    syntax: 're:(?i)order-[0-9]{4}  regex:合同',
    zh: 'RE2 线性安全正则匹配主题、正文、发件人与附件名',
    en: 'RE2 linear-safe regex over subject, body, sender & attachment names',
  },
  {
    syntax: '"monthly invoice" -is:read',
    zh: '多个条件按 AND 组合，引号短语按整体匹配',
    en: 'Conditions combine with AND; quoted phrases match as a whole',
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