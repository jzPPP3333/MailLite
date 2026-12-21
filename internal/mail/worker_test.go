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
	"sync"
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
		"1234567890，您好：您的登录验证码是 739104，请在 10 分钟内使用。",
	}, "\r\n")

	parsed, err := ParseRawMessage([]byte(raw), t.TempDir(), 1, 77, time.Now(), "1234567890@qq.com")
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

	cli := imapclient.New(newIMAPWireNormalizerConn(cliConn), &imapclient.Options{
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
		Email:             "1234567890@qq.com",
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
		"To: 1234567890@qq.com",
		"Subject: 登录验证码",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"您的验证码是 904218。",
	}, "\r\n")
	raw102 := strings.Join([]string{
		"From: Postmaster <postmaster@qq.com>",
		"To: 1234567890@qq.com",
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
		Email:             "1234567890@qq.com",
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
		"To: 1234567890@qq.com",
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
	if p := InferPreset("staff@exmail.qq.com"); p.Provider != "exmail_qq" || p.IMAPHost != "imap.exmail.qq.com" {
		t.Fatalf("exmail.qq.com 预设推断错误: provider=%q, host=%q", p.Provider, p.IMAPHost)
	}
	if p := InferPreset("dev@qiye.aliyun.com"); p.Provider != "aliyun_qiye" || p.IMAPHost != "imap.qiye.aliyun.com" {
		t.Fatalf("qiye.aliyun.com 预设推断错误: provider=%q, host=%q", p.Provider, p.IMAPHost)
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

func TestSyncIncrementalFoxmailTrailingSpaceFetchAndOutboundUIDNextConvergence(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "foxmail_issue1.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "alex.demo@foxmail.com",
		Provider:  "qq",
		IMAPHost:  "imap.qq.com",
		IMAPPort:  993,
		Password:  "dummysecret123456",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	// 模拟已同步至 INBOX UID=100，随后用户通过 SMTP 发出 1 封新邮件（Foxmail 存入 Sent Messages 消耗全局 UID=101，导致 INBOX UIDNEXT=102）
	if err := st.UpdateAccountCursor(acc.ID, 1796412586, 100); err != nil {
		t.Fatalf("UpdateAccountCursor 失败: %v", err)
	}

	rawReply102 := strings.Join([]string{
		"From: Friend <friend@example.com>",
		"To: alex.demo@foxmail.com",
		"Subject: Re: 你好，收到你的邮件了",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"这是回复正文，包含容易被误伤的文本: * 9 FETCH (UID 999 ) 以及括号 (test ) {123}。",
	}, "\r\n")

	var replyArrived atomic.Bool

	cli, rawConn := dialMockIMAPSession(t, func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1] Mock Foxmail XMIMAP4Server ready\r\n")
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
				if !replyArrived.Load() {
					// INBOX 仍只有 1 封旧信 (UID=100)，但因 SMTP 发信存入已发送文件夹，UIDNEXT 跳到了 102
					_, _ = fmt.Fprintf(conn, "* 1 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1796412586] ok\r\n* OK [UIDNEXT 102] ok\r\n* FLAGS (\\Seen)\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
				} else {
					// 对方回复的新邮件到达 INBOX (UID=102, UIDNEXT=103)
					_, _ = fmt.Fprintf(conn, "* 2 EXISTS\r\n* 1 RECENT\r\n* OK [UIDVALIDITY 1796412586] ok\r\n* OK [UIDNEXT 103] ok\r\n* FLAGS (\\Seen)\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
				}
			case strings.HasPrefix(upper, "UID FETCH "):
				if !replyArrived.Load() {
					// 模拟腾讯 XMIMAP4Server 对 UID FETCH 101:* 返回最后一封旧邮件并在 ')' 前附带非标尾随空格（Issue #1 根因）
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 100 )\r\n%s OK UID FETCH completed\r\n", tag)
				} else {
					_, _ = fmt.Fprintf(conn, "* 2 FETCH ( UID 102  RFC822.SIZE %d )\r\n%s OK UID FETCH completed\r\n", len(rawReply102), tag)
				}
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") {
					// 同时覆盖嵌套 FLAGS 尾随空格、BODY[] Literal 内特殊字符与续行尾随空格
					_, _ = fmt.Fprintf(conn, "* 2 FETCH ( FLAGS ( \\Seen )  RFC822.SIZE %d INTERNALDATE \"07-Dec-2026 16:50:00 +0800\" BODY[] {%d}\r\n%s UID 102 )\r\n%s OK FETCH completed\r\n",
						len(rawReply102), len(rawReply102), rawReply102, tag)
					continue
				}
				_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID 102 )\r\n%s OK FETCH completed\r\n", tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	})
	defer cli.Close()

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)

	// 1. 等待对方回复期间：连续两次轮询均不因 "(UID 100 )" 触发 imapwire 崩溃，并在第 2 次确认后激活空跳变轮询短路
	mboxEmpty, err := cli.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #1 失败: %v", err)
	}
	freshAcc, _ := st.GetAccount(acc.ID)
	if err := wk.syncIncremental(context.Background(), cli, rawConn, freshAcc, mboxEmpty, false); err != nil {
		t.Fatalf("第 1 次增量同步不应因尾随空格报错: %v", err)
	}
	if wk.canSkipIdlelessEmptyPoll(mboxEmpty) {
		t.Fatalf("仅确认 1 次时尚不应提前跳过增量轮询")
	}

	if err := wk.syncIncremental(context.Background(), cli, rawConn, freshAcc, mboxEmpty, false); err != nil {
		t.Fatalf("第 2 次增量同步不应报错: %v", err)
	}
	if !wk.canSkipIdlelessEmptyPoll(mboxEmpty) {
		t.Fatalf("连续 2 次确认跨文件夹 UIDNext 空跳变无新邮件后，应启用空闲轮询短路避免持续刷命令")
	}

	// 2. 对方回复邮件到达：UIDNEXT 与 EXISTS 增长后短路立即失效，成功拉取新回复且 Literal 正文一字不差
	replyArrived.Store(true)
	mboxReply, err := cli.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #2 失败: %v", err)
	}
	if wk.canSkipIdlelessEmptyPoll(mboxReply) {
		t.Fatalf("新回复邮件到达导致快照变化后必须立即解除轮询短路")
	}
	if err := wk.syncIncremental(context.Background(), cli, rawConn, freshAcc, mboxReply, false); err != nil {
		t.Fatalf("拉取对方回复新邮件失败: %v", err)
	}

	afterAcc, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount 失败: %v", err)
	}
	if afterAcc.LastSyncedUID != 102 || afterAcc.TotalCount != 1 {
		t.Fatalf("新回复邮件游标或计数不预期: LastSyncedUID=%d, TotalCount=%d", afterAcc.LastSyncedUID, afterAcc.TotalCount)
	}
	msgs, total, err := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Limit: 10})
	if err != nil || total != 1 {
		t.Fatalf("查询入库回复邮件失败: total=%d, err=%v", total, err)
	}
	fullMsg, err := st.GetMessage(msgs[0].ID)
	if err != nil {
		t.Fatalf("GetMessage 失败: %v", err)
	}
	if !strings.Contains(fullMsg.TextBody, "* 9 FETCH (UID 999 )") || !strings.Contains(fullMsg.TextBody, "(test ) {123}") {
		t.Fatalf("Literal 正文内容被意外篡改: got=%q", fullMsg.TextBody)
	}
}

