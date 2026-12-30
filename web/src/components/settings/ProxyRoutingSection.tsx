import React, { useState } from 'react';
import { CheckCircle2, Globe, Loader2, Radar, XCircle } from 'lucide-react';
import { api, type ProxyCandidate } from '../../api/client';
import { localizeProxyLabel, useI18n } from '../../i18n';
import {
  SETTINGS_BTN_SECONDARY_CLS,
  SETTINGS_INPUT_CLS,
  SettingsGroup,
  SettingsRow,
} from './SettingsUI';

export interface ProxyRoutingSectionProps {
  globalProxy: string;
  inputClassName?: string;
  highlighted?: boolean;
  onChangeGlobalProxy: (nextProxy: string) => void;
  onError: (msg: string) => void;
}

export const ProxyRoutingSection: React.FC<ProxyRoutingSectionProps> = ({
  globalProxy,
  inputClassName,
  highlighted = false,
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
    <SettingsGroup
      id="settings-network-proxy"
      highlighted={highlighted}
      title={tr('代理与路由', 'Proxy & Routing')}
      footer={
        <>
          {tr('分流策略：', 'Routing rule: ')}
          <span className="font-medium text-slate-700 dark:text-tg-text">
            {tr('Gmail / 海外邮箱', 'Gmail / Global')}
          </span>
          {tr(' 走代理防超时；', ' uses proxy; ')}
          <span className="font-medium text-slate-700 dark:text-tg-text">
            {tr('QQ / 163 / 国内企邮', 'QQ / 163 / Domestic')}
          </span>
          {tr(' 自动直连防异地风控。', ' connects directly.')}
        </>
      }
    >
      <SettingsRow
        icon={<Globe className="w-4 h-4" />}
        title={tr('海外邮箱代理地址', 'Outbound Proxy Address')}
        description={tr(
          '支持 SOCKS5 / HTTP；已开启系统 TUN 模式时留空即可',
          'Supports SOCKS5 / HTTP; leave blank when using system TUN'
        )}
        control={
          <button
            type="button"
            disabled={detecting}
            onClick={handleDetectProxies}
            className={SETTINGS_BTN_SECONDARY_CLS}
          >
            {detecting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Radar className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
            )}
            <span>{tr('探测本机代理', 'Detect Proxy')}</span>
          </button>
        }
      >
        <div className="space-y-2.5">
          <input
            type="text"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={globalProxy}
            onChange={(e) => onChangeGlobalProxy(e.target.value)}
            placeholder={tr(
              '例如 socks5://127.0.0.1:10808 或 http://127.0.0.1:7890',
              'e.g. socks5://127.0.0.1:10808 or http://127.0.0.1:7890'
            )}
            className={`${inputClassName || SETTINGS_INPUT_CLS} font-mono`}
          />

          {candidates && (
            <div className="p-2.5 rounded-lg bg-white dark:bg-tg-panel border border-slate-200/80 dark:border-tg-border space-y-1.5">
              {candidates.length === 0 ? (
                <div className="text-[11px] text-slate-500 dark:text-tg-muted">
                  {tr(
                    '未探测到常见本地代理端口，请确认代理客户端已启动。',
                    'No local proxy ports detected. Make sure your proxy client is running.'
                  )}
                </div>
              ) : (
                candidates.map((c, idx) => (
                  <div
                    key={`${c.url}-${idx}`}
                    className="flex items-center justify-between gap-2 py-1 px-2 rounded-md bg-slate-50/80 dark:bg-tg-canvas/70 border border-slate-200/60 dark:border-tg-border/70"
                  >
                    <div className="flex items-center gap-2 min-w-0 text-[11.5px]">
                      {c.reachable_gmail ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                      <div className="truncate">
                        <span className="font-medium text-slate-800 dark:text-tg-text">
                          {localizeProxyLabel(c.label, isEn)}
                        </span>
                        {c.reachable_gmail ? (
                          <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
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
                        className="px-2 py-0.5 rounded-md bg-tg-accent hover:bg-tg-accent-hover text-white text-[11px] font-medium shrink-0 cursor-pointer mh-pressable"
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
      </SettingsRow>
    </SettingsGroup>
  );
};
