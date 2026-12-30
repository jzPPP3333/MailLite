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
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/httputil"
)

const (
	DefaultAPIBaseURL     = "https://api.github.com"
	DefaultWebBaseURL     = "https://github.com"
	DefaultRepo           = "jzPPP3333/MailLite"
	maxChecksumsBytes     = 256 * 1024
	maxArchiveBytes       = 96 * 1024 * 1024
	maxDesktopBundleBytes = 180 * 1024 * 1024
	maxReleasesListed     = 12
	maxReleasesFetched    = 30
)

// ReleaseItem 表示单个官方正式版本的元信息与各形态下载地址
type ReleaseItem struct {
	Version             string `json:"version"`
	Name                string `json:"name"`
	PublishedAt         string `json:"published_at"`
	ReleaseURL          string `json:"release_url"`
	ReleaseNotes        string `json:"release_notes"`
	AssetName           string `json:"asset_name,omitempty"`
	AssetURL            string `json:"asset_url,omitempty"`
	AssetSize           int64  `json:"asset_size,omitempty"`
	ChecksumsURL        string `json:"checksums_url,omitempty"`
	DesktopAssetName    string `json:"desktop_asset_name,omitempty"`
	DesktopAssetURL     string `json:"desktop_asset_url,omitempty"`
	DesktopAssetSize    int64  `json:"desktop_asset_size,omitempty"`
	DesktopChecksumsURL string `json:"desktop_checksums_url,omitempty"`
	DirectDownloadURL   string `json:"direct_download_url,omitempty"`
	IsCurrent           bool   `json:"is_current"`
	IsLatest            bool   `json:"is_latest"`
}

// ReleaseCheckResult 返回检查更新的完整比对结果（包含最新正式版元信息及本地暂存包状态）
type ReleaseCheckResult struct {
	RuntimeInfo
	SourceID            string            `json:"source_id"`
	SourceName          string            `json:"source_name"`
	ChecksumSource      string            `json:"checksum_source,omitempty"`
	LatestVersion       string            `json:"latest_version"`
	ReleaseName         string            `json:"release_name"`
	ReleaseNotes        string            `json:"release_notes"`
	ReleaseURL          string            `json:"release_url"`
	PublishedAt         string            `json:"published_at"`
	HasUpdate           bool              `json:"has_update"`
	AssetName           string            `json:"asset_name,omitempty"`
	AssetURL            string            `json:"asset_url,omitempty"`
	AssetSize           int64             `json:"asset_size,omitempty"`
	ChecksumsURL        string            `json:"checksums_url,omitempty"`
	DesktopAssetName    string            `json:"desktop_asset_name,omitempty"`
	DesktopAssetURL     string            `json:"desktop_asset_url,omitempty"`
	DesktopAssetSize    int64             `json:"desktop_asset_size,omitempty"`
	DesktopChecksumsURL string            `json:"desktop_checksums_url,omitempty"`
	DirectDownloadURL   string            `json:"direct_download_url,omitempty"`
	Releases            []ReleaseItem     `json:"releases,omitempty"`
	StagedUpdate        *StagedUpdateInfo `json:"staged_update,omitempty"`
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
	WebBaseURL        string
	Repo              string
	Source            UpdateSource
	DataDir           string
	AllowCustomOrigin bool // 仅单测本地 httptest.Server 开启
}

// ApplyOptions 控制一键验签自更新参数（仅支持向前升级至最新正式版）
type ApplyOptions struct {
	CheckOptions
	TargetExecutable string // 为空时默认替换当前 os.Executable()
	OnProgress       func(UpdateProgress)
}

// UpdateProgress 描述自动更新与一键升级全链路的实时阶段进度
type UpdateProgress struct {
	Active           bool    `json:"active"`
	Cancellable      bool    `json:"cancellable"`
	Mode             string  `json:"mode,omitempty"` // "apply" | "stage" | "auto"
	Phase            string  `json:"phase"`          // "idle" | "checking" | "checksum" | "downloading" | "verifying" | "extracting" | "applying" | "restarting" | "done" | "error" | "cancelled"
	Version          string  `json:"version,omitempty"`
	AssetName        string  `json:"asset_name,omitempty"`
	DownloadedBytes  int64   `json:"downloaded_bytes"`
	TotalBytes       int64   `json:"total_bytes"`
	Percent          float64 `json:"percent"` // 0~100；总大小未知时为 -1
	SpeedBytesPerSec int64   `json:"speed_bytes_per_sec"`
	ETASeconds       int64   `json:"eta_seconds"` // <=0 表示未知或已完成
	Message          string  `json:"message,omitempty"`
	Error            string  `json:"error,omitempty"`
	UpdatedAt        string  `json:"updated_at,omitempty"`
}

// IsCancellableUpdatePhase 判断当前阶段是否允许用户中止下载（进入校验/安装/重启原子阶段后不可取消）
func IsCancellableUpdatePhase(phase string) bool {
	switch phase {
	case "checking", "checksum", "downloading":
		return true
	default:
		return false
	}
}

func emitProgress(opts ApplyOptions, p UpdateProgress) {
	if opts.OnProgress == nil {
		return
	}
	p.Cancellable = IsCancellableUpdatePhase(p.Phase)
	p.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	opts.OnProgress(p)
}

const (
	progressMinReportInterval = 120 * time.Millisecond
	progressMinReportBytes    = 128 * 1024
)

type progressTrackingReader struct {
	src             io.Reader
	opts            ApplyOptions
	base            UpdateProgress
	totalBytes      int64
	downloaded      int64
	startedAt       time.Time
	lastReportAt    time.Time
	lastReportBytes int64
}

func newProgressTrackingReader(src io.Reader, totalBytes int64, opts ApplyOptions, base UpdateProgress) *progressTrackingReader {
	now := time.Now()
	base.Phase = "downloading"
	base.DownloadedBytes = 0
	base.TotalBytes = totalBytes
	if totalBytes > 0 {
		base.Percent = 0
	} else {
		base.Percent = -1
	}
	base.SpeedBytesPerSec = 0
	base.ETASeconds = 0
	r := &progressTrackingReader{
		src:          src,
		opts:         opts,
		base:         base,
		totalBytes:   totalBytes,
		startedAt:    now,
		lastReportAt: now,
	}
	r.emit(now)
	return r
}

func (r *progressTrackingReader) snapshot(now time.Time) UpdateProgress {
	p := r.base
	p.DownloadedBytes = r.downloaded
	p.TotalBytes = r.totalBytes
	if r.totalBytes > 0 {
		pct := float64(r.downloaded) / float64(r.totalBytes) * 100
		if pct < 0 {
			pct = 0
		}
		if pct > 100 {
			pct = 100
		}
		p.Percent = pct
	} else {
		p.Percent = -1
	}
	elapsed := now.Sub(r.startedAt).Seconds()
	var speed int64
	if elapsed > 0 && r.downloaded > 0 {
		speed = int64(float64(r.downloaded) / elapsed)
	}
	p.SpeedBytesPerSec = speed
	if r.totalBytes > r.downloaded && speed > 0 {
		p.ETASeconds = int64(math.Ceil(float64(r.totalBytes-r.downloaded) / float64(speed)))
	} else {
		p.ETASeconds = 0
	}
	return p
}

func (r *progressTrackingReader) emit(now time.Time) {
	p := r.snapshot(now)
	r.lastReportAt = now
	r.lastReportBytes = r.downloaded
	emitProgress(r.opts, p)
}

func (r *progressTrackingReader) Read(p []byte) (int, error) {
	n, err := r.src.Read(p)
	if n > 0 {
		r.downloaded += int64(n)
	}
	now := time.Now()
	switch {
	case errors.Is(err, io.EOF):
		r.emit(now)
	case now.Sub(r.lastReportAt) >= progressMinReportInterval || r.downloaded-r.lastReportBytes >= progressMinReportBytes:
		r.emit(now)
	}
	return n, err
}

func effectiveSource(src UpdateSource) UpdateSource {
	if strings.TrimSpace(src.ID) == "" {
		return BuiltinUpdateSources()[0]
	}
	return src
}

