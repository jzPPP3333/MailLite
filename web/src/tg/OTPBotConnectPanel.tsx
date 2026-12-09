import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  type AgentBot,
  type BotAuditLog,
  type OTPAuditEntry,
} from '../api/client';
import { useI18n } from '../i18n';

interface OTPBotConnectPanelProps {
  refreshTick?: number;
  onBotsChanged?: () => void;
}

export const OTPBotConnectPanel: React.FC<OTPBotConnectPanelProps> = ({
  refreshTick = 0,
  onBotsChanged,
}) => {
  const { tr } = useI18n();
  const [bots, setBots] = useState<AgentBot[]>([]);
  const [botAudit, setBotAudit] = useState<BotAuditLog[]>([]);
  const [maskedToken, setMaskedToken] = useState('');
  const [freshToken, setFreshToken] = useState('');
  const [legacyAudit, setLegacyAudit] = useState<OTPAuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 内联新建子 Bot 表单状态
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newTargets, setNewTargets] = useState('*');
  const [createError, setCreateError] = useState('');
  const [justIssued, setJustIssued] = useState<{
    bot: AgentBot;
    token: string;
  } | null>(null);
  const [legacyExpanded, setLegacyExpanded] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [botsRes, botAuditRes, settings, audit] = await Promise.all([
        api.listAgentBots().catch(() => null),
        api.listAgentBotAudit(0, 15).catch(() => null),
        api.getSettings().catch(() => null),
        api.getOTPBotAudit().catch(() => null),
      ]);
      if (botsRes && Array.isArray(botsRes.items)) {
        const nextBots = botsRes.items;
        setBots(nextBots);
        setJustIssued((prev) => {
          if (!prev) return null;
          const matched = nextBots.find((item) => item.id === prev.bot.id);
          if (!matched || matched.token_masked !== prev.bot.token_masked) {
            return null;
          }
          return prev;
        });
      }
      if (botAuditRes && Array.isArray(botAuditRes.items)) {
        setBotAudit(botAuditRes.items);
      }
      if (settings) {
        setMaskedToken(settings.api_token_masked || '');
      }
      if (audit && Array.isArray(audit.items)) {
        setLegacyAudit(audit.items);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const handleCopy = async (text: string, key: string) => {
    if (!text) return;
    await copyText(text);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'http://127.0.0.1:18888';

  const handleCreateSubBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || mutating) return;
    setMutating(true);
    setCreateError('');
    try {
      const res = await api.createAgentBot({
        name: newName.trim(),
        username: newUsername.trim() || undefined,
        allowed_targets: newTargets.trim() || '*',
      });
      setJustIssued({ bot: res.bot, token: res.token });
      setNewName('');
      setNewUsername('');
      setNewTargets('*');
      setCreateOpen(false);
      await loadData();
      onBotsChanged?.();
    } catch (err) {
      setCreateError(
        err instanceof Error
          ? err.message
          : tr('创建子 Bot 失败', 'Failed to create sub-bot')
      );
    } finally {
      setMutating(false);
    }
  };

  const handleToggleBot = async (b: AgentBot) => {
    setMutating(true);
    try {
      await api.updateAgentBot(b.id, { enabled: !b.enabled });
      await loadData();
      onBotsChanged?.();
    } finally {
      setMutating(false);
    }
  };

  const handleRotateBot = async (b: AgentBot) => {
    setMutating(true);
    try {
      const res = await api.rotateAgentBot(b.id);
      setJustIssued({ bot: res.bot, token: res.token });
      await loadData();
      onBotsChanged?.();
    } finally {
      setMutating(false);
    }
  };

  const handleDeleteBot = async (b: AgentBot) => {
    setMutating(true);
    try {
      await api.deleteAgentBot(b.id);
      if (justIssued?.bot.id === b.id) {
        setJustIssued(null);
      }
      await loadData();
      onBotsChanged?.();
    } finally {
      setMutating(false);
    }
  };

  const handleGenerateLegacyToken = async () => {
    setMutating(true);
    try {
      const res = await api.manageAPIToken(false);
      setFreshToken(res.token || '');
      setMaskedToken(res.api_token_masked || '');
    } finally {
      setMutating(false);
    }
  };

  const handleRevokeLegacyToken = async () => {
    setMutating(true);
    try {
      await api.manageAPIToken(true);
      setFreshToken('');
      setMaskedToken('');
    } finally {
      setMutating(false);
    }
  };

  const buildBotCurl = (tok: string, targets: string) => {
    let toPart = '';
    if (targets && targets !== '*') {
      const first = targets.split(',')[0].trim().replace(/\*/g, 'reg01');
      if (first) toPart = `&to=${encodeURIComponent(first)}`;
    }
    return `curl -s -H "Authorization: Bearer ${tok}" "${origin}/api/bot/v1/otp/wait?fresh_only=1&consume=1&wait=25s${toPart}"`;
  };

  const legacyPlaceholder =
    freshToken ||
    (maskedToken
      ? tr('mht_你的只读令牌', 'mht_YOUR_READONLY_TOKEN')
      : tr('mht_请先生成令牌', 'mht_GENERATE_TOKEN_FIRST'));
  const legacyCurl = `curl -s -H "Authorization: Bearer ${legacyPlaceholder}" "${origin}/api/v1/otp/latest?redact=1&wait=25s"`;

  return (
    <div className="tg-otp-connect-panel space-y-3.5">
      {/* 1. 已签发零正文 Agent 子 Bot 列表与 + 新建 /newbot */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle">
            <Bot className="w-3.5 h-3.5 text-emerald-500" />
            <span>
              {tr('已签发 Agent 子 Bot', 'Issued Agent Sub-Bots')} ({bots.length})
            </span>
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCreateOpen((v) => !v)}
              className="px-2 py-0.5 rounded-full bg-tg-accent/12 hover:bg-tg-accent/22 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-tg-accent-soft text-[10.5px] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>{tr('新建 /newbot', 'New /newbot')}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              title={tr('刷新状态', 'Refresh')}
              className="p-1 rounded-md text-[#86868b] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* 内联快速创建子 Bot 表单 */}
        {createOpen && (
          <form
            onSubmit={handleCreateSubBot}
            className="rounded-xl bg-white dark:bg-tg-canvas border border-tg-accent/30 p-2.5 space-y-2 text-[11px]"
          >
            <div>
              <label className="block text-[10.5px] font-medium text-[#6e6e73] dark:text-tg-muted mb-0.5">
                {tr('子 Bot 名称（必填）', 'Sub-Bot Name (required)')}
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={tr(
                  '如：Claude Code 注册助手',
                  'e.g. Claude OTP Helper'
                )}
                className="w-full px-2 py-1.5 rounded-lg bg-[#f6f6f8] dark:bg-tg-panel border border-black/[0.07] dark:border-white/[0.09] text-[#1d1d1f] dark:text-tg-text outline-none focus:border-tg-accent"
              />
            </div>

            <div>
              <label className="block text-[10.5px] font-medium text-[#6e6e73] dark:text-tg-muted mb-0.5">
                {tr(
                  '用户名（可选，自动补 _bot）',
                  'Username (optional, ends with _bot)'
                )}
              </label>
              <input
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="claude_code_bot"
                className="w-full px-2 py-1.5 rounded-lg bg-[#f6f6f8] dark:bg-tg-panel border border-black/[0.07] dark:border-white/[0.09] font-mono text-[#1d1d1f] dark:text-tg-text outline-none focus:border-tg-accent"
              />
            </div>

            <div>
              <label className="block text-[10.5px] font-medium text-[#6e6e73] dark:text-tg-muted mb-0.5">
                {tr(
                  '允许接码邮箱白名单（* 为全部）',
                  'Allowed Email Whitelist (* for all)'
                )}
              </label>
              <input
                type="text"
                value={newTargets}
                onChange={(e) => setNewTargets(e.target.value)}
                placeholder="*@catchall.dev, dev@example.com"
                className="w-full px-2 py-1.5 rounded-lg bg-[#f6f6f8] dark:bg-tg-panel border border-black/[0.07] dark:border-white/[0.09] font-mono text-[#1d1d1f] dark:text-tg-text outline-none focus:border-tg-accent"
              />
            </div>

            {createError && (
              <div className="text-[10.5px] text-rose-500">{createError}</div>
            )}

            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-2.5 py-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.08] text-[#6e6e73] dark:text-tg-muted cursor-pointer"
              >
                {tr('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={mutating || !newName.trim()}
                className="px-2.5 py-1 rounded-lg bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-50 text-white font-semibold cursor-pointer"
              >
                {tr('签发零正文令牌', 'Create Sub-Bot')}
              </button>
            </div>
          </form>
        )}

        {/* 新签发或刚轮换的一次性明文令牌提示盒 */}
        {justIssued && (
          <div className="rounded-xl bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/35 p-2.5 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-emerald-800 dark:text-emerald-200 truncate">
                @{justIssued.bot.username} ·{' '}
                {tr('一次性明文令牌', 'One-time Token')}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy(justIssued.token, 'issued_tok')
                  }
                  className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {copiedKey === 'issued_tok' ? (
                    <Check className="w-2.5 h-2.5" />
                  ) : (
                    <Copy className="w-2.5 h-2.5" />
                  )}
                  <span>
                    {copiedKey === 'issued_tok'
                      ? tr('已复制', 'Copied')
                      : tr('复制 Token', 'Copy')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setJustIssued(null)}
                  title={tr('关闭一次性明文令牌提示', 'Dismiss one-time token')}
                  aria-label={tr('关闭一次性明文令牌提示', 'Dismiss one-time token')}
                  className="p-0.5 rounded text-emerald-800/70 hover:text-emerald-950 hover:bg-emerald-500/15 dark:text-emerald-200/70 dark:hover:text-emerald-100 dark:hover:bg-emerald-400/15 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <div className="font-mono text-[10px] break-all bg-white/80 dark:bg-tg-canvas px-2 py-1 rounded select-all text-[#1d1d1f] dark:text-tg-text">
              {justIssued.token}
            </div>
            <button
              type="button"
              onClick={() =>
                void handleCopy(
                  buildBotCurl(justIssued.token, justIssued.bot.allowed_targets),
                  'issued_curl'
                )
              }
              className="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
            >
              {copiedKey === 'issued_curl'
                ? tr(
                    '✓ 已复制零正文隔离舱 curl 命令',
                    '✓ Copied Zero-Content Airlock curl'
                  )
                : tr(
                    '复制零正文隔离舱 curl 接码命令',
                    'Copy Zero-Content Airlock curl command'
                  )}
            </button>
          </div>
        )}

        {/* 子 Bot 列表 */}
        {bots.length === 0 ? (
          <div className="rounded-xl bg-white dark:bg-tg-canvas border border-black/[0.06] dark:border-white/[0.07] px-3 py-3 text-[11px] text-[#6e6e73] dark:text-tg-muted leading-relaxed">
            {tr(
              '暂未签发独立子 Bot。点击右上角「+ 新建 /newbot」或在底部发送 /newbot，即可按邮箱白名单创建零正文接码令牌（mhb_*）。',
              'No sub-bots yet. Click "+ New /newbot" or send /newbot in chat to issue a whitelist-isolated zero-content mhb_* token.'
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            {bots.map((b) => (
              <div
                key={b.id}
                className="rounded-xl bg-white dark:bg-tg-canvas border border-black/[0.06] dark:border-white/[0.07] px-2.5 py-2 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        b.enabled ? 'bg-emerald-500' : 'bg-amber-400'
                      }`}
                    />
                    <span className="text-[11.5px] font-semibold text-[#1d1d1f] dark:text-tg-text truncate">
                      {b.name}
                    </span>
                  </div>
                  <span
                    className={`text-[10px] font-semibold shrink-0 ${
                      b.enabled
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {b.enabled ? tr('活跃', 'Active') : tr('已暂停', 'Paused')}
                  </span>
                </div>

                <div className="text-[10.5px] font-mono text-[#6e6e73] dark:text-tg-muted truncate">
                  @{b.username} · {b.allowed_targets}
                </div>

                <div className="flex items-center justify-between gap-1 pt-0.5 text-[10px] text-[#86868b] dark:text-tg-subtle">
                  <span className="tabular-nums">
                    {tr(
                      `${b.extract_count} 次提取 · offset=${b.last_offset}`,
                      `${b.extract_count} claims · offset=${b.last_offset}`
                    )}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={mutating}
                      onClick={() => void handleRotateBot(b)}
                      title={tr('轮换重置 Token', 'Rotate token')}
                      className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] dark:text-tg-muted cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={mutating}
                      onClick={() => void handleToggleBot(b)}
                      title={
                        b.enabled
                          ? tr('暂停子 Bot', 'Pause sub-bot')
                          : tr('恢复启用', 'Resume sub-bot')
                      }
                      className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] dark:text-tg-muted cursor-pointer"
                    >
                      {b.enabled ? (
                        <Pause className="w-3 h-3" />
                      ) : (
                        <Play className="w-3 h-3 text-emerald-500" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={mutating}
                      onClick={() => void handleDeleteBot(b)}
                      title={tr('吊销并删除子 Bot', 'Delete sub-bot')}
                      className="p-1 rounded hover:bg-rose-500/12 text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. 零正文隔离舱实时提取与越权拦截审计 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle px-0.5">
          <span className="inline-flex items-center gap-1">
            <Activity className="w-3 h-3" />
            <span>
              {tr('零正文隔离舱 · 最近提取审计', 'Zero-Content Airlock Audit')}
            </span>
          </span>
          <span className="tabular-nums">
            {botAudit.length + legacyAudit.length}
          </span>
        </div>

        {botAudit.length === 0 && legacyAudit.length === 0 ? (
          <div className="rounded-xl bg-white dark:bg-tg-canvas border border-black/[0.06] dark:border-white/[0.07] px-3 py-3 text-center text-[11px] text-[#8e8e93] dark:text-tg-faint">
            {tr('暂无外部接码调用记录', 'No external OTP requests yet')}
          </div>
        ) : (
          <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
            {botAudit.map((item) => (
              <div
                key={`ba-${item.id}`}
                className={`rounded-xl px-2.5 py-1.5 text-[10.5px] space-y-0.5 border ${
                  item.blocked
                    ? 'bg-rose-500/8 dark:bg-rose-500/14 border-rose-500/30'
                    : 'bg-white dark:bg-tg-canvas border-black/[0.06] dark:border-white/[0.07]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-mono font-semibold truncate ${
                      item.blocked
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-tg-accent-ink dark:text-tg-accent-soft'
                    }`}
                  >
                    @{item.bot_username}
                  </span>
                  <span className="text-[10px] text-[#8e8e93] dark:text-tg-subtle tabular-nums shrink-0">
                    {new Date(item.created_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>
                <div
                  className={`leading-snug break-words ${
                    item.blocked
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-[#6e6e73] dark:text-tg-muted'
                  }`}
                >
                  {item.blocked ? (
                    <span className="inline-flex items-center gap-1">
                      <ShieldAlert className="w-3 h-3 shrink-0" />
                      <span>{item.block_reason}</span>
                    </span>
                  ) : item.found ? (
                    <span>
                      {item.consumed
                        ? tr('消费加锁 ', 'Claimed ')
                        : `${item.action} `}
                      <strong className="text-[#1d1d1f] dark:text-tg-text">
                        {item.platform || 'OTP'}
                      </strong>
                      {item.matched_to ? ` → ${item.matched_to}` : ''}
                    </span>
                  ) : (
                    <span>
                      {item.action} · {tr('未命中新码', 'No match')}
                    </span>
                  )}
                </div>
              </div>
            ))}

            {legacyAudit.slice(0, 6).map((item, idx) => (
              <div
                key={`la-${item.time}-${idx}`}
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
                      ? tr('全局令牌命中', 'Global Token Match')
                      : tr('全局令牌未命中', 'Global Token Miss')}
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
                  {` · ${item.client_ip}`}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. 折叠兼容区块：全局只读 mht_* 令牌 */}
      <div className="rounded-xl bg-emerald-500/6 dark:bg-emerald-500/10 border border-emerald-500/20 p-2.5 space-y-2">
        <button
          type="button"
          onClick={() => setLegacyExpanded((v) => !v)}
          className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span>
              {tr('全局只读接码令牌 (mht_*)', 'Global Read-Only Token (mht_*)')}
            </span>
          </span>
          {legacyExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-emerald-700/70 dark:text-emerald-300/70" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-emerald-700/70 dark:text-emerald-300/70" />
          )}
        </button>

        {legacyExpanded && (
          <div className="space-y-2 pt-1">
            <p className="text-[10.5px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
              {tr(
                '严守「默认不让 AI 读信」红线：使用 ?redact=1 仅返回验证码与链接；官方版不内置 AI 读信 CLI。多任务建议使用上方子 Bot (mhb_*) 按白名单隔离。',
                'Zero-body privacy guard: append ?redact=1 to expose only OTP & links. Prefer scoped mhb_* sub-bots above for multi-agent isolation.'
              )}
            </p>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono text-[#1d1d1f] dark:text-tg-text truncate">
                <KeyRound className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate select-text">
                  {freshToken ||
                    maskedToken ||
                    tr('尚未启用全局令牌', 'No global token')}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {freshToken && (
                  <button
                    type="button"
                    onClick={() => void handleCopy(freshToken, 'tok')}
                    className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-medium cursor-pointer"
                  >
                    {copiedKey === 'tok'
                      ? tr('已复制', 'Copied')
                      : tr('复制', 'Copy')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => void handleGenerateLegacyToken()}
                  className="px-2 py-0.5 rounded bg-white dark:bg-tg-canvas border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium cursor-pointer"
                >
                  {maskedToken
                    ? tr('轮换', 'Rotate')
                    : tr('生成', 'Generate')}
                </button>
                {maskedToken && (
                  <button
                    type="button"
                    disabled={mutating}
                    onClick={() => void handleRevokeLegacyToken()}
                    title={tr('吊销全局令牌', 'Revoke')}
                    className="p-1 rounded text-rose-500 hover:bg-rose-500/12 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-lg bg-[#1c1c1e] dark:bg-tg-canvas-deep text-slate-100 p-2 font-mono text-[10px] leading-relaxed break-all select-text relative">
              <div className="pr-12">{legacyCurl}</div>
              <button
                type="button"
                onClick={() => void handleCopy(legacyCurl, 'curl')}
                className="absolute right-1.5 top-1.5 px-1.5 py-0.5 rounded bg-white/12 hover:bg-white/20 text-[10px] text-white cursor-pointer"
              >
                {copiedKey === 'curl'
                  ? tr('已复制', 'Copied')
                  : tr('复制', 'Copy')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
