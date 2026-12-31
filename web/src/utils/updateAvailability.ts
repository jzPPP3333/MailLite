import {
  compareSemVerTags,
  normalizeSemVerTag,
  OFFICIAL_RELEASES_URL,
  sanitizeOfficialGitHubUrl,
  resolveOfficialRepoForEdition,
  type UpdateReleaseCheckResult,
  type UpdateRuntimeInfo,
  type UpdateStagedInfo,
} from './updateRelease.ts';

export const UPDATE_AVAILABILITY_STORAGE_KEY = 'mh_update_availability_v1';
export const UPDATE_STAGED_EVENT = 'maillite:update-staged';
export const UPDATE_PROGRESS_EVENT = 'maillite:update-progress';
export const UPDATE_CHECK_TTL_MS = 1 * 60 * 60 * 1000;
export const UPDATE_ERROR_COOLDOWN_MS = 5 * 60 * 1000;

export interface UpdateAvailabilitySnapshot {
  hasUpdate: boolean;
  currentVersion: string;
  edition: string;
  latestVersion: string;
  releaseUrl: string;
  stagedReady: boolean;
  stagedVersion: string;
  checkedAt: number;
}

export interface UpdateAvailabilityCacheRecord {
  currentVersion: string;
  edition: string;
  latestVersion: string;
  releaseUrl: string;
  checkedAt: number;
  lastErrorAt?: number;
}

export const EMPTY_UPDATE_AVAILABILITY: UpdateAvailabilitySnapshot = {
  hasUpdate: false,
  currentVersion: '',
  edition: '',
  latestVersion: '',
  releaseUrl: OFFICIAL_RELEASES_URL,
  stagedReady: false,
  stagedVersion: '',
  checkedAt: 0,
};

const SEMVER_LIKE_RE = /^[vV]?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function isComparableReleaseVersion(raw?: string | null): boolean {
  const cleaned = (raw || '').trim();
  return Boolean(cleaned) && SEMVER_LIKE_RE.test(cleaned);
}

export function normalizeUpdateAvailabilityCache(
  raw: unknown
): UpdateAvailabilityCacheRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const currentVersion =
    typeof obj.currentVersion === 'string' ? obj.currentVersion.trim() : '';
  const edition =
    typeof obj.edition === 'string' ? obj.edition.trim().toLowerCase() : '';
  const latestVersion =
    typeof obj.latestVersion === 'string' ? obj.latestVersion.trim() : '';
  const releaseUrl = sanitizeOfficialGitHubUrl(
    typeof obj.releaseUrl === 'string' ? obj.releaseUrl : '',
    OFFICIAL_RELEASES_URL,
    resolveOfficialRepoForEdition(edition)
  );
  const checkedAt =
    typeof obj.checkedAt === 'number' && Number.isFinite(obj.checkedAt) && obj.checkedAt > 0
      ? obj.checkedAt
      : 0;
  const lastErrorAt =
    typeof obj.lastErrorAt === 'number' &&
    Number.isFinite(obj.lastErrorAt) &&
    obj.lastErrorAt > 0
      ? obj.lastErrorAt
      : undefined;

  if (!checkedAt && !lastErrorAt) return null;

  return {
    currentVersion,
    edition,
    latestVersion,
    releaseUrl,
    checkedAt,
    lastErrorAt,
  };
}

