//go:build lite

package updater

import (
	"errors"
	"strings"
)

const (
	// SourceIDGitHub 表示 GitHub 官方下载源
	SourceIDGitHub = "github"
)

// UpdateSource 描述软件更新下载源（Lite 版仅保留官方源，零第三方代理 URL）
type UpdateSource struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	BaseURL string `json:"base_url"`
	Builtin bool   `json:"builtin"`
}

// StagedUpdateInfo 仅作为 Lite/Full 接口契约共享类型，Lite 版不执行任何本地暂存或后台下载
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

// IsOfficial 判断下载源是否为 GitHub 官方源
func (s UpdateSource) IsOfficial() bool {
	id := strings.TrimSpace(s.ID)
	return id == "" || id == SourceIDGitHub
}

// BuiltinUpdateSources Lite 版严守零第三方代理外联红线，仅返回 GitHub 官方源
func BuiltinUpdateSources() []UpdateSource {
	return []UpdateSource{
		{
			ID:      SourceIDGitHub,
			Name:    "GitHub 官方源",
			BaseURL: "https://github.com",
			Builtin: true,
		},
	}
}

// MergeUpdateSources Lite 版仅暴露 GitHub 官方源
func MergeUpdateSources(_ []UpdateSource) []UpdateSource {
	return BuiltinUpdateSources()
}

// ResolveUpdateSource Lite 版固定解析至 GitHub 官方源
func ResolveUpdateSource(_ string, _ []UpdateSource) UpdateSource {
	return BuiltinUpdateSources()[0]
}

// SanitizeCustomSources Lite 版不支持配置第三方更新代理源
func SanitizeCustomSources(raw []UpdateSource, _ bool) ([]UpdateSource, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	return nil, errors.New("Lite 纯收件版仅支持官方源检查更新，不支持配置第三方下载源")
}

// ReadStagedUpdate Lite 版恒返回 nil，零本地暂存包读写
func ReadStagedUpdate(_ string) *StagedUpdateInfo {
	return nil
}

// ClearStagedUpdate Lite 版空操作
func ClearStagedUpdate(_ string) {}
