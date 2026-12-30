package store

import (
	"bytes"
	_ "embed"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
)

//go:embed demo_assets/ui-interaction-demo.mp4
var demoInteractionMP4 []byte

const (
	// DemoWorkEmail 默认示例主工作邮箱
	DemoWorkEmail = "demo.work@gmail.com"
	// DemoAlertEmail 默认示例开发者通知邮箱
	DemoAlertEmail = "dev.alert@icloud.com"
	// DemoSandboxSMTPHost 标识示例账号的本地沙箱回环发信主机（不连接外部 SMTP）
	DemoSandboxSMTPHost = "demo.maillite.local"
	// MaxDemoStressSenders 单次隔离压测允许生成的最大发件人数
	MaxDemoStressSenders = 5000
	// MaxDemoStressRichMsgs 单次隔离压测允许生成的最大重型富文本对话封数
	MaxDemoStressRichMsgs = 1000

	demoStressSenderUIDBase  uint32 = 1_000_000
	demoStressRichMsgUIDBase uint32 = 2_000_000
)

// DemoSeedOptions 控制示例数据预置行为
type DemoSeedOptions struct {
	AttachmentsDir string
	Force          bool
	// StressSenders > 0 时额外幂等生成大列表压测发件人（用于 1:1 复刻生产级 200+ 发件人滚动与动效压测）
	StressSenders int
	// StressRichThreadMsgs > 0 时为专用压测对话生成多封多栏富文本 HTML 邮件（用于复刻真实重型对话流）
	StressRichThreadMsgs int
}

// DemoSeedResult 描述一次示例数据预置的执行结果
type DemoSeedResult struct {
	AccountsCreated int    `json:"accounts_created"`
	MessagesCreated int    `json:"messages_created"`
	FoldersCreated  int    `json:"folders_created"`
	Skipped         bool   `json:"skipped"`
	SkipReason      string `json:"skip_reason,omitempty"`
}

// IsDemoAccount 判断账号是否为内置隔离预览示例账号
func IsDemoAccount(acc *Account) bool {
	if acc == nil {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(acc.SMTPHost), DemoSandboxSMTPHost) {
		return true
	}
	email := strings.ToLower(strings.TrimSpace(acc.Email))
	return email == DemoWorkEmail || email == DemoAlertEmail
}

// SeedDemoData 幂等预置可交互示例邮箱、人物双向对话、OTP 验证码、附件图片/PDF 与自定义文件夹。
// 仅面向隔离预览与测试环境；绝不修改或删除非示例账号数据。
func (s *Store) SeedDemoData(opts DemoSeedOptions) (DemoSeedResult, error) {
	var res DemoSeedResult
	if opts.StressSenders < 0 || opts.StressSenders > MaxDemoStressSenders {
		return res, fmt.Errorf("stress-senders 超出允许范围 (0..%d): %d", MaxDemoStressSenders, opts.StressSenders)
	}
	if opts.StressRichThreadMsgs < 0 || opts.StressRichThreadMsgs > MaxDemoStressRichMsgs {
		return res, fmt.Errorf("stress-rich-msgs 超出允许范围 (0..%d): %d", MaxDemoStressRichMsgs, opts.StressRichThreadMsgs)
	}
	existingAccounts, err := s.ListAccounts()
	if err != nil {
		return res, fmt.Errorf("检查现有账号失败: %w", err)
	}

	hasRealAccount := false
	for i := range existingAccounts {
		if !IsDemoAccount(&existingAccounts[i]) {
			hasRealAccount = true
			break
		}
	}
	if hasRealAccount && !opts.Force {
		// 若已有真实账号且未显式强制，仍允许当尚无任何示例账号时补充仅在隔离预览中使用（由调用方控制 prod 护栏）
		// 若调用方传入 Force=false 且已有真实账号，为避免污染真实数据，直接跳过。
		res.Skipped = true
		res.SkipReason = "检测到非示例邮箱账号，已跳过自动预置（如需强行补充请传入 force）"
		return res, nil
	}

	workAcc, workCreated, err := s.ensureDemoAccount(AccountInput{
		Email:             DemoWorkEmail,
		DisplayName:       "主工作邮箱",
		Provider:          "gmail",
		IMAPHost:          "imap.gmail.com",
		IMAPPort:          993,
		SMTPHost:          DemoSandboxSMTPHost,
		SMTPPort:          465,
		Password:          "demo-preview-only-token",
		ProxyMode:         "auto_proxy",
		InitialFetchLimit: 50,
	})
	if err != nil {
		return res, err
	}
	if workCreated {
		res.AccountsCreated++
	}

	alertAcc, alertCreated, err := s.ensureDemoAccount(AccountInput{
		Email:             DemoAlertEmail,
		DisplayName:       "Apple 开发者",
		Provider:          "icloud",
		IMAPHost:          "imap.mail.me.com",
		IMAPPort:          993,
		SMTPHost:          DemoSandboxSMTPHost,
		SMTPPort:          587,
		Password:          "demo-preview-only-token",
		ProxyMode:         "auto_proxy",
		InitialFetchLimit: 50,
	})
	if err != nil {
		return res, err
	}
	if alertCreated {
		res.AccountsCreated++
	}

	// 清理早期精简版手工种子遗留的 m101~m103，避免同一发件人出现重复样本
	s.cleanupLegacyManualSeed(workAcc.ID, alertAcc.ID)

	assets, err := ensureDemoAttachmentAssets(opts.AttachmentsDir)
	if err != nil {
		return res, fmt.Errorf("准备示例附件资源失败: %w", err)
	}

	now := time.Now().UTC()
	seedMessages := buildDemoMessages(workAcc, alertAcc, assets, now)
	if opts.StressSenders > 0 || opts.StressRichThreadMsgs > 0 {
		seedMessages = append(
			seedMessages,
			buildStressDemoMessages(workAcc, alertAcc, now, opts.StressSenders, opts.StressRichThreadMsgs)...,
		)
	}
	for _, msg := range seedMessages {
		if s.demoMessageExists(msg.AccountID, msg.MessageID) {
			continue
		}
		if _, inserted, err := s.SaveMessage(msg); err != nil {
			return res, fmt.Errorf("写入示例邮件 %q 失败: %w", msg.Subject, err)
		} else if inserted {
			res.MessagesCreated++
		}
	}

	if err := s.ensureDemoActions(workAcc, now); err != nil {
		return res, fmt.Errorf("预置示例待办/稍后处理失败: %w", err)
	}

	// 仅在首次初始化示例数据时置顶人物主对话并建立示例文件夹，避免覆盖用户手工测试调整
	if err := s.ensureDemoSenderPrefs(); err != nil {
		return res, err
	}
	foldersCreated, err := s.ensureDemoFolders()
	if err != nil {
		return res, err
	}
	res.FoldersCreated = foldersCreated
	return res, nil
}