export function deriveUpdateAvailability(params: {
  currentVersion?: string | null;
  edition?: string | null;
  latestVersion?: string | null;
  releaseUrl?: string | null;
  stagedUpdate?: UpdateStagedInfo | null;
  checkedAt?: number;
}): UpdateAvailabilitySnapshot {
  const rawCurrent = (params.currentVersion || '').trim();
  const currentVersion = isComparableReleaseVersion(rawCurrent)
    ? normalizeSemVerTag(rawCurrent)
    : rawCurrent;
  const edition = (params.edition || '').trim().toLowerCase();
  const releaseUrl = sanitizeOfficialGitHubUrl(
    params.releaseUrl || '',
    OFFICIAL_RELEASES_URL,
    resolveOfficialRepoForEdition(edition)
  );
  const checkedAt =
    typeof params.checkedAt === 'number' && Number.isFinite(params.checkedAt)
      ? params.checkedAt
      : 0;

  let stagedReady = false;
  let stagedVersion = '';
  const staged = params.stagedUpdate;
  if (
    staged &&
    staged.ready &&
    isComparableReleaseVersion(staged.version) &&
    (!edition ||
      !staged.edition ||
      staged.edition.trim().toLowerCase() === edition)
  ) {
    const normStaged = normalizeSemVerTag(staged.version);
    if (
      !isComparableReleaseVersion(currentVersion) ||
      compareSemVerTags(currentVersion, normStaged) < 0
    ) {
      stagedReady = true;
      stagedVersion = normStaged;
    }
  }

  let latestVersion = isComparableReleaseVersion(params.latestVersion)
    ? normalizeSemVerTag(params.latestVersion || '')
    : '';
  if (
    stagedVersion &&
    (!latestVersion || compareSemVerTags(latestVersion, stagedVersion) < 0)
  ) {
    latestVersion = stagedVersion;
  }

  let hasUpdate = stagedReady;
  if (
    !hasUpdate &&
    isComparableReleaseVersion(currentVersion) &&
    isComparableReleaseVersion(latestVersion)
  ) {
    hasUpdate = compareSemVerTags(currentVersion, latestVersion) < 0;
  }

  return {
    hasUpdate,
    currentVersion,
    edition,
    latestVersion: hasUpdate ? latestVersion : latestVersion || currentVersion,
    releaseUrl,
    stagedReady,
    stagedVersion,
    checkedAt,
  };
}

export function deriveUpdateAvailabilityFromCheck(
  res: UpdateReleaseCheckResult,
  now = Date.now()
): UpdateAvailabilitySnapshot {
  return deriveUpdateAvailability({
    currentVersion: res.current_version,
    edition: res.edition,
    latestVersion: res.latest_version,
    releaseUrl: res.release_url,
    stagedUpdate: res.staged_update,
    checkedAt: now,
  });
}

export function deriveUpdateAvailabilityFromCache(
  cache: UpdateAvailabilityCacheRecord | null,
  runtime?: Pick<UpdateRuntimeInfo, 'current_version' | 'edition'> | null,
  stagedUpdate?: UpdateStagedInfo | null
): UpdateAvailabilitySnapshot {
  const currentVersion =
    runtime?.current_version?.trim() || cache?.currentVersion || '';
  const edition = (
    runtime?.edition?.trim() ||
    cache?.edition ||
    ''
  ).toLowerCase();

  const cacheMatchesEdition =
    !cache || !edition || !cache.edition || cache.edition === edition;

  return deriveUpdateAvailability({
    currentVersion,
    edition,
    latestVersion: cacheMatchesEdition ? cache?.latestVersion : '',
    releaseUrl: cacheMatchesEdition ? cache?.releaseUrl : OFFICIAL_RELEASES_URL,
    stagedUpdate,
    checkedAt: cacheMatchesEdition ? cache?.checkedAt || 0 : 0,
  });
}

export function shouldRunBackgroundUpdateCheck(params: {
  cache: UpdateAvailabilityCacheRecord | null;
  currentVersion: string;
  edition: string;
  now: number;
  ttlMs?: number;
  errorCooldownMs?: number;
}): boolean {
  const {
    cache,
    currentVersion,
    edition,
    now,
    ttlMs = UPDATE_CHECK_TTL_MS,
    errorCooldownMs = UPDATE_ERROR_COOLDOWN_MS,
  } = params;

  const normCurrent = isComparableReleaseVersion(currentVersion)
    ? normalizeSemVerTag(currentVersion)
    : currentVersion.trim();
  const normEdition = edition.trim().toLowerCase();

  if (!cache) return true;

  if (
    cache.lastErrorAt &&
    now - cache.lastErrorAt >= 0 &&
    now - cache.lastErrorAt < errorCooldownMs
  ) {
    return false;
  }

  const sameVersion =
    !normCurrent ||
    !cache.currentVersion ||
    normalizeSemVerTag(cache.currentVersion) === normCurrent;
  const sameEdition =
    !normEdition || !cache.edition || cache.edition === normEdition;

  if (!sameVersion || !sameEdition) {
    return true;
  }

  if (!cache.checkedAt || now - cache.checkedAt < 0) {
    return true;
  }

  return now - cache.checkedAt >= ttlMs;
}

