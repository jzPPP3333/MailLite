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
	if _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
		Bot:     authBot1,
		ToEmail: "personal@private.example",
	}); err == nil || !strings.Contains(err.Error(), "whitelist_blocked") {
		t.Fatalf("expected whitelist_blocked error for private email, got %v", err)
	}

	// 5. 验证无过滤列举时自动物理屏蔽私人主邮箱（998877 绝不可见），FreshOnly 仅返回 849201
	freshItems, err := st.QueryAirlockOTPItems(AirlockOTPQuery{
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
			items, qErr := st.QueryAirlockOTPItems(AirlockOTPQuery{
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
