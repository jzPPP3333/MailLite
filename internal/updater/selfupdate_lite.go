//go:build lite

package updater

import (
	"context"
	"errors"
)

type CheckOptions struct {
	ProxyURL          string
	APIBaseURL        string
	Repo              string
	AllowCustomOrigin bool
}

type ApplyOptions struct {
	CheckOptions
	TargetExecutable string
}

type ReleaseCheckResult struct {
	RuntimeInfo
	LatestVersion string `json:"latest_version"`
	ReleaseName   string `json:"release_name"`
	ReleaseNotes  string `json:"release_notes"`
	ReleaseURL    string `json:"release_url"`
	PublishedAt   string `json:"published_at"`
	HasUpdate     bool   `json:"has_update"`
}

func CheckLatestRelease(_ context.Context, _ CheckOptions) (*ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	return nil, errors.New("Lite 纯收件版二进制保持零外联设计，请使用 Web 面板检查版本或运行: " + rt.UpgradeCommand)
}

func ApplySelfUpdate(_ context.Context, _ ApplyOptions) (*ReleaseCheckResult, error) {
	rt := DetectRuntimeEnv()
	return nil, errors.New("Lite 纯收件版二进制保持零外联设计，请运行以下命令验签升级: " + rt.UpgradeCommand)
}
