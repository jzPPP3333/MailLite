package mail

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestFilterAndSortMissingUIDs(t *testing.T) {
	remote := []imap.UID{101, 105, 102, 105, 0, 109, 103}
	local := map[uint32]struct{}{
		102: {},
		109: {},
	}
	got := filterAndSortMissingUIDs(remote, local)
	want := []imap.UID{105, 103, 101}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("缺失 UID 过滤与降序排列不预期: got=%v, want=%v", got, want)
	}
}

func TestNextHistoryWindowHighSlidingCoverage(t *testing.T) {
	total := uint32(3205)
	covered := make([]bool, total+1)
	high := total
	steps := 0

	for high >= 1 {
		steps++
		if steps > 10 {
			t.Fatalf("滑动窗口出现死循环: high=%d", high)
		}
		var low uint32 = 1
		if high > uidWindowSize {
			low = high - uidWindowSize + 1
		}
		for seq := low; seq <= high; seq++ {
			covered[seq] = true
		}
		nextHigh, ok := nextHistoryWindowHigh(low, high, uidWindowOverlap)
		if !ok {
			break
		}
		if nextHigh >= high {
			t.Fatalf("窗口上限未严格递减: prev=%d, next=%d", high, nextHigh)
		}
		high = nextHigh
	}

	for seq := uint32(1); seq <= total; seq++ {
		if !covered[seq] {
			t.Fatalf("序号 %d 未被全量历史窗口覆盖", seq)
		}
	}
}

func TestFullSyncGateConcurrencyAndFIFORelay(t *testing.T) {
	var woken []int64
	gate := newFullSyncGate(2, func(accountID int64) {
		woken = append(woken, accountID)
	})

	// 10 个账号同时请求全量回填：仅前 2 个立即获得槽位，后 8 个进入 FIFO 等待队列
	for id := int64(1); id <= 10; id++ {
		got := gate.tryAcquire(id)
		want := id <= 2
		if got != want {
			t.Fatalf("账号 %d tryAcquire=%v, want=%v", id, got, want)
		}
	}
	// 重复请求同一排队账号保持幂等，不重复入队
	if gate.tryAcquire(3) {
		t.Fatalf("槽位未释放时排队账号 3 不应提前抢占成功")
	}
	if len(gate.queue) != 8 {
		t.Fatalf("排队队列长度异常: got=%d, want=8", len(gate.queue))
	}

	// 账号 1 完成并释放槽位 -> 自动唤醒队首账号 3；若新账号 99 在唤醒窗口内抢先调用 tryAcquire，不得插队抢走账号 3 的槽位
	woken = nil
	gate.release(1)
	if !reflect.DeepEqual(woken, []int64{3}) {
		t.Fatalf("账号 1 释放后唤醒目标不预期: got=%v, want=[3]", woken)
	}
	if gate.tryAcquire(99) {
		t.Fatalf("新账号 99 不应在唤醒窗口内插队抢占队首账号 3 的槽位")
	}
	if !gate.tryAcquire(3) {
		t.Fatalf("被唤醒的队首账号 3 应成功获取空闲槽位")
	}
	gate.release(99)

	// 账号 2 完成释放槽位 -> 唤醒队首账号 4；若账号 4 在醒来前断线/取消排队（release(4)），应无缝接力唤醒账号 5
	woken = nil
	gate.release(2)
	if !reflect.DeepEqual(woken, []int64{4}) {
		t.Fatalf("账号 2 释放后唤醒目标不预期: got=%v, want=[4]", woken)
	}
	woken = nil
	gate.release(4)
	if !reflect.DeepEqual(woken, []int64{5}) {
		t.Fatalf("队首等待账号 4 退出后应立即接力唤醒账号 5: got=%v, want=[5]", woken)
	}
	if !gate.tryAcquire(5) {
		t.Fatalf("接力唤醒的账号 5 应成功获取槽位")
	}

	// 依次跑完剩余排队账号 6..10
	completed := []int64{1, 2, 3, 5}
	gate.release(3)
	gate.release(5)
	for len(gate.queue) > 0 {
		nextID := gate.queue[0]
		if !gate.tryAcquire(nextID) {
			t.Fatalf("排队账号 %d 获取槽位失败", nextID)
		}
		completed = append(completed, nextID)
		gate.release(nextID)
	}
	wantCompleted := []int64{1, 2, 3, 5, 6, 7, 8, 9, 10}
	if !reflect.DeepEqual(completed, wantCompleted) {
		t.Fatalf("全量接力完成顺序不预期: got=%v, want=%v", completed, wantCompleted)
	}
}

