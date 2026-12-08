package store

import (
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAgentBotsAirlockWhitelistConcurrencyAndFeedbackBotName(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "bots_test.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	workAcc, err := st.CreateAccount(AccountInput{
		Email:    "reg@catchall.example",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret-work",
	})
	if err != nil {
		t.Fatal(err)
	}
	privateAcc, err := st.CreateAccount(AccountInput{
		Email:    "personal@private.example",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret-private",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. 验证用户首次向裸邮箱 feedback@maillite.dev 发信时，聚合会话名称自动归一化为 "MailLite 官方反馈 Bot"
	if _, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   privateAcc.ID,
		FromAddress: "personal@private.example",
		ToAddress:   "feedback@maillite.dev",
		Subject:     "[Bug] 测试裸收件地址显示名",
		TextBody:    "希望官方反馈定位成 Bot",
		ReceivedAt:  time.Now(),
	}); err != nil {
		t.Fatalf("SaveOutboundMessage feedback failed: %v", err)
	}
	bundle, err := st.QueryTGThreadsView("sender", ThreadQuery{AccountID: privateAcc.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(bundle.Senders) != 1 || bundle.Senders[0].SenderName != OfficialFeedbackBotName {
		t.Fatalf("expected official feedback thread name %q, got %+v", OfficialFeedbackBotName, bundle.Senders)
	}

	// 2. 插入有效期内验证码、过期验证码与私人邮箱验证码
	now := time.Now()
	msgFreshID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   workAcc.ID,
		UID:         101,
		FromName:    "GitHub",
		FromAddress: "noreply@mail.github.com",
		ToAddress:   "reg+01@catchall.example",
		Subject:     "[GitHub] Please verify your device",
		TextBody:    "Verification code: 849201 (valid for 15 minutes).",
		OTPCode:     "849201",
		ReceivedAt:  now.Add(-2 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   workAcc.ID,
		UID:         102,
		FromName:    "OpenAI",
		FromAddress: "noreply@openai.com",
		ToAddress:   "reg+02@catchall.example",
		Subject:     "Your OpenAI code",
		TextBody:    "Verification code: 410982 (expires in 5 minutes).",
		OTPCode:     "410982",
		ReceivedAt:  now.Add(-25 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}

	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   privateAcc.ID,
		UID:         201,
		FromName:    "Apple",
		FromAddress: "appleid@id.apple.com",
		ToAddress:   "personal@private.example",
		Subject:     "Your Apple ID Code",
		TextBody:    "Your Apple ID Verification Code is: 998877",
		OTPCode:     "998877",
		ReceivedAt:  now.Add(-1 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}

	// 3. 创建限定白名单 *@catchall.example 的两个子 Bot
	bot1, tok1, err := st.CreateAgentBot(AgentBotCreateInput{
		Name:           "Claude Code 注册助手",
		Username:       "@claude_code_bot",
		AllowedTargets: "*@catchall.example",
	})
	if err != nil {
		t.Fatalf("CreateAgentBot 1 failed: %v", err)
	}
	if !strings.HasPrefix(tok1, "mhb_") || bot1.Username != "claude_code_bot" {
		t.Fatalf("unexpected bot1/token: %+v / %s", bot1, tok1)
	}

	bot2, tok2, err := st.CreateAgentBot(AgentBotCreateInput{
		Name:           "Playwright E2E",
		Username:       "playwright_e2e",
		AllowedTargets: "*@catchall.example",
	})
	if err != nil {
		t.Fatalf("CreateAgentBot 2 failed: %v", err)
	}
	if bot2.Username != "playwright_e2e_bot" {
		t.Fatalf("expected _bot suffix auto-added, got %s", bot2.Username)
	}

	authBot1, err := st.AuthenticateAgentBot(tok1)
	if err != nil || authBot1.ID != bot1.ID {
		t.Fatalf("AuthenticateAgentBot failed: %v", err)
	}
	authBot2, err := st.AuthenticateAgentBot(tok2)
	if err != nil || authBot2.ID != bot2.ID {
		t.Fatalf("AuthenticateAgentBot 2 failed: %v", err)
	}

	// 4. 验证越权请求私人主邮箱被立即拦截
	if _, _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
		Bot:     authBot1,
		ToEmail: "personal@private.example",
	}); err == nil || !strings.Contains(err.Error(), "whitelist_blocked") {
		t.Fatalf("expected whitelist_blocked error for private email, got %v", err)
	}

	// 5. 验证无过滤列举时自动物理屏蔽私人主邮箱（998877 绝不可见），FreshOnly 仅返回 849201
	freshItems, _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
		Bot:       authBot1,
		FreshOnly: true,
		Limit:     10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(freshItems) != 1 || freshItems[0].OTPCode != "849201" || freshItems[0].Platform != "GitHub" || freshItems[0].TTLSeconds != 900 {
		t.Fatalf("unexpected fresh airlock items: %+v", freshItems)
	}

	// 6. 验证两个子 Bot 并发抢占同一条验证码（consume=true）时严格互斥：仅 1 个能抢到 849201
	var wg sync.WaitGroup
	results := make([][]AirlockOTPItem, 2)
	bots := []AgentBot{authBot1, authBot2}
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			items, _, qErr := st.QueryAirlockOTPItems(AirlockOTPQuery{
				Bot:       bots[idx],
				FreshOnly: true,
				Consume:   true,
				Limit:     1,
			})
			if qErr != nil {
				t.Errorf("concurrent QueryAirlockOTPItems err: %v", qErr)
			}
			results[idx] = items
		}(i)
	}
	wg.Wait()

	totalClaimed := len(results[0]) + len(results[1])
	if totalClaimed != 1 {
		t.Fatalf("expected exact 1 bot to claim fresh OTP 849201, got r0=%+v r1=%+v", results[0], results[1])
	}

	msgDetail, err := st.GetMessage(msgFreshID)
	if err != nil {
		t.Fatal(err)
	}
	if msgDetail.OTPConsumedAt <= 0 || msgDetail.OTPConsumedBy == "" {
		t.Fatalf("expected message marked consumed, got at=%d by=%q", msgDetail.OTPConsumedAt, msgDetail.OTPConsumedBy)
	}

	// 7. 验证轮换 Token 后旧 Token 立即失效，暂停后新 Token 被拒绝
	_, newTok1, err := st.RotateAgentBotToken(bot1.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AuthenticateAgentBot(tok1); err == nil {
		t.Fatalf("old token must be rejected after rotation")
	}
	if _, err := st.AuthenticateAgentBot(newTok1); err != nil {
		t.Fatalf("new rotated token should pass: %v", err)
	}
	disabled := false
	if _, err := st.UpdateAgentBot(bot1.ID, nil, nil, &disabled); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AuthenticateAgentBot(newTok1); err == nil {
		t.Fatalf("paused bot token must be rejected")
	}
}

