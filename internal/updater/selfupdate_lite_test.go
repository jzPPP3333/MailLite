//go:build lite

package updater

import (
	"archive/tar"
	"archive/zip"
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
	"testing"

	"mailbox-hub/internal/config"
)

func buildOnlyInArchive(t *testing.T, innerName string, payload []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	if runtime.GOOS == "windows" {
		zw := zip.NewWriter(&buf)
		fw, err := zw.Create(innerName)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write(payload); err != nil {
			t.Fatal(err)
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}
	gw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gw)
	if err := tw.WriteHeader(&tar.Header{
		Name: innerName,
		Mode: 0o755,
		Size: int64(len(payload)),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(payload); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestOnlyInAutoStageAndApplySelfUpdateFromOnlyInTrack(t *testing.T) {
	origVer := config.Version
	config.Version = "v1.3.19"
	defer func() { config.Version = origVer }()

	if got := BuiltinUpdateSources(); len(got) != 1 || got[0].ID != SourceIDGitHub {
		t.Fatalf("onlyin edition must expose only official github source, got %+v", got)
	}
	if _, err := SanitizeCustomSources([]UpdateSource{{ID: "c1", Name: "Mirror", BaseURL: "https://mirror.example.com"}}, false); err == nil {
		t.Fatal("onlyin edition must reject custom third-party mirrors")
	}

	rawTag := "onlyin-v1.4.0"
	semver := "v1.4.0"
	assetName := ExpectedAssetName("lite", semver, runtime.GOOS, runtime.GOARCH)
	innerBin := ExpectedBinaryNameInArchive("lite", runtime.GOOS, runtime.GOARCH)
	newPayload := []byte("#!/bin/sh\necho maillite-onlyin-v1.4.0\n")
	archiveBytes := buildOnlyInArchive(t, innerBin, newPayload)
	sum := sha256.Sum256(archiveBytes)
	sumsTxt := fmt.Sprintf("%s  %s\n", hex.EncodeToString(sum[:]), assetName)

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/jzPPP3333/MailLite/releases":
			list := []map[string]any{
				{
					"tag_name":     "v9.9.9",
					"name":         "MailLite v9.9.9",
					"body":         "Full release must be ignored by OnlyIn updater",
					"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/v9.9.9",
					"published_at": "2026-12-30T05:00:00Z",
					"assets":       []map[string]any{},
				},
				{
					"tag_name":     rawTag,
					"name":         "MailLite OnlyIn " + semver,
					"body":         "OnlyIn automatic download update",
					"html_url":     "https://github.com/jzPPP3333/MailLite/releases/tag/" + rawTag,
					"published_at": "2026-12-30T04:00:00Z",
					"assets": []map[string]any{
						{"name": assetName, "size": len(archiveBytes), "browser_download_url": srv.URL + "/download/" + rawTag + "/" + assetName},
						{"name": "SHA256SUMS.txt", "size": len(sumsTxt), "browser_download_url": srv.URL + "/download/" + rawTag + "/SHA256SUMS.txt"},
					},
				},
			}
			_ = json.NewEncoder(w).Encode(list)
		case "/download/" + rawTag + "/SHA256SUMS.txt":
			_, _ = w.Write([]byte(sumsTxt))
		case "/download/" + rawTag + "/" + assetName:
			_, _ = w.Write(archiveBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dataDir := t.TempDir()
	staged, checkRes, err := StageUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			APIBaseURL:        srv.URL,
			DataDir:           dataDir,
			AllowCustomOrigin: true,
		},
	})
	if err != nil {
		t.Fatalf("OnlyIn StageUpdate failed: %v", err)
	}
	if checkRes == nil || !checkRes.HasUpdate || checkRes.LatestVersion != semver {
		t.Fatalf("unexpected OnlyIn check result: %+v", checkRes)
	}
	if checkRes.ReleaseURL != "https://github.com/jzPPP3333/MailLite/releases/tag/"+rawTag {
		t.Fatalf("unexpected OnlyIn release URL: %q", checkRes.ReleaseURL)
	}
	if staged == nil || !staged.Ready || staged.Version != semver || staged.Edition != "lite" {
		t.Fatalf("unexpected staged OnlyIn update: %+v", staged)
	}

	targetBin := filepath.Join(t.TempDir(), "maillite-onlyin")
	if err := os.WriteFile(targetBin, []byte("old-v1.3.19"), 0o755); err != nil {
		t.Fatal(err)
	}
	res, err := ApplySelfUpdate(context.Background(), ApplyOptions{
		CheckOptions: CheckOptions{
			APIBaseURL:        srv.URL,
			DataDir:           dataDir,
			AllowCustomOrigin: true,
		},
		TargetExecutable: targetBin,
	})
	if err != nil {
		t.Fatalf("OnlyIn ApplySelfUpdate failed: %v", err)
	}
	if res == nil || !res.HasUpdate || res.LatestVersion != semver {
		t.Fatalf("unexpected OnlyIn apply result: %+v", res)
	}
	got, err := os.ReadFile(targetBin)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, newPayload) {
		t.Fatalf("upgraded OnlyIn binary mismatch: got %q, want %q", got, newPayload)
	}
}