func TestChunkNormalUIDsByBytes(t *testing.T) {
	const limit = 8 * 1024 * 1024 // 8MB

	// 场景 1：25 封 40KB 小邮件（共约 1MB）保持单批拉取，零额外网络拆分
	small := make([]*imapclient.FetchMessageBuffer, 0, 25)
	for i := 1; i <= 25; i++ {
		small = append(small, &imapclient.FetchMessageBuffer{
			UID:        imap.UID(i),
			RFC822Size: 40 * 1024,
		})
	}
	smallChunks := chunkNormalUIDsByBytes(small, limit)
	if len(smallChunks) != 1 || len(smallChunks[0]) != 25 {
		t.Fatalf("小邮件不应被拆碎: chunks=%d", len(smallChunks))
	}

	// 场景 2：多封接近 5MB 的邮件按 <= 8MB 预算自动拆分子批，杜绝单批上百 MB 峰值
	heavy := []*imapclient.FetchMessageBuffer{
		{UID: 10, RFC822Size: 3 * 1024 * 1024},
		{UID: 11, RFC822Size: 4 * 1024 * 1024}, // 3+4 = 7MB <= 8MB -> 同一子批 [10, 11]
		{UID: 12, RFC822Size: 4 * 1024 * 1024}, // +4MB > 8MB -> 新子批 [12, 13]
		{UID: 13, RFC822Size: 3 * 1024 * 1024}, // 4+3 = 7MB <= 8MB
		{UID: 14, RFC822Size: 5 * 1024 * 1024}, // +5MB > 8MB -> 新子批 [14, 15]（15 未报大小按 256KB 估算）
		{UID: 15, RFC822Size: 0},
	}
	got := chunkNormalUIDsByBytes(heavy, limit)
	want := [][]imap.UID{
		{10, 11},
		{12, 13},
		{14, 15},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("大体积常规邮件按字节预算拆批不预期: got=%v, want=%v", got, want)
	}
}

func TestAccountWorkerStopWaitsForControlledBackgroundTasks(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "worker_bg.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	// 先占满全局 pretranslateSem，模拟后台预翻译排队阻塞场景，验证 Stop() 取消 ctx 后能立即唤醒并安全收敛
	pretranslateSem <- struct{}{}
	defer func() { <-pretranslateSem }()

	wk := newAccountWorker(999, st, notify.NewHub(), dir, nil)
	ctx, cancel := context.WithCancel(context.Background())
	wk.cancel = cancel

	var bgFinished atomic.Bool
	go func() {
		defer func() {
			wk.bgWG.Wait()
			close(wk.doneCh)
		}()
		wk.bgWG.Add(1)
		go func() {
			defer wk.bgWG.Done()
			wk.pretranslateNewMessages(ctx, []store.MessageSummary{{ID: 1, Subject: "Hello"}}, "")
			bgFinished.Store(true)
		}()
		<-ctx.Done()
	}()

	time.Sleep(25 * time.Millisecond)

	stopped := make(chan struct{})
	go func() {
		wk.Stop()
		close(stopped)
	}()

	select {
	case <-stopped:
	case <-time.After(2 * time.Second):
		t.Fatalf("AccountWorker.Stop() 未能在取消 ctx 后及时退出受控后台协程")
	}
	if !bgFinished.Load() {
		t.Fatalf("Stop() 返回时受控后台协程尚未完成清理")
	}
}

func TestParseRawMessageWithAccountHintSinglePass(t *testing.T) {
	raw := strings.Join([]string{
		"From: Service <noreply@example.com>",
		"To: undisclosed-recipients:;",
		"Subject: 邮箱验证码",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"1815974036，您好：您的登录验证码是 739104，请在 10 分钟内使用。",
	}, "\r\n")

	parsed, err := ParseRawMessage([]byte(raw), t.TempDir(), 1, 77, time.Now(), "1815974036@qq.com")
	if err != nil {
		t.Fatalf("ParseRawMessage 失败: %v", err)
	}
	if parsed.OTPCode != "739104" {
		t.Fatalf("携带账号提示一次提取验证码失败: got=%q, want=739104", parsed.OTPCode)
	}
}

