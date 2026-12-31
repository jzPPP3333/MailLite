//go:build lite

package store

import (
	"errors"
	"fmt"
	"strings"
)

// ExportPlaintextAccounts 构建受控纯文本凭据导出数据（仅 OnlyIn 轨道使用），每行固定格式：email----password----refresh_token----client_id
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