func (s *Store) ensureDemoAccount(in AccountInput) (*Account, bool, error) {
	email := strings.ToLower(strings.TrimSpace(in.Email))
	all, err := s.ListAccounts()
	if err != nil {
		return nil, false, err
	}
	for i := range all {
		if strings.EqualFold(all[i].Email, email) {
			s.writeMu.Lock()
			_, uErr := s.writeDB.Exec(`
				UPDATE accounts
				SET smtp_host = ?, smtp_port = ?, enabled = 0, status = 'listening', last_error = ''
				WHERE id = ?
			`, in.SMTPHost, in.SMTPPort, all[i].ID)
			s.writeMu.Unlock()
			if uErr != nil {
				return nil, false, fmt.Errorf("更新示例账号 %q 状态失败: %w", email, uErr)
			}
			acc, gErr := s.GetAccount(all[i].ID)
			return acc, false, gErr
		}
	}

	disabled := false
	in.Enabled = &disabled
	acc, err := s.CreateAccount(in)
	if err != nil {
		return nil, false, err
	}
	s.writeMu.Lock()
	_, uErr := s.writeDB.Exec(`UPDATE accounts SET status = 'listening', last_error = '' WHERE id = ?`, acc.ID)
	s.writeMu.Unlock()
	if uErr != nil {
		return nil, false, fmt.Errorf("初始化示例账号 %q 展示状态失败: %w", email, uErr)
	}
	updated, err := s.GetAccount(acc.ID)
	return updated, true, err
}

func (s *Store) cleanupLegacyManualSeed(accountIDs ...int64) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	for _, aid := range accountIDs {
		if aid <= 0 {
			continue
		}
		_, _ = s.writeDB.Exec(`
			DELETE FROM messages
			WHERE account_id = ?
			  AND uid IN (1001, 1002, 1003)
			  AND message_id IN ('<m101@github.com>', '<m102@linear.app>', '<m103@apple.com>', 'm101@github.com', 'm102@linear.app', 'm103@apple.com')
		`, aid)
	}
}

func (s *Store) demoMessageExists(accountID int64, rawMsgID string) bool {
	cleanID := NormalizeMessageID(rawMsgID)
	if cleanID == "" {
		return false
	}
	var count int
	_ = s.readDB.QueryRow(`
		SELECT COUNT(*) FROM messages WHERE account_id = ? AND message_id = ?
	`, accountID, cleanID).Scan(&count)
	return count > 0
}

func (s *Store) ensureDemoSenderPrefs() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	var count int
	_ = s.writeDB.QueryRow(`SELECT COUNT(*) FROM sender_prefs WHERE sender_key = 'linnea.chen@studio-nord.io'`).Scan(&count)
	if count > 0 {
		return nil
	}
	now := time.Now().UTC()
	_, err := s.writeDB.Exec(`
		INSERT OR IGNORE INTO sender_prefs (sender_key, is_pinned, pinned_at, updated_at)
		VALUES ('linnea.chen@studio-nord.io', 1, ?, ?)
	`, now, now)
	return err
}

func (s *Store) ensureDemoFolders() (int, error) {
	existing, err := s.ListTGCustomFolders()
	if err != nil {
		return 0, err
	}
	if len(existing) > 0 {
		return 0, nil
	}
	_, err = s.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "核心协作",
		Icon:       "star",
		Color:      "blue",
		SenderKeys: []string{"linnea.chen@studio-nord.io", "marcus@acme-infra.dev"},
	})
	if err != nil {
		return 0, err
	}
	return 1, nil
}

type demoAssets struct {
	wireframePath string
	wireframeSize int64
	palettePath   string
	paletteSize   int64
	checklistPath string
	checklistSize int64
	invoicePath   string
	invoiceSize   int64
	badgePath     string
	badgeSize     int64
	videoDemoPath string
	videoDemoSize int64
}