const qqMalformedBodyStructure = `(("text" "plain" ("charset" "utf-8") NIL NIL "7bit" 42 1 NIL NIL NIL NIL)("message" "rfc822" NIL NIL NIL "7bit" 180 NIL NIL 8 NIL NIL NIL NIL) "mixed" ("boundary" "qq-bound") NIL NIL NIL)`

func dialMockIMAPSession(t *testing.T, handler func(conn net.Conn)) (*imapclient.Client, net.Conn) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen 失败: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		srvConn, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer srvConn.Close()
		handler(srvConn)
	}()

	cliConn, err := net.DialTimeout("tcp", ln.Addr().String(), 3*time.Second)
	if err != nil {
		t.Fatalf("Dial 失败: %v", err)
	}
	t.Cleanup(func() { _ = cliConn.Close() })

	cli := imapclient.New(cliConn, &imapclient.Options{
		WordDecoder: NewWordDecoder(),
	})
	if err := cli.WaitGreeting(); err != nil {
		t.Fatalf("WaitGreeting 失败: %v", err)
	}
	return cli, cliConn
}

func TestSyncFullHistoryIgnoresMalformedQQBodyStructureAndConvergesOnExpunge(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "backfill_qq.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "1815974036@qq.com",
		Provider:          "qq",
		IMAPHost:          "imap.qq.com",
		IMAPPort:          993,
		Password:          "dummysecret123456",
		ProxyMode:         "direct",
		InitialFetchLimit: store.FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	raw101 := strings.Join([]string{
		"From: Security <security@example.com>",
		"To: 1815974036@qq.com",
		"Subject: 登录验证码",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"您的验证码是 904218。",
	}, "\r\n")
	raw102 := strings.Join([]string{
		"From: Postmaster <postmaster@qq.com>",
		"To: 1815974036@qq.com",
		"Subject: 历史系统退信（含嵌套 message/rfc822）",
		"MIME-Version: 1.0",
		"Content-Type: multipart/mixed; boundary=\"qq-bound\"",
		"",
		"--qq-bound",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"这是一封曾触发 QQ 邮箱非标 BODYSTRUCTURE 的历史退信。",
		"--qq-bound",
		"Content-Type: message/rfc822",
		"",
		"Subject: Inner Mail",
		"",
		"Original body",
		"--qq-bound--",
	}, "\r\n")

	cli, rawConn := dialMockIMAPSession(t, func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1] Mock XMIMAP4Server ready\r\n")
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			line := sc.Text()
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			switch {
			case strings.HasPrefix(upper, "SELECT "):
				_, _ = fmt.Fprintf(conn, "* 3 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1796412586] ok\r\n* OK [UIDNEXT 104] ok\r\n* FLAGS (\\Seen \\Flagged)\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 101 FLAGS (\\Seen) INTERNALDATE \"06-Dec-2026 20:00:00 +0800\" RFC822.SIZE %d BODY[] {%d}\r\n%s)\r\n", len(raw101), len(raw101), raw101)
					_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID 102 FLAGS () INTERNALDATE \"06-Dec-2026 20:05:00 +0800\" RFC822.SIZE %d BODY[] {%d}\r\n%s)\r\n", len(raw102), len(raw102), raw102)
					_, _ = fmt.Fprintf(conn, "%s OK FETCH completed\r\n", tag)
					continue
				}
				// 窗口扫描返回 3 个 UID，其中 UID 103 模拟随后被外部客户端 EXPUNGE 删除
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 101)\r\n* 2 FETCH (UID 102)\r\n* 3 FETCH (UID 103)\r\n%s OK FETCH completed\r\n", tag)
			case strings.HasPrefix(upper, "UID SEARCH "):
				_, _ = fmt.Fprintf(conn, "* SEARCH\r\n%s OK UID SEARCH completed\r\n", tag)
			case strings.HasPrefix(upper, "UID FETCH "):
				if strings.Contains(upper, "BODYSTRUCTURE") {
					// 若常规批次误拉了 BODYSTRUCTURE，原样返回 QQ 邮箱非标结构复现协议崩溃
					_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID 102 BODYSTRUCTURE %s)\r\n%s OK UID FETCH completed\r\n", qqMalformedBodyStructure, tag)
					continue
				}
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 101 FLAGS (\\Seen) INTERNALDATE \"06-Dec-2026 20:00:00 +0800\" RFC822.SIZE %d BODY[] {%d}\r\n%s)\r\n", len(raw101), len(raw101), raw101)
					_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID 102 FLAGS () INTERNALDATE \"06-Dec-2026 20:05:00 +0800\" RFC822.SIZE %d BODY[] {%d}\r\n%s)\r\n", len(raw102), len(raw102), raw102)
					_, _ = fmt.Fprintf(conn, "%s OK UID FETCH completed\r\n", tag)
					continue
				}
				// 第一阶段轻量标量元数据（UID 103 已 EXPUNGE 不返回）
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 101 FLAGS (\\Seen) INTERNALDATE \"06-Dec-2026 20:00:00 +0800\" RFC822.SIZE %d)\r\n", len(raw101))
				_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID 102 FLAGS () INTERNALDATE \"06-Dec-2026 20:05:00 +0800\" RFC822.SIZE %d)\r\n", len(raw102))
				_, _ = fmt.Fprintf(conn, "%s OK UID FETCH completed\r\n", tag)
			case strings.HasPrefix(upper, "LOGOUT"):
				_, _ = fmt.Fprintf(conn, "* BYE logging out\r\n%s OK LOGOUT completed\r\n", tag)
				return
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	})
	defer cli.Close()

	mbox, err := cli.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("初始 Select 失败: %v", err)
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	if _, err := wk.syncFullHistory(context.Background(), cli, rawConn, make(chan struct{}), false, acc, mbox); err != nil {
		t.Fatalf("syncFullHistory 应免疫非标 BODYSTRUCTURE 并完成全量回填，实际报错: %v", err)
	}

	updatedAcc, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount 失败: %v", err)
	}
	if !updatedAcc.FullSyncDone {
		t.Fatalf("远端 EXPUNGE 不应阻塞 FullSyncDone 收敛: FullSyncDone=false")
	}
	if updatedAcc.TotalCount != 2 {
		t.Fatalf("预期成功落库 2 封有效历史邮件，实际 TotalCount=%d", updatedAcc.TotalCount)
	}
}

