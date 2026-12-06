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