func ensureDemoAttachmentAssets(attachmentsDir string) (demoAssets, error) {
	var out demoAssets
	if strings.TrimSpace(attachmentsDir) == "" {
		return out, nil
	}
	seedDir := filepath.Join(attachmentsDir, "demo_seed")
	if err := os.MkdirAll(seedDir, 0o700); err != nil {
		return out, err
	}

	wireframeBytes := renderDemoCardPNG(640, 400, color.RGBA{248, 250, 252, 255}, color.RGBA{59, 130, 246, 255}, color.RGBA{226, 232, 240, 255})
	out.wireframePath = filepath.Join(seedDir, "hero-wireframe-v2.png")
	if err := writeDemoAssetFile(out.wireframePath, wireframeBytes); err != nil {
		return out, err
	}
	out.wireframeSize = int64(len(wireframeBytes))

	paletteBytes := renderDemoCardPNG(640, 400, color.RGBA{24, 24, 27, 255}, color.RGBA{99, 102, 241, 255}, color.RGBA{39, 39, 42, 255})
	out.palettePath = filepath.Join(seedDir, "dark-mode-palette.png")
	if err := writeDemoAssetFile(out.palettePath, paletteBytes); err != nil {
		return out, err
	}
	out.paletteSize = int64(len(paletteBytes))

	badgeBytes := renderDemoBadgePNG(160, 44, color.RGBA{79, 70, 229, 255}, color.RGBA{129, 140, 248, 255})
	out.badgePath = filepath.Join(seedDir, "linear-badge.png")
	if err := writeDemoAssetFile(out.badgePath, badgeBytes); err != nil {
		return out, err
	}
	out.badgeSize = int64(len(badgeBytes))

	checklistBytes := buildMinimalDemoPDF("MailLite Release Checklist (Demo Preview)", "1. Verify TeleMail people & feeds split", "2. Inspect attachment thumbnails & lightbox", "3. Test compose / quick reply sandbox send")
	out.checklistPath = filepath.Join(seedDir, "release-checklist.pdf")
	if err := writeDemoAssetFile(out.checklistPath, checklistBytes); err != nil {
		return out, err
	}
	out.checklistSize = int64(len(checklistBytes))

	invoiceBytes := buildMinimalDemoPDF("Figma Organization Invoice #FG-2026-0891", "Plan: Design Seat x 4 (Monthly)", "Total Paid: $60.00 USD", "Status: Paid (Demo Template)")
	out.invoicePath = filepath.Join(seedDir, "invoice-fg-2026.pdf")
	if err := writeDemoAssetFile(out.invoicePath, invoiceBytes); err != nil {
		return out, err
	}
	out.invoiceSize = int64(len(invoiceBytes))

	if len(demoInteractionMP4) > 0 {
		out.videoDemoPath = filepath.Join(seedDir, "ui-interaction-demo.mp4")
		if err := writeDemoAssetFile(out.videoDemoPath, demoInteractionMP4); err != nil {
			return out, err
		}
		out.videoDemoSize = int64(len(demoInteractionMP4))
	}

	return out, nil
}

func writeDemoAssetFile(path string, data []byte) error {
	if info, err := os.Stat(path); err == nil && info.Size() == int64(len(data)) {
		return nil
	}
	return os.WriteFile(path, data, 0o600)
}