// CheckLatestRelease 仅通过用户所选下载源查询官方 Releases 最新稳定版与近期版本列表（失败绝不自动切换来源）
func CheckLatestRelease(ctx context.Context, opts CheckOptions) (*ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	src := effectiveSource(opts.Source)
	if !src.IsOfficial() {
		normBase, err := ValidateCustomSourceURL(src.BaseURL, opts.AllowCustomOrigin)
		if err != nil {
			return nil, fmt.Errorf("所选下载源无效: %w", err)
		}
		src.BaseURL = normBase
	}

	apiBase := strings.TrimRight(strings.TrimSpace(opts.APIBaseURL), "/")
	if apiBase == "" {
		apiBase = DefaultAPIBaseURL
	}
	webBase := strings.TrimRight(strings.TrimSpace(opts.WebBaseURL), "/")
	if webBase == "" {
		webBase = DefaultWebBaseURL
	}
	repo := strings.TrimSpace(opts.Repo)
	if repo == "" {
		repo = DefaultRepo
	}

	rawReleases, err := fetchReleasesViaSelectedSource(ctx, apiBase, webBase, repo, rt.Edition, src, opts)
	if err != nil {
		return nil, fmt.Errorf("通过「%s」检查更新失败: %w", src.Name, err)
	}
	if len(rawReleases) == 0 {
		return nil, errors.New("未获取到有效的正式版本记录")
	}

	items := make([]ReleaseItem, 0, len(rawReleases))
	for idx, rel := range rawReleases {
		item := buildReleaseItem(rel, rt, webBase, repo, src, opts.AllowCustomOrigin, idx == 0)
		items = append(items, item)
	}
	latest := items[0]

	res := &ReleaseCheckResult{
		RuntimeInfo:         rt,
		SourceID:            src.ID,
		SourceName:          src.Name,
		ChecksumSource:      defaultChecksumSourceForSource(src),
		LatestVersion:       latest.Version,
		ReleaseName:         latest.Name,
		ReleaseNotes:        latest.ReleaseNotes,
		ReleaseURL:          latest.ReleaseURL,
		PublishedAt:         latest.PublishedAt,
		HasUpdate:           CompareSemVer(rt.CurrentVersion, latest.Version) < 0,
		AssetName:           latest.AssetName,
		AssetURL:            latest.AssetURL,
		AssetSize:           latest.AssetSize,
		ChecksumsURL:        latest.ChecksumsURL,
		DesktopAssetName:    latest.DesktopAssetName,
		DesktopAssetURL:     latest.DesktopAssetURL,
		DesktopAssetSize:    latest.DesktopAssetSize,
		DesktopChecksumsURL: latest.DesktopChecksumsURL,
		DirectDownloadURL:   latest.DirectDownloadURL,
		Releases:            items,
	}

	if opts.DataDir != "" {
		if staged := ReadStagedUpdate(opts.DataDir); staged != nil {
			if strings.EqualFold(staged.Edition, rt.Edition) && CompareSemVer(rt.CurrentVersion, staged.Version) < 0 {
				res.StagedUpdate = staged
			}
		}
	}

	// 根据运行形态检查最新版的必需产物与校验清单是否存在
	if rt.InstallMethod == InstallDesktop {
		if res.DesktopAssetURL == "" || res.DesktopChecksumsURL == "" {
			res.CanSelfUpdate = false
		}
	} else {
		if res.AssetURL == "" || res.ChecksumsURL == "" {
			res.CanSelfUpdate = false
		}
	}

	return res, nil
}

func defaultChecksumSourceForSource(src UpdateSource) string {
	if src.IsOfficial() {
		return "official"
	}
	return "official"
}

func isAllowedOfficialRepoURL(rawURL, repo string, requireDownload bool) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.User != nil {
		return false
	}
	if !strings.EqualFold(u.Hostname(), "github.com") {
		return false
	}
	prefix := "/" + strings.Trim(strings.TrimSpace(repo), "/") + "/"
	if requireDownload {
		prefix += "releases/download/"
	}
	return strings.HasPrefix(u.Path, prefix)
}

func containsAssetCandidate(candidates []string, name string) bool {
	for _, c := range candidates {
		if c == name {
			return true
		}
	}
	return false
}

func buildReleaseItem(
	rel githubReleaseResp,
	rt RuntimeInfo,
	webBase, repo string,
	src UpdateSource,
	allowCustomOrigin bool,
	isLatest bool,
) ReleaseItem {
	rawTag := strings.TrimSpace(rel.TagName)
	tag := NormalizeTag(rawTag)
	urlTag := rawTag
	if urlTag == "" {
		urlTag = tag
	}
	expectedBinAsset := ExpectedAssetName(rt.Edition, tag, rt.OS, rt.Arch)
	expectedDesktopAsset := ExpectedDesktopAssetName(rt.Edition, tag, rt.OS, rt.Arch, rt.DesktopPortable)
	binCandidates := CandidateAssetNames(rt.Edition, tag, rt.OS, rt.Arch)
	desktopCandidates := CandidateDesktopAssetNames(rt.Edition, tag, rt.OS, rt.Arch, rt.DesktopPortable)

	safeReleaseURL := strings.TrimSpace(rel.HTMLURL)
	if safeReleaseURL == "" {
		safeReleaseURL = fmt.Sprintf("%s/%s/releases/tag/%s", webBase, repo, urlTag)
	}
	if !allowCustomOrigin && !isAllowedOfficialRepoURL(safeReleaseURL, repo, false) {
		safeReleaseURL = fmt.Sprintf("https://github.com/%s/releases/tag/%s", repo, urlTag)
	}

	item := ReleaseItem{
		Version:          tag,
		Name:             strings.TrimSpace(rel.Name),
		PublishedAt:      rel.PublishedAt,
		ReleaseURL:       safeReleaseURL,
		ReleaseNotes:     rel.Body,
		AssetName:        expectedBinAsset,
		DesktopAssetName: expectedDesktopAsset,
		IsCurrent:        CompareSemVer(rt.CurrentVersion, tag) == 0,
		IsLatest:         isLatest,
	}
	if item.Name == "" {
		if strings.EqualFold(rt.Edition, "lite") {
			item.Name = "MailLite OnlyIn " + tag
		} else {
			item.Name = "MailLite " + tag
		}
	}

	for _, a := range rel.Assets {
		rawAssetURL := strings.TrimSpace(a.BrowserDownloadURL)
		if !allowCustomOrigin && !isAllowedOfficialRepoURL(rawAssetURL, repo, true) {
			continue
		}
		switch {
		case item.AssetURL == "" && containsAssetCandidate(binCandidates, a.Name):
			item.AssetName = a.Name
			item.AssetURL = rewriteDownloadForSource(rawAssetURL, src)
			item.AssetSize = a.Size
		case a.Name == "SHA256SUMS.txt":
			item.ChecksumsURL = rewriteDownloadForSource(rawAssetURL, src)
		case item.DesktopAssetURL == "" && containsAssetCandidate(desktopCandidates, a.Name):
			item.DesktopAssetName = a.Name
			item.DesktopAssetURL = rewriteDownloadForSource(rawAssetURL, src)
			item.DesktopAssetSize = a.Size
		case a.Name == "SHA256SUMS-desktop.txt":
			item.DesktopChecksumsURL = rewriteDownloadForSource(rawAssetURL, src)
		}
	}

	// 若未来版本合并使用单一 SHA256SUMS.txt（无单独 SHA256SUMS-desktop.txt），桌面端自动回退复用统一校验清单
	if item.DesktopChecksumsURL == "" && item.ChecksumsURL != "" {
		item.DesktopChecksumsURL = item.ChecksumsURL
	}

	// 当镜像源通过 releases/latest JSON 或 Atom 降级解析（不含 assets 数组）时，按官方固定发布文件名规则拼装同源直链
	if len(rel.Assets) == 0 {
		dlPrefix := fmt.Sprintf("%s/%s/releases/download/%s", webBase, repo, urlTag)
		item.AssetURL = rewriteDownloadForSource(dlPrefix+"/"+expectedBinAsset, src)
		item.ChecksumsURL = rewriteDownloadForSource(dlPrefix+"/SHA256SUMS.txt", src)
		item.DesktopAssetURL = rewriteDownloadForSource(dlPrefix+"/"+expectedDesktopAsset, src)
		item.DesktopChecksumsURL = rewriteDownloadForSource(dlPrefix+"/SHA256SUMS-desktop.txt", src)
	}

	if rt.InstallMethod == InstallDesktop {
		if item.DesktopAssetURL != "" {
			item.DirectDownloadURL = item.DesktopAssetURL
		} else {
			item.DirectDownloadURL = safeReleaseURL
		}
	} else if item.AssetURL != "" {
		item.DirectDownloadURL = item.AssetURL
	} else if item.DesktopAssetURL != "" {
		item.DirectDownloadURL = item.DesktopAssetURL
	} else {
		item.DirectDownloadURL = safeReleaseURL
	}

	return item
}

