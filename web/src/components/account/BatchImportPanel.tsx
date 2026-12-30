import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import {
  api,
  copyText as copyTextShared,
  type ProviderPreset,
  type BatchTestResponse,
  type EphemeralPreviewResponse,
} from '../../api/client';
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
  const [batchTesting, setBatchTesting] = useState(false);
  const [batchTestReport, setBatchTestReport] = useState<BatchTestResponse | null>(null);
  const [ephemeralLoading, setEphemeralLoading] = useState(false);
  const [ephemeralTruncated, setEphemeralTruncated] = useState(false);
  const [ephemeralReport, setEphemeralReport] =
    useState<EphemeralPreviewResponse | null>(null);
  const [expandedBodies, setExpandedBodies] = useState<Record<string, boolean>>({});
  const [copiedText, setCopiedText] = useState('');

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
        ['gmail', 'qq', '163', 'icloud', 'outlook', 'linuxdo'].includes(p.provider)
      ),
    [localizedPresets]
  );

  const parsedInputLines = useMemo(() => {
    if (!batchLines.trim()) return [];
    return batchLines
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#'));
  }, [batchLines]);
  const validLineCount = parsedInputLines.length;
  const busy = saving || batchTesting || ephemeralLoading;

  const transportLabel = (transport?: string) => {
    if (!transport) return tr('未知通道', 'Unknown');
    if (transport === 'graph_api') return 'Graph API';
    if (transport === 'imap_oauth2') return 'IMAP OAuth2';
    if (transport === 'imap_tls') return 'IMAP TLS';
    return transport;
  };

  const formatTime = (value: string) => {
    if (!value) return '';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
  };

  const copyText = async (text: string) => {
    // 统一走 api/client 的 copyText（宿主桌面端桥接 → navigator.clipboard → execCommand 兜底）
    const ok = await copyTextShared(text);
    if (!ok) {
      setErrorMsg(tr('复制失败，请手动选择文本复制', 'Copy failed, please copy manually'));
      return;
    }
    setCopiedText(text);
    window.setTimeout(() => {
      setCopiedText((prev) => (prev === text ? '' : prev));
    }, 1500);
  };

  const handleBatchTest = async () => {
    if (!batchLines.trim()) return;
    setBatchTesting(true);
    setErrorMsg('');
    setBatchTestReport(null);
    try {
      const res = await api.batchTestAccounts({ lines: batchLines });
      setBatchTestReport(res);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : tr('批量验活失败', 'Batch test failed')
      );
    } finally {
      setBatchTesting(false);
    }
  };

  const handleEphemeralPreview = async () => {
    const exceededLimit = parsedInputLines.length > 10;
    const lines = parsedInputLines.slice(0, 10).join('\n');
    if (!lines) return;
    setEphemeralTruncated(exceededLimit);
    setEphemeralLoading(true);
    setErrorMsg('');
    setEphemeralReport(null);
    setExpandedBodies({});
    try {
      const res = await api.ephemeralPreview({ lines, per_account_limit: 5 });
      setEphemeralReport(res);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('无痕快查失败', 'Ephemeral preview failed')
      );
    } finally {
      setEphemeralLoading(false);
    }
  };

  const applyOnlyPassedLines = () => {
    if (!batchTestReport) return;
    // 按邮箱而非旧行号匹配验活结果：验活后用户可能已编辑文本，旧索引会误删通过行/保留失败行
    const passedEmails = new Set<string>();
    for (const item of batchTestReport.results) {
      if (!item?.success) continue;
      const email = (item.email || '').trim().toLowerCase();
      if (email) passedEmails.add(email);
    }
    if (passedEmails.size === 0) return;
    const keepLine = (line: string): boolean => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return false;
      const parts = trimmed.split(/----+|\t+|\|+|,+| {2,}/);
      for (const part of parts) {
        const token = part.trim().toLowerCase();
        if (token.includes('@') && !token.includes('://') && passedEmails.has(token)) {
          return true;
        }
      }
      return false;
    };
    const kept = parsedInputLines.filter(keepLine);
    setBatchLines(kept.join('\n'));
  };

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
                  : p.provider === 'linuxdo'
                  ? tr('LINUX DO 认证令牌', 'LINUX DO Auth Token')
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
        onChange={(e) => {
          setBatchLines(e.target.value);
          if (ephemeralTruncated) setEphemeralTruncated(false);
        }}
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

      {batchTestReport && (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-800 dark:text-slate-200">
              {tr(
                `批量验活完成：通过 ${batchTestReport.success_count} / 失败 ${batchTestReport.failed_count}`,
                `Batch test done: ${batchTestReport.success_count} passed / ${batchTestReport.failed_count} failed`
              )}
            </div>
            {batchTestReport.success_count > 0 && batchTestReport.failed_count > 0 && (
              <button
                type="button"
                onClick={applyOnlyPassedLines}
                className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 dark:text-emerald-300 dark:border-emerald-500/30 font-medium cursor-pointer"
              >
                {tr('仅保留验活通过的行', 'Keep passed lines only')}
              </button>
            )}
          </div>
          <div className="space-y-1 max-h-56 overflow-y-auto">
            {batchTestReport.results.map((item) => (
              <div
                key={`${item.index}-${item.email}-${item.line || ''}`}
                className="flex flex-wrap items-center gap-2 px-2 py-1.5 rounded-lg bg-white/80 dark:bg-tg-input/70"
              >
                <span className={item.success ? 'text-emerald-600' : 'text-rose-600'}>
                  {item.success ? '✓' : '✕'}
                </span>
                <span className="font-medium text-slate-700 dark:text-tg-text break-all">
                  {item.email || item.line || `#${item.index + 1}`}
                </span>
                {item.success ? (
                  <>
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-tg-canvas text-slate-600 dark:text-slate-300 text-[10px] font-mono">
                      {transportLabel(item.transport_used)}
                    </span>
                    <span className="text-slate-500 dark:text-tg-subtle">
                      {item.latency_ms} ms
                    </span>
                    <span className="text-slate-500 dark:text-tg-subtle">
                      {tr(`${item.message_count} 封`, `${item.message_count} msg(s)`)}
                    </span>
                  </>
                ) : (
                  <span className="text-rose-600 dark:text-rose-400 break-all">
                    {item.error || tr('验活失败', 'Test failed')}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {ephemeralTruncated && (
        <div
          role="status"
          data-ephemeral-limit-notice="1"
          className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200"
        >
          {tr(
            '无痕快查单次最多预览前 10 个账号，其余行已忽略',
            'Ephemeral preview checks up to 10 accounts at once; remaining lines were skipped'
          )}
        </div>
      )}

      {ephemeralReport && (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/70 border border-slate-200 dark:border-slate-700 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-800 dark:text-slate-200">
              {tr(
                `无痕快查完成：成功 ${ephemeralReport.success_count} / 失败 ${ephemeralReport.failed_count}`,
                `Ephemeral preview done: ${ephemeralReport.success_count} ok / ${ephemeralReport.failed_count} failed`
              )}
            </div>
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30 text-[10.5px] font-medium">
              {tr(
                '内存直连只读 · 零落盘零入库 · 不改远端未读状态',
                'In-memory read-only · zero disk/database · unread state untouched'
              )}
            </span>
          </div>
          <div className="space-y-2">
            {ephemeralReport.results.map((acc) => (
              <div
                key={acc.index}
                className="p-3 rounded-xl border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input space-y-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className={acc.success ? 'text-emerald-600' : 'text-rose-600'}>
                    {acc.success ? '✓' : '✕'}
                  </span>
                  <span className="font-semibold text-slate-800 dark:text-tg-text break-all">
                    {acc.email}
                  </span>
                  {acc.success && (
                    <>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-tg-canvas text-slate-600 dark:text-slate-300 text-[10px] font-mono">
                        {transportLabel(acc.transport_used)}
                      </span>
                      <span className="text-slate-500 dark:text-tg-subtle">
                        {acc.latency_ms} ms
                      </span>
                      <span className="text-slate-500 dark:text-tg-subtle">
                        {tr(`收件箱共 ${acc.inbox_total} 封`, `${acc.inbox_total} in inbox`)}
                      </span>
                    </>
                  )}
                </div>
                {!acc.success ? (
                  <div className="text-rose-600 dark:text-rose-400 text-[11px] break-all">
                    {acc.error || tr('快查失败', 'Preview failed')}
                  </div>
                ) : acc.messages.length === 0 ? (
                  <div className="text-slate-500 dark:text-tg-subtle text-[11px]">
                    {tr('收件箱为空', 'Inbox is empty')}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {acc.messages.map((msg) => {
                      const bodyKey = `${acc.index}-${msg.remote_id}`;
                      const expanded = Boolean(expandedBodies[bodyKey]);
                      return (
                        <div
                          key={bodyKey}
                          className="p-2 rounded-lg border border-slate-100 dark:border-tg-border space-y-1"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedBodies((prev) => ({
                                  ...prev,
                                  [bodyKey]: !prev[bodyKey],
                                }))
                              }
                              className="flex-1 min-w-0 text-left cursor-pointer"
                            >
                              <div className="font-medium text-slate-800 dark:text-tg-text truncate">
                                {msg.subject || tr('(无主题)', '(No subject)')}
                              </div>
                              <div className="text-[10.5px] text-slate-500 dark:text-tg-subtle truncate">
                                {msg.from_name
                                  ? `${msg.from_name} <${msg.from_address}>`
                                  : msg.from_address}
                                {msg.received_at ? ` · ${formatTime(msg.received_at)}` : ''}
                              </div>
                            </button>
                            {msg.otp_code && (
                              <button
                                type="button"
                                onClick={() => {
                                  void copyText(msg.otp_code || '');
                                }}
                                className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 dark:text-emerald-300 dark:border-emerald-500/30 font-mono font-semibold cursor-pointer"
                              >
                                {copiedText === msg.otp_code
                                  ? tr('已复制', 'Copied')
                                  : msg.otp_code}
                              </button>
                            )}
                          </div>
                          {msg.verify_url && /^https?:\/\//i.test(msg.verify_url) && (
                            <a
                              href={msg.verify_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              referrerPolicy="no-referrer"
                              className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline break-all"
                            >
                              {tr('验证链接', 'Verification link')}
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          )}
                          {msg.has_attachments && (
                            <div className="text-[10.5px] text-amber-600 dark:text-amber-400 break-all">
                              {tr(
                                `含附件${
                                  msg.attachment_names?.length
                                    ? `：${msg.attachment_names.join('、')}`
                                    : ''
                                }`,
                                `Attachments${
                                  msg.attachment_names?.length
                                    ? `: ${msg.attachment_names.join(', ')}`
                                    : ''
                                }`
                              )}
                            </div>
                          )}
                          <div className="text-[11px] text-slate-600 dark:text-tg-subtle whitespace-pre-wrap break-words">
                            {expanded
                              ? msg.text_body || msg.snippet
                              : msg.snippet ||
                                (msg.text_body
                                  ? `${msg.text_body.slice(0, 120)}${
                                      msg.text_body.length > 120 ? '…' : ''
                                    }`
                                  : tr('(无正文)', '(No body)'))}
                          </div>
                          {msg.text_body && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedBodies((prev) => ({
                                  ...prev,
                                  [bodyKey]: !prev[bodyKey],
                                }))
                              }
                              className="text-[10.5px] text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              {expanded
                                ? tr('收起正文', 'Collapse body')
                                : tr('展开纯文本正文', 'Expand plain text')}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="pt-2 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          {tr('关闭', 'Close')}
        </button>
        <button
          type="button"
          disabled={busy || !batchLines.trim()}
          onClick={handleBatchTest}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium disabled:opacity-50 cursor-pointer"
        >
          {batchTesting
            ? tr('正在验活...', 'Testing...')
            : tr('先批量验活', 'Batch Test First')}
        </button>
        <button
          type="button"
          disabled={busy || !batchLines.trim()}
          onClick={handleEphemeralPreview}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium disabled:opacity-50 cursor-pointer"
        >
          {ephemeralLoading
            ? tr('正在快查...', 'Previewing...')
            : tr('无痕快查（零落盘）', 'Ephemeral Preview (Zero Disk)')}
        </button>
        <button
          type="button"
          disabled={busy || !batchLines.trim()}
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
