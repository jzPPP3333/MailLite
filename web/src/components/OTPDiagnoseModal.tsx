import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, KeyRound, Loader2, X } from 'lucide-react';
import { api, copyText, type MessageOTPDiagnosisResponse } from '../api/client';
import { useI18n } from '../i18n';
import { OTP_DIAGNOSE_EVENT, requestOTPDiagnose } from '../utils/otpRadarBus';

export { OTP_DIAGNOSE_EVENT, requestOTPDiagnose };

export interface OTPDiagnoseModalProps {
  messageId: number | null;
  onClose: () => void;
}

function isSafeHttpUrl(raw?: string): boolean {
  return /^https?:\/\//i.test((raw || '').trim());
}

export const OTPDiagnoseModal: React.FC<OTPDiagnoseModalProps> = ({
  messageId,
  onClose,
}) => {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<MessageOTPDiagnosisResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (messageId === null) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    setResult(null);
    setCopied(false);
    api
      .diagnoseMessageOTP(messageId)
      .then((res) => {
        if (seq !== reqSeqRef.current) return;
        setResult(res);
      })
      .catch((err: unknown) => {
        if (seq !== reqSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq !== reqSeqRef.current) return;
        setLoading(false);
      });
  }, [messageId]);

  useEffect(() => {
    if (messageId === null) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [messageId, onClose]);

  const handleCopyJson = useCallback(() => {
    if (!result) return;
    void copyText(JSON.stringify(result, null, 2)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  }, [result]);

  if (messageId === null) return null;

  const diag = result?.diagnosis;
  const storedMismatch =
    Boolean(result?.stored_otp_code) &&
    Boolean(diag?.otp_code) &&
    result?.stored_otp_code !== diag?.otp_code;

  const rows: Array<{ label: string; value: React.ReactNode }> = diag
    ? [
        {
          label: tr('验证码', 'OTP code'),
          value: diag.otp_code ? (
            <span
              data-privacy="otp"
              className="font-mono text-[13px] font-bold tracking-wider text-emerald-700 dark:text-emerald-300"
            >
              {diag.otp_code}
            </span>
          ) : (
            <span className="text-slate-400">—</span>
          ),
        },
        {
          label: tr('确认链接', 'Verify URL'),
          value: diag.verify_url ? (
            isSafeHttpUrl(diag.verify_url) ? (
              <a
                href={diag.verify_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1 break-all text-sky-600 hover:underline dark:text-sky-400"
              >
                <span className="break-all">{diag.verify_url}</span>
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            ) : (
              <span className="break-all font-mono text-[11px]">{diag.verify_url}</span>
            )
          ) : (
            <span className="text-slate-400">—</span>
          ),
        },
        { label: tr('命中平台', 'Platform'), value: diag.platform || '—' },
        { label: tr('发件域名', 'From domain'), value: diag.from_domain || '—' },
        { label: tr('命中规则层级', 'Matched tier'), value: diag.matched_tier || '—' },
        {
          label: tr('规则 TTL / 生效 TTL', 'Rule TTL / Effective TTL'),
          value: `${diag.ttl_sec ?? 0}s / ${diag.effective_ttl_sec ?? 0}s`,
        },
        {
          label: tr('去噪后正文长度', 'Cleaned length'),
          value: `${diag.cleaned_length ?? 0}`,
        },
        {
          label: tr('耗时', 'Elapsed'),
          value: `${result?.elapsed_us ?? 0} μs`,
        },
        {
          label: tr('排除词 / 噪声片段', 'Excluded tokens'),
          value:
            diag.excluded_tokens && diag.excluded_tokens.length > 0 ? (
              <span className="flex flex-wrap gap-1">
                {diag.excluded_tokens.map((token, idx) => (
                  <span
                    key={`${token}-${idx}`}
                    className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 dark:bg-white/[0.08] dark:text-slate-300"
                  >
                    {token}
                  </span>
                ))}
              </span>
            ) : (
              <span className="text-slate-400">{tr('无', 'None')}</span>
            ),
        },
        {
          label: tr('库内已存验证码', 'Stored OTP'),
          value: result?.stored_otp_code ? (
            <span
              className={`font-mono ${
                storedMismatch
                  ? 'font-bold text-rose-600 dark:text-rose-400'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {result.stored_otp_code}
              {storedMismatch ? tr('（与诊断结果不一致）', ' (mismatch)') : ''}
            </span>
          ) : (
            <span className="text-slate-400">—</span>
          ),
        },
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr('诊断提码规则', 'Diagnose OTP extraction')}
        className="flex max-h-[86vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white text-[#1C1B19] shadow-2xl dark:border-white/[0.12] dark:bg-[#1E1F24] dark:text-[#F2F1ED]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-black/[0.07] px-4 py-3 dark:border-white/[0.09]">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <KeyRound className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold">
                {tr('诊断提码规则', 'Diagnose OTP extraction')}
              </div>
              <div className="truncate text-[10.5px] text-slate-500 dark:text-tg-muted">
                {tr('邮件', 'Message')} #{messageId}
                {result?.account_email ? ` · ${result.account_email}` : ''}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {result && (
              <button
                type="button"
                onClick={handleCopyJson}
                title={tr('复制诊断 JSON', 'Copy diagnosis JSON')}
                className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] px-2 py-1 text-[11px] font-medium hover:bg-black/[0.05] dark:border-white/[0.12] dark:hover:bg-white/[0.08] cursor-pointer"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-500" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copied ? tr('已复制', 'Copied') : tr('复制 JSON', 'Copy JSON')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title={tr('关闭', 'Close')}
              aria-label={tr('关闭', 'Close')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-black/[0.06] hover:text-slate-900 dark:text-tg-muted dark:hover:bg-white/[0.1] dark:hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-500 dark:text-tg-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{tr('正在诊断提码链路...', 'Diagnosing extraction pipeline...')}</span>
            </div>
          )}
          {!loading && error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {tr('诊断失败：', 'Diagnosis failed: ')}
              {error}
            </div>
          )}
          {!loading && !error && result && diag && (
            <>
              {result.from_address && (
                <div className="mb-2 truncate text-[10.5px] text-slate-500 dark:text-tg-muted">
                  {tr('发件人', 'From')}: {result.from_address}
                </div>
              )}
              <dl className="divide-y divide-black/[0.055] dark:divide-white/[0.07]">
                {rows.map((row) => (
                  <div
                    key={row.label}
                    className="grid grid-cols-[132px_minmax(0,1fr)] items-start gap-2 py-1.5 text-[11.5px]"
                  >
                    <dt className="text-slate-500 dark:text-tg-muted">{row.label}</dt>
                    <dd className="min-w-0 break-words">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <details className="mt-3 rounded-xl border border-black/[0.07] bg-slate-50 px-3 py-2 text-[11px] dark:border-white/[0.09] dark:bg-white/[0.04]">
                <summary className="cursor-pointer font-medium text-slate-600 dark:text-slate-300">
                  {tr('原始 JSON', 'Raw JSON')}
                </summary>
                <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-all font-mono text-[10.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  {JSON.stringify(result, null, 2)}
                </pre>
              </details>
            </>
          )}
        </div>
      </div>
    </div>
  );
};