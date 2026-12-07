import React, { useEffect, useMemo, useState } from 'react';
import { X, Layers, UserPlus, Server, KeyRound, AlertCircle } from 'lucide-react';
import type { Account, ProviderPreset } from '../api/client';
import { localizePreset, useI18n } from '../i18n';
import { parseAccountConnectionError } from '../utils/accountError';
import { BatchImportPanel } from './account/BatchImportPanel';
import { ProviderPickerGrid } from './account/ProviderPickerGrid';
import { SingleAccountForm } from './account/SingleAccountForm';

export interface AccountModalProps {
  open: boolean;
  editingAccount: Account | null;
  presets: ProviderPreset[];
  onClose: () => void;
  onSaved: () => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  open,
  editingAccount,
  presets,
  onClose,
  onSaved,
}) => {
  const { isEn, tr } = useI18n();
  const [tab, setTab] = useState<'single' | 'batch'>('single');
  const [step, setStep] = useState<'pick' | 'form'>('pick');
  const [selectedPreset, setSelectedPreset] = useState<ProviderPreset | null>(
    null
  );

  useEffect(() => {
    if (!open) return;
    setTab('single');
    if (editingAccount) {
      setStep('form');
      setSelectedPreset(null);
    } else {
      setStep('pick');
      setSelectedPreset(presets.find((p) => p.provider === 'gmail') || null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingAccount?.id]);

  const localizedPresets = useMemo(
    () => presets.map((p) => localizePreset(p, isEn)),
    [presets, isEn]
  );

  const editingErr = useMemo(
    () =>
      editingAccount && editingAccount.status === 'error' && editingAccount.last_error
        ? parseAccountConnectionError(editingAccount.last_error)
        : null,
    [editingAccount]
  );

  if (!open) return null;

  const selectProviderCard = (p: ProviderPreset) => {
    setSelectedPreset(p);
    setStep('form');
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* 弹窗头部 */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              {editingAccount
                ? editingErr?.kind === 'auth'
                  ? tr(
                      `重新认证邮箱 · ${editingAccount.email}`,
                      `Re-authenticate · ${editingAccount.email}`
                    )
                  : editingErr
                  ? tr(
                      `修复邮箱连接 · ${editingAccount.email}`,
                      `Fix Connection · ${editingAccount.email}`
                    )
                  : tr(
                      `编辑邮箱 · ${editingAccount.email}`,
                      `Edit Mailbox · ${editingAccount.email}`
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
            {!editingAccount && (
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
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 顶部模式切换栏 */}
        {!editingAccount && (
          <div className="px-6 pt-2.5 flex items-center justify-between border-b border-slate-100 dark:border-slate-800 shrink-0">
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => setTab('single')}
                className={`pb-2.5 px-1 text-xs font-semibold border-b-2 flex items-center gap-1.5 cursor-pointer ${
                  tab === 'single'
                    ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{tr('选择服务商接入', 'Choose Provider')}</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('batch')}
                className={`pb-2.5 px-1 text-xs font-semibold border-b-2 flex items-center gap-1.5 cursor-pointer ${
                  tab === 'batch'
                    ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{tr('批量导入', 'Batch Import')}</span>
              </button>
            </div>

            {tab === 'single' && step === 'pick' && (
              <button
                type="button"
                onClick={() => {
                  const custom = localizedPresets.find(
                    (p) => p.provider === 'custom'
                  );
                  if (custom) selectProviderCard(custom);
                }}
                className="mb-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                <Server className="w-3 h-3" />
                <span>{tr('手动 IMAP', 'Manual IMAP')}</span>
              </button>
            )}
          </div>
        )}

        {/* 主体区域 */}
        {tab === 'single' && step === 'pick' && !editingAccount ? (
          <ProviderPickerGrid
            presets={presets}
            localizedPresets={localizedPresets}
            onSelectPreset={selectProviderCard}
          />
        ) : tab === 'single' ? (
          <SingleAccountForm
            editingAccount={editingAccount}
            selectedPreset={selectedPreset}
            presets={presets}
            localizedPresets={localizedPresets}
            onBackToPicker={() => setStep('pick')}
            onSaved={onSaved}
            onClose={onClose}
          />
        ) : (
          <BatchImportPanel
            localizedPresets={localizedPresets}
            onSaved={onSaved}
            onClose={onClose}
          />
        )}
      </div>
    </div>
  );
};
