//go:build !lite

package updater

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"mailbox-hub/internal/config"
)

func buildTestTarGz(t *testing.T, entryName string, payload []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	hdr := &tar.Header{
		Name: entryName,
		Mode: 0o755,
		Size: int64(len(payload)),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(payload); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestSelfUpdateSHA256VerificationAndTamperGuard(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("tar.gz test targets unix archive format")
	}
	origVer := config.Version
	config.Version = "v1.1.0"
	defer func() { config.Version = origVer }()

	latestTag := "v1.2.0"
	assetName := ExpectedAssetName(config.Edition, latestTag, runtime.GOOS, runtime.GOARCH)
	binEntry := ExpectedBinaryNameInArchive(config.Edition, runtime.GOOS, runtime.GOARCH)
	newBinPayload := []byte("#!/bin/sh\necho maillite-v1.2.0-verified\n")
	archiveBytes := buildTestTarGz(t, binEntry, newBinPayload)
	sum := sha256.Sum256(archiveBytes)
	validHex := hex.EncodeToString(sum[:])

	tamperChecksum := false
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/jzPPP3333/MailLite/releases/latest":
			resp := map[string]any{
				"tag_name":     latestTag,
				"name":         "MailLite v1.2.0",
				"body":         "## Changes\n- Added verified self-update",
				"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/v1.2.0",
				"published_at": "2026-12-07T00:00:00Z",
				"assets": []map[string]any{
					{
						"name":                 assetName,
						"size":                 len(archiveBytes),
						"browser_download_url": srv.URL + "/download/" + assetName,
					},
					{
						"name":                 "SHA256SUMS.txt",
						"size":                 128,
						"browser_download_url": srv.URL + "/download/SHA256SUMS.txt",
					},
				},
			}
			_ = json.NewEncoder(w).Encode(resp)
		case "/download/SHA256SUMS.txt":
			h := validHex
			if tamperChecksum {
				if h[0] == 'a' {
					h = "b" + h[1:]
				} else {
					h = "a" + h[1:]
				}
			}
			_, _ = fmt.Fprintf(w, "%s  %s\n", h, assetName)
		case "/download/" + assetName:
			_, _ = w.Write(archiveBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// 1. 默认不允许非官方域名，防止 SSRF 或恶意第三方源注入
	_, sErr := CheckLatestRelease(context.Background(), CheckOptions{
		APIBaseURL:        srv.URL,
		AllowCustomOrigin: false,
	})
	if sErr == nil {
		t.Fatalf("expected non-GitHub HTTP origin to be rejected when AllowCustomOrigin=false")
	}

	tmpDir := t.TempDir()
	targetBin := filepath.Join(tmpDir, "maillite")
	originalBytes := []byte("original-v1.1.0-binary")
	if err := os.WriteFile(targetBin, originalBytes, 0o755); err != nil {
		t.Fatal(err)
	}

	// 2. 篡改 SHA256SUMS.txt 后必须拒绝替换，且原可执行文件完好无损
	tamperChecksum = true
	_, tErr := ApplySelfUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			APIBaseURL:        srv.URL,
			AllowCustomOrigin: true,
		},
		TargetExecutable: targetBin,
	})
	if tErr == nil || !strings.Contains(tErr.Error(), "SHA-256") {
		t.Fatalf("expected SHA-256 mismatch error, got: %v", tErr)
	}
	afterTamper, _ := os.ReadFile(targetBin)
	if !bytes.Equal(afterTamper, originalBytes) {
		t.Fatalf("original binary was altered despite failed SHA-256 check")
	}

	// 3. 恢复正确 SHA256SUMS.txt 后成功原子替换并赋予可执行权限
	tamperChecksum = false
	res, err := ApplySelfUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			APIBaseURL:        srv.URL,
			AllowCustomOrigin: true,
		},
		TargetExecutable: targetBin,
	})
	if err != nil {
		t.Fatalf("ApplySelfUpdate failed: %v", err)
	}
	if !res.HasUpdate || res.LatestVersion != "v1.2.0" {
		t.Fatalf("unexpected result: %+v", res)
	}
	upgradedBytes, err := os.ReadFile(targetBin)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(upgradedBytes, newBinPayload) {
		t.Fatalf("target binary content mismatch: got %q, want %q", upgradedBytes, newBinPayload)
	}
	st, err := os.Stat(targetBin)
	if err != nil || st.Mode().Perm()&0o111 == 0 {
		t.Fatalf("expected upgraded binary to be executable, mode=%v", st.Mode())
	}
}

