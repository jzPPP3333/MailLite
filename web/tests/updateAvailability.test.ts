import assert from 'node:assert/strict';
import {
  clampUpdateProgressPercent,
  deriveUpdateAvailability,
  deriveUpdateAvailabilityFromCache,
  deriveUpdateAvailabilityFromCheck,
  formatEtaDuration,
  formatTransferSpeed,
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
  isCancellableUpdatePhase,
  isComparableReleaseVersion,
  normalizeUpdateAvailabilityCache,
  resolveUpdateProgressPhaseLabel,
  resolveUpdateStageCapsule,
  resolveUpdateStageShortLabel,
  shouldRunBackgroundUpdateCheck,
  shouldUseFocusedUpgradeView,
  UPDATE_CHECK_TTL_MS,
  UPDATE_ERROR_COOLDOWN_MS,
  UPDATE_PROGRESS_EVENT,
} from '../src/utils/updateAvailability.ts';
import { OFFICIAL_RELEASES_URL } from '../src/utils/updateRelease.ts';

const trZh = (zh: string, _en: string) => zh;
const trEn = (_zh: string, en: string) => en;

// 1. 语义化版本校验与发现新版本判定
{
  assert.equal(isComparableReleaseVersion('v1.3.5'), true);
  assert.equal(isComparableReleaseVersion('1.3.6-beta.1'), true);
  assert.equal(isComparableReleaseVersion('dev'), false);
  assert.equal(isComparableReleaseVersion(''), false);

  const hasNew = deriveUpdateAvailability({
    currentVersion: 'v1.3.5',
    edition: 'full',
    latestVersion: 'v1.3.6',
    releaseUrl: 'https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.6',
    checkedAt: 1000,
  });
  assert.equal(hasNew.hasUpdate, true);
  assert.equal(hasNew.latestVersion, 'v1.3.6');
  assert.equal(hasNew.stagedReady, false);

  const upToDate = deriveUpdateAvailability({
    currentVersion: 'v1.3.6',
    edition: 'full',
    latestVersion: 'v1.3.6',
    checkedAt: 2000,
  });
  assert.equal(upToDate.hasUpdate, false);

  // 升级后当前版本高于缓存旧版本时，自动清零提醒
  const upgraded = deriveUpdateAvailability({
    currentVersion: 'v1.4.0',
    edition: 'full',
    latestVersion: 'v1.3.6',
    checkedAt: 2000,
  });
  assert.equal(upgraded.hasUpdate, false);

  // dev 非语义化版本不误触发更新蓝点
  const devBuild = deriveUpdateAvailability({
    currentVersion: 'dev',
    edition: 'full',
    latestVersion: 'v1.3.6',
  });
  assert.equal(devBuild.hasUpdate, false);
}

// 2. staged_update 预下载就绪判定与 edition 隔离校验
{
  const stagedReady = deriveUpdateAvailability({
    currentVersion: 'v1.3.5',
    edition: 'full',
    latestVersion: 'v1.3.5',
    stagedUpdate: {
      version: 'v1.3.7',
      edition: 'full',
      install_method: 'desktop',
      asset_name: 'MailLite-Full-v1.3.7-macos-arm64.dmg',
      sha256: 'abc',
      source_id: 'github',
      downloaded_at: '2026-12-09T04:00:00Z',
      ready: true,
    },
  });
  assert.equal(stagedReady.hasUpdate, true);
  assert.equal(stagedReady.stagedReady, true);
  assert.equal(stagedReady.stagedVersion, 'v1.3.7');
  assert.equal(stagedReady.latestVersion, 'v1.3.7');

  // edition 不匹配时忽略预下载包，避免 Lite/Full 跨版误提醒
  const crossEdition = deriveUpdateAvailability({
    currentVersion: 'v1.3.5',
    edition: 'lite',
    latestVersion: 'v1.3.5',
    stagedUpdate: {
      version: 'v1.3.7',
      edition: 'full',
      install_method: 'desktop',
      asset_name: 'MailLite-Full-v1.3.7-macos-arm64.dmg',
      sha256: 'abc',
      source_id: 'github',
      downloaded_at: '2026-12-09T04:00:00Z',
      ready: true,
    },
  });
  assert.equal(crossEdition.hasUpdate, false);
  assert.equal(crossEdition.stagedReady, false);

  // 已升级至 staged 版本后自动熄灭蓝点
  const alreadyInstalled = deriveUpdateAvailability({
    currentVersion: 'v1.3.7',
    edition: 'full',
    stagedUpdate: {
      version: 'v1.3.7',
      edition: 'full',
      install_method: 'desktop',
      asset_name: 'MailLite-Full-v1.3.7-macos-arm64.dmg',
      sha256: 'abc',
      source_id: 'github',
      downloaded_at: '2026-12-09T04:00:00Z',
      ready: true,
    },
  });
  assert.equal(alreadyInstalled.hasUpdate, false);
  assert.equal(alreadyInstalled.stagedReady, false);
}

