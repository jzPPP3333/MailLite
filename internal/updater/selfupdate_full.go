//go:build !lite

package updater

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/net/proxy"
)

const (
	DefaultAPIBaseURL = "https://api.github.com"
	DefaultRepo       = "jzPPP3333/MailLite"
	maxChecksumsBytes = 128 * 1024
	maxArchiveBytes   = 96 * 1024 * 1024
)

// ReleaseCheckResult 返回手动检查更新的完整比对结果
type ReleaseCheckResult struct {
	RuntimeInfo
	LatestVersion string `json:"latest_version"`
	ReleaseName   string `json:"release_name"`
	ReleaseNotes  string `json:"release_notes"`
	ReleaseURL    string `json:"release_url"`
	PublishedAt   string `json:"published_at"`
	HasUpdate     bool   `json:"has_update"`
	AssetName     string `json:"asset_name,omitempty"`
	AssetURL      string `json:"asset_url,omitempty"`
	AssetSize     int64  `json:"asset_size,omitempty"`
	ChecksumsURL  string `json:"checksums_url,omitempty"`
}

type githubReleaseResp struct {
	TagName     string `json:"tag_name"`
	Name        string `json:"name"`
	Body        string `json:"body"`
	HTMLURL     string `json:"html_url"`
	PublishedAt string `json:"published_at"`
	Draft       bool   `json:"draft"`
	Prerelease  bool   `json:"prerelease"`
	Assets      []struct {
		Name               string `json:"name"`
		Size               int64  `json:"size"`
		BrowserDownloadURL string `json:"browser_download_url"`
	} `json:"assets"`
}

// CheckOptions 控制版本检查参数
type CheckOptions struct {
	ProxyURL          string
	APIBaseURL        string
	Repo              string
	AllowCustomOrigin bool // 仅单测本地 httptest.Server 开启
}

// ApplyOptions 控制一键验签自更新参数
type ApplyOptions struct {
	CheckOptions
	TargetExecutable string // 为空时默认替换当前 os.Executable()
}

// CheckLatestRelease 手动查询官方 GitHub Releases 最新稳定版并与本地版本比对
func CheckLatestRelease(ctx context.Context, opts CheckOptions) (*ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	base := strings.TrimRight(strings.TrimSpace(opts.APIBaseURL), "/")
	if base == "" {
		base = DefaultAPIBaseURL
	}
	repo := strings.TrimSpace(opts.Repo)
	if repo == "" {
		repo = DefaultRepo
	}

	endpoint := fmt.Sprintf("%s/repos/%s/releases/latest", base, repo)
	if !opts.AllowCustomOrigin {
		if err := validateAllowedGitHubURL(endpoint); err != nil {
			return nil, err
		}
	}

	bodyBytes, err := doGETWithProxyFallback(ctx, endpoint, opts.ProxyURL, 2*1024*1024, 15*time.Second, opts.AllowCustomOrigin)
	if err != nil {
		return nil, fmt.Errorf("连接 GitHub Releases 失败: %w", err)
	}

	var rel githubReleaseResp
	if err := json.Unmarshal(bodyBytes, &rel); err != nil {
		return nil, fmt.Errorf("解析 GitHub Release 响应失败: %w", err)
	}
	if strings.TrimSpace(rel.TagName) == "" {
		return nil, errors.New("未获取到有效的最新版本号")
	}

	latestTag := NormalizeTag(rel.TagName)
	expectedAsset := ExpectedAssetName(rt.Edition, latestTag, rt.OS, rt.Arch)
	safeReleaseURL := strings.TrimSpace(rel.HTMLURL)
	if safeReleaseURL != "" && !opts.AllowCustomOrigin {
		if validateAllowedGitHubURL(safeReleaseURL) != nil {
			safeReleaseURL = "https://github.com/jzPPP3333/MailLite/releases/latest"
		}
	}

	res := &ReleaseCheckResult{
		RuntimeInfo:   rt,
		LatestVersion: latestTag,
		ReleaseName:   strings.TrimSpace(rel.Name),
		ReleaseNotes:  rel.Body,
		ReleaseURL:    safeReleaseURL,
		PublishedAt:   rel.PublishedAt,
		HasUpdate:     CompareSemVer(rt.CurrentVersion, latestTag) < 0,
		AssetName:     expectedAsset,
	}

	for _, a := range rel.Assets {
		switch a.Name {
		case expectedAsset:
			res.AssetURL = a.BrowserDownloadURL
			res.AssetSize = a.Size
		case "SHA256SUMS.txt":
			res.ChecksumsURL = a.BrowserDownloadURL
		}
	}

	// 若当前 Release 尚未构建对应架构包或缺少 SHA256SUMS.txt，则禁用自动替换按钮以保证安全
	if res.AssetURL == "" || res.ChecksumsURL == "" {
		res.CanSelfUpdate = false
	}

	return res, nil
}

