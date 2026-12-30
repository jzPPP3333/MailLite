package updater

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/config"
)

const (
	// SourceIDGitHub 表示 GitHub 官方下载源
	SourceIDGitHub = "github"

	stagedDirName      = "updates"
	stagedManifestName = "staged.json"
	maxCustomSources   = 12
)

// UpdateSource 描述一个可用的软件更新下载源（内置官方源、内置第三方镜像源或用户自定义源）
type UpdateSource struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	BaseURL string `json:"base_url"`
	Builtin bool   `json:"builtin"`
}

// StagedUpdateInfo 描述已在本地下载并通过 SHA-256 验签、待重启或下次启动安装的更新包
type StagedUpdateInfo struct {
	Version        string        `json:"version"`
	Edition        string        `json:"edition"`
	InstallMethod  InstallMethod `json:"install_method"`
	AssetName      string        `json:"asset_name"`
	AssetPath      string        `json:"asset_path"`
	SHA256         string        `json:"sha256"`
	SourceID       string        `json:"source_id"`
	ChecksumSource string        `json:"checksum_source,omitempty"`
	DownloadedAt   string        `json:"downloaded_at"`
	Ready          bool          `json:"ready"`
}

// BuiltinUpdateSources 返回内置更新下载源（Lite 纯收件版仅暴露 GitHub 官方源，不内置第三方代理镜像）
func BuiltinUpdateSources() []UpdateSource {
	official := UpdateSource{
		ID:      SourceIDGitHub,
		Name:    "GitHub 官方源",
		BaseURL: "https://github.com",
		Builtin: true,
	}
	if config.IsLite {
		return []UpdateSource{official}
	}
	return []UpdateSource{
		official,
		{
			ID:      "ghfast",
			Name:    "GHFast 镜像代理",
			BaseURL: "https://ghfast.top",
			Builtin: true,
		},
		{
			ID:      "ghproxy_net",
			Name:    "GHProxy 镜像代理",
			BaseURL: "https://ghproxy.net",
			Builtin: true,
		},
		{
			ID:      "gh_proxy_com",
			Name:    "GH-Proxy 镜像代理",
			BaseURL: "https://gh-proxy.com",
			Builtin: true,
		},
	}
}

// MergeUpdateSources 将内置源与用户自定义源合并并去重（Lite 版固定仅暴露 GitHub 官方源）
func MergeUpdateSources(custom []UpdateSource) []UpdateSource {
	builtins := BuiltinUpdateSources()
	if config.IsLite {
		return builtins
	}
	out := make([]UpdateSource, 0, len(builtins)+len(custom))
	seen := make(map[string]struct{}, len(builtins)+len(custom))
	for _, s := range builtins {
		seen[s.ID] = struct{}{}
		out = append(out, s)
	}
	for _, c := range custom {
		id := strings.TrimSpace(c.ID)
		name := strings.TrimSpace(c.Name)
		base := strings.TrimSpace(c.BaseURL)
		if id == "" || name == "" || base == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, UpdateSource{
			ID:      id,
			Name:    name,
			BaseURL: base,
			Builtin: false,
		})
	}
	return out
}

// ResolveUpdateSource 根据 ID 解析下载源；未命中时安全回退至 GitHub 官方源
func ResolveUpdateSource(sourceID string, custom []UpdateSource) UpdateSource {
	targetID := strings.TrimSpace(sourceID)
	all := MergeUpdateSources(custom)
	if targetID == "" {
		return all[0]
	}
	for _, s := range all {
		if s.ID == targetID {
			return s
		}
	}
	return all[0]
}

// SanitizeCustomSources 严格校验并清洗用户提交的自定义下载源列表（Lite 版仅允许官方 GitHub 源）
func SanitizeCustomSources(raw []UpdateSource, allowCustomOrigin bool) ([]UpdateSource, error) {
	if config.IsLite {
		if len(raw) == 0 {
			return nil, nil
		}
		return nil, errors.New("OnlyIn 纯收件版仅支持 GitHub 官方源验签自动更新，不支持配置第三方下载镜像")
	}
	if len(raw) > maxCustomSources {
		return nil, fmt.Errorf("自定义下载源最多支持 %d 个", maxCustomSources)
	}
	builtinIDs := make(map[string]struct{})
	for _, b := range BuiltinUpdateSources() {
		builtinIDs[b.ID] = struct{}{}
	}
	seenIDs := make(map[string]struct{}, len(raw))
	out := make([]UpdateSource, 0, len(raw))
	for idx, item := range raw {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return nil, errors.New("自定义下载源名称不能为空")
		}
		if len([]rune(name)) > 48 {
			return nil, errors.New("自定义下载源名称不能超过 48 个字符")
		}
		normURL, err := ValidateCustomSourceURL(item.BaseURL, allowCustomOrigin)
		if err != nil {
			return nil, fmt.Errorf("自定义下载源「%s」地址无效: %w", name, err)
		}
		id := strings.TrimSpace(item.ID)
		if id == "" || !isSafeSourceID(id) {
			id = fmt.Sprintf("custom_%d_%x", idx+1, time.Now().UnixNano()&0xffff)
		}
		if _, isBuiltin := builtinIDs[id]; isBuiltin {
			return nil, fmt.Errorf("自定义下载源 ID「%s」与内置源冲突", id)
		}
		if _, dup := seenIDs[id]; dup {
			return nil, fmt.Errorf("自定义下载源 ID 重复: %s", id)
		}
		seenIDs[id] = struct{}{}
		out = append(out, UpdateSource{
			ID:      id,
			Name:    name,
			BaseURL: normURL,
			Builtin: false,
		})
	}
	return out, nil
}