func TestAgentBotRecipientScopeBypassDefenses(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "scope_defense.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	hubAcc, err := st.CreateAccount(AccountInput{
		Email:    "hub@catchall.example",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret-hub",
	})
	if err != nil {
		t.Fatal(err)
	}
	privAcc, err := st.CreateAccount(AccountInput{
		Email:    "owner@private.example",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret-priv",
	})
	if err != nil {
		t.Fatal(err)
	}
	masterForwardAcc, err := st.CreateAccount(AccountInput{
		Email:    "master@gmail.example",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret-master",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()

	// 1. 汇聚账号 hub@catchall.example 收到明确发往 ceo@catchall.example 的邮件：
	// 单地址白名单 "hub@catchall.example" 绝不得因底层账号回退追加而越权看到 ceo 的邮件
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   hubAcc.ID,
		UID:         1,
		FromAddress: "noreply@github.com",
		ToAddress:   "CEO <ceo@catchall.example>",
		Subject:     "CEO OTP",
		TextBody:    "Verification code: 101010",
		OTPCode:     "101010",
		ReceivedAt:  now,
	}); err != nil {
		t.Fatal(err)
	}

	singleHubBot, _, err := st.CreateAgentBot(AgentBotCreateInput{
		Name:           "Single Hub Bot",
		Username:       "single_hub_bot",
		AllowedTargets: "hub@catchall.example",
	})
	if err != nil {
		t.Fatal(err)
	}
	items, _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
		Bot:     singleHubBot,
		AfterID: 0,
		Limit:   10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 {
		t.Fatalf("single-address bot hub@catchall.example must NOT read To: ceo@catchall.example, got: %+v", items)
	}

	// Bcc 密送（To 头为空）发给 hub@catchall.example 时，应安全回退匹配 accountEmail 放行
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   hubAcc.ID,
		UID:         2,
		FromAddress: "noreply@github.com",
		ToAddress:   "",
		Subject:     "Hub Bcc OTP",
		TextBody:    "Verification code: 202020",
		OTPCode:     "202020",
		ReceivedAt:  now,
	}); err != nil {
		t.Fatal(err)
	}
	bccItems, _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
		Bot:   singleHubBot,
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(bccItems) != 1 || bccItems[0].OTPCode != "202020" {
		t.Fatalf("expected Bcc message to hub@catchall.example to match fallback accountEmail, got: %+v", bccItems)
	}

	// 2. Display Name 伪造邮箱字样（如 "attacker@shop.example" <owner@private.example>）绝不能命中 *@shop.example
	shopBot, _, err := st.CreateAgentBot(AgentBotCreateInput{
		Name:           "Shop CatchAll Bot",
		Username:       "shop_catchall_bot",
		AllowedTargets: "*@shop.example",
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   privAcc.ID,
		UID:         10,
		FromAddress: "security@bank.example",
		ToAddress:   `"attacker@shop.example" <owner@private.example>`,
		Subject:     "Display Name Spoof",
		TextBody:    "Verification code: 303030",
		OTPCode:     "303030",
		ReceivedAt:  now,
	}); err != nil {
		t.Fatal(err)
	}

	// 3. 多收件人 To 头跨未授权私人主账号连坐攻击：To: owner@private.example, anything@shop.example 投递进 owner@private.example，必须拒绝放行！
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   privAcc.ID,
		UID:         11,
		FromAddress: "security@bank.example",
		ToAddress:   "owner@private.example, anything@shop.example",
		Subject:     "Multi-To Cross Account Attack",
		TextBody:    "Verification code: 404040",
		OTPCode:     "404040",
		ReceivedAt:  now,
	}); err != nil {
		t.Fatal(err)
	}

	// 4. 正常外部单一目标 Catch-All 转发：To: reg01@shop.example 转发投递进 master@gmail.example，必须 100% 正常放行！
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   masterForwardAcc.ID,
		UID:         20,
		FromAddress: "noreply@openai.com",
		ToAddress:   "reg01@shop.example",
		Subject:     "Forwarded Shop OTP",
		TextBody:    "Verification code: 505050",
		OTPCode:     "505050",
		ReceivedAt:  now,
	}); err != nil {
		t.Fatal(err)
	}

	shopItems, _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
		Bot:   shopBot,
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(shopItems) != 1 || shopItems[0].OTPCode != "505050" || shopItems[0].ToAddress != "reg01@shop.example" {
		t.Fatalf("expected only legitimate single-target catch-all forwarded OTP 505050, got: %+v", shopItems)
	}

	// 5. 统一 whitelist_blocked 校验：显式传入任何与白名单无合法交集的精确邮箱、通配符或域名过滤值均须报错 whitelist_blocked
	blockedFilters := []string{
		"owner@private.example",
		"*@private.example",
		"private.example",
		"@private.example",
		"*private.example",
	}
	for _, f := range blockedFilters {
		if _, _, qErr := st.QueryAirlockOTPItems(AirlockOTPQuery{
			Bot:     shopBot,
			ToEmail: f,
		}); qErr == nil || !strings.Contains(qErr.Error(), "whitelist_blocked:") {
			t.Fatalf("expected whitelist_blocked for ?to=%q against *@shop.example, got: %v", f, qErr)
		}
	}
}