func TestFetchNewUIDsAfterSelfHealsToUIDSearchOnUnrecoverableWireError(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "uid_search_fallback.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "quirk@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		Password:  "dummysecret123456",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	_ = st.UpdateAccountCursor(acc.ID, 77, 50)

	serveBrokenFetch := func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1] Broken Server ready\r\n")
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
				_, _ = fmt.Fprintf(conn, "* 2 EXISTS\r\n* OK [UIDVALIDITY 77] ok\r\n* OK [UIDNEXT 52] ok\r\n%s OK [READ-WRITE] SELECT completed\r\n", tag)
			case strings.HasPrefix(upper, "UID FETCH "):
				// 模拟极端损坏的 FETCH 属性值（缺少 UID 数字），触发不可恢复的 imapwire 错误
				_, _ = fmt.Fprintf(conn, "* 2 FETCH (UID NOT_A_NUMBER)\r\n%s OK UID FETCH completed\r\n", tag)
			case strings.HasPrefix(upper, "UID SEARCH "):
				_, _ = fmt.Fprintf(conn, "* SEARCH 50 51\r\n%s OK UID SEARCH completed\r\n", tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)

	// 第 1 次连接：UID FETCH 遭遇未知 wire 错误 -> 自动标记 preferUIDSearch 并返回无感降级信号
	cli1, conn1 := dialMockIMAPSession(t, serveBrokenFetch)
	mbox1, err := cli1.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #1 失败: %v", err)
	}
	_, err = wk.fetchNewUIDsAfter(context.Background(), cli1, conn1, 50, mbox1)
	_ = cli1.Close()
	if !errors.Is(err, errRetryWithoutBodyStructure) {
		t.Fatalf("预期返回 errRetryWithoutBodyStructure 触发无感降级，实际 got=%v", err)
	}
	if !wk.shouldPreferUIDSearch() {
		t.Fatalf("预期已记忆 preferUIDSearch=true")
	}

	// 第 2 次连接：自动切换走 UID SEARCH 成功拿到增量 UID=51，不再触发死循环
	cli2, conn2 := dialMockIMAPSession(t, serveBrokenFetch)
	defer cli2.Close()
	mbox2, err := cli2.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("Select #2 失败: %v", err)
	}
	uids, err := wk.fetchNewUIDsAfter(context.Background(), cli2, conn2, 50, mbox2)
	if err != nil {
		t.Fatalf("降级走 UID SEARCH 后不应报错: %v", err)
	}
	if !reflect.DeepEqual(uids, []imap.UID{51}) {
		t.Fatalf("增量 UID 结果不预期: got=%v, want=[51]", uids)
	}
}