func rewriteDownloadForSource(rawURL string, src UpdateSource) string {
	s := strings.TrimSpace(rawURL)
	if s == "" {
		return ""
	}
	rewritten, err := RewriteURLForSource(s, src)
	if err != nil {
		return s
	}
	return rewritten
}

func isReleaseTagForEdition(rawTag, edition string) bool {
	s := strings.TrimSpace(rawTag)
	if s == "" || len(s) > 64 || strings.Contains(s, "..") || strings.ContainsAny(s, "/\\ \t\r\n") {
		return false
	}
	if strings.EqualFold(edition, "lite") {
		if len(s) <= len("onlyin-") || !strings.EqualFold(s[:len("onlyin-")], "onlyin-") {
			return false
		}
		return IsValidSemVerTag(s[len("onlyin-"):])
	}
	return IsValidSemVerTag(s)
}

func fetchReleasesViaSelectedSource(
	ctx context.Context,
	apiBase, webBase, repo, edition string,
	src UpdateSource,
	opts CheckOptions,
) ([]githubReleaseResp, error) {
	isLite := strings.EqualFold(edition, "lite")
	listEndpoint := fmt.Sprintf("%s/repos/%s/releases?per_page=%d", apiBase, repo, maxReleasesFetched)
	latestEndpoint := fmt.Sprintf("%s/repos/%s/releases/latest", apiBase, repo)

	// 1. 优先请求 Releases 列表接口（均经由所选源）
	targetListURL, err := RewriteURLForSource(listEndpoint, src)
	if err != nil {
		return nil, err
	}
	if err := validateRequestURL(targetListURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, err
	}

	var listErr error
	if body, gErr := doGETWithProxyFallback(ctx, targetListURL, opts.ProxyURL, 4*1024*1024, 15*time.Second, src, opts.AllowCustomOrigin, "application/vnd.github+json"); gErr == nil {
		var list []githubReleaseResp
		if jErr := json.Unmarshal(body, &list); jErr == nil {
			stable := filterStableReleasesForEdition(list, edition)
			if len(stable) > 0 {
				return stable, nil
			}
			if isLite {
				return nil, errors.New("未获取到有效的 OnlyIn 正式版本记录 (onlyin-v*)")
			}
		}
	} else {
		listErr = gErr
	}

	// OnlyIn 轨道使用 --latest=false，不可回退查询 /releases/latest（该接口仅返回 Full 最新版）
	if isLite {
		if listErr != nil {
			return nil, listErr
		}
		return nil, errors.New("无法解析 OnlyIn 更新源返回的版本信息")
	}

	// 2. 兼容仅 mock /releases/latest 或列表受限的场景（仍在同一所选源内）
	targetLatestURL, err := RewriteURLForSource(latestEndpoint, src)
	if err != nil {
		return nil, err
	}
	if err := validateRequestURL(targetLatestURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, err
	}

	body, latestErr := doGETWithProxyFallback(ctx, targetLatestURL, opts.ProxyURL, 2*1024*1024, 15*time.Second, src, opts.AllowCustomOrigin, "application/vnd.github+json")
	if latestErr == nil {
		var single githubReleaseResp
		if jErr := json.Unmarshal(body, &single); jErr == nil && !single.Draft && !single.Prerelease && isReleaseTagForEdition(single.TagName, edition) {
			return []githubReleaseResp{single}, nil
		}
	}

	// 3. 若使用第三方镜像源且该镜像仅代理 github.com 而不代理 api.github.com，则仍在同一所选镜像源内通过 github.com/releases/latest 与 releases.atom 解析
	if !src.IsOfficial() {
		if fallbackRels, fbErr := fetchMirrorWebReleases(ctx, webBase, repo, src, opts); fbErr == nil && len(fallbackRels) > 0 {
			return fallbackRels, nil
		}
	}

	if latestErr != nil {
		return nil, latestErr
	}
	return nil, errors.New("无法解析所选更新源返回的版本信息")
}

func filterStableReleases(list []githubReleaseResp) []githubReleaseResp {
	return filterStableReleasesForEdition(list, config.Edition)
}

func filterStableReleasesForEdition(list []githubReleaseResp, edition string) []githubReleaseResp {
	out := make([]githubReleaseResp, 0, len(list))
	for _, r := range list {
		if r.Draft || r.Prerelease || !isReleaseTagForEdition(r.TagName, edition) {
			continue
		}
		out = append(out, r)
		if len(out) >= maxReleasesListed {
			break
		}
	}
	return out
}

var releaseTagPathRe = regexp.MustCompile(`/releases/tag/(v?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)`)

type atomFeed struct {
	Entries []struct {
		Title   string `xml:"title"`
		Updated string `xml:"updated"`
		Link    struct {
			Href string `xml:"href,attr"`
		} `xml:"link"`
	} `xml:"entry"`
}

func fetchMirrorWebReleases(
	ctx context.Context,
	webBase, repo string,
	src UpdateSource,
	opts CheckOptions,
) ([]githubReleaseResp, error) {
	// 通过同一镜像请求 releases.atom 获取最近正式版列表
	atomRawURL := fmt.Sprintf("%s/%s/releases.atom", webBase, repo)
	atomURL, err := RewriteURLForSource(atomRawURL, src)
	if err == nil && validateRequestURL(atomURL, src, opts.AllowCustomOrigin) == nil {
		if body, gErr := doGETWithProxyFallback(ctx, atomURL, opts.ProxyURL, 1024*1024, 15*time.Second, src, opts.AllowCustomOrigin, "application/atom+xml, application/xml, text/xml"); gErr == nil {
			var feed atomFeed
			if xErr := xml.Unmarshal(body, &feed); xErr == nil && len(feed.Entries) > 0 {
				out := make([]githubReleaseResp, 0, len(feed.Entries))
				seen := make(map[string]struct{})
				for _, entry := range feed.Entries {
					tag := ""
					if m := releaseTagPathRe.FindStringSubmatch(entry.Link.Href); len(m) == 2 {
						candidate := strings.TrimSpace(m[1])
						// Atom 流无法直接区分 prerelease，过滤含 '-' 的预发布标签与非法标签
						if !strings.Contains(candidate, "-") && IsValidSemVerTag(candidate) {
							tag = NormalizeTag(candidate)
						}
					}
					if tag == "" {
						continue
					}
					if _, dup := seen[tag]; dup {
						continue
					}
					seen[tag] = struct{}{}
					out = append(out, githubReleaseResp{
						TagName:     tag,
						Name:        strings.TrimSpace(entry.Title),
						HTMLURL:     fmt.Sprintf("%s/%s/releases/tag/%s", webBase, repo, tag),
						PublishedAt: entry.Updated,
					})
					if len(out) >= maxReleasesListed {
						break
					}
				}
				if len(out) > 0 {
					return out, nil
				}
			}
		}
	}

	// 再尝试同一镜像的 /releases/latest (Accept: application/json)
	latestWebRaw := fmt.Sprintf("%s/%s/releases/latest", webBase, repo)
	latestWebURL, err := RewriteURLForSource(latestWebRaw, src)
	if err != nil {
		return nil, err
	}
	if err := validateRequestURL(latestWebURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, err
	}
	body, err := doGETWithProxyFallback(ctx, latestWebURL, opts.ProxyURL, 512*1024, 15*time.Second, src, opts.AllowCustomOrigin, "application/json")
	if err != nil {
		return nil, err
	}
	var brief struct {
		TagName string `json:"tag_name"`
	}
	if jErr := json.Unmarshal(body, &brief); jErr == nil && IsValidSemVerTag(brief.TagName) && !strings.Contains(brief.TagName, "-") {
		tag := NormalizeTag(brief.TagName)
		return []githubReleaseResp{
			{
				TagName: tag,
				Name:    "MailLite " + tag,
				HTMLURL: fmt.Sprintf("%s/%s/releases/tag/%s", webBase, repo, tag),
			},
		}, nil
	}
	if m := releaseTagPathRe.FindSubmatch(body); len(m) == 2 {
		candidate := strings.TrimSpace(string(m[1]))
		if IsValidSemVerTag(candidate) && !strings.Contains(candidate, "-") {
			tag := NormalizeTag(candidate)
			return []githubReleaseResp{
				{
					TagName: tag,
					Name:    "MailLite " + tag,
					HTMLURL: fmt.Sprintf("%s/%s/releases/tag/%s", webBase, repo, tag),
				},
			}, nil
		}
	}
	return nil, errors.New("镜像源未返回可解析的版本标签")
}

