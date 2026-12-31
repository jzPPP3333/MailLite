import { IS_LITE_EDITION } from '../edition';
import {
  clearWarmWorkbenchCache,
  invalidateWarmMessagesAndThreads,
  writeWarmDefaultMessages,
  writeWarmDefaultTGThreads,
  writeWarmOverview,
  writeWarmPresets,
} from '../utils/workbenchWarmCache.ts';
import { copyHostClipboard, isHostApp } from '../platform/bridge';
import {
  compareSemVerTags,
  rewriteUrlWithUpdateSource,
} from '../utils/updateRelease';

export { compareSemVerTags, rewriteUrlWithUpdateSource };

export type MailFilter =
  | 'all'
  | 'unread'
  | 'otp'
  | 'starred'
  | 'sent'
  | 'spam'
  | 'feedback'
  | 'tasks'
  | 'calendar'
  | 'meetings'
  | 'snoozed';

export interface OverviewCounts {
  total: number;
  unread: number;
  otp: number;
  starred: number;
  sent?: number;
  spam?: number;
  spam_unread?: number;
  feedback?: number;
  feedback_unread?: number;
  tasks_open?: number;
  snoozed?: number;
  upcoming_events?: number;
  upcoming_meetings?: number;
}

export interface Account {
  id: number;
  email: string;
  display_name: string;
  provider: string;
  imap_host: string;
  imap_port: number;
  smtp_host?: string;
  smtp_port?: number;
  smtp_username?: string;
  identities?: AccountIdentity[];
  auth_type?: 'password' | 'oauth2' | string;
  proxy_mode: 'auto_proxy' | 'direct' | 'custom' | string;
  custom_proxy: string;
  initial_fetch_limit: number;
  sort_order: number;
  enabled: boolean;
  uid_validity: number;
  last_synced_uid: number;
  status: 'idle' | 'connecting' | 'syncing' | 'listening' | 'error' | 'disabled' | string;
  last_error: string;
  last_sync_at?: string;
  created_at: string;
  unread_count: number;
  total_count: number;
  has_password: boolean;
  has_smtp_password?: boolean;
  has_oauth_token?: boolean;
  oauth_provider?: string;
  oauth_client_id?: string;
  oauth_tenant?: string;
  oauth_scope?: string;
  oauth_expires_at?: string;
  preferred_transport?: 'auto' | 'imap' | 'graph';
  sync_days_limit?: number;
  exclude_from_unified?: boolean;
  pause_background_poll?: boolean;
  group_name?: string;
  accent_color?: string;
  catchall_domain?: string;
  default_signature?: string;
  full_sync_done?: boolean;
  syncing_full?: boolean;
  sync_queued?: boolean;
  sync_synced?: number;
  sync_total?: number;
}

export interface AccountIdentity {
  id: number;
  account_id: number;
  email: string;
  display_name: string;
  reply_to: string;
  signature: string;
  is_default: boolean;
  sort_order: number;
  created_at: string;
}

export interface AccountIdentityInput {
  email: string;
  display_name?: string;
  reply_to?: string;
  signature?: string;
  is_default?: boolean;
  sort_order?: number;
}

export interface AccountShare {
  id: number;
  token_prefix: string;
  label: string;
  account_id: number;
  allowed_recipients: string[];
  otp_only: boolean;
  min_message_id: number;
  created_at: string;
  expires_at: string;
  revoked_at?: string | null;
  access_count: number;
  last_accessed_at?: string | null;
  status?: 'active' | 'expired' | 'revoked' | string;
}

export interface CreateAccountShareInput {
  account_id: number;
  label?: string;
  allowed_recipients: string[];
  otp_only?: boolean;
  ttl_seconds?: number;
}

export interface CreateAccountShareResponse {
  share: AccountShare;
  token: string;
  share_path: string;
}

export interface AccountInput {
  email: string;
  display_name?: string;
  provider?: string;
  imap_host?: string;
  imap_port?: number;
  smtp_host?: string;
  smtp_port?: number;
  smtp_username?: string;
  smtp_password?: string;
  auth_type?: 'password' | 'oauth2' | string;
  password?: string;
  oauth_ticket?: string;
  oauth_provider?: string;
  oauth_client_id?: string;
  oauth_client_secret?: string;
  oauth_tenant?: string;
  oauth_refresh_token?: string;
  proxy_mode?: string;
  custom_proxy?: string;
  initial_fetch_limit?: number;
  enabled?: boolean;
  preferred_transport?: 'auto' | 'imap' | 'graph';
  sync_days_limit?: number;
  exclude_from_unified?: boolean;
  pause_background_poll?: boolean;
  group_name?: string;
  accent_color?: string;
  catchall_domain?: string;
  default_signature?: string;
}

export interface OutlookAuthFlowSnapshot {
  flow_id: string;
  mode: 'pkce' | 'device_code' | string;
  status: 'pending' | 'authorized' | 'failed' | 'cancelled' | string;
  auth_url?: string;
  redirect_uri?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
  resolved_client_id: string;
  resolved_tenant: string;
  resolved_email?: string;
  oauth_ticket?: string;
  expires_at?: string;
  scope?: string;
  error?: string;
}

export type GoogleAuthFlowSnapshot = OutlookAuthFlowSnapshot;

export interface StartGoogleOAuthInput {
  account_id?: number;
  email?: string;
  client_id?: string;
  client_secret?: string;
  redirect_uri?: string;
  proxy_mode?: string;
  custom_proxy?: string;
}

export interface StartOutlookOAuthInput {
  mode: 'pkce' | 'device_code';
  account_id?: number;
  email?: string;
  client_id?: string;
  client_secret?: string;
  tenant?: string;
  redirect_uri?: string;
  proxy_mode?: string;
  custom_proxy?: string;
  include_smtp?: boolean;
  preferred_transport?: 'auto' | 'imap' | 'graph';
}

export type BackupConflictMode = 'skip' | 'overwrite';

export interface BackupGuardStatus {
  is_loopback: boolean;
  export_allowed: boolean;
  import_allowed: boolean;
  reauth_required: boolean;
  need_pin: boolean;
  need_totp: boolean;
  deny_reason?: string;
}

export interface BackupExportResponse {
  ok: boolean;
  filename: string;
  account_count: number;
  folder_count: number;
  exported_at: string;
  backup_data: string;
}

export interface OTPDiagnosisDetail {
  otp_code: string;
  verify_url: string;
  ttl_sec: number;
  effective_ttl_sec: number;
  from_domain: string;
  platform: string;
  matched_tier: string;
  cleaned_length: number;
  excluded_tokens: string[];
}

export interface MessageOTPDiagnosisResponse {
  ok: boolean;
  message_id: number;
  account_email: string;
  to_address: string;
  from_address: string;
  stored_otp_code: string;
  stored_verify_url: string;
  elapsed_us: number;
  diagnosis: OTPDiagnosisDetail;
}

export interface PlaintextAccountsExportResponse {
  ok: boolean;
  filename: string;
  format: string;
  account_count: number;
  content: string;
}

export interface BackupImportAccountPreview {
  email: string;
  display_name?: string;
  provider: string;
  auth_type: string;
  proxy_mode: string;
  conflict: boolean;
  action: 'create' | 'skip' | 'overwrite';
}

