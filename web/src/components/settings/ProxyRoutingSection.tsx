import React, { useState } from 'react';
import { Radar, Loader2, CheckCircle2, XCircle } from 'lucide-react';
import { api, type ProxyCandidate } from '../../api/client';
import { localizeProxyLabel, useI18n } from '../../i18n';

export interface ProxyRoutingSectionProps {
  globalProxy: string;
  inputClassName: string;
  onChangeGlobalProxy: (nextProxy: string) => void;
  onError: (msg: string) => void;
}

export const ProxyRoutingSection: React.FC<ProxyRoutingSectionProps> = ({
  globalProxy,
  inputClassName,
  onChangeGlobalProxy,
  onError,
}) => {
  const { isEn, tr } = useI18n();
  const [detecting, setDetecting] = useState(false);
  const [candidates, setCandidates] = useState<ProxyCandidate[] | null>(null);

  const handleDetectProxies = async () => {
    setDetecting(true);
    onError('');
    try {
      const res = await api.detectProxies();
      setCandidates(res.candidates || []);
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('代理扫描失败', 'Proxy scan failed')
      );
    } finally {
      setDetecting(false);
    }
  };

  return (
    <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
          {tr(
            '海外邮箱代理地址（Gmail 专用）',
            'Outbound Proxy (For Gmail & Global Mail)'
          )}
        </label>
        <button
          type="button"
          disabled={detecting}
          onClick={handleDetectProxies}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:hover:bg-blue-500/25 dark:text-blue-300 font-medium cursor-pointer shrink-0"
        >
          {detecting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Radar className="w-3.5 h-3.5" />
          )}
          <span>{tr('探测本机代理', 'Detect Local Proxy')}</span>
        </button>
      </div>

      <input
        type="text"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        value={globalProxy}
        onChange={(e) => onChangeGlobalProxy(e.target.value)}
        placeholder={tr(
          '例如 socks5://127.0.0.1:10808 或 http://127.0.0.1:7890（TUN 模式可留空）',
          'e.g. socks5://127.0.0.1:10808 or http://127.0.0.1:7890 (leave blank for TUN)'
        )}
        className={`${inputClassName} font-mono`}
      />
      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
        {tr('路由策略：', 'Routing rule: ')}
        <strong>{tr('Gmail / 海外邮箱', 'Gmail / Global')}</strong>
        {tr(' 走代理防超时；', ' uses proxy; ')}
        <strong>{tr('QQ / 163 / 国内企邮', 'QQ / 163 / Domestic')}</strong>
        {tr(' 直连防异地风控。', ' connects directly.')}
      </p>

      {candidates && (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-surface/70 border border-slate-200 dark:border-tg-border-strong space-y-1.5">
          {candidates.length === 0 ? (
            <div className="text-slate-500 dark:text-tg-muted">
              {tr(
                '未探测到常见本地代理端口，请确认代理客户端已启动。',
                'No local proxy ports detected. Make sure your proxy client is running.'
              )}
            </div>
          ) : (
            candidates.map((c, idx) => (
              <div
                key={`${c.url}-${idx}`}
                className="flex items-center justify-between gap-2 py-1 px-2 rounded-lg bg-white dark:bg-tg-canvas border border-slate-100 dark:border-tg-border"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {c.reachable_gmail ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                  )}
                  <div className="truncate">
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {localizeProxyLabel(c.label, isEn)}
                    </span>
                    {c.reachable_gmail ? (
                      <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono">
                        {c.latency_ms} ms
                      </span>
                    ) : (
                      <span className="ml-1.5 text-rose-500 dark:text-rose-400">
                        {tr('无法连通 Gmail', 'Cannot reach Gmail')}
                      </span>
                    )}
                  </div>
                </div>

                {c.reachable_gmail && (
                  <button
                    type="button"
                    onClick={() => onChangeGlobalProxy(c.url)}
                    className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium shrink-0 cursor-pointer"
                  >
                    {tr('选用', 'Use')}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