// 3. 缓存归一化、失效与节流冷却策略
{
  const now = 1_700_000_000_000;
  const freshCache = normalizeUpdateAvailabilityCache({
    currentVersion: 'v1.3.5',
    edition: 'full',
    latestVersion: 'v1.3.6',
    releaseUrl: 'javascript:alert(1)',
    checkedAt: now - 60_000,
  });
  assert.ok(freshCache);
  assert.equal(freshCache.releaseUrl, OFFICIAL_RELEASES_URL);
  // 重新开启检查时，旧缓存中的第三方链接也不得成为更新入口。
  const legacy = normalizeUpdateAvailabilityCache({
    ...freshCache,
    edition: 'lite',
    releaseUrl: 'https://mirror.example/releases/latest',
  });
  assert.equal(legacy?.releaseUrl, OFFICIAL_RELEASES_URL);

  // 1 小时内同版本同 edition 不重复请求
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      cache: freshCache,
      currentVersion: 'v1.3.5',
      edition: 'full',
      now,
    }),
    false
  );

  // 超过 1 小时触发后台静默复查
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      cache: freshCache,
      currentVersion: 'v1.3.5',
      edition: 'full',
      now: now + UPDATE_CHECK_TTL_MS,
    }),
    true
  );

  // 本地已升级到新版本，立即失效缓存触发重查，并先将缓存派生态清零
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      cache: freshCache,
      currentVersion: 'v1.3.6',
      edition: 'full',
      now,
    }),
    true
  );
  const afterUpgradeSnap = deriveUpdateAvailabilityFromCache(freshCache, {
    current_version: 'v1.3.6',
    edition: 'full',
  });
  assert.equal(afterUpgradeSnap.hasUpdate, false);

  // 失败冷却期内（5 分钟）不反复重试
  const erroredCache = normalizeUpdateAvailabilityCache({
    currentVersion: 'v1.3.5',
    edition: 'full',
    latestVersion: '',
    checkedAt: 0,
    lastErrorAt: now - 60 * 1000,
  });
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      cache: erroredCache,
      currentVersion: 'v1.3.5',
      edition: 'full',
      now,
    }),
    false
  );
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      cache: erroredCache,
      currentVersion: 'v1.3.5',
      edition: 'full',
      now: now + UPDATE_ERROR_COOLDOWN_MS,
    }),
    true
  );
}

// 4. 从完整检查结果派生 & 中英文提示文案
{
  const snap = deriveUpdateAvailabilityFromCheck(
    {
      current_version: 'v1.3.5',
      edition: 'lite',
      os: 'darwin',
      arch: 'arm64',
      install_method: 'desktop',
      can_self_update: false,
      upgrade_command: '',
      latest_version: 'v1.3.6',
      release_name: 'v1.3.6',
      release_notes: '',
      release_url: 'https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.6',
      published_at: '2026-12-09T04:00:00Z',
      has_update: true,
    },
    9999
  );
  assert.equal(snap.hasUpdate, true);
  assert.equal(formatUpdateBadgeHint(snap, trZh), '发现新版本 v1.3.6');
  assert.equal(formatUpdateBadgeHint(snap, trEn), 'Update available: v1.3.6');
  assert.equal(formatUpdateShortLabel(snap, trZh), 'v1.3.6');

  const readySnap = {
    ...snap,
    stagedReady: true,
    stagedVersion: 'v1.3.6',
  };
  assert.equal(
    formatUpdateBadgeHint(readySnap, trZh),
    '新版本 v1.3.6 已就绪，点击更新'
  );
  assert.equal(
    formatUpdateBadgeHint(readySnap, trEn),
    'Update v1.3.6 ready to install'
  );
  assert.equal(formatUpdateShortLabel(readySnap, trZh), 'v1.3.6 待安装');
  assert.equal(formatUpdateShortLabel(readySnap, trEn), 'v1.3.6 Ready');
}