export interface BackupImportResult {
  dry_run: boolean;
  app_version?: string;
  exported_at?: string;
  total_accounts: number;
  total_folders: number;
  conflict_count: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  folders_created: number;
  folders_merged: number;
  created_emails?: string[];
  updated_emails?: string[];
  skipped_emails?: string[];
  failed?: Array<{ email: string; error: string }>;
  preview_accounts?: BackupImportAccountPreview[];
}

export interface ProviderPreset {
  provider: string;
  label: string;
  domain_desc: string;
  category: string;
  badge: string;
  imap_host: string;
  imap_port: number;
  default_proxy_mode: string;
  needs_imap_id: boolean;
  recommended_auth_type?: string;
  personal_microsoft?: boolean;
  detected_via_mx?: boolean;
  mx_host?: string;
  forwarding_only_hint?: string;
  auth_hint: string;
  auth_url: string;
  auth_button_label: string;
  secondary_url?: string;
  secondary_label?: string;
}

export interface Attachment {
  id: number;
  message_id: number;
  part_id: string;
  filename: string;
  content_type: string;
  content_id?: string;
  is_inline: boolean;
  size: number;
  cached: boolean;
}

export interface MessageSummary {
  id: number;
  account_id: number;
  account_email: string;
  account_name: string;
  account_provider: string;
  uid: number;
  mailbox?: string;
  message_id: string;
  subject: string;
  from_name: string;
  from_address: string;
  to_address: string;
  cc_address?: string;
  reply_to?: string;
  received_at: string;
  snippet: string;
  otp_code: string;
  verify_url?: string;
  otp_ttl_sec?: number;
  otp_platform?: string;
  otp_consumed_at?: number;
  otp_consumed_by?: string;
  direction?: 'inbound' | 'outbound' | string;
  sender_key?: string;
  sender_blocked?: boolean;
  is_read: boolean;
  is_starred: boolean;
  has_attachments: boolean;
  raw_size: number;
  transport?: string;
  remote_id?: string;
  delivered_to?: string;
  exclude_from_unified?: boolean;
  account_proxy_mode?: string;
  snoozed_until?: number;
  snooze_note?: string;
  snoozed_back_at?: number;
  search_snippet?: string;
  search_matches?: string[];
}

export interface MessageDetail extends MessageSummary {
  in_reply_to?: string;
  references?: string;
  text_body: string;
  html_body: string;
  has_remote_images?: boolean;
  translated_subject: string;
  translated_body: string;
  translated_html?: string;
  has_translated_html: boolean;
  list_unsubscribe?: string;
  list_unsubscribe_post?: string;
  dkim_status?: string;
  attachments: Attachment[];
}

export type TGSenderCategory = 'people' | 'feeds';
export type TGSenderCategoryFilter = 'all' | 'people' | 'feeds';

export type TGSceneKey = 'security' | 'people' | 'billing' | 'dev' | 'promo';
export type TGListGroupSortMode = 'time' | 'scene' | 'unread_first' | 'volume';

export interface TGCategoryCounts {
  all: number;
  people: number;
  feeds: number;
}

export type TGPrefAction =
  | 'pin'
  | 'unpin'
  | 'mute'
  | 'unmute'
  | 'archive'
  | 'unarchive'
  | 'block'
  | 'unblock'
  | 'set_people'
  | 'set_feeds'
  | 'clear_category'
  | 'set_scene:security'
  | 'set_scene:people'
  | 'set_scene:billing'
  | 'set_scene:dev'
  | 'set_scene:promo'
  | 'clear_scene';

export interface TGCustomFolder {
  id: number;
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  sender_keys: string[];
  account_ids: number[];
  patterns?: string[];
  thread_count: number;
  unread_count: number;
}

export interface TGCustomFolderInput {
  name: string;
  icon: string;
  color: string;
  sender_keys?: string[];
  account_ids?: number[];
  patterns?: string[];
}

export interface SenderThread {
  sender_key: string;
  sender_name: string;
  custom_name?: string;
  sender_address: string;
  category?: TGSenderCategory;
  category_override?: '' | TGSenderCategory;
  scene?: TGSceneKey;
  scene_override?: '' | TGSceneKey;
  folder_ids?: number[];
  outbound_count?: number;
  is_pinned: boolean;
  is_muted: boolean;
  is_archived: boolean;
  is_blocked?: boolean;
  total_count: number;
  unread_count: number;
  otp_count: number;
  starred_count: number;
  account_count?: number;
  account_ids?: number[];
  last_message_id: number;
  last_account_id: number;
  last_account_email: string;
  last_account_name: string;
  last_account_provider: string;
  last_direction: string;
  last_subject: string;
  last_snippet: string;
  last_otp_code: string;
  last_verify_url: string;
  last_received_at: string;
  last_is_read: boolean;
  last_is_starred: boolean;
  last_has_attachments: boolean;
  search_snippet?: string;
  search_matches?: string[];
}

export interface ChannelThread {
  account_id: number;
  email: string;
  display_name: string;
  provider: string;
  status: string;
  last_error: string;
  enabled: boolean;
  total_count: number;
  unread_count: number;
  otp_count: number;
  starred_count: number;
  last_message_id: number;
  last_direction: string;
  last_from_name: string;
  last_from_address: string;
  last_subject: string;
  last_snippet: string;
  last_otp_code: string;
  last_verify_url: string;
  last_received_at?: string;
  last_is_read: boolean;
  last_is_starred: boolean;
  last_has_attachments: boolean;
  search_snippet?: string;
  search_matches?: string[];
}

export interface OTPBotSummary {
  total_count: number;
  unread_count: number;
  fresh_count?: number;
  verify_only_count?: number;
  active_bot_count?: number;
  last_message_id: number;
  last_sender_name: string;
  last_account: string;
  last_subject: string;
  last_otp_code: string;
  last_verify_url?: string;
  last_received_at?: string;
}

export interface ArchivedSummary {
  thread_count: number;
  unread_count: number;
}

export interface ChatReplyPreview {
  id: number;
  direction?: 'inbound' | 'outbound' | string;
  from_name: string;
  from_address: string;
  account_name: string;
  account_email: string;
  subject: string;
  snippet: string;
  received_at: string;
  attachments?: Attachment[];
}

export interface ChatBubbleMessage extends MessageSummary {
  in_reply_to?: string;
  references?: string;
  reply_to_preview?: ChatReplyPreview | null;
  sender_key: string;
  text_body: string;
  text_truncated: boolean;
  html_body?: string;
  html_truncated?: boolean;
  has_html: boolean;
  has_remote_images?: boolean;
  translated_subject: string;
  translated_body: string;
  translated_html?: string;
  has_translated_html: boolean;
  list_unsubscribe?: string;
  list_unsubscribe_post?: string;
  dkim_status?: string;
  attachments: Attachment[];
}

export interface TGThreadsResponse {
  mode: 'sender' | 'channel';
  senders?: SenderThread[];
  channels?: ChannelThread[];
  total: number;
  otp_bot: OTPBotSummary;
  archived: ArchivedSummary;
  category_counts?: TGCategoryCounts;
  custom_folders?: TGCustomFolder[];
  triage_cleanable?: number;
}

export interface TriageSenderCandidate {
  sender_key: string;
  sender_name: string;
  sender_address: string;
  total_count: number;
  unread_count: number;
  otp_count: number;
  last_subject: string;
  last_received_at: string;
}