func TestIMAPWireNormalizerChunkedReadsZeroLiteralAndQuotes(t *testing.T) {
	c1, s1 := net.Pipe()
	defer c1.Close()

	rawStream := strings.Join([]string{
		"* OK [CAPABILITY IMAP4rev1] Welcome (server ready ) {99}",
		"* 1 FETCH (   )",
		"* 2 FETCH ( UID  201  FLAGS ( \\Seen  \\Draft ) ENVELOPE (\"Mon\" \"Subj \\\"(keep )\\\" {5}\" NIL) BODY[1] {0}",
		"  UID 201 )",
		"A01 OK FETCH completed (0.01 sec )",
		"",
	}, "\r\n")

	go func() {
		_, _ = s1.Write([]byte(rawStream))
		_ = s1.Close()
	}()

	norm := newIMAPWireNormalizerConn(c1)
	var out strings.Builder
	var smallBuf [5]byte // 故意以 5 字节微缓冲跨行、跨 Literal 读取，检验流式状态机正确性
	for {
		n, err := norm.Read(smallBuf[:])
		if n > 0 {
			out.Write(smallBuf[:n])
		}
		if err != nil {
			break
		}
	}

	wantStream := strings.Join([]string{
		"* OK [CAPABILITY IMAP4rev1] Welcome (server ready ) {99}",
		"* 1 FETCH ()",
		"* 2 FETCH (UID 201 FLAGS (\\Seen \\Draft) ENVELOPE (\"Mon\" \"Subj \\\"(keep )\\\" {5}\" NIL) BODY[1] {0}",
		" UID 201)",
		"A01 OK FETCH completed (0.01 sec )",
		"",
	}, "\r\n")

	if out.String() != wantStream {
		t.Fatalf("流式协议净化结果不预期:\ngot:\n%q\nwant:\n%q", out.String(), wantStream)
	}
}

