/**
 * MailLite OnlyIn 悬浮接码扩展 · 消息协议与存储结构
 * 仅描述纯数据结构，不依赖 DOM / Chrome API，可在 Node 中直接测试。
 */

/** 持久化在 chrome.storage.local 中的扩展配置（botToken 永不下发给 Content Script） */
export interface ExtensionConfig {
  baseUrl: string;
  botToken: string;
  botName?: string;
  botUsername?: string;
  allowedTargets: string;
  autoFillOnCapture: boolean;
  inlineBadgeEnabled: boolean;
  defaultDurationSec: number;
}

/** 由 getMe().allowed_targets 派生出的可接码目标池 */
export interface DerivedTargetPool {
  catchAllDomains: string[];
  primaryEmails: string[];
  allowAll: boolean;
}

/** 一次接码命中结果（零正文，仅验证码 / 验证链接） */
export interface OTPWaitHit {
  update_id: number;
  otp_code: string;
  verify_url: string;
  platform: string;
  from_domain: string;
  to_address: string;
  received_at: string;
  ttl_sec: number;
  is_fresh: boolean;
  consumed: boolean;
}

/** 下发给 Content Script 的脱敏状态（绝不含 botToken） */
export interface PublicPool {
  connected: boolean;
  botUsername: string;
  derivedPool: DerivedTargetPool;
  autoFillOnCapture: boolean;
  inlineBadgeEnabled: boolean;
}

/** Port 启动雷达时的载荷 */
export interface RadarStartPayload {
  targetAddress: string;
  siteTag?: string;
  durationSec?: number;
}

export interface StartRadarMessage {
  type: 'start_radar';
  payload: RadarStartPayload;
}

export interface StopRadarMessage {
  type: 'stop_radar';
}

export interface ConsumeHitMessage {
  type: 'consume_hit';
  targetAddress: string;
  updateId?: number;
}

export interface RadarStatusMessage {
  type: 'radar_status';
  status: 'listening' | 'consuming' | 'stopped';
  targetAddress?: string;
  durationSec?: number;
  baselineID?: number;
  startedAt?: number;
  deadlineAt?: number;
  siteTag?: string;
  message?: string;
}

export interface RadarHitMessage {
  type: 'radar_hit';
  hit: OTPWaitHit;
}

export interface RadarTimeoutMessage {
  type: 'radar_timeout';
}

export interface RadarErrorMessage {
  type: 'radar_error';
  message: string;
  code?: string;
}

/** Content <-> Background 长连接 Port（名 'otp-radar'）消息联合类型 */
export type RadarPortMessage =
  | StartRadarMessage
  | StopRadarMessage
  | ConsumeHitMessage
  | RadarStatusMessage
  | RadarHitMessage
  | RadarTimeoutMessage
  | RadarErrorMessage;

/** runtime.sendMessage 请求类型 */
export type RuntimeRequest =
  | { type: 'get_config' }
  | { type: 'save_config'; config: Partial<ExtensionConfig> }
  | { type: 'test_connection' }
  | { type: 'get_public_pool' }
  | { type: 'get_latest_otp' }
  | { type: 'open_verify_url'; url: string; active?: boolean }
  | { type: 'list_fresh_otps'; hostname?: string; siteTag?: string; limit?: number }
  | { type: 'consume_hit'; targetAddress?: string; updateId?: number }
  | { type: 'get_tab_radar' }
  | { type: 'start_tab_radar'; payload: RadarStartPayload }
  | { type: 'stop_tab_radar' }
  | { type: 'broadcast_fill_otp'; code: string; targetAddress?: string };

/** runtime.sendMessage 统一响应 */
export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
}

/** getMe 成功后的连接状态 */
export interface BotConnectionStatus {
  connected: boolean;
  baseUrl: string;
  botName: string;
  botUsername: string;
  allowedTargets: string;
  derivedPool: DerivedTargetPool;
}

/** Background -> Content 的主动通知类型 */
export interface ContextActionMessage {
  type: 'context_action';
  action: string;
}

export interface PoolUpdatedMessage {
  type: 'pool_updated';
}
/** Background -> Content（含子帧广播）的跨帧回填消息 */
export interface FillOTPInFrameMessage {
  type: 'fill_otp_code';
  code: string;
  targetAddress?: string;
}