export interface TGTriagePlan {
  unread_otp_ids: number[];
  unread_otp_count: number;
  stale_unread_otp_count: number;
  feed_senders: TriageSenderCandidate[];
  total_cleanable: number;
}

export interface OutgoingAttachmentInput {
  filename: string;
  content_type: string;
  data_base64: string;
}

export interface SendMailPayload {
  account_id: number;
  identity_id?: number;
  from_email?: string;
  from_name?: string;
  reply_to?: string;
  exclude_self?: boolean;
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  text_body: string;
  reply_to_msg_id?: number;
  forward_from_msg_id?: number;
  attachments?: OutgoingAttachmentInput[];
}

export interface OutboxItemSummary {
  id: number;
  account_id: number;
  status: string;
  deliver_at: string;
  from_email: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  attachment_count: number;
  sent_message_id: number;
  last_error?: string;
  error?: string;
  created_at?: string;
  updated_at?: string;
}

export interface EnqueueOutboxPayload extends SendMailPayload {
  undo_window_sec?: number;
  deliver_at?: string;
}

export interface SystemSettings {
  global_proxy: string;
  desktop_notify: boolean;
  notify_sound: boolean;
  auto_copy_otp: boolean;
  idle_keepalive_sec: number;
  allow_lan: boolean;
  access_pin: string;
  bark_enabled: boolean;
  bark_url: string;
  bark_only_otp: boolean;
  bark_auto_copy: boolean;
  public_url: string;
  auto_pretranslate: boolean;
  disable_online_translate?: boolean;
  tg_bot_enabled?: boolean;
  tg_bot_token?: string;
  tg_chat_id?: string;
  tg_only_otp?: boolean;
  api_token?: string;
  totp_enabled?: boolean;
  outlook_client_id?: string;
  outlook_tenant?: string;
  google_client_id?: string;
  google_client_secret?: string;
  has_google_client_secret?: boolean;
  ntfy_enabled?: boolean;
  ntfy_url?: string;
  ntfy_only_otp?: boolean;
  ntfy_token?: string;
  has_ntfy_token?: boolean;
  webhook_enabled?: boolean;
  webhook_url?: string;
  webhook_only_otp?: boolean;
  webhook_secret?: string;
  has_webhook_secret?: boolean;
  dnd_enabled?: boolean;
  dnd_start?: string;
  dnd_end?: string;
  cf_inbound_enabled?: boolean;
  cf_inbound_secret?: string;
  has_cf_inbound_secret?: boolean;
  cf_inbound_account_id?: number;
  has_calendar_feed_token?: boolean;
  account_groups?: Record<string, string>;
  clipboard_clear_sec?: number;
}

export interface TaskItem {
  id: number;
  message_id?: number;
  account_id: number;
  sender_key?: string;
  title: string;
  notes?: string;
  priority: number;
  status: 'open' | 'done' | string;
  due_at?: number;
  remind_at?: number;
  reminded_at?: number;
  source?: string;
  created_at: number;
  updated_at: number;
  completed_at?: number;
}

export interface CalendarConflictItem {
  id: number;
  title: string;
  start_at: number;
  end_at: number;
}

export interface CalendarEventAttendee {
  name?: string;
  email: string;
  status?: string;
  role?: string;
}

export interface CalendarEventItem {
  id: number;
  message_id?: number;
  account_id: number;
  sender_key?: string;
  ics_uid?: string;
  sequence?: number;
  method?: string;
  title: string;
  description?: string;
  start_at: number;
  end_at: number;
  all_day?: boolean;
  timezone?: string;
  location?: string;
  meeting_url?: string;
  meeting_vendor?: string;
  organizer_name?: string;
  organizer_email?: string;
  attendees?: CalendarEventAttendee[];
  rsvp_status?: string;
  source?: string;
  raw_ics?: string;
  reminded_at?: number;
  created_at?: number;
  updated_at?: number;
  conflicts?: CalendarConflictItem[];
}

export interface TaskListResponse {
  items: TaskItem[];
  total: number;
}

export interface CalendarEventListResponse {
  items: CalendarEventItem[];
  total: number;
}

export interface ProxyCandidate {
  url: string;
  label: string;
  reachable_gmail: boolean;
  latency_ms: number;
  error?: string;
}

export interface ServiceStatus {
  supported: boolean;
  installed: boolean;
  plist_path: string;
  binary_path: string;
}

export interface TestConnectionResult {
  success: boolean;
  transport_used?: string;
  message_count: number;
  latency_ms: number;
  effective_route: string;
  supports_idle: boolean;
  auth_type?: string;
  error?: string;
}

export interface BatchTestItemResult {
  index: number;
  account_id?: number;
  email: string;
  line?: string;
  success: boolean;
  transport_used?: string;
  message_count: number;
  latency_ms: number;
  effective_route?: string;
  error?: string;
}

export interface BatchTestResponse {
  total: number;
  success_count: number;
  failed_count: number;
  results: BatchTestItemResult[];
}

export interface EphemeralMessageItem {
  remote_id: string;
  subject: string;
  from_name: string;
  from_address: string;
  to_address: string;
  received_at: string;
  is_read: boolean;
  snippet: string;
  text_body: string;
  otp_code?: string;
  verify_url?: string;
  has_attachments: boolean;
  attachment_names?: string[];
}

export interface EphemeralAccountResult {
  index: number;
  email: string;
  success: boolean;
  transport_used?: string;
  effective_route?: string;
  latency_ms: number;
  inbox_total: number;
  messages: EphemeralMessageItem[];
  error?: string;
}

export interface EphemeralPreviewResponse {
  total: number;
  success_count: number;
  failed_count: number;
  results: EphemeralAccountResult[];
}

export class ApiRequestError extends Error {
  status: number;
  permissionDenied: boolean;

  constructor(message: string, status: number, permissionDenied = false) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.permissionDenied = permissionDenied;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) {
      clearWarmWorkbenchCache();
    }
    if (res.status >= 500) {
      const reqId =
        (typeof data?.request_id === 'string' && data.request_id.trim()) ||
        res.headers.get('X-Request-Id')?.trim() ||
        '';
      if (reqId) {
        recordRecentServerError({
          request_id: reqId,
          status: res.status,
          message:
            (typeof data?.error === 'string' && data.error.trim()) ||
            `请求失败 (${res.status})`,
          url,
          timestamp: Date.now(),
        });
      }
    }
    throw new ApiRequestError(
      data.error || `请求失败 (${res.status})`,
      res.status,
      res.status === 403 && Boolean(data.permission_denied)
    );
  }
  return data as T;
}

import {
  getRecentServerErrors,
  recordRecentServerError,
  type DiagnosticEvent,
  type DiagnosticLogBundle,
  type DiagnosticLogQuery,
  type RecentServerError,
} from '../utils/diagnostics';

export {
  getRecentServerErrors,
  recordRecentServerError,
  type DiagnosticEvent,
  type DiagnosticLogBundle,
  type DiagnosticLogQuery,
  type RecentServerError,
};