// 5. 实时更新进度工具函数：百分比钳制、速率、ETA 与中英文阶段文案
{
  assert.equal(UPDATE_PROGRESS_EVENT, 'maillite:update-progress');

  assert.equal(clampUpdateProgressPercent(42.4), 42);
  assert.equal(clampUpdateProgressPercent(42.6), 43);
  assert.equal(clampUpdateProgressPercent(0), 0);
  assert.equal(clampUpdateProgressPercent(150), 100);
  assert.equal(clampUpdateProgressPercent(-1), null);
  assert.equal(clampUpdateProgressPercent(Number.NaN), null);
  assert.equal(clampUpdateProgressPercent(Number.POSITIVE_INFINITY), null);
  assert.equal(clampUpdateProgressPercent(undefined), null);

  assert.equal(formatTransferSpeed(0), '');
  assert.equal(formatTransferSpeed(-1024), '');
  assert.equal(formatTransferSpeed(Number.NaN), '');
  assert.equal(formatTransferSpeed(undefined), '');
  assert.equal(formatTransferSpeed(512), '512 B/s');
  assert.equal(formatTransferSpeed(1536), '1.5 KB/s');
  assert.equal(formatTransferSpeed(3.2 * 1024 * 1024), '3.2 MB/s');
  assert.equal(formatTransferSpeed(2.5 * 1024 * 1024 * 1024), '2.5 GB/s');

  assert.equal(formatEtaDuration(0, trZh), '');
  assert.equal(formatEtaDuration(-3, trEn), '');
  assert.equal(formatEtaDuration(undefined, trZh), '');
  assert.equal(formatEtaDuration(Number.NaN, trEn), '');
  assert.equal(formatEtaDuration(8, trZh), '剩余约 8s');
  assert.equal(formatEtaDuration(8, trEn), '~8s left');
  assert.equal(formatEtaDuration(65, trZh), '剩余约 1 分 5 秒');
  assert.equal(formatEtaDuration(65, trEn), '~1m 5s left');
  assert.equal(formatEtaDuration(125, trZh), '剩余约 2 分 5 秒');
  assert.equal(formatEtaDuration(125, trEn), '~2m 5s left');

  const phases = [
    'checking',
    'checksum',
    'downloading',
    'verifying',
    'extracting',
    'applying',
    'restarting',
    'done',
    'error',
  ];
  for (const phase of phases) {
    assert.ok(resolveUpdateProgressPhaseLabel(phase, 'apply', trZh).length > 0);
    assert.ok(resolveUpdateProgressPhaseLabel(phase, 'apply', trEn).length > 0);
  }
  // 后台自动更新/预下载与立即升级的阶段文案应明确区分
  assert.notEqual(
    resolveUpdateProgressPhaseLabel('checking', 'auto', trZh),
    resolveUpdateProgressPhaseLabel('checking', 'apply', trZh)
  );
  assert.notEqual(
    resolveUpdateProgressPhaseLabel('downloading', 'stage', trEn),
    resolveUpdateProgressPhaseLabel('downloading', 'apply', trEn)
  );
  assert.notEqual(
    resolveUpdateProgressPhaseLabel('done', 'auto', trZh),
    resolveUpdateProgressPhaseLabel('done', 'apply', trZh)
  );
  assert.ok(
    resolveUpdateProgressPhaseLabel('downloading', 'auto', trZh).includes('后台')
  );
  assert.ok(
    resolveUpdateProgressPhaseLabel('downloading', 'apply', trEn)
      .toLowerCase()
      .includes('downloading')
  );
  assert.equal(resolveUpdateProgressPhaseLabel('idle', 'apply', trZh), '');
  assert.equal(
    resolveUpdateProgressPhaseLabel('cancelled', 'apply', trZh),
    '已取消下载'
  );
  assert.equal(
    resolveUpdateProgressPhaseLabel('cancelled', 'auto', trEn),
    'Download cancelled'
  );
}