export function formatUpdateBadgeHint(
  state: Pick<
    UpdateAvailabilitySnapshot,
    'hasUpdate' | 'latestVersion' | 'stagedReady' | 'stagedVersion'
  >,
  tr: (zh: string, en: string) => string
): string {
  if (!state.hasUpdate) return '';
  const ver = state.stagedVersion || state.latestVersion;
  if (state.stagedReady) {
    return ver
      ? tr(`新版本 ${ver} 已就绪，点击更新`, `Update ${ver} ready to install`)
      : tr('新版本已就绪，点击更新', 'Update ready to install');
  }
  return ver
    ? tr(`发现新版本 ${ver}`, `Update available: ${ver}`)
    : tr('发现新版本', 'Update available');
}

export function formatUpdateShortLabel(
  state: Pick<
    UpdateAvailabilitySnapshot,
    'hasUpdate' | 'latestVersion' | 'stagedReady' | 'stagedVersion'
  >,
  tr: (zh: string, en: string) => string
): string {
  if (!state.hasUpdate) return '';
  const ver = state.stagedVersion || state.latestVersion;
  if (state.stagedReady) {
    return ver ? tr(`${ver} 待安装`, `${ver} Ready`) : tr('待安装', 'Ready');
  }
  return ver || tr('有更新', 'New');
}

export function clampUpdateProgressPercent(percent?: number): number | null {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round(percent)));
}

export function formatTransferSpeed(bytesPerSec?: number): string {
  if (
    typeof bytesPerSec !== 'number' ||
    !Number.isFinite(bytesPerSec) ||
    bytesPerSec <= 0
  ) {
    return '';
  }
  if (bytesPerSec < 1024) {
    return `${Math.max(1, Math.round(bytesPerSec))} B/s`;
  }
  const kb = bytesPerSec / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB/s`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB/s`;
  }
  return `${(mb / 1024).toFixed(1)} GB/s`;
}