func TestDiscoverAndSyncSentMailboxAsOutboundReadWithoutOTPNoise(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "sent_sync.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "alex.demo@foxmail.com",
		Provider:          "qq",
		IMAPHost:          "imap.qq.com",
		IMAPPort:          993,
		Password:          "dummysecret123456",
		ProxyMode:         "direct",
		InitialFetchLimit: 50,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	// 故意在已发送邮件正文中放入形似验证码的 6 位数字且不带 \Seen 标志，验证同步后强制 outbound + 已读 + 清空 OTP
	sentRaw := strings.Join([]string{
		`From: "" <alex.demo@foxmail.com>`,
		`To: "support" <support@example.org>`,
		"Subject: Callout suggestion",
		"Date: Sat, 01 Aug 2026 23:58:00 +0800",
		"Message-ID: <qq-sent-501@foxmail.com>",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"我的工单验证码编号是 654321，希望支持引线标注。",
	}, "\r\n")

	serveSentIMAP := func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1 SPECIAL-USE] QQ XMIMAP4Server ready\r\n")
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
			case strings.HasPrefix(upper, "LIST "):
				_, _ = fmt.Fprintf(conn,
					"* LIST (\\HasNoChildren \\Junk) \"/\" \"Junk\"\r\n"+
						"* LIST (\\HasNoChildren \\Sent) \"/\" \"Sent Messages\"\r\n"+
						"%s OK LIST completed\r\n",
					tag,
				)
			case (strings.HasPrefix(upper, "SELECT ") || strings.HasPrefix(upper, "EXAMINE ")) && strings.Contains(upper, "SENT MESSAGES"):
				_, _ = fmt.Fprintf(conn,
					"* 1 EXISTS\r\n* OK [UIDVALIDITY 301] ok\r\n* OK [UIDNEXT 502] ok\r\n%s OK [READ-ONLY] SELECT completed\r\n",
					tag,
				)
			case (strings.HasPrefix(upper, "SELECT ") || strings.HasPrefix(upper, "EXAMINE ")) && strings.Contains(upper, "INBOX"):
				_, _ = fmt.Fprintf(conn,
					"* 0 EXISTS\r\n* OK [UIDVALIDITY 101] ok\r\n* OK [UIDNEXT 1] ok\r\n%s OK [READ-WRITE] SELECT completed\r\n",
					tag,
				)
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = fmt.Fprintf(conn,
						"* 1 FETCH (UID 501 FLAGS () RFC822.SIZE %d BODY[] {%d}\r\n%s)\r\n%s OK FETCH completed\r\n",
						len(sentRaw), len(sentRaw), sentRaw, tag,
					)
				} else {
					_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 501)\r\n%s OK FETCH completed\r\n", tag)
				}
			case strings.HasPrefix(upper, "UID FETCH "):
				_, _ = fmt.Fprintf(conn, "* 1 FETCH (UID 501 RFC822.SIZE %d)\r\n%s OK UID FETCH completed\r\n", len(sentRaw), tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	cli, rawConn := dialMockIMAPSession(t, serveSentIMAP)
	defer cli.Close()

	spamBox, sentBox, err := wk.discoverSpecialMailboxes(context.Background(), cli, rawConn, acc)
	if err != nil {
		t.Fatalf("discoverSpecialMailboxes 失败: %v", err)
	}
	if spamBox != "Junk" || sentBox != "Sent Messages" {
		t.Fatalf("特殊文件夹识别结果不符: spam=%q, sent=%q", spamBox, sentBox)
	}

	if _, err := wk.syncSentFolder(context.Background(), cli, rawConn, acc, sentBox); err != nil {
		t.Fatalf("syncSentFolder 失败: %v", err)
	}

	sentList, sentTotal, err := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Filter: "sent"})
	if err != nil || sentTotal != 1 || len(sentList) != 1 {
		t.Fatalf("查询同步后的已发送列表异常: total=%d, err=%v", sentTotal, err)
	}
	got := sentList[0]
	if got.Direction != "outbound" || !got.IsRead || got.OTPCode != "" || got.Mailbox != "Sent Messages" {
		t.Fatalf("同步后的已发送邮件字段语义异常（期望 outbound + 已读 + 零 OTP 误提）: %+v", got)
	}
	otpSummary, err := st.GetOTPBotSummary(acc.ID)
	if err != nil || otpSummary.TotalCount != 0 {
		t.Fatalf("已发送邮件不应混入验证码速递 Bot: %+v, err=%v", otpSummary, err)
	}
}