// ApplySelfUpdate 执行「查询最新版 -> 下载 SHA256SUMS.txt -> 下载发行包并强校验哈希 -> 解压原子替换二进制」闭环
func ApplySelfUpdate(ctx context.Context, opts ApplyOptions) (*ReleaseCheckResult, error) {
	checkRes, err := CheckLatestRelease(ctx, opts.CheckOptions)
	if err != nil {
		return nil, err
	}
	if !checkRes.HasUpdate {
		return checkRes, nil
	}

	exePath := strings.TrimSpace(opts.TargetExecutable)
	if exePath == "" {
		if checkRes.InstallMethod != InstallStandalone {
			return nil, fmt.Errorf("当前安装方式为 %s，不支持原地覆盖可执行文件，请使用推荐命令升级：%s", checkRes.InstallMethod, checkRes.UpgradeCommand)
		}
		rawExe, eErr := os.Executable()
		if eErr != nil {
			return nil, fmt.Errorf("定位当前可执行文件失败: %w", eErr)
		}
		if resolved, rErr := filepath.EvalSymlinks(rawExe); rErr == nil && resolved != "" {
			exePath = resolved
		} else {
			exePath = rawExe
		}
	}

	if checkRes.AssetURL == "" || checkRes.ChecksumsURL == "" {
		return nil, fmt.Errorf("最新版本 %s 缺少当前平台安装包 (%s) 或官方 SHA256SUMS.txt，无法自动验证安装", checkRes.LatestVersion, checkRes.AssetName)
	}
	if !opts.AllowCustomOrigin {
		if err := validateAllowedGitHubURL(checkRes.ChecksumsURL); err != nil {
			return nil, err
		}
		if err := validateAllowedGitHubURL(checkRes.AssetURL); err != nil {
			return nil, err
		}
	}

	// 1. 拉取并解析官方 SHA256SUMS.txt
	sumBytes, err := doGETWithProxyFallback(ctx, checkRes.ChecksumsURL, opts.ProxyURL, maxChecksumsBytes, 20*time.Second, opts.AllowCustomOrigin)
	if err != nil {
		return nil, fmt.Errorf("下载官方 SHA256SUMS.txt 失败: %w", err)
	}
	expectedHex, err := ParseExpectedSHA256(string(sumBytes), checkRes.AssetName)
	if err != nil {
		return nil, err
	}

	// 2. 下载目标平台压缩包并在内存中强校验 SHA-256
	archiveBytes, err := doGETWithProxyFallback(ctx, checkRes.AssetURL, opts.ProxyURL, maxArchiveBytes, 3*time.Minute, opts.AllowCustomOrigin)
	if err != nil {
		return nil, fmt.Errorf("下载更新包 %s 失败: %w", checkRes.AssetName, err)
	}
	actualSum := sha256.Sum256(archiveBytes)
	actualHex := hex.EncodeToString(actualSum[:])
	if subtle.ConstantTimeCompare([]byte(strings.ToLower(actualHex)), []byte(strings.ToLower(expectedHex))) != 1 {
		return nil, fmt.Errorf("SHA-256 完整性校验失败（期望 %s，实际 %s），已中止更新", expectedHex, actualHex)
	}

	// 3. 从验签通过的压缩包提取可执行文件
	expectedBin := ExpectedBinaryNameInArchive(checkRes.Edition, checkRes.OS, checkRes.Arch)
	binBytes, err := extractVerifiedBinary(archiveBytes, checkRes.AssetName, expectedBin)
	if err != nil {
		return nil, err
	}

	// 4. 在目标可执行文件同目录写入临时文件并原子替换（附带失败自动回滚）
	targetDir := filepath.Dir(exePath)
	tmpFile, err := os.CreateTemp(targetDir, ".maillite-upgrade-*.tmp")
	if err != nil {
		return nil, fmt.Errorf("当前安装目录 %s 无写入权限，请改用终端升级命令: %w", targetDir, err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := func() { _ = os.Remove(tmpPath) }

	if _, err := tmpFile.Write(binBytes); err != nil {
		_ = tmpFile.Close()
		cleanupTmp()
		return nil, fmt.Errorf("写入新版本二进制失败: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		cleanupTmp()
		return nil, fmt.Errorf("同步新版本文件落盘失败: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		cleanupTmp()
		return nil, err
	}
	if err := ensureExecutableMode(tmpPath); err != nil {
		cleanupTmp()
		return nil, fmt.Errorf("设置可执行权限失败: %w", err)
	}

	backupPath := exePath + ".old"
	_ = os.Remove(backupPath)
	hadOriginal := false
	if _, statErr := os.Stat(exePath); statErr == nil {
		if err := os.Rename(exePath, backupPath); err != nil {
			cleanupTmp()
			return nil, fmt.Errorf("备份原可执行文件失败: %w", err)
		}
		hadOriginal = true
	}

	if err := os.Rename(tmpPath, exePath); err != nil {
		if hadOriginal {
			_ = os.Rename(backupPath, exePath)
		}
		cleanupTmp()
		return nil, fmt.Errorf("原子替换可执行文件失败（已回滚原版本）: %w", err)
	}

	// Unix 下可立即移除 .old 备份；Windows 若运行中句柄占用则忽略并在下次启动自动清理
	_ = os.Remove(backupPath)

	return checkRes, nil
}

// ParseExpectedSHA256 从 SHA256SUMS.txt 文本中提取指定文件名的 64 位十六进制 SHA-256
func ParseExpectedSHA256(checksumsText, assetName string) (string, error) {
	for _, rawLine := range strings.Split(checksumsText, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		hashCandidate := strings.ToLower(strings.TrimSpace(fields[0]))
		fileCandidate := strings.TrimPrefix(strings.TrimSpace(fields[len(fields)-1]), "*")
		fileCandidate = filepath.Base(fileCandidate)
		if fileCandidate == assetName {
			if len(hashCandidate) != 64 {
				return "", fmt.Errorf("SHA256SUMS.txt 中 %s 的哈希长度异常", assetName)
			}
			if _, err := hex.DecodeString(hashCandidate); err != nil {
				return "", fmt.Errorf("SHA256SUMS.txt 中 %s 的哈希格式非法", assetName)
			}
			return hashCandidate, nil
		}
	}
	return "", fmt.Errorf("官方 SHA256SUMS.txt 中未找到 %s 的校验记录", assetName)
}

func extractVerifiedBinary(archiveBytes []byte, assetName, expectedBin string) ([]byte, error) {
	if strings.HasSuffix(strings.ToLower(assetName), ".zip") {
		zr, err := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
		if err != nil {
			return nil, fmt.Errorf("解压更新包 (.zip) 失败: %w", err)
		}
		for _, f := range zr.File {
			if f.FileInfo().IsDir() || f.Mode()&os.ModeSymlink != 0 {
				continue
			}
			cleanEntry := filepath.Base(filepath.ToSlash(f.Name))
			if cleanEntry == expectedBin {
				rc, err := f.Open()
				if err != nil {
					return nil, err
				}
				defer rc.Close()
				data, err := io.ReadAll(io.LimitReader(rc, maxArchiveBytes+1))
				if err != nil {
					return nil, err
				}
				if int64(len(data)) > maxArchiveBytes {
					return nil, errors.New("解压后可执行文件体积超出安全上限")
				}
				if len(data) == 0 {
					return nil, errors.New("更新包内可执行文件为空")
				}
				return data, nil
			}
		}
		return nil, fmt.Errorf("更新包 %s 中未找到目标可执行文件 %s", assetName, expectedBin)
	}

	gz, err := gzip.NewReader(bytes.NewReader(archiveBytes))
	if err != nil {
		return nil, fmt.Errorf("解压更新包 (.tar.gz) 失败: %w", err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("读取 tar 归档条目失败: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		if filepath.Base(filepath.ToSlash(hdr.Name)) == expectedBin {
			data, err := io.ReadAll(io.LimitReader(tr, maxArchiveBytes+1))
			if err != nil {
				return nil, err
			}
			if int64(len(data)) > maxArchiveBytes {
				return nil, errors.New("解压后可执行文件体积超出安全上限")
			}
			if len(data) == 0 {
				return nil, errors.New("更新包内可执行文件为空")
			}
			return data, nil
		}
	}
	return nil, fmt.Errorf("更新包 %s 中未找到目标可执行文件 %s", assetName, expectedBin)
}

func validateAllowedGitHubURL(rawURL string) error {
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("非法更新地址: %w", err)
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return fmt.Errorf("安全策略拒绝非 HTTPS 更新源: %s", u.Scheme)
	}
	host := strings.ToLower(u.Hostname())
	if host == "github.com" ||
		host == "api.github.com" ||
		strings.HasSuffix(host, ".github.com") ||
		strings.HasSuffix(host, ".githubusercontent.com") {
		return nil
	}
	return fmt.Errorf("安全策略拒绝非官方 GitHub 域名更新源: %s", host)
}

func doGETWithProxyFallback(ctx context.Context, targetURL, proxyURL string, maxBytes int64, timeout time.Duration, allowCustomOrigin bool) ([]byte, error) {
	trimmedProxy := strings.TrimSpace(proxyURL)
	if trimmedProxy != "" {
		data, err := doSingleGET(ctx, targetURL, trimmedProxy, maxBytes, timeout, allowCustomOrigin)
		if err == nil {
			return data, nil
		}
		// 若本地配置的代理暂时未开启，自动平滑回退至直连重试一次
	}
	return doSingleGET(ctx, targetURL, "", maxBytes, timeout, allowCustomOrigin)
}

func doSingleGET(ctx context.Context, targetURL, proxyURL string, maxBytes int64, timeout time.Duration, allowCustomOrigin bool) ([]byte, error) {
	client, err := buildHTTPClient(proxyURL, timeout, allowCustomOrigin)
	if err != nil {
		return nil, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "MailLite-Updater/"+NormalizeTag(DetectRuntimeEnv().CurrentVersion))

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("响应体积超出安全上限 (%d bytes)", maxBytes)
	}
	return data, nil
}

func buildHTTPClient(proxyURL string, timeout time.Duration, allowCustomOrigin bool) (*http.Client, error) {
	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	transport := &http.Transport{
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
	}

	if trimmed := strings.TrimSpace(proxyURL); trimmed != "" {
		u, err := url.Parse(trimmed)
		if err != nil {
			return nil, fmt.Errorf("无效代理地址 %q: %w", trimmed, err)
		}
		switch strings.ToLower(u.Scheme) {
		case "socks5", "socks5h":
			var auth *proxy.Auth
			if u.User != nil {
				pwd, _ := u.User.Password()
				auth = &proxy.Auth{User: u.User.Username(), Password: pwd}
			}
			socksDialer, err := proxy.SOCKS5("tcp", u.Host, auth, dialer)
			if err != nil {
				return nil, err
			}
			if cd, ok := socksDialer.(proxy.ContextDialer); ok {
				transport.DialContext = cd.DialContext
			} else {
				transport.DialContext = func(_ context.Context, network, addr string) (net.Conn, error) {
					return socksDialer.Dial(network, addr)
				}
			}
		case "http", "https":
			transport.Proxy = http.ProxyURL(u)
		}
	}

	return &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 6 {
				return errors.New("重定向次数过多")
			}
			if !allowCustomOrigin {
				return validateAllowedGitHubURL(req.URL.String())
			}
			return nil
		},
	}, nil
}