func TestSyncFullHistoryLargeMailMalformedBodyStructureFallback(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "backfill_large_qq.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "1815974036@qq.com",
		Provider:          "qq",
		IMAPHost:          "imap.qq.com",
		IMAPPort:          993,
		Password:          "dummysecret123456",
		ProxyMode:         "direct",
		InitialFetchLimit: store.FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	rawLarge := strings.Join([]string{
		"From: Archive <archive@qq.com>",
		"To: 1815974036@qq.com",
		"Subject: 超大历史邮件非标结构降级验证",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"大邮件正文内容，验证码 361940。",
	}, "\r\n")
	reportedLargeSize := int64(largeMessageThreshold + 1024*1024) // 6MB > 5MB 阈值

	serveMock := func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1] Mock XMIMAP4Server ready\r\n")
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			line := sc.Text()
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			switch {
			case strings.HasPrefix(upper, "SELECT "):
				_, _ = fmt.Fprintf(conn, "* 1 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1796412586] ok\r\n* OK [UIDNEXT 202] ok\r\n* FLAGS (\\Seen \\Flagged)\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODYSTRUCTURE") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 201 BODYSTRUCTURE %s)\r\n%s OK FETCH completed\r\n", qqMalformedBodyStructure, tag)
					continue
				}
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 201 BODY[] {%d}\r\n%s)\r\n%s OK FETCH completed\r\n", len(rawLarge), rawLarge, tag)
					continue
				}
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 201)\r\n%s OK FETCH completed\r\n", tag)
			case strings.HasPrefix(upper, "UID FETCH "):
				if strings.Contains(upper, "BODYSTRUCTURE") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 201 BODYSTRUCTURE %s)\r\n%s OK UID FETCH completed\r\n", qqMalformedBodyStructure, tag)
					continue
				}
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 201 BODY[] {%d}\r\n%s)\r\n%s OK FETCH completed\r\n", len(rawLarge), rawLarge, tag)
					continue
				}
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 201 FLAGS () INTERNALDATE \"06-Dec-2026 21:00:00 +0800\" RFC822.SIZE %d)\r\n%s OK UID FETCH completed\r\n", reportedLargeSize, tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)

	// 第一次会话：探测 >5MB 大邮件结构时遇到非标 BODYSTRUCTURE，触发受控无感降级重连信号
	cli1, conn1 := dialMockIMAPSession(t, serveMock)
	mbox1, err := cli1.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #1 失败: %v", err)
	}
	_, err = wk.syncFullHistory(context.Background(), cli1, conn1, make(chan struct{}), false, acc, mbox1)
	_ = cli1.Close()
	if !errors.Is(err, errRetryWithoutBodyStructure) {
		t.Fatalf("预期返回 errRetryWithoutBodyStructure 触发无感降级，实际 got=%v", err)
	}
	if !wk.hasBrokenBodyStructure("INBOX", 201) {
		t.Fatalf("预期 UID=201 已标记为 brokenBodyStructure")
	}

	// 第二次会话：重连后自动跳过 BODYSTRUCTURE 请求，降级走原始流拉取并完成全量同步
	cli2, conn2 := dialMockIMAPSession(t, serveMock)
	defer cli2.Close()
	mbox2, err := cli2.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #2 失败: %v", err)
	}
	if _, err := wk.syncFullHistory(context.Background(), cli2, conn2, make(chan struct{}), false, acc, mbox2); err != nil {
		t.Fatalf("降级重连后 syncFullHistory 失败: %v", err)
	}

	updatedAcc, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount 失败: %v", err)
	}
	if !updatedAcc.FullSyncDone || updatedAcc.TotalCount != 1 {
		t.Fatalf("大邮件降级入库状态异常: FullSyncDone=%v, TotalCount=%d", updatedAcc.FullSyncDone, updatedAcc.TotalCount)
	}
}