func TestSyncDaysLimitInjectsSinceInUIDSearch(t *testing.T) {
	now := time.Now()
	if !syncWindowSince(nil, now).IsZero() {
		t.Fatalf("nil 账号不应注入同步窗口")
	}
	if !syncWindowSince(&store.Account{SyncDaysLimit: 0}, now).IsZero() {
		t.Fatalf("sync_days_limit=0 不应注入同步窗口")
	}
	acc := &store.Account{SyncDaysLimit: 30}
	since := syncWindowSince(acc, now)
	wantSince := now.AddDate(0, 0, -30)
	if delta := since.Sub(wantSince); delta < -time.Second || delta > time.Second {
		t.Fatalf("SINCE 时间下界偏差过大: got=%v want=%v", since, wantSince)
	}

	var uidSet imap.UIDSet
	uidSet.AddRange(101, 0)
	crit := buildUIDSearchCriteria(uidSet, since)
	if len(crit.UID) != 1 || crit.Since.IsZero() || !crit.Since.Equal(since) {
		t.Fatalf("UIDSearch 条件应同时含 UIDSet 与 Since: %+v", crit)
	}
	plainCrit := buildUIDSearchCriteria(uidSet, time.Time{})
	if !plainCrit.Since.IsZero() {
		t.Fatalf("未配置同步窗口时 Since 应为零值: %+v", plainCrit)
	}

	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "sync_days.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()
	created, err := st.CreateAccount(store.AccountInput{
		Email:     "alice@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		Password:  "dummysecret123456",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	var captured atomic.Value
	cli, rawConn := dialMockIMAPSession(t, func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1] Mock ready\r\n")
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
			case strings.HasPrefix(upper, "UID SEARCH"):
				captured.Store(rest)
				_, _ = fmt.Fprintf(conn, "* SEARCH 105 110\r\n%s OK UID SEARCH completed\r\n", tag)
			default:
				_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
			}
		}
	})
	defer cli.Close()

	wk := newAccountWorker(created.ID, st, notify.NewHub(), dir, nil)
	uids, err := wk.fetchNewUIDsAfterWithSince(context.Background(), cli, rawConn, 100, &imap.SelectData{NumMessages: 2}, since)
	if err != nil {
		t.Fatalf("fetchNewUIDsAfterWithSince 失败: %v", err)
	}
	if len(uids) != 2 || uids[0] != 105 || uids[1] != 110 {
		t.Fatalf("UID SEARCH 结果解析异常: %v", uids)
	}
	cmdRaw, _ := captured.Load().(string)
	cmdUpper := strings.ToUpper(cmdRaw)
	if !strings.Contains(cmdUpper, "UID SEARCH") {
		t.Fatalf("配置 sync_days_limit 时应走 UID SEARCH 而非 UID FETCH 快路径: got=%q", cmdRaw)
	}
	if !strings.Contains(cmdUpper, "SINCE ") || !strings.Contains(cmdUpper, "UID 101:*") {
		t.Fatalf("UID SEARCH 命令应注入 SINCE 窗口与 UID 范围: got=%q", cmdRaw)
	}
}

func TestSearchAllowedUIDsSinceBackfill(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "backfill_since.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()
	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "bob@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		Password:  "dummysecret123456",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	var captured atomic.Value
	cli, rawConn := dialMockIMAPSession(t, func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1] Mock ready\r\n")
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			line := sc.Text()
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			if strings.HasPrefix(strings.ToUpper(rest), "UID SEARCH") {
				captured.Store(rest)
				_, _ = fmt.Fprintf(conn, "* SEARCH 7 9 42\r\n%s OK UID SEARCH completed\r\n", tag)
				continue
			}
			_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
		}
	})
	defer cli.Close()

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	allowed, err := wk.searchAllowedUIDsSince(context.Background(), cli, rawConn, time.Now().AddDate(0, 0, -7))
	if err != nil {
		t.Fatalf("searchAllowedUIDsSince 失败: %v", err)
	}
	if len(allowed) != 3 {
		t.Fatalf("窗口 UID 集合数量异常: %v", allowed)
	}
	for _, u := range []uint32{7, 9, 42} {
		if _, ok := allowed[u]; !ok {
			t.Fatalf("窗口 UID 集合缺少 %d: %v", u, allowed)
		}
	}
	rawCmd, _ := captured.Load().(string)
	if !strings.Contains(strings.ToUpper(rawCmd), "SINCE ") {
		t.Fatalf("回填窗口检索必须注入 SINCE: got=%q", rawCmd)
	}
	filtered := filterUIDsByAllowedSet([]imap.UID{5, 7, 42, 88}, allowed)
	if len(filtered) != 2 || filtered[0] != 7 || filtered[1] != 42 {
		t.Fatalf("窗口过滤结果异常: %v", filtered)
	}
}