func latestReleaseItem(checkRes *ReleaseCheckResult) ReleaseItem {
	if len(checkRes.Releases) > 0 {
		return checkRes.Releases[0]
	}
	return ReleaseItem{
		Version:             checkRes.LatestVersion,
		Name:                checkRes.ReleaseName,
		PublishedAt:         checkRes.PublishedAt,
		ReleaseURL:          checkRes.ReleaseURL,
		ReleaseNotes:        checkRes.ReleaseNotes,
		AssetName:           checkRes.AssetName,
		AssetURL:            checkRes.AssetURL,
		AssetSize:           checkRes.AssetSize,
		ChecksumsURL:        checkRes.ChecksumsURL,
		DesktopAssetName:    checkRes.DesktopAssetName,
		DesktopAssetURL:     checkRes.DesktopAssetURL,
		DesktopAssetSize:    checkRes.DesktopAssetSize,
		DesktopChecksumsURL: checkRes.DesktopChecksumsURL,
	}
}

// fetchChecksumsWithOfficialCrossCheck 获取目标版本的 SHA256SUMS 校验清单：
// - 官方源：直接从官方地址拉取；
// - 第三方镜像源：优先在短超时内向 GitHub 官方源交叉拉取作为信任根，官方不可达时再降级至当前镜像源并诚实标记 checksumSource="mirror"
func fetchChecksumsWithOfficialCrossCheck(
	ctx context.Context,
	checksumsURL string,
	version string,
	isDesktop bool,
	src UpdateSource,
	opts CheckOptions,
) (sumBytes []byte, checksumSource string, err error) {
	if src.IsOfficial() {
		data, gErr := doGETWithProxyFallback(ctx, checksumsURL, opts.ProxyURL, maxChecksumsBytes, 25*time.Second, src, opts.AllowCustomOrigin, "text/plain")
		if gErr != nil {
			return nil, "official", fmt.Errorf("通过「%s」下载校验清单失败: %w", src.Name, gErr)
		}
		return data, "official", nil
	}

	if !opts.AllowCustomOrigin && IsValidSemVerTag(version) {
		repo := strings.TrimSpace(opts.Repo)
		if repo == "" {
			repo = DefaultRepo
		}
		webBase := strings.TrimRight(strings.TrimSpace(opts.WebBaseURL), "/")
		if webBase == "" {
			webBase = DefaultWebBaseURL
		}
		sumCandidates := []string{"SHA256SUMS.txt"}
		if isDesktop {
			sumCandidates = []string{"SHA256SUMS-desktop.txt", "SHA256SUMS.txt"}
		}
		officialSrc := BuiltinUpdateSources()[0]
		for _, sumName := range sumCandidates {
			officialURL := fmt.Sprintf("%s/%s/releases/download/%s/%s", webBase, repo, NormalizeTag(version), sumName)
			if validateAllowedGitHubURL(officialURL) == nil {
				if officialData, oErr := doGETWithProxyFallback(ctx, officialURL, opts.ProxyURL, maxChecksumsBytes, 8*time.Second, officialSrc, false, "text/plain"); oErr == nil && len(officialData) > 0 {
					return officialData, "official", nil
				}
			}
		}
	}

	data, gErr := doGETWithProxyFallback(ctx, checksumsURL, opts.ProxyURL, maxChecksumsBytes, 25*time.Second, src, opts.AllowCustomOrigin, "text/plain")
	if gErr != nil {
		return nil, "mirror", fmt.Errorf("通过「%s」下载校验清单失败: %w", src.Name, gErr)
	}
	return data, "mirror", nil
}

// StageUpdate 通过用户所选下载源下载最新正式版安装包、强制校验 SHA-256 并暂存至本地 updates 目录（供自动更新下次启动安装或立即升级复用）
func StageUpdate(ctx context.Context, opts ApplyOptions) (*StagedUpdateInfo, *ReleaseCheckResult, error) {
	if strings.TrimSpace(opts.DataDir) == "" {
		return nil, nil, errors.New("缺少更新暂存目录 DataDir")
	}
	emitProgress(opts, UpdateProgress{Phase: "checking", Percent: -1})
	checkRes, err := CheckLatestRelease(ctx, opts.CheckOptions)
	if err != nil {
		return nil, nil, err
	}
	if !checkRes.HasUpdate {
		return nil, checkRes, nil
	}
	target := latestReleaseItem(checkRes)
	return stageUpdateWithCheck(ctx, opts, checkRes, target)
}