func renderDemoCardPNG(w, h int, bg, accent, panel color.RGBA) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, bg)
		}
	}
	// 绘制左侧边栏块与顶部预览条
	for y := 24; y < h-24; y++ {
		for x := 24; x < 188; x++ {
			img.SetRGBA(x, y, panel)
		}
	}
	for y := 24; y < 80; y++ {
		for x := 208; x < w-24; x++ {
			img.SetRGBA(x, y, panel)
		}
	}
	// 绘制主题色高亮条与气泡占位卡片
	for y := 42; y < 62; y++ {
		for x := 228; x < 380; x++ {
			img.SetRGBA(x, y, accent)
		}
	}
	for row := 0; row < 3; row++ {
		top := 104 + row*88
		left := 208
		right := w - 96
		if row == 1 {
			left = 264
			right = w - 24
		}
		for y := top; y < top+64 && y < h-24; y++ {
			for x := left; x < right; x++ {
				if row == 1 {
					img.SetRGBA(x, y, accent)
				} else {
					img.SetRGBA(x, y, panel)
				}
			}
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func renderDemoBadgePNG(w, h int, leftCol, rightCol color.RGBA) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if x < h {
				img.SetRGBA(x, y, leftCol)
			} else {
				img.SetRGBA(x, y, rightCol)
			}
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func buildMinimalDemoPDF(title string, lines ...string) []byte {
	var stream strings.Builder
	stream.WriteString("BT\n/F1 16 Tf\n48 760 Td\n(")
	stream.WriteString(escapePDFLiteral(title))
	stream.WriteString(") Tj\n/F1 11 Tf\n0 -28 Td\n")
	for _, line := range lines {
		stream.WriteString("(")
		stream.WriteString(escapePDFLiteral(line))
		stream.WriteString(") Tj\n0 -18 Td\n")
	}
	stream.WriteString("ET\n")
	content := stream.String()

	var objs []string
	objs = append(objs, "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
	objs = append(objs, "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")
	objs = append(objs, "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n")
	objs = append(objs, fmt.Sprintf("4 0 obj\n<< /Length %d >>\nstream\n%sendstream\nendobj\n", len(content), content))
	objs = append(objs, "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")

	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n")
	offsets := make([]int, len(objs)+1)
	for i, obj := range objs {
		offsets[i+1] = buf.Len()
		buf.WriteString(obj)
	}
	xrefOffset := buf.Len()
	buf.WriteString(fmt.Sprintf("xref\n0 %d\n0000000000 65535 f \n", len(objs)+1))
	for i := 1; i <= len(objs); i++ {
		buf.WriteString(fmt.Sprintf("%010d 00000 n \n", offsets[i]))
	}
	buf.WriteString(fmt.Sprintf("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objs)+1, xrefOffset))
	return buf.Bytes()
}

func escapePDFLiteral(s string) string {
	r := strings.NewReplacer("\\", "\\\\", "(", "\\(", ")", "\\)")
	return r.Replace(s)
}

func buildDemoMessages(workAcc, alertAcc *Account, assets demoAssets, now time.Time) []MessageInsert {
	var list []MessageInsert

	// 1. 人物往来双向对话（含 2 张可灯箱预览截图 + 1 段演示录屏 MP4 + 1 份 PDF 附件）
	var linneaAtts []Attachment
	if assets.wireframePath != "" {
		linneaAtts = append(linneaAtts,
			Attachment{
				PartID:      "2",
				Filename:    "hero-wireframe-v2.png",
				ContentType: "image/png",
				Size:        assets.wireframeSize,
				LocalPath:   assets.wireframePath,
			},
			Attachment{
				PartID:      "3",
				Filename:    "dark-mode-palette.png",
				ContentType: "image/png",
				Size:        assets.paletteSize,
				LocalPath:   assets.palettePath,
			},
		)
		if assets.videoDemoPath != "" {
			linneaAtts = append(linneaAtts, Attachment{
				PartID:      "4",
				Filename:    "ui-interaction-demo.mp4",
				ContentType: "video/mp4",
				Size:        assets.videoDemoSize,
				LocalPath:   assets.videoDemoPath,
			})
		}
		linneaAtts = append(linneaAtts, Attachment{
			PartID:      "5",
			Filename:    "release-checklist.pdf",
			ContentType: "application/pdf",
			Size:        assets.checklistSize,
			LocalPath:   assets.checklistPath,
		})
	}
	list = append(list,
		MessageInsert{
			AccountID:      workAcc.ID,
			Mailbox:        "INBOX",
			UID:            900101,
			MessageID:      "demo-linnea-1@studio-nord.io",
			Subject:        "UI 改版评审：新版气泡流与附件缩略图定稿",
			FromName:       "林汐 · 设计总监",
			FromAddress:    "linnea.chen@studio-nord.io",
			ToAddress:      workAcc.Email,
			ReceivedAt:     now.Add(-120 * time.Minute),
			Snippet:        "我把浅色/深色两版对比截图、交互录屏 MP4 和上线检查单 PDF 附在信里了，点击缩略图可以直接灯箱查看与播放。",
			TextBody:       "Hi，\n\n我把浅色/深色两版对比截图、交互录屏 MP4 和上线检查单 PDF 附在信里了：\n1. hero-wireframe-v2.png（浅色双栏排版）\n2. dark-mode-palette.png（深色主题对比）\n3. ui-interaction-demo.mp4（新版交互录屏预览）\n4. release-checklist.pdf（上线核对清单）\n\n你可以直接在回复框粘贴截图、录屏或拖拽附件，测试缩略图预览与灯箱播放。",
			Direction:      "inbound",
			IsRead:         true,
			IsStarred:      true,
			HasAttachments: len(linneaAtts) > 0,
			RawSize:        18420,
			Attachments:    linneaAtts,
		},
		MessageInsert{
			AccountID:      workAcc.ID,
			Mailbox:        "Sent",
			UID:            900102,
			MessageID:      "demo-linnea-2@demo.maillite.local",
			Subject:        "Re: UI 改版评审：新版气泡流与附件缩略图定稿",
			FromName:       workAcc.DisplayName,
			FromAddress:    workAcc.Email,
			ToAddress:      "linnea.chen@studio-nord.io",
			InReplyTo:      "<demo-linnea-1@studio-nord.io>",
			ReceivedAt:     now.Add(-90 * time.Minute),
			Snippet:        "收到！图 1、图 2 和录屏的层次感很清爽，我也回传了一段本地操作录屏方便核对。",
			TextBody:       "收到！图 1、图 2 和录屏的层次感很清爽，PDF 内联预览也很快。我也附了一段本地操作录屏供确认最终细节。",
			Direction:      "outbound",
			IsRead:         true,
			HasAttachments: assets.videoDemoPath != "",
			RawSize:        4860,
			Attachments: func() []Attachment {
				if assets.videoDemoPath == "" {
					return nil
				}
				return []Attachment{{
					PartID:      "2",
					Filename:    "PixPin_demo_recording.mp4",
					ContentType: "video/mp4",
					Size:        assets.videoDemoSize,
					LocalPath:   assets.videoDemoPath,
				}}
			}(),
		},
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900103,
			MessageID:   "demo-linnea-3@studio-nord.io",
			Subject:     "Re: UI 改版评审：新版气泡流与附件缩略图定稿",
			FromName:    "林汐 · 设计总监",
			FromAddress: "linnea.chen@studio-nord.io",
			ToAddress:   workAcc.Email,
			InReplyTo:   "<demo-linnea-2@demo.maillite.local>",
			ReceivedAt:  now.Add(-15 * time.Minute),
			Snippet:     "太好了，确认没问题后直接在下方回复框回我一句“已通过”或贴一张新截图即可。",
			TextBody:    "太好了，确认没问题后直接在下方回复框回我一句“已通过”或贴一张新截图即可。示例账号已启用本地沙箱回环，发送会立即落库展示。",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     1960,
		},
	)

	// 2. 人物往来（英文技术协作 + Cc 抄送 + 星标未读）
	list = append(list,
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900104,
			MessageID:   "demo-marcus-1@acme-infra.dev",
			Subject:     "Desktop dark theme contrast & keyboard shortcuts",
			FromName:    "Marcus Vance",
			FromAddress: "marcus@acme-infra.dev",
			ToAddress:   workAcc.Email,
			CcAddress:   "design@studio-nord.io",
			ReceivedAt:  now.Add(-5 * time.Hour),
			Snippet:     "Could you double-check Cmd+K spotlight search and the unread badge contrast in dark mode?",
			TextBody:    "Hey team,\n\nI noticed the keyboard navigation feels snappy on macOS. Could you double-check Cmd+K spotlight search, Cc display, and unread badge contrast in dark mode?\n\nBest,\nMarcus",
			Direction:   "inbound",
			IsRead:      true,
			RawSize:     2650,
		},
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900105,
			MessageID:   "demo-marcus-2@acme-infra.dev",
			Subject:     "Re: Desktop dark theme contrast & keyboard shortcuts",
			FromName:    "Marcus Vance",
			FromAddress: "marcus@acme-infra.dev",
			ToAddress:   workAcc.Email,
			InReplyTo:   "<demo-marcus-1@acme-infra.dev>",
			ReceivedAt:  now.Add(-40 * time.Minute),
			Snippet:     "Updated the checklist — ping me back here once you verify the compose attachment strip.",
			TextBody:    "Updated the checklist — ping me back here once you verify the compose attachment strip and reply flow.",
			Direction:   "inbound",
			IsRead:      false,
			IsStarred:   true,
			RawSize:     1890,
		},
	)

	// 3. 官方反馈 Bot 双向会话（激活侧栏「官方反馈」入口）
	list = append(list,
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "Sent",
			UID:         900106,
			MessageID:   "demo-feedback-1@demo.maillite.local",
			Subject:     "[Feedback] 示例工作台与隔离预览体验反馈",
			FromName:    workAcc.DisplayName,
			FromAddress: workAcc.Email,
			ToAddress:   "feedback@maillite.dev",
			ReceivedAt:  now.Add(-180 * time.Minute),
			Snippet:     "希望能直接在隔离预览环境里体验收发对话、验证码提取与附件灯箱。",
			TextBody:    "希望能直接在隔离预览环境里体验收发对话、验证码提取与附件灯箱，不用每次手动配真实邮箱。",
			Direction:   "outbound",
			IsRead:      true,
			RawSize:     1680,
		},
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900107,
			MessageID:   "demo-feedback-2@maillite.dev",
			Subject:     "Re: [Feedback] 示例工作台与隔离预览体验反馈",
			FromName:    OfficialFeedbackBotName,
			FromAddress: "feedback@maillite.dev",
			ToAddress:   workAcc.Email,
			InReplyTo:   "<demo-feedback-1@demo.maillite.local>",
			ReceivedAt:  now.Add(-20 * time.Minute),
			Snippet:     "已收到您的建议！当前隔离预览环境已预置双邮箱、人物对话、鲜活验证码与图片/PDF 附件模板。",
			TextBody:    "您好，已收到您的建议！\n\n当前隔离预览环境已自动预置：\n- 2 个沙箱示例邮箱（支持本地回环回复/写信）\n- 人物双向对话、图片缩略图与 PDF 附件预览\n- GitHub / Cloudflare 新鲜验证码与一键验证链接\n- 垃圾邮件箱隔离与跨箱接码兜底样本",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     2420,
		},
	)

	// 4. 新鲜 OTP 验证码与一键登录链接（供 OTP Bot 与顶部筛选体验）
	list = append(list,
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900108,
			MessageID:   "demo-otp-github@github.com",
			Subject:     "[GitHub] 设备登录安全验证码 849206",
			FromName:    "GitHub",
			FromAddress: "noreply@github.com",
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-2 * time.Minute),
			Snippet:     "您的设备登录验证码为 849206，有效期 10 分钟；也可点击下方验证链接完成授权。",
			TextBody:    "GitHub 安全验证\n\n您的设备登录验证码为：849206（10 分钟内有效）。\n\n或打开验证链接：https://github.com/login/device/verify?code=849206",
			HTMLBody:    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;line-height:1.6;"><h2 style="margin:0 0 12px;">GitHub 设备登录验证</h2><p>请在 10 分钟内输入以下 6 位安全验证码：</p><div style="display:inline-block;padding:10px 18px;border-radius:10px;background:#f1f5f9;font-size:24px;font-weight:700;letter-spacing:4px;">849206</div><p style="margin-top:16px;"><a href="https://github.com/login/device/verify?code=849206">一键授权此设备登录</a></p></div>`,
			OTPCode:     "849206",
			VerifyURL:   "https://github.com/login/device/verify?code=849206",
			OTPTTLSec:   600,
			OTPPlatform: "GitHub",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     3120,
		},
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900109,
			MessageID:   "demo-otp-cf@notify.cloudflare.com",
			Subject:     "[Cloudflare] Login verification code: 391045",
			FromName:    "Cloudflare",
			FromAddress: "no-reply@notify.cloudflare.com",
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-5 * time.Minute),
			Snippet:     "Your Cloudflare one-time verification code is 391045 (valid for 10 minutes).",
			TextBody:    "Cloudflare Security\n\nYour verification code is: 391045\nThis code expires in 10 minutes.\n\nVerify link: https://dash.cloudflare.com/login-verify?token=demo391045",
			OTPCode:     "391045",
			VerifyURL:   "https://dash.cloudflare.com/login-verify?token=demo391045",
			OTPTTLSec:   600,
			OTPPlatform: "Cloudflare",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     2740,
		},
	)

	// 5. 订阅与开发通知（含内联 CID 图片 HTML 邮件与第二账号账单 PDF）
	var linearAtts []Attachment
	if assets.badgePath != "" {
		linearAtts = append(linearAtts, Attachment{
			PartID:      "1.2",
			Filename:    "linear-badge.png",
			ContentType: "image/png",
			ContentID:   "linear-badge@demo",
			IsInline:    true,
			Size:        assets.badgeSize,
			LocalPath:   assets.badgePath,
		})
	}
	list = append(list,
		MessageInsert{
			AccountID:      workAcc.ID,
			Mailbox:        "INBOX",
			UID:            900110,
			MessageID:      "demo-linear-digest@linear.app",
			Subject:        "Linear Sprint Weekly Digest · 视觉质感周报",
			FromName:       "Linear",
			FromAddress:    "notifications@linear.app",
			ToAddress:      workAcc.Email,
			ReceivedAt:     now.Add(-4 * time.Hour),
			Snippet:        "本周已完成 14 项界面细节打磨与缩略图预览修复，点击查看进度摘要。",
			TextBody:       "Linear Sprint Weekly Digest\n\n- 已完成：撰写窗内联截图缩略图与灯箱预览\n- 已完成：TeleMail 人物/通知分流与快捷回复栏\n- 进行中：多工作树隔离预览一键模板化",
			HTMLBody:       `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;line-height:1.6;"><img src="cid:linear-badge@demo" alt="Linear" style="height:28px;border-radius:6px;margin-bottom:12px;"/><h3 style="margin:0 0 8px;">Sprint Weekly Digest</h3><ul><li>已完成：撰写窗内联截图缩略图与灯箱预览</li><li>已完成：TeleMail 人物/通知分流与快捷回复栏</li><li>进行中：隔离预览默认示例模板初始化</li></ul></div>`,
			Direction:      "inbound",
			IsRead:         true,
			HasAttachments: false,
			RawSize:        4280,
			Attachments:    linearAtts,
		},
		MessageInsert{
			AccountID:   alertAcc.ID,
			Mailbox:     "INBOX",
			UID:         900111,
			MessageID:   "demo-apple-build@email.apple.com",
			Subject:     "App Store Connect 构建版本处理完成 (v1.3.2)",
			FromName:    "Apple Developer",
			FromAddress: "no_reply@email.apple.com",
			ToAddress:   alertAcc.Email,
			ReceivedAt:  now.Add(-20 * time.Hour),
			Snippet:     "MailLite (macOS) v1.3.2 Build 42 已完成公证校验，可供 TestFlight 分发测试。",
			TextBody:    "亲爱的开发者：\n\n您上传的 MailLite (macOS) v1.3.2 (Build 42) 已完成处理，现在可以在 App Store Connect 中提交 TestFlight 测试。",
			HTMLBody:    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;line-height:1.6;"><h3 style="margin:0 0 8px;">App Store Connect 构建通知</h3><p><strong>MailLite (macOS)</strong> 版本 <code>v1.3.2 (42)</code> 已通过处理。</p><p style="color:#64748b;">账号：dev.alert@icloud.com</p></div>`,
			Direction:   "inbound",
			IsRead:      true,
			IsStarred:   true,
			RawSize:     3560,
		},
	)

	var stripeAtts []Attachment
	if assets.invoicePath != "" {
		stripeAtts = append(stripeAtts, Attachment{
			PartID:      "2",
			Filename:    "invoice-fg-2026.pdf",
			ContentType: "application/pdf",
			Size:        assets.invoiceSize,
			LocalPath:   assets.invoicePath,
		})
	}
	list = append(list,
		MessageInsert{
			AccountID:      alertAcc.ID,
			Mailbox:        "INBOX",
			UID:            900112,
			MessageID:      "demo-stripe-invoice@stripe.com",
			Subject:        "Your invoice from Figma (#FG-2026-0891)",
			FromName:       "Stripe",
			FromAddress:    "receipts@stripe.com",
			ToAddress:      alertAcc.Email,
			ReceivedAt:     now.Add(-36 * time.Hour),
			Snippet:        "Receipt for $60.00 USD paid to Figma Organization. PDF invoice attached.",
			TextBody:       "Receipt from Figma\n\nInvoice: #FG-2026-0891\nAmount paid: $60.00 USD\nThe PDF receipt is attached for your records.",
			HTMLBody:       `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;line-height:1.6;"><h3 style="margin:0 0 8px;">Receipt from Figma</h3><p>Amount paid: <strong>$60.00 USD</strong></p><p>Invoice number: <code>#FG-2026-0891</code></p></div>`,
			Direction:      "inbound",
			IsRead:         true,
			HasAttachments: len(stripeAtts) > 0,
			RawSize:        5120,
			Attachments:    stripeAtts,
		},
	)

	// 6. 垃圾邮件隔离与跨箱验证码兜底样本
	list = append(list,
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "Spam",
			UID:         900113,
			MessageID:   "demo-spam-promo@deals-newsletter.example",
			Subject:     "限时特惠：云服务器 1 折年度大促活动",
			FromName:    "Cloud Deals",
			FromAddress: "promo@deals-newsletter.example",
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-6 * time.Hour),
			Snippet:     "垃圾箱隔离示例邮件：主收件箱默认隐藏垃圾邮件，可在左侧「垃圾邮件」视图查看或恢复。",
			TextBody:    "这是一封归类在 Spam 垃圾箱中的示例推广邮件，用于演示 MailLite 主收件箱隔离能力。",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     1420,
		},
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "Spam",
			UID:         900114,
			MessageID:   "demo-spam-otp@discord-alert.example",
			Subject:     "[Discord] New login verification code 557190",
			FromName:    "Discord",
			FromAddress: "security@discord-alert.example",
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-3 * time.Minute),
			Snippet:     "跨箱接码兜底示例：即使邮件被邮局误判进 Spam，验证码 557190 仍会自动出现在「验证码」视图中。",
			TextBody:    "Discord login code: 557190 (valid for 10 minutes).\n\n即使该邮件位于 Spam 文件夹，MailLite 验证码箱依然会跨箱兜底提取，防止漏码。",
			OTPCode:     "557190",
			OTPTTLSec:   600,
			OTPPlatform: "Discord",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     1750,
		},
	)

	// 7. 行动中心示例：稍后处理挂起邮件与 ICS 会议邀请（含腾讯会议/Zoom 链接）
	list = append(list,
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900115,
			MessageID:   "demo-snoozed-followup@studio-nord.io",
			Subject:     "设计稿第二轮走查意见（稍后处理示例）",
			FromName:    "Linnea Chen",
			FromAddress: "linnea.chen@studio-nord.io",
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-75 * time.Minute),
			Snippet:     "已整理第二轮走查的 6 条界面细节，明天上午一起过一遍。",
			TextBody:    "你好，\n\n已整理第二轮走查的 6 条界面细节，明天上午一起过一遍；这条邮件已加入「稍后处理」，到点会自动回到主收件箱并标记未读。\n\nLinnea",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     1820,
		},
	)
	meetingStart := now.Add(26 * time.Hour).Truncate(time.Hour)
	meetingEnd := meetingStart.Add(45 * time.Minute)
	meetingRawICS := fmt.Sprintf("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//MailLite//Demo//CN\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:demo-meeting-review-2026@maillite.local\r\nSEQUENCE:0\r\nDTSTART:%s\r\nDTEND:%s\r\nSUMMARY:MailLite v1.4 行动中心评审\r\nDESCRIPTION:评审稍后处理、待办与日程体验。\\n腾讯会议：https://meeting.tencent.com/dm/demo-maillite-review\\n备用 Zoom：https://zoom.us/j/8800112233\r\nLOCATION:腾讯会议\r\nORGANIZER;CN=Linnea Chen:mailto:linnea.chen@studio-nord.io\r\nATTENDEE;CN=Linnea Chen;PARTSTAT=ACCEPTED:mailto:linnea.chen@studio-nord.io\r\nATTENDEE;CN=我;PARTSTAT=NEEDS-ACTION:mailto:%s\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
		meetingStart.UTC().Format("20060102T150405Z"), meetingEnd.UTC().Format("20060102T150405Z"), workAcc.Email)
	list = append(list,
		MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         900116,
			MessageID:   "demo-meeting-review@studio-nord.io",
			Subject:     "会议邀请：MailLite v1.4 行动中心评审",
			FromName:    "Linnea Chen",
			FromAddress: "linnea.chen@studio-nord.io",
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-30 * time.Minute),
			Snippet:     "邀请您参加 MailLite v1.4 行动中心评审，腾讯会议链接见日程详情。",
			TextBody:    "您好，\n\n诚邀您参加 MailLite v1.4 行动中心评审。\n时间：" + meetingStart.UTC().Format(time.RFC3339) + "\n腾讯会议：https://meeting.tencent.com/dm/demo-maillite-review\n\n日程邀请（.ics）见附件说明。",
			Direction:   "inbound",
			IsRead:      false,
			RawSize:     2048,
			CalendarEvents: []CalendarEventInput{
				{
					ICSUID:         "demo-meeting-review-2026@maillite.local",
					Sequence:       0,
					Method:         "REQUEST",
					Title:          "MailLite v1.4 行动中心评审",
					Description:    "评审稍后处理、待办与日程体验。\n腾讯会议：https://meeting.tencent.com/dm/demo-maillite-review\n备用 Zoom：https://zoom.us/j/8800112233",
					StartAt:        meetingStart.Unix(),
					EndAt:          meetingEnd.Unix(),
					Timezone:       "UTC",
					Location:       "腾讯会议",
					MeetingURL:     "https://meeting.tencent.com/dm/demo-maillite-review",
					MeetingVendor:  "tencent_meeting",
					OrganizerName:  "Linnea Chen",
					OrganizerEmail: "linnea.chen@studio-nord.io",
					Attendees: []CalendarAttendee{
						{Name: "Linnea Chen", Email: "linnea.chen@studio-nord.io", Status: "accepted", Role: "REQ-PARTICIPANT"},
						{Name: "我", Email: workAcc.Email, Status: "needs-action", Role: "REQ-PARTICIPANT"},
					},
					RSVPStatus: "none",
					Source:     "ics",
					RawICS:     meetingRawICS,
				},
			},
		},
	)

	return list
}

