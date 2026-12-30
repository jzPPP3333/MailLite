import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Laptop,
  Power,
  RefreshCw,
  Server,
  ShieldAlert,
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
import {
  SETTINGS_BTN_SECONDARY_CLS,
  SETTINGS_INPUT_CLS,
  SettingsBadge,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
  SettingsToggle,
} from './settings/SettingsUI';

export interface DesktopSettingsCardProps {
  /** 控制显示桌面基础项、远程连接模式或全部 */
  section?: 'general' | 'connection' | 'all';
  highlightedAnchor?: string;
}

export const DesktopSettingsCard: React.FC<DesktopSettingsCardProps> = ({
  section = 'all',
  highlightedAnchor,
}) => {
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

  const showGeneral = section === 'general' || section === 'all';
  const showConnection = section === 'connection' || section === 'all';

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
        showMsg(
          'err',
          res.error || tr('迁移数据目录失败', 'Failed to migrate data directory')
        );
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
        showMsg(
          'err',
          res.error || tr('切换服务器模式失败', 'Failed to switch connection mode')
        );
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
            '已停用旧版后台服务并由桌面客户端单进程接管，可按需开启桌面开机自启',
            'Legacy service unloaded and taken over by Desktop App.'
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
      ? tr(`附着本机 :${host.port || 18888}`, `Attached :${host.port || 18888}`)
      : tr(`本地内核 :${host.port || 18888}`, `Local Kernel :${host.port || 18888}`);

  const closeOptions: Array<{
    key: HostCloseAction;
    title: string;
    desc: string;
  }> = [
    {
      key: 'hide',
      title: tr('隐藏至托盘', 'Hide to Tray'),
      desc: tr('保留界面，点击托盘秒开', 'Instant resume from tray'),
    },
    {
      key: 'destroy_webview',
      title: tr('省内存挂机', 'Low-Memory Standby'),
      desc: tr('仅留 Go 内核 (~30-50MB)', 'Go engine only (~30-50MB)'),
    },
    {
      key: 'quit',
      title: tr('直接退出', 'Quit App'),
      desc: tr('停止收信与托盘常驻', 'Stop sync and exit'),
    },
  ];

  const feedbackBanner = feedback ? (
    <div
      className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11px] border ${
        feedback.type === 'ok'
          ? 'bg-emerald-50/80 text-emerald-700 dark:bg-emerald-950/35 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/50'
          : 'bg-rose-50/80 text-rose-700 dark:bg-rose-950/35 dark:text-rose-300 border-rose-200/80 dark:border-rose-800/50'
      }`}
    >
      {feedback.type === 'ok' ? (
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
      ) : (
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      )}
      <span>{feedback.text}</span>
    </div>
  ) : null;

  return (
    <div className="space-y-5">
      {showGeneral && (
        <SettingsGroup
          id="settings-general-desktop"
          highlighted={highlightedAnchor === 'settings-general-desktop'}
          title={tr('桌面客户端', 'Desktop App')}
          action={
            <div className="flex items-center gap-1.5">
              <SettingsBadge tone="accent">{modeBadge}</SettingsBadge>
              {host.portable && (
                <SettingsBadge tone="success">
                  {tr('便携模式', 'Portable')}
                </SettingsBadge>
              )}
            </div>
          }
          footer={feedbackBanner}
        >
          {(host.attached_notice || host.cli_autostart_warn) && (
            <div className="px-3.5 py-2.5 space-y-2">
              {host.attached_notice && (
                <div className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                  <ShieldAlert className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0 mt-0.5" />
                  <span>{host.attached_notice}</span>
                </div>
              )}

              {host.cli_autostart_warn && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2 rounded-lg bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-700/40 text-[11px] text-amber-900 dark:text-amber-200">
                  <div className="flex items-start gap-2 leading-relaxed">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {tr(
                        '检测到旧版命令行自启服务，桌面端已自动附着复用；可一键停用旧服务改由桌面端托管。',
                        'Legacy CLI LaunchAgent detected and attached. Take over to let the desktop app own startup.'
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={takingOver || saving}
                    onClick={() => void handleTakeoverCLIService()}
                    className="shrink-0 inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium cursor-pointer disabled:opacity-50 transition-colors"
                  >
                    {takingOver && <RefreshCw className="w-3 h-3 animate-spin" />}
                    <span>{tr('一键接管', 'Take Over')}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <SettingsRow
            icon={<Laptop className="w-4 h-4" />}
            title={tr('关闭主窗口时', 'When closing main window')}
            description={tr(
              '选择关闭按钮触发的托盘常驻、省内存或退出行为',
              'Choose tray standby, low-memory mode or full exit'
            )}
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {closeOptions.map((item) => {
                const active = (host.close_action || 'hide') === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={saving}
                    onClick={() => void handleCloseAction(item.key)}
                    className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-tg-elevated border-tg-accent/70 ring-1 ring-tg-accent/25 dark:border-tg-accent-soft/70'
                        : 'bg-white/60 dark:bg-tg-panel/50 border-slate-200/80 dark:border-tg-border-strong hover:border-slate-300 dark:hover:border-white/20'
                    }`}
                  >
                    <div className="text-[12px] font-medium text-slate-900 dark:text-tg-text">
                      {item.title}
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-tg-muted mt-0.5">
                      {item.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </SettingsRow>

          {host.autostart_support && (
            <SettingsRow
              icon={<Power className="w-4 h-4" />}
              title={tr('开机自动启动', 'Launch at Login')}
              description={tr(
                '登录系统后自动在后台监听新邮件与验证码',
                'Automatically listen for new mail and OTP codes after login'
              )}
              control={
                <SettingsToggle
                  checked={Boolean(host.autostart)}
                  disabled={saving}
                  ariaLabel={tr('开机自动启动', 'Launch at Login')}
                  onChange={() => void handleToggleAutostart()}
                />
              }
            />
          )}

          <SettingsRow
            icon={<HardDrive className="w-4 h-4" />}
            title={tr('本地数据与缓存目录', 'Data & Cache Directory')}
            description={
              <span className="font-mono break-all select-text">
                {host.data_dir || '~/.mailbox-hub'}
              </span>
            }
            control={
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void openHostDataDir()}
                  className={SETTINGS_BTN_SECONDARY_CLS}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{tr('打开', 'Open')}</span>
                </button>
                {!host.portable && (
                  <button
                    type="button"
                    disabled={migrating}
                    onClick={() => void handleMigrateDir()}
                    className={SETTINGS_BTN_SECONDARY_CLS}
                  >
                    {migrating && <RefreshCw className="w-3 h-3 animate-spin" />}
                    <span>{tr('迁移...', 'Move...')}</span>
                  </button>
                )}
              </div>
            }
          />
        </SettingsGroup>
      )}

      {showConnection && (
        <SettingsGroup
          id="settings-network-remote"
          highlighted={highlightedAnchor === 'settings-network-remote'}
          title={tr('桌面端连接模式', 'Desktop Connection Mode')}
          footer={!showGeneral ? feedbackBanner : undefined}
        >
          <SettingsRow
            icon={<Server className="w-4 h-4" />}
            title={tr('服务端运行方式', 'Server Backend Mode')}
            description={tr(
              '默认使用本机内置内核，也可直连自托管 NAS / Docker 实现多端同步',
              'Use embedded local kernel or connect to a remote NAS / Docker host'
            )}
            control={
              <SettingsSegmented
                value={connMode}
                onChange={setConnMode}
                options={[
                  { value: 'local', label: tr('本机内核', 'Local') },
                  { value: 'remote', label: tr('远程服务器', 'Remote') },
                ]}
              />
            }
          >
            {connMode === 'remote' && (
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={remoteURL}
                  onChange={(e) => setRemoteURL(e.target.value)}
                  placeholder="https://mail.your-nas.com"
                  className={`${SETTINGS_INPUT_CLS} flex-1 font-mono`}
                />
                <button
                  type="button"
                  disabled={saving || !remoteURL.trim()}
                  onClick={() => void handleApplyConnection()}
                  className="px-3 py-1.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-50 shrink-0 mh-pressable"
                >
                  {tr('连接', 'Connect')}
                </button>
              </div>
            )}

            {connMode === 'local' && host.mode === 'remote' && (
              <div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleApplyConnection()}
                  className="px-3 py-1.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-50 mh-pressable"
                >
                  {tr('切回本机内置内核', 'Switch Back to Local Kernel')}
                </button>
              </div>
            )}
          </SettingsRow>
        </SettingsGroup>
      )}
    </div>
  );
};