func TestSqliteOTPFreshFilterAndMetaV2Backfill(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "fresh_meta.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	acc, err := st.CreateAccount(AccountInput{
		Email:    "dev@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret",
	})
	if err != nil {
		t.Fatal(err)
	}

	nowUTC := time.Now().UTC()

	// 1. 插入刚到达的数字验证码邮件（带中文操作时间戳，TTL 应为 0 -> 默认按 600s 鲜码计）
	freshCodeID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		FromName:    "Example Auth",
		FromAddress: "noreply@auth.example.com",
		ToAddress:   "dev@example.com",
		Subject:     "登录验证码",
		TextBody:    "操作时间 19点58分，验证码 445566",
		OTPCode:     "445566",
		ReceivedAt:  nowUTC,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 2. 插入刚到达的纯确认链接邮件（otp_code 为空，verify_url 非空）
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         2,
		FromName:    "Magic Login",
		FromAddress: "login@magic.example.com",
		ToAddress:   "dev@example.com",
		Subject:     "Sign in link",
		TextBody:    "Click to sign in: https://magic.example.com/verify?token=abcdef123456",
		VerifyURL:   "https://magic.example.com/verify?token=abcdef123456",
		ReceivedAt:  nowUTC,
	}); err != nil {
		t.Fatal(err)
	}

	// 3. 插入 2 小时前已过期的验证码邮件
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         3,
		FromName:    "Old OTP",
		FromAddress: "noreply@old.example.com",
		ToAddress:   "dev@example.com",
		Subject:     "Old code",
		TextBody:    "Your verification code is 990011 (valid for 5 minutes).",
		OTPCode:     "990011",
		ReceivedAt:  nowUTC.Add(-2 * time.Hour),
	}); err != nil {
		t.Fatal(err)
	}

	// 验证 modernc.org/sqlite 下 ListChatMessages(Filter: "otp_fresh") 返回非空鲜码且与 GetOTPBotSummary FreshCount 口径一致
	freshMsgs, totalFresh, err := st.ListChatMessages(ChatMessageQuery{
		Filter: "otp_fresh",
		Limit:  20,
	})
	if err != nil {
		t.Fatalf("ListChatMessages(otp_fresh) failed: %v", err)
	}
	if totalFresh != 2 || len(freshMsgs) != 2 {
		t.Fatalf("expected 2 fresh OTP/verify_url messages from SQLite, got total=%d items=%+v", totalFresh, freshMsgs)
	}

	summary, err := st.GetOTPBotSummary(0)
	if err != nil {
		t.Fatalf("GetOTPBotSummary failed: %v", err)
	}
	if summary.FreshCount != 2 {
		t.Fatalf("expected GetOTPBotSummary FreshCount=2 (unified otp_code OR verify_url), got %d", summary.FreshCount)
	}

	// 模拟旧版 migration_otp_meta_v1 曾把中文时间戳 "19点58分" 误写入 otp_ttl_sec=3480，关闭重开验证 v2 自动重算纠偏回 0
	st.writeMu.Lock()
	_, err = st.writeDB.Exec(`UPDATE messages SET otp_ttl_sec = 3480, otp_platform = 'Example' WHERE id = ?`, freshCodeID)
	if err == nil {
		_, err = st.writeDB.Exec(`DELETE FROM settings WHERE key = ?`, otpMetaBackfillKey)
	}
	st.writeMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("re-open for v2 migration failed: %v", err)
	}
	defer st2.Close()

	repaired, err := st2.GetMessage(freshCodeID)
	if err != nil {
		t.Fatal(err)
	}
	if repaired.OTPTTLSec != 0 {
		t.Fatalf("expected migration_otp_meta_v2 to repair false-positive otp_ttl_sec back to 0, got %d", repaired.OTPTTLSec)
	}
	if st2.GetRuntimeKV(otpMetaBackfillKey) != "1" {
		t.Fatalf("expected %s='1' persisted after successful backfill", otpMetaBackfillKey)
	}
}
