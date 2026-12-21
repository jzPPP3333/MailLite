import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import { api, type ProviderPreset } from '../../api/client';
import { useI18n } from '../../i18n';

export interface BatchImportPanelProps {
  localizedPresets: ProviderPreset[];
  onSaved: () => void;
  onClose: () => void;
}

export const BatchImportPanel: React.FC<BatchImportPanelProps> = ({
  localizedPresets,
  onSaved,
  onClose,
}) => {
  const { tr } = useI18n();
  const [batchLines, setBatchLines] = useState('');
  const [batchLimit, setBatchLimit] = useState(50);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [batchReport, setBatchReport] = useState<{
    created_count: number;
    failed_count: number;
    failed: Array<{ line: string; error: string }>;
  } | null>(null);

  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  const quickAuthPresets = useMemo(
    () =>
      localizedPresets.filter((p) =>
        ['gmail', 'qq', '163', 'icloud', 'outlook'].includes(p.provider)
      ),
    [localizedPresets]
  );

  const validLineCount = useMemo(() => {
    if (!batchLines.trim()) return 0;
    return batchLines
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#')).length;
  }, [batchLines]);

  const handleBatchImport = async () => {
    if (!batchLines.trim()) return;
    setSaving(true);
    setErrorMsg('');
    setBatchReport(null);
    try {
      const res = await api.batchImportAccounts(batchLines, batchLimit);
      setBatchReport(res);
      if (res.created_count > 0) {
        onSaved();
      }
      if (res.failed_count === 0 && res.created_count > 0) {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
        }
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null;
          onClose();
        }, 800);
      }
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('批量导入失败', 'Batch import failed')
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-6 overflow-y-auto space-y-4 text-xs">
      {/* 常用授权码官方生成页快捷入口 */}
      <div className="space-y-2">
        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
          {tr(
            '官方授权码 / 应用专用密码生成入口：',
            'Quick links to generate official App Passwords:'
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {quickAuthPresets.map((p) => (
            <a
              key={p.provider}
              href={p.auth_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/70 dark:bg-blue-500/15 dark:hover:bg-blue-500/25 dark:text-blue-300 dark:border-blue-500/30 font-medium transition-colors"
            >
              <KeyRound className="w-3 h-3" />
              <span>
                {p.provider === 'outlook'
                  ? tr('Outlook IMAP 开关', 'Outlook IMAP Toggle')
                  : tr(`${p.label} 授权码`, `${p.label} App Password`)}
              </span>
              <ExternalLink className="w-3 h-3" />
            </a>
          ))}
        </div>
      </div>

      <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 leading-relaxed">
        {tr(
          '每行填写一个账号，自动根据域名及 DNS MX 记录识别国内外邮局与代理分流；Outlook OAuth2 令牌号直接粘贴 2~5+ 段格式（自动识别 refresh_token 与 client_id，忽略附带辅邮）；末尾可附代理地址（或 direct）。支持分隔符 ',
          'Enter one account per line. IMAP host and proxy rules auto-match by domain & DNS MX; Outlook OAuth2 tokens (2–5+ columns) auto-detect refresh_token & client_id; append a proxy URL (or direct) at the end if needed. Supported delimiters: '
        )}
        <code className="px-1 py-0.5 bg-slate-200/70 dark:bg-slate-700 rounded">
          ----
        </code>
        {tr('、逗号、分号、竖线、冒号或空格：', ', comma, semicolon, pipe, colon, or space:')}
        <pre className="mt-1.5 text-[11px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto">
          {`sub01@gmail.com----abcd efgh ijkl mnop
sub02@outlook.com----pass----M.C5xx_refresh_token----client-uuid
sub03@hotmail.co.uk:pass:client-uuid:M.C5xx_refresh_token
sub04@icloud.com----app-specific-password----1.2.3.5:8080:proxyuser:proxypass
123456@qq.com----qq16charauthcode`}
        </pre>
      </div>

      <textarea
        rows={7}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        value={batchLines}
        onChange={(e) => setBatchLines(e.target.value)}
        placeholder={tr(
          '在此粘贴多行账号与应用专用密码/授权码...',
          'Paste accounts and app passwords here (one per line)...'
        )}
        className="w-full p-3 rounded-xl border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 outline-none font-mono text-xs"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label className="text-slate-600 dark:text-slate-300 font-medium">
            {tr('每个新账号首次拉取邮件数：', 'Initial sync limit per account:')}
          </label>
          {validLineCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300 text-[11px] font-medium">
              {tr(`已识别 ${validLineCount} 行`, `${validLineCount} line(s)`)}
            </span>
          )}
        </div>
        <select
          value={batchLimit}
          onChange={(e) => setBatchLimit(Number(e.target.value))}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-slate-100"
        >
          <option value={20}>{tr('最新 20 封', 'Latest 20')}</option>
          <option value={50}>{tr('最新 50 封', 'Latest 50')}</option>
          <option value={100}>{tr('最新 100 封', 'Latest 100')}</option>
          <option value={200}>{tr('最新 200 封', 'Latest 200')}</option>
          <option value={-1}>
            {tr('全部邮件（按批回填）', 'All emails (batched)')}
          </option>
        </select>
      </div>

      {batchReport && (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700 space-y-1">
          <div className="font-semibold text-slate-800 dark:text-slate-200">
            {tr(
              `成功导入 ${batchReport.created_count} 个账号${
                batchReport.failed_count > 0
                  ? `，失败 ${batchReport.failed_count} 个`
                  : ''
              }`,
              `Imported ${batchReport.created_count} account(s)${
                batchReport.failed_count > 0
                  ? `, ${batchReport.failed_count} failed`
                  : ''
              }`
            )}
          </div>
          {batchReport.failed?.map((f, idx) => (
            <div
              key={idx}
              className="text-rose-600 dark:text-rose-400 text-[11px]"
            >
              · {f.line}: {f.error}
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300">
          {errorMsg}
        </div>
      )}

      <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          {tr('关闭', 'Close')}
        </button>
        <button
          type="button"
          disabled={saving || !batchLines.trim()}
          onClick={handleBatchImport}
          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
        >
          {saving
            ? tr('正在导入...', 'Importing...')
            : tr('导入并启动监听', 'Import & Start Listening')}
        </button>
      </div>
    </div>
  );
};