func TestReleaseListStageAndApplyLatestViaMirror(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("tar.gz test targets unix archive format")
	}
	origVer := config.Version
	config.Version = "v1.3.0"
	defer func() { config.Version = origVer }()

	asset135 := ExpectedAssetName(config.Edition, "v1.3.5", runtime.GOOS, runtime.GOARCH)
	binEntry := ExpectedBinaryNameInArchive(config.Edition, runtime.GOOS, runtime.GOARCH)

	payload135 := []byte("#!/bin/sh\necho maillite-v1.3.5\n")
	arc135 := buildTestTarGz(t, binEntry, payload135)
	sum135 := sha256.Sum256(arc135)
	hex135 := hex.EncodeToString(sum135[:])

	var mirrorSrv *httptest.Server
	mirrorSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 模拟前缀镜像：请求路径以 /https://... 形式到达镜像服务
		switch {
		case strings.HasSuffix(r.URL.Path, "/repos/jzPPP3333/MailLite/releases"):
			list := []map[string]any{
				{
					"tag_name":     "v1.3.5",
					"name":         "MailLite v1.3.5",
					"body":         "### 🇨🇳 更新说明\n- 新增镜像源切换",
					"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/v1.3.5",
					"published_at": "2026-12-09T00:00:00Z",
					"assets": []map[string]any{
						{"name": asset135, "size": len(arc135), "browser_download_url": "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/" + asset135},
						{"name": "SHA256SUMS.txt", "size": 128, "browser_download_url": "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/SHA256SUMS.txt"},
					},
				},
				{
					"tag_name":     "v1.2.0",
					"name":         "MailLite v1.2.0",
					"body":         "### 🇨🇳 更新说明\n- 历史稳定版",
					"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/v1.2.0",
					"published_at": "2026-12-01T00:00:00Z",
				},
			}
			_ = json.NewEncoder(w).Encode(list)
		case strings.HasSuffix(r.URL.Path, "/v1.3.5/SHA256SUMS.txt"):
			_, _ = fmt.Fprintf(w, "%s  %s\n", hex135, asset135)
		case strings.HasSuffix(r.URL.Path, "/v1.3.5/"+asset135):
			_, _ = w.Write(arc135)
		default:
			http.NotFound(w, r)
		}
	}))
	defer mirrorSrv.Close()

	mirrorSrc := UpdateSource{
		ID:      "custom_mirror",
		Name:    "Test Mirror",
		BaseURL: mirrorSrv.URL,
	}
	dataDir := t.TempDir()

	// 1. 通过镜像源拉取版本列表并检查改写后的最新正式版下载直链
	checkRes, err := CheckLatestRelease(context.Background(), CheckOptions{
		Source:            mirrorSrc,
		DataDir:           dataDir,
		AllowCustomOrigin: true,
	})
	if err != nil {
		t.Fatalf("CheckLatestRelease via mirror failed: %v", err)
	}
	if checkRes.LatestVersion != "v1.3.5" || !checkRes.HasUpdate {
		t.Fatalf("unexpected mirror check result: latest=%q hasUpdate=%v", checkRes.LatestVersion, checkRes.HasUpdate)
	}
	if !strings.HasPrefix(checkRes.AssetURL, mirrorSrv.URL+"/") {
		t.Fatalf("expected mirror-rewritten asset URL, got %q", checkRes.AssetURL)
	}

	// 2. 预下载暂存最新版并验证本地清单与 SHA-256
	staged, _, err := StageUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			Source:            mirrorSrc,
			DataDir:           dataDir,
			AllowCustomOrigin: true,
		},
	})
	if err != nil || staged == nil || staged.Version != "v1.3.5" {
		t.Fatalf("StageUpdate failed: staged=%+v err=%v", staged, err)
	}
	if err := VerifyStagedFileSHA256(staged); err != nil {
		t.Fatalf("VerifyStagedFileSHA256 failed: %v", err)
	}

	// 3. 应用已验签暂存的最新正式版 v1.3.5（复用暂存包并原子替换）
	targetBin := filepath.Join(t.TempDir(), "maillite")
	if err := os.WriteFile(targetBin, []byte("current-v1.3.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	applyRes, err := ApplySelfUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			Source:            mirrorSrc,
			DataDir:           dataDir,
			AllowCustomOrigin: true,
		},
		TargetExecutable: targetBin,
	})
	if err != nil {
		t.Fatalf("ApplySelfUpdate to v1.3.5 failed: %v", err)
	}
	if applyRes.LatestVersion != "v1.3.5" || !applyRes.HasUpdate {
		t.Fatalf("unexpected apply result: %+v", applyRes)
	}
	gotBin, _ := os.ReadFile(targetBin)
	if !bytes.Equal(gotBin, payload135) {
		t.Fatalf("upgraded binary mismatch: got %q, want %q", gotBin, payload135)
	}

	// 4. 当前版本已是最新或更高版本时，绝不降级覆写
	config.Version = "v1.3.5"
	if err := os.WriteFile(targetBin, []byte("keep-current-v1.3.5"), 0o755); err != nil {
		t.Fatal(err)
	}
	noopRes, err := ApplySelfUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			Source:            mirrorSrc,
			DataDir:           dataDir,
			AllowCustomOrigin: true,
		},
		TargetExecutable: targetBin,
	})
	if err != nil {
		t.Fatalf("ApplySelfUpdate noop failed: %v", err)
	}
	if noopRes.HasUpdate {
		t.Fatalf("expected HasUpdate=false when already up to date, got %+v", noopRes)
	}
	gotAfterNoop, _ := os.ReadFile(targetBin)
	if string(gotAfterNoop) != "keep-current-v1.3.5" {
		t.Fatalf("expected binary untouched when up to date, got %q", gotAfterNoop)
	}
}