export interface SavedSearch {
  id: number;
  name: string;
  query: string;
  account_id: number;
  filter: MailFilter;
  pinned: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SavedSearchInput {
  name: string;
  query: string;
  account_id?: number;
  filter?: MailFilter;
  pinned?: boolean;
  sort_order?: number;
}

export const api = {
  getOverview: (accountId?: number) => {
    const query =
      accountId && accountId > 0
        ? `?account_id=${encodeURIComponent(String(accountId))}`
        : '';
    return request<{
      counts: OverviewCounts;
      accounts: Account[];
      scoped_counts?: OverviewCounts;
      scoped_account_id?: number;
    }>(`/api/overview${query}`).then((res) => {
      if (!accountId || accountId <= 0) {
        writeWarmOverview(res);
      }
      return res;
    });
  },

  getPresets: () =>
    request<ProviderPreset[]>('/api/presets').then((res) => {
      writeWarmPresets(res);
      return res;
    }),

  resolvePreset: (email: string) =>
    request<ProviderPreset>(
      `/api/presets/resolve?email=${encodeURIComponent(email)}`
    ),

  listMessages: (params: {
    account_id?: number;
    folder_id?: number;
    sender_key?: string;
    filter?: MailFilter | string;
    search?: string;
    sort?: 'date' | 'relevance' | string;
    limit?: number;
    offset?: number;
  }) => {
    const q = new URLSearchParams();
    if (params.account_id) q.set('account_id', String(params.account_id));
    if (params.folder_id && params.folder_id > 0) {
      q.set('folder_id', String(params.folder_id));
    }
    if (params.sender_key) q.set('sender_key', params.sender_key);
    if (params.filter) q.set('filter', params.filter);
    if (params.search) q.set('search', params.search);
    if (params.sort && params.sort !== 'date') q.set('sort', params.sort);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset) q.set('offset', String(params.offset));
    return request<{ items: MessageSummary[]; total: number }>(
      `/api/messages?${q.toString()}`
    ).then((res) => {
      const isDefaultInbox =
        (!params.account_id || params.account_id === 0) &&
        (!params.folder_id || params.folder_id === 0) &&
        !params.sender_key &&
        (!params.sort || params.sort === 'date') &&
        (!params.filter || params.filter === 'all') &&
        !params.search &&
        (!params.offset || params.offset === 0) &&
        (!params.limit || params.limit >= 30);
      if (isDefaultInbox) {
        writeWarmDefaultMessages(res);
      }
      return res;
    });
  },

  getMessage: (id: number, markRead = true) =>
    request<MessageDetail>(`/api/messages/${id}?mark_read=${markRead ? '1' : '0'}`),

  getRawMessageUrl: (id: number) => `/api/messages/${id}/raw`,

  diagnoseMessageOTP: (id: number) => {
    if (!IS_LITE_EDITION) {
      return Promise.reject(new Error('仅 MailLite OnlyIn 版本支持此接口'));
    }
    return request<MessageOTPDiagnosisResponse>(`/api/messages/${id}/otp-diagnose`);
  },

  snoozeMessage: (id: number, untilUnix: number, note?: string) =>
    request<{ ok: boolean; message: MessageSummary }>(`/api/messages/${id}/snooze`, {
      method: 'PUT',
      body: JSON.stringify({
        snoozed_until: untilUnix,
        ...(note ? { note } : {}),
      }),
    }),

  clearMessageSnooze: (id: number) =>
    request<{ ok: boolean; message: MessageSummary }>(`/api/messages/${id}/snooze`, {
      method: 'DELETE',
    }),

  listTasks: (params?: {
    status?: string;
    account_id?: number;
    sender_key?: string;
    message_id?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.account_id) q.set('account_id', String(params.account_id));
    if (params?.sender_key) q.set('sender_key', params.sender_key);
    if (params?.message_id) q.set('message_id', String(params.message_id));
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return request<TaskListResponse>(`/api/tasks${suffix}`);
  },

