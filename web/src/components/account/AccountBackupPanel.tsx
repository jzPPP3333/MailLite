import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileKey2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  api,
  copyText,
  formatBytes,
  type Account,
  type BackupConflictMode,
  type BackupGuardStatus,
  type BackupImportResult,
} from '../../api/client';
import { useI18n } from '../../i18n';
import { IS_LITE_EDITION } from '../../edition';
import { downloadOrSaveTextFile } from '../../platform/bridge';
import {
  evaluateBackupExportForm,
  resolvePreviewAccountEffectiveAction,
  toggleExportSelectedAccountIds,
} from '../../utils/accountBackupState';
import { ProviderBadge } from '../ProviderBadge';

export interface AccountBackupPanelProps {
  accounts: Account[];
  defaultMode?: 'export' | 'import';
  embedded?: boolean;
  onSaved?: () => void;
  onClose?: () => void;
}

const MAX_BACKUP_FILE_BYTES = 8 * 1024 * 1024;

export const AccountBackupPanel: React.FC<AccountBackupPanelProps> = ({
  accounts,
  defaultMode,
  embedded = false,
  onSaved,
  onClose,
}) => {
  const { tr } = useI18n();
  const [mode, setMode] = useState<'export' | 'import'>(() => {
    if (defaultMode) return defaultMode;
    return accounts.length > 0 ? 'export' : 'import';
  });

  const [guard, setGuard] = useState<BackupGuardStatus | null>(null);
  const [loadingGuard, setLoadingGuard] = useState(false);

  // 导出状态
  const [exportPass, setExportPass] = useState('');
  const [exportPassConfirm, setExportPassConfirm] = useState('');
  const [showExportPass, setShowExportPass] = useState(false);
  const [authPin, setAuthPin] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [filterPickerOpen, setFilterPickerOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportDone, setExportDone] = useState<{
    filename: string;
    accountCount: number;
    folderCount: number;
    savedPath?: string;
  } | null>(null);

  // 受控明文多段文本导出（复用 BackupGuard）
  const [plainOpen, setPlainOpen] = useState(false);
  const [plainExporting, setPlainExporting] = useState(false);
  const [plainError, setPlainError] = useState('');
  const [plainResult, setPlainResult] = useState<{
    filename: string;
    content: string;
    accountCount: number;
    savedPath?: string;
  } | null>(null);
  const [plainShowRaw, setPlainShowRaw] = useState(false);
  const [plainCopied, setPlainCopied] = useState(false);

  // 导入状态
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [importFile, setImportFile] = useState<{
    name: string;
    size: number;
    content: string;
  } | null>(null);
  const [importPass, setImportPass] = useState('');
  const [showImportPass, setShowImportPass] = useState(false);
  const [conflictMode, setConflictMode] = useState<BackupConflictMode>('skip');
  const [includeFolders, setIncludeFolders] = useState(true);
  const [importing, setImporting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [importError, setImportError] = useState('');
  const [previewReport, setPreviewReport] = useState<BackupImportResult | null>(
    null
  );
  const [importReport, setImportReport] = useState<BackupImportResult | null>(
    null
  );

  useEffect(() => {
    let cancelled = false;
    setLoadingGuard(true);
    api
      .getBackupGuard()
      .then((res) => {
        if (!cancelled) setGuard(res);
      })
      .catch(() => {
        if (!cancelled) setGuard(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingGuard(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveSelectedCount =
    selectedIds.length === 0 ? accounts.length : selectedIds.length;

  const toggleAccountSelect = (id: number) => {
    setSelectedIds((prev) =>
      toggleExportSelectedAccountIds(
        prev,
        accounts.map((a) => a.id),
        id
      )
    );
  };

  const {
    passTooShort,
    passMismatch,
    canSubmit: canSubmitExport,
  } = useMemo(
    () =>
      evaluateBackupExportForm({
        exporting,
        accountCount: accounts.length,
        guard,
        passphrase: exportPass,
        passphraseConfirm: exportPassConfirm,
        authPin,
        totpCode,
      }),
    [
      exporting,
      accounts.length,
      guard,
      exportPass,
      exportPassConfirm,
      authPin,
      totpCode,
    ]
  );

  const handleExport = async () => {
    if (!canSubmitExport) return;
    setExporting(true);
    setExportError('');
    setExportDone(null);
    try {
      const res = await api.exportAccountsBackup({
        passphrase: exportPass,
        account_ids: selectedIds.length > 0 ? selectedIds : undefined,
        auth_pin: guard?.need_pin ? authPin.trim() : undefined,
        totp_code: guard?.need_totp
          ? totpCode.replace(/\s+/g, '')
          : undefined,
      });

      const saveRes = await downloadOrSaveTextFile(
        res.filename,
        res.backup_data,
        'application/json'
      );
      if (!saveRes.ok) {
        setExportError(
          saveRes.error || tr('保存备份文件失败', 'Failed to save backup file')
        );
        return;
      }
      if (saveRes.cancelled) {
        return;
      }

      setExportPass('');
      setExportPassConfirm('');
      setAuthPin('');
      setTotpCode('');
      setExportDone({
        filename: res.filename,
        accountCount: res.account_count,
        folderCount: res.folder_count,
        savedPath: saveRes.saved_path,
      });
    } catch (err: unknown) {
      setExportError(
        err instanceof Error
          ? err.message
          : tr('导出备份包失败', 'Failed to export encrypted backup')
      );
    } finally {
      setExporting(false);
    }
  };

  const plainBlockedByLanHttp =
    guard !== null && !guard.is_loopback && window.location.protocol !== 'https:';
  const plainMissingStepUp = Boolean(
    guard?.reauth_required &&
      ((guard.need_pin && !authPin.trim()) ||
        (guard.need_totp && !totpCode.replace(/\s+/g, '')))
  );
  const canSubmitPlaintext =
    guard !== null &&
    guard.export_allowed &&
    !plainBlockedByLanHttp &&
    !plainExporting &&
    accounts.length > 0 &&
    !plainMissingStepUp;

  const maskMiddle = (value: string, head = 2, tail = 2) => {
    if (!value) return '';
    if (value.length <= head + tail + 2) return '••••••';
    return `${value.slice(0, head)}••••••${value.slice(-tail)}`;
  };

  const formatPlaintextPreview = (
    content: string,
    reveal: boolean
  ): string => {
    if (reveal) return content;
    return content
      .split(/\r?\n/)
      .map((line) => {
        if (!line.includes('----')) return line;
        const parts = line.split('----');
        if (parts.length < 4) return line;
        return [
          parts[0],
          maskMiddle(parts[1], 1, 1),
          maskMiddle(parts[2], 4, 4),
          parts[3],
          ...parts.slice(4),
        ].join('----');
      })
      .join('\n');
  };

  const handleExportPlaintext = async () => {
    if (!IS_LITE_EDITION || !canSubmitPlaintext) return;
    setPlainExporting(true);
    setPlainError('');
    setPlainResult(null);
    setPlainShowRaw(false);
    setPlainCopied(false);
    try {
      const res = await api.exportAccountsPlaintext({
        account_ids: selectedIds.length > 0 ? selectedIds : undefined,
        auth_pin: guard?.need_pin ? authPin.trim() : undefined,
        totp_code: guard?.need_totp
          ? totpCode.replace(/\s+/g, '')
          : undefined,
      });
      setPlainResult({
        filename: res.filename,
        content: res.content,
        accountCount: res.account_count,
      });
    } catch (err: unknown) {
      setPlainError(
        err instanceof Error
          ? err.message
          : tr('导出明文账号凭据失败', 'Failed to export plaintext credentials')
      );
    } finally {
      setPlainExporting(false);
    }
  };

  const handleSavePlaintextFile = async () => {
    if (!plainResult) return;
    const saveRes = await downloadOrSaveTextFile(
      plainResult.filename,
      plainResult.content,
      'text/plain'
    );
    if (!saveRes.ok) {
      setPlainError(
        saveRes.error || tr('保存明文文件失败', 'Failed to save text file')
      );
      return;
    }
    if (saveRes.cancelled) return;
    setPlainResult((prev) =>
      prev ? { ...prev, savedPath: saveRes.saved_path } : prev
    );
  };

  const handleCopyPlaintext = async () => {
    if (!plainResult) return;
    await copyText(plainResult.content);
    setPlainCopied(true);
    window.setTimeout(() => setPlainCopied(false), 1800);
  };

  const loadBackupFile = useCallback(
    async (file: File) => {
      setImportError('');
      setPreviewReport(null);
      setImportReport(null);
      if (file.size <= 0) {
        setImportError(tr('所选备份文件为空', 'Selected backup file is empty'));
        return;
      }
      if (file.size > MAX_BACKUP_FILE_BYTES) {
        setImportError(
          tr(
            '备份文件体积超出 8 MB 上限',
            'Backup file exceeds the 8 MB limit'
          )
        );
        return;
      }
      try {
        const content = await file.text();
        if (!content.trim()) {
          setImportError(tr('所选备份文件为空', 'Selected backup file is empty'));
          return;
        }
        setImportFile({
          name: file.name,
          size: file.size,
          content,
        });
      } catch {
        setImportError(
          tr('读取本地备份文件失败', 'Failed to read local backup file')
        );
      }
    },
    [tr]
  );

  const runImportOrPreview = async (dryRun: boolean) => {
    if (!importFile || !importPass.trim()) return;
    if (dryRun) {
      setPreviewing(true);
    } else {
      setImporting(true);
    }
    setImportError('');
    if (!dryRun) {
      setImportReport(null);
    }
    try {
      const res = await api.importAccountsBackup({
        backup_data: importFile.content,
        passphrase: importPass,
        conflict_mode: conflictMode,
        include_tg_folders: includeFolders,
        dry_run: dryRun,
      });
      if (dryRun) {
        setPreviewReport(res);
      } else {
        setImportReport(res);
        setPreviewReport(null);
        setImportPass('');
        if (
          res.created_count > 0 ||
          res.updated_count > 0 ||
          res.folders_created > 0 ||
          res.folders_merged > 0
        ) {
          onSaved?.();
        }
      }
    } catch (err: unknown) {
      setImportError(
        err instanceof Error
          ? err.message
          : dryRun
            ? tr('解密预览失败', 'Failed to decrypt backup preview')
            : tr('导入加密备份包失败', 'Failed to import encrypted backup')
      );
    } finally {
      setPreviewing(false);
      setImporting(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-tg-text placeholder:text-slate-400 dark:placeholder:text-tg-faint focus:border-tg-accent outline-none text-xs';

  return (
    <div
      className={
        embedded
          ? 'space-y-3.5 text-xs'
          : 'p-6 overflow-y-auto space-y-4 text-xs'
      }
    >
      {/* 导出 / 导入分段切换 */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-tg-input">
          <button
            type="button"
            onClick={() => {
              setMode('export');
              setExportError('');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
              mode === 'export'
                ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {tr('导出加密备份', 'Export Backup')}
              {accounts.length > 0 ? ` (${accounts.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('import');
              setImportError('');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
              mode === 'import'
                ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{tr('导入加密备份', 'Import Backup')}</span>
          </button>
        </div>

        {!loadingGuard && guard && mode === 'export' && (
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium ${
              guard.is_loopback
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                : guard.export_allowed
                  ? 'bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                  : 'bg-rose-50 text-rose-700 border border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
            }`}
          >
            {guard.is_loopback ? (
              <>
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{tr('本机回环保护', 'Loopback Protected')}</span>
              </>
            ) : guard.export_allowed ? (
              <>
                <Lock className="w-3.5 h-3.5" />
                <span>
                  {guard.need_totp
                    ? tr('需口令 / 2FA 二次验证', 'PIN / 2FA Step-up Required')
                    : tr('需访问口令二次验证', 'PIN Step-up Required')}
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>{tr('远程免密已锁定导出', 'Export Locked on Open LAN')}</span>
              </>
            )}
          </span>
        )}
      </div>

      {mode === 'export' ? (
        <div className="space-y-3.5">
          {/* 备份内容说明 */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700/80 text-slate-600 dark:text-slate-300 leading-relaxed">
            {tr(
              '使用 PBKDF2-SHA256 与 AES-256-GCM 口令加密打包：包含邮箱配置、授权码 / 应用专用密码、Outlook OAuth2 刷新令牌与 Client ID、自定义 IMAP/SMTP 服务器、单号独立代理及 /tg 会话分组。请妥善记住加密口令，遗忘后无法恢复。',
              'Encrypted via PBKDF2-SHA256 & AES-256-GCM with your passphrase: includes mailbox configs, app passwords, Outlook OAuth2 refresh tokens & Client IDs, custom IMAP/SMTP servers, per-account proxies, and /tg folders. Keep your passphrase safe — it cannot be recovered if lost.'
            )}
          </div>

          {accounts.length === 0 ? (
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-tg-canvas/60 border border-dashed border-slate-200 dark:border-slate-700 text-center text-slate-500 dark:text-slate-400">
              {tr(
                '当前尚未绑定任何邮箱账号，您可以切换到「导入加密备份」还原已有备份包。',
                'No mailboxes connected yet. Switch to "Import Backup" to restore from an existing .mlbak file.'
              )}
            </div>
          ) : (
            <>
              {/* 可选按需筛选导出邮箱（默认全部，渐进式折叠） */}
              {accounts.length > 1 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setFilterPickerOpen((v) => !v)}
                    className="w-full px-3 py-2 bg-slate-50/80 dark:bg-tg-canvas/50 flex items-center justify-between text-left cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                      {filterPickerOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      <span>{tr('导出邮箱范围', 'Mailboxes to Export')}</span>
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {selectedIds.length === 0
                        ? tr(
                            `全部已添加邮箱 (${accounts.length})`,
                            `All connected mailboxes (${accounts.length})`
                          )
                        : tr(
                            `已选 ${effectiveSelectedCount} / ${accounts.length} 个`,
                            `Selected ${effectiveSelectedCount} / ${accounts.length}`
                          )}
                    </span>
                  </button>

                  {filterPickerOpen && (
                    <div className="p-2.5 max-h-36 overflow-y-auto space-y-1 bg-white dark:bg-tg-panel border-t border-slate-100 dark:border-slate-800">
                      <div className="flex justify-end pb-1">
                        <button
                          type="button"
                          onClick={() => setSelectedIds([])}
                          className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {tr('恢复全选', 'Select All')}
                        </button>
                      </div>
                      {accounts.map((acc) => {
                        const checked =
                          selectedIds.length === 0 ||
                          selectedIds.includes(acc.id);
                        return (
                          <label
                            key={acc.id}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg hover:bg-slate-50 dark:hover:bg-tg-hover cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleAccountSelect(acc.id)}
                                className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                              />
                              <ProviderBadge provider={acc.provider} size="sm" />
                              <span className="truncate text-slate-800 dark:text-slate-200">
                                {acc.email}
                              </span>
                            </span>
                            <span className="shrink-0 text-[10px] text-slate-400">
                              {acc.auth_type === 'oauth2'
                                ? 'OAuth2'
                                : tr('授权码', 'Password')}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {guard && !guard.export_allowed ? (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    {guard.deny_reason ||
                      tr(
                        '局域网免密访问模式下禁止远程导出敏感凭证，请在本机客户端导出或先在「设置 → 安全与 API」中设置访问口令 / 2FA。',
                        'Remote export is disabled in passwordless LAN mode. Export from localhost or configure an Access PIN / 2FA in Settings → Security & API first.'
                      )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* 备份加密口令输入 */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {tr(
                          '设置备份加密口令（至少 6 位）',
                          'Backup Passphrase (min 6 chars)'
                        )}
                      </label>
                      <div className="relative">
                        <input
                          type={showExportPass ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={exportPass}
                          onChange={(e) => setExportPass(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleExport();
                            }
                          }}
                          placeholder={tr(
                            '设置用于解密此备份包的口令',
                            'Enter encryption passphrase'
                          )}
                          className={`${inputCls} pr-9 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowExportPass((v) => !v)}
                          title={
                            showExportPass
                              ? tr('隐藏', 'Hide')
                              : tr('显示', 'Show')
                          }
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showExportPass ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {tr('确认备份加密口令', 'Confirm Passphrase')}
                      </label>
                      <input
                        type={showExportPass ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={exportPassConfirm}
                        onChange={(e) => setExportPassConfirm(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleExport();
                          }
                        }}
                        placeholder={tr(
                          '再次输入加密口令防止手误',
                          'Re-enter passphrase'
                        )}
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>

                  {(passTooShort || passMismatch) && (
                    <div className="text-[11px] text-amber-600 dark:text-amber-400">
                      {passTooShort
                        ? tr(
                            '备份加密口令长度至少需要 6 个字符（建议 8 位以上）',
                            'Passphrase must be at least 6 characters (8+ recommended)'
                          )
                        : tr(
                            '两次输入的备份加密口令不一致',
                            'Passphrases do not match'
                          )}
                    </div>
                  )}

                  {/* 非本机回环 / 云端模式下的访问口令 & 2FA 二次鉴权区块 */}
                  {guard?.reauth_required && (
                    <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-700/50 space-y-2.5">
                      <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                        <Lock className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {tr(
                            '二次安全验证（远程导出敏感凭证保护）',
                            'Step-up Verification (Remote Credential Export)'
                          )}
                        </span>
                      </div>
                      <div
                        className={`grid grid-cols-1 ${
                          guard.need_pin && guard.need_totp
                            ? 'sm:grid-cols-2'
                            : ''
                        } gap-2.5`}
                      >
                        {guard.need_pin && (
                          <div>
                            <label className="block text-[11px] font-medium text-amber-900/90 dark:text-amber-200/90 mb-1">
                              {tr('当前访问安全口令 (PIN)', 'Current Access PIN')}
                            </label>
                            <input
                              type="password"
                              autoComplete="current-password"
                              value={authPin}
                              onChange={(e) => setAuthPin(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleExport();
                                }
                              }}
                              placeholder={tr(
                                '输入 MailLite 访问口令',
                                'Enter MailLite Access PIN'
                              )}
                              className={`${inputCls} font-mono`}
                            />
                          </div>
                        )}
                        {guard.need_totp && (
                          <div>
                            <label className="block text-[11px] font-medium text-amber-900/90 dark:text-amber-200/90 mb-1">
                              {tr(
                                '6 位 2FA 动态验证码',
                                '6-digit 2FA Authenticator Code'
                              )}
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              autoComplete="one-time-code"
                              value={totpCode}
                              onChange={(e) =>
                                setTotpCode(e.target.value.replace(/[^\d]/g, ''))
                              }
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleExport();
                                }
                              }}
                              placeholder="000000"
                              className={`${inputCls} font-mono tracking-widest`}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {exportDone && (
            <div className="p-3 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              <div className="leading-relaxed">
                {tr(
                  `已生成并导出加密备份包 ${exportDone.filename}（含 ${exportDone.accountCount} 个邮箱${
                    exportDone.folderCount > 0
                      ? `、${exportDone.folderCount} 个 /tg 分组`
                      : ''
                  }）。`,
                  `Exported encrypted backup ${exportDone.filename} (${exportDone.accountCount} mailbox(es)${
                    exportDone.folderCount > 0
                      ? `, ${exportDone.folderCount} /tg folder(s)`
                      : ''
                  }).`
                )}
              </div>
            </div>
          )}

          {exportError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{exportError}</span>
            </div>
          )}

          {/* 受控明文多段文本格式导出（复用 BackupGuard） */}
          {IS_LITE_EDITION && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-800/60 overflow-hidden">
            <button
              type="button"
              onClick={() => {
                setPlainOpen((v) => !v);
                setPlainError('');
              }}
              className="w-full px-3 py-2 bg-rose-50/70 dark:bg-rose-950/30 flex items-center justify-between gap-2 text-left cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 font-semibold text-rose-800 dark:text-rose-200">
                {plainOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-rose-400" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-rose-400" />
                )}
                <span>
                  {tr(
                    '导出多段文本格式 (email----password----refresh_token----client_id)',
                    'Export Plaintext Lines (email----password----refresh_token----client_id)'
                  )}
                </span>
              </span>
              <ShieldAlert className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            </button>

            {plainOpen && (
              <div className="p-3 space-y-2.5 bg-white dark:bg-tg-panel border-t border-rose-100 dark:border-rose-900/50">
                <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-[11px] leading-relaxed flex items-start gap-2">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    {tr(
                      '明文导出包含邮箱密码 / 授权码与 OAuth2 刷新令牌，请仅在受信任的本机环境使用，导出后请妥善保管并及时删除临时文件。',
                      'Plaintext export contains mailbox passwords and OAuth2 refresh tokens. Use only on a trusted local machine and delete the file when done.'
                    )}
                  </span>
                </div>

                {plainBlockedByLanHttp && (
                  <div className="p-3 rounded-lg bg-rose-100 dark:bg-rose-950/60 border-2 border-rose-500 text-rose-900 dark:text-rose-200 font-semibold text-[11.5px] leading-relaxed flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                    <span>
                      {tr(
                        '局域网明文 HTTP 禁止导出明文账号凭据，请在本机客户端操作或改用加密备份包',
                        'Plaintext credential export is forbidden over LAN HTTP. Use the local client or export an encrypted backup instead.'
                      )}
                    </span>
                  </div>
                )}

                {!plainBlockedByLanHttp && guard?.reauth_required && (
                  <div className="p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-700/50 space-y-2">
                    <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                      {tr(
                        '明文导出二次安全验证',
                        'Step-up Verification for Plaintext Export'
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {guard.need_pin && (
                        <input
                          type="password"
                          autoComplete="current-password"
                          value={authPin}
                          onChange={(e) => setAuthPin(e.target.value)}
                          placeholder={tr('访问口令 (PIN)', 'Access PIN')}
                          className={`${inputCls} font-mono`}
                        />
                      )}
                      {guard.need_totp && (
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          autoComplete="one-time-code"
                          value={totpCode}
                          onChange={(e) =>
                            setTotpCode(e.target.value.replace(/[^\d]/g, ''))
                          }
                          placeholder={tr('6 位 2FA 验证码', '6-digit 2FA Code')}
                          className={`${inputCls} font-mono tracking-widest`}
                        />
                      )}
                    </div>
                  </div>
                )}

                {plainError && (
                  <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-[11px] flex items-start gap-2">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{plainError}</span>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!canSubmitPlaintext}
                    onClick={() => void handleExportPlaintext()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11.5px] font-medium disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {plainExporting
                        ? tr('正在生成明文...', 'Generating plaintext...')
                        : tr('生成受控明文导出', 'Generate Plaintext Export')}
                    </span>
                  </button>
                </div>

                {plainResult && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[11px] text-slate-600 dark:text-slate-300">
                        {tr(
                          `已生成 ${plainResult.filename}（${plainResult.accountCount} 个邮箱，默认掩码预览）`,
                          `Generated ${plainResult.filename} (${plainResult.accountCount} mailbox(es), masked preview)`
                        )}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPlainShowRaw((v) => !v)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-tg-hover cursor-pointer"
                        >
                          {plainShowRaw ? (
                            <EyeOff className="w-3 h-3" />
                          ) : (
                            <Eye className="w-3 h-3" />
                          )}
                          <span>
                            {plainShowRaw
                              ? tr('掩码显示', 'Mask')
                              : tr('切换明文显示', 'Reveal Plaintext')}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyPlaintext()}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-tg-hover cursor-pointer"
                        >
                          {plainCopied ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          <span>
                            {plainCopied
                              ? tr('已复制', 'Copied')
                              : tr('一键复制', 'Copy')}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSavePlaintextFile()}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>
                            {tr('保存为 .txt 文件', 'Save as .txt')}
                          </span>
                        </button>
                      </div>
                    </div>
                    <pre className="rounded-lg bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700 p-2 font-mono text-[10.5px] leading-relaxed overflow-x-auto max-h-48 overflow-y-auto whitespace-pre select-text text-slate-800 dark:text-slate-200">
                      {formatPlaintextPreview(plainResult.content, plainShowRaw)}
                    </pre>
                    <div className="text-[10.5px] text-rose-600 dark:text-rose-400 font-medium">
                      {tr(
                        '安全提示：明文内容可被直接用于登录邮箱，请勿通过聊天工具或公共网络发送。',
                        'Security note: plaintext credentials can sign in to these mailboxes directly. Never share them over chat or public networks.'
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            {!embedded && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {tr('关闭', 'Close')}
              </button>
            )}
            <button
              type="button"
              disabled={!canSubmitExport}
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {exporting
                  ? tr('正在加密打包...', 'Encrypting & Exporting...')
                  : tr('一键导出加密备份包 (.mlbak)', 'Export Encrypted Backup (.mlbak)')}
              </span>
            </button>
          </div>
        </div>
      ) : (
        /* 导入模式 */
        <div className="space-y-3.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".mlbak,.json,application/json,text/plain"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadBackupFile(f);
              e.target.value = '';
            }}
          />

          {/* 拖拽或点击选择 .mlbak 文件 */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void loadBackupFile(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`p-4 rounded-xl border-2 border-dashed transition-colors cursor-pointer flex items-center justify-between gap-3 ${
              dragOver
                ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-500/10'
                : importFile
                  ? 'border-emerald-300 dark:border-emerald-700/70 bg-emerald-50/40 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-slate-700 hover:border-blue-400 dark:hover:border-slate-500 bg-slate-50/60 dark:bg-tg-canvas/50'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  importFile
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'bg-blue-100/80 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300'
                }`}
              >
                <FileKey2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                {importFile ? (
                  <>
                    <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {importFile.name}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {formatBytes(importFile.size)} ·{' '}
                      {tr('点击可更换备份文件', 'Click to choose another file')}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      {tr(
                        '点击选择或将 .mlbak 加密备份包拖入此处',
                        'Click to choose or drop an encrypted .mlbak backup file here'
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(
                        '自动还原账号凭证、OAuth2 令牌、自定义服务器、独立代理及 /tg 分组',
                        'Restores credentials, OAuth2 refresh tokens, custom servers, proxies & /tg folders'
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>

            <span className="shrink-0 px-2.5 py-1 rounded-lg bg-white dark:bg-tg-elevated border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200">
              {importFile
                ? tr('重新选择', 'Change')
                : tr('选择文件', 'Browse')}
            </span>
          </div>

          {/* 解密口令输入 */}
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              {tr('输入备份包解密口令', 'Backup Decryption Passphrase')}
            </label>
            <div className="relative">
              <input
                type={showImportPass ? 'text' : 'password'}
                autoComplete="current-password"
                value={importPass}
                onChange={(e) => setImportPass(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runImportOrPreview(false);
                  }
                }}
                placeholder={tr(
                  '输入导出该备份包时设置的口令',
                  'Enter the passphrase used when exporting this backup'
                )}
                className={`${inputCls} pr-9 font-mono`}
              />
              <button
                type="button"
                onClick={() => setShowImportPass((v) => !v)}
                title={showImportPass ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                {showImportPass ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {/* 同名邮箱冲突策略 */}
          <div className="space-y-1.5">
            <div className="font-medium text-slate-700 dark:text-slate-300">
              {tr('遇到本地已存在的同名邮箱时：', 'When a mailbox email already exists locally:')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConflictMode('skip')}
                className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  conflictMode === 'skip'
                    ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-500/15 dark:border-blue-400'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-tg-hover'
                }`}
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {tr('跳过同名邮箱（推荐）', 'Skip Existing (Recommended)')}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  {tr(
                    '保留本地同名邮箱现有配置与状态不变，仅导入新邮箱',
                    'Keep local mailbox settings untouched; only add new ones'
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setConflictMode('overwrite')}
                className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  conflictMode === 'overwrite'
                    ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-500/15 dark:border-blue-400'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-tg-hover'
                }`}
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {tr('覆盖更新同名邮箱', 'Overwrite & Update Existing')}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  {tr(
                    '更新服务器、授权码/OAuth2 令牌与代理，保留本地历史邮件',
                    'Update credentials, servers & proxy while keeping local emails'
                  )}
                </div>
              </button>
            </div>
          </div>

          {/* 是否同步还原 /tg 分组 */}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeFolders}
              onChange={(e) => setIncludeFolders(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
            />
            <span className="text-slate-700 dark:text-slate-300">
              {tr(
                '同时导入 /tg 自定义会话分组及关联规则（同名分组自动无损合并）',
                'Also restore /tg custom folders & rules (merges non-destructively if folder exists)'
              )}
            </span>
          </label>

          {/* Dry-run 解密预览卡片 */}
          {previewReport && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {tr(
                    `✓ 口令校验通过：共含 ${previewReport.total_accounts} 个邮箱${
                      previewReport.total_folders > 0
                        ? `、${previewReport.total_folders} 个 /tg 分组`
                        : ''
                    }`,
                    `✓ Passphrase verified: ${previewReport.total_accounts} mailbox(es)${
                      previewReport.total_folders > 0
                        ? `, ${previewReport.total_folders} /tg folder(s)`
                        : ''
                    }`
                  )}
                </span>
                {previewReport.conflict_count > 0 && (
                  <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                    {tr(
                      `检测到 ${previewReport.conflict_count} 个本地同名邮箱`,
                      `${previewReport.conflict_count} existing email match(es)`
                    )}
                  </span>
                )}
              </div>

              {previewReport.preview_accounts &&
                previewReport.preview_accounts.length > 0 && (
                  <div className="max-h-32 overflow-y-auto space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                    {previewReport.preview_accounts.map((item) => {
                      const effectiveAction =
                        resolvePreviewAccountEffectiveAction(
                          item,
                          conflictMode
                        );
                      return (
                        <div
                          key={item.email}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <ProviderBadge
                              provider={item.provider || 'custom'}
                              size="sm"
                            />
                            <span className="truncate font-mono text-slate-700 dark:text-slate-200">
                              {item.email}
                            </span>
                            <span className="text-slate-400">
                              ·{' '}
                              {item.auth_type === 'oauth2'
                                ? 'OAuth2'
                                : tr('授权码', 'Password')}
                            </span>
                          </span>
                          <span
                            className={`shrink-0 px-1.5 py-0.5 rounded font-medium ${
                              effectiveAction === 'create'
                                ? 'bg-emerald-100/80 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                : effectiveAction === 'overwrite'
                                  ? 'bg-amber-100/80 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                  : 'bg-slate-200/80 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {effectiveAction === 'create'
                              ? tr('新增', 'New')
                              : effectiveAction === 'overwrite'
                                ? tr('将覆盖更新', 'Will Overwrite')
                                : tr('将跳过', 'Will Skip')}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
            </div>
          )}

          {/* 正式导入完成报告 */}
          {importReport && (
            <div className="p-3 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5 text-emerald-900 dark:text-emerald-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>
                  {tr(
                    `导入完成：新增 ${importReport.created_count} 个，覆盖更新 ${importReport.updated_count} 个，跳过同名 ${importReport.skipped_count} 个`,
                    `Import complete: ${importReport.created_count} added, ${importReport.updated_count} updated, ${importReport.skipped_count} skipped`
                  )}
                </span>
              </div>
              {(importReport.folders_created > 0 ||
                importReport.folders_merged > 0) && (
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300 pl-5">
                  {tr(
                    `/tg 会话分组：新建 ${importReport.folders_created} 个，合并更新 ${importReport.folders_merged} 个`,
                    `/tg folders: ${importReport.folders_created} created, ${importReport.folders_merged} merged`
                  )}
                </div>
              )}
              {importReport.failed &&
                importReport.failed.map((f, idx) => (
                  <div
                    key={idx}
                    className="text-[11px] text-rose-600 dark:text-rose-400 pl-5"
                  >
                    · {f.email}: {f.error}
                  </div>
                ))}
            </div>
          )}

          {importError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{importError}</span>
            </div>
          )}

          <div className="pt-2 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            {!embedded && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {tr('关闭', 'Close')}
              </button>
            )}
            <button
              type="button"
              disabled={
                previewing || importing || !importFile || !importPass.trim()
              }
              onClick={() => void runImportOrPreview(true)}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium disabled:opacity-50 cursor-pointer"
            >
              {previewing
                ? tr('校验中...', 'Verifying...')
                : tr('校验并预览', 'Verify & Preview')}
            </button>
            <button
              type="button"
              disabled={
                importing || previewing || !importFile || !importPass.trim()
              }
              onClick={() => void runImportOrPreview(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {importing
                  ? tr('正在导入...', 'Importing...')
                  : tr('立即导入并同步', 'Import & Sync Now')}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
