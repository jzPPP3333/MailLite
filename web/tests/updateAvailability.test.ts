import assert from 'node:assert/strict';
import {
  deriveUpdateAvailability,
  deriveUpdateAvailabilityFromCache,
  deriveUpdateAvailabilityFromCheck,
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
  isComparableReleaseVersion,
  normalizeUpdateAvailabilityCache,
  shouldRunBackgroundUpdateCheck,
  UPDATE_CHECK_TTL_MS,
  UPDATE_ERROR_COOLDOWN_MS,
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

  // 6 小时内同版本同 edition 不重复请求
  assert.equal(
    shouldRunBackgroundUpdateCheck({
      cache: freshCache,
      currentVersion: 'v1.3.5',
      edition: 'full',
      now,
    }),
    false
  );

  // 超过 6 小时触发后台静默复查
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

  // 失败冷却期内（30 分钟）不反复重试
  const erroredCache = normalizeUpdateAvailabilityCache({
    currentVersion: 'v1.3.5',
    edition: 'full',
    latestVersion: '',
    checkedAt: 0,
    lastErrorAt: now - 5 * 60 * 1000,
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

console.log('updateAvailability tests passed');
