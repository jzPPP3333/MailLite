import assert from 'node:assert/strict';
import {
  checkGitHubReleaseFromBrowser,
  extractSemVerFromReleaseTag,
  getLocalizedUpdateSourceName,
  GITHUB_RELEASES_API_URL,
  isReleaseTagForEdition,
  isTrustedOfficialGitHubUrl,
  OFFICIAL_RELEASES_URL,
  resolveUpdateChecksumNotice,
  resolveUpdateModalDisplay,
  sanitizeHttpsExternalUrl,
  sanitizeOfficialDownloadUrl,
  sanitizeOfficialGitHubUrl,
  type UpdateRuntimeInfo,
} from '../src/utils/updateRelease.ts';

// 1. 官方 GitHub URL 白名单严格校验
{
  assert.equal(
    isTrustedOfficialGitHubUrl(
      'https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.5'
    ),
    true
  );
  assert.equal(
    isTrustedOfficialGitHubUrl(
      'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/MailLite-Lite-v1.3.5-macos-arm64.dmg'
    ),
    true
  );
  // 拒绝钓鱼域、伪造路径、http、userinfo、控制字符
  assert.equal(
    isTrustedOfficialGitHubUrl(
      'https://evil.example.com/jzPPP3333/MailLite/releases/tag/v1.3.5'
    ),
    false
  );
  assert.equal(
    isTrustedOfficialGitHubUrl(
      'https://github.com/otheruser/MailLite/releases/tag/v1.3.5'
    ),
    false
  );
  assert.equal(
    isTrustedOfficialGitHubUrl(
      'http://github.com/jzPPP3333/MailLite/releases/tag/v1.3.5'
    ),
    false
  );
  assert.equal(
    isTrustedOfficialGitHubUrl(
      'https://user:pass@github.com/jzPPP3333/MailLite/releases/tag/v1.3.5'
    ),
    false
  );
  assert.equal(
    sanitizeOfficialGitHubUrl('javascript:alert(1)'),
    OFFICIAL_RELEASES_URL
  );
  assert.equal(
    sanitizeOfficialDownloadUrl(
      'https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.5'
    ),
    ''
  );
  assert.equal(
    sanitizeHttpsExternalUrl('javascript:alert(1)'),
    OFFICIAL_RELEASES_URL
  );
}

// 2. 双语源名称与诚实安全校验文案
{
  assert.equal(
    getLocalizedUpdateSourceName({ id: 'github', name: 'GitHub 官方源' }, true),
    'GitHub Official'
  );
  assert.equal(
    getLocalizedUpdateSourceName({ id: 'ghfast', name: 'GHFast 镜像' }, true),
    'GHFast Mirror Proxy'
  );
  assert.equal(
    getLocalizedUpdateSourceName({ id: 'custom_1', name: '自建源' }, true),
    '自建源'
  );

  const officialNotice = resolveUpdateChecksumNotice({
    isLite: false,
    sourceId: 'github',
    isEn: false,
  });
  assert.ok(officialNotice.includes('直连下载并校验'));

  const mirrorCrossNotice = resolveUpdateChecksumNotice({
    isLite: false,
    sourceId: 'ghfast',
    checksumSource: 'official',
    isEn: false,
  });
  assert.ok(mirrorCrossNotice.includes('优先向 GitHub 官方源交叉拉取'));

  const mirrorFallbackNotice = resolveUpdateChecksumNotice({
    isLite: false,
    sourceId: 'ghfast',
    checksumSource: 'mirror',
    isEn: false,
  });
  assert.ok(!mirrorFallbackNotice.includes('官方源交叉'));
}

// 3. OnlyIn 纯收件版浏览器直查：同仓双轨 onlyin-v* 前缀隔离、白名单清洗与超时拦截
const runtime: UpdateRuntimeInfo = {
  current_version: 'v1.3.4',
  edition: 'lite',
  os: 'darwin',
  arch: 'arm64',
  install_method: 'desktop',
  can_self_update: false,
  upgrade_command: 'brew update && brew upgrade maillite-onlyin',
};

