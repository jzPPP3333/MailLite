import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, ExternalLink, Plus, X, Zap } from 'lucide-react';
import { api, copyText, type Account } from '../api/client';
import { useI18n } from '../i18n';
import {
  generateMailAlias,
  isCatchAllLikelyDomain,
  loadLastAliasTag,
  saveLastAliasTag,
  supportsGmailDotVariant,
  type MailAliasMode,
} from '../utils/aliasGenerator';
import {
  getOTPRadarState,
  startOTPRadar,
  stopOTPRadar,
  subscribeOTPRadar,
  type OTPRadarState,
} from '../utils/otpRadarBus';

function isSafeExternalVerifyUrl(raw?: string): boolean {
  return /^https?:\/\//i.test((raw || '').trim());
}

function formatCountdown(sec: number): string {
  const safe = Math.max(0, sec);
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export interface OTPWaitingRadarBarProps {
  onLocateMessage?: (msgId: number) => void;
}

/**
 * 接码待命雷达细长胶囊条：待命倒计时 / 已超时提示 / 捕获高亮条。
 * 仅使用本地时钟渲染倒计时（setTimeout 刷新），绝不轮询后端接口。
 */
export const OTPWaitingRadarBar: React.FC<OTPWaitingRadarBarProps> = ({
  onLocateMessage,
}) => {
  const { tr } = useI18n();
  const [state, setState] = useState<OTPRadarState | null>(() =>
    getOTPRadarState()
  );
  const [tick, setTick] = useState(0);
  const [copiedFlash, setCopiedFlash] = useState(false);

  useEffect(() => subscribeOTPRadar(setState), []);

  useEffect(() => {
    setCopiedFlash(false);
  }, [state?.captured?.messageId, state?.startedAt]);

  useEffect(() => {
    if (!state || !state.active || state.captured) return;
    const deadline = state.startedAt + state.durationSec * 1000;
    if (Date.now() >= deadline) return;
    const timer = window.setTimeout(() => {
      setTick((n) => n + 1);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [state, state?.captured, state?.startedAt, state?.durationSec, tick]);

  const handleBoost = useCallback(() => {
    if (!state) return;
    const deadline = state.startedAt + state.durationSec * 1000;
    const expired = Date.now() >= deadline;
    if (expired) {
      startOTPRadar({
        accountId: state.accountId,
        targetAddress: state.targetAddress,
        accountEmail: state.accountEmail,
        durationSec: state.durationSec,
      });
    } else if (state.accountId > 0) {
      void api
        .activateAccountOTPBurst(state.accountId, state.durationSec)
        .catch(() => null);
    }
    if (state.accountId > 0) {
      void api.syncAccount(state.accountId).catch(() => null);
    }
  }, [state]);

  if (!state) return null;

  const captured = state.captured;
  if (captured) {
    const who =
      captured.platform ||
      captured.sender ||
      tr('新邮件', 'New email');
    const copyTextValue = captured.otpCode || captured.verifyUrl || '';
    const hasOtpCode = Boolean(captured.otpCode);
    const showVerifyLink = isSafeExternalVerifyUrl(captured.verifyUrl);
    return (
      <div className="pointer-events-none fixed inset-x-0 top-2 z-40 flex justify-center px-3 desktop-no-drag">
        <div
          role="status"
          className="pointer-events-auto inline-flex max-w-[min(94vw,760px)] items-center gap-2 rounded-full border border-emerald-400/70 bg-emerald-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-lg shadow-emerald-900/20 backdrop-blur-xl"
        >
          <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white/20">
            <Check className="h-3 w-3 stroke-[2.6]" />
          </span>
          <span className="min-w-0 truncate">
            {hasOtpCode ? (
              <>
                {tr('已捕获', 'Captured')}{' '}
                <span data-privacy="identity">{who}</span>{' '}
                {tr('验证码', 'code')}{' '}
                <span
                  data-privacy="otp"
                  className="font-mono font-bold tracking-wider"
                >
                  {captured.otpCode}
                </span>
                {tr('（已复制）', ' (copied)')}
              </>
            ) : (
              <>
                {tr('已捕获', 'Captured')}{' '}
                <span data-privacy="identity">{who}</span>{' '}
                {tr('确认链接', 'verification link')}
                {tr('（已复制）', ' (copied)')}
              </>
            )}
          </span>
          {copyTextValue && (
            <button
              type="button"
              onClick={() => {
                void copyText(copyTextValue).then((ok) => {
                  if (!ok) return;
                  setCopiedFlash(true);
                  window.setTimeout(() => setCopiedFlash(false), 1600);
                });
              }}
              title={tr('再次复制验证码', 'Copy code again')}
              className="shrink-0 inline-flex items-center gap-1 rounded-full bg-white/18 hover:bg-white/28 px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              {copiedFlash ? (
                <Check className="h-3 w-3" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>{copiedFlash ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
            </button>
          )}
          {showVerifyLink && (
            <a
              href={captured.verifyUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={captured.verifyUrl}
              className="shrink-0 inline-flex items-center gap-1 rounded-full bg-white/18 hover:bg-white/28 px-2 py-0.5 text-[11px] font-semibold transition-colors"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{tr('打开确认链接', 'Open link')}</span>
            </a>
          )}
          {onLocateMessage && (
            <button
              type="button"
              onClick={() => onLocateMessage(captured.messageId)}
              title={tr('定位到原始邮件', 'Locate original email')}
              className="shrink-0 rounded-full bg-white/18 hover:bg-white/28 px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              {tr('定位原信', 'Locate')}
            </button>
          )}
          <button
            type="button"
            onClick={() => stopOTPRadar()}
            title={tr('关闭接码雷达', 'Close OTP radar')}
            aria-label={tr('关闭', 'Close')}
            className="shrink-0 inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/14 hover:bg-white/28 transition-colors cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  }

  const deadline = state.startedAt + state.durationSec * 1000;
  const remainingSec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  const expired = remainingSec <= 0;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-2 z-40 flex justify-center px-3 desktop-no-drag">
      <div
        role="status"
        className={`pointer-events-auto inline-flex max-w-[min(94vw,760px)] items-center gap-2 rounded-full border px-3 py-1.5 text-[12px] shadow-lg backdrop-blur-xl transition-colors ${
          expired
            ? 'border-amber-400/60 bg-amber-50/95 text-amber-900 dark:bg-[#2B2418]/95 dark:text-amber-200 dark:border-amber-500/40'
            : 'border-black/[0.08] bg-white/95 text-[#1C1B19] dark:border-white/[0.12] dark:bg-[#1E1F24]/95 dark:text-[#F2F1ED]'
        }`}
      >
        <span className="relative flex h-2 w-2 shrink-0">
          {!expired && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
          )}
          <span
            className={`relative inline-flex h-2 w-2 rounded-full ${
              expired ? 'bg-amber-500' : 'bg-emerald-500'
            }`}
          />
        </span>
        <span className="min-w-0 truncate">
          {expired ? (
            tr('已超时，可点击继续快刷', 'Timed out · click to boost again')
          ) : (
            <>
              {tr('正在等待发往', 'Waiting for OTP to')}{' '}
              <span data-privacy="identity" className="font-semibold">
                {state.targetAddress || state.accountEmail}
              </span>{' '}
              {tr('的验证码...', '...')}{' '}
              <span className="font-mono tabular-nums">{formatCountdown(remainingSec)}</span>
            </>
          )}
        </span>
        <button
          type="button"
          onClick={handleBoost}
          title={tr(
            '立即触发一次后端快巡并同步此邮箱',
            'Trigger one OTP burst and sync this mailbox'
          )}
          className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
            expired
              ? 'bg-amber-600 hover:bg-amber-500 text-white'
              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
          }`}
        >
          <Zap className="h-3 w-3" />
          <span>{tr('立即快刷', 'Boost now')}</span>
        </button>
        <button
          type="button"
          onClick={() => stopOTPRadar()}
          title={tr('退出接码待命', 'Stop watching')}
          className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-black/[0.06] hover:text-slate-800 dark:text-tg-muted dark:hover:bg-white/[0.1] dark:hover:text-white transition-colors cursor-pointer"
        >
          {tr('退出', 'Exit')}
        </button>
      </div>
    </div>
  );
};

export interface MailAliasPopoverProps {
  account: Pick<Account, 'id' | 'email'>;
  anchorRect?: DOMRect | null;
  onClose: () => void;
  onStarted?: (alias: string) => void;
}

/**
 * 子地址生成待命浮层：输入可选站点标签、切换 Plus / Catch-All / Gmail 点号模式、
 * 实时预览并复制新子地址后一键唤起接码雷达。使用 Portal 渲染避免被卡片 overflow 裁切，
 * 点击外部或按 Esc 关闭，不冒泡触发邮箱行切换。
 */
export const MailAliasPopover: React.FC<MailAliasPopoverProps> = ({
  account,
  anchorRect,
  onClose,
  onStarted,
}) => {
  const { tr } = useI18n();
  const [tag, setTag] = useState<string>(() => loadLastAliasTag());
  const catchAllSupported = isCatchAllLikelyDomain(account.email);
  const dotSupported = supportsGmailDotVariant(account.email);
  const defaultModeFor = (email: string): MailAliasMode =>
    isCatchAllLikelyDomain(email) ? 'catchall' : 'plus';
  const [mode, setMode] = useState<MailAliasMode>(() =>
    defaultModeFor(account.email)
  );
  const [starting, setStarting] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: 8,
    top: 80,
  });

  // 同一浮层实例切换账号（直接点另一个账号的 +）时重置为当前账号支持的模式，避免沿用上一账号的 Catch-All 选择
  useEffect(() => {
    setMode(defaultModeFor(account.email));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id, account.email]);

  const effectiveMode: MailAliasMode =
    mode === 'catchall' && !catchAllSupported
      ? 'plus'
      : mode === 'dot' && !dotSupported
      ? 'plus'
      : mode;

  const preview = useMemo(
    () => generateMailAlias(account.email, { mode: effectiveMode, tag }),
    [account.email, effectiveMode, tag]
  );

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(288, vw - 16);
    let left = anchorRect ? anchorRect.right - width : vw / 2 - width / 2;
    left = Math.max(8, Math.min(left, vw - width - 8));
    let top = anchorRect ? anchorRect.bottom + 8 : 80;
    const height = panelRef.current?.offsetHeight || 260;
    if (top + height > vh - 8) {
      top = anchorRect
        ? Math.max(8, anchorRect.top - height - 8)
        : Math.max(8, vh - height - 8);
    }
    setPos({ left, top });
  }, [anchorRect, effectiveMode]);

  useEffect(() => {
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      if (
        target &&
        (target as Element).closest?.('[data-alias-popover-anchor]')
      ) {
        return;
      }
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  const modes: Array<{ key: MailAliasMode; label: string; disabled?: boolean }> = [
    { key: 'plus', label: '+tag' },
    { key: 'catchall', label: 'Catch-All', disabled: !catchAllSupported },
    { key: 'dot', label: tr('Gmail 点号', 'Gmail dots'), disabled: !dotSupported },
  ];

  const handleGenerate = async () => {
    if (starting) return;
    setStarting(true);
    try {
      saveLastAliasTag(tag);
      await copyText(preview);
      startOTPRadar({
        accountId: account.id,
        targetAddress: preview,
        accountEmail: account.email,
      });
      onStarted?.(preview);
      window.setTimeout(() => onClose(), 360);
    } finally {
      setStarting(false);
    }
  };

  const runGenerate = (ev: React.SyntheticEvent) => {
    ev.stopPropagation();
    void handleGenerate();
  };

  const popover = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={tr('生成子地址并待命', 'Generate sub-address & watch')}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ position: 'fixed', left: pos.left, top: pos.top, width: 288 }}
      className="z-[80] rounded-2xl border border-black/[0.08] bg-white/98 p-3 text-xs text-[#1C1B19] shadow-2xl backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#222328]/98 dark:text-[#F2F1ED] desktop-no-drag"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
          <Plus className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>{tr('生成子地址并待命', 'Generate sub-address & watch')}</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          title={tr('关闭', 'Close')}
          aria-label={tr('关闭', 'Close')}
          className="inline-flex h-5 w-5 items-center justify-center rounded-full text-slate-400 hover:bg-black/[0.06] hover:text-slate-800 dark:hover:bg-white/[0.1] dark:hover:text-white cursor-pointer"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      <div className="mt-1 truncate text-[10.5px] text-slate-500 dark:text-tg-muted">
        {tr('主号', 'Mailbox')}: {account.email}
      </div>

      <label className="mt-2.5 block">
        <span className="mb-1 block text-[10.5px] font-medium text-slate-600 dark:text-slate-300">
          {tr('站点标签（可选）', 'Site tag (optional)')}
        </span>
        <input
          type="text"
          value={tag}
          maxLength={24}
          autoFocus
          placeholder="cursor"
          onChange={(e) => setTag(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              runGenerate(e);
            }
          }}
          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11.5px] outline-none focus:border-emerald-500 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-white"
        />
      </label>

      <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-0.5 dark:bg-white/[0.08]">
        {modes.map((m) => {
          const active = effectiveMode === m.key;
          return (
            <button
              key={m.key}
              type="button"
              disabled={m.disabled}
              onClick={(e) => {
                e.stopPropagation();
                if (!m.disabled) setMode(m.key);
              }}
              className={`rounded-lg px-1.5 py-1 text-[10.5px] font-medium transition-colors ${
                active
                  ? 'bg-white text-slate-900 shadow-2xs dark:bg-white/[0.16] dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
              } ${m.disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
            >
              {m.label}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 rounded-xl border border-black/[0.07] bg-slate-50 px-2.5 py-2 dark:border-white/[0.09] dark:bg-white/[0.045]">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle">
          {tr('实时预览', 'Preview')}
        </div>
        <div className="mt-1 break-all font-mono text-[11px] leading-snug text-emerald-700 dark:text-emerald-300">
          {preview}
        </div>
      </div>

      <button
        type="button"
        disabled={starting}
        onClick={runGenerate}
        className="mt-2.5 w-full rounded-xl bg-emerald-600 px-3 py-1.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-60 cursor-pointer"
      >
        {starting
          ? tr('正在生成并开启待命...', 'Starting...')
          : tr('生成并待命', 'Generate & watch')}
      </button>
    </div>
  );

  return createPortal(popover, document.body);
};