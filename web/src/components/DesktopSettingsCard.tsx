import React, { useEffect, useState } from 'react';
import {
  FolderOpen,
  HardDrive,
  Laptop,
  Power,
  RefreshCw,
  Server,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  getCachedHostState,
  openHostDataDir,
  pickAndMigrateDataDir,
  refreshHostState,
  subscribeHostState,
  switchHostConnectionMode,
  takeoverHostCLIService,
  updateHostPrefs,
  type HostCloseAction,
  type HostState,
} from '../platform/bridge';

export const DesktopSettingsCard: React.FC = () => {
  const { tr } = useI18n();
  const [host, setHost] = useState<HostState>(() => getCachedHostState());
  const [saving, setSaving] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  const [connMode, setConnMode] = useState<'local' | 'remote'>(
    host.mode === 'remote' ? 'remote' : 'local'
  );
  const [remoteURL, setRemoteURL] = useState(host.remote_url || '');
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  useEffect(() => {
    const unsub = subscribeHostState((st) => {
      setHost(st);
      setConnMode(st.mode === 'remote' ? 'remote' : 'local');
      if (st.remote_url) setRemoteURL(st.remote_url);
    });
    void refreshHostState();
    return unsub;
  }, []);

  if (!host.is_host) return null;

  const showMsg = (type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    window.setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const handleCloseAction = async (action: HostCloseAction) => {
    setSaving(true);
    try {
      const next = await updateHostPrefs({ close_action: action });
      if (next) {
        showMsg('ok', tr('已保存关闭窗口行为', 'Window close behavior saved'));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAutostart = async () => {
    setSaving(true);
    try {
      const next = await updateHostPrefs({ autostart: !host.autostart });
      if (next) {
        showMsg(
          'ok',
          next.autostart
            ? tr('已启用开机自动启动', 'Launch at login enabled')
            : tr('已关闭开机自动启动', 'Launch at login disabled')
        );
      } else {
        showMsg('err', tr('修改开机自启失败', 'Failed to update launch at login'));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleMigrateDir = async () => {
    setMigrating(true);
    setFeedback(null);
    try {
      const res = await pickAndMigrateDataDir();
      if (!res.ok) {
        showMsg('err', res.error || tr('迁移数据目录失败', 'Failed to migrate data directory'));
      } else if (!res.cancelled) {
        showMsg(
          'ok',
          tr(
            '数据已安全复制至新目录并完成切换（旧目录文件已保留作兜底备份）',
            'Data copied to new directory and switched (original folder kept as backup)'
          )
        );
      }
    } finally {
      setMigrating(false);
    }
  };

  const handleApplyConnection = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await switchHostConnectionMode({
        mode: connMode,
        remote_url: connMode === 'remote' ? remoteURL.trim() : undefined,
      });
      if (!res.ok) {
        showMsg('err', res.error || tr('切换服务器模式失败', 'Failed to switch connection mode'));
      } else {
        showMsg(
          'ok',
          connMode === 'remote'
            ? tr('已切换至远程服务器模式，正在刷新界面...', 'Switched to remote server mode...')
            : tr('已切换至本机内置内核模式', 'Switched to local kernel mode')
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTakeoverCLIService = async () => {
    setTakingOver(true);
    setFeedback(null);
    try {
      const res = await takeoverHostCLIService();
      if (!res.ok) {
        showMsg(
          'err',
          res.error ||
            tr(
              '停用并接管旧后台服务失败',
              'Failed to stop and take over legacy background service'
            )
        );
      } else {
        showMsg(
          'ok',
          tr(
            '已停用旧版后台服务并由桌面客户端单进程接管，可按需开启下方桌面开机自启',
            'Legacy service unloaded and taken over by Desktop App. You can now enable Launch at Login below.'
          )
        );
      }
    } finally {
      setTakingOver(false);
    }
  };

  const modeBadge =
    host.mode === 'remote'
      ? tr('远程服务器', 'Remote Server')
      : host.mode === 'attach'
      ? tr(`附着本机服务 :${host.port || 18888}`, `Attached :${host.port || 18888}`)
      : tr(`本地单进程 :${host.port || 18888}`, `Local Kernel :${host.port || 18888}`);

  return (
    <div className="rounded-2xl border border-blue-200/80 dark:border-blue-500/25 bg-blue-50/45 dark:bg-blue-950/20 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Laptop className="w-4 h-4" />
          </span>
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {tr('桌面客户端设置', 'Desktop App Preferences')}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {tr(
                '系统托盘常驻、省内存模式、自定义数据目录与多端服务器连接',
                'Tray behavior, low-memory standby, data directory & remote sync'
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300 tabular-nums">
            {modeBadge}
          </span>
          {host.portable && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
              {tr('绿色便携模式', 'Portable')}
            </span>
          )}
        </div>
      </div>

      {host.attached_notice && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-white/80 dark:bg-tg-canvas/80 border border-blue-200/70 dark:border-blue-500/20 text-[11px] text-slate-600 dark:text-slate-300">
          <ShieldAlert className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
          <span>{host.attached_notice}</span>
        </div>
      )}

      {host.cli_autostart_warn && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-700/40 text-[11px] text-amber-900 dark:text-amber-200">
          <div className="flex items-start gap-2 leading-relaxed">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <span>
              {tr(
                '检测到本机仍安装了旧版命令行 LaunchAgent 自启服务，桌面端已自动附着复用它；点击右侧按钮即可一键停用旧服务并改由桌面端直接托管。',
                'Legacy CLI LaunchAgent detected and safely attached. Click Take Over Now to unload the legacy agent and let the desktop app own startup.'
              )}
            </span>
          </div>
          <button
            type="button"
            disabled={takingOver || saving}
            onClick={() => void handleTakeoverCLIService()}
            className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium cursor-pointer disabled:opacity-50 transition-colors"
          >
            {takingOver && <RefreshCw className="w-3 h-3 animate-spin" />}
            <span>{tr('一键停用并由桌面端接管', 'Take Over Now')}</span>
          </button>
        </div>
      )}

      {/* 关闭窗口策略 */}
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
          {tr('点击窗口关闭按钮时', 'When closing main window')}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {(
            [
              {
                key: 'hide',
                title: tr('隐藏至托盘（秒开）', 'Hide to Tray'),
                desc: tr('保留界面状态，点击托盘瞬间呼出', 'Instant resume from tray'),
              },
              {
                key: 'destroy_webview',
                title: tr('销毁界面省内存挂机', 'Free WebView Memory'),
                desc: tr('仅留 Go 邮箱内核常驻 (~30-50MB)', 'Keep Go engine only (~30-50MB)'),
              },
              {
                key: 'quit',
                title: tr('直接退出应用', 'Quit MailLite'),
                desc: tr('停止收信与托盘常驻', 'Stop sync and exit completely'),
              },
            ] as const
          ).map((item) => {
            const active = (host.close_action || 'hide') === item.key;
            return (
              <button
                key={item.key}
                type="button"
                disabled={saving}
                onClick={() => void handleCloseAction(item.key)}
                className={`text-left px-3 py-2 rounded-xl border transition-colors cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-tg-canvas border-blue-500 ring-1 ring-blue-500/30'
                    : 'bg-white/60 dark:bg-tg-canvas/50 border-slate-200/80 dark:border-tg-border-strong hover:border-slate-300 dark:hover:border-white/25'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {item.title}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {item.desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 开机自启 */}
      {host.autostart_support && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 min-w-0">
            <Power className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                {tr('开机自动启动（跨平台）', 'Launch at Login')}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {tr(
                  '登录系统后自动在后台监听新邮件与验证码',
                  'Automatically listen for new mail and OTP codes after login'
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleToggleAutostart()}
            className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer ${
              host.autostart ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${
                host.autostart ? 'translate-x-4.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      )}

      {/* 自定义数据目录 / 便携目录 */}
      <div className="space-y-2 pt-2 border-t border-blue-200/60 dark:border-blue-500/20">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-200">
            <HardDrive className="w-3.5 h-3.5 text-slate-500" />
            <span>{tr('本地数据与缓存目录', 'Data & Cache Directory')}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void openHostDataDir()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-tg-canvas border border-slate-200 dark:border-tg-border-strong text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              <span>{tr('打开目录', 'Open Folder')}</span>
            </button>
            {!host.portable && (
              <button
                type="button"
                disabled={migrating}
                onClick={() => void handleMigrateDir()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-60"
              >
                {migrating && <RefreshCw className="w-3 h-3 animate-spin" />}
                <span>{tr('更改并迁移...', 'Move Data...')}</span>
              </button>
            )}
          </div>
        </div>
        <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-tg-canvas/80 border border-slate-200/70 dark:border-tg-border font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all select-text">
          {host.data_dir || '~/.mailbox-hub'}
        </div>
      </div>

      {/* 本地 / 远程服务器切换 */}
      <div className="space-y-2 pt-2 border-t border-blue-200/60 dark:border-blue-500/20">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-200">
            <Server className="w-3.5 h-3.5 text-slate-500" />
            <span>{tr('连接模式（支持直连 NAS / Docker 多端同步）', 'Connection Mode (Local / Remote NAS)')}</span>
          </div>
          <div className="inline-flex rounded-lg bg-white dark:bg-tg-canvas p-0.5 border border-slate-200 dark:border-tg-border-strong">
            <button
              type="button"
              onClick={() => setConnMode('local')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                connMode === 'local'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {tr('本机内核', 'Local')}
            </button>
            <button
              type="button"
              onClick={() => setConnMode('remote')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                connMode === 'remote'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {tr('远程服务器', 'Remote')}
            </button>
          </div>
        </div>

        {connMode === 'remote' && (
          <div className="flex items-center gap-2">
            <input
              type="url"
              value={remoteURL}
              onChange={(e) => setRemoteURL(e.target.value)}
              placeholder="https://mail.your-nas.com"
              className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-xs text-slate-900 dark:text-tg-text outline-none focus:border-blue-500"
            />
            <button
              type="button"
              disabled={saving || !remoteURL.trim()}
              onClick={() => void handleApplyConnection()}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50 shrink-0"
            >
              {tr('应用连接', 'Connect')}
            </button>
          </div>
        )}

        {connMode === 'local' && host.mode === 'remote' && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleApplyConnection()}
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {tr('切回本机内置内核', 'Switch Back to Local Kernel')}
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700/40'
              : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-700/40'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  );
};
