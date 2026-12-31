import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { X, Layers, UserPlus, Server, KeyRound, AlertCircle, CheckCircle2, FileKey2 } from 'lucide-react';
import { api, type Account, type ProviderPreset, type SystemSettings } from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import {
  useAnimeSlidingPill,
  useModalPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import { localizePreset, useI18n } from '../i18n';
import {
  runPaperRevealAnimation,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import { buildAccountSwitcherList } from '../utils/accountDetail';
import {
  localizeParsedErrorSummary,
  parseAccountConnectionError,
} from '../utils/accountError';
import { AccountStatusDot, ProviderBadge } from './ProviderBadge';
import { AccountBackupPanel } from './account/AccountBackupPanel';
import { BatchImportPanel } from './account/BatchImportPanel';
import { ProviderPickerGrid } from './account/ProviderPickerGrid';
import { SingleAccountForm } from './account/SingleAccountForm';

export type AccountModalTab = 'single' | 'batch' | 'backup';

export interface AccountModalProps {
  open: boolean;
  editingAccount: Account | null;
  initialTab?: AccountModalTab;
  accounts?: Account[];
  onSelectAccount?: (acc: Account) => void;
  onSyncAccount?: (id: number) => void;
  presets: ProviderPreset[];
  onClose: () => void;
  onSaved: () => void;
}

const AccountModeTabsBar: React.FC<{
  tab: AccountModalTab;
  isEn: boolean;
  tr: (zh: string, en: string) => string;
  onSelectTab: (next: AccountModalTab) => void;
}> = ({ tab, isEn, tr, onSelectTab }) => {
  const { containerRef, pillRef } = useAnimeSlidingPill(tab, isEn);
  const items: Array<{
    key: AccountModalTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'single',
      label: tr('选择服务商接入', 'Choose Provider'),
      icon: <UserPlus className="w-3.5 h-3.5" />,
    },
    {
      key: 'batch',
      label: tr('批量导入', 'Batch Import'),
      icon: <Layers className="w-3.5 h-3.5" />,
    },
    {
      key: 'backup',
      label: tr('加密备份', 'Encrypted Backup'),
      icon: <FileKey2 className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-tg-input text-xs"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-panel shadow-xs"
      />
      {items.map((item) => {
        const active = tab === item.key;
        return (
          <button
            key={item.key}
            type="button"
            data-pill-key={item.key}
            onClick={() => onSelectTab(item.key)}
            className={`relative z-10 px-2.5 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
              active
                ? 'text-tg-accent-ink dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
};

export const AccountModal: React.FC<AccountModalProps> = ({
  open,
  editingAccount,
  initialTab = 'single',
  accounts = [],
  onSelectAccount,
  onSyncAccount,
  presets,
  onClose,
  onSaved,
}) => {
  const { isEn, tr } = useI18n();
  const { mounted, backdropRef, panelRef } = useModalPresence(open);
  const retainedEditingAccount = useRetainedValue(editingAccount);
  const wasEditingWhenOpenRef = useRef<boolean>(Boolean(editingAccount));
  if (open) {
    wasEditingWhenOpenRef.current = Boolean(editingAccount);
  }
  const activeEditingAccount = open
    ? editingAccount
    : wasEditingWhenOpenRef.current
    ? retainedEditingAccount
    : null;

  const [tab, setTab] = useState<AccountModalTab>('single');
  const [step, setStep] = useState<'pick' | 'form'>('pick');
  const [selectedPreset, setSelectedPreset] = useState<ProviderPreset | null>(
    null
  );
  const [recentlyHandledEmail, setRecentlyHandledEmail] = useState('');
  const [groupInput, setGroupInput] = useState('');
  const [groupLoadedFor, setGroupLoadedFor] = useState<number | null>(null);
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupSavedHint, setGroupSavedHint] = useState(false);
  const groupQueueRef = useRef<Promise<void>>(Promise.resolve());
  const groupPendingRef = useRef(0);
  const activeAccountIdRef = useRef<number | null>(null);
  const groupPresets = IS_LITE_EDITION
    ? ['常用主号', 'Outlook 接码池', 'Catch-All 域名']
    : [];
  const switcherScrollRef = useRef<HTMLDivElement | null>(null);
  const bodyStageRef = useRef<HTMLDivElement | null>(null);
  const bodyRevealRef = useRef<CancellableMotionHandle | null>(null);
  const prevStageKeyRef = useRef<string>('');
  const wasOpenForStageRef = useRef<boolean>(open);

  useEffect(() => {
    if (!open) {
      setRecentlyHandledEmail('');
      return;
    }
    setTab(editingAccount ? 'single' : initialTab);
    if (editingAccount) {
      setStep('form');
      setSelectedPreset(null);
    } else {
      setStep('pick');
      setSelectedPreset(presets.find((p) => p.provider === 'gmail') || null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingAccount?.id, initialTab]);

  useEffect(() => {
    if (!IS_LITE_EDITION || !open || !activeEditingAccount) {
      setGroupLoadedFor(null);
      return;
    }
    let cancelled = false;
    const accountId = activeEditingAccount.id;
    api
      .getSettings()
      .then((res) => {
        if (cancelled) return;
        setGroupInput(res.settings.account_groups?.[String(accountId)] || '');
        setGroupLoadedFor(accountId);
      })
      .catch(() => {
        if (!cancelled) setGroupLoadedFor(accountId);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeEditingAccount?.id]);

  activeAccountIdRef.current = activeEditingAccount?.id ?? null;

  // 分组保存串行队列：每次执行前重新拉取最新设置，仅合并 account_groups 变更，避免：
  // 1) 失焦保存与预设标签点击并发时后一次保存被 groupSaving 直接丢弃；
  // 2) 用打开弹窗时的旧设置快照覆盖其它端刚修改的代理/通知/安全配置。
  const persistAccountGroup = (value: string): Promise<void> => {
    if (!IS_LITE_EDITION) return Promise.resolve();
    const account = activeEditingAccount;
    if (!account) return Promise.resolve();
    const accountId = account.id;
    const key = String(accountId);
    const nextValue = value.trim();
    groupPendingRef.current += 1;
    setGroupSaving(true);
    const task = groupQueueRef.current.then(async () => {
      try {
        const freshRes = await api.getSettings();
        const fresh = freshRes.settings;
        const prevValue = (fresh.account_groups?.[key] || '').trim();
        if (nextValue === prevValue) return;
        const nextGroups: Record<string, string> = {
          ...(fresh.account_groups || {}),
        };
        if (nextValue) {
          nextGroups[key] = nextValue;
        } else {
          delete nextGroups[key];
        }
        const nextSettings: SystemSettings = {
          ...fresh,
          account_groups: nextGroups,
        };
        await api.saveSettings(nextSettings);
        if (activeAccountIdRef.current === accountId) {
          setGroupSavedHint(true);
          window.setTimeout(() => setGroupSavedHint(false), 1600);
        }
        onSaved();
      } catch {
        // 保留本地输入供用户重试
      }
    });
    const tracked = task.finally(() => {
      groupPendingRef.current = Math.max(0, groupPendingRef.current - 1);
      if (groupPendingRef.current === 0) setGroupSaving(false);
    });
    groupQueueRef.current = tracked;
    return tracked;
  };

  const handleAccountFormSaved = () => {
    void persistAccountGroup(groupInput);
    onSaved();
  };

  const localizedPresets = useMemo(
    () => presets.map((p) => localizePreset(p, isEn)),
    [presets, isEn]
  );

  const editingErr = useMemo(
    () =>
      activeEditingAccount &&
      activeEditingAccount.status === 'error' &&
      activeEditingAccount.last_error
        ? parseAccountConnectionError(activeEditingAccount.last_error)
        : null,
    [activeEditingAccount]
  );

  const errorAccounts = useMemo(
    () =>
      accounts.filter((a) => a.status === 'error' && Boolean(a.last_error)),
    [accounts]
  );

  const switcherAccounts = useMemo(() => {
    if (!activeEditingAccount || !onSelectAccount) {
      return [];
    }
    return buildAccountSwitcherList(accounts);
  }, [activeEditingAccount, onSelectAccount, accounts]);

  const currentStageKey = activeEditingAccount
    ? `edit:${activeEditingAccount.id}`
    : tab === 'single'
    ? `single:${step}`
    : tab;

  useLayoutEffect(() => {
    if (!open || !mounted) {
      wasOpenForStageRef.current = false;
      prevStageKeyRef.current = currentStageKey;
      return;
    }
    if (!wasOpenForStageRef.current) {
      wasOpenForStageRef.current = true;
      prevStageKeyRef.current = currentStageKey;
      return;
    }
    if (prevStageKeyRef.current !== currentStageKey) {
      prevStageKeyRef.current = currentStageKey;
      bodyRevealRef.current?.cancel();
      bodyRevealRef.current = runPaperRevealAnimation(
        bodyStageRef.current,
        'account-modal-stage'
      );
    }
  }, [open, mounted, currentStageKey]);

  useEffect(() => {
    return () => {
      bodyRevealRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // 鼠标滚轮直接横向滚动「已绑邮箱」切换条，并在滚动瞬间临时点亮滑条，静止后自动隐退
  useEffect(() => {
    if (!open || switcherAccounts.length === 0) return;
    const el = switcherScrollRef.current;
    if (!el) return;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const markScrolling = () => {
      el.setAttribute('data-scrolling', '1');
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        hideTimer = null;
        el.removeAttribute('data-scrolling');
      }, 720);
    };
    const handleWheel = (ev: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
      const prev = el.scrollLeft;
      el.scrollLeft += ev.deltaY;
      if (el.scrollLeft !== prev) {
        ev.preventDefault();
        markScrolling();
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('scroll', markScrolling, { passive: true });
    return () => {
      if (hideTimer) clearTimeout(hideTimer);
      el.removeAttribute('data-scrolling');
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('scroll', markScrolling);
    };
  }, [open, switcherAccounts.length]);

  // 打开弹窗或切换当前查看邮箱时，自动将高亮胶囊滚入横向可视区
  useEffect(() => {
    if (!open || !editingAccount) return;
    const el = switcherScrollRef.current;
    if (!el) return;
    const activeBtn = el.querySelector<HTMLElement>('[data-account-switcher-active="1"]');
    activeBtn?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  }, [open, editingAccount?.id]);

  const handleCompletedCurrentAccount = (completedEmail: string): boolean => {
    if (!activeEditingAccount || !editingErr || !onSelectAccount) return false;
    const remaining = errorAccounts.filter(
      (a) => a.id !== activeEditingAccount.id
    );
    if (remaining.length === 0) return false;
    setRecentlyHandledEmail(completedEmail);
    onSelectAccount(remaining[0]);
    return true;
  };

  if (!mounted) return null;

  const selectProviderCard = (p: ProviderPreset) => {
    setSelectedPreset(p);
    setStep('form');
  };

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      className="fixed inset-0 z-50 bg-black/45 dark:bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 desktop-no-drag"
    >
      <div
        ref={panelRef}
        className="bg-white dark:bg-tg-panel rounded-2xl shadow-xl border border-slate-200 dark:border-tg-elevated w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* 弹窗头部 */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-tg-border flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-tg-text truncate">
              {activeEditingAccount
                ? editingErr?.kind === 'auth'
                  ? tr(
                      `重新认证邮箱 · ${activeEditingAccount.email}`,
                      `Re-authenticate · ${activeEditingAccount.email}`
                    )
                  : editingErr
                  ? tr(
                      `修复邮箱连接 · ${activeEditingAccount.email}`,
                      `Fix Connection · ${activeEditingAccount.email}`
                    )
                  : tr(
                      `邮箱详情 · ${activeEditingAccount.email}`,
                      `Mailbox Details · ${activeEditingAccount.email}`
                    )
                : tr('添加邮箱账户', 'Add Mailbox')}
            </h3>
            {editingErr && (
              <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200/90 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                {editingErr.kind === 'auth' ? (
                  <KeyRound className="w-3 h-3" />
                ) : (
                  <AlertCircle className="w-3 h-3" />
                )}
                <span>
                  {editingErr.kind === 'auth'
                    ? tr('需重新认证', 'Re-auth Needed')
                    : editingErr.kind === 'proxy'
                    ? tr('代理/网络超时', 'Proxy / Timeout')
                    : tr('连接异常', 'Connection Error')}
                </span>
              </span>
            )}
            {!activeEditingAccount && (
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30">
                {tr(
                  `${presets.length} 家内置预设 · 含授权码指引`,
                  `${presets.length} Presets · App Password Guides`
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            title={tr('关闭', 'Close')}
            aria-label={tr('关闭', 'Close')}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer mh-pressable"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 已添加邮箱快速切换栏：异常邮箱置顶靠前，无需关闭弹窗即可自由点选任意已绑邮箱查看详情或修复 */}
        {activeEditingAccount && onSelectAccount && (switcherAccounts.length > 0 || recentlyHandledEmail) && (
          <div className="px-6 pt-2.5 pb-1.5 bg-slate-50/80 dark:bg-tg-canvas-deep border-b border-slate-100 dark:border-tg-border space-y-2 shrink-0">
            {recentlyHandledEmail && (
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {tr(
                    `已处理 ${recentlyHandledEmail}，已为您切换至下一个待修复邮箱`,
                    `Updated ${recentlyHandledEmail} — switched to the next mailbox needing attention`
                  )}
                </span>
              </div>
            )}

            {switcherAccounts.length > 0 && (
              <div className="account-switcher-bar flex items-start gap-2.5 min-w-0">
                <span className="shrink-0 pt-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {errorAccounts.length > 0
                    ? tr(
                        `已绑邮箱 (${switcherAccounts.length} · ${errorAccounts.length} 异常):`,
                        `Mailboxes (${switcherAccounts.length} · ${errorAccounts.length} failed):`
                      )
                    : tr(
                        `已绑邮箱 (${switcherAccounts.length}):`,
                        `Mailboxes (${switcherAccounts.length}):`
                      )}
                </span>
                <div
                  ref={switcherScrollRef}
                  className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto account-switcher-scroll pb-1.5"
                >
                  {switcherAccounts.map((acc) => {
                    const active = acc.id === activeEditingAccount.id;
                    const isErr = acc.status === 'error' && Boolean(acc.last_error);
                    const parsed = isErr
                      ? parseAccountConnectionError(acc.last_error)
                      : null;
                    const tag = parsed
                      ? parsed.kind === 'auth'
                        ? tr('重认证', 'Auth')
                        : parsed.kind === 'proxy'
                        ? tr('代理', 'Proxy')
                        : tr('异常', 'Error')
                      : '';
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        data-account-switcher-active={active ? '1' : undefined}
                        onClick={() => {
                          setRecentlyHandledEmail('');
                          onSelectAccount(acc);
                        }}
                        title={
                          parsed
                            ? `${acc.email} · ${localizeParsedErrorSummary(parsed, isEn)}`
                            : `${acc.email} · ${tr(`${acc.total_count} 封`, `${acc.total_count} msgs`)}`
                        }
                        className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer mh-pressable ${
                          active
                            ? isErr
                              ? 'bg-rose-600 text-white border-rose-600 font-semibold shadow-2xs'
                              : 'bg-tg-accent text-white border-tg-accent font-semibold shadow-2xs'
                            : isErr
                            ? 'bg-white hover:bg-rose-50/80 text-slate-700 border-rose-200/90 dark:bg-slate-800/90 dark:hover:bg-rose-950/40 dark:text-slate-200 dark:border-rose-500/35'
                            : 'bg-white hover:bg-slate-100/80 text-slate-700 border-slate-200/90 dark:bg-tg-elevated dark:hover:bg-tg-hover dark:text-tg-text dark:border-white/[0.1]'
                        }`}
                      >
                        <ProviderBadge provider={acc.provider} size="sm" />
                        {!isErr && (
                          <AccountStatusDot status={acc.status} error={acc.last_error} />
                        )}
                        <span className="max-w-[168px] truncate">
                          {acc.display_name || acc.email}
                        </span>
                        {tag ? (
                          <span
                            className={`px-1.5 py-[0.5px] rounded text-[10px] font-medium ${
                              active
                                ? 'bg-white/20 text-white'
                                : 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                            }`}
                          >
                            {tag}
                          </span>
                        ) : (
                          acc.unread_count > 0 && (
                            <span
                              className={`px-1.5 py-[0.5px] rounded-full text-[10px] font-semibold tabular-nums ${
                                active
                                  ? 'bg-white/20 text-white'
                                  : 'bg-slate-100 text-slate-600 dark:bg-white/[0.1] dark:text-tg-muted'
                              }`}
                            >
                              {acc.unread_count}
                            </span>
                          )
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {IS_LITE_EDITION && activeEditingAccount && (
          <div className="px-6 py-2 bg-white dark:bg-tg-panel border-b border-slate-100 dark:border-tg-border flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">
              {tr('账号分组标签', 'Account Group Tag')}
            </span>
            <input
              type="text"
              value={groupInput}
              disabled={groupLoadedFor !== activeEditingAccount.id}
              onChange={(e) => setGroupInput(e.target.value)}
              onBlur={() => void persistAccountGroup(groupInput)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void persistAccountGroup(groupInput);
                }
              }}
              placeholder={tr('输入自定义分组或留空取消分组', 'Custom group or leave empty')}
              className="flex-1 min-w-[140px] px-2 py-1 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-[11.5px] text-slate-900 dark:text-tg-text outline-none focus:border-tg-accent"
            />
            <div className="flex items-center gap-1 flex-wrap">
              {groupPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setGroupInput(preset);
                    void persistAccountGroup(preset);
                  }}
                  className={`px-1.5 py-0.5 rounded-full text-[10px] border cursor-pointer transition-colors ${
                    groupInput.trim() === preset
                      ? 'bg-tg-accent text-white border-tg-accent'
                      : 'border-slate-200 dark:border-tg-border-strong text-slate-600 dark:text-tg-muted hover:bg-slate-50 dark:hover:bg-tg-hover'
                  }`}
                >
                  {tr(preset, preset === '常用主号' ? 'Primary' : preset === 'Outlook 接码池' ? 'Outlook OTP Pool' : 'Catch-All Domain')}
                </button>
              ))}
              <button
                type="button"
                disabled={groupSaving || groupLoadedFor !== activeEditingAccount.id}
                onClick={() => void persistAccountGroup(groupInput)}
                className="px-2 py-0.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-50 text-white text-[10.5px] font-semibold cursor-pointer"
              >
                {groupSaving
                  ? tr('保存中...', 'Saving...')
                  : groupSavedHint
                  ? tr('已保存', 'Saved')
                  : tr('保存分组', 'Save')}
              </button>
            </div>
          </div>
        )}

        {/* 顶部模式切换栏 */}
        {!activeEditingAccount && (
          <div className="px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-tg-border shrink-0">
            <AccountModeTabsBar
              tab={tab}
              isEn={isEn}
              tr={tr}
              onSelectTab={setTab}
            />

            {tab === 'single' && step === 'pick' && (
              <button
                type="button"
                onClick={() => {
                  const custom = localizedPresets.find(
                    (p) => p.provider === 'custom'
                  );
                  if (custom) selectProviderCard(custom);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong hover:bg-slate-50 dark:bg-tg-elevated dark:hover:bg-tg-hover text-[11px] font-medium text-slate-600 dark:text-tg-text cursor-pointer mh-pressable"
              >
                <Server className="w-3 h-3" />
                <span>{tr('手动 IMAP', 'Manual IMAP')}</span>
              </button>
            )}
          </div>
        )}

        {/* 主体区域 */}
        <div
          ref={bodyStageRef}
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          {tab === 'single' && step === 'pick' && !activeEditingAccount ? (
            <ProviderPickerGrid
              presets={presets}
              localizedPresets={localizedPresets}
              onSelectPreset={selectProviderCard}
            />
          ) : tab === 'single' ? (
            <SingleAccountForm
              editingAccount={activeEditingAccount}
              selectedPreset={selectedPreset}
              presets={presets}
              localizedPresets={localizedPresets}
              onBackToPicker={() => setStep('pick')}
              onSaved={handleAccountFormSaved}
              onSyncAccount={onSyncAccount}
              onCompletedCurrentAccount={handleCompletedCurrentAccount}
              onClose={onClose}
            />
          ) : tab === 'batch' ? (
            <BatchImportPanel
              localizedPresets={localizedPresets}
              onSaved={onSaved}
              onClose={onClose}
            />
          ) : (
            <AccountBackupPanel
              accounts={accounts}
              onSaved={onSaved}
              onClose={onClose}
            />
          )}
        </div>
      </div>
    </div>
  );
};