func TestAllMailFolderAttrSkipAndSpamDiscovery(t *testing.T) {
	cases := []struct {
		name    string
		mailbox string
		attrs   []imap.MailboxAttr
		want    bool
	}{
		{"GmailAllMail属性命中", "[Gmail]/All Mail", []imap.MailboxAttr{imap.MailboxAttrAll, imap.MailboxAttrHasNoChildren}, true},
		{"Gmail所有邮件属性命中", "[Gmail]/所有邮件", []imap.MailboxAttr{imap.MailboxAttrAll}, true},
		{"无SpecialUse字面量兜底", "[Gmail]/All Mail", nil, true},
		{"无SpecialUse中文兜底", "[Gmail]/所有邮件", []imap.MailboxAttr{imap.MailboxAttrHasNoChildren}, true},
		{"普通目录不误杀", "[Gmail]/Sent Mail", []imap.MailboxAttr{imap.MailboxAttrSent}, false},
		{"有SpecialUse但非All不按字面量兜底", "[Gmail]/All Mail", []imap.MailboxAttr{imap.MailboxAttrSent}, false},
	}
	for _, tc := range cases {
		got := isAllMailFolder(&imap.ListData{Mailbox: tc.mailbox, Attrs: tc.attrs})
		if got != tc.want {
			t.Fatalf("[%s] isAllMailFolder=%v want=%v", tc.name, got, tc.want)
		}
	}
	if !isLiteralAllMailFolder("[gmail]/all mail") || !isLiteralAllMailFolder("[Gmail]/所有邮件") {
		t.Fatalf("字面量 All Mail 兜底判定失败")
	}
	if isLiteralAllMailFolder("INBOX") {
		t.Fatalf("INBOX 不应被识别为 All Mail")
	}

	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "allmail.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()
	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "user@gmail.com",
		Provider:  "gmail",
		IMAPHost:  "imap.gmail.com",
		IMAPPort:  993,
		Password:  "dummysecret123456",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	cli, rawConn := dialMockIMAPSession(t, func(conn net.Conn) {
		_, _ = fmt.Fprintf(conn, "* OK [CAPABILITY IMAP4rev1 SPECIAL-USE LIST-EXTENDED] Mock Gmail ready\r\n")
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			line := sc.Text()
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			if strings.HasPrefix(strings.ToUpper(rest), "LIST") {
				_, _ = fmt.Fprintf(conn, "* LIST (\\All \\HasNoChildren) \"/\" \"[Gmail]/All Mail\"\r\n* LIST (\\Junk \\HasNoChildren) \"/\" \"[Gmail]/Spam\"\r\n%s OK LIST completed\r\n", tag)
				continue
			}
			_, _ = fmt.Fprintf(conn, "%s OK completed\r\n", tag)
		}
	})
	defer cli.Close()

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	spamBox, err := wk.discoverSpamMailbox(context.Background(), cli, rawConn, acc)
	if err != nil {
		t.Fatalf("discoverSpamMailbox 失败: %v", err)
	}
	if spamBox != "[Gmail]/Spam" {
		t.Fatalf("垃圾箱发现应跳过 \\All 归档夹并命中 [Gmail]/Spam: got=%q", spamBox)
	}
}

