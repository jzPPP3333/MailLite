package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"mailbox-hub/internal/crypto"
)

const (
	BackupConflictSkip      = "skip"
	BackupConflictOverwrite = "overwrite"
)

// BackupOAuthPayload 保存加密备份包内的账号 OAuth2 刷新令牌与客户端配置
type BackupOAuthPayload struct {
	Provider     string `json:"provider,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	ClientSecret string `json:"client_secret,omitempty"`
	Tenant       string `json:"tenant,omitempty"`
	RefreshToken string `json:"refresh_token,omitempty"`
	Scope        string `json:"scope,omitempty"`
}

// BackupAccountEntry 保存加密备份包内的单个邮箱完整配置与凭证
type BackupAccountEntry struct {
	Email               string                `json:"email"`
	DisplayName         string                `json:"display_name,omitempty"`
	Provider            string                `json:"provider"`
	IMAPHost            string                `json:"imap_host"`
	IMAPPort            int                   `json:"imap_port"`
	SMTPHost            string                `json:"smtp_host,omitempty"`
	SMTPPort            int                   `json:"smtp_port,omitempty"`
	SMTPUsername        string                `json:"smtp_username,omitempty"`
	SMTPPassword        string                `json:"smtp_password,omitempty"`
	Identities          []BackupIdentityEntry `json:"identities,omitempty"`
	AuthType            string                `json:"auth_type"`
	Password            string                `json:"password,omitempty"`
	OAuth               *BackupOAuthPayload   `json:"oauth,omitempty"`
	ProxyMode           string                `json:"proxy_mode"`
	CustomProxy         string                `json:"custom_proxy,omitempty"`
	InitialFetchLimit   int                   `json:"initial_fetch_limit"`
	SortOrder           int                   `json:"sort_order"`
	Enabled             bool                  `json:"enabled"`
	PreferredTransport  string                `json:"preferred_transport,omitempty"`
	SyncDaysLimit       int                   `json:"sync_days_limit,omitempty"`
	ExcludeFromUnified  bool                  `json:"exclude_from_unified,omitempty"`
	PauseBackgroundPoll bool                  `json:"pause_background_poll,omitempty"`
	GroupName           string                `json:"group_name,omitempty"`
	AccentColor         string                `json:"accent_color,omitempty"`
	CatchallDomain      string                `json:"catchall_domain,omitempty"`
	DefaultSignature    string                `json:"default_signature,omitempty"`
}

// BackupIdentityEntry 保存加密备份包内的账号发件别名身份
type BackupIdentityEntry struct {
	Email       string `json:"email"`
	DisplayName string `json:"display_name,omitempty"`
	ReplyTo     string `json:"reply_to,omitempty"`
	Signature   string `json:"signature,omitempty"`
	IsDefault   bool   `json:"is_default,omitempty"`
	SortOrder   int    `json:"sort_order,omitempty"`
}

// BackupTGFolderEntry 保存加密备份包内的 /tg 自定义会话分组（以邮箱地址跨实例映射）
type BackupTGFolderEntry struct {
	Name          string   `json:"name"`
	Icon          string   `json:"icon"`
	Color         string   `json:"color"`
	SortOrder     int      `json:"sort_order"`
	AccountEmails []string `json:"account_emails,omitempty"`
	SenderKeys    []string `json:"sender_keys,omitempty"`
	Patterns      []string `json:"patterns,omitempty"`
}

// BackupPayload 为加密前/解密后的完整备份载荷。
//
// Zero-Trust 防覆盖守卫：备份包仅允许承载邮箱账号与 /tg 分组。
// 即使外部导入的 .mlbak 解密 JSON 恶意夹带 settings / custom_update_sources / auto_update /
// access_pin / totp_secret 等敏感系统配置字段，这些字段也只会被显式解码到下方 Ignored* 隔离槽并丢弃，
// 导入流程绝不调用 SaveSettings，任何后续改动都不得将备份文件用于篡改更新镜像源、门锁口令或 2FA 密钥。
type BackupPayload struct {
	AppVersion string                `json:"app_version,omitempty"`
	ExportedAt string                `json:"exported_at"`
	Accounts   []BackupAccountEntry  `json:"accounts"`
	TGFolders  []BackupTGFolderEntry `json:"tg_folders,omitempty"`

	// 以下为显式隔离槽：只用于承接并丢弃恶意/历史备份包中的敏感系统字段，严禁写入 settings 表。
	IgnoredSettings            json.RawMessage `json:"settings,omitempty"`
	IgnoredCustomUpdateSources json.RawMessage `json:"custom_update_sources,omitempty"`
	IgnoredAutoUpdate          json.RawMessage `json:"auto_update,omitempty"`
	IgnoredAccessPIN           json.RawMessage `json:"access_pin,omitempty"`
	IgnoredTOTPSecret          json.RawMessage `json:"totp_secret,omitempty"`
}

// BackupExportSummary 描述一次加密备份导出的统计摘要
type BackupExportSummary struct {
	AccountCount int    `json:"account_count"`
	FolderCount  int    `json:"folder_count"`
	ExportedAt   string `json:"exported_at"`
}

// BackupImportOptions 控制加密备份包的冲突处理、/tg 分组还原与预览模式
type BackupImportOptions struct {
	ConflictMode     string
	IncludeTGFolders bool
	DryRun           bool
	KDFIterOverride  int // 仅用于内部测试可选覆盖导出迭代数，导入时以信封自身为准
}

// BackupImportFailure 记录单条邮箱导入失败原因
type BackupImportFailure struct {
	Email string `json:"email"`
	Error string `json:"error"`
}

// BackupImportAccountPreview 用于 dry_run 预览展示每个待导入邮箱及是否与存量重名
type BackupImportAccountPreview struct {
	Email       string `json:"email"`
	DisplayName string `json:"display_name,omitempty"`
	Provider    string `json:"provider"`
	AuthType    string `json:"auth_type"`
	ProxyMode   string `json:"proxy_mode"`
	Conflict    bool   `json:"conflict"`
	Action      string `json:"action"` // create | skip | overwrite
}

// BackupImportResult 汇总备份导入或 dry_run 预览结果
type BackupImportResult struct {
	DryRun            bool                         `json:"dry_run"`
	AppVersion        string                       `json:"app_version,omitempty"`
	ExportedAt        string                       `json:"exported_at,omitempty"`
	TotalAccounts     int                          `json:"total_accounts"`
	TotalFolders      int                          `json:"total_folders"`
	ConflictCount     int                          `json:"conflict_count"`
	CreatedCount      int                          `json:"created_count"`
	UpdatedCount      int                          `json:"updated_count"`
	SkippedCount      int                          `json:"skipped_count"`
	FailedCount       int                          `json:"failed_count"`
	FoldersCreated    int                          `json:"folders_created"`
	FoldersMerged     int                          `json:"folders_merged"`
	CreatedEmails     []string                     `json:"created_emails,omitempty"`
	UpdatedEmails     []string                     `json:"updated_emails,omitempty"`
	SkippedEmails     []string                     `json:"skipped_emails,omitempty"`
	Failed            []BackupImportFailure        `json:"failed,omitempty"`
	PreviewAccounts   []BackupImportAccountPreview `json:"preview_accounts,omitempty"`
	TouchedAccountIDs []int64                      `json:"-"`
}

// NormalizeBackupConflictMode 校验并规范化同名邮箱冲突策略（默认 skip）
func NormalizeBackupConflictMode(raw string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	switch mode {
	case "", BackupConflictSkip:
		return BackupConflictSkip, nil
	case BackupConflictOverwrite:
		return BackupConflictOverwrite, nil
	default:
		return "", fmt.Errorf("不支持的同名邮箱处理策略 %q（仅支持 skip 或 overwrite）", raw)
	}
}

// ExportEncryptedBackup 导出全部（或指定 ID 集合）邮箱配置、凭据、独立代理与 /tg 分组并加密为 .mlbak 信封
func (s *Store) ExportEncryptedBackup(passphrase, appVersion string, filterAccountIDs []int64) ([]byte, BackupExportSummary, error) {
	return s.exportEncryptedBackupWithIter(passphrase, appVersion, filterAccountIDs, crypto.DefaultBackupKDFIter)
}

func (s *Store) exportEncryptedBackupWithIter(passphrase, appVersion string, filterAccountIDs []int64, kdfIter int) ([]byte, BackupExportSummary, error) {
	var summary BackupExportSummary
	allAccounts, err := s.ListAccounts()
	if err != nil {
		return nil, summary, fmt.Errorf("读取邮箱账号列表失败: %w", err)
	}

	filterSet := make(map[int64]bool, len(filterAccountIDs))
	for _, id := range filterAccountIDs {
		if id > 0 {
			filterSet[id] = true
		}
	}

	idToEmail := make(map[int64]string, len(allAccounts))
	selectedAccounts := make([]Account, 0, len(allAccounts))
	for _, acc := range allAccounts {
		emailNorm := strings.ToLower(strings.TrimSpace(acc.Email))
		if acc.ID > 0 && emailNorm != "" {
			idToEmail[acc.ID] = emailNorm
		}
		if len(filterSet) > 0 && !filterSet[acc.ID] {
			continue
		}
		selectedAccounts = append(selectedAccounts, acc)
	}

	if len(selectedAccounts) == 0 {
		return nil, summary, errors.New("当前没有可导出的邮箱账号")
	}

	selectedEmailSet := make(map[string]bool, len(selectedAccounts))
	entries := make([]BackupAccountEntry, 0, len(selectedAccounts))
	for i := range selectedAccounts {
		acc := &selectedAccounts[i]
		// 重新从主表读取最新持久化密文，防止遗漏后台刚轮换的 OAuth2 Refresh Token
		latestAcc, gErr := s.GetAccount(acc.ID)
		if gErr == nil && latestAcc != nil {
			acc = latestAcc
		}
		emailNorm := strings.ToLower(strings.TrimSpace(acc.Email))
		selectedEmailSet[emailNorm] = true

		authType, aErr := NormalizeAuthType(acc.AuthType)
		if aErr != nil {
			authType = AuthTypePassword
		}

		plainPwd := ""
		if strings.TrimSpace(acc.EncryptedPassword) != "" {
			pwd, dErr := s.DecryptAccountPassword(acc)
			if dErr != nil {
				if authType == AuthTypePassword {
					return nil, summary, fmt.Errorf("解密邮箱 %s 的密码/授权码失败: %w", acc.Email, dErr)
				}
			} else {
				plainPwd = pwd
			}
		}

		plainSMTPPwd := ""
		if strings.TrimSpace(acc.EncryptedSMTPPassword) != "" {
			spwd, dErr := s.DecryptAccountSMTPPassword(acc)
			if dErr != nil {
				// 独立 SMTP 密码解密失败必须显式报错，否则备份会静默缺失该凭据导致恢复后无法用外部 SMTP 发信
				return nil, summary, fmt.Errorf("解密邮箱 %s 的独立 SMTP 密码失败: %w", acc.Email, dErr)
			}
			plainSMTPPwd = spwd
		}

		var oauthPayload *BackupOAuthPayload
		if strings.TrimSpace(acc.EncryptedOAuth) != "" {
			cred, dErr := s.DecryptAccountOAuth(acc)
			if dErr != nil {
				if authType == AuthTypeOAuth2 {
					return nil, summary, fmt.Errorf("解密邮箱 %s 的 OAuth2 令牌失败: %w", acc.Email, dErr)
				}
			} else if cred != nil && strings.TrimSpace(cred.RefreshToken) != "" {
				oauthPayload = &BackupOAuthPayload{
					Provider:     cred.Provider,
					ClientID:     cred.ClientID,
					ClientSecret: cred.ClientSecret,
					Tenant:       cred.Tenant,
					RefreshToken: cred.RefreshToken,
					Scope:        cred.Scope,
				}
			}
		}

		identityEntries := make([]BackupIdentityEntry, 0, len(acc.Identities))
		for _, it := range acc.Identities {
			identityEntries = append(identityEntries, BackupIdentityEntry{
				Email:       it.Email,
				DisplayName: it.DisplayName,
				ReplyTo:     it.ReplyTo,
				Signature:   it.Signature,
				IsDefault:   it.IsDefault,
				SortOrder:   it.SortOrder,
			})
		}
		entries = append(entries, BackupAccountEntry{
			Email:               emailNorm,
			DisplayName:         strings.TrimSpace(acc.DisplayName),
			Provider:            strings.ToLower(strings.TrimSpace(acc.Provider)),
			IMAPHost:            strings.TrimSpace(acc.IMAPHost),
			IMAPPort:            acc.IMAPPort,
			SMTPHost:            strings.TrimSpace(acc.SMTPHost),
			SMTPPort:            acc.SMTPPort,
			SMTPUsername:        strings.TrimSpace(acc.SMTPUsername),
			SMTPPassword:        plainSMTPPwd,
			Identities:          identityEntries,
			AuthType:            authType,
			Password:            plainPwd,
			OAuth:               oauthPayload,
			ProxyMode:           strings.ToLower(strings.TrimSpace(acc.ProxyMode)),
			CustomProxy:         strings.TrimSpace(acc.CustomProxy),
			InitialFetchLimit:   acc.InitialFetchLimit,
			SortOrder:           i + 1,
			Enabled:             acc.Enabled,
			PreferredTransport:  acc.PreferredTransport,
			SyncDaysLimit:       acc.SyncDaysLimit,
			ExcludeFromUnified:  acc.ExcludeFromUnified,
			PauseBackgroundPoll: acc.PauseBackgroundPoll,
			GroupName:           acc.GroupName,
			AccentColor:         acc.AccentColor,
			CatchallDomain:      acc.CatchallDomain,
			DefaultSignature:    acc.DefaultSignature,
		})
	}

	folderSnaps, _, fErr := s.loadOrderedFolderRuleSnapshots()
	if fErr != nil {
		return nil, summary, fmt.Errorf("读取 /tg 分组配置失败: %w", fErr)
	}
	folderEntries := make([]BackupTGFolderEntry, 0, len(folderSnaps))
	for idx, snap := range folderSnaps {
		f := snap.folder
		accEmails := make([]string, 0, len(f.AccountIDs))
		seenEmail := make(map[string]bool, len(f.AccountIDs))
		for _, aid := range f.AccountIDs {
			em := idToEmail[aid]
			if em == "" || seenEmail[em] {
				continue
			}
			if len(filterSet) > 0 && !selectedEmailSet[em] {
				continue
			}
			seenEmail[em] = true
			accEmails = append(accEmails, em)
		}
		// 若是部分勾选导出，且该分组仅绑定了其它未被勾选的整箱邮箱、无任何通用发件人/通配规则与选中邮箱，则跳过无关空壳分组
		if len(filterSet) > 0 && len(accEmails) == 0 && len(f.AccountIDs) > 0 && len(f.SenderKeys) == 0 && len(f.Patterns) == 0 {
			continue
		}
		folderEntries = append(folderEntries, BackupTGFolderEntry{
			Name:          strings.TrimSpace(f.Name),
			Icon:          strings.TrimSpace(f.Icon),
			Color:         strings.TrimSpace(f.Color),
			SortOrder:     idx + 1,
			AccountEmails: accEmails,
			SenderKeys:    append([]string(nil), f.SenderKeys...),
			Patterns:      append([]string(nil), f.Patterns...),
		})
	}

	nowStr := time.Now().UTC().Format(time.RFC3339)
	payload := BackupPayload{
		AppVersion: strings.TrimSpace(appVersion),
		ExportedAt: nowStr,
		Accounts:   entries,
		TGFolders:  folderEntries,
	}

	plainBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, summary, fmt.Errorf("编码备份数据失败: %w", err)
	}
	defer clear(plainBytes)

	sealed, err := crypto.SealBackupJSONWithIter(plainBytes, passphrase, kdfIter)
	if err != nil {
		return nil, summary, err
	}

	summary = BackupExportSummary{
		AccountCount: len(entries),
		FolderCount:  len(folderEntries),
		ExportedAt:   nowStr,
	}
	return sealed, summary, nil
}

// ExportPlaintextAccounts 构建受控纯文本凭据导出数据，每行固定格式：email----password----refresh_token----client_id
// 复用加密备份同款实时密文解密逻辑，返回拼接后的多行文本与导出账号数
func (s *Store) ExportPlaintextAccounts(filterAccountIDs []int64) (string, int, error) {
	allAccounts, err := s.ListAccounts()
	if err != nil {
		return "", 0, fmt.Errorf("读取邮箱账号列表失败: %w", err)
	}
	filterSet := make(map[int64]bool, len(filterAccountIDs))
	for _, id := range filterAccountIDs {
		if id > 0 {
			filterSet[id] = true
		}
	}
	// 显式传入筛选列表但全部是非法 ID（<=0）时失败关闭，严禁退化成“导出全部账号明文凭据”
	if len(filterAccountIDs) > 0 && len(filterSet) == 0 {
		return "", 0, errors.New("账号筛选参数无效：未包含任何有效的账号 ID")
	}
	selectedAccounts := make([]Account, 0, len(allAccounts))
	for _, acc := range allAccounts {
		if len(filterSet) > 0 && !filterSet[acc.ID] {
			continue
		}
		selectedAccounts = append(selectedAccounts, acc)
	}
	if len(selectedAccounts) == 0 {
		return "", 0, errors.New("当前没有可导出的邮箱账号")
	}

	// 固定四段格式 email----password----refresh_token----client_id 无法转义字段内分隔符与换行：
	// 遇到会破坏格式或静默篡改凭据的字符时明确失败，不生成语义损坏的导出文件。
	sanitize := func(field, v string) (string, error) {
		if strings.ContainsAny(v, "\r\n") || strings.Contains(v, "----") {
			return "", fmt.Errorf("账号凭据字段 %s 包含换行或 ---- 分隔符，无法无损写入固定四段明文格式", field)
		}
		return v, nil
	}
	lines := make([]string, 0, len(selectedAccounts))
	for i := range selectedAccounts {
		acc := &selectedAccounts[i]
		// 重新从主表读取最新持久化密文，防止遗漏后台刚轮换的 OAuth2 Refresh Token
		latestAcc, gErr := s.GetAccount(acc.ID)
		if gErr == nil && latestAcc != nil {
			acc = latestAcc
		}
		emailNorm := strings.ToLower(strings.TrimSpace(acc.Email))
		authType, aErr := NormalizeAuthType(acc.AuthType)
		if aErr != nil {
			authType = AuthTypePassword
		}

		plainPwd := ""
		if strings.TrimSpace(acc.EncryptedPassword) != "" {
			pwd, dErr := s.DecryptAccountPassword(acc)
			if dErr != nil {
				if authType == AuthTypePassword {
					return "", 0, fmt.Errorf("解密邮箱 %s 的密码/授权码失败: %w", acc.Email, dErr)
				}
			} else {
				plainPwd = pwd
			}
		}

		refreshToken := ""
		clientID := ""
		if strings.TrimSpace(acc.EncryptedOAuth) != "" {
			cred, dErr := s.DecryptAccountOAuth(acc)
			if dErr != nil {
				if authType == AuthTypeOAuth2 {
					return "", 0, fmt.Errorf("解密邮箱 %s 的 OAuth2 令牌失败: %w", acc.Email, dErr)
				}
			} else if cred != nil {
				refreshToken = cred.RefreshToken
				clientID = cred.ClientID
			}
		}

		emailField, sErr := sanitize("email", emailNorm)
		if sErr != nil {
			return "", 0, sErr
		}
		pwdField, sErr := sanitize("password", plainPwd)
		if sErr != nil {
			return "", 0, fmt.Errorf("邮箱 %s: %w", acc.Email, sErr)
		}
		refreshField, sErr := sanitize("refresh_token", refreshToken)
		if sErr != nil {
			return "", 0, fmt.Errorf("邮箱 %s: %w", acc.Email, sErr)
		}
		clientField, sErr := sanitize("client_id", clientID)
		if sErr != nil {
			return "", 0, fmt.Errorf("邮箱 %s: %w", acc.Email, sErr)
		}
		lines = append(lines, emailField+"----"+pwdField+"----"+refreshField+"----"+clientField)
	}
	return strings.Join(lines, "\n"), len(lines), nil
}

// ImportEncryptedBackup 解密备份包并按指定冲突策略（跳过同名 skip / 覆盖更新 overwrite）导入邮箱与 /tg 分组
func (s *Store) ImportEncryptedBackup(envelopeBytes []byte, passphrase string, opts BackupImportOptions) (*BackupImportResult, error) {
	conflictMode, err := NormalizeBackupConflictMode(opts.ConflictMode)
	if err != nil {
		return nil, err
	}

	plainBytes, err := crypto.OpenBackupJSON(envelopeBytes, passphrase)
	if err != nil {
		return nil, err
	}
	defer clear(plainBytes)

	var payload BackupPayload
	if err := json.Unmarshal(plainBytes, &payload); err != nil {
		return nil, crypto.ErrInvalidBackupFormat
	}
	// 零信任契约：显式丢弃备份包中可能夹带的敏感系统配置，导入只处理 accounts 与 tg_folders。
	payload.IgnoredSettings = nil
	payload.IgnoredCustomUpdateSources = nil
	payload.IgnoredAutoUpdate = nil
	payload.IgnoredAccessPIN = nil
	payload.IgnoredTOTPSecret = nil
	if len(payload.Accounts) == 0 && len(payload.TGFolders) == 0 {
		return nil, errors.New("备份包中未包含任何邮箱账号或分组数据")
	}
	const (
		maxBackupAccounts    = 500
		maxBackupTGFolders   = 200
		maxBackupFolderRules = 2000
	)
	if len(payload.Accounts) > maxBackupAccounts {
		return nil, fmt.Errorf("备份包中账号数量（%d）超过单次导入安全上限（%d）", len(payload.Accounts), maxBackupAccounts)
	}
	if len(payload.TGFolders) > maxBackupTGFolders {
		return nil, fmt.Errorf("备份包中分组数量（%d）超过单次导入安全上限（%d）", len(payload.TGFolders), maxBackupTGFolders)
	}
	for _, f := range payload.TGFolders {
		if len(f.SenderKeys)+len(f.Patterns)+len(f.AccountEmails) > maxBackupFolderRules {
			return nil, fmt.Errorf("分组 %q 的匹配规则数量超过单分组安全上限（%d）", f.Name, maxBackupFolderRules)
		}
	}

	existingList, err := s.ListAccounts()
	if err != nil {
		return nil, fmt.Errorf("查询本地存量邮箱失败: %w", err)
	}
	existingByEmail := make(map[string]Account, len(existingList))
	for _, acc := range existingList {
		em := strings.ToLower(strings.TrimSpace(acc.Email))
		if em != "" {
			existingByEmail[em] = acc
		}
	}

	res := &BackupImportResult{
		DryRun:        opts.DryRun,
		AppVersion:    payload.AppVersion,
		ExportedAt:    payload.ExportedAt,
		TotalAccounts: len(payload.Accounts),
		TotalFolders:  len(payload.TGFolders),
	}

	seenInBackup := make(map[string]bool, len(payload.Accounts))
	for _, entry := range payload.Accounts {
		emailNorm := strings.ToLower(strings.TrimSpace(entry.Email))
		if emailNorm == "" || !strings.Contains(emailNorm, "@") {
			res.FailedCount++
			res.Failed = append(res.Failed, BackupImportFailure{
				Email: entry.Email,
				Error: "无效的邮箱地址",
			})
			continue
		}
		if seenInBackup[emailNorm] {
			continue
		}
		seenInBackup[emailNorm] = true

		existingAcc, isConflict := existingByEmail[emailNorm]
		if isConflict {
			res.ConflictCount++
		}

		authType, aErr := NormalizeAuthType(entry.AuthType)
		if aErr != nil {
			authType = AuthTypePassword
		}

		action := "create"
		if isConflict {
			if conflictMode == BackupConflictSkip {
				action = "skip"
			} else {
				action = "overwrite"
			}
		}

		if opts.DryRun {
			res.PreviewAccounts = append(res.PreviewAccounts, BackupImportAccountPreview{
				Email:       emailNorm,
				DisplayName: strings.TrimSpace(entry.DisplayName),
				Provider:    strings.TrimSpace(entry.Provider),
				AuthType:    authType,
				ProxyMode:   strings.TrimSpace(entry.ProxyMode),
				Conflict:    isConflict,
				Action:      action,
			})
			switch action {
			case "create":
				res.CreatedCount++
			case "skip":
				res.SkippedCount++
			case "overwrite":
				res.UpdatedCount++
			}
			continue
		}

		if isConflict && conflictMode == BackupConflictSkip {
			res.SkippedCount++
			res.SkippedEmails = append(res.SkippedEmails, emailNorm)
			continue
		}

		enabledVal := entry.Enabled
		preferredTransport := entry.PreferredTransport
		syncDaysLimit := entry.SyncDaysLimit
		excludeFromUnified := entry.ExcludeFromUnified
		pauseBackgroundPoll := entry.PauseBackgroundPoll
		groupName := entry.GroupName
		accentColor := entry.AccentColor
		catchallDomain := entry.CatchallDomain
		defaultSignature := entry.DefaultSignature
		in := AccountInput{
			Email:               emailNorm,
			DisplayName:         entry.DisplayName,
			Provider:            entry.Provider,
			IMAPHost:            entry.IMAPHost,
			IMAPPort:            entry.IMAPPort,
			SMTPHost:            entry.SMTPHost,
			SMTPPort:            entry.SMTPPort,
			SMTPUsername:        entry.SMTPUsername,
			SMTPPassword:        entry.SMTPPassword,
			AuthType:            authType,
			Password:            entry.Password,
			ProxyMode:           entry.ProxyMode,
			CustomProxy:         entry.CustomProxy,
			InitialFetchLimit:   entry.InitialFetchLimit,
			Enabled:             &enabledVal,
			PreferredTransport:  &preferredTransport,
			SyncDaysLimit:       &syncDaysLimit,
			ExcludeFromUnified:  &excludeFromUnified,
			PauseBackgroundPoll: &pauseBackgroundPoll,
			GroupName:           &groupName,
			AccentColor:         &accentColor,
			CatchallDomain:      &catchallDomain,
			DefaultSignature:    &defaultSignature,
		}
		if entry.OAuth != nil {
			in.OAuthProvider = entry.OAuth.Provider
			in.OAuthClientID = entry.OAuth.ClientID
			in.OAuthClientSecret = entry.OAuth.ClientSecret
			in.OAuthTenant = entry.OAuth.Tenant
			in.OAuthRefreshToken = entry.OAuth.RefreshToken
			in.OAuthScope = entry.OAuth.Scope
		}

		if !isConflict {
			normalizedIdentities, idErr := normalizeBackupIdentities(entry.Identities)
			if idErr != nil {
				res.FailedCount++
				res.Failed = append(res.Failed, BackupImportFailure{
					Email: emailNorm,
					Error: idErr.Error(),
				})
				continue
			}
			created, cErr := s.CreateAccount(in)
			if cErr != nil {
				res.FailedCount++
				res.Failed = append(res.Failed, BackupImportFailure{
					Email: emailNorm,
					Error: cErr.Error(),
				})
				continue
			}
			if len(normalizedIdentities) > 0 {
				if rErr := s.replaceBackupIdentities(created.ID, normalizedIdentities); rErr != nil {
					// 身份恢复失败时回滚刚创建的账号，避免留下无身份的半导入账号，并把错误完整上报给用户
					_, _ = s.DeleteAccount(created.ID)
					res.FailedCount++
					res.Failed = append(res.Failed, BackupImportFailure{
						Email: emailNorm,
						Error: rErr.Error(),
					})
					continue
				}
			}
			existingByEmail[emailNorm] = *created
			res.CreatedCount++
			res.CreatedEmails = append(res.CreatedEmails, emailNorm)
			res.TouchedAccountIDs = append(res.TouchedAccountIDs, created.ID)
		} else {
			updated, uErr := s.overwriteAccountFromBackup(existingAcc.ID, in, entry)
			if uErr != nil {
				res.FailedCount++
				res.Failed = append(res.Failed, BackupImportFailure{
					Email: emailNorm,
					Error: uErr.Error(),
				})
				continue
			}
			existingByEmail[emailNorm] = *updated
			res.UpdatedCount++
			res.UpdatedEmails = append(res.UpdatedEmails, emailNorm)
			res.TouchedAccountIDs = append(res.TouchedAccountIDs, updated.ID)
		}
	}

	if opts.IncludeTGFolders && len(payload.TGFolders) > 0 {
		createdFolders, mergedFolders, fErr := s.importTGFoldersFromBackup(payload.TGFolders, conflictMode, opts.DryRun)
		if fErr != nil {
			return res, fErr
		}
		res.FoldersCreated = createdFolders
		res.FoldersMerged = mergedFolders
	}

	return res, nil
}

type normalizedBackupIdentity struct {
	Email       string
	DisplayName string
	ReplyTo     string
	Signature   string
	IsDefault   bool
	SortOrder   int
}

// normalizeBackupIdentities 在写入数据库之前完整校验备份包中的发件身份并去重，
// 避免覆盖导入执行到一半才发现非法或重复身份而把原账号的身份清空。
func normalizeBackupIdentities(list []BackupIdentityEntry) ([]normalizedBackupIdentity, error) {
	out := make([]normalizedBackupIdentity, 0, len(list))
	seen := make(map[string]bool, len(list))
	for idx, bi := range list {
		email, err := normalizeIdentityEmail(bi.Email)
		if err != nil {
			return nil, fmt.Errorf("备份包中第 %d 个发件身份无效: %w", idx+1, err)
		}
		if seen[email] {
			return nil, fmt.Errorf("备份包中发件身份 %s 重复", email)
		}
		seen[email] = true
		replyTo, err := normalizeIdentityReplyTo(bi.ReplyTo)
		if err != nil {
			return nil, fmt.Errorf("备份包中发件身份 %s 的 Reply-To 无效: %w", email, err)
		}
		sortOrder := bi.SortOrder
		if sortOrder <= 0 {
			sortOrder = idx + 1
		}
		out = append(out, normalizedBackupIdentity{
			Email:       email,
			DisplayName: strings.TrimSpace(bi.DisplayName),
			ReplyTo:     replyTo,
			Signature:   bi.Signature,
			IsDefault:   bi.IsDefault,
			SortOrder:   sortOrder,
		})
	}
	return out, nil
}

// replaceBackupIdentities 在单个事务内整体替换指定账号的发件身份；任何一步失败都会回滚并保留原有身份。
func (s *Store) replaceBackupIdentities(accountID int64, list []normalizedBackupIdentity) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启发件身份恢复事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM account_identities WHERE account_id = ?`, accountID); err != nil {
		return fmt.Errorf("清理旧发件身份失败: %w", err)
	}
	now := time.Now().UTC()
	for _, bi := range list {
		if bi.IsDefault {
			if _, err := tx.Exec(`UPDATE account_identities SET is_default = 0 WHERE account_id = ?`, accountID); err != nil {
				return fmt.Errorf("重置默认发件身份失败: %w", err)
			}
		}
		if _, err := tx.Exec(`
			INSERT INTO account_identities(account_id, email, display_name, reply_to, signature, is_default, sort_order, created_at)
			VALUES(?, ?, ?, ?, ?, ?, ?, ?)
		`, accountID, bi.Email, bi.DisplayName, bi.ReplyTo, bi.Signature, boolToInt(bi.IsDefault), bi.SortOrder, now); err != nil {
			return fmt.Errorf("恢复发件身份 %s 失败: %w", bi.Email, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交发件身份恢复失败: %w", err)
	}
	return nil
}

// accountRowSnapshot 保存账号行在覆盖导入前的完整列快照，用于任一步骤失败时原子补偿回滚
type accountRowSnapshot struct {
	cols []string
	vals []any
}

// accountIdentitySnapshot 保存发件身份在覆盖导入前的快照
type accountIdentitySnapshot struct {
	email       string
	displayName string
	replyTo     string
	signature   string
	isDefault   int
	sortOrder   int
	createdAt   any
}

func (s *Store) snapshotAccountRow(accountID int64) (*accountRowSnapshot, error) {
	rows, err := s.writeDB.Query(`SELECT * FROM accounts WHERE id = ?`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	if !rows.Next() {
		if rErr := rows.Err(); rErr != nil {
			return nil, rErr
		}
		return nil, sql.ErrNoRows
	}
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	if err := rows.Scan(ptrs...); err != nil {
		return nil, err
	}
	return &accountRowSnapshot{cols: cols, vals: vals}, nil
}

func (s *Store) snapshotAccountIdentities(accountID int64) ([]accountIdentitySnapshot, error) {
	rows, err := s.writeDB.Query(`
		SELECT email, display_name, reply_to, signature, is_default, sort_order, created_at
		FROM account_identities WHERE account_id = ? ORDER BY id ASC
	`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []accountIdentitySnapshot
	for rows.Next() {
		var snap accountIdentitySnapshot
		if err := rows.Scan(&snap.email, &snap.displayName, &snap.replyTo, &snap.signature, &snap.isDefault, &snap.sortOrder, &snap.createdAt); err != nil {
			return nil, err
		}
		out = append(out, snap)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// restoreAccountBackupState 在单个事务内把账号行与发件身份恢复到覆盖导入前的快照
func (s *Store) restoreAccountBackupState(accountID int64, acct *accountRowSnapshot, identities []accountIdentitySnapshot) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if acct != nil {
		sets := make([]string, 0, len(acct.cols))
		args := make([]any, 0, len(acct.cols)+1)
		for i, col := range acct.cols {
			if strings.EqualFold(col, "id") {
				continue
			}
			sets = append(sets, col+" = ?")
			args = append(args, acct.vals[i])
		}
		if len(sets) > 0 {
			args = append(args, accountID)
			if _, err := tx.Exec(`UPDATE accounts SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(`DELETE FROM account_identities WHERE account_id = ?`, accountID); err != nil {
		return err
	}
	for _, it := range identities {
		if _, err := tx.Exec(`
			INSERT INTO account_identities(account_id, email, display_name, reply_to, signature, is_default, sort_order, created_at)
			VALUES(?, ?, ?, ?, ?, ?, ?, ?)
		`, accountID, it.email, it.displayName, it.replyTo, it.signature, it.isDefault, it.sortOrder, it.createdAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) overwriteAccountFromBackup(existingID int64, in AccountInput, entry BackupAccountEntry) (*Account, error) {
	normalizedIdentities, err := normalizeBackupIdentities(entry.Identities)
	if err != nil {
		return nil, err
	}
	existing, err := s.GetAccount(existingID)
	if err != nil {
		return nil, err
	}
	acctSnap, err := s.snapshotAccountRow(existingID)
	if err != nil {
		return nil, fmt.Errorf("快照账号旧状态失败: %w", err)
	}
	identSnap, err := s.snapshotAccountIdentities(existingID)
	if err != nil {
		return nil, fmt.Errorf("快照发件身份旧状态失败: %w", err)
	}
	// 覆盖导入由「更新账号 → 替换身份 → 清理旧凭据」三步独立写库组成；任一步失败都必须补偿回滚到旧快照，
	// 避免出现账号已改而身份/凭据半更新的中间态
	rollback := func(cause error) (*Account, error) {
		if rErr := s.restoreAccountBackupState(existingID, acctSnap, identSnap); rErr != nil {
			return nil, fmt.Errorf("%v（回滚账号旧状态失败: %w）", cause, rErr)
		}
		return nil, cause
	}
	// 备份中未携带独立 SMTP 密码时，UpdateAccount 会把空串视为“保留旧密文”；
	// 覆盖导入必须显式 CLEAR 清掉残留的 encrypted_smtp_password，保证账号状态与备份一致
	if strings.TrimSpace(in.SMTPPassword) == "" && existing != nil && strings.TrimSpace(existing.EncryptedSMTPPassword) != "" {
		in.SMTPPassword = "CLEAR"
	}
	updated, err := s.UpdateAccount(existingID, in)
	if err != nil {
		return rollback(err)
	}
	if err := s.replaceBackupIdentities(existingID, normalizedIdentities); err != nil {
		return rollback(err)
	}
	// 当覆盖导入切换了认证类型且新备份未携带另一模式的冗余凭据时，清理旧模式残留密文，保持账号状态纯净
	clearOldOAuth := updated.AuthType == AuthTypePassword && (entry.OAuth == nil || strings.TrimSpace(entry.OAuth.RefreshToken) == "")
	clearOldPwd := updated.AuthType == AuthTypeOAuth2 && strings.TrimSpace(entry.Password) == ""
	if clearOldOAuth || clearOldPwd {
		s.writeMu.Lock()
		var cleanErr error
		if clearOldOAuth {
			_, cleanErr = s.writeDB.Exec(`UPDATE accounts SET encrypted_oauth = '', oauth_meta = '' WHERE id = ?`, existingID)
		}
		if cleanErr == nil && clearOldPwd {
			_, cleanErr = s.writeDB.Exec(`UPDATE accounts SET encrypted_password = '' WHERE id = ?`, existingID)
		}
		s.writeMu.Unlock()
		if cleanErr != nil {
			return rollback(fmt.Errorf("清理账号旧认证凭据失败: %w", cleanErr))
		}
		return s.GetAccount(existingID)
	}
	return s.GetAccount(existingID)
}

func (s *Store) importTGFoldersFromBackup(folders []BackupTGFolderEntry, conflictMode string, dryRun bool) (createdCount int, mergedCount int, err error) {
	allAccounts, err := s.ListAccounts()
	if err != nil {
		return 0, 0, fmt.Errorf("加载账号映射失败: %w", err)
	}
	emailToID := make(map[string]int64, len(allAccounts))
	for _, acc := range allAccounts {
		em := strings.ToLower(strings.TrimSpace(acc.Email))
		if em != "" && acc.ID > 0 {
			emailToID[em] = acc.ID
		}
	}

	existingSnaps, _, err := s.loadOrderedFolderRuleSnapshots()
	if err != nil {
		return 0, 0, fmt.Errorf("查询存量 /tg 分组失败: %w", err)
	}
	existingByName := make(map[string]TGCustomFolder, len(existingSnaps))
	for _, snap := range existingSnaps {
		key := strings.ToLower(strings.TrimSpace(snap.folder.Name))
		if key != "" {
			existingByName[key] = snap.folder
		}
	}

	type folderRestorePlan struct {
		name       string
		nameKey    string
		icon       string
		color      string
		sortOrder  int
		accountIDs []int64
		senderKeys []string
		patterns   []string
		existed    bool
		existingID int64
	}
	plans := make([]folderRestorePlan, 0, len(folders))
	seenFolderNames := make(map[string]bool, len(folders))
	for _, bf := range folders {
		name, icon, color, nErr := normalizeFolderMeta(TGCustomFolderInput{
			Name:  bf.Name,
			Icon:  bf.Icon,
			Color: bf.Color,
		})
		if nErr != nil {
			continue
		}
		nameKey := strings.ToLower(name)
		if seenFolderNames[nameKey] {
			continue
		}
		seenFolderNames[nameKey] = true

		mappedAccountIDs := make([]int64, 0, len(bf.AccountEmails))
		seenAID := make(map[int64]bool, len(bf.AccountEmails))
		for _, rawEmail := range bf.AccountEmails {
			em := strings.ToLower(strings.TrimSpace(rawEmail))
			if aid, ok := emailToID[em]; ok && aid > 0 && !seenAID[aid] {
				seenAID[aid] = true
				mappedAccountIDs = append(mappedAccountIDs, aid)
			}
		}
		senderKeys := make([]string, 0, len(bf.SenderKeys))
		seenSender := make(map[string]bool, len(bf.SenderKeys))
		for _, rawSK := range bf.SenderKeys {
			sk := strings.ToLower(strings.TrimSpace(rawSK))
			if sk != "" && !seenSender[sk] {
				seenSender[sk] = true
				senderKeys = append(senderKeys, sk)
			}
		}
		patterns := make([]string, 0, len(bf.Patterns))
		seenPattern := make(map[string]bool, len(bf.Patterns))
		for _, rawPat := range bf.Patterns {
			pat := NormalizeFolderPattern(rawPat)
			if pat != "" && !seenPattern[pat] {
				seenPattern[pat] = true
				patterns = append(patterns, pat)
			}
		}
		existingFolder, exists := existingByName[nameKey]
		plans = append(plans, folderRestorePlan{
			name:       name,
			nameKey:    nameKey,
			icon:       icon,
			color:      color,
			sortOrder:  bf.SortOrder,
			accountIDs: mappedAccountIDs,
			senderKeys: senderKeys,
			patterns:   patterns,
			existed:    exists,
			existingID: existingFolder.ID,
		})
	}

	if dryRun {
		for _, plan := range plans {
			if plan.existed {
				mergedCount++
			} else {
				createdCount++
			}
		}
		return createdCount, mergedCount, nil
	}

	// 所有分组的创建/合并必须在同一个事务里完成：任意一个分组失败即整体回滚，绝不留下半恢复状态。
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return 0, 0, fmt.Errorf("开启 /tg 分组恢复事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var maxOrder int
	if err := tx.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) FROM tg_folders`).Scan(&maxOrder); err != nil {
		return 0, 0, fmt.Errorf("读取 /tg 分组排序失败: %w", err)
	}
	now := time.Now().UTC()
	restoredCreated := 0
	restoredMerged := 0
	for i := range plans {
		plan := &plans[i]
		folderID := plan.existingID
		if plan.existed {
			if conflictMode == BackupConflictOverwrite {
				if _, uErr := tx.Exec(`UPDATE tg_folders SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?`, plan.name, plan.icon, plan.color, now, folderID); uErr != nil {
					return 0, 0, fmt.Errorf("合并 /tg 分组 %q 失败: %w", plan.name, uErr)
				}
			} else {
				if _, uErr := tx.Exec(`UPDATE tg_folders SET updated_at = ? WHERE id = ?`, now, folderID); uErr != nil {
					return 0, 0, fmt.Errorf("合并 /tg 分组 %q 失败: %w", plan.name, uErr)
				}
			}
			restoredMerged++
		} else {
			maxOrder++
			res, iErr := tx.Exec(`
				INSERT INTO tg_folders(name, icon, color, sort_order, created_at, updated_at)
				VALUES(?, ?, ?, ?, ?, ?)
			`, plan.name, plan.icon, plan.color, maxOrder, now, now)
			if iErr != nil {
				return 0, 0, fmt.Errorf("创建 /tg 分组 %q 失败: %w", plan.name, iErr)
			}
			folderID, iErr = res.LastInsertId()
			if iErr != nil {
				return 0, 0, fmt.Errorf("读取 /tg 分组 %q ID 失败: %w", plan.name, iErr)
			}
			restoredCreated++
		}
		for _, aid := range plan.accountIDs {
			if _, iErr := tx.Exec(`INSERT OR IGNORE INTO tg_folder_accounts(folder_id, account_id, created_at) VALUES(?, ?, ?)`, folderID, aid, now); iErr != nil {
				return 0, 0, fmt.Errorf("恢复 /tg 分组 %q 账号映射失败: %w", plan.name, iErr)
			}
		}
		for _, sk := range plan.senderKeys {
			if _, iErr := tx.Exec(`INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at) VALUES(?, ?, ?)`, folderID, sk, now); iErr != nil {
				return 0, 0, fmt.Errorf("恢复 /tg 分组 %q 联系人规则失败: %w", plan.name, iErr)
			}
		}
		for _, pat := range plan.patterns {
			if _, iErr := tx.Exec(`INSERT OR IGNORE INTO tg_folder_patterns(folder_id, pattern, created_at) VALUES(?, ?, ?)`, folderID, pat, now); iErr != nil {
				return 0, 0, fmt.Errorf("恢复 /tg 分组 %q 域名规则失败: %w", plan.name, iErr)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, fmt.Errorf("提交 /tg 分组恢复失败: %w", err)
	}
	return restoredCreated, restoredMerged, nil
}
