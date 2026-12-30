import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, KeyRound, Search } from 'lucide-react';
import type { ProviderPreset } from '../../api/client';
import { useAnimeSlidingPill } from '../../hooks/useAnimeMotion';
import { useI18n } from '../../i18n';
import { runStaggerEntrance } from '../../utils/animeMotion';
import { ProviderBadge } from '../ProviderBadge';

export type ProviderCategoryFilter = 'all' | 'personal' | 'enterprise';

export interface ProviderPickerGridProps {
  presets: ProviderPreset[];
  localizedPresets: ProviderPreset[];
  onSelectPreset: (preset: ProviderPreset) => void;
}

export const ProviderPickerGrid: React.FC<ProviderPickerGridProps> = ({
  presets,
  localizedPresets,
  onSelectPreset,
}) => {
  const { isEn, tr } = useI18n();
  const [categoryFilter, setCategoryFilter] =
    useState<ProviderCategoryFilter>('all');
  const [providerSearch, setProviderSearch] = useState('');
  const gridRef = useRef<HTMLDivElement | null>(null);
  const { containerRef: catContainerRef, pillRef: catPillRef } =
    useAnimeSlidingPill(categoryFilter, `${isEn}-${presets.length}`);

  useLayoutEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const cards = gridEl.querySelectorAll<HTMLElement>('[data-provider-card]');
    const handle = runStaggerEntrance(cards, {
      grid: [2, Math.max(1, Math.ceil(cards.length / 2))],
      stepMs: 22,
      fromY: 6,
    });
    return () => {
      handle.cancel();
    };
  }, [categoryFilter]);

  const filteredPresets = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    return localizedPresets.filter((p, idx) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const raw = presets[idx];
      return (
        p.label.toLowerCase().includes(q) ||
        p.provider.toLowerCase().includes(q) ||
        (p.domain_desc || '').toLowerCase().includes(q) ||
        p.imap_host.toLowerCase().includes(q) ||
        Boolean(
          raw &&
            (raw.label.toLowerCase().includes(q) ||
              (raw.domain_desc || '').toLowerCase().includes(q))
        )
      );
    });
  }, [localizedPresets, presets, categoryFilter, providerSearch]);

  const categories: Array<{ key: ProviderCategoryFilter; label: string }> = [
    {
      key: 'all',
      label: tr(`全部服务商 (${presets.length})`, `All (${presets.length})`),
    },
    {
      key: 'personal',
      label: tr(
        `个人与常规 (${
          presets.filter((p) => p.category === 'personal').length
        })`,
        `Personal (${presets.filter((p) => p.category === 'personal').length})`
      ),
    },
    {
      key: 'enterprise',
      label: tr(
        `企业与自定义 (${
          presets.filter((p) => p.category === 'enterprise').length
        })`,
        `Enterprise & Custom (${
          presets.filter((p) => p.category === 'enterprise').length
        })`
      ),
    },
  ];

  return (
    <div className="p-6 overflow-y-auto space-y-4">
      {/* 分类筛选 + 搜索栏 */}
      <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center justify-between">
        <div
          ref={catContainerRef}
          className="relative flex items-center gap-1 bg-slate-100 dark:bg-tg-input p-1 rounded-xl shrink-0"
        >
          <span
            ref={catPillRef}
            aria-hidden="true"
            className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-elevated shadow-2xs"
          />
          {categories.map((cat) => (
            <button
              key={cat.key}
              type="button"
              data-pill-key={cat.key}
              onClick={() => setCategoryFilter(cat.key)}
              className={`relative z-10 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                categoryFilter === cat.key
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-tg-muted dark:hover:text-white'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 max-w-xs">
          <Search className="w-3.5 h-3.5 text-slate-400 dark:text-tg-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={providerSearch}
            onChange={(e) => setProviderSearch(e.target.value)}
            placeholder={tr(
              '搜索服务商、域名或主机名...',
              'Search provider, domain, or host...'
            )}
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl bg-slate-100/80 dark:bg-tg-input text-slate-900 dark:text-tg-text placeholder:text-slate-400 dark:placeholder:text-tg-faint border border-transparent dark:border-white/[0.07] focus:bg-white dark:focus:bg-tg-canvas-deep focus:border-tg-accent outline-none"
          />
        </div>
      </div>

      {/* 服务商双列卡片网格 */}
      <div ref={gridRef} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {filteredPresets.map((p) => (
          <div
            key={p.provider}
            data-provider-card
            onClick={() => onSelectPreset(p)}
            className="group p-3.5 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-tg-panel-alt hover:border-tg-accent/60 dark:hover:border-tg-accent-soft/55 hover:bg-blue-50/30 dark:hover:bg-tg-surface cursor-pointer flex flex-col justify-between gap-2.5 mh-pressable"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-3 min-w-0">
                <ProviderBadge provider={p.provider} size="md" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 dark:text-tg-text group-hover:text-tg-accent-ink dark:group-hover:text-tg-accent-soft truncate">
                    {p.label}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-tg-muted truncate">
                    {p.domain_desc ||
                      p.imap_host ||
                      tr('手动输入服务器', 'Manual server setup')}
                  </div>
                </div>
              </div>

              <span
                className={`shrink-0 px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                  p.provider === 'outlook'
                    ? 'bg-blue-50 text-blue-700 border border-blue-200/80 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30'
                    : 'bg-slate-100 text-slate-600 dark:bg-tg-elevated dark:text-tg-muted group-hover:bg-tg-accent/12 group-hover:text-tg-accent-ink dark:group-hover:bg-tg-accent/22 dark:group-hover:text-tg-accent-bright'
                }`}
              >
                {p.badge || tr('授权码', 'App Password')}
              </span>
            </div>

            {p.auth_url && (
              <div className="pt-2 border-t border-slate-100 dark:border-white/[0.07] flex items-center justify-between text-[11px]">
                <span className="text-slate-400 dark:text-tg-subtle">
                  {p.provider === 'outlook'
                    ? tr('支持个人号与 M365 原生 OAuth2', 'Personal & M365 OAuth2 Ready')
                    : tr('官方后台入口', 'Security Console')}
                </span>
                <a
                  href={p.auth_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 font-medium text-tg-accent-ink hover:text-tg-accent-hover dark:text-tg-accent-soft dark:hover:text-tg-accent-bright hover:underline"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>
                    {p.provider === 'outlook'
                      ? tr('IMAP 开关设置', 'IMAP Settings')
                      : p.provider === 'linuxdo'
                      ? tr('生成认证令牌', 'Get Auth Token')
                      : tr('获取授权码', 'Get App Password')}
                  </span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