func isSafeSourceID(id string) bool {
	if len(id) == 0 || len(id) > 48 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' {
			continue
		}
		return false
	}
	return true
}

// ValidateCustomSourceURL 校验自定义镜像源地址（强防 SSRF：仅 HTTPS、拒绝内网/回环/保留网段）
func ValidateCustomSourceURL(raw string, allowCustomOrigin bool) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", errors.New("下载源地址不能为空")
	}
	if len(s) > 512 {
		return "", errors.New("下载源地址过长")
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return "", errors.New("下载源地址不能包含空白字符")
	}
	// 兼容模板占位符 {url}：先替换为合法占位路径供 url.Parse 解析
	hasTemplate := strings.Contains(s, "{url}")
	parseTarget := s
	if hasTemplate {
		if strings.Count(s, "{url}") > 1 {
			return "", errors.New("模板占位符 {url} 最多出现一次")
		}
		parseTarget = strings.Replace(s, "{url}", "https://github.com/example", 1)
	}
	u, err := url.Parse(parseTarget)
	if err != nil {
		return "", fmt.Errorf("无法解析 URL: %w", err)
	}
	if !allowCustomOrigin {
		if !strings.EqualFold(u.Scheme, "https") {
			return "", errors.New("安全策略仅允许 https:// 下载源地址")
		}
	} else if !strings.EqualFold(u.Scheme, "https") && !strings.EqualFold(u.Scheme, "http") {
		return "", errors.New("仅支持 http/https 下载源地址")
	}
	if u.User != nil {
		return "", errors.New("下载源地址不允许携带账号密码")
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return "", errors.New("下载源缺少有效主机名")
	}
	if !allowCustomOrigin {
		if err := rejectPrivateOrLocalHost(host); err != nil {
			return "", err
		}
	}
	if hasTemplate {
		return s, nil
	}
	return strings.TrimRight(s, "/"), nil
}

func rejectPrivateOrLocalHost(host string) error {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if h == "" || h == "localhost" || strings.HasSuffix(h, ".localhost") ||
		strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") ||
		strings.HasSuffix(h, ".home.arpa") {
		return fmt.Errorf("拒绝本机或内网域名作为下载源: %s", host)
	}
	if ip := net.ParseIP(h); ip != nil {
		if isBlockedTargetIP(ip) {
			return fmt.Errorf("拒绝私网、回环或保留 IP 作为下载源: %s", host)
		}
		return nil
	}
	// 拒绝无点号单标签主机名（如 intranet / metadata）以及十/八/十六进制整数 IP 绕过形式
	if !strings.Contains(h, ".") {
		return fmt.Errorf("拒绝无有效公共后缀的主机名作为下载源: %s", host)
	}
	if looksLikeNonCanonicalNumericIP(h) {
		return fmt.Errorf("拒绝非标准数字 IP 形式作为下载源: %s", host)
	}
	return nil
}

func looksLikeNonCanonicalNumericIP(host string) bool {
	parts := strings.Split(host, ".")
	if len(parts) == 0 || len(parts) > 4 {
		return false
	}
	for _, p := range parts {
		if p == "" {
			return true
		}
		if _, err := strconv.ParseUint(p, 0, 64); err != nil {
			return false
		}
	}
	return true
}

func isBlockedTargetIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		// 0.0.0.0/8, 100.64.0.0/10 (CGNAT), 198.18.0.0/15, 240.0.0.0/4 (含 255.255.255.255)
		if ip4[0] == 0 {
			return true
		}
		if ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
			return true
		}
		if ip4[0] == 198 && (ip4[1] == 18 || ip4[1] == 19) {
			return true
		}
		if ip4[0] >= 240 {
			return true
		}
		return false
	}
	if ip16 := ip.To16(); ip16 != nil {
		// 64:ff9b::/96 (RFC 6052 NAT64 Well-Known Prefix)
		if ip16[0] == 0x00 && ip16[1] == 0x64 && ip16[2] == 0xff && ip16[3] == 0x9b &&
			ip16[4] == 0 && ip16[5] == 0 && ip16[6] == 0 && ip16[7] == 0 &&
			ip16[8] == 0 && ip16[9] == 0 && ip16[10] == 0 && ip16[11] == 0 {
			return true
		}
	}
	return false
}

// IsOfficialSource 判断下载源是否为 GitHub 官方源
func (s UpdateSource) IsOfficial() bool {
	id := strings.TrimSpace(s.ID)
	return id == "" || id == SourceIDGitHub
}

