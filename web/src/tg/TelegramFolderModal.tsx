import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  Briefcase,
  Check,
  Code2,
  Flame,
  Folder,
  KeyRound,
  Plus,
  Receipt,
  Search,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  Account,
  SenderThread,
  TGCustomFolder,
  TGCustomFolderInput,
} from '../api/client';
import { SenderAvatar } from '../components/SenderAvatar';
import { useModalPresence, useRetainedValue } from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import { isOfficialFeedbackEmail } from '../utils/officialFeedback';
import {
  extractRootDomainPattern,
  getAvatarGradient,
  getAvatarInitials,
  matchAnyFolderPattern,
  normalizeFolderPattern,
} from './tgUtils';

export type TGFolderIconName =
  | 'folder'
  | 'briefcase'
  | 'receipt'
  | 'code'
  | 'key'
  | 'star'
  | 'users'
  | 'flame';

export type TGFolderColorName =
  | 'blue'
  | 'emerald'
  | 'amber'
  | 'violet'
  | 'rose'
  | 'cyan';

export function renderTGFolderIcon(
  icon: string,
  className = 'w-3.5 h-3.5 shrink-0'
): React.ReactNode {
  switch (icon) {
    case 'briefcase':
      return <Briefcase className={className} />;
    case 'receipt':
      return <Receipt className={className} />;
    case 'code':
      return <Code2 className={className} />;
    case 'key':
      return <KeyRound className={className} />;
    case 'star':
      return <Star className={className} />;
    case 'users':
      return <Users className={className} />;
    case 'flame':
      return <Flame className={className} />;
    default:
      return <Folder className={className} />;
  }
}

const ICON_OPTIONS: Array<{
  key: TGFolderIconName;
  labelZh: string;
  labelEn: string;
}> = [
  { key: 'folder', labelZh: '文件夹', labelEn: 'Folder' },
  { key: 'briefcase', labelZh: '工作', labelEn: 'Work' },
  { key: 'receipt', labelZh: '财务', labelEn: 'Billing' },
  { key: 'code', labelZh: '开发', labelEn: 'Dev' },
  { key: 'key', labelZh: '安全', labelEn: 'Security' },
  { key: 'star', labelZh: '重要', labelEn: 'VIP' },
  { key: 'users', labelZh: '团队', labelEn: 'Team' },
  { key: 'flame', labelZh: '高频', labelEn: 'Priority' },
];

const COLOR_OPTIONS: Array<{
  key: TGFolderColorName;
  dotClass: string;
  ringClass: string;
}> = [
  { key: 'blue', dotClass: 'bg-tg-accent', ringClass: 'ring-tg-accent' },
  {
    key: 'emerald',
    dotClass: 'bg-emerald-500',
    ringClass: 'ring-emerald-500',
  },
  { key: 'amber', dotClass: 'bg-amber-500', ringClass: 'ring-amber-500' },
  { key: 'violet', dotClass: 'bg-violet-500', ringClass: 'ring-violet-500' },
  { key: 'rose', dotClass: 'bg-rose-500', ringClass: 'ring-rose-500' },
  { key: 'cyan', dotClass: 'bg-cyan-500', ringClass: 'ring-cyan-500' },
];

const GENERIC_MAIL_DOMAINS = new Set([
  '*@gmail.com',
  '*@qq.com',
  '*@163.com',
  '*@126.com',
  '*@outlook.com',
  '*@hotmail.com',
  '*@icloud.com',
  '*@yahoo.com',
  '*@proton.me',
]);

interface TelegramFolderModalProps {
  open: boolean;
  editingFolder: TGCustomFolder | null;
  allFolders?: TGCustomFolder[];
  initialSenderKey?: string;
  accounts: Account[];
  knownSenders: SenderThread[];
  onClose: () => void;
  onSave: (input: TGCustomFolderInput, editingId?: number) => Promise<void>;
  onReorderFolders?: (orderedIds: number[]) => void | Promise<void>;
  onDelete?: (folderId: number) => Promise<void>;
}

