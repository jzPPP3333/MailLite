import {
  compareSemVerTags,
  normalizeSemVerTag,
  OFFICIAL_RELEASES_URL,
  sanitizeHttpsExternalUrl,
  type UpdateReleaseCheckResult,
  type UpdateRuntimeInfo,
  type UpdateStagedInfo,
} from './updateRelease.ts';

export const UPDATE_AVAILABILITY_STORAGE_KEY = 'mh_update_availability_v1';
export const UPDATE_STAGED_EVENT = 'maillite:update-staged';
export const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
export const UPDATE_ERROR_COOLDOWN_MS = 30 * 60 * 1000;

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
  const releaseUrl = sanitizeHttpsExternalUrl(
    typeof obj.releaseUrl === 'string' ? obj.releaseUrl : '',
    OFFICIAL_RELEASES_URL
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
  const releaseUrl = sanitizeHttpsExternalUrl(
    params.releaseUrl || '',
    OFFICIAL_RELEASES_URL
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