func stageUpdateWithCheck(
	ctx context.Context,
	opts ApplyOptions,
	checkRes *ReleaseCheckResult,
	target ReleaseItem,
) (*StagedUpdateInfo, *ReleaseCheckResult, error) {
	if strings.TrimSpace(opts.DataDir) == "" {
		return nil, checkRes, errors.New("缺少更新暂存目录 DataDir")
	}
	safeTag, tagErr := SanitizeSafeTag(target.Version)
	if tagErr != nil {
		return nil, checkRes, fmt.Errorf("远端版本标签无效: %w", tagErr)
	}
	target.Version = safeTag

	isDesktop := checkRes.InstallMethod == InstallDesktop
	assetName := target.AssetName
	assetURL := target.AssetURL
	checksumsURL := target.ChecksumsURL
	maxBytes := int64(maxArchiveBytes)
	if isDesktop {
		assetName = target.DesktopAssetName
		assetURL = target.DesktopAssetURL
		checksumsURL = target.DesktopChecksumsURL
		maxBytes = maxDesktopBundleBytes
	}

	if assetName == "" || assetURL == "" || checksumsURL == "" {
		return nil, checkRes, fmt.Errorf("版本 %s 缺少当前平台安装包 (%s) 或官方 SHA256SUMS 校验清单", target.Version, assetName)
	}

	src := effectiveSource(opts.Source)
	if err := validateRequestURL(checksumsURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, checkRes, err
	}
	if err := validateRequestURL(assetURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, checkRes, err
	}

	expectedTotalBytes := target.AssetSize
	if isDesktop {
		expectedTotalBytes = target.DesktopAssetSize
	}
	progressBase := UpdateProgress{Version: target.Version, AssetName: assetName}

	// 1. 拉取并解析 SHA256SUMS（镜像源优先向官方源交叉拉取校验基准）
	emitProgress(opts, UpdateProgress{Phase: "checksum", Version: target.Version, AssetName: assetName, Percent: -1})
	sumBytes, checksumSource, err := fetchChecksumsWithOfficialCrossCheck(ctx, checksumsURL, target.Version, isDesktop, src, opts.CheckOptions)
	if err != nil {
		return nil, checkRes, err
	}
	checkRes.ChecksumSource = checksumSource
	expectedHex, err := ParseExpectedSHA256(string(sumBytes), assetName)
	if err != nil {
		return nil, checkRes, err
	}

	// 若本地已暂存同版本同产物、同发行版、且哈希与当前校验基准完全一致，直接复用
	if existing := ReadStagedUpdate(opts.DataDir); existing != nil &&
		CompareSemVer(existing.Version, target.Version) == 0 &&
		existing.AssetName == assetName &&
		strings.EqualFold(existing.Edition, checkRes.Edition) &&
		strings.EqualFold(existing.SHA256, expectedHex) &&
		(existing.SourceID == src.ID || checksumSource == "official") {
		if VerifyStagedFileSHA256(existing) == nil {
			verifiedTotal := expectedTotalBytes
			if fi, statErr := os.Stat(existing.AssetPath); statErr == nil && fi.Size() > 0 {
				verifiedTotal = fi.Size()
			}
			emitProgress(opts, UpdateProgress{
				Phase:           "verifying",
				Version:         target.Version,
				AssetName:       assetName,
				DownloadedBytes: verifiedTotal,
				TotalBytes:      verifiedTotal,
				Percent:         100,
			})
			checkRes.StagedUpdate = existing
			return existing, checkRes, nil
		}
		ClearStagedUpdate(opts.DataDir)
	}

	// 2. 流式下载安装包到 updates/<version>/<assetName> 并实时校验 SHA-256（严格校验目录边界防穿越）
	baseDir := StagedUpdateDir(opts.DataDir)
	stageDir := filepath.Join(baseDir, target.Version)
	if !isPathWithinDir(baseDir, stageDir) {
		return nil, checkRes, errors.New("安全策略拒绝越界的更新暂存目录")
	}
	if err := os.MkdirAll(stageDir, 0o700); err != nil {
		return nil, checkRes, fmt.Errorf("创建更新暂存目录失败: %w", err)
	}
	cleanAssetName := filepath.Base(assetName)
	if cleanAssetName == "" || cleanAssetName == "." || cleanAssetName == ".." {
		return nil, checkRes, errors.New("更新包文件名无效")
	}
	destPath := filepath.Join(stageDir, cleanAssetName)
	if !isPathWithinDir(baseDir, destPath) {
		return nil, checkRes, errors.New("安全策略拒绝越界的更新暂存路径")
	}
	if err := downloadVerifiedToFile(ctx, assetURL, opts.ProxyURL, destPath, expectedHex, maxBytes, 5*time.Minute, src, opts.AllowCustomOrigin, expectedTotalBytes, opts, progressBase); err != nil {
		return nil, checkRes, err
	}
	verifiedTotal := expectedTotalBytes
	if fi, statErr := os.Stat(destPath); statErr == nil && fi.Size() > 0 {
		verifiedTotal = fi.Size()
	}
	emitProgress(opts, UpdateProgress{
		Phase:           "verifying",
		Version:         target.Version,
		AssetName:       assetName,
		DownloadedBytes: verifiedTotal,
		TotalBytes:      verifiedTotal,
		Percent:         100,
	})

	staged := StagedUpdateInfo{
		Version:        target.Version,
		Edition:        checkRes.Edition,
		InstallMethod:  checkRes.InstallMethod,
		AssetName:      cleanAssetName,
		AssetPath:      destPath,
		SHA256:         expectedHex,
		SourceID:       src.ID,
		ChecksumSource: checksumSource,
		DownloadedAt:   time.Now().UTC().Format(time.RFC3339),
		Ready:          true,
	}
	if err := WriteStagedUpdate(opts.DataDir, staged); err != nil {
		return nil, checkRes, fmt.Errorf("保存暂存更新状态失败: %w", err)
	}
	CleanupOldStagedVersions(opts.DataDir, target.Version)
	checkRes.StagedUpdate = &staged
	return &staged, checkRes, nil
}

func tryApplyVerifiedStagedOffline(opts ApplyOptions) (*ReleaseCheckResult, bool, error) {
	if strings.TrimSpace(opts.DataDir) == "" {
		return nil, false, nil
	}
	staged := ReadStagedUpdate(opts.DataDir)
	if staged == nil {
		return nil, false, nil
	}
	rt := DetectRuntimeEnv()
	if !strings.EqualFold(staged.Edition, rt.Edition) {
		return nil, false, nil
	}
	if CompareSemVer(rt.CurrentVersion, staged.Version) >= 0 {
		return nil, false, nil
	}
	verifiedTotal := int64(0)
	if fi, statErr := os.Stat(staged.AssetPath); statErr == nil && fi.Size() > 0 {
		verifiedTotal = fi.Size()
	}
	emitProgress(opts, UpdateProgress{
		Phase:           "verifying",
		Version:         staged.Version,
		AssetName:       staged.AssetName,
		DownloadedBytes: verifiedTotal,
		TotalBytes:      verifiedTotal,
		Percent:         100,
	})
	if err := VerifyStagedFileSHA256(staged); err != nil {
		ClearStagedUpdate(opts.DataDir)
		return nil, true, err
	}

	res := &ReleaseCheckResult{
		RuntimeInfo:    rt,
		SourceID:       staged.SourceID,
		ChecksumSource: staged.ChecksumSource,
		LatestVersion:  staged.Version,
		HasUpdate:      true,
		StagedUpdate:   staged,
	}

	if rt.InstallMethod == InstallDesktop && strings.TrimSpace(opts.TargetExecutable) == "" {
		emitProgress(opts, UpdateProgress{
			Phase:           "applying",
			Version:         staged.Version,
			AssetName:       staged.AssetName,
			DownloadedBytes: verifiedTotal,
			TotalBytes:      verifiedTotal,
			Percent:         100,
		})
		if _, aErr := applyDesktopPackage(staged.AssetPath, rt, opts.DataDir); aErr != nil {
			return nil, true, aErr
		}
		return res, true, nil
	}

	exePath := strings.TrimSpace(opts.TargetExecutable)
	if exePath == "" {
		if rt.InstallMethod != InstallStandalone {
			return nil, false, nil
		}
		rawExe, eErr := os.Executable()
		if eErr != nil {
			return nil, true, fmt.Errorf("定位当前可执行文件失败: %w", eErr)
		}
		if resolved, rErr := filepath.EvalSymlinks(rawExe); rErr == nil && resolved != "" {
			exePath = resolved
		} else {
			exePath = rawExe
		}
	}
	rawArchive, rErr := os.ReadFile(staged.AssetPath)
	if rErr != nil {
		return nil, true, rErr
	}
	expectedBins := CandidateBinaryNamesInArchive(rt.Edition, rt.OS, rt.Arch)
	emitProgress(opts, UpdateProgress{
		Phase:           "extracting",
		Version:         staged.Version,
		AssetName:       staged.AssetName,
		DownloadedBytes: int64(len(rawArchive)),
		TotalBytes:      int64(len(rawArchive)),
		Percent:         100,
	})
	binBytes, exErr := extractVerifiedBinary(rawArchive, staged.AssetName, expectedBins...)
	if exErr != nil {
		return nil, true, exErr
	}
	emitProgress(opts, UpdateProgress{
		Phase:           "applying",
		Version:         staged.Version,
		AssetName:       staged.AssetName,
		DownloadedBytes: int64(len(rawArchive)),
		TotalBytes:      int64(len(rawArchive)),
		Percent:         100,
	})
	if err := atomicReplaceExecutable(exePath, binBytes); err != nil {
		return nil, true, err
	}
	ClearStagedUpdate(opts.DataDir)
	return res, true, nil
}