{
  assert.equal(isReleaseTagForEdition('onlyin-v1.4.0', 'lite'), true);
  assert.equal(isReleaseTagForEdition('v1.3.23', 'lite'), false);
  assert.equal(isReleaseTagForEdition('v1.3.23', 'full'), true);
  assert.equal(isReleaseTagForEdition('onlyin-v1.4.0', 'full'), false);
  assert.equal(extractSemVerFromReleaseTag('onlyin-v1.4.0', 'lite'), 'v1.4.0');

  const cancelled = new AbortController();
  cancelled.abort();
  let calls = 0;
  await assert.rejects(
    checkGitHubReleaseFromBrowser(runtime, {
      signal: cancelled.signal,
      fetchImpl: async () => {
        calls++;
        return Response.json([]);
      },
    }),
    { name: 'AbortError' }
  );
  assert.equal(calls, 0);

  const result = await checkGitHubReleaseFromBrowser(runtime, {
    locale: 'en',
    fetchImpl: (async (input, init) => {
      assert.equal(input, GITHUB_RELEASES_API_URL);
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.referrerPolicy, 'no-referrer');
      return new Response(
        JSON.stringify([
          {
            tag_name: 'v1.3.23',
            name: 'MailLite v1.3.23',
            body: 'Full release should be ignored by OnlyIn track',
            html_url: 'https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.23',
            published_at: '2026-12-28T11:21:31Z',
            assets: [],
          },
          {
            tag_name: 'onlyin-v1.3.5',
            name: 'MailLite OnlyIn v1.3.5',
            body: 'Release notes',
            html_url: 'https://evil.example.com/phishing',
            published_at: '2026-12-09T04:00:00Z',
            assets: [
              {
                name: 'MailLite-OnlyIn-v1.3.5-macos-arm64.dmg',
                size: 1024,
                browser_download_url:
                  'https://evil.example.com/malware.dmg',
              },
              {
                name: 'maillite-onlyin-v1.3.5-darwin-arm64.tar.gz',
                size: 512,
                browser_download_url:
                  'https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.5/maillite-onlyin-v1.3.5-darwin-arm64.tar.gz',
              },
            ],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  assert.equal(result.has_update, true);
  assert.equal(result.latest_version, 'v1.3.5');
  assert.equal(result.releases?.length, 1);
  assert.equal(
    result.release_url,
    'https://github.com/jzPPP3333/MailLite/releases/tag/onlyin-v1.3.5',
    '非法 html_url 必须回退至主仓 onlyin-v* 固定 tag 页'
  );
  assert.equal(
    result.desktop_asset_url,
    undefined,
    '非官方域名 desktop 下载链接必须被过滤'
  );
  assert.equal(
    result.direct_download_url,
    'https://github.com/jzPPP3333/MailLite/releases/tag/onlyin-v1.3.5',
    '桌面端缺失桌面安装包时，直链必须回退到 Release 页面而不能错指 CLI 压缩包'
  );
  assert.equal(
    result.asset_url,
    'https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.5/maillite-onlyin-v1.3.5-darwin-arm64.tar.gz'
  );
  assert.equal(result.source_id, 'github');
  assert.equal(result.checksum_source, 'official');
}

{
  let timedOut = false;
  try {
    await checkGitHubReleaseFromBrowser(runtime, {
      locale: 'zh',
      timeoutMs: 25,
      fetchImpl: ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })) as typeof fetch,
    });
  } catch (err) {
    timedOut = err instanceof Error && err.message.includes('超时');
  }
  assert.equal(timedOut, true, '浏览器直查必须在超时后自动中止并报错');
}

// 4. Full 单版本双轨兼容：支持无 -Full / -full 前缀简洁资产名及合并 SHA256SUMS.txt 回退
{
  const fullDesktopRuntime: UpdateRuntimeInfo = {
    current_version: 'v1.3.8',
    edition: 'full',
    os: 'darwin',
    arch: 'arm64',
    install_method: 'desktop',
    can_self_update: true,
    upgrade_command: 'https://github.com/jzPPP3333/MailLite/releases/latest',
  };

  const streamlinedRes = await checkGitHubReleaseFromBrowser(
    fullDesktopRuntime,
    {
      locale: 'zh',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify([
            {
              tag_name: 'v1.4.0',
              name: 'MailLite v1.4.0',
              body: 'Streamlined release',
              html_url:
                'https://github.com/jzPPP3333/MailLite/releases/tag/v1.4.0',
              published_at: '2026-12-10T00:00:00Z',
              assets: [
                {
                  name: 'MailLite-v1.4.0-macos-arm64.dmg',
                  size: 2048,
                  browser_download_url:
                    'https://github.com/jzPPP3333/MailLite/releases/download/v1.4.0/MailLite-v1.4.0-macos-arm64.dmg',
                },
                {
                  name: 'maillite-v1.4.0-darwin-arm64.tar.gz',
                  size: 1024,
                  browser_download_url:
                    'https://github.com/jzPPP3333/MailLite/releases/download/v1.4.0/maillite-v1.4.0-darwin-arm64.tar.gz',
                },
                {
                  name: 'SHA256SUMS.txt',
                  size: 256,
                  browser_download_url:
                    'https://github.com/jzPPP3333/MailLite/releases/download/v1.4.0/SHA256SUMS.txt',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch,
    }
  );

  assert.equal(
    streamlinedRes.desktop_asset_name,
    'MailLite-v1.4.0-macos-arm64.dmg'
  );
  assert.equal(
    streamlinedRes.asset_name,
    'maillite-v1.4.0-darwin-arm64.tar.gz'
  );
  assert.equal(
    streamlinedRes.desktop_checksums_url,
    'https://github.com/jzPPP3333/MailLite/releases/download/v1.4.0/SHA256SUMS.txt'
  );
}

// 5. 更新弹窗状态推导：桌面端空窗期不误显「升级命令」且不回退 CLI 体积与直链
{
  const releasePage = 'https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.15';
  const pendingDesktop = resolveUpdateModalDisplay({
    info: {
      install_method: 'desktop',
      can_self_update: false,
      upgrade_command: 'https://github.com/jzPPP3333/MailLite/releases/latest',
    },
    checkResult: {
      latest_version: 'v1.3.15',
      has_update: true,
      release_url: releasePage,
      asset_name: 'maillite-full-v1.3.15-darwin-arm64.tar.gz',
      asset_url: 'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-darwin-arm64.tar.gz',
      asset_size: 7246664,
      desktop_asset_name: 'MailLite-Full-v1.3.15-macos-arm64.dmg',
      desktop_asset_url: undefined,
      desktop_asset_size: 0,
      direct_download_url: releasePage,
    },
  });
  assert.equal(pendingDesktop.isDesktopAssetPending, true);
  assert.equal(pendingDesktop.primaryActionMode, 'desktop_asset_pending');
  assert.equal(pendingDesktop.latestAssetSize, undefined);
  assert.equal(pendingDesktop.latestDownloadUrl, releasePage);
  assert.equal(pendingDesktop.showCliCommandSection, false);

  const readyDesktop = resolveUpdateModalDisplay({
    info: {
      install_method: 'desktop',
      can_self_update: true,
      upgrade_command: 'https://github.com/jzPPP3333/MailLite/releases/latest',
    },
    checkResult: {
      latest_version: 'v1.3.15',
      has_update: true,
      release_url: releasePage,
      asset_size: 7246664,
      desktop_asset_name: 'MailLite-Full-v1.3.15-macos-arm64.dmg',
      desktop_asset_url: 'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/MailLite-Full-v1.3.15-macos-arm64.dmg',
      desktop_asset_size: 18_500_000,
      direct_download_url: 'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/MailLite-Full-v1.3.15-macos-arm64.dmg',
    },
  });
  assert.equal(readyDesktop.isDesktopAssetPending, false);
  assert.equal(readyDesktop.primaryActionMode, 'self_update');
  assert.equal(readyDesktop.latestAssetSize, 18_500_000);
  assert.equal(
    readyDesktop.latestDownloadUrl,
    'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/MailLite-Full-v1.3.15-macos-arm64.dmg'
  );
  assert.equal(readyDesktop.showCliCommandSection, false);

  const readonlyDesktop = resolveUpdateModalDisplay({
    info: {
      install_method: 'desktop',
      can_self_update: false,
      upgrade_command: 'https://github.com/jzPPP3333/MailLite/releases/latest',
    },
    checkResult: {
      latest_version: 'v1.3.15',
      has_update: true,
      release_url: releasePage,
      desktop_asset_url: 'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/MailLite-Full-v1.3.15-macos-arm64.dmg',
      desktop_asset_size: 18_500_000,
    },
  });
  assert.equal(readonlyDesktop.isDesktopAssetPending, false);
  assert.equal(readonlyDesktop.primaryActionMode, 'desktop_manual_download');
  assert.equal(readonlyDesktop.showCliCommandSection, false);

  const homebrewCli = resolveUpdateModalDisplay({
    info: {
      install_method: 'homebrew',
      can_self_update: false,
      upgrade_command: 'brew update && brew upgrade maillite',
    },
    checkResult: {
      latest_version: 'v1.3.15',
      has_update: true,
      release_url: releasePage,
      asset_name: 'maillite-full-v1.3.15-darwin-arm64.tar.gz',
      asset_url: 'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-darwin-arm64.tar.gz',
      asset_size: 7246664,
      direct_download_url: 'https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-darwin-arm64.tar.gz',
    },
  });
  assert.equal(homebrewCli.primaryActionMode, 'cli_command');
  assert.equal(homebrewCli.showCliCommandSection, true);
  assert.equal(homebrewCli.latestAssetSize, 7246664);
}

console.log('updateRelease tests passed.');