// ensureDemoActions 幂等预置行动中心示例：待办、稍后处理挂起邮件。示例会议日程随邀请邮件写入。
func (s *Store) ensureDemoActions(workAcc *Account, now time.Time) error {
	if workAcc == nil {
		return nil
	}
	var demoTaskCount int
	if err := s.readDB.QueryRow(`SELECT COUNT(*) FROM tasks WHERE source = 'demo'`).Scan(&demoTaskCount); err != nil {
		return err
	}
	if demoTaskCount == 0 {
		var msgID int64
		if err := s.readDB.QueryRow(`SELECT id FROM messages WHERE account_id = ? AND message_id = ? AND is_deleted = 0`, workAcc.ID, "demo-marcus-2@acme-infra.dev").Scan(&msgID); err == nil && msgID > 0 {
			if _, err := s.CreateTask(TaskInput{
				MessageID: msgID,
				Title:     "回复 Marcus 确认暗色模式对比度与快捷键清单",
				Notes:     "结合示例邮件中的修改清单验证后回复",
				Priority:  2,
				DueAt:     now.Add(2 * time.Hour).Unix(),
				RemindAt:  now.Add(90 * time.Minute).Unix(),
				Source:    "demo",
			}); err != nil {
				return err
			}
		}
		if _, err := s.CreateTask(TaskInput{
			AccountID: workAcc.ID,
			Title:     "整理本周示例邮件并检查日历订阅",
			Notes:     "查看行动中心待办、稍后处理与会议日程",
			Priority:  1,
			DueAt:     now.Add(24 * time.Hour).Unix(),
			Source:    "demo",
		}); err != nil {
			return err
		}
	}

	var snoozeID, snoozeUntil, snoozedBackAt int64
	if err := s.readDB.QueryRow(`
		SELECT id, COALESCE(snoozed_until, 0), COALESCE(snoozed_back_at, 0)
		FROM messages
		WHERE account_id = ? AND message_id = ? AND is_deleted = 0
	`, workAcc.ID, "demo-snoozed-followup@studio-nord.io").Scan(&snoozeID, &snoozeUntil, &snoozedBackAt); err == nil && snoozeID > 0 {
		if snoozeUntil == 0 && snoozedBackAt == 0 {
			if _, err := s.SetMessageSnooze(snoozeID, now.Add(3*time.Hour).Unix(), "明早跟进设计稿反馈"); err != nil {
				return err
			}
		}
	}
	return nil
}