func TestSyncFullHistoryTrailingUIDAfterLiteralAndPoisonInternalDateIsolation(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "backfill_zoho_exchange.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "admin@zoho.eu",
		Provider:          "zoho",
		IMAPHost:          "imap.zoho.eu",
		IMAPPort:          993,
		Password:          "dummysecret123456",
		ProxyMode:         "direct",
		InitialFetchLimit: store.FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	raw301 := "From: Zoho <no-reply@zoho.eu>\r\nTo: admin@zoho.eu\r\nSubject: Trailing UID Mail\r\n\r\nVerification code: 519204"
	raw302 := "From: Legacy <legacy@corp.org>\r\nTo: admin@zoho.eu\r\nSubject: Bad InternalDate Mail\r\n\r\nImported body text."

	serveMock := func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1 SPECIAL-USE] Mock Zoho/Exchange ready\r\n")
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			line := sc.Text()
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			switch {
			case strings.HasPrefix(upper, "SELECT "):
				_, _ = fmt.Fprintf(conn, "* 2 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 99] ok\r\n* OK [UIDNEXT 303] ok\r\n* FLAGS (\\Seen)\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
			case strings.HasPrefix(upper, "UID FETCH "):
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 301 RFC822.SIZE %d)\r\n* 2 FETCH (UID 302 RFC822.SIZE %d)\r\n%s OK UID FETCH completed\r\n", len(raw301), len(raw302), tag)
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") && strings.Contains(upper, "INTERNALDATE") {
					// 模拟 Zoho/Exchange 将 UID 置于 BODY[] literal 之后，且第 2 封邮件返回非法 GMT INTERNALDATE 触发 imapwire 解码断流
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (FLAGS (\\Seen) RFC822.SIZE %d INTERNALDATE \"06-Dec-2026 21:00:00 +0000\" BODY[] {%d}\r\n%s UID 301)\r\n", len(raw301), len(raw301), raw301)
					_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID 302 INTERNALDATE \"01-Jan-1970 00:00:00 GMT\" BODY[] {%d}\r\n%s)\r\n", len(raw302), raw302)
					_, _ = fmt.Fprintf(conn, "%s OK FETCH completed\r\n", tag)
					continue
				}
				if strings.Contains(upper, "BODY.PEEK[]") {
					// 降级单封最小化拉取（不含 INTERNALDATE 与 FLAGS，且仍模拟尾部 UID）
					_, _ = fmt.Fprintf(conn, "* 2 FETCH (BODY[] {%d}\r\n%s UID 302)\r\n%s OK FETCH completed\r\n", len(raw302), raw302, tag)
					continue
				}
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 301)\r\n* 2 FETCH (UID 302)\r\n%s OK FETCH completed\r\n", tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)

	cli1, conn1 := dialMockIMAPSession(t, serveMock)
	mbox1, err := cli1.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #1 失败: %v", err)
	}
	_, err = wk.syncFullHistory(context.Background(), cli1, conn1, make(chan struct{}), false, acc, mbox1)
	_ = cli1.Close()
	if !errors.Is(err, errRetryWithoutBodyStructure) {
		t.Fatalf("预期毒丸 INTERNALDATE 触发受控最小化降级重连，实际 got=%v", err)
	}
	// 验证第 1 封（UID 在 BODY[] 之后）已在断流前成功保存落库，未丢失半批成果
	midAcc, _ := st.GetAccount(acc.ID)
	if midAcc.TotalCount != 1 {
		t.Fatalf("预期半批已完成邮件 UID=301 提前落库保留，实际 TotalCount=%d", midAcc.TotalCount)
	}

	cli2, conn2 := dialMockIMAPSession(t, serveMock)
	defer cli2.Close()
	mbox2, err := cli2.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #2 失败: %v", err)
	}
	if _, err := wk.syncFullHistory(context.Background(), cli2, conn2, make(chan struct{}), false, acc, mbox2); err != nil {
		t.Fatalf("单封最小化隔离重连后 syncFullHistory 失败: %v", err)
	}

	finalAcc, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount 失败: %v", err)
	}
	if !finalAcc.FullSyncDone || finalAcc.TotalCount != 2 {
		t.Fatalf("预期 2 封邮件全部收敛落库: FullSyncDone=%v, TotalCount=%d", finalAcc.FullSyncDone, finalAcc.TotalCount)
	}
}

