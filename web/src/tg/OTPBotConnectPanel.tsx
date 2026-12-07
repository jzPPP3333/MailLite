import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Activity,
} from 'lucide-react';
import {
  api,
  copyText,
  type OTPAuditEntry,
} from '../api/client';
import { useI18n } from '../i18n';

export const OTPBotConnectPanel: React.FC = () => {
  const { tr } = useI18n();
  const [maskedToken, setMaskedToken] = useState('');
  const [freshToken, setFreshToken] = useState('');
  const [auditItems, setAuditItems] = useState<OTPAuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [settings, audit] = await Promise.all([
        api.getSettings().catch(() => null),
        api.getOTPBotAudit().catch(() => null),
      ]);
      if (settings) {
        setMaskedToken(settings.api_token_masked || '');
      }
      if (audit && Array.isArray(audit.items)) {
        setAuditItems(audit.items);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleGenerateToken = async () => {
    setMutating(true);
    try {
      const res = await api.manageAPIToken(false);
      setFreshToken(res.token || '');
      setMaskedToken(res.api_token_masked || '');
    } finally {
      setMutating(false);
    }
  };

  const handleRevokeToken = async () => {
    setMutating(true);
    try {
      await api.manageAPIToken(true);
      setFreshToken('');
      setMaskedToken('');
    } finally {
      setMutating(false);
    }
  };

  const handleCopy = async (text: string, key: string) => {
    if (!text) return;
    await copyText(text);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18888';
  const tokenPlaceholder =
    freshToken ||
    (maskedToken
      ? tr('mht_你的只读令牌', 'mht_YOUR_READONLY_TOKEN')
      : tr('mht_请先生成令牌', 'mht_GENERATE_TOKEN_FIRST'));
  const curlExample = `curl -s -H "Authorization: Bearer ${tokenPlaceholder}" "${origin}/api/v1/otp/latest?redact=1&wait=25s"`;

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-emerald-500/8 dark:bg-emerald-500/12 border border-emerald-500/25 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span>{tr('Bot 最小脱敏接码连接', 'OTP Bot Redacted Connect')}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            title={tr('刷新审计状态', 'Refresh')}
            className="p-1 rounded-md text-emerald-700/80 dark:text-emerald-300/80 hover:bg-emerald-500/15 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <p className="text-[11px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
          {tr(
            '严守「默认不让 AI 读信」红线：使用 ?redact=1 仅向外部脚本返回验证码与验证链接，物理屏蔽信件正文与预览摘要；官方版不内置 AI 读信 CLI。',
            'Zero-body privacy guard: append ?redact=1 to expose only OTP codes & verification links without mail body or snippet.'
          )}
        </p>

        {/* 只读令牌状态与操作 */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#1d1d1f] dark:text-tg-text truncate">
            <KeyRound className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="truncate select-text">
              {freshToken || maskedToken || tr('尚未启用接码令牌', 'No token generated')}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {freshToken && (
              <button
                type="button"
                onClick={() => void handleCopy(freshToken, 'tok')}
                className="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[10.5px] font-medium cursor-pointer inline-flex items-center gap-1"
              >
                {copiedKey === 'tok' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'tok' ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
              </button>
            )}
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleGenerateToken()}
              className="px-2 py-1 rounded-md bg-white dark:bg-tg-canvas border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-medium hover:border-emerald-500 cursor-pointer"
            >
              {maskedToken ? tr('轮换', 'Rotate') : tr('生成令牌', 'Generate')}
            </button>
            {maskedToken && (
              <button
                type="button"
                disabled={mutating}
                onClick={() => void handleRevokeToken()}
                title={tr('立即吊销接码令牌', 'Revoke token')}
                className="p-1 rounded-md text-rose-500 hover:bg-rose-500/12 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* 脱敏接码示例 */}
        <div className="rounded-lg bg-[#1c1c1e] dark:bg-tg-canvas-deep text-slate-100 p-2 font-mono text-[10px] leading-relaxed break-all select-text relative">
          <div className="pr-14">{curlExample}</div>
          <button
            type="button"
            onClick={() => void handleCopy(curlExample, 'curl')}
            className="absolute right-1.5 top-1.5 px-1.5 py-0.5 rounded bg-white/12 hover:bg-white/20 text-[10px] text-white cursor-pointer"
          >
            {copiedKey === 'curl' ? tr('已复制', 'Copied') : tr('复制', 'Copy')}
          </button>
        </div>
      </div>

      {/* 内存环形审计日志 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle px-0.5">
          <span className="inline-flex items-center gap-1">
            <Activity className="w-3 h-3" />
            <span>{tr('近期接码调用审计（仅驻留内存）', 'Recent OTP API Audit')}</span>
          </span>
          <span className="tabular-nums">{auditItems.length}</span>
        </div>

        {auditItems.length === 0 ? (
          <div className="rounded-xl bg-white dark:bg-tg-canvas border border-black/[0.06] dark:border-white/[0.07] px-3 py-3 text-center text-[11px] text-[#8e8e93] dark:text-tg-faint">
            {tr('本次启动以来暂无外部接码调用记录', 'No external OTP requests since startup')}
          </div>
        ) : (
          <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
            {auditItems.slice(0, 12).map((item, idx) => (
              <div
                key={`${item.time}-${idx}`}
                className="rounded-lg bg-white dark:bg-tg-canvas border border-black/[0.06] dark:border-white/[0.07] px-2.5 py-1.5 text-[10.5px] space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-semibold ${
                      item.found
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-[#86868b] dark:text-tg-muted'
                    }`}
                  >
                    {item.found
                      ? tr('命中验证码', 'Matched')
                      : tr('未命中', 'Miss')}
                    {item.redacted && (
                      <span className="ml-1 px-1 py-0.2 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px]">
                        {tr('脱敏', 'Redacted')}
                      </span>
                    )}
                  </span>
                  <span className="text-[10px] text-[#8e8e93] dark:text-tg-subtle tabular-nums">
                    {new Date(item.time).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>
                <div className="text-[#6e6e73] dark:text-tg-muted truncate">
                  {item.matched_to || item.to_filter || tr('全部邮箱', 'All')}
                  {item.sender ? ` · from:${item.sender}` : ''}
                  {` · ${item.client_ip}`}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
