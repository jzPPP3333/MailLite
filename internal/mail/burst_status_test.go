//go:build lite

package mail

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type burstMockState struct {
	mu       sync.Mutex
	commands []string
	uidNext  uint32
	newMail  bool
	rawMail  []byte
}

func (s *burstMockState) record(cmd string) {
	s.mu.Lock()
	s.commands = append(s.commands, cmd)
	s.mu.Unlock()
}

func (s *burstMockState) snapshot() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.commands)
}

func (s *burstMockState) setNewMail(raw []byte, uidNext uint32) {
	s.mu.Lock()
	s.newMail = true
	s.rawMail = raw
	s.uidNext = uidNext
	s.mu.Unlock()
}

func (s *burstMockState) getUIDNext() (uint32, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.uidNext, s.newMail
}

func serveBurstMock(state *burstMockState) func(conn net.Conn) {
	return func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* PREAUTH [CAPABILITY IMAP4rev1] Mock ready\r\n")
		sc := bufio.NewScanner(conn)
		sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			state.record(line)
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			uidNext, hasNew := state.getUIDNext()
			switch {
			case strings.HasPrefix(upper, "STATUS "):
				uidNextVal := uidNext
				if !hasNew {
					uidNextVal = 11
				}
				_, _ = fmt.Fprintf(conn, "* STATUS Junk (UIDVALIDITY 7 UIDNEXT %d)\r\n%s OK STATUS completed\r\n", uidNextVal, tag)
			case strings.HasPrefix(upper, "EXAMINE "):
				if strings.Contains(upper, "JUNK") {
					exists := 0
					un := uint32(11)
					if hasNew {
						exists = 1
						un = uidNext
					}
					_, _ = fmt.Fprintf(conn, "* %d EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT %d] ok\r\n%s OK [READ-ONLY] EXAMINE completed\r\n", exists, un, tag)
				} else {
					_, _ = fmt.Fprintf(conn, "* 0 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 1] ok\r\n%s OK [READ-ONLY] EXAMINE completed\r\n", tag)
				}
			case strings.HasPrefix(upper, "SELECT "):
				_, _ = fmt.Fprintf(conn, "* 0 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 1] ok\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
			case strings.HasPrefix(upper, "UID FETCH "):
				if hasNew && strings.Contains(upper, "RFC822.SIZE") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 11 RFC822.SIZE %d)\r\n%s OK UID FETCH completed\r\n", len(state.rawMail), tag)
				} else {
					_, _ = fmt.Fprintf(conn, "%s OK UID FETCH completed\r\n", tag)
				}
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 11 FLAGS (\\Seen) RFC822.SIZE %d INTERNALDATE \"27-Dec-2026 10:00:00 +0800\" BODY[] {%d}\r\n%s)\r\n%s OK FETCH completed\r\n", len(state.rawMail), len(state.rawMail), state.rawMail, tag)
				} else {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 11 RFC822.SIZE %d)\r\n%s OK FETCH completed\r\n", len(state.rawMail), tag)
				}
			case strings.HasPrefix(upper, "UID STORE "), strings.HasPrefix(upper, "STORE "):
				_, _ = fmt.Fprintf(conn, "%s BAD unexpected STORE\r\n", tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	}
}