export function formatEtaDuration(
  etaSeconds: number | undefined,
  tr: (zh: string, en: string) => string
): string {
  if (
    typeof etaSeconds !== 'number' ||
    !Number.isFinite(etaSeconds) ||
    etaSeconds <= 0
  ) {
    return '';
  }
  const totalSeconds = Math.ceil(etaSeconds);
  if (totalSeconds < 60) {
    return tr(`剩余约 ${totalSeconds}s`, `~${totalSeconds}s left`);
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return tr(
    `剩余约 ${minutes} 分 ${seconds} 秒`,
    `~${minutes}m ${seconds}s left`
  );
}

export function isCancellableUpdatePhase(phase?: string): boolean {
  return phase === 'checking' || phase === 'checksum' || phase === 'downloading';
}

export function resolveUpdateStageShortLabel(
  phase: string | undefined,
  tr: (zh: string, en: string) => string
): string {
  switch (phase) {
    case 'checking':
      return tr('正在检查版本', 'Checking version');
    case 'checksum':
      return tr('获取校验清单', 'Fetching checksums');
    case 'downloading':
      return tr('正在下载', 'Downloading');
    case 'verifying':
      return tr('校验 SHA-256', 'Verifying SHA-256');
    case 'extracting':
      return tr('正在解压', 'Extracting');
    case 'applying':
      return tr('正在安装', 'Installing');
    case 'restarting':
      return tr('正在重启', 'Restarting');
    case 'cancelled':
      return tr('已取消', 'Cancelled');
    case 'done':
      return tr('升级完成', 'Upgrade complete');
    case 'error':
      return tr('更新失败', 'Update failed');
    case 'idle':
      return tr('准备就绪', 'Ready');
    default:
      return tr('处理中...', 'Working...');
  }
}

export type UpdateStageCapsuleTone =
  | 'sky'
  | 'amber'
  | 'indigo'
  | 'emerald'
  | 'slate';

export interface UpdateStageCapsule {
  label: string;
  tone: UpdateStageCapsuleTone;
  pulsing: boolean;
}

export function resolveUpdateStageCapsule(
  phase: string | undefined,
  tr: (zh: string, en: string) => string
): UpdateStageCapsule {
  switch (phase) {
    case 'checking':
      return { label: tr('检查中', 'Checking'), tone: 'sky', pulsing: true };
    case 'checksum':
      return { label: tr('校验准备', 'Checksums'), tone: 'sky', pulsing: true };
    case 'downloading':
      return { label: tr('下载中', 'Downloading'), tone: 'sky', pulsing: true };
    case 'verifying':
      return { label: tr('验证中', 'Verifying'), tone: 'amber', pulsing: true };
    case 'extracting':
    case 'applying':
      return { label: tr('替换中', 'Replacing'), tone: 'indigo', pulsing: true };
    case 'restarting':
      return { label: tr('重启中', 'Restarting'), tone: 'emerald', pulsing: true };
    case 'done':
      return { label: tr('已完成', 'Done'), tone: 'emerald', pulsing: false };
    case 'cancelled':
      return { label: tr('已取消', 'Cancelled'), tone: 'slate', pulsing: false };
    case 'error':
      return { label: tr('失败', 'Failed'), tone: 'slate', pulsing: false };
    default:
      return { label: tr('处理中', 'Working'), tone: 'sky', pulsing: true };
  }
}

export function shouldUseFocusedUpgradeView(params: {
  applying: boolean;
  restarting: boolean;
  upgradedDone: boolean;
  progress?: { active?: boolean; mode?: string; phase?: string } | null;
}): boolean {
  if (params.applying || params.restarting || params.upgradedDone) {
    return true;
  }
  const p = params.progress;
  if (p?.active && p.mode === 'apply') {
    return true;
  }
  return false;
}

export function resolveUpdateProgressPhaseLabel(
  phase: string | undefined,
  mode: string | undefined,
  tr: (zh: string, en: string) => string
): string {
  const isBackground = mode === 'auto' || mode === 'stage';
  switch (phase) {
    case 'cancelled':
      return tr('已取消下载', 'Download cancelled');
    case 'checking':
      return isBackground
        ? tr('后台正在检查新版本...', 'Checking for updates in background...')
        : tr('正在检查最新版本...', 'Checking for latest version...');
    case 'checksum':
      return tr(
        '正在获取官方 SHA-256 校验清单...',
        'Fetching official SHA-256 checksums...'
      );
    case 'downloading':
      return isBackground
        ? tr('后台正在下载更新包...', 'Downloading update in background...')
        : tr('正在下载更新包...', 'Downloading update package...');
    case 'verifying':
      return tr('正在校验 SHA-256 完整性...', 'Verifying SHA-256 integrity...');
    case 'extracting':
      return tr('正在解压提取新版本...', 'Extracting new version...');
    case 'applying':
      return tr('正在安装新版本...', 'Installing update...');
    case 'restarting':
      return tr('正在重启并完成更新...', 'Restarting to finish update...');
    case 'done':
      return isBackground
        ? tr('后台更新包已下载完成', 'Background update download complete')
        : tr('更新已完成', 'Update complete');
    case 'error':
      return tr('更新失败', 'Update failed');
    case 'idle':
      return '';
    default:
      return tr('更新处理中...', 'Processing update...');
  }
}