func TestPersistParsedBatchSavesDeliveredToAndDedupes(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "batch.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()
	catchall := "mybrand.io"
	acc, err := st.CreateAccount(store.AccountInput{
		Email:          "shop@mybrand.io",
		Provider:       "custom",
		IMAPHost:       "imap.mybrand.io",
		IMAPPort:       993,
		Password:       "dummysecret123456",
		ProxyMode:      "direct",
		CatchallDomain: &catchall,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)

	buildParsed := func(uid uint32, msgID, delivered string) *ParsedMessage {
		raw := strings.Join([]string{
			"From: Shop <notice@mybrand.io>",
			"To: undisclosed-recipients:;",
			"Delivered-To: " + delivered,
			"Message-ID: <" + msgID + ">",
			"Subject: 批量入库测试",
			"MIME-Version: 1.0",
			"Content-Type: text/plain; charset=utf-8",
			"",
			"批量回填正文",
		}, "\r\n")
		parsed, pErr := ParseRawMessage([]byte(raw), dir, acc.ID, uid, time.Now(), accountRecipientHints(acc)...)
		if pErr != nil {
			t.Fatalf("ParseRawMessage 失败: %v", pErr)
		}
		if parsed.DeliveredTo != delivered {
			t.Fatalf("解析阶段 DeliveredTo 异常: got=%q want=%q", parsed.DeliveredTo, delivered)
		}
		return parsed
	}

	// 先单封写入 UID=10，随后批量中重复投递 UID=10 的同一 Message-ID，应被去重
	first := buildParsed(10, "dup@mybrand.io", "shop+dup@mybrand.io")
	if _, inserted, sErr := wk.persistParsedMessage(acc, "INBOX", imap.UID(10), []imap.Flag{imap.FlagSeen}, 128, first, true); sErr != nil || !inserted {
		t.Fatalf("单封预写入失败: inserted=%v err=%v", inserted, sErr)
	}

	entries := []parsedPersistEntry{
		{uid: imap.UID(10), flags: []imap.Flag{imap.FlagSeen}, rawSize: 128, parsed: buildParsed(10, "dup@mybrand.io", "shop+dup@mybrand.io")},
		{uid: imap.UID(11), flags: []imap.Flag{imap.FlagSeen}, rawSize: 256, parsed: buildParsed(11, "m11@mybrand.io", "shop+us@mybrand.io")},
		{uid: imap.UID(12), flags: nil, rawSize: 300, parsed: buildParsed(12, "m12@mybrand.io", "shop@mybrand.io")},
	}
	summaries, failed := wk.persistParsedBatch(acc, "INBOX", entries, true)
	if len(failed) != 0 {
		t.Fatalf("批量入库不应失败: %v", failed)
	}
	if len(summaries) != 2 {
		t.Fatalf("批量入库应仅新增 2 封（重复 UID=10 去重）: got=%d", len(summaries))
	}
	seenDeliveredTo := map[string]bool{}
	for _, s := range summaries {
		seenDeliveredTo[s.DeliveredTo] = true
		if s.AccountID != acc.ID || s.Mailbox != "INBOX" {
			t.Fatalf("批量摘要字段异常: %+v", s)
		}
	}
	if !seenDeliveredTo["shop+us@mybrand.io"] || !seenDeliveredTo["shop@mybrand.io"] {
		t.Fatalf("批量摘要 DeliveredTo 未透传: %v", seenDeliveredTo)
	}

	msgs, total, err := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Limit: 20})
	if err != nil {
		t.Fatalf("ListMessages 失败: %v", err)
	}
	if total != 3 {
		t.Fatalf("入库总数应为 3 封: got=%d", total)
	}
	foundDelivered := map[string]bool{}
	for _, m := range msgs {
		full, gErr := st.GetMessage(m.ID)
		if gErr != nil {
			t.Fatalf("GetMessage 失败: %v", gErr)
		}
		foundDelivered[full.DeliveredTo] = true
	}
	if !foundDelivered["shop+us@mybrand.io"] || !foundDelivered["shop@mybrand.io"] || !foundDelivered["shop+dup@mybrand.io"] {
		t.Fatalf("入库 DeliveredTo 字段不完整: %v", foundDelivered)
	}
}