func setupBurstWorker(t *testing.T, email string) (*store.Store, *Manager, *AccountWorker, *store.Account) {
	t.Helper()
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "burst.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := NewManager(st, notify.NewHub(), dir)
	t.Cleanup(mgr.Stop)
	acc, err := st.CreateAccount(store.AccountInput{
		Email:     email,
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		Password:  "mock-password",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	w := newAccountWorker(acc.ID, st, mgr.hub, dir, nil)
	w.manager = mgr
	return st, mgr, w, acc
}

func TestBurstSpamStatusZeroSelectAndReadonlyFetch(t *testing.T) {
	st, _, w, acc := setupBurstWorker(t, "burst@example.com")
	if err := st.UpdateFolderCursor(acc.ID, "Junk", 7, 10); err != nil {
		t.Fatalf("UpdateFolderCursor 失败: %v", err)
	}
	newRaw := []byte(strings.Join([]string{
		"From: Security <security@example.com>",
		"To: burst@example.com",
		"Subject: New OTP in junk",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"Your verification code is 771234.",
	}, "\r\n"))
	state := &burstMockState{uidNext: 11}
	cli, rawConn := dialMockIMAPSession(t, serveBurstMock(state))
	defer cli.Close()

	w.ActivateOTPBurst(90 * time.Second)
	if !w.isBurstWindow() {
		t.Fatalf("ActivateOTPBurst 后应处于 Burst 窗口")
	}

	// 1. 垃圾箱无新信：只发 STATUS，严禁对垃圾箱 SELECT/EXAMINE
	if !w.spamFolderUnchangedByStatus(context.Background(), cli, rawConn, acc, "Junk") {
		t.Fatalf("垃圾箱游标未变化时应判定为无新信")
	}
	snap := state.snapshot()
	hasStatus := false
	for _, cmd := range snap {
		u := strings.ToUpper(cmd)
		if strings.Contains(u, " STATUS ") {
			hasStatus = true
		}
		if strings.Contains(u, "EXAMINE ") || strings.Contains(u, "SELECT ") {
			t.Fatalf("零切箱快巡不应发送 SELECT/EXAMINE，实际命令: %q", snap)
		}
		if strings.Contains(u, "STORE ") {
			t.Fatalf("严格只读模式禁止 STORE，实际命令: %q", snap)
		}
	}
	if !hasStatus {
		t.Fatalf("快巡应发送 STATUS 探测，实际命令: %q", snap)
	}

	// 2. 投递新邮件使 UIDNext 增长：STATUS 判定失效，走只读 EXAMINE 拉取入库且全程零 STORE
	state.setNewMail(newRaw, 12)
	if w.spamFolderUnchangedByStatus(context.Background(), cli, rawConn, acc, "Junk") {
		t.Fatalf("UIDNext 增长后不应再判定为无新信")
	}
	if _, err := w.syncSpamFolder(context.Background(), cli, rawConn, acc, "Junk"); err != nil {
		t.Fatalf("syncSpamFolder 失败: %v", err)
	}
	snap = state.snapshot()
	junkExamine := 0
	for _, cmd := range snap {
		u := strings.ToUpper(cmd)
		if strings.Contains(u, "EXAMINE ") && strings.Contains(u, "JUNK") {
			junkExamine++
		}
		if strings.Contains(u, "SELECT ") && strings.Contains(u, "JUNK") {
			t.Fatalf("垃圾箱必须只读 EXAMINE，实际命令: %q", snap)
		}
		if strings.Contains(u, "STORE ") {
			t.Fatalf("严格只读模式禁止 STORE，实际命令: %q", snap)
		}
	}
	if junkExamine != 1 {
		t.Fatalf("新邮件到达应通过只读 EXAMINE 巡检垃圾箱一次，实际 %d 次，命令: %q", junkExamine, snap)
	}
	msgs, total, err := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Filter: "spam", Limit: 10})
	if err != nil || total != 1 || len(msgs) != 1 {
		t.Fatalf("新垃圾箱邮件未入库: total=%d len=%d err=%v 命令=%q", total, len(msgs), err, snap)
	}
	if msgs[0].Mailbox != "Junk" || msgs[0].UID != 11 {
		t.Fatalf("入库邮件字段不符: %+v", msgs[0])
	}
	if msgs[0].OTPCode != "771234" {
		t.Fatalf("垃圾箱验证码提取不符: got=%q", msgs[0].OTPCode)
	}
	if _, lastUID, exists := st.GetFolderCursor(acc.ID, "Junk"); !exists || lastUID != 11 {
		t.Fatalf("垃圾箱游标应推进到 11，实际 exists=%v lastUID=%d", exists, lastUID)
	}
}