// 6. 取消下载与单层聚焦升级态判定
{
  for (const phase of ['checking', 'checksum', 'downloading']) {
    assert.equal(isCancellableUpdatePhase(phase), true);
  }
  for (const phase of [
    'verifying',
    'extracting',
    'applying',
    'restarting',
    'done',
    'error',
    'cancelled',
    'idle',
    undefined,
    '',
  ]) {
    assert.equal(isCancellableUpdatePhase(phase), false);
  }

  assert.equal(resolveUpdateStageShortLabel('checking', trZh), '正在检查版本');
  assert.equal(resolveUpdateStageShortLabel('checksum', trEn), 'Fetching checksums');
  assert.equal(resolveUpdateStageShortLabel('downloading', trZh), '正在下载');
  assert.equal(resolveUpdateStageShortLabel('verifying', trZh), '校验 SHA-256');
  assert.equal(resolveUpdateStageShortLabel('extracting', trEn), 'Extracting');
  assert.equal(resolveUpdateStageShortLabel('applying', trZh), '正在安装');
  assert.equal(resolveUpdateStageShortLabel('restarting', trZh), '正在重启');
  assert.equal(resolveUpdateStageShortLabel('cancelled', trEn), 'Cancelled');
  assert.equal(resolveUpdateStageShortLabel('done', trZh), '升级完成');
  assert.equal(resolveUpdateStageShortLabel('restarting', trEn), 'Restarting');
  assert.equal(resolveUpdateStageShortLabel('done', trEn), 'Upgrade complete');
  assert.deepEqual(resolveUpdateStageCapsule('downloading', trZh), {
    label: '下载中',
    tone: 'sky',
    pulsing: true,
  });
  assert.deepEqual(resolveUpdateStageCapsule('verifying', trZh), {
    label: '验证中',
    tone: 'amber',
    pulsing: true,
  });
  assert.deepEqual(resolveUpdateStageCapsule('applying', trZh), {
    label: '替换中',
    tone: 'indigo',
    pulsing: true,
  });
  assert.deepEqual(resolveUpdateStageCapsule('restarting', trEn), {
    label: 'Restarting',
    tone: 'emerald',
    pulsing: true,
  });
  assert.deepEqual(resolveUpdateStageCapsule('done', trZh), {
    label: '已完成',
    tone: 'emerald',
    pulsing: false,
  });
  assert.ok(resolveUpdateStageShortLabel('error', trZh).length > 0);
  assert.ok(resolveUpdateStageShortLabel('unknown-phase', trEn).length > 0);

  // 主动升级：applying / restarting / upgradedDone 或 apply 进度均进入聚焦态
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: true,
      restarting: false,
      upgradedDone: false,
      progress: null,
    }),
    true
  );
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: true,
      upgradedDone: false,
      progress: null,
    }),
    true
  );
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: false,
      upgradedDone: true,
      progress: null,
    }),
    true
  );
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: false,
      upgradedDone: false,
      progress: { active: true, mode: 'apply', phase: 'downloading' },
    }),
    true
  );
  // 后台自动更新/预下载进度绝不切换为聚焦态
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: false,
      upgradedDone: false,
      progress: { active: true, mode: 'auto', phase: 'downloading' },
    }),
    false
  );
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: false,
      upgradedDone: false,
      progress: { active: true, mode: 'stage', phase: 'downloading' },
    }),
    false
  );
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: false,
      upgradedDone: false,
      progress: { active: false, mode: 'apply', phase: 'cancelled' },
    }),
    false
  );
  assert.equal(
    shouldUseFocusedUpgradeView({
      applying: false,
      restarting: false,
      upgradedDone: false,
      progress: null,
    }),
    false
  );
}

console.log('updateAvailability tests passed');