// ApplySelfUpdate 执行「查询版本 -> 下载校验清单 -> 流式下载并强校验 SHA-256 -> 原子替换/安装」闭环（仅向前升级至最新正式版）
func ApplySelfUpdate(ctx context.Context, opts ApplyOptions) (*ReleaseCheckResult, error) {
	emitProgress(opts, UpdateProgress{Phase: "checking", Percent: -1})
	checkRes, err := CheckLatestRelease(ctx, opts.CheckOptions)
	if err != nil {
		// 离线/断网兜底：若本地已有通过 SHA-256 校验的匹配暂存包，允许直接完成重启安装
		if offlineRes, handled, offErr := tryApplyVerifiedStagedOffline(opts); handled {
			return offlineRes, offErr
		}
		return nil, err
	}
	if !checkRes.HasUpdate {
		return checkRes, nil
	}
	target := latestReleaseItem(checkRes)

	// 桌面客户端升级链路（macOS .dmg / Windows setup & portable / Linux portable）
	if checkRes.InstallMethod == InstallDesktop && strings.TrimSpace(opts.TargetExecutable) == "" {
		dataDir := strings.TrimSpace(opts.DataDir)
		if dataDir == "" {
			if cacheDir, cErr := os.UserCacheDir(); cErr == nil && cacheDir != "" {
				dataDir = filepath.Join(cacheDir, "MailLite")
			} else if tmpDir, tErr := os.MkdirTemp("", "maillite-updates-*"); tErr == nil {
				dataDir = tmpDir
			} else {
				return nil, errors.New("无法创建安全的临时更新目录")
			}
			opts.DataDir = dataDir
		}
		staged, updatedCheck, sErr := stageUpdateWithCheck(ctx, opts, checkRes, target)
		if sErr != nil {
			return nil, sErr
		}
		if staged == nil {
			return updatedCheck, nil
		}
		pkgSize := target.DesktopAssetSize
		if fi, statErr := os.Stat(staged.AssetPath); statErr == nil && fi.Size() > 0 {
			pkgSize = fi.Size()
		}
		emitProgress(opts, UpdateProgress{
			Phase:           "verifying",
			Version:         target.Version,
			AssetName:       staged.AssetName,
			DownloadedBytes: pkgSize,
			TotalBytes:      pkgSize,
			Percent:         100,
		})
		if err := VerifyStagedFileSHA256(staged); err != nil {
			ClearStagedUpdate(opts.DataDir)
			return nil, err
		}
		emitProgress(opts, UpdateProgress{
			Phase:           "applying",
			Version:         target.Version,
			AssetName:       staged.AssetName,
			DownloadedBytes: pkgSize,
			TotalBytes:      pkgSize,
			Percent:         100,
		})
		if _, aErr := applyDesktopPackage(staged.AssetPath, updatedCheck.RuntimeInfo, opts.DataDir); aErr != nil {
			return nil, aErr
		}
		updatedCheck.LatestVersion = target.Version
		updatedCheck.HasUpdate = true
		return updatedCheck, nil
	}

	// 独立单文件二进制升级链路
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

	if target.AssetURL == "" || target.ChecksumsURL == "" {
		return nil, fmt.Errorf("目标版本 %s 缺少当前平台安装包 (%s) 或官方 SHA256SUMS.txt，无法自动验证安装", target.Version, target.AssetName)
	}

	src := effectiveSource(opts.Source)
	if err := validateRequestURL(target.ChecksumsURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, err
	}
	if err := validateRequestURL(target.AssetURL, src, opts.AllowCustomOrigin); err != nil {
		return nil, err
	}

	// 1. 拉取并解析 SHA256SUMS.txt（非官方源优先向官方源交叉验签）
	emitProgress(opts, UpdateProgress{Phase: "checksum", Version: target.Version, AssetName: target.AssetName, Percent: -1})
	sumBytes, checksumSource, err := fetchChecksumsWithOfficialCrossCheck(ctx, target.ChecksumsURL, target.Version, false, src, opts.CheckOptions)
	if err != nil {
		return nil, err
	}
	checkRes.ChecksumSource = checksumSource
	expectedHex, err := ParseExpectedSHA256(string(sumBytes), target.AssetName)
	if err != nil {
		return nil, err
	}

	var archiveBytes []byte
	// 若配置了 DataDir 且本地已有同版本、同发行版、且哈希与当前校验基准一致的暂存包，直接复用
	if opts.DataDir != "" {
		if existing := ReadStagedUpdate(opts.DataDir); existing != nil &&
			CompareSemVer(existing.Version, target.Version) == 0 &&
			existing.AssetName == target.AssetName &&
			strings.EqualFold(existing.Edition, checkRes.Edition) &&
			strings.EqualFold(existing.SHA256, expectedHex) &&
			(existing.SourceID == src.ID || checksumSource == "official") &&
			VerifyStagedFileSHA256(existing) == nil {
			if raw, rErr := os.ReadFile(existing.AssetPath); rErr == nil {
				archiveBytes = raw
			}
		}
	}

	progressBase := UpdateProgress{Version: target.Version, AssetName: target.AssetName}
	if len(archiveBytes) == 0 {
		// 2. 下载目标平台压缩包并强校验 SHA-256（带实时进度回调）
		archiveBytes, err = downloadBytesWithProgress(ctx, target.AssetURL, opts.ProxyURL, maxArchiveBytes, 3*time.Minute, src, opts.AllowCustomOrigin, "application/octet-stream", target.AssetSize, opts, progressBase)
		if err != nil {
			return nil, fmt.Errorf("下载更新包 %s 失败: %w", target.AssetName, err)
		}
		emitProgress(opts, UpdateProgress{
			Phase:           "verifying",
			Version:         target.Version,
			AssetName:       target.AssetName,
			DownloadedBytes: int64(len(archiveBytes)),
			TotalBytes:      int64(len(archiveBytes)),
			Percent:         100,
		})
		actualSum := sha256.Sum256(archiveBytes)
		actualHex := hex.EncodeToString(actualSum[:])
		if subtle.ConstantTimeCompare([]byte(strings.ToLower(actualHex)), []byte(strings.ToLower(expectedHex))) != 1 {
			return nil, fmt.Errorf("SHA-256 完整性校验失败（期望 %s，实际 %s），已中止更新", expectedHex, actualHex)
		}
	} else {
		emitProgress(opts, UpdateProgress{
			Phase:           "verifying",
			Version:         target.Version,
			AssetName:       target.AssetName,
			DownloadedBytes: int64(len(archiveBytes)),
			TotalBytes:      int64(len(archiveBytes)),
			Percent:         100,
		})
	}

	// 3. 从验签通过的压缩包提取可执行文件并原子替换
	expectedBins := CandidateBinaryNamesInArchive(checkRes.Edition, checkRes.OS, checkRes.Arch)
	emitProgress(opts, UpdateProgress{
		Phase:           "extracting",
		Version:         target.Version,
		AssetName:       target.AssetName,
		DownloadedBytes: int64(len(archiveBytes)),
		TotalBytes:      int64(len(archiveBytes)),
		Percent:         100,
	})
	binBytes, err := extractVerifiedBinary(archiveBytes, target.AssetName, expectedBins...)
	if err != nil {
		return nil, err
	}
	emitProgress(opts, UpdateProgress{
		Phase:           "applying",
		Version:         target.Version,
		AssetName:       target.AssetName,
		DownloadedBytes: int64(len(archiveBytes)),
		TotalBytes:      int64(len(archiveBytes)),
		Percent:         100,
	})
	if err := atomicReplaceExecutable(exePath, binBytes); err != nil {
		return nil, err
	}
	if opts.DataDir != "" {
		ClearStagedUpdate(opts.DataDir)
	}

	checkRes.LatestVersion = target.Version
	checkRes.HasUpdate = true
	return checkRes, nil
}

// ApplyStagedOnStartup 在应用下次启动初期检查是否存在已验签的暂存更新包并静默应用
// 返回 relaunching=true 表示已启动新版替换并应尽快退出当前旧进程
func ApplyStagedOnStartup(dataDir string) (relaunching bool, err error) {
	if strings.TrimSpace(dataDir) == "" {
		return false, nil
	}
	staged := ReadStagedUpdate(dataDir)
	if staged == nil {
		return false, nil
	}
	rt := DetectRuntimeEnv()
	if !rt.CanSelfUpdate || !strings.EqualFold(staged.Edition, rt.Edition) {
		return false, nil
	}
	if CompareSemVer(rt.CurrentVersion, staged.Version) >= 0 {
		// 已经运行在目标或更新版本上，清理过期暂存清单
		ClearStagedUpdate(dataDir)
		return false, nil
	}
	if vErr := VerifyStagedFileSHA256(staged); vErr != nil {
		ClearStagedUpdate(dataDir)
		return false, vErr
	}

	if rt.InstallMethod == InstallDesktop {
		relaunching, aErr := applyDesktopPackage(staged.AssetPath, rt, dataDir)
		if relaunching {
			// 启动期自动续装至多尝试一次，立即清除暂存清单，防止极端拦截场景下陷入重启循环
			ClearStagedUpdate(dataDir)
		}
		return relaunching, aErr
	}

	if rt.InstallMethod == InstallStandalone {
		rawArchive, rErr := os.ReadFile(staged.AssetPath)
		if rErr != nil {
			ClearStagedUpdate(dataDir)
			return false, rErr
		}
		expectedBins := CandidateBinaryNamesInArchive(rt.Edition, rt.OS, rt.Arch)
		binBytes, exErr := extractVerifiedBinary(rawArchive, staged.AssetName, expectedBins...)
		if exErr != nil {
			ClearStagedUpdate(dataDir)
			return false, exErr
		}
		exePath, eErr := os.Executable()
		if eErr != nil {
			return false, eErr
		}
		if resolved, rErr := filepath.EvalSymlinks(exePath); rErr == nil && resolved != "" {
			exePath = resolved
		}
		if err := atomicReplaceExecutable(exePath, binBytes); err != nil {
			return false, err
		}
		ClearStagedUpdate(dataDir)
		_ = os.Remove(staged.AssetPath)
		if execErr := ExecReplaceProcess(exePath, os.Args, os.Environ()); execErr != nil {
			return false, execErr
		}
		return true, nil
	}
	return false, nil
}