func TestStreamlinedAssetNamesAndUnifiedChecksumsFallback(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("tar.gz test targets unix archive format")
	}
	origVer := config.Version
	config.Version = "v1.3.8"
	defer func() { config.Version = origVer }()

	latestTag := "v1.4.0"
	// 模拟未来去除 -Full / -full 前缀后的简洁产物命名与合并单一 SHA256SUMS.txt
	streamlinedCLI := fmt.Sprintf("maillite-%s-%s-%s.tar.gz", latestTag, runtime.GOOS, runtime.GOARCH)
	streamlinedBin := fmt.Sprintf("maillite-%s-%s", runtime.GOOS, runtime.GOARCH)
	desktopCandidates := CandidateDesktopAssetNames("full", latestTag, runtime.GOOS, runtime.GOARCH, false)
	streamlinedDesktop := desktopCandidates[len(desktopCandidates)-1]

	newPayload := []byte("#!/bin/sh\necho maillite-v1.4.0-streamlined\n")
	arcBytes := buildTestTarGz(t, streamlinedBin, newPayload)
	sum := sha256.Sum256(arcBytes)
	hexSum := hex.EncodeToString(sum[:])

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/jzPPP3333/MailLite/releases":
			list := []map[string]any{
				{
					"tag_name":     latestTag,
					"name":         "MailLite v1.4.0",
					"body":         "Streamlined single-edition release",
					"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/v1.4.0",
					"published_at": "2026-12-10T00:00:00Z",
					"assets": []map[string]any{
						{"name": streamlinedCLI, "size": len(arcBytes), "browser_download_url": srv.URL + "/download/" + streamlinedCLI},
						{"name": streamlinedDesktop, "size": 4096, "browser_download_url": srv.URL + "/download/" + streamlinedDesktop},
						{"name": "SHA256SUMS.txt", "size": 128, "browser_download_url": srv.URL + "/download/SHA256SUMS.txt"},
					},
				},
			}
			_ = json.NewEncoder(w).Encode(list)
		case "/download/SHA256SUMS.txt":
			_, _ = fmt.Fprintf(w, "%s  %s\n", hexSum, streamlinedCLI)
		case "/download/" + streamlinedCLI:
			_, _ = w.Write(arcBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	checkRes, err := CheckLatestRelease(context.Background(), CheckOptions{
		APIBaseURL:        srv.URL,
		AllowCustomOrigin: true,
	})
	if err != nil {
		t.Fatalf("CheckLatestRelease failed for streamlined assets: %v", err)
	}
	if checkRes.AssetName != streamlinedCLI || checkRes.AssetURL == "" {
		t.Fatalf("expected streamlined CLI asset %q, got name=%q url=%q", streamlinedCLI, checkRes.AssetName, checkRes.AssetURL)
	}
	if checkRes.DesktopAssetName != streamlinedDesktop || checkRes.DesktopAssetURL == "" {
		t.Fatalf("expected streamlined desktop asset %q, got name=%q url=%q", streamlinedDesktop, checkRes.DesktopAssetName, checkRes.DesktopAssetURL)
	}
	if checkRes.DesktopChecksumsURL != checkRes.ChecksumsURL {
		t.Fatalf("expected desktop checksums URL to fall back to unified SHA256SUMS.txt, got %q vs %q", checkRes.DesktopChecksumsURL, checkRes.ChecksumsURL)
	}

	targetBin := filepath.Join(t.TempDir(), "maillite")
	if err := os.WriteFile(targetBin, []byte("old-v1.3.8"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := ApplySelfUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			APIBaseURL:        srv.URL,
			AllowCustomOrigin: true,
		},
		TargetExecutable: targetBin,
	}); err != nil {
		t.Fatalf("ApplySelfUpdate failed for streamlined archive: %v", err)
	}
	got, _ := os.ReadFile(targetBin)
	if !bytes.Equal(got, newPayload) {
		t.Fatalf("upgraded binary mismatch: got %q, want %q", got, newPayload)
	}
}