  createTask: (input: {
    message_id?: number;
    title: string;
    notes?: string;
    priority?: number;
    due_at?: number;
    remind_at?: number;
  }) =>
    request<TaskItem>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateTask: (
    id: number,
    patch: {
      title?: string;
      notes?: string;
      priority?: number;
      status?: 'open' | 'done';
      due_at?: number;
      remind_at?: number;
    }
  ) =>
    request<TaskItem>(`/api/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteTask: (id: number) =>
    request<{ ok: boolean; id: number }>(`/api/tasks/${id}`, {
      method: 'DELETE',
    }),

  listCalendarEvents: (params?: {
    from?: number;
    to?: number;
    only_meetings?: boolean;
    account_id?: number;
    sender_key?: string;
    message_id?: number;
    include_cancelled?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (params?.from) q.set('from', String(params.from));
    if (params?.to) q.set('to', String(params.to));
    if (params?.only_meetings) q.set('only_meetings', '1');
    if (params?.account_id) q.set('account_id', String(params.account_id));
    if (params?.sender_key) q.set('sender_key', params.sender_key);
    if (params?.message_id) q.set('message_id', String(params.message_id));
    if (params?.include_cancelled) q.set('include_cancelled', '1');
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return request<CalendarEventListResponse>(`/api/calendar/events${suffix}`);
  },

  createCalendarEvent: (input: {
    message_id?: number;
    account_id?: number;
    title: string;
    start_at: number;
    end_at?: number;
    location?: string;
    meeting_url?: string;
    description?: string;
  }) =>
    request<CalendarEventItem>('/api/calendar/events', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateCalendarEvent: (id: number, patch: Record<string, unknown>) =>
    request<CalendarEventItem>(`/api/calendar/events/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteCalendarEvent: (id: number) =>
    request<{ ok: boolean; id: number }>(`/api/calendar/events/${id}`, {
      method: 'DELETE',
    }),

  rsvpCalendarEvent: (
    id: number,
    status: 'accepted' | 'tentative' | 'declined',
    sendReply?: boolean
  ) =>
    request<{
      ok: boolean;
      event: CalendarEventItem;
      reply_queued?: boolean;
      reply_error?: string;
    }>(`/api/calendar/events/${id}/rsvp`, {
      method: 'POST',
      body: JSON.stringify({ status, send_reply: Boolean(sendReply) }),
    }),

  getCalendarEventDownloadUrl: (id: number) =>
    `/api/calendar/events/${id}/download.ics`,

  rotateCalendarFeedToken: () =>
    request<{
      ok: boolean;
      token: string;
      feed_path: string;
      has_calendar_feed_token: boolean;
    }>('/api/settings/calendar-feed/rotate', {
      method: 'POST',
      body: '{}',
    }),

  bindCFInboundAccount: (email: string, displayName?: string) =>
    request<{
      ok: boolean;
      account: Account;
      cf_inbound_account_id: number;
    }>('/api/settings/cf-inbound/account', {
      method: 'POST',
      body: JSON.stringify({
        email,
        ...(displayName ? { display_name: displayName } : {}),
      }),
    }),

  rotateCFInboundSecret: () =>
    request<{ ok: boolean; secret: string; has_cf_inbound_secret: boolean }>(
      '/api/settings/cf-inbound/rotate-secret',
      {
        method: 'POST',
        body: '{}',
      }
    ),

  unsubscribeMessage: (id: number, confirmUnverified = false) =>
    request<{ ok: boolean; message_id?: number; outbound_status?: number }>(
      `/api/messages/${id}/unsubscribe`,
      {
        method: 'POST',
        body: JSON.stringify({ confirm_unverified: confirmUnverified }),
      }
    ),

  unsubscribeMessagesBatch: (ids: number[]) =>
    request<{
      ok: boolean;
      succeeded: number;
      failed: number;
      skipped_unverified: number;
      results: Array<{
        id: number;
        status: 'unsubscribed' | 'failed' | 'skipped_unverified' | string;
        outbound_status?: number;
        error?: string;
      }>;
    }>('/api/messages/unsubscribe-batch', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  getAttachmentUrl: (messageId: number, attId: number, inline = false) =>
    `/api/messages/${messageId}/attachments/${attId}${inline ? '?inline=1' : ''}`,

  translateMessage: IS_LITE_EDITION
    ? (async () => {
        throw new Error('Lite edition');
      })
    : (id: number, force = false) =>
        request<{
          translated_subject: string;
          translated_body: string;
          translated_html?: string;
          has_translated_html: boolean;
          source_lang: string;
          target_lang?: string;
        }>(`/api/messages/${id}/translate?force=${force ? '1' : '0'}`, {
          method: 'POST',
        }),

  messageAction: (
    action:
      | 'mark_read'
      | 'mark_unread'
      | 'star'
      | 'unstar'
      | 'delete'
      | 'restore'
      | 'mark_all_read'
      | 'mark_sender_read'
      | 'mark_senders_read'
      | 'mark_otp_read'
      | 'mark_spam_read'
      | 'mark_view_read',
    ids: number[] = [],
    accountId = 0,
    senderKey = '',
    viewScope?: {
      folderId?: number;
      filter?: string;
      search?: string;
      senderKeys?: string[];
    }
  ) =>
    request<{ ok: boolean; affected: number }>('/api/messages/actions', {
      method: 'POST',
      body: JSON.stringify({
        action,
        ids,
        account_id: accountId,
        sender_key: senderKey,
        ...(viewScope?.folderId ? { folder_id: viewScope.folderId } : {}),
        ...(viewScope?.filter ? { filter: viewScope.filter } : {}),
        ...(viewScope?.search ? { search: viewScope.search } : {}),
        ...(Array.isArray(viewScope?.senderKeys)
          ? { sender_keys: viewScope.senderKeys }
          : {}),
      }),
    }).then((res) => {
      invalidateWarmMessagesAndThreads();
      return res;
    }),

  listTGThreads: (params: {
    mode?: 'sender' | 'channel';
    account_id?: number;
    folder_id?: number;
    category?: TGSenderCategoryFilter;
    filter?: string;
    sort?: 'time' | 'unread_first' | 'volume';
    archived?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const q = new URLSearchParams();
    if (params.mode) q.set('mode', params.mode);
    if (params.account_id) q.set('account_id', String(params.account_id));
    if (params.folder_id && params.folder_id > 0) {
      q.set('folder_id', String(params.folder_id));
    }
    if (params.category && params.category !== 'all') {
      q.set('category', params.category);
    }
    if (params.filter) q.set('filter', params.filter);
    if (params.sort && params.sort !== 'time') {
      q.set('sort', params.sort);
    }
    if (params.archived) q.set('archived', '1');
    if (params.search) q.set('search', params.search);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset) q.set('offset', String(params.offset));
    return request<TGThreadsResponse>(`/api/tg/threads?${q.toString()}`).then(
      (res) => {
        const isDefaultSenderList =
          (!params.mode || params.mode === 'sender') &&
          (!params.account_id || params.account_id === 0) &&
          (!params.folder_id || params.folder_id === 0) &&
          (!params.category || params.category === 'all') &&
          (!params.filter || params.filter === 'all') &&
          (!params.sort || params.sort === 'time') &&
          !params.archived &&
          !params.search &&
          (!params.offset || params.offset === 0) &&
          (!params.limit || params.limit >= 30);
        if (isDefaultSenderList) {
          writeWarmDefaultTGThreads(res);
        }
        return res;
      }
    );
  },

  updateTGPref: (senderKey: string, action: TGPrefAction) =>
    request<{ ok: boolean; affected?: number }>('/api/tg/prefs', {
      method: 'POST',
      body: JSON.stringify({ sender_key: senderKey, action }),
    }).then((res) => {
      invalidateWarmMessagesAndThreads();
      return res;
    }),

  updateTGAlias: (senderKey: string, customName: string) =>
    request<{
      ok: boolean;
      affected?: number;
      custom_name: string;
      sender_name?: string;
    }>('/api/tg/prefs', {
      method: 'POST',
      body: JSON.stringify({
        sender_key: senderKey,
        action: customName.trim() ? 'set_alias' : 'clear_alias',
        custom_name: customName,
      }),
    }).then((res) => {
      invalidateWarmMessagesAndThreads();
      return res;
    }),

  updateTGPrefsBatch: (senderKeys: string[], action: TGPrefAction) =>
    request<{ ok: boolean; affected?: number }>('/api/tg/prefs', {
      method: 'POST',
      body: JSON.stringify({ sender_keys: senderKeys, action }),
    }).then((res) => {
      invalidateWarmMessagesAndThreads();
      return res;
    }),

  listTGFolders: (accountId?: number) => {
    const query =
      accountId && accountId > 0
        ? `?account_id=${encodeURIComponent(String(accountId))}`
        : '';
    return request<{ folders: TGCustomFolder[] }>(`/api/tg/folders${query}`);
  },

  createTGFolder: (input: TGCustomFolderInput) =>
    request<TGCustomFolder>('/api/tg/folders', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateTGFolder: (id: number, input: TGCustomFolderInput) =>
    request<TGCustomFolder>(`/api/tg/folders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  reorderTGFolders: (orderedIds: number[]) =>
    request<{ folders: TGCustomFolder[] }>('/api/tg/folders/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ordered_ids: orderedIds }),
    }),

  deleteTGFolder: (id: number) =>
    request<{ ok: boolean }>(`/api/tg/folders/${id}`, {
      method: 'DELETE',
    }),

  updateTGFolderMembership: (
    folderId: number,
    senderKey: string,
    action: 'add' | 'remove' | 'toggle' = 'toggle'
  ) =>
    request<{ ok: boolean; in_folder: boolean }>(
      `/api/tg/folders/${folderId}/membership`,
      {
        method: 'POST',
        body: JSON.stringify({ sender_key: senderKey, action }),
      }
    ),

  updateTGFolderMembershipBatch: (
    folderId: number,
    senderKeys: string[],
    action: 'add' | 'remove' = 'add'
  ) =>
    request<{ ok: boolean; affected: number }>(
      `/api/tg/folders/${folderId}/membership`,
      {
        method: 'POST',
        body: JSON.stringify({ sender_keys: senderKeys, action }),
      }
    ),

  getTGTriage: (accountId = 0) => {
    const q = new URLSearchParams();
    if (accountId > 0) q.set('account_id', String(accountId));
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return request<TGTriagePlan>(`/api/tg/triage${suffix}`);
  },

  sendTGMail: IS_LITE_EDITION
    ? (async () => {
        throw new Error('Lite edition');
      })
    : (payload: SendMailPayload) =>
        request<MessageSummary>('/api/tg/send', {
          method: 'POST',
          body: JSON.stringify(payload),
        }).then((res) => {
          invalidateWarmMessagesAndThreads();
          return res;
        }),

  sendMail: IS_LITE_EDITION
    ? (async () => {
        throw new Error('Lite edition');
      })
    : (payload: SendMailPayload) =>
        request<MessageSummary>('/api/tg/send', {
          method: 'POST',
          body: JSON.stringify(payload),
        }).then((res) => {
          invalidateWarmMessagesAndThreads();
          return res;
        }),

  enqueueOutbox: (payload: EnqueueOutboxPayload) =>
    request<OutboxItemSummary>('/api/outbox', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelOutbox: (id: number) =>
    request<{ ok: boolean; status: string }>(`/api/outbox/${id}/cancel`, {
      method: 'POST',
    }),

  listOutbox: (status = 'pending') =>
    request<OutboxItemSummary[]>(
      `/api/outbox?status=${encodeURIComponent(status)}`
    ),

  listTGMessages: (params: {
    sender_key?: string;
    account_id?: number;
    filter?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const q = new URLSearchParams();
    if (params.sender_key) q.set('sender_key', params.sender_key);
    if (params.account_id) q.set('account_id', String(params.account_id));
    if (params.filter) q.set('filter', params.filter);
    if (params.search) q.set('search', params.search);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset) q.set('offset', String(params.offset));
    return request<{ items: ChatBubbleMessage[]; total: number }>(
      `/api/tg/messages?${q.toString()}`
    );
  },

  createAccount: (input: AccountInput) =>
    request<Account>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  batchImportAccounts: (lines: string, initialFetchLimit = 50) =>
    request<{
      created_count: number;
      failed_count: number;
      created: Account[];
      failed: Array<{ line: string; error: string }>;
    }>('/api/accounts/batch', {
      method: 'POST',
      body: JSON.stringify({ lines, initial_fetch_limit: initialFetchLimit }),
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  getBackupGuard: () =>
    request<BackupGuardStatus>('/api/accounts/backup/guard'),

  exportAccountsBackup: (payload: {
    passphrase: string;
    account_ids?: number[];
    auth_pin?: string;
    totp_code?: string;
  }) =>
    request<BackupExportResponse>('/api/accounts/backup/export', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  exportAccountsPlaintext: (payload: {
    account_ids?: number[];
    auth_pin?: string;
    totp_code?: string;
  }) => {
    if (!IS_LITE_EDITION) {
      return Promise.reject(new Error('仅 MailLite OnlyIn 版本支持此接口'));
    }
    return request<PlaintextAccountsExportResponse>('/api/accounts/backup/export-plaintext', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  importAccountsBackup: (payload: {
    backup_data: string;
    passphrase: string;
    conflict_mode: BackupConflictMode;
    include_tg_folders?: boolean;
    dry_run?: boolean;
  }) =>
    request<BackupImportResult>('/api/accounts/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  updateAccount: (id: number, input: AccountInput) =>
    request<Account>(`/api/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  deleteAccount: (id: number) =>
    request<{ ok: boolean }>(`/api/accounts/${id}`, {
      method: 'DELETE',
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  listAccountIdentities: (accountId: number) =>
    request<AccountIdentity[]>(`/api/accounts/${accountId}/identities`),

  createAccountIdentity: (accountId: number, input: AccountIdentityInput) =>
    request<AccountIdentity>(`/api/accounts/${accountId}/identities`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  updateAccountIdentity: (
    accountId: number,
    identityId: number,
    input: AccountIdentityInput
  ) =>
    request<AccountIdentity>(
      `/api/accounts/${accountId}/identities/${identityId}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      }
    ).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  deleteAccountIdentity: (accountId: number, identityId: number) =>
    request<{ ok: boolean }>(
      `/api/accounts/${accountId}/identities/${identityId}`,
      {
        method: 'DELETE',
      }
    ).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  listShares: (accountId?: number) => {
    const query =
      accountId && accountId > 0
        ? `?account_id=${encodeURIComponent(String(accountId))}`
        : '';
    return request<AccountShare[]>(`/api/shares${query}`);
  },

  createShare: (input: CreateAccountShareInput) =>
    request<CreateAccountShareResponse>('/api/shares', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  revokeShare: (id: number) =>
    request<{ ok: boolean }>(`/api/shares/${id}/revoke`, {
      method: 'POST',
    }),

  deleteShare: (id: number) =>
    request<{ ok: boolean }>(`/api/shares/${id}`, {
      method: 'DELETE',
    }),

  listSavedSearches: () => request<SavedSearch[]>('/api/saved-searches'),

  createSavedSearch: (input: SavedSearchInput) =>
    request<SavedSearch>('/api/saved-searches', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateSavedSearch: (id: number, input: SavedSearchInput) =>
    request<SavedSearch>(`/api/saved-searches/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  deleteSavedSearch: (id: number) =>
    request<{ ok: boolean }>(`/api/saved-searches/${id}`, {
      method: 'DELETE',
    }),

  reorderAccounts: (orderedIds: number[]) =>
    request<Account[]>('/api/accounts/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ordered_ids: orderedIds }),
    }).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  testAccount: (input: AccountInput & { account_id?: number }) =>
    request<TestConnectionResult>('/api/accounts/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  batchTestAccounts: (payload: { account_ids?: number[]; lines?: string }) =>
    request<BatchTestResponse>('/api/accounts/batch-test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  ephemeralPreview: (payload: { lines: string; per_account_limit?: number }) =>
    request<EphemeralPreviewResponse>('/api/ephemeral/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncAccount: (id: number) =>
    request<{ ok: boolean }>(`/api/accounts/${id}/sync`, { method: 'POST' }),

  activateAccountOTPBurst: (id: number, durationSec = 90) => {
    if (!IS_LITE_EDITION) {
      return Promise.reject(new Error('仅 MailLite OnlyIn 版本支持此接口'));
    }
    return request<{
      ok: boolean;
      account_id: number;
      duration_sec: number;
      activated: boolean;
    }>(`/api/accounts/${id}/otp-burst`, {
      method: 'POST',
      body: JSON.stringify({ duration_sec: durationSec }),
    });
  },

  syncAccountFull: (id: number) =>
    request<Account>(`/api/accounts/${id}/sync-full`, { method: 'POST' }),

  syncAll: () => request<{ ok: boolean }>('/api/accounts/sync-all', { method: 'POST' }),

  startOutlookOAuth: (input: StartOutlookOAuthInput) =>
    request<OutlookAuthFlowSnapshot>('/api/oauth/outlook/start', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getOutlookOAuthFlow: (flowId: string) =>
    request<OutlookAuthFlowSnapshot>(
      `/api/oauth/outlook/flow/${encodeURIComponent(flowId)}`
    ),

  completeOutlookOAuthCallback: (flowId: string, callbackUrlOrCode: string) =>
    request<OutlookAuthFlowSnapshot>(
      `/api/oauth/outlook/flow/${encodeURIComponent(flowId)}/callback`,
      {
        method: 'POST',
        body: JSON.stringify({ callback_url_or_code: callbackUrlOrCode }),
      }
    ),

  cancelOutlookOAuthFlow: (flowId: string) =>
    request<{ ok: boolean }>(
      `/api/oauth/outlook/flow/${encodeURIComponent(flowId)}/cancel`,
      {
        method: 'POST',
        body: '{}',
      }
    ),

  startGoogleOAuth: (input: StartGoogleOAuthInput) =>
    request<GoogleAuthFlowSnapshot>('/api/oauth/google/start', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getGoogleOAuthFlow: (flowId: string) =>
    request<GoogleAuthFlowSnapshot>(
      `/api/oauth/google/flows/${encodeURIComponent(flowId)}`
    ),

  completeGoogleOAuthCallback: (flowId: string, callbackUrlOrCode: string) =>
    request<GoogleAuthFlowSnapshot>(
      `/api/oauth/google/flows/${encodeURIComponent(flowId)}/callback`,
      {
        method: 'POST',
        body: JSON.stringify({ callback_url_or_code: callbackUrlOrCode }),
      }
    ),

  cancelGoogleOAuthFlow: (flowId: string) =>
    request<{ ok: boolean }>(
      `/api/oauth/google/flows/${encodeURIComponent(flowId)}/cancel`,
      {
        method: 'POST',
        body: '{}',
      }
    ),

  getSettings: () =>
    request<{
      settings: SystemSettings;
      bark_url_masked?: string;
      tg_bot_token_masked?: string;
      api_token_masked?: string;
      ntfy_token_masked?: string;
      webhook_secret_masked?: string;
      system_proxy: string;
      data_dir: string;
      lan_urls: string[];
      is_loopback: boolean;
      require_auth?: boolean;
      locked_auth_ips?: number;
      platform?: string;
    }>('/api/settings'),

  saveSettings: (settings: SystemSettings) =>
    request<{
      settings: SystemSettings;
      bark_url_masked?: string;
      tg_bot_token_masked?: string;
      api_token_masked?: string;
      ntfy_token_masked?: string;
      webhook_secret_masked?: string;
      require_auth?: boolean;
      locked_auth_ips?: number;
      lan_urls?: string[];
    }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  unlockAuth: () =>
    request<{ ok: boolean; cleared: number; locked_auth_ips: number }>(
      '/api/settings/unlock-auth',
      { method: 'POST' }
    ),

  manageAPIToken: (clear = false) =>
    request<{
      ok: boolean;
      token: string;
      api_token_masked: string;
    }>('/api/settings/api-token', {
      method: 'POST',
      body: JSON.stringify({ clear }),
    }),

  setupTOTP: () =>
    request<{ secret: string; otpauth_uri: string; qr_svg?: string }>(
      '/api/settings/totp/setup',
      { method: 'POST' }
    ),

  createPairing: (baseUrl: string, target: '/' | '/tg' = '/tg') =>
    request<{
      ticket: string;
      pair_url: string;
      claim_url: string;
      qr_svg: string;
      expires_in: number;
    }>('/api/settings/pairing', {
      method: 'POST',
      body: JSON.stringify({ base_url: baseUrl, target }),
    }),

  revokeSessions: () =>
    request<{ ok: boolean; session_epoch: number }>(
      '/api/settings/revoke-sessions',
      { method: 'POST' }
    ).then((res) => {
      clearWarmWorkbenchCache();
      return res;
    }),

  enableTOTP: (secret: string, code: string) =>
    request<{ ok: boolean; totp_enabled: boolean }>(
      '/api/settings/totp/enable',
      {
        method: 'POST',
        body: JSON.stringify({ secret, code }),
      }
    ),

  disableTOTP: () =>
    request<{ ok: boolean; totp_enabled: boolean }>(
      '/api/settings/totp/disable',
      { method: 'POST' }
    ),

  testTGBot: IS_LITE_EDITION
    ? (async () => {
        throw new Error('Lite edition');
      })
    : (payload: {
        tg_bot_token?: string;
        tg_chat_id?: string;
        public_url?: string;
      }) =>
        request<{ ok: boolean }>('/api/notify/test-tg', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),

  detectProxies: () =>
    request<{ candidates: ProxyCandidate[] }>('/api/proxy/detect'),

  testNotify: () =>
    request<{ ok: boolean }>('/api/notify/test', { method: 'POST', body: '{}' }),

  openNotifySettings: () =>
    request<{ ok: boolean }>('/api/notify/open-settings', {
      method: 'POST',
      body: '{}',
    }),

  testBark: IS_LITE_EDITION
    ? (async () => {
        throw new Error('Lite edition');
      })
    : (payload: {
        bark_url?: string;
        bark_auto_copy?: boolean;
        public_url?: string;
      }) =>
        request<{ ok: boolean }>('/api/notify/test-bark', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),

  testNtfy: (payload: {
    ntfy_url?: string;
    ntfy_token?: string;
    public_url?: string;
  }) =>
    request<{ ok: boolean }>('/api/notify/test-ntfy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testWebhook: (payload: {
    webhook_url?: string;
    webhook_secret?: string;
    public_url?: string;
  }) =>
    request<{ ok: boolean }>('/api/notify/test-webhook', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getServiceStatus: () => request<ServiceStatus>('/api/service/status'),

  toggleService: (enable: boolean) =>
    request<ServiceStatus>('/api/service/toggle', {
      method: 'POST',
      body: JSON.stringify({ enable }),
    }),

  getHealth: () =>
    request<{
      ok: boolean;
      service: string;
      edition: string;
      version: string;
    }>('/api/health'),

  getSystemVersion: () => request<SystemVersionInfo>('/api/system/version'),

  getSystemDiagnosticsLog: (query?: DiagnosticLogQuery) => {
    const q = new URLSearchParams();
    if (query?.mode) q.set('mode', query.mode);
    if (query?.events && query.events.length > 0) {
      const cleaned = query.events
        .map((id) => id.trim())
        .filter((id) => id.length > 0);
      if (cleaned.length > 0) q.set('events', cleaned.join(','));
    }
    if (query?.requestId && query.requestId.trim()) {
      q.set('request_id', query.requestId.trim());
    }
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return request<DiagnosticLogBundle>(`/api/system/diagnostics/log${suffix}`);
  },

  getUpdateConfig: (signal?: AbortSignal) =>
    request<UpdateConfigInfo>('/api/system/update/config', { signal, redirect: 'error' }),

  getUpdateProgress: () => request<UpdateProgressInfo>('/api/system/update/progress'),

  saveUpdateConfig: (payload: {
    source_id?: string;
    custom_sources?: UpdateSource[];
    auto_update?: boolean;
  }) =>
    request<UpdateConfigInfo>('/api/system/update/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  checkSystemUpdate: async (
    sourceId?: string,
    options?: {
      locale?: 'zh' | 'en';
      signal?: AbortSignal;
      runtime?: SystemVersionInfo;
    }
  ): Promise<ReleaseCheckInfo> => {
    return request<ReleaseCheckInfo>('/api/system/update/check', {
      signal: options?.signal,
      method: 'POST',
      body: JSON.stringify(sourceId ? { source_id: sourceId } : {}),
    });
  },

  stageSystemUpdate: (payload?: { source_id?: string }) =>
    request<{
      ok: boolean;
      staged: boolean;
      cancelled?: boolean;
      latest_version: string;
      staged_update?: StagedUpdateInfo | null;
    }>('/api/system/update/stage', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  applySystemUpdate: (payload?: { source_id?: string }) =>
    request<{
      ok: boolean;
      updated: boolean;
      cancelled?: boolean;
      latest_version: string;
      restarting: boolean;
      install_method?: InstallMethod;
    }>('/api/system/update/apply', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  cancelSystemUpdate: () =>
    request<{ ok: boolean; cancelled: boolean; phase?: string }>(
      '/api/system/update/cancel',
      { method: 'POST' }
    ),

  getOTPBotAudit: () =>
    request<{ ok: boolean; count: number; items: OTPAuditEntry[] }>(
      '/api/tg/otp-bot/audit'
    ),

  listAgentBots: () =>
    request<{ ok: boolean; count: number; items: AgentBot[] }>('/api/tg/bots'),

  createAgentBot: (input: AgentBotCreateInput) =>
    request<{ ok: boolean; bot: AgentBot; token: string }>('/api/tg/bots', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateAgentBot: (
    id: number,
    patch: { name?: string; allowed_targets?: string; enabled?: boolean }
  ) =>
    request<{ ok: boolean; bot: AgentBot }>(`/api/tg/bots/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  rotateAgentBot: (id: number) =>
    request<{ ok: boolean; bot: AgentBot; token: string }>(
      `/api/tg/bots/${id}/rotate`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  deleteAgentBot: (id: number) =>
    request<{ ok: boolean }>(`/api/tg/bots/${id}`, {
      method: 'DELETE',
    }),

  listAgentBotAudit: (botId = 0, limit = 25) =>
    request<{ ok: boolean; count: number; items: BotAuditLog[] }>(
      `/api/tg/bots/audit?bot_id=${botId}&limit=${limit}`
    ),

  interactOTPBot: (payload: {
    command?: string;
    callback_data?: string;
    card_id?: string;
    wizard_step?: string;
    wizard_draft?: Record<string, string>;
    account_id?: number;
    lang?: string;
    origin?: string;
  }) =>
    request<BotInteractResponse>('/api/tg/otp-bot/interact', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export interface AgentBot {
  id: number;
  name: string;
  username: string;
  token_masked: string;
  allowed_targets: string;
  enabled: boolean;
  last_offset: number;
  extract_count: number;
  last_used_at?: number;
  created_at: string;
  updated_at: string;
}

export interface AgentBotCreateInput {
  name: string;
  username?: string;
  allowed_targets?: string;
}

export interface BotAuditLog {
  id: number;
  bot_id: number;
  bot_username: string;
  action: string;
  client_ip: string;
  target_filter?: string;
  domain_filter?: string;
  matched_to?: string;
  platform?: string;
  message_id?: number;
  found: boolean;
  consumed: boolean;
  blocked: boolean;
  block_reason?: string;
  created_at: string;
}

export interface BotInlineButton {
  text: string;
  copy_text?: string;
  url?: string;
  callback_data?: string;
  danger?: boolean;
  accent?: boolean;
}

export interface BotCardKVRow {
  label: string;
  value: string;
  highlight?: '' | 'code' | 'emerald' | 'amber' | 'rose';
}

export interface BotInteractCard {
  id: string;
  title: string;
  badge?: string;
  body_lines?: string[];
  kv_rows?: BotCardKVRow[];
  code_block?: string;
  airlock_note?: string;
  edited_at?: string;
  keyboard?: BotInlineButton[][];
}

export interface BotInteractResponse {
  ok: boolean;
  mode: 'append' | 'edit';
  toast?: string;
  filter_patch?: 'all' | 'fresh' | 'unconsumed' | 'magic' | string;
  search_patch?: string;
  next_wizard?: string;
  wizard_hint?: string;
  wizard_draft?: Record<string, string>;
  card: BotInteractCard;
}

export interface OTPAuditEntry {
  time: string;
  client_ip: string;
  user_agent?: string;
  to_filter?: string;
  sender?: string;
  redacted: boolean;
  found: boolean;
  message_id?: number;
  matched_to?: string;
  has_otp: boolean;
  has_verify: boolean;
}

export type InstallMethod =
  | 'docker'
  | 'homebrew'
  | 'desktop'
  | 'readonly_binary'
  | 'standalone';

export interface SystemVersionInfo {
  current_version: string;
  edition: string;
  os: string;
  arch: string;
  install_method: InstallMethod;
  desktop_portable?: boolean;
  can_self_update: boolean;
  upgrade_command: string;
}

export interface UpdateSource {
  id: string;
  name: string;
  base_url: string;
  builtin?: boolean;
}

export interface StagedUpdateInfo {
  version: string;
  edition: string;
  install_method: InstallMethod;
  asset_name: string;
  asset_path?: string;
  sha256: string;
  source_id: string;
  checksum_source?: string;
  downloaded_at: string;
  ready: boolean;
}

export type UpdateProgressPhase =
  | 'idle'
  | 'checking'
  | 'checksum'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'applying'
  | 'restarting'
  | 'done'
  | 'error'
  | 'cancelled';

export interface UpdateProgressInfo {
  active: boolean;
  cancellable?: boolean;
  mode?: string;
  phase: UpdateProgressPhase;
  version?: string;
  asset_name?: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  speed_bytes_per_sec: number;
  eta_seconds: number;
  message?: string;
  error?: string;
  updated_at?: string;
}

export interface UpdateConfigInfo {
  runtime: SystemVersionInfo;
  source_id: string;
  sources: UpdateSource[];
  auto_update: boolean;
  can_auto_update: boolean;
  staged_update?: StagedUpdateInfo | null;
  progress?: UpdateProgressInfo;
}

export interface ReleaseItem {
  version: string;
  name: string;
  published_at: string;
  release_url: string;
  release_notes: string;
  asset_name?: string;
  asset_url?: string;
  asset_size?: number;
  checksums_url?: string;
  desktop_asset_name?: string;
  desktop_asset_url?: string;
  desktop_asset_size?: number;
  desktop_checksums_url?: string;
  direct_download_url?: string;
  is_current?: boolean;
  is_latest?: boolean;
}

export interface ReleaseCheckInfo extends SystemVersionInfo {
  source_id?: string;
  source_name?: string;
  checksum_source?: string;
  latest_version: string;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string;
  has_update: boolean;
  asset_name?: string;
  asset_url?: string;
  asset_size?: number;
  checksums_url?: string;
  desktop_asset_name?: string;
  desktop_asset_url?: string;
  desktop_asset_size?: number;
  desktop_checksums_url?: string;
  direct_download_url?: string;
  releases?: ReleaseItem[];
  staged_update?: StagedUpdateInfo | null;
}

export function applyAccountOrder(
  accounts: Account[],
  orderedIds: number[]
): Account[] {
  if (!orderedIds || orderedIds.length === 0 || accounts.length <= 1) {
    return accounts;
  }
  const byId = new Map<number, Account>();
  for (const acc of accounts) {
    byId.set(acc.id, acc);
  }
  const next: Account[] = [];
  const seen = new Set<number>();
  for (const id of orderedIds) {
    const hit = byId.get(id);
    if (hit && !seen.has(id)) {
      seen.add(id);
      next.push({ ...hit, sort_order: next.length + 1 });
    }
  }
  for (const acc of accounts) {
    if (!seen.has(acc.id)) {
      seen.add(acc.id);
      next.push({ ...acc, sort_order: next.length + 1 });
    }
  }
  return next;
}

import { formatRelativeTimeZh } from '../utils/time';

export function formatRelativeTime(iso: string): string {
  return formatRelativeTimeZh(iso);
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '未知大小';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function copyText(text: string): Promise<boolean> {
  if (isHostApp()) {
    const okHost = await copyHostClipboard(text);
    if (okHost) return true;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  }
}