func atomicReplaceExecutable(exePath string, binBytes []byte) error {
	targetDir := filepath.Dir(exePath)
	tmpFile, err := os.CreateTemp(targetDir, ".maillite-upgrade-*.tmp")
	if err != nil {
		return fmt.Errorf("当前安装目录 %s 无写入权限，请改用终端升级命令: %w", targetDir, err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := func() { _ = os.Remove(tmpPath) }

	if _, err := tmpFile.Write(binBytes); err != nil {
		_ = tmpFile.Close()
		cleanupTmp()
		return fmt.Errorf("写入新版本二进制失败: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		cleanupTmp()
		return fmt.Errorf("同步新版本文件落盘失败: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		cleanupTmp()
		return err
	}
	if err := ensureExecutableMode(tmpPath); err != nil {
		cleanupTmp()
		return fmt.Errorf("设置可执行权限失败: %w", err)
	}

	backupPath := exePath + ".old"
	_ = os.Remove(backupPath)
	hadOriginal := false
	if _, statErr := os.Stat(exePath); statErr == nil {
		if err := os.Rename(exePath, backupPath); err != nil {
			cleanupTmp()
			return fmt.Errorf("备份原可执行文件失败: %w", err)
		}
		hadOriginal = true
	}

	if err := os.Rename(tmpPath, exePath); err != nil {
		if hadOriginal {
			_ = os.Rename(backupPath, exePath)
		}
		cleanupTmp()
		return fmt.Errorf("原子替换可执行文件失败（已回滚原版本）: %w", err)
	}

	// Unix 下可立即移除 .old 备份；Windows 若运行中句柄占用则忽略并在下次启动自动清理
	_ = os.Remove(backupPath)
	return nil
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
				return "", fmt.Errorf("SHA256SUMS 中 %s 的哈希长度异常", assetName)
			}
			if _, err := hex.DecodeString(hashCandidate); err != nil {
				return "", fmt.Errorf("SHA256SUMS 中 %s 的哈希格式非法", assetName)
			}
			return hashCandidate, nil
		}
	}
	return "", fmt.Errorf("官方校验清单中未找到 %s 的 SHA-256 记录", assetName)
}

func extractVerifiedBinary(archiveBytes []byte, assetName string, expectedBins ...string) ([]byte, error) {
	primaryLabel := ""
	if len(expectedBins) > 0 {
		primaryLabel = expectedBins[0]
	}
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
			if containsAssetCandidate(expectedBins, cleanEntry) {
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
		return nil, fmt.Errorf("更新包 %s 中未找到目标可执行文件 %s", assetName, primaryLabel)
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
		if containsAssetCandidate(expectedBins, filepath.Base(filepath.ToSlash(hdr.Name))) {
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
	return nil, fmt.Errorf("更新包 %s 中未找到目标可执行文件 %s", assetName, primaryLabel)
}

type nonRetryableUpdateError struct {
	err error
}

func (e *nonRetryableUpdateError) Error() string { return e.err.Error() }
func (e *nonRetryableUpdateError) Unwrap() error { return e.err }

func shouldFallbackToDirect(ctx context.Context, err error) bool {
	if err == nil {
		return false
	}
	if ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var nr *nonRetryableUpdateError
	if errors.As(err, &nr) {
		return false
	}
	return true
}

func sourceAllowedHost(src UpdateSource) string {
	base := strings.TrimSpace(src.BaseURL)
	if base == "" {
		return ""
	}
	parseTarget := strings.Replace(base, "{url}", "https://github.com/example", 1)
	u, err := url.Parse(parseTarget)
	if err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(u.Hostname()))
}

func isAllowedOfficialDownloadHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "github.com" ||
		h == "api.github.com" ||
		h == "objects.githubusercontent.com" ||
		h == "release-assets.githubusercontent.com" ||
		strings.HasSuffix(h, ".githubusercontent.com")
}

func validateAllowedGitHubURL(rawURL string) error {
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("非法更新地址: %w", err)
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return fmt.Errorf("安全策略拒绝非 HTTPS 更新源: %s", u.Scheme)
	}
	if u.User != nil {
		return errors.New("安全策略拒绝携带账号密码的更新地址")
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

func validateRequestURL(rawURL string, src UpdateSource, allowCustomOrigin bool) error {
	if allowCustomOrigin {
		return nil
	}
	if src.IsOfficial() {
		return validateAllowedGitHubURL(rawURL)
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("非法镜像地址: %w", err)
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return fmt.Errorf("安全策略拒绝非 HTTPS 镜像地址: %s", u.Scheme)
	}
	if u.User != nil {
		return errors.New("安全策略拒绝携带账号密码的镜像地址")
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if err := rejectPrivateOrLocalHost(host); err != nil {
		return err
	}
	// 限制非官方镜像仅允许访问所选镜像自身域名或官方 GitHub 下载域名，防开放重定向 SSRF
	srcHost := sourceAllowedHost(src)
	if srcHost != "" && host != srcHost && !isAllowedOfficialDownloadHost(host) {
		return fmt.Errorf("安全策略拒绝跨站跳转至未授权域名: %s", host)
	}
	return nil
}

func preflightCheckHostIPs(ctx context.Context, rawURL string, src UpdateSource, allowCustomOrigin bool) error {
	if allowCustomOrigin || src.IsOfficial() {
		return nil
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if err := rejectPrivateOrLocalHost(host); err != nil {
		return err
	}
	if net.ParseIP(host) != nil {
		return nil
	}
	lookupCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	ips, lErr := net.DefaultResolver.LookupIPAddr(lookupCtx, host)
	if lErr != nil {
		// 本地无直连 DNS（如仅代理可解析外网）时不误杀；若有解析结果则强制拦截私网 IP
		return nil
	}
	for _, ipAddr := range ips {
		if isBlockedTargetIP(ipAddr.IP) {
			return &nonRetryableUpdateError{err: fmt.Errorf("安全策略拒绝连接到内网或保留地址 (%s)", ipAddr.IP.String())}
		}
	}
	return nil
}

func doGETWithProxyFallback(
	ctx context.Context,
	targetURL, proxyURL string,
	maxBytes int64,
	timeout time.Duration,
	src UpdateSource,
	allowCustomOrigin bool,
	acceptHeader string,
) ([]byte, error) {
	trimmedProxy := strings.TrimSpace(proxyURL)
	if trimmedProxy != "" {
		if err := preflightCheckHostIPs(ctx, targetURL, src, allowCustomOrigin); err != nil {
			return nil, err
		}
		data, err := doSingleGET(ctx, targetURL, trimmedProxy, maxBytes, timeout, src, allowCustomOrigin, acceptHeader)
		if err == nil {
			return data, nil
		}
		if !shouldFallbackToDirect(ctx, err) {
			return nil, err
		}
		// 若本地配置的代理暂时未开启，仅在同一下载源内尝试直连重试（绝不切换其他下载源）
	}
	return doSingleGET(ctx, targetURL, "", maxBytes, timeout, src, allowCustomOrigin, acceptHeader)
}

func doSingleGET(
	ctx context.Context,
	targetURL, proxyURL string,
	maxBytes int64,
	timeout time.Duration,
	src UpdateSource,
	allowCustomOrigin bool,
	acceptHeader string,
) ([]byte, error) {
	client, err := buildHTTPClient(proxyURL, timeout, src, allowCustomOrigin)
	if err != nil {
		return nil, err
	}
	defer client.CloseIdleConnections()
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	if acceptHeader != "" {
		req.Header.Set("Accept", acceptHeader)
	}
	req.Header.Set("User-Agent", "MailLite-Updater/"+NormalizeTag(DetectRuntimeEnv().CurrentVersion))

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// 不向前端回显上游原始 HTML/正文片段，仅返回标准状态码；4xx（除 407）禁止静默回退直连
		httpErr := fmt.Errorf("上游响应 HTTP %d", resp.StatusCode)
		if resp.StatusCode >= 400 && resp.StatusCode < 500 && resp.StatusCode != http.StatusProxyAuthRequired {
			return nil, &nonRetryableUpdateError{err: httpErr}
		}
		return nil, httpErr
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, &nonRetryableUpdateError{err: fmt.Errorf("响应体积超出安全上限 (%d bytes)", maxBytes)}
	}
	return data, nil
}

func downloadBytesWithProgress(
	ctx context.Context,
	targetURL, proxyURL string,
	maxBytes int64,
	timeout time.Duration,
	src UpdateSource,
	allowCustomOrigin bool,
	acceptHeader string,
	expectedTotalBytes int64,
	opts ApplyOptions,
	progressBase UpdateProgress,
) ([]byte, error) {
	trimmedProxy := strings.TrimSpace(proxyURL)
	if trimmedProxy != "" {
		if err := preflightCheckHostIPs(ctx, targetURL, src, allowCustomOrigin); err != nil {
			return nil, err
		}
		data, err := doSingleGETWithProgress(ctx, targetURL, trimmedProxy, maxBytes, timeout, src, allowCustomOrigin, acceptHeader, expectedTotalBytes, opts, progressBase)
		if err == nil {
			return data, nil
		}
		if !shouldFallbackToDirect(ctx, err) {
			return nil, err
		}
	}
	return doSingleGETWithProgress(ctx, targetURL, "", maxBytes, timeout, src, allowCustomOrigin, acceptHeader, expectedTotalBytes, opts, progressBase)
}

func doSingleGETWithProgress(
	ctx context.Context,
	targetURL, proxyURL string,
	maxBytes int64,
	timeout time.Duration,
	src UpdateSource,
	allowCustomOrigin bool,
	acceptHeader string,
	expectedTotalBytes int64,
	opts ApplyOptions,
	progressBase UpdateProgress,
) ([]byte, error) {
	client, err := buildHTTPClient(proxyURL, timeout, src, allowCustomOrigin)
	if err != nil {
		return nil, err
	}
	defer client.CloseIdleConnections()
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	if acceptHeader != "" {
		req.Header.Set("Accept", acceptHeader)
	}
	req.Header.Set("User-Agent", "MailLite-Updater/"+NormalizeTag(DetectRuntimeEnv().CurrentVersion))

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		httpErr := fmt.Errorf("上游响应 HTTP %d", resp.StatusCode)
		if resp.StatusCode >= 400 && resp.StatusCode < 500 && resp.StatusCode != http.StatusProxyAuthRequired {
			return nil, &nonRetryableUpdateError{err: httpErr}
		}
		return nil, httpErr
	}

	totalBytes := expectedTotalBytes
	if resp.ContentLength > 0 {
		totalBytes = resp.ContentLength
	}
	limited := io.LimitReader(resp.Body, maxBytes+1)
	var reader io.Reader = limited
	if opts.OnProgress != nil {
		reader = newProgressTrackingReader(limited, totalBytes, opts, progressBase)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, &nonRetryableUpdateError{err: fmt.Errorf("响应体积超出安全上限 (%d bytes)", maxBytes)}
	}
	return data, nil
}

func downloadVerifiedToFile(
	ctx context.Context,
	targetURL, proxyURL, destPath, expectedHex string,
	maxBytes int64,
	timeout time.Duration,
	src UpdateSource,
	allowCustomOrigin bool,
	expectedTotalBytes int64,
	opts ApplyOptions,
	progressBase UpdateProgress,
) error {
	attempt := func(useProxy string) error {
		if useProxy != "" {
			if err := preflightCheckHostIPs(ctx, targetURL, src, allowCustomOrigin); err != nil {
				return err
			}
		}
		client, err := buildHTTPClient(useProxy, timeout, src, allowCustomOrigin)
		if err != nil {
			return err
		}
		defer client.CloseIdleConnections()
		reqCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()

		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", "MailLite-Updater/"+NormalizeTag(DetectRuntimeEnv().CurrentVersion))

		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			httpErr := fmt.Errorf("下载请求返回 HTTP %d", resp.StatusCode)
			if resp.StatusCode >= 400 && resp.StatusCode < 500 && resp.StatusCode != http.StatusProxyAuthRequired {
				return &nonRetryableUpdateError{err: httpErr}
			}
			return httpErr
		}

		tmpFile, err := os.CreateTemp(filepath.Dir(destPath), ".dl-*.tmp")
		if err != nil {
			return err
		}
		tmpPath := tmpFile.Name()
		cleanup := func() { _ = os.Remove(tmpPath) }

		hasher := sha256.New()
		totalBytes := expectedTotalBytes
		if resp.ContentLength > 0 {
			totalBytes = resp.ContentLength
		}
		limited := io.LimitReader(resp.Body, maxBytes+1)
		var bodyReader io.Reader = limited
		if opts.OnProgress != nil {
			bodyReader = newProgressTrackingReader(limited, totalBytes, opts, progressBase)
		}
		written, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), bodyReader)
		closeErr := tmpFile.Close()
		if copyErr != nil {
			cleanup()
			return fmt.Errorf("下载更新包中断: %w", copyErr)
		}
		if closeErr != nil {
			cleanup()
			return closeErr
		}
		if written > maxBytes {
			cleanup()
			return &nonRetryableUpdateError{err: fmt.Errorf("更新包体积超出安全上限 (%d bytes)", maxBytes)}
		}
		actualHex := hex.EncodeToString(hasher.Sum(nil))
		if subtle.ConstantTimeCompare([]byte(strings.ToLower(actualHex)), []byte(strings.ToLower(expectedHex))) != 1 {
			cleanup()
			return &nonRetryableUpdateError{err: fmt.Errorf("SHA-256 完整性校验失败（期望 %s，实际 %s），已中止安装", expectedHex, actualHex)}
		}
		if err := os.Rename(tmpPath, destPath); err != nil {
			cleanup()
			return err
		}
		return nil
	}

	if strings.TrimSpace(proxyURL) != "" {
		err := attempt(strings.TrimSpace(proxyURL))
		if err == nil {
			return nil
		}
		if !shouldFallbackToDirect(ctx, err) {
			return err
		}
	}
	return attempt("")
}