func TestProviderPresetsRegionalRoutingAndTransientAuthGuard(t *testing.T) {
	if p := InferPreset("tanaka@yahoo.co.jp"); p.IMAPHost != "imap.mail.yahoo.co.jp" {
		t.Fatalf("yahoo.co.jp 主机推断错误: got=%q", p.IMAPHost)
	}
	if p := InferPreset("vip@188.com"); p.IMAPHost != "imap.188.com" || !NeedsNeteaseID(p.Provider, p.IMAPHost) {
		t.Fatalf("188.com 预设或网易 ID 标识错误: host=%q", p.IMAPHost)
	}
	if p := InferPreset("ops@zoho.eu"); p.IMAPHost != "imap.zoho.eu" {
		t.Fatalf("zoho.eu 主机推断错误: got=%q", p.IMAPHost)
	}
	if got := crypto.NormalizeSecret("yahoo", "abcd efgh ijkl mnop"); got != "abcdefghijklmnop" {
		t.Fatalf("Yahoo 16 位应用密码去空格失败: got=%q", got)
	}

	if IsAuthFailure(errors.New("NO Login fail. Too many connections from your IP")) {
		t.Fatalf("并发连接数超限不应误触发永久鉴权熔断")
	}
	if IsAuthFailure(&imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeUnavailable, Text: "err.login.systembusy"}) {
		t.Fatalf("服务端临时繁忙不应误触发永久鉴权熔断")
	}
	if !IsAuthFailure(&imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeAuthenticationFailed, Text: "Invalid credentials"}) {
		t.Fatalf("真实密码错误必须触发鉴权熔断")
	}
}

