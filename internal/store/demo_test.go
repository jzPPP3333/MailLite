package store

import (
	"os"
	"path/filepath"
	"testing"

	"mailbox-hub/internal/crypto"
)

func openTestStoreForDemo(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := Open(filepath.Join(dir, "demo.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, attDir
}

func TestSeedDemoDataPopulatesInteractiveTemplatesIdempotently(t *testing.T) {
	st, attDir := openTestStoreForDemo(t)

	res1, err := st.SeedDemoData(DemoSeedOptions{AttachmentsDir: attDir})
	if err != nil {
		t.Fatalf("首次预置示例数据失败: %v", err)
	}
	if res1.Skipped || res1.AccountsCreated != 2 || res1.MessagesCreated < 12 || res1.FoldersCreated != 1 {
		t.Fatalf("首次预置结果不符合预期: %+v", res1)
	}

	// 验证再次调用保持幂等，不重复写入账号/邮件/文件夹
	res2, err := st.SeedDemoData(DemoSeedOptions{AttachmentsDir: attDir})
	if err != nil {
		t.Fatalf("二次幂等预置失败: %v", err)
	}
	if res2.AccountsCreated != 0 || res2.MessagesCreated != 0 || res2.FoldersCreated != 0 {
		t.Fatalf("二次预置应保持幂等，实际变更: %+v", res2)
	}

	accounts, err := st.ListAccounts()
	if err != nil || len(accounts) != 2 {
		t.Fatalf("示例账号数量异常: len=%d, err=%v", len(accounts), err)
	}
	for _, acc := range accounts {
		if acc.Enabled {
			t.Fatalf("示例账号 %s 应禁用真实 IMAP 轮询", acc.Email)
		}
		if acc.SMTPHost != DemoSandboxSMTPHost {
			t.Fatalf("示例账号 %s 应绑定沙箱发信主机 %s，实际 %q", acc.Email, DemoSandboxSMTPHost, acc.SMTPHost)
		}
		if acc.Status != "listening" {
			t.Fatalf("示例账号 %s 状态应为 listening，实际 %q", acc.Email, acc.Status)
		}
	}

	// 验证经典视图统计覆盖收件箱、未读、验证码、星标、已发送、垃圾邮件与官方反馈
	counts, err := st.GetOverviewCounts()
	if err != nil {
		t.Fatal(err)
	}
	if counts.Total == 0 || counts.Unread == 0 || counts.OTP < 3 || counts.Starred == 0 || counts.Sent == 0 || counts.Spam == 0 || counts.Feedback == 0 {
		t.Fatalf("示例视图聚合计数缺失关键分类: %+v", counts)
	}

	// 验证 TeleMail 人物与通知双分流均非空，且生成了真实的 PNG/PDF 缓存附件
	threads, _, catCounts, err := st.ListSenderThreadsWithCounts(ThreadQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(threads) < 5 || catCounts.People < 2 || catCounts.Feeds < 2 {
		t.Fatalf("TeleMail 分类计数应同时覆盖人物与订阅通知: threads=%d, counts=%+v", len(threads), catCounts)
	}
	var hasSpamOTP, hasSpamPromo bool
	for _, th := range threads {
		if th.SenderKey == "security@discord-alert.example" {
			hasSpamOTP = true
		}
		if th.SenderKey == "promo@deals-newsletter.example" {
			hasSpamPromo = true
		}
	}
	if !hasSpamOTP || hasSpamPromo {
		t.Fatalf("TeleMail 默认主列表应保留垃圾箱验证码兜底并隔离普通推广垃圾邮件: hasSpamOTP=%v, hasSpamPromo=%v", hasSpamOTP, hasSpamPromo)
	}
	// 全局搜索时仍可检索并打开该垃圾箱推广邮件会话
	searchedThreads, _, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{Search: "Cloud Deals", Limit: 20})
	if err != nil || len(searchedThreads) != 1 || searchedThreads[0].SenderKey != "promo@deals-newsletter.example" {
		t.Fatalf("TeleMail 全局搜索应允许命中垃圾箱推广邮件: got=%+v, err=%v", searchedThreads, err)
	}
	spamChatMsgs, spamChatTotal, err := st.ListChatMessages(ChatMessageQuery{SenderKey: "promo@deals-newsletter.example", Limit: 20})
	if err != nil || spamChatTotal != 1 || len(spamChatMsgs) != 1 {
		t.Fatalf("点击打开全局搜出的垃圾箱发件人会话时不应出现空白: total=%d, len=%d, err=%v", spamChatTotal, len(spamChatMsgs), err)
	}

	for _, name := range []string{"hero-wireframe-v2.png", "dark-mode-palette.png", "ui-interaction-demo.mp4", "release-checklist.pdf", "invoice-fg-2026.pdf"} {
		p := filepath.Join(attDir, "demo_seed", name)
		info, statErr := os.Stat(p)
		if statErr != nil || info.Size() <= 0 {
			t.Fatalf("示例附件文件缺失或为空 (%s): err=%v", p, statErr)
		}
	}
}

func TestSeedDemoDataSkipsRealAccountsUnlessForced(t *testing.T) {
	st, attDir := openTestStoreForDemo(t)

	if _, err := st.CreateAccount(AccountInput{
		Email:    "real.user@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		Password: "real-secret-password",
	}); err != nil {
		t.Fatal(err)
	}

	res, err := st.SeedDemoData(DemoSeedOptions{AttachmentsDir: attDir})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Skipped {
		t.Fatalf("存在非示例真实账号且未传 Force 时应自动跳过预置: %+v", res)
	}

	forced, err := st.SeedDemoData(DemoSeedOptions{AttachmentsDir: attDir, Force: true})
	if err != nil {
		t.Fatal(err)
	}
	if forced.Skipped || forced.AccountsCreated != 2 {
		t.Fatalf("传入 Force=true 时应允许补充预置示例账号: %+v", forced)
	}
}

func TestSeedDemoDataSupportsIdempotentStressLoad(t *testing.T) {
	st, attDir := openTestStoreForDemo(t)

	res1, err := st.SeedDemoData(DemoSeedOptions{
		AttachmentsDir:       attDir,
		StressSenders:        25,
		StressRichThreadMsgs: 6,
	})
	if err != nil {
		t.Fatalf("预置压力样本失败: %v", err)
	}
	if res1.MessagesCreated < 31 {
		t.Fatalf("应至少写入 25 个压测发件人与 6 封重型富文本邮件，实际: %+v", res1)
	}

	res2, err := st.SeedDemoData(DemoSeedOptions{
		AttachmentsDir:       attDir,
		StressSenders:        25,
		StressRichThreadMsgs: 6,
	})
	if err != nil {
		t.Fatalf("二次幂等压测预置失败: %v", err)
	}
	if res2.MessagesCreated != 0 {
		t.Fatalf("重复执行压力预置应保持 100%% 幂等，实际新增: %d", res2.MessagesCreated)
	}
}

func TestSeedDemoDataRejectsInvalidStressBounds(t *testing.T) {
	st, attDir := openTestStoreForDemo(t)

	invalidCases := []DemoSeedOptions{
		{AttachmentsDir: attDir, StressSenders: -1},
		{AttachmentsDir: attDir, StressSenders: MaxDemoStressSenders + 1},
		{AttachmentsDir: attDir, StressRichThreadMsgs: -1},
		{AttachmentsDir: attDir, StressRichThreadMsgs: MaxDemoStressRichMsgs + 1},
	}
	for _, tc := range invalidCases {
		if _, err := st.SeedDemoData(tc); err == nil {
			t.Fatalf("非法压测边界参数 %+v 应返回错误，但得到 nil", tc)
		}
	}

	if demoStressSenderUIDBase+uint32(MaxDemoStressSenders) >= demoStressRichMsgUIDBase {
		t.Fatalf("压测发件人 UID 上界 (%d) 与富文本长对话 UID 基址 (%d) 存在碰撞风险",
			demoStressSenderUIDBase+uint32(MaxDemoStressSenders), demoStressRichMsgUIDBase)
	}
}