func buildHTTPClient(proxyURL string, timeout time.Duration, src UpdateSource, allowCustomOrigin bool) (*http.Client, error) {
	cli, err := httputil.NewProxyClient(proxyURL, timeout, nil)
	if err != nil {
		return nil, err
	}
	// 直连自定义/第三方镜像时在 Dial 阶段加一道私网 IP 防护，防 DNS Rebinding SSRF，并兼容双栈多 IP 逐一拨号
	if !allowCustomOrigin && strings.TrimSpace(proxyURL) == "" {
		if tr, ok := cli.Transport.(*http.Transport); ok && tr != nil {
			dialer := &net.Dialer{Timeout: 12 * time.Second, KeepAlive: 30 * time.Second}
			tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
				host, port, splitErr := net.SplitHostPort(addr)
				if splitErr != nil {
					return nil, splitErr
				}
				if err := rejectPrivateOrLocalHost(host); err != nil {
					return nil, err
				}
				ips, lErr := net.DefaultResolver.LookupIPAddr(ctx, host)
				if lErr != nil {
					return nil, lErr
				}
				if len(ips) == 0 {
					return nil, fmt.Errorf("无法解析域名 %s", host)
				}
				for _, ipAddr := range ips {
					if isBlockedTargetIP(ipAddr.IP) {
						return nil, fmt.Errorf("安全策略拒绝连接到内网或保留地址 (%s)", ipAddr.IP.String())
					}
				}
				var lastErr error
				for _, ipAddr := range ips {
					conn, dErr := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
					if dErr == nil {
						return conn, nil
					}
					lastErr = dErr
					if ctx.Err() != nil {
						break
					}
				}
				return nil, lastErr
			}
		}
	}
	cli.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 6 {
			return errors.New("重定向次数过多")
		}
		return validateRequestURL(req.URL.String(), src, allowCustomOrigin)
	}
	return cli, nil
}
