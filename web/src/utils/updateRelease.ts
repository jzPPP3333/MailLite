export type UpdateInstallMethod =
  | 'docker'
  | 'homebrew'
  | 'desktop'
  | 'readonly_binary'
  | 'standalone';

export interface UpdateRuntimeInfo {
  current_version: string;
  edition: string;
  os: string;
  arch: string;
  install_method: UpdateInstallMethod;
  desktop_portable?: boolean;
  can_self_update: boolean;
  upgrade_command: string;
}

export interface UpdateSourceItem {
  id: string;
  name: string;
  base_url: string;
  builtin?: boolean;
}

export interface UpdateStagedInfo {
  version: string;
  edition: string;
  install_method: UpdateInstallMethod;
  asset_name: string;
  asset_path?: string;
  sha256: string;
  source_id: string;
  downloaded_at: string;
  ready: boolean;
}

export interface UpdateReleaseItem {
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

export interface UpdateReleaseCheckResult extends UpdateRuntimeInfo {
  source_id?: string;
  source_name?: string;
  checksum_source?: 'official' | 'mirror' | string;
  checksumSource?: 'official' | 'mirror' | string;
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
  releases?: UpdateReleaseItem[];
  staged_update?: UpdateStagedInfo | null;
}

export const OFFICIAL_FULL_GITHUB_REPO = 'jzPPP3333/MailLite';
export const OFFICIAL_LITE_GITHUB_REPO = 'jzPPP3333/MailLite';
export const OFFICIAL_GITHUB_REPO = OFFICIAL_FULL_GITHUB_REPO;
export const OFFICIAL_GITHUB_PATH_PREFIX = `/${OFFICIAL_GITHUB_REPO}/`;
export const OFFICIAL_RELEASES_URL = `https://github.com/${OFFICIAL_GITHUB_REPO}/releases`;
export const OFFICIAL_LATEST_RELEASE_URL = `${OFFICIAL_RELEASES_URL}/latest`;
// 保留完整静态地址，方便直接审计构建产物。
export const GITHUB_RELEASES_API_URL =
  'https://api.github.com/repos/jzPPP3333/MailLite/releases?per_page=30';
export const ONLYIN_RELEASE_TAG_PREFIX = 'onlyin-';
export const BROWSER_UPDATE_CHECK_TIMEOUT_MS = 15_000;

const FULL_RELEASE_TAG_RE = /^[vV]?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const ONLYIN_RELEASE_TAG_RE = /^onlyin-[vV]?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/i;

export function resolveOfficialRepoForEdition(edition?: string): string {
  return edition === 'lite'
    ? OFFICIAL_LITE_GITHUB_REPO
    : OFFICIAL_FULL_GITHUB_REPO;
}

/**
 * 判断 GitHub Release tag 是否属于当前发行轨道：
 * - OnlyIn (lite) 轨道仅匹配 onlyin-vX.Y.Z
 * - Full 轨道仅匹配 vX.Y.Z，避免与 onlyin-v* 互相串版
 */
export function isReleaseTagForEdition(
  rawTag?: string,
  edition?: string
): boolean {
  const cleaned = (rawTag || '').trim();
  if (!cleaned) return false;
  if (edition === 'lite') {
    return ONLYIN_RELEASE_TAG_RE.test(cleaned);
  }
  return FULL_RELEASE_TAG_RE.test(cleaned);
}

/**
 * 将发行标签剥离轨道前缀（如 onlyin-v1.4.0 -> v1.4.0）并规范化为 SemVer 标签
 */
export function extractSemVerFromReleaseTag(
  rawTag?: string,
  edition?: string
): string {
  let cleaned = (rawTag || '').trim();
  if (
    edition === 'lite' &&
    cleaned.toLowerCase().startsWith(ONLYIN_RELEASE_TAG_PREFIX)
  ) {
    cleaned = cleaned.slice(ONLYIN_RELEASE_TAG_PREFIX.length);
  }
  return normalizeSemVerTag(cleaned);
}

export const OFFICIAL_GITHUB_SOURCE: UpdateSourceItem = {
  id: 'github',
  name: 'GitHub 官方源',
  base_url: 'https://github.com',
  builtin: true,
};

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * 严格校验 URL 是否属于指定官方 GitHub 仓库
 */
export function isTrustedOfficialGitHubUrl(
  raw?: string,
  repo = OFFICIAL_GITHUB_REPO
): boolean {
  const cleaned = (raw || '').trim();
  if (!cleaned || CONTROL_CHAR_RE.test(cleaned)) {
    return false;
  }
  try {
    const u = new URL(cleaned);
    if (u.protocol !== 'https:') return false;
    if (u.hostname.toLowerCase() !== 'github.com') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    if (!u.pathname.startsWith(`/${repo}/`)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * 校验官方 GitHub 页面链接；不符合白名单则回退至官方固定 Release 页
 */
export function sanitizeOfficialGitHubUrl(
  raw?: string,
  fallback = OFFICIAL_RELEASES_URL,
  repo = OFFICIAL_GITHUB_REPO
): string {
  if (isTrustedOfficialGitHubUrl(raw, repo)) {
    return new URL((raw || '').trim()).toString();
  }
  return fallback;
}

/**
 * 严格校验 GitHub Release 资产下载地址；不符合官方下载路径则直接过滤返回空串
 */
export function sanitizeOfficialDownloadUrl(
  raw?: string,
  repo = OFFICIAL_GITHUB_REPO
): string {
  if (!isTrustedOfficialGitHubUrl(raw, repo)) {
    return '';
  }
  const parsed = new URL((raw || '').trim());
  const expectedPrefix = `/${repo}/releases/download/`;
  if (!parsed.pathname.startsWith(expectedPrefix)) {
    return '';
  }
  return parsed.toString();
}

/**
 * 通用 HTTPS 外链安全清洗（拒绝非 https、控制字符与携带凭证的 URL）
 */
export function sanitizeHttpsExternalUrl(
  raw?: string,
  fallback = OFFICIAL_RELEASES_URL
): string {
  const cleaned = (raw || '').trim();
  if (!cleaned || CONTROL_CHAR_RE.test(cleaned)) {
    return fallback;
  }
  try {
    const u = new URL(cleaned);
    if (u.protocol !== 'https:') return fallback;
    if (u.username || u.password) return fallback;
    if (!u.hostname) return fallback;
    return u.toString();
  } catch {
    return fallback;
  }
}

export function normalizeSemVerTag(v: string): string {
  const s = (v || '').trim();
  if (!s) return 'v0.0.0';
  return s.startsWith('v') || s.startsWith('V') ? 'v' + s.slice(1) : 'v' + s;
}

export function compareSemVerTags(a: string, b: string): number {
  const parse = (raw: string) => {
    let s = (raw || '').trim().replace(/^[vV]/, '');
    const plusIdx = s.indexOf('+');
    if (plusIdx >= 0) s = s.slice(0, plusIdx);
    let pre = '';
    const dashIdx = s.indexOf('-');
    if (dashIdx >= 0) {
      pre = s.slice(dashIdx + 1);
      s = s.slice(0, dashIdx);
    }
    const parts = s.split('.');
    return {
      major: Number(parts[0] || 0),
      minor: Number(parts[1] || 0),
      patch: Number(parts[2] || 0),
      pre,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

export function rewriteUrlWithUpdateSource(
  rawUrl: string,
  source?: UpdateSourceItem | null
): string {
  const target = (rawUrl || '').trim();
  if (!target) return '';
  if (!source || !source.id || source.id === 'github') return target;
  const base = (source.base_url || '').trim();
  if (!base) return target;
  if (base.includes('{url}')) {
    return base.replace('{url}', target);
  }
  return `${base.replace(/\/+$/, '')}/${target.replace(/^\/+/, '')}`;
}

function formatDesktopAssetWithPrefix(
  prefix: string,
  normTag: string,
  goos: string,
  goarch: string,
  portable?: boolean
): string {
  if (goos === 'darwin') {
    const arch = goarch === 'amd64' ? 'x64' : goarch;
    return `${prefix}-${normTag}-macos-${arch}.dmg`;
  }
  if (goos === 'windows') {
    return portable
      ? `${prefix}-${normTag}-windows-x64-portable.zip`
      : `${prefix}-${normTag}-windows-x64-setup.exe`;
  }
  if (goos === 'linux') {
    const arch = goarch || 'amd64';
    return portable
      ? `${prefix}-${normTag}-linux-${arch}-portable.tar.gz`
      : `${prefix}-${normTag}-linux-${arch}.deb`;
  }
  return '';
}

export function expectedDesktopAssetName(
  edition: string,
  tag: string,
  goos: string,
  goarch: string,
  portable?: boolean
): string {
  const normTag = normalizeSemVerTag(tag);
  const prefix = edition === 'lite' ? 'MailLite-OnlyIn' : 'MailLite-Full';
  const formatted = formatDesktopAssetWithPrefix(
    prefix,
    normTag,
    goos,
    goarch,
    portable
  );
  if (formatted) return formatted;
  const ed = edition === 'lite' ? 'onlyin' : 'full';
  return `maillite-${ed}-${normTag}-${goos}-${goarch}.tar.gz`;
}

export function candidateCliAssetNames(
  edition: string,
  tag: string,
  goos: string,
  goarch: string
): string[] {
  const normTag = normalizeSemVerTag(tag);
  const ext = goos === 'windows' ? 'zip' : 'tar.gz';
  const ed = edition === 'lite' ? 'onlyin' : 'full';
  const primary = `maillite-${ed}-${normTag}-${goos}-${goarch}.${ext}`;
  if (edition === 'lite') {
    return [primary, `maillite-lite-${normTag}-${goos}-${goarch}.${ext}`];
  }
  return [primary, `maillite-${normTag}-${goos}-${goarch}.${ext}`];
}

export function candidateDesktopAssetNames(
  edition: string,
  tag: string,
  goos: string,
  goarch: string,
  portable?: boolean
): string[] {
  const primary = expectedDesktopAssetName(
    edition,
    tag,
    goos,
    goarch,
    portable
  );
  if (edition === 'lite') {
    const legacy = formatDesktopAssetWithPrefix(
      'MailLite-Lite',
      normalizeSemVerTag(tag),
      goos,
      goarch,
      portable
    );
    return legacy && legacy !== primary ? [primary, legacy] : [primary];
  }
  const normTag = normalizeSemVerTag(tag);
  const streamlined = formatDesktopAssetWithPrefix(
    'MailLite',
    normTag,
    goos,
    goarch,
    portable
  );
  if (streamlined && streamlined !== primary) {
    return [primary, streamlined];
  }
  return candidateCliAssetNames(edition, normTag, goos, goarch);
}

/**
 * 为内置下载源提供规范的双语展示名称，自定义源原样展示
 */
export function getLocalizedUpdateSourceName(
  source: Pick<UpdateSourceItem, 'id' | 'name'>,
  isEn: boolean
): string {
  switch (source.id) {
    case 'github':
      return isEn ? 'GitHub Official' : 'GitHub 官方源';
    case 'ghfast':
      return isEn ? 'GHFast Mirror Proxy' : 'GHFast 镜像代理';
    case 'ghproxy_net':
      return isEn ? 'GHProxy Mirror Proxy' : 'GHProxy 镜像代理';
    case 'gh_proxy_com':
      return isEn ? 'GH-Proxy Mirror Proxy' : 'GH-Proxy 镜像代理';
    default:
      return source.name;
  }
}

/**
 * 按当前选中的下载源与后端上报字段，诚实生成 SHA-256 安全校验声明文案
 */
export function resolveUpdateChecksumNotice(opts: {
  isLite: boolean;
  sourceId?: string;
  checksumSource?: string;
  isEn: boolean;
}): string {
  const isOfficial =
    opts.isLite || !opts.sourceId || opts.sourceId === 'github';
  if (isOfficial) {
    return opts.isEn
      ? 'Downloaded directly from GitHub Official and verified via SHA-256 with atomic rollback'
      : '通过 GitHub 官方源直连下载并校验 SHA-256，校验失败自动回滚不损坏原程序';
  }
  if (opts.checksumSource === 'mirror') {
    return opts.isEn
      ? 'Downloaded via acceleration mirror and verified via SHA-256 with atomic rollback'
      : '通过加速镜像下载并校验 SHA-256，校验失败自动回滚不损坏原程序';
  }
  return opts.isEn
    ? 'Downloaded via acceleration mirror; cross-checks SHA-256 against GitHub Official first with atomic rollback'
    : '通过加速镜像下载，优先向 GitHub 官方源交叉拉取 SHA-256 校验，失败自动回滚不损坏原程序';
}

export interface BrowserReleaseCheckOptions {
  locale?: 'zh' | 'en';
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * Lite 纯收件版浏览器直连 GitHub 官方源检查更新：
 * - 始终直连官方 api.github.com，绝不经第三方代理触发浏览器 CORS 错误
 * - 强制 AbortController 超时保护（默认 15s）
 * - 严格校验所有远端返回的 html_url 与 browser_download_url 白名单
 */
export async function checkGitHubReleaseFromBrowser(
  localInfo: UpdateRuntimeInfo,
  options?: BrowserReleaseCheckOptions
): Promise<UpdateReleaseCheckResult> {
  const isEn = options?.locale === 'en';
  const msg = (zh: string, en: string) => (isEn ? en : zh);
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : BROWSER_UPDATE_CHECK_TIMEOUT_MS;
  const fetchFn = options?.fetchImpl || fetch;

  if (options?.signal?.aborted) throw options.signal.reason;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  options?.signal?.addEventListener('abort', cancel, { once: true });
  const timeoutSec = Math.max(1, Math.round(timeoutMs / 1000));
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  const targetRepo = resolveOfficialRepoForEdition(localInfo.edition);
  const targetReleasesUrl = `https://github.com/${targetRepo}/releases`;
  const targetApiUrl = GITHUB_RELEASES_API_URL.replace(OFFICIAL_GITHUB_REPO, targetRepo);

  type GHRel = {
    tag_name?: string;
    name?: string;
    body?: string;
    html_url?: string;
    published_at?: string;
    draft?: boolean;
    prerelease?: boolean;
    assets?: Array<{
      name: string;
      size: number;
      browser_download_url: string;
    }>;
  };

  let res: Response | undefined;
  let rawList: GHRel[] | GHRel = [];
  try {
    res = await fetchFn(targetApiUrl, {
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (res.ok) rawList = (await res.json()) as GHRel[] | GHRel;
  } catch (err) {
    if (options?.signal?.aborted) throw options.signal.reason;
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && err.name === 'AbortError');
    if (isAbort) {
      throw new Error(
        msg(
          `直连 GitHub 官方源检查更新超时（${timeoutSec} 秒），请检查网络或代理后重试`,
          `Timed out after ${timeoutSec}s checking GitHub Official releases. Check your network or proxy and try again.`
        )
      );
    }
    if (res) {
      throw new Error(
        msg(
          '解析 GitHub 官方版本响应失败，请稍后重试',
          'Failed to parse GitHub Official releases response. Please try again.'
        )
      );
    }
    throw new Error(
      msg(
        '直连 GitHub 官方源检查更新失败，请检查网络连接或浏览器代理后重试',
        'Failed to reach GitHub Official from the browser. Check your network or proxy and try again.'
      )
    );
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', cancel);
  }

  if (!res.ok) {
    if (res.status === 403 || res.status === 429) {
      throw new Error(
        msg(
          `GitHub API 访问受限或触发速率限制 (HTTP ${res.status})，请稍后重试或前往 GitHub Releases 页面查看`,
          `GitHub API rate limit or access denied (HTTP ${res.status}). Retry later or open GitHub Releases directly.`
        )
      );
    }
    throw new Error(
      msg(
        `通过 GitHub 官方源检查更新失败 (HTTP ${res.status})，请检查网络或代理后重试`,
        `Failed to check updates from GitHub Official (HTTP ${res.status}). Check your network or proxy and try again.`
      )
    );
  }

  const list = (Array.isArray(rawList) ? rawList : [rawList]).filter(
    (r) =>
      r &&
      !r.draft &&
      !r.prerelease &&
      isReleaseTagForEdition(r.tag_name, localInfo.edition)
  );
  if (list.length === 0) {
    throw new Error(
      msg('未获取到有效的正式版本记录', 'No valid official releases found.')
    );
  }

  const releases: UpdateReleaseItem[] = list.map((data, idx) => {
    const rawTag = (data.tag_name || '').trim();
    const tag = extractSemVerFromReleaseTag(rawTag, localInfo.edition);
    const safeTagFallback = `${targetReleasesUrl}/tag/${encodeURIComponent(rawTag || tag)}`;
    const releaseUrl = sanitizeOfficialGitHubUrl(
      data.html_url,
      safeTagFallback,
      targetRepo
    );

    const cliCandidates = candidateCliAssetNames(
      localInfo.edition,
      tag,
      localInfo.os,
      localInfo.arch
    );
    const desktopCandidates = candidateDesktopAssetNames(
      localInfo.edition,
      tag,
      localInfo.os,
      localInfo.arch,
      localInfo.desktop_portable
    );
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const matchedBin = assets.find((a) => cliCandidates.includes(a.name));
    const matchedDesktop = assets.find((a) =>
      desktopCandidates.includes(a.name)
    );
    const matchedSums = assets.find((a) => a.name === 'SHA256SUMS.txt');
    const matchedDesktopSums =
      assets.find((a) => a.name === 'SHA256SUMS-desktop.txt') || matchedSums;

    const expectedAsset = matchedBin?.name || cliCandidates[0];
    const expectedDesktop = matchedDesktop?.name || desktopCandidates[0];

    const assetUrl = sanitizeOfficialDownloadUrl(
      matchedBin?.browser_download_url,
      targetRepo
    );
    const desktopUrl = sanitizeOfficialDownloadUrl(
      matchedDesktop?.browser_download_url,
      targetRepo
    );
    const checksumsUrl = sanitizeOfficialDownloadUrl(
      matchedSums?.browser_download_url,
      targetRepo
    );
    const desktopChecksumsUrl = sanitizeOfficialDownloadUrl(
      matchedDesktopSums?.browser_download_url,
      targetRepo
    );

    const directUrl =
      localInfo.install_method === 'desktop'
        ? desktopUrl || releaseUrl
        : assetUrl || desktopUrl || releaseUrl;

    return {
      version: tag,
      name:
        data.name ||
        (localInfo.edition === 'lite'
          ? `MailLite OnlyIn ${tag}`
          : `MailLite ${tag}`),
      published_at: data.published_at || '',
      release_url: releaseUrl,
      release_notes: data.body || '',
      asset_name: expectedAsset,
      asset_url: assetUrl || undefined,
      asset_size: assetUrl ? matchedBin?.size : undefined,
      checksums_url: checksumsUrl || undefined,
      desktop_asset_name: expectedDesktop,
      desktop_asset_url: desktopUrl || undefined,
      desktop_asset_size: desktopUrl ? matchedDesktop?.size : undefined,
      desktop_checksums_url: desktopChecksumsUrl || undefined,
      direct_download_url: directUrl,
      is_current: compareSemVerTags(localInfo.current_version, tag) === 0,
      is_latest: idx === 0,
    };
  });

  const latest = releases[0];
  return {
    ...localInfo,
    can_self_update: false,
    source_id: OFFICIAL_GITHUB_SOURCE.id,
    source_name: getLocalizedUpdateSourceName(OFFICIAL_GITHUB_SOURCE, isEn),
    checksum_source: 'official',
    latest_version: latest.version,
    release_name: latest.name,
    release_notes: latest.release_notes,
    release_url: latest.release_url,
    published_at: latest.published_at,
    has_update: compareSemVerTags(localInfo.current_version, latest.version) < 0,
    asset_name: latest.asset_name,
    asset_url: latest.asset_url,
    asset_size: latest.asset_size,
    checksums_url: latest.checksums_url,
    desktop_asset_name: latest.desktop_asset_name,
    desktop_asset_url: latest.desktop_asset_url,
    desktop_asset_size: latest.desktop_asset_size,
    desktop_checksums_url: latest.desktop_checksums_url,
    direct_download_url: latest.direct_download_url,
    releases,
  };
}

export type UpdatePrimaryActionMode =
  | 'self_update'
  | 'desktop_asset_pending'
  | 'desktop_manual_download'
  | 'cli_command';

export interface UpdateModalDisplayState {
  isDesktopRuntime: boolean;
  isDesktopAssetPending: boolean;
  latestAssetSize?: number;
  latestDownloadUrl: string;
  primaryActionMode: UpdatePrimaryActionMode;
  showCliCommandSection: boolean;
}

/**
 * 统一推导软件更新弹窗的包体大小、下载直链与主操作按钮模式：
 * - 桌面端绝不回退显示或下载 CLI 压缩包（避免空窗期错显 6.9 MB 与错下 .tar.gz）
 * - 桌面端新版安装包尚未上传时进入 desktop_asset_pending 态，不再误渲染「升级命令」
 */
export function resolveUpdateModalDisplay(params: {
  info?: Pick<UpdateRuntimeInfo, 'install_method' | 'can_self_update' | 'upgrade_command'> | null;
  checkResult?: Pick<
    UpdateReleaseCheckResult,
    | 'latest_version'
    | 'has_update'
    | 'release_url'
    | 'asset_name'
    | 'asset_url'
    | 'asset_size'
    | 'desktop_asset_name'
    | 'desktop_asset_url'
    | 'desktop_asset_size'
    | 'direct_download_url'
  > | null;
  isLite?: boolean;
  hasStagedNewer?: boolean;
  hasError?: boolean;
  fallbackReleasesUrl?: string;
}): UpdateModalDisplayState {
  const {
    info,
    checkResult,
    isLite = false,
    hasStagedNewer = false,
    hasError = false,
    fallbackReleasesUrl = OFFICIAL_RELEASES_URL,
  } = params;

  const isDesktopRuntime = info?.install_method === 'desktop';
  const hasUpdate = Boolean(checkResult?.has_update);
  const canSelfUpdate = Boolean(info?.can_self_update);
  const hasDesktopAsset = Boolean(checkResult?.desktop_asset_url);

  const isDesktopAssetPending = Boolean(
    isDesktopRuntime &&
      hasUpdate &&
      !hasStagedNewer &&
      !canSelfUpdate &&
      !hasDesktopAsset
  );

  const latestAssetSize = isDesktopRuntime
    ? checkResult?.desktop_asset_size || undefined
    : checkResult?.asset_size || checkResult?.desktop_asset_size || undefined;

  const defaultReleaseFallback = isLite
    ? fallbackReleasesUrl
    : `${fallbackReleasesUrl}/latest`;
  let latestDownloadUrl = defaultReleaseFallback;
  if (checkResult?.latest_version) {
    if (isDesktopRuntime) {
      if (checkResult.desktop_asset_url) {
        latestDownloadUrl = checkResult.desktop_asset_url;
      } else {
        latestDownloadUrl = checkResult.release_url || fallbackReleasesUrl;
      }
    } else if (checkResult.direct_download_url) {
      latestDownloadUrl = checkResult.direct_download_url;
    } else if (checkResult.asset_url) {
      latestDownloadUrl = checkResult.asset_url;
    } else if (checkResult.asset_name) {
      const dlTag =
        isLite &&
        !checkResult.latest_version
          .toLowerCase()
          .startsWith(ONLYIN_RELEASE_TAG_PREFIX)
          ? `${ONLYIN_RELEASE_TAG_PREFIX}${checkResult.latest_version}`
          : checkResult.latest_version;
      latestDownloadUrl = `${fallbackReleasesUrl}/download/${dlTag}/${checkResult.asset_name}`;
    } else {
      latestDownloadUrl = checkResult.release_url || defaultReleaseFallback;
    }
  }

  let primaryActionMode: UpdatePrimaryActionMode;
  if (canSelfUpdate) {
    primaryActionMode = 'self_update';
  } else if (isDesktopAssetPending) {
    primaryActionMode = 'desktop_asset_pending';
  } else if (isDesktopRuntime) {
    primaryActionMode = 'desktop_manual_download';
  } else {
    primaryActionMode = 'cli_command';
  }

  const showCliCommandSection = Boolean(
    !isDesktopRuntime &&
      info?.upgrade_command &&
      (!canSelfUpdate || hasError)
  );

  return {
    isDesktopRuntime,
    isDesktopAssetPending,
    latestAssetSize,
    latestDownloadUrl,
    primaryActionMode,
    showCliCommandSection,
  };
}