func TestDesktopCheckDoesNotFallbackToCLIAssetWhenDesktopAssetMissing(t *testing.T) {
	t.Setenv("MAILLITE_DESKTOP_MANAGED", "1")
	origVer := config.Version
	config.Version = "v1.3.14"
	defer func() { config.Version = origVer }()

	latestTag := "v1.3.15"
	cliAsset := ExpectedAssetName("full", latestTag, runtime.GOOS, runtime.GOARCH)
	releasePage := "https://github.com/jzPPP3333/MailLite/releases/tag/" + latestTag

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/jzPPP3333/MailLite/releases":
			list := []map[string]any{
				{
					"tag_name":     latestTag,
					"name":         latestTag,
					"body":         "### 更新说明（简体中文）\n- 测试空窗期",
					"html_url":     releasePage,
					"published_at": "2026-12-16T14:27:37Z",
					"assets": []map[string]any{
						{"name": cliAsset, "size": 7246664, "browser_download_url": srv.URL + "/download/" + cliAsset},
						{"name": "SHA256SUMS.txt", "size": 536, "browser_download_url": srv.URL + "/download/SHA256SUMS.txt"},
					},
				},
			}
			_ = json.NewEncoder(w).Encode(list)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	checkRes, err := CheckLatestRelease(context.Background(), CheckOptions{
		APIBaseURL:        srv.URL,
		AllowCustomOrigin: true,
	})
	if err != nil {
		t.Fatalf("CheckLatestRelease failed: %v", err)
	}
	if checkRes.InstallMethod != InstallDesktop {
		t.Fatalf("expected InstallDesktop, got %q", checkRes.InstallMethod)
	}
	if !checkRes.HasUpdate {
		t.Fatalf("expected HasUpdate=true")
	}
	if checkRes.CanSelfUpdate {
		t.Fatalf("expected CanSelfUpdate=false when desktop package is missing")
	}
	if checkRes.DesktopAssetURL != "" || checkRes.DesktopAssetSize != 0 {
		t.Fatalf("expected empty desktop asset metadata, got url=%q size=%d", checkRes.DesktopAssetURL, checkRes.DesktopAssetSize)
	}
	if checkRes.DirectDownloadURL != releasePage {
		t.Fatalf("desktop runtime must not fall back to CLI archive URL: got %q, want %q", checkRes.DirectDownloadURL, releasePage)
	}
}

func TestCheckLatestReleaseIgnoresOnlyInTrackTags(t *testing.T) {
	origVer := config.Version
	config.Version = "v1.3.22"
	defer func() { config.Version = origVer }()

	fullTag := "v1.3.23"
	cliAsset := ExpectedAssetName("full", fullTag, runtime.GOOS, runtime.GOARCH)
	fullPage := "https://github.com/jzPPP3333/MailLite/releases/tag/" + fullTag

	var gotPerPage string
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/jzPPP3333/MailLite/releases":
			gotPerPage = r.URL.Query().Get("per_page")
			list := []map[string]any{
				{
					"tag_name":     "onlyin-v9.9.9",
					"name":         "MailLite OnlyIn v9.9.9",
					"body":         "OnlyIn release must be ignored by Full updater",
					"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/onlyin-v9.9.9",
					"published_at": "2026-12-30T01:00:00Z",
					"assets":       []map[string]any{},
				},
				{
					"tag_name":     fullTag,
					"name":         "MailLite " + fullTag,
					"body":         "Full release notes",
					"html_url":     fullPage,
					"published_at": "2026-12-29T01:00:00Z",
					"assets": []map[string]any{
						{"name": cliAsset, "size": 4096, "browser_download_url": srv.URL + "/download/" + cliAsset},
						{"name": "SHA256SUMS.txt", "size": 128, "browser_download_url": srv.URL + "/download/SHA256SUMS.txt"},
					},
				},
			}
			_ = json.NewEncoder(w).Encode(list)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	checkRes, err := CheckLatestRelease(context.Background(), CheckOptions{
		APIBaseURL:        srv.URL,
		AllowCustomOrigin: true,
	})
	if err != nil {
		t.Fatalf("CheckLatestRelease failed: %v", err)
	}
	if gotPerPage != "30" {
		t.Fatalf("expected per_page=30 for dual-track repo filtering, got %q", gotPerPage)
	}
	if checkRes.LatestVersion != fullTag {
		t.Fatalf("Full updater must ignore onlyin-v9.9.9 and resolve %q, got %q", fullTag, checkRes.LatestVersion)
	}
	if len(checkRes.Releases) != 1 || checkRes.Releases[0].Version != fullTag {
		t.Fatalf("unexpected filtered releases: %+v", checkRes.Releases)
	}
}