export const TelegramFolderModal: React.FC<TelegramFolderModalProps> = ({
  open,
  editingFolder,
  allFolders = [],
  initialSenderKey,
  accounts,
  knownSenders,
  onClose,
  onSave,
  onReorderFolders,
  onDelete,
}) => {
  const { tr } = useI18n();
  const { mounted, backdropRef, panelRef } = useModalPresence(open);
  const retainedEditingFolder = useRetainedValue(editingFolder);
  const wasEditingWhenOpenRef = useRef<boolean>(Boolean(editingFolder));
  if (open) {
    wasEditingWhenOpenRef.current = Boolean(editingFolder);
  }
  const activeEditingFolder = open
    ? editingFolder
    : wasEditingWhenOpenRef.current
    ? retainedEditingFolder
    : null;
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<TGFolderIconName>('folder');
  const [color, setColor] = useState<TGFolderColorName>('blue');
  const [selectedAccounts, setSelectedAccounts] = useState<number[]>([]);
  const [selectedSenders, setSelectedSenders] = useState<string[]>([]);
  const [patterns, setPatterns] = useState<string[]>([]);
  const [patternInput, setPatternInput] = useState('');
  const [senderSearch, setSenderSearch] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setConfirmDelete(false);
    setSenderSearch('');
    setManualEmail('');
    setPatternInput('');

    if (editingFolder) {
      setName(editingFolder.name);
      setIcon((editingFolder.icon as TGFolderIconName) || 'folder');
      setColor((editingFolder.color as TGFolderColorName) || 'blue');
      setSelectedAccounts(editingFolder.account_ids || []);
      setSelectedSenders(editingFolder.sender_keys || []);
      setPatterns(editingFolder.patterns || []);
    } else {
      setName('');
      setIcon('folder');
      setColor('blue');
      setSelectedAccounts([]);
      setPatterns([]);
      const initKey = (initialSenderKey || '').trim().toLowerCase();
      setSelectedSenders(initKey ? [initKey] : []);
    }
  }, [open, editingFolder, initialSenderKey]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const suggestedPatterns = useMemo(() => {
    const candidates: string[] = [];
    const seen = new Set<string>(patterns);
    const pushIfNew = (raw: string) => {
      const norm = normalizeFolderPattern(raw);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        candidates.push(norm);
      }
    };

    if (initialSenderKey) {
      const rootPat = extractRootDomainPattern(initialSenderKey);
      if (rootPat && !GENERIC_MAIL_DOMAINS.has(rootPat)) {
        pushIfNew(rootPat);
      }
    }

    for (const s of knownSenders) {
      const rootPat = extractRootDomainPattern(
        s.sender_address || s.sender_key
      );
      if (rootPat && !GENERIC_MAIL_DOMAINS.has(rootPat)) {
        pushIfNew(rootPat);
      }
      if (candidates.length >= 4) break;
    }

    pushIfNew('*@*.edu.cn');
    pushIfNew('noreply@*');
    return candidates.slice(0, 5);
  }, [initialSenderKey, knownSenders, patterns]);

  const patternMatchedCount = useMemo(() => {
    if (patterns.length === 0) return 0;
    let cnt = 0;
    for (const s of knownSenders) {
      if (matchAnyFolderPattern(patterns, s.sender_key, s.sender_address)) {
        cnt += 1;
      }
    }
    return cnt;
  }, [patterns, knownSenders]);

  const senderDirectory = useMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; address: string; totalCount: number }
    >();
    for (const s of knownSenders) {
      const k = s.sender_key.trim().toLowerCase();
      if (!k) continue;
      map.set(k, {
        key: k,
        name: s.sender_name || k,
        address: s.sender_address || (k.includes('@') ? k : ''),
        totalCount: s.total_count,
      });
    }
    for (const sk of selectedSenders) {
      const k = sk.trim().toLowerCase();
      if (k && !map.has(k)) {
        map.set(k, {
          key: k,
          name: k,
          address: k.includes('@') ? k : '',
          totalCount: 0,
        });
      }
    }
    const kw = senderSearch.trim().toLowerCase();
    return Array.from(map.values())
      .filter((item) => {
        if (!kw) return true;
        return (
          item.name.toLowerCase().includes(kw) ||
          item.address.toLowerCase().includes(kw) ||
          item.key.includes(kw)
        );
      })
      .sort((a, b) => {
        const aSel = selectedSenders.includes(a.key) ? 1 : 0;
        const bSel = selectedSenders.includes(b.key) ? 1 : 0;
        if (aSel !== bSel) return bSel - aSel;
        return b.totalCount - a.totalCount;
      });
  }, [knownSenders, selectedSenders, senderSearch]);

  if (!mounted) return null;

  const editingIndex = activeEditingFolder
    ? allFolders.findIndex((f) => f.id === activeEditingFolder.id)
    : -1;

  const handleShiftFolderOrder = (delta: -1 | 1) => {
    if (!activeEditingFolder || !onReorderFolders || editingIndex < 0) return;
    const targetIdx = editingIndex + delta;
    if (targetIdx < 0 || targetIdx >= allFolders.length) return;
    const ids = allFolders.map((f) => f.id);
    const [moved] = ids.splice(editingIndex, 1);
    ids.splice(targetIdx, 0, moved);
    onReorderFolders(ids);
  };

  const toggleAccount = (id: number) => {
    setSelectedAccounts((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSender = (key: string) => {
    const k = key.trim().toLowerCase();
    if (!k) return;
    setSelectedSenders((prev) =>
      prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]
    );
  };

  const commitPatternTokens = (rawText: string): string[] => {
    const tokens = rawText.split(/[\s,;，；]+/).filter(Boolean);
    if (tokens.length === 0) return patterns;
    const next = [...patterns];
    for (const tk of tokens) {
      const norm = normalizeFolderPattern(tk);
      if (norm && !next.includes(norm)) {
        next.push(norm);
      }
    }
    setPatterns(next);
    setPatternInput('');
    return next;
  };

  const removePattern = (pat: string) => {
    setPatterns((prev) => prev.filter((x) => x !== pat));
  };

  const handleAddManualSender = () => {
    const clean = manualEmail.trim().toLowerCase();
    if (!clean) return;
    if (!selectedSenders.includes(clean)) {
      setSelectedSenders((prev) => [clean, ...prev]);
    }
    setManualEmail('');
  };

  const presets: Array<{
    name: string;
    icon: TGFolderIconName;
    color: TGFolderColorName;
  }> = [
    {
      name: tr('工作客户', 'Work & Clients'),
      icon: 'briefcase',
      color: 'blue',
    },
    {
      name: tr('财务报销', 'Finance & Bills'),
      icon: 'receipt',
      color: 'amber',
    },
    {
      name: tr('开发告警', 'Dev & Cloud'),
      icon: 'code',
      color: 'violet',
    },
    {
      name: tr('高校通知', 'Campus & Edu'),
      icon: 'users',
      color: 'emerald',
    },
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setErrorMsg(tr('请输入文件夹名称', 'Please enter a folder name'));
      return;
    }
    const finalPatterns = patternInput.trim()
      ? commitPatternTokens(patternInput)
      : patterns;

    setSaving(true);
    setErrorMsg('');
    try {
      await onSave(
        {
          name: cleanName,
          icon,
          color,
          sender_keys: selectedSenders,
          account_ids: selectedAccounts,
          patterns: finalPatterns,
        },
        activeEditingFolder?.id
      );
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('保存失败，请重试', 'Failed to save folder')
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!activeEditingFolder || !onDelete) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    try {
      await onDelete(activeEditingFolder.id);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('删除失败，请重试', 'Failed to delete folder')
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      style={!open ? { pointerEvents: 'none' } : undefined}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] rounded-2xl bg-white dark:bg-tg-panel border border-slate-200/80 dark:border-tg-elevated shadow-2xl flex flex-col overflow-hidden"
      >
        {/* 弹窗顶栏 */}
        <div className="px-4 py-3.5 border-b border-slate-200/80 dark:border-tg-canvas flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-selected dark:text-white flex items-center justify-center shrink-0">
              {renderTGFolderIcon(icon, 'w-4 h-4')}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {activeEditingFolder
                  ? tr('编辑会话文件夹', 'Edit Chat Folder')
                  : tr('新建 Telegram 会话文件夹', 'New Chat Folder')}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-tg-subtle truncate">
                {tr(
                  '支持绑定域名后缀通配（新来信自动归入）、指定联系人或整箱邮箱',
                  'Auto-route by domain wildcards, specific contacts, or whole mailboxes'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {activeEditingFolder && onReorderFolders && allFolders.length > 1 && (
              <div className="inline-flex items-center gap-0.5 mr-1 px-1 py-0.5 rounded-full bg-slate-100 dark:bg-tg-surface">
                <button
                  type="button"
                  disabled={editingIndex <= 0}
                  onClick={() => handleShiftFolderOrder(-1)}
                  title={tr('将此文件夹标签左移一位', 'Move folder left')}
                  className="p-1 rounded-full text-slate-600 hover:bg-white disabled:opacity-35 dark:text-tg-muted dark:hover:bg-tg-hover cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] font-medium text-slate-500 dark:text-tg-muted px-1 tabular-nums">
                  {editingIndex + 1}/{allFolders.length}
                </span>
                <button
                  type="button"
                  disabled={
                    editingIndex < 0 || editingIndex >= allFolders.length - 1
                  }
                  onClick={() => handleShiftFolderOrder(1)}
                  title={tr('将此文件夹标签右移一位', 'Move folder right')}
                  className="p-1 rounded-full text-slate-600 hover:bg-white disabled:opacity-35 dark:text-tg-muted dark:hover:bg-tg-hover cursor-pointer"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-subtle dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer mh-pressable"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4">
            {/* 新建时展示一键模板 */}
            {!activeEditingFolder && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 dark:text-tg-muted mb-1.5">
                  {tr('常用模板一键填入', 'Quick Presets')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => {
                        setName(p.name);
                        setIcon(p.icon);
                        setColor(p.color);
                        if (
                          p.name === tr('高校通知', 'Campus & Edu') &&
                          !patterns.includes('*@*.edu.cn')
                        ) {
                          setPatterns((prev) => [...prev, '*@*.edu.cn']);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs bg-slate-100 hover:bg-tg-accent/12 hover:text-tg-accent-ink dark:bg-tg-surface dark:hover:bg-tg-selected/60 text-slate-700 dark:text-tg-text transition-colors cursor-pointer"
                    >
                      {renderTGFolderIcon(p.icon, 'w-3 h-3')}
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 名称 + 颜色 + 图标 */}
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-tg-muted mb-1">
                  {tr('文件夹名称', 'Folder Name')}
                </label>
                <input
                  type="text"
                  maxLength={24}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr(
                    '例如：核心客户 / 财务发票 / 学术科研',
                    'e.g. VIP Clients / Invoices / Edu'
                  )}
                  autoFocus
                  className="w-full h-9 px-3 rounded-xl bg-slate-100 dark:bg-tg-canvas border border-transparent focus:border-tg-accent focus:bg-white dark:focus:bg-tg-canvas-deep text-xs text-slate-900 dark:text-white outline-none transition-colors"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted mb-1.5">
                    {tr('文件夹图标', 'Folder Icon')}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {ICON_OPTIONS.map((opt) => {
                      const active = icon === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setIcon(opt.key)}
                          title={tr(opt.labelZh, opt.labelEn)}
                          className={`w-8 h-8 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                            active
                              ? 'bg-tg-accent text-white shadow-2xs'
                              : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted'
                          }`}
                        >
                          {renderTGFolderIcon(opt.key, 'w-3.5 h-3.5')}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted mb-1.5">
                    {tr('主题色标', 'Accent Color')}
                  </div>
                  <div className="flex items-center gap-2 py-1">
                    {COLOR_OPTIONS.map((c) => {
                      const active = color === c.key;
                      return (
                        <button
                          key={c.key}
                          type="button"
                          onClick={() => setColor(c.key)}
                          className={`w-5 h-5 rounded-full ${c.dotClass} transition-transform cursor-pointer ${
                            active
                              ? `scale-110 ring-2 ${c.ringClass} ring-offset-2 ring-offset-white dark:ring-offset-tg-panel`
                              : 'opacity-75 hover:opacity-100'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* 域名后缀与通配自动入夹规则 */}
            <div className="p-3 rounded-2xl bg-slate-50/90 dark:bg-tg-canvas-deep border border-slate-200/75 dark:border-tg-elevated space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-700 dark:text-tg-text inline-flex items-center gap-1">
                  <AtSign className="w-3.5 h-3.5 text-tg-accent" />
                  <span>
                    {tr(
                      '发件域名后缀与通配规则（新来信自动归入）',
                      'Domain & Wildcard Auto-Rules'
                    )}
                  </span>
                </span>
                {patterns.length > 0 && (
                  <span className="text-[10.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft tabular-nums">
                    {tr(
                      `当前已命中 ${patternMatchedCount} 位联系人`,
                      `Matches ${patternMatchedCount} contacts`
                    )}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={patternInput}
                  onChange={(e) => setPatternInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      commitPatternTokens(patternInput);
                    }
                  }}
                  placeholder={tr(
                    '输入如 @stripe.com、*.edu.cn 或 noreply@* 后回车添加',
                    'e.g. @stripe.com, *.edu.cn, or noreply@*'
                  )}
                  className="flex-1 h-8 px-2.5 rounded-xl bg-white dark:bg-tg-canvas border border-slate-200/80 dark:border-tg-elevated focus:border-tg-accent text-xs text-slate-800 dark:text-slate-100 outline-none"
                />
                <button
                  type="button"
                  onClick={() => commitPatternTokens(patternInput)}
                  className="h-8 px-2.5 rounded-xl bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-selected dark:hover:bg-tg-selected/85 dark:text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 mh-pressable"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{tr('添加', 'Add')}</span>
                </button>
              </div>

              {/* 已生效通配规则胶囊列表 */}
              {patterns.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {patterns.map((pat) => (
                    <span
                      key={pat}
                      className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-0.5 rounded-full bg-tg-accent text-white text-[11px] font-mono font-medium"
                    >
                      <span>{pat}</span>
                      <button
                        type="button"
                        onClick={() => removePattern(pat)}
                        title={tr('移除此通配规则', 'Remove pattern')}
                        className="p-0.5 rounded-full hover:bg-white/20 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* 智能提取的常用域名/通配一键推荐胶囊 */}
              {suggestedPatterns.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="text-[10.5px] text-slate-400 dark:text-tg-faint mr-0.5">
                    {tr('快捷填入:', 'Quick add:')}
                  </span>
                  {suggestedPatterns.map((sug) => (
                    <button
                      key={sug}
                      type="button"
                      onClick={() =>
                        setPatterns((prev) =>
                          prev.includes(sug) ? prev : [...prev, sug]
                        )
                      }
                      className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-white hover:bg-tg-accent/12 dark:bg-tg-panel-alt dark:hover:bg-tg-selected/70 border border-slate-200/80 dark:border-tg-border-strong text-[10.5px] font-mono text-slate-600 hover:text-tg-accent-ink dark:text-tg-muted dark:hover:text-white transition-colors cursor-pointer"
                    >
                      <Plus className="w-2.5 h-2.5" />
                      <span>{sug}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 整箱绑定收件邮箱（多邮箱场景利器） */}
            {accounts.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted">
                    {tr(
                      '自动纳入整个收件邮箱（可选）',
                      'Include Entire Mailboxes (Optional)'
                    )}
                  </span>
                  {selectedAccounts.length > 0 && (
                    <span className="text-[11px] text-tg-accent-ink dark:text-tg-accent-soft tabular-nums">
                      {tr(
                        `已选 ${selectedAccounts.length} 个邮箱`,
                        `${selectedAccounts.length} selected`
                      )}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {accounts.map((acc) => {
                    const checked = selectedAccounts.includes(acc.id);
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => toggleAccount(acc.id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs border transition-colors cursor-pointer max-w-full ${
                          checked
                            ? 'bg-tg-accent/12 border-tg-accent/50 text-tg-accent-ink dark:bg-tg-selected/70 dark:border-tg-accent-soft/50 dark:text-white font-medium'
                            : 'bg-slate-50 hover:bg-slate-100 border-slate-200/80 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt dark:border-tg-border-strong text-slate-600 dark:text-tg-muted'
                        }`}
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded flex items-center justify-center shrink-0 ${
                            checked
                              ? 'bg-tg-accent text-white'
                              : 'border border-slate-300 dark:border-tg-border-strong'
                          }`}
                        >
                          {checked && <Check className="w-2.5 h-2.5" />}
                        </span>
                        <span className="truncate max-w-[190px]">
                          {acc.display_name || acc.email}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 指定联系人会话选择 */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted">
                  {tr('包含指定联系人对话', 'Included Contacts')}
                </span>
                <span className="text-[11px] text-slate-400 dark:text-tg-subtle tabular-nums">
                  {tr(
                    `已选 ${selectedSenders.length} 位联系人`,
                    `${selectedSenders.length} contacts`
                  )}
                </span>
              </div>

              <div className="flex items-center gap-1.5 mb-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={senderSearch}
                    onChange={(e) => setSenderSearch(e.target.value)}
                    placeholder={tr(
                      '筛选已有联系人姓名或邮箱...',
                      'Filter existing contacts...'
                    )}
                    className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-slate-100 dark:bg-tg-canvas text-xs text-slate-800 dark:text-slate-100 outline-none"
                  />
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <input
                    type="text"
                    value={manualEmail}
                    onChange={(e) => setManualEmail(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddManualSender();
                      }
                    }}
                    placeholder={tr('手动加邮箱', 'Add email')}
                    className="w-28 sm:w-36 h-8 px-2.5 rounded-xl bg-slate-100 dark:bg-tg-canvas text-xs text-slate-800 dark:text-slate-100 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualSender}
                    title={tr('添加该发件人邮箱', 'Add sender email')}
                    className="h-8 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200/80 dark:border-tg-elevated divide-y divide-slate-100 dark:divide-tg-panel-alt bg-slate-50/50 dark:bg-tg-canvas-deep">
                {senderDirectory.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400 dark:text-tg-faint">
                    {tr(
                      '暂无匹配联系人（可在上方添加域名通配规则或右侧输入邮箱）',
                      'No matching contacts (add a domain rule above or enter an email)'
                    )}
                  </div>
                ) : (
                  senderDirectory.map((item) => {
                    const checked = selectedSenders.includes(item.key);
                    const matchedByRule = matchAnyFolderPattern(
                      patterns,
                      item.key,
                      item.address
                    );
                    const grad = getAvatarGradient(item.key);
                    const ini = getAvatarInitials(item.name, item.address);
                    return (
                      <div
                        key={item.key}
                        onClick={() => toggleSender(item.key)}
                        className="px-2.5 py-2 flex items-center justify-between gap-2.5 hover:bg-slate-100/80 dark:hover:bg-tg-panel-alt cursor-pointer transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <SenderAvatar
                            address={item.address || item.key}
                            name={
                              isOfficialFeedbackEmail(item.address || item.key)
                                ? 'MailLite'
                                : item.name
                            }
                            sizeClass="w-7 h-7"
                            roundedClass="rounded-full"
                            tgFallback={
                              <div
                                className={`w-7 h-7 rounded-full bg-gradient-to-br ${grad} text-white font-bold text-[11px] flex items-center justify-center shrink-0`}
                              >
                                {ini}
                              </div>
                            }
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                              {item.name}
                            </div>
                            {item.address && item.address !== item.name && (
                              <div className="text-[10.5px] text-slate-400 dark:text-tg-subtle truncate">
                                {item.address}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {matchedByRule && (
                            <span className="px-1.5 py-[1px] rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[10px] font-medium">
                              {tr('域名已命中', 'Auto-matched')}
                            </span>
                          )}
                          {item.totalCount > 0 && (
                            <span className="text-[10.5px] text-slate-400 dark:text-tg-faint tabular-nums">
                              {tr(`${item.totalCount} 封`, `${item.totalCount}`)}
                            </span>
                          )}
                          <span
                            className={`w-4 h-4 rounded-md flex items-center justify-center transition-colors ${
                              checked
                                ? 'bg-tg-accent text-white'
                                : 'border border-slate-300 dark:border-tg-border-strong'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {errorMsg && (
              <div className="px-3 py-2 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs">
                {errorMsg}
              </div>
            )}
          </div>

          {/* 粘性常驻底栏操作区（永不随内容滚出视口） */}
          <div className="px-4 py-3 border-t border-slate-200/80 dark:border-tg-canvas bg-white dark:bg-tg-panel flex items-center justify-between gap-2 shrink-0">
            {activeEditingFolder && onDelete ? (
              <button
                type="button"
                disabled={saving}
                onClick={handleDelete}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer mh-pressable ${
                  confirmDelete
                    ? 'bg-rose-600 text-white'
                    : 'text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/15'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {confirmDelete
                    ? tr('确认移除文件夹（不删邮件）', 'Confirm Remove Folder')
                    : tr('删除文件夹', 'Delete')}
                </span>
              </button>
            ) : (
              <span className="text-[11px] text-slate-400 dark:text-tg-faint">
                {tr(
                  '侧栏文件夹胶囊支持直接按住拖拽排序',
                  'Drag folder pills in sidebar to reorder anytime'
                )}
              </span>
            )}

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover cursor-pointer mh-pressable"
              >
                {tr('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-1.5 rounded-xl bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-55 text-white text-xs font-semibold shadow-2xs cursor-pointer mh-pressable"
              >
                {saving
                  ? tr('保存中...', 'Saving...')
                  : activeEditingFolder
                  ? tr('保存修改', 'Save Changes')
                  : tr('创建文件夹', 'Create Folder')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