func TestPauseBackgroundPollSilentStandbyAndManualSingleSync(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "pause_poll.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen 失败: %v", err)
	}
	defer func() { _ = ln.Close() }()
	var accepts atomic.Int64
	go func() {
		for {
			c, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			accepts.Add(1)
			_ = c.Close()
		}
	}()

	pause := true
	port := ln.Addr().(*net.TCPAddr).Port
	acc, err := st.CreateAccount(store.AccountInput{
		Email:               "quiet@example.com",
		Provider:            "custom",
		IMAPHost:            "127.0.0.1",
		IMAPPort:            port,
		Password:            "dummysecret123456",
		ProxyMode:           "direct",
		PauseBackgroundPoll: &pause,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	if !acc.PauseBackgroundPoll {
		t.Fatalf("PauseBackgroundPoll 未落库")
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	ctx, cancel := context.WithCancel(context.Background())
	wk.Start(ctx)

	// 后台免打扰：静默待机不主动拨号，也不报错误状态
	time.Sleep(350 * time.Millisecond)
	if got := accepts.Load(); got != 0 {
		cancel()
		wk.Stop()
		t.Fatalf("pause_background_poll 账号不应自动发起远端连接: accepts=%d", got)
	}
	latest, gErr := st.GetAccount(acc.ID)
	if gErr != nil {
		t.Fatalf("GetAccount 失败: %v", gErr)
	}
	if latest.Status == "error" || latest.LastError != "" {
		cancel()
		wk.Stop()
		t.Fatalf("静默待机不应写报错状态: status=%q err=%q", latest.Status, latest.LastError)
	}

	// 非手动 Wakeup 仍应保持静默等待
	wk.Wakeup()
	time.Sleep(150 * time.Millisecond)
	if got := accepts.Load(); got != 0 {
		cancel()
		wk.Stop()
		t.Fatalf("非手动唤醒不应触发远端连接: accepts=%d", got)
	}

	// 显式 TriggerSync：立即执行一次同步尝试
	wk.TriggerSync()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && accepts.Load() == 0 {
		time.Sleep(20 * time.Millisecond)
	}
	if accepts.Load() == 0 {
		cancel()
		wk.Stop()
		t.Fatalf("TriggerSync 后应执行一次远端同步连接")
	}
	// 手动单次失败后应回到静默待机，不再自动重连刷连接
	time.Sleep(1500 * time.Millisecond)
	stable := accepts.Load()
	time.Sleep(1200 * time.Millisecond)
	if got := accepts.Load(); got != stable {
		cancel()
		wk.Stop()
		t.Fatalf("手动单次同步结束后不应继续后台自动重连: stable=%d later=%d", stable, got)
	}
	cancel()
	wk.Stop()

	// 账号切换回非免打扰后静默等待立即解除
	wk2 := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	wctx, wcancel := context.WithCancel(context.Background())
	defer wcancel()
	_ = wk2
	released := make(chan bool, 1)
	go func() {
		a, _ := st.GetAccount(acc.ID)
		released <- wk2.waitWhileBackgroundPollPaused(wctx, a)
	}()
	select {
	case <-released:
		t.Fatalf("pause_background_poll=true 时应保持阻塞待机")
	case <-time.After(120 * time.Millisecond):
	}
	f := false
	if _, uErr := st.UpdateAccount(acc.ID, store.AccountInput{PauseBackgroundPoll: &f}); uErr != nil {
		t.Fatalf("UpdateAccountInput 失败: %v", uErr)
	}
	wk2.mu.Lock()
	wk2.manualPending = false
	wk2.mu.Unlock()
	wk2.Wakeup()
	select {
	case ok := <-released:
		if !ok {
			t.Fatalf("账号关闭后台免打扰后应解除静默等待")
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("等待静默待机解除超时")
	}
}

type recordingGraphFlagQueue struct {
	mu      sync.Mutex
	targets []store.MessageFlagTarget
	flag    imap.Flag
	add     bool
	calls   int
}

func (q *recordingGraphFlagQueue) EnqueueFlagUpdate(targets []store.MessageFlagTarget, flag imap.Flag, add bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.calls++
	q.targets = append(q.targets, targets...)
	q.flag = flag
	q.add = add
}

func TestQueueFlagUpdateGraphGuardAndZeroUID(t *testing.T) {
	wk := newAccountWorker(1, nil, nil, "", nil)
	m := &Manager{workers: map[int64]*AccountWorker{1: wk}}
	hook := &recordingGraphFlagQueue{}
	m.SetGraphFlagQueue(hook)

	targets := []store.MessageFlagTarget{
		{AccountID: 1, Transport: "imap", Mailbox: "INBOX", UID: 42},
		{AccountID: 1, Transport: "graph", Mailbox: "INBOX", UID: 7, RemoteID: "AAMk-graph-1"},
		{AccountID: 1, Transport: "", Mailbox: "INBOX", UID: 0},
		{AccountID: 99, Transport: "imap", Mailbox: "INBOX", UID: 55},
	}
	m.QueueFlagUpdate(targets, imap.FlagSeen, true)

	ops := wk.drainFlagOps()
	if len(ops) != 1 {
		t.Fatalf("IMAP Worker 应仅收到 1 条有效 UID!=0 且非 graph 的 Flag 回写: got=%+v", ops)
	}
	if ops[0].uid != 42 || ops[0].mailbox != "INBOX" || ops[0].flag != imap.FlagSeen || !ops[0].add {
		t.Fatalf("IMAP Flag 回写参数异常: %+v", ops[0])
	}
	if hook.calls != 1 || len(hook.targets) != 1 {
		t.Fatalf("graph 目标应转交 graphFlagQueue 钩子一次: calls=%d targets=%+v", hook.calls, hook.targets)
	}
	if hook.targets[0].Transport != "graph" || hook.targets[0].RemoteID != "AAMk-graph-1" || hook.flag != imap.FlagSeen || !hook.add {
		t.Fatalf("graphFlagQueue 钩子入参异常: %+v flag=%v add=%v", hook.targets[0], hook.flag, hook.add)
	}
}