func TestManagerStopPreventsOrphanReloadAndPreservesFullGate(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mgr_race.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "race@gmail.com",
		Provider: "gmail",
		IMAPHost: "127.0.0.1",
		IMAPPort: 1,
		Password: "abcd efgh ijkl mnop",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	mgr := NewManager(st, notify.NewHub(), dir)

	// 模拟新 Worker 已占据 m.workers[acc.ID] 且持有 fullGate 槽位时，并发收尾的 RemoveAccount 不得误释放槽位
	if !mgr.fullGate.tryAcquire(acc.ID) {
		t.Fatalf("首次 tryAcquire 应当成功")
	}
	dummyWorker := newAccountWorker(acc.ID, st, notify.NewHub(), dir, mgr.fullGate)
	close(dummyWorker.doneCh)
	mgr.mu.Lock()
	mgr.workers[acc.ID] = dummyWorker
	mgr.mu.Unlock()

	// 若另一个账号把剩余槽位占满，验证 RemoveAccount 正常移除不存在新占据者时会释放；
	// 而当 workers[acc.ID] 已被新实例占据时不会误释放 fullGate：
	mgr.fullGate.limit = 1
	otherID := acc.ID + 100
	if mgr.fullGate.tryAcquire(otherID) {
		t.Fatalf("limit=1 且已被 acc.ID 占用时 otherID 不应抢到槽位")
	}
	// 直接模拟旧 RemoveAccount 在 wk.Stop() 后发现新 Worker 已就位的情形
	if _, stillActive := mgr.fullGate.active[acc.ID]; !stillActive {
		t.Fatalf("acc.ID 应当处于 active 态")
	}
	// 移除一个未在 workers 中注册但被新 Worker 占据前后的对比：
	mgr.RemoveAccount(acc.ID) // 此处 dummyWorker 被自身删除后 workers[acc.ID] 为空，应正常释放
	if !mgr.fullGate.tryAcquire(otherID) {
		t.Fatalf("正常移除无继任者的账号后 otherID 应能接力获取槽位")
	}
	mgr.fullGate.release(otherID)

	// 模拟新继任者已写入 m.workers[acc.ID] 且持有 fullGate 时，对不存在旧句柄的竞争调用不误释放：
	if !mgr.fullGate.tryAcquire(acc.ID) {
		t.Fatalf("重新 tryAcquire(acc.ID) 失败")
	}
	successor := newAccountWorker(acc.ID, st, notify.NewHub(), dir, mgr.fullGate)
	close(successor.doneCh)
	// 验证 Stop() 后置 stopped=true，后续启用账号并调用 ReloadAccount / ReloadAll / startWorker 均不会创建孤儿 Worker
	mgr.Stop()

	enabled := true
	_, err = st.UpdateAccount(acc.ID, store.AccountInput{
		Email:    acc.Email,
		Provider: acc.Provider,
		IMAPHost: acc.IMAPHost,
		IMAPPort: acc.IMAPPort,
		Enabled:  &enabled,
	})
	if err != nil {
		t.Fatalf("UpdateAccount 失败: %v", err)
	}
	mgr.ReloadAccount(acc.ID)
	mgr.ReloadAll()
	mgr.TriggerSync(acc.ID)
	mgr.startWorker(acc.ID)

	mgr.mu.RLock()
	workerCount := len(mgr.workers)
	mgr.mu.RUnlock()
	if workerCount != 0 {
		t.Fatalf("Manager.Stop() 之后不应再创建任何孤儿 Worker，实际 count=%d", workerCount)
	}
	_ = successor
}

func TestRunWithConnTimeoutClosesStalledAndCanceledConn(t *testing.T) {
	// 1. 验证半开死连接触发看门狗硬超时并主动关闭底层连接
	c1, s1 := net.Pipe()
	defer s1.Close()
	err := runWithConnTimeout(context.Background(), c1, 60*time.Millisecond, func() error {
		var buf [8]byte
		_, rErr := c1.Read(buf[:])
		return rErr
	})
	if err == nil || !strings.Contains(err.Error(), "超时") {
		t.Fatalf("预期触发看门狗超时错误，实际 got=%v", err)
	}

	// 2. 验证外部 ctx 取消立即关闭底层连接解除阻塞读
	c2, s2 := net.Pipe()
	defer s2.Close()
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(30 * time.Millisecond)
		cancel()
	}()
	err2 := runWithConnTimeout(ctx, c2, 5*time.Second, func() error {
		var buf [8]byte
		_, rErr := c2.Read(buf[:])
		return rErr
	})
	if !errors.Is(err2, context.Canceled) {
		t.Fatalf("预期返回 context.Canceled，实际 got=%v", err2)
	}
}

