import { api, copyText, type MessageSummary } from '../api/client';
import {
  isNewRadarMessage,
  matchOTPRadarMessage,
} from './otpRadarMatch';

export const OTP_DIAGNOSE_EVENT = 'maillite:otp-diagnose';

/** 供气泡等深层组件触发的全局轻量提码诊断入口 */
export function requestOTPDiagnose(messageId: number): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(OTP_DIAGNOSE_EVENT, { detail: { messageId } })
  );
}

export interface OTPRadarCaptured {
  messageId: number;
  otpCode?: string;
  verifyUrl?: string;
  sender?: string;
  platform?: string;
}

export interface OTPRadarState {
  active: boolean;
  accountId: number;
  targetAddress: string;
  accountEmail: string;
  startedAt: number;
  durationSec: number;
  baselineMessageId?: number;
  captured?: OTPRadarCaptured;
}

export type OTPRadarListener = (state: OTPRadarState | null) => void;

let radarState: OTPRadarState | null = null;
let highestObservedMessageId = 0;
const listeners = new Set<OTPRadarListener>();

function observeMessageId(id: number): void {
  if (Number.isFinite(id) && id > highestObservedMessageId) {
    highestObservedMessageId = id;
  }
}

/** 供页面在加载历史消息后校准雷达水位，避免把启动前已存在的旧邮件当成新到达验证码 */
export function primeOTPRadarMessageBaseline(maxMessageId: number): void {
  observeMessageId(maxMessageId);
}

function emit(): void {
  for (const listener of listeners) {
    try {
      listener(radarState);
    } catch {
      // 忽略单个订阅方异常，避免影响其它视图同步
    }
  }
}

export function getOTPRadarState(): OTPRadarState | null {
  return radarState;
}

export function subscribeOTPRadar(listener: OTPRadarListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 开启接码待命雷达：只向后端发起 1 次 OTP 快巡突发热窗，后续完全依赖既有 SSE 推送，
 * 严禁定时轮询后端接口。
 */
export function startOTPRadar(params: {
  accountId: number;
  targetAddress: string;
  accountEmail: string;
  durationSec?: number;
}): OTPRadarState {
  const durationSec =
    typeof params.durationSec === 'number' &&
    Number.isFinite(params.durationSec) &&
    params.durationSec > 0
      ? params.durationSec
      : 90;
  radarState = {
    active: true,
    accountId: params.accountId,
    targetAddress: (params.targetAddress || '').trim(),
    accountEmail: (params.accountEmail || '').trim(),
    startedAt: Date.now(),
    durationSec,
    baselineMessageId: highestObservedMessageId,
  };
  emit();
  if (params.accountId > 0) {
    void api
      .activateAccountOTPBurst(params.accountId, durationSec)
      .catch(() => null);
  }
  return radarState;
}

/**
 * SSE 新邮件到达时喂给雷达：只接受雷达启动后新持久化的消息，
 * 命中当前待命账号/目标子地址的独立收件项且邮件含验证码或确认链接时自动捕获并复制。
 */
export function notifyOTPRadarIncomingMessage(msg: MessageSummary): void {
  observeMessageId(msg.id);
  const current = radarState;
  if (!current || !current.active || current.captured) return;
  const otpCode = (msg.otp_code || '').trim();
  const verifyUrl = (msg.verify_url || '').trim();
  if (!otpCode && !verifyUrl) return;
  if (!isNewRadarMessage(current.baselineMessageId, msg.id)) return;
  if (!matchOTPRadarMessage(current, msg)) return;

  const sender = (msg.from_name || msg.from_address || '').trim();
  const platform = (
    msg.otp_platform ||
    msg.from_name ||
    msg.from_address ||
    ''
  ).trim();
  radarState = {
    ...current,
    active: false,
    captured: {
      messageId: msg.id,
      otpCode: otpCode || undefined,
      verifyUrl: verifyUrl || undefined,
      sender: sender || undefined,
      platform: platform || undefined,
    },
  };
  emit();
  const toCopy = otpCode || verifyUrl;
  if (toCopy) {
    void copyText(toCopy).catch(() => false);
  }
}

export function stopOTPRadar(): void {
  if (radarState === null) return;
  radarState = null;
  emit();
}
