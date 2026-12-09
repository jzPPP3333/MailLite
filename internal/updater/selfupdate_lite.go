//go:build lite

package updater

import (
	"context"
	"errors"
)

type CheckOptions struct {
	ProxyURL          string
	APIBaseURL        string
	WebBaseURL        string
	Repo              string
	Source            UpdateSource
	DataDir           string
	AllowCustomOrigin bool
}

type ApplyOptions struct {
	CheckOptions
	TargetExecutable string
	TargetVersion    string
}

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

type ReleaseCheckResult struct {
	RuntimeInfo
	SourceID            string            `json:"source_id"`
	SourceName          string            `json:"source_name"`
	LatestVersion       string            `json:"latest_version"`
	ReleaseName         string            `json:"release_name"`
	ReleaseNotes        string            `json:"release_notes"`
	ReleaseURL          string            `json:"release_url"`
	PublishedAt         string            `json:"published_at"`
	HasUpdate           bool              `json:"has_update"`
	DirectDownloadURL   string            `json:"direct_download_url,omitempty"`
	Releases            []ReleaseItem     `json:"releases,omitempty"`
	StagedUpdate        *StagedUpdateInfo `json:"staged_update,omitempty"`
}

func CheckLatestRelease(_ context.Context, _ CheckOptions) (*ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	return nil, errors.New("Lite 纯收件版二进制保持零外联设计，请使用 Web 面板检查版本或运行: " + rt.UpgradeCommand)
}

func StageUpdate(_ context.Context, _ ApplyOptions) (*StagedUpdateInfo, *ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	return nil, nil, errors.New("Lite 纯收件版二进制保持零外联设计，请运行以下命令验签升级: " + rt.UpgradeCommand)
}

func ApplySelfUpdate(_ context.Context, _ ApplyOptions) (*ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	return nil, errors.New("Lite 纯收件版二进制保持零外联设计，请运行以下命令验签升级: " + rt.UpgradeCommand)
}

func ApplyStagedOnStartup(_ string) (bool, error) {
	return false, nil
}