func TestDiscoverNestedJunkWhenTopLevelSentExists(t *testing.T) {
	_, _, wk, acc := setupBurstWorker(t, "nested@example.com")
	cli, rawConn := dialMockIMAPSession(t, func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* PREAUTH [CAPABILITY IMAP4rev1] Dovecot ready\r\n")
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			line := sc.Text()
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			if strings.HasPrefix(upper, "LIST ") {
				if strings.Contains(upper, "INBOX.%") {
					_, _ = fmt.Fprintf(conn, "* LIST (\\HasNoChildren \\Junk) \".\" \"INBOX.Junk\"\r\n%s OK LIST completed\r\n", tag)
				} else {
					_, _ = fmt.Fprintf(conn, "* LIST (\\HasNoChildren) \".\" \"INBOX\"\r\n* LIST (\\HasNoChildren \\Sent) \".\" \"Sent\"\r\n%s OK LIST completed\r\n", tag)
				}
				continue
			}
			_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
		}
	})
	defer cli.Close()
	spamBox, sentBox, err := discoverSpecialMailboxesOnClient(context.Background(), cli, rawConn, acc, nil)
	if err != nil {
		t.Fatalf("discoverSpecialMailboxesOnClient 失败: %v", err)
	}
	if spamBox != "INBOX.Junk" || sentBox != "Sent" {
		t.Fatalf("嵌套垃圾箱发现结果不符: spam=%q sent=%q", spamBox, sentBox)
	}
	if wk == nil {
		t.Fatal("worker 不应为空")
	}
}

func TestAcquireDialSlotGlobalAndPerHostLimits(t *testing.T) {
	mgr := &Manager{}
	ctx := context.Background()
	var held []func()
	releaseAll := func() {
		for _, rel := range held {
			rel()
		}
		held = nil
	}
	defer releaseAll()

	// 单 Host 上限 3
	for i := 0; i < maxConcurrentPerHostDials; i++ {
		rel, err := mgr.acquireDialSlot(ctx, "IMAP.Example.com")
		if err != nil {
			t.Fatalf("同 Host 第 %d 个槽位不应阻塞: %v", i+1, err)
		}
		held = append(held, rel)
	}
	blockedCtx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := mgr.acquireDialSlot(blockedCtx, "imap.example.com"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("超出单 Host 上限应阻塞至 ctx 超时，实际 err=%v", err)
	}
	// 等待单 Host 槽位期间已获取的全局槽位必须归还
	mgr.dialMu.Lock()
	globalUsed := len(mgr.dialGlobalSem)
	mgr.dialMu.Unlock()
	if globalUsed != maxConcurrentPerHostDials {
		t.Fatalf("取消等待单 Host 后应归还全局槽位: used=%d want=%d", globalUsed, maxConcurrentPerHostDials)
	}

	// 全局上限 6：再取另一 Host 的 3 个槽位后打满
	for i := 0; i < maxConcurrentPerHostDials; i++ {
		rel, err := mgr.acquireDialSlot(ctx, "imap.other.example")
		if err != nil {
			t.Fatalf("另一 Host 第 %d 个槽位不应阻塞: %v", i+1, err)
		}
		held = append(held, rel)
	}
	globalCtx, globalCancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer globalCancel()
	if _, err := mgr.acquireDialSlot(globalCtx, "imap.third.example"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("超出全局上限应阻塞至 ctx 超时，实际 err=%v", err)
	}

	// 幂等释放并确认槽位全部回收
	cancelCtx, cancelFn := context.WithCancel(ctx)
	cancelFn()
	if _, err := mgr.acquireDialSlot(cancelCtx, "imap.other.example"); !errors.Is(err, context.Canceled) {
		t.Fatalf("已取消 ctx 应立即返回 context.Canceled，实际 err=%v", err)
	}
	releaseAll()
	mgr.dialMu.Lock()
	globalLeft := len(mgr.dialGlobalSem)
	for _, sem := range mgr.dialHostSems {
		if len(sem) != 0 {
			t.Fatalf("所有 Host 信号量应归还为空")
		}
	}
	mgr.dialMu.Unlock()
	if globalLeft != 0 {
		t.Fatalf("全局信号量应归还为空，实际 %d", globalLeft)
	}
	// 释放后仍可重新获取
	rel, err := mgr.acquireDialSlot(ctx, "imap.example.com")
	if err != nil {
		t.Fatalf("释放后重新获取槽位失败: %v", err)
	}
	rel()
	rel() // sync.Once 保证重复释放不 panic/下溢
}