func buildStressDemoMessages(
	workAcc *Account,
	alertAcc *Account,
	now time.Time,
	stressSenders int,
	stressRichMsgs int,
) []MessageInsert {
	if stressSenders <= 0 && stressRichMsgs <= 0 {
		return nil
	}
	var list []MessageInsert

	// 1. 生成生产级 200+ 拟真发件人（含人物、品牌通知、多邮箱混排、未读角标与验证码摘要）
	brands := []struct {
		name   string
		domain string
	}{
		{"Cloudflare Billing", "billing.cloudflare.com"},
		{"GitHub Actions", "notifications.github.com"},
		{"Vercel Deploy", "deploy.vercel.com"},
		{"Figma Team", "team.figma.com"},
		{"Supabase Alerts", "alerts.supabase.io"},
		{"OpenAI Platform", "platform.openai.com"},
		{"Apple Receipt", "receipts.apple.com"},
		{"Stripe Payouts", "payouts.stripe.com"},
		{"AWS Billing", "aws.amazon.com"},
		{"Notion Updates", "mail.notion.so"},
		{"Linear Issues", "issues.linear.app"},
		{"Tailscale Ops", "ops.tailscale.com"},
	}
	for i := 1; i <= stressSenders; i++ {
		b := brands[(i-1)%len(brands)]
		acc := workAcc
		if i%3 == 0 {
			acc = alertAcc
		}
		senderAddr := fmt.Sprintf("stress-%03d@%s", i, b.domain)
		senderName := fmt.Sprintf("%s #%03d", b.name, i)
		subj := fmt.Sprintf("[Prod-Gate #%03d] 月度运行报告与系统变更摘要 · 节点 %d", i, i%16+1)
		body := fmt.Sprintf("这是一条用于复刻生产级大列表渲染与侧栏开合压测的隔离示例邮件 (#%03d)。\n涵盖真实标题长度、未读计数与多邮箱归属标签。", i)
		list = append(list, MessageInsert{
			AccountID:   acc.ID,
			Mailbox:     "INBOX",
			UID:         demoStressSenderUIDBase + uint32(i),
			MessageID:   fmt.Sprintf("demo-stress-sender-%03d@maillite.local", i),
			Subject:     subj,
			FromName:    senderName,
			FromAddress: senderAddr,
			ToAddress:   acc.Email,
			ReceivedAt:  now.Add(-time.Duration(40+i*11) * time.Minute),
			Snippet:     body,
			TextBody:    body,
			Direction:   "inbound",
			IsRead:      i%4 != 0,
			IsStarred:   i%17 == 0,
			RawSize:     2048,
		})
	}

	// 2. 生成含多封复杂多栏富文本 HTML 表格的真实重型长对话（锚定在主列表高位，压测打开长对话时收合左栏）
	const richAddr = "digest@rich-stress.maillite.local"
	const richName = "Rich HTML Stress Digest"
	for j := 1; j <= stressRichMsgs; j++ {
		subj := fmt.Sprintf("Weekly Architecture & Billing Digest · Issue #%02d", j)
		text := fmt.Sprintf("第 %02d 期重型富文本压测邮件：包含多栏表格、指标卡片、长段正文与操作按钮，用于模拟真实生产长对话的布局重排压力。", j)
		html := fmt.Sprintf(`<!doctype html><html><body style="margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f8fafc;color:#0f172a;">
<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
  <tr><td style="padding:18px 20px;background:#0f172a;color:#ffffff;font-size:16px;font-weight:700;">%s</td></tr>
  <tr><td style="padding:16px 20px;">
    <p style="margin:0 0 12px;line-height:1.6;font-size:13.5px;">%s</p>
    <table width="100%%" cellpadding="8" cellspacing="0" style="border-collapse:collapse;font-size:12.5px;border:1px solid #e2e8f0;">
      <tr style="background:#f1f5f9;"><th align="left">服务节点</th><th align="right">P50 延迟</th><th align="right">吞吐量</th><th align="right">状态</th></tr>
      <tr><td style="border-top:1px solid #e2e8f0;">Edge-AP-%02d</td><td align="right" style="border-top:1px solid #e2e8f0;">1.2 ms</td><td align="right" style="border-top:1px solid #e2e8f0;">14,280 rps</td><td align="right" style="border-top:1px solid #e2e8f0;color:#059669;">Healthy</td></tr>
      <tr><td style="border-top:1px solid #e2e8f0;">Worker-US-%02d</td><td align="right" style="border-top:1px solid #e2e8f0;">2.4 ms</td><td align="right" style="border-top:1px solid #e2e8f0;">9,840 rps</td><td align="right" style="border-top:1px solid #e2e8f0;color:#0284c7;">Active</td></tr>
    </table>
    <p style="margin:12px 0 0;color:#64748b;font-size:12px;line-height:1.55;">长段落折行压力测试：左侧栏自由调宽或收起至窄轨时，右侧富文本对话流必须保持 120Hz 流畅且不出现视口跳动或排版阻塞。</p>
  </td></tr>
</table></body></html>`, subj, text, j, j+10)

		list = append(list, MessageInsert{
			AccountID:   workAcc.ID,
			Mailbox:     "INBOX",
			UID:         demoStressRichMsgUIDBase + uint32(j),
			MessageID:   fmt.Sprintf("demo-stress-rich-%03d@maillite.local", j),
			Subject:     subj,
			FromName:    richName,
			FromAddress: richAddr,
			ToAddress:   workAcc.Email,
			ReceivedAt:  now.Add(-time.Duration(stressRichMsgs-j+1) * 9 * time.Minute),
			Snippet:     text,
			TextBody:    text,
			HTMLBody:    html,
			Direction:   "inbound",
			IsRead:      j < stressRichMsgs-1,
			RawSize:     int64(len(html) + 512),
		})
	}
	return list
}
