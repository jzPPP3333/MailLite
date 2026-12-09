package mail

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"mailbox-hub/internal/store"
)

func TestIsPathWithinDirAndSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	baseDir := filepath.Join(root, "attachments")
	if err := os.MkdirAll(filepath.Join(baseDir, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	siblingDir := filepath.Join(root, "attachments_evil")
	if err := os.MkdirAll(siblingDir, 0o700); err != nil {
		t.Fatal(err)
	}

	insideFile := filepath.Join(baseDir, "demo.mp4")
	if err := os.WriteFile(insideFile, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}
	nestedFile := filepath.Join(baseDir, "sub", "clip.mov")
	if err := os.WriteFile(nestedFile, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(siblingDir, "secret.txt")
	if err := os.WriteFile(outsideFile, []byte("top-secret"), 0o600); err != nil {
		t.Fatal(err)
	}

	escapeLink := filepath.Join(baseDir, "escape.mp4")
	if err := os.Symlink(outsideFile, escapeLink); err != nil {
		t.Fatal(err)
	}
	danglingEscapeLink := filepath.Join(baseDir, "dangling.mp4")
	if err := os.Symlink(filepath.Join(siblingDir, "nonexistent.txt"), danglingEscapeLink); err != nil {
		t.Fatal(err)
	}
	insideLink := filepath.Join(baseDir, "alias.mp4")
	if err := os.Symlink(insideFile, insideLink); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		target string
		base   string
		want   bool
	}{
		{name: "empty target", target: "", base: baseDir, want: false},
		{name: "empty base", target: insideFile, base: "", want: false},
		{name: "base dir itself", target: baseDir, base: baseDir, want: false},
		{name: "regular file inside base", target: insideFile, base: baseDir, want: true},
		{name: "nested file inside base", target: nestedFile, base: baseDir, want: true},
		{name: "not-yet-created file inside base", target: filepath.Join(baseDir, "new_cache.mp4"), base: baseDir, want: true},
		{name: "inside symlink to inside file", target: insideLink, base: baseDir, want: true},
		{name: "sibling prefix dir", target: outsideFile, base: baseDir, want: false},
		{name: "dotdot traversal", target: filepath.Join(baseDir, "..", "attachments_evil", "secret.txt"), base: baseDir, want: false},
		{name: "symlink escape to outside file", target: escapeLink, base: baseDir, want: false},
		{name: "dangling symlink escape", target: danglingEscapeLink, base: baseDir, want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isPathWithinDir(tc.target, tc.base); got != tc.want {
				t.Fatalf("isPathWithinDir(%q, %q) = %v, want %v", tc.target, tc.base, got, tc.want)
			}
		})
	}
}

func TestFetchAttachmentOnDemandGuards(t *testing.T) {
	root := t.TempDir()
	attDir := filepath.Join(root, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(root, "outside-secret.txt")
	if err := os.WriteFile(outsideFile, []byte("secret-payload"), 0o600); err != nil {
		t.Fatal(err)
	}
	escapeLink := filepath.Join(attDir, "link-escape.mp4")
	if err := os.Symlink(outsideFile, escapeLink); err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(nil, nil, attDir)
	defer mgr.Stop()

	// 1. 直接越界路径必须被拒绝
	_, err := mgr.FetchAttachmentOnDemand(context.Background(), &store.Attachment{
		ID:         1,
		Filename:   "outside-secret.txt",
		LocalPath:  outsideFile,
		PartID:     "2",
		MessageUID: 10,
	})
	if !errors.Is(err, ErrAttachmentPathOutsideDir) {
		t.Fatalf("expected ErrAttachmentPathOutsideDir for outside file, got %v", err)
	}

	// 2. 目录内符号链接逃逸必须被拒绝
	_, err = mgr.FetchAttachmentOnDemand(context.Background(), &store.Attachment{
		ID:         2,
		Filename:   "link-escape.mp4",
		LocalPath:  escapeLink,
		PartID:     "2",
		MessageUID: 11,
	})
	if !errors.Is(err, ErrAttachmentPathOutsideDir) {
		t.Fatalf("expected ErrAttachmentPathOutsideDir for symlink escape, got %v", err)
	}

	// 3. 超出 64 MB 体积上限的附件必须在连接 IMAP 前提前拒绝
	_, err = mgr.FetchAttachmentOnDemand(context.Background(), &store.Attachment{
		ID:         3,
		Filename:   "giant-4k.mp4",
		Size:       maxOnDemandAttachmentBytes + 1,
		PartID:     "2",
		MessageUID: 12,
	})
	if !errors.Is(err, ErrAttachmentTooLarge) {
		t.Fatalf("expected ErrAttachmentTooLarge for >64MB attachment, got %v", err)
	}

	// 4. 并发信号量槽位上限（3）与等待期间 ctx.Done() 取消语义验证
	var releases []func()
	for i := 0; i < maxConcurrentAttachmentFetch; i++ {
		rel, sErr := mgr.acquireAttachmentFetchSlot(context.Background())
		if sErr != nil {
			t.Fatalf("acquire slot %d failed: %v", i, sErr)
		}
		releases = append(releases, rel)
	}

	waitCtx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	_, err = mgr.fetchAttachmentFromIMAP(waitCtx, &store.Attachment{
		ID:         0,
		Filename:   "queued.mp4",
		Size:       1024,
		PartID:     "2",
		MessageUID: 13,
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected context.DeadlineExceeded while semaphore full, got %v", err)
	}

	// 释放一个槽位后可立即重新获取
	releases[0]()
	relNext, err := mgr.acquireAttachmentFetchSlot(context.Background())
	if err != nil {
		t.Fatalf("expected acquire slot to succeed after release, got %v", err)
	}
	relNext()
	for _, rel := range releases[1:] {
		rel()
	}
}