// RewriteURLForSource 按所选下载源将官方 GitHub URL 改写为实际请求地址
func RewriteURLForSource(rawURL string, src UpdateSource) (string, error) {
	target := strings.TrimSpace(rawURL)
	if target == "" {
		return "", errors.New("目标下载地址为空")
	}
	if src.IsOfficial() {
		return target, nil
	}
	base := strings.TrimSpace(src.BaseURL)
	if base == "" {
		return target, nil
	}
	if strings.Contains(base, "{url}") {
		return strings.Replace(base, "{url}", target, 1), nil
	}
	return strings.TrimRight(base, "/") + "/" + strings.TrimLeft(target, "/"), nil
}

// StagedUpdateDir 返回数据目录下用于暂存已验签更新包的目录路径
func StagedUpdateDir(dataDir string) string {
	d := strings.TrimSpace(dataDir)
	if d == "" {
		return ""
	}
	return filepath.Join(d, stagedDirName)
}

// ReadStagedUpdate 读取本地暂存的已验签更新清单，并严格校验符号链接与目录边界（零网络请求）
func ReadStagedUpdate(dataDir string) *StagedUpdateInfo {
	dir := StagedUpdateDir(dataDir)
	if dir == "" {
		return nil
	}
	manifestPath := filepath.Join(dir, stagedManifestName)
	if mst, err := os.Lstat(manifestPath); err != nil || mst.IsDir() || mst.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil
	}
	var info StagedUpdateInfo
	if err := json.Unmarshal(raw, &info); err != nil {
		return nil
	}
	if !IsValidSemVerTag(info.Version) || strings.TrimSpace(info.AssetPath) == "" || len(strings.TrimSpace(info.SHA256)) != 64 {
		return nil
	}
	info.Version = NormalizeTag(info.Version)

	// 拒绝符号链接，并对目录与目标文件解析真实路径后用 filepath.Rel 校验边界
	realDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil
	}
	lst, err := os.Lstat(info.AssetPath)
	if err != nil || lst.IsDir() || lst.Size() <= 0 || lst.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	realAsset, err := filepath.EvalSymlinks(info.AssetPath)
	if err != nil {
		return nil
	}
	if !isPathWithinDir(realDir, realAsset) {
		return nil
	}
	info.AssetPath = realAsset
	info.Ready = true
	return &info
}

// VerifyStagedFileSHA256 重新计算本地暂存更新包的 SHA-256 并与清单严格比对（拒绝符号链接）
func VerifyStagedFileSHA256(info *StagedUpdateInfo) error {
	if info == nil || strings.TrimSpace(info.AssetPath) == "" || len(strings.TrimSpace(info.SHA256)) != 64 {
		return errors.New("暂存更新清单不完整")
	}
	lst, err := os.Lstat(info.AssetPath)
	if err != nil {
		return fmt.Errorf("检查暂存安装包失败: %w", err)
	}
	if lst.IsDir() || lst.Mode()&os.ModeSymlink != 0 {
		return errors.New("暂存安装包路径非法（拒绝目录或符号链接）")
	}
	f, err := os.Open(info.AssetPath)
	if err != nil {
		return fmt.Errorf("打开暂存安装包失败: %w", err)
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return fmt.Errorf("读取暂存安装包失败: %w", err)
	}
	actual := hex.EncodeToString(h.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(strings.ToLower(actual)), []byte(strings.ToLower(info.SHA256))) != 1 {
		return fmt.Errorf("本地暂存包 SHA-256 复核失败（期望 %s，实际 %s）", info.SHA256, actual)
	}
	return nil
}

// WriteStagedUpdate 原子写入暂存更新清单
func WriteStagedUpdate(dataDir string, info StagedUpdateInfo) error {
	dir := StagedUpdateDir(dataDir)
	if dir == "" {
		return errors.New("未配置更新缓存目录")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	info.Ready = true
	raw, err := json.MarshalIndent(info, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := filepath.Join(dir, stagedManifestName+".tmp")
	if err := os.WriteFile(tmpPath, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmpPath, filepath.Join(dir, stagedManifestName))
}

// CleanupOldStagedVersions 清理 updates 目录下不属于当前 keepVersion 的历史版本残留子目录
func CleanupOldStagedVersions(dataDir, keepVersion string) {
	dir := StagedUpdateDir(dataDir)
	if dir == "" {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	keepNorm := NormalizeTag(keepVersion)
	for _, entry := range entries {
		name := entry.Name()
		if name == stagedManifestName || name == stagedManifestName+".tmp" {
			continue
		}
		if entry.IsDir() && name != keepNorm {
			target := filepath.Join(dir, name)
			if isPathWithinDir(dir, target) {
				_ = os.RemoveAll(target)
			}
		}
	}
	CleanupWindowsUpdateHelpers(dataDir)
}

// ClearStagedUpdate 清理本地暂存更新清单
func ClearStagedUpdate(dataDir string) {
	dir := StagedUpdateDir(dataDir)
	if dir == "" {
		return
	}
	_ = os.Remove(filepath.Join(dir, stagedManifestName))
}
