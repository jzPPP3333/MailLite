//go:build darwin

package notify

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"mailbox-hub/internal/store"
)

const (
	macNotifierTemplateVersion = "v3"
	lsregisterBinPath          = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
	macNotifySettingsPaneURL   = "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
)

var notifierBuildMu sync.Mutex

type desktopNotificationItem struct {
	Title     string
	Subtitle  string
	Body      string
	MessageID int64
}

func buildDesktopNotificationItems(msgs []store.MessageSummary) ([]desktopNotificationItem, string) {
	if len(msgs) == 0 {
		return nil, ""
	}

	var latestOTP string
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].OTPCode != "" {
			latestOTP = msgs[i].OTPCode
			break
		}
	}

	if len(msgs) > 3 {
		latestMsg := msgs[len(msgs)-1]
		for i := len(msgs) - 1; i >= 0; i-- {
			if msgs[i].OTPCode != "" {
				latestMsg = msgs[i]
				break
			}
		}
		title := fmt.Sprintf("收到 %d 封新邮件", len(msgs))
		subtitle := effectiveRecipient(latestMsg)
		if latestOTP != "" {
			title = fmt.Sprintf("最新验证码 %s（共 %d 封新邮件）", latestOTP, len(msgs))
		}
		body := strings.TrimSpace(latestMsg.Subject)
		if body == "" {
			body = strings.TrimSpace(latestMsg.Snippet)
		}
		if body == "" {
			body = "（无主题）"
		}
		return []desktopNotificationItem{
			{
				Title:     truncateRunes(title, 60),
				Subtitle:  truncateRunes(subtitle, 60),
				Body:      truncateRunes(body, 120),
				MessageID: latestMsg.ID,
			},
		}, latestOTP
	}

	items := make([]desktopNotificationItem, 0, len(msgs))
	for _, m := range msgs {
		sender := strings.TrimSpace(m.FromName)
		if sender == "" {
			sender = strings.TrimSpace(m.FromAddress)
		}
		if sender == "" {
			sender = "新邮件"
		}

		title := sender
		if m.OTPCode != "" {
			title = fmt.Sprintf("验证码 %s · %s", m.OTPCode, sender)
		}
		subtitle := fmt.Sprintf("收件号: %s", effectiveRecipient(m))
		body := strings.TrimSpace(m.Subject)
		if body == "" {
			body = strings.TrimSpace(m.Snippet)
		}
		if body == "" {
			body = "（无主题）"
		}
		items = append(items, desktopNotificationItem{
			Title:     truncateRunes(title, 60),
			Subtitle:  truncateRunes(subtitle, 60),
			Body:      truncateRunes(body, 120),
			MessageID: m.ID,
		})
	}
	return items, latestOTP
}

// OpenSystemNotificationSettings 在 macOS 本机打开「系统设置 → 通知」面板
func OpenSystemNotificationSettings() error {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "/usr/bin/open", macNotifySettingsPaneURL).Run()
}

// SendDesktopNotifications 在收到增量新邮件时触发支持点击直达定位该邮件的 macOS 原生通知横幅（批量到达自动合并防刷屏）
func SendDesktopNotifications(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) {
	_ = SendDesktopNotificationsChecked(msgs, sound, autoCopyOTP)
}

// SendDesktopNotificationsChecked 与 SendDesktopNotifications 行为一致，但在通知权限未开启或投递失败时返回明确错误
func SendDesktopNotificationsChecked(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) error {
	items, latestOTP := buildDesktopNotificationItems(msgs)
	if len(items) == 0 {
		return nil
	}

	// msgs 按 IMAP UID 升序（从旧到新）排列，提取最新一封带验证码的邮件写入系统剪贴板
	if autoCopyOTP && latestOTP != "" {
		_ = copyToClipboard(latestOTP)
	}

	var firstErr error
	for _, item := range items {
		targetURL := BuildLocalNotifyOpenURL(item.MessageID)
		if err := triggerClickableMacNotification(item, sound, targetURL); err != nil {
			if errors.Is(err, ErrNotificationPermissionDenied) {
				return err
			}
			if oErr := triggerOSAScriptNotification(item.Title, item.Subtitle, item.Body, sound); oErr != nil && firstErr == nil {
				firstErr = err
			}
		}
	}
	return firstErr
}

func cleanLaunchEnvValue(s string) string {
	return strings.NewReplacer(
		"\x00", "",
		"\r", " ",
		"\n", " ",
	).Replace(s)
}

func buildMacNotifierOpenArgs(appPath, notifID string, item desktopNotificationItem, soundFlag, targetURL, resultPath string) []string {
	return []string{
		"-n", "-g", "-j", "-W",
		"-a", appPath,
		"--env", "ML_MODE=post",
		"--env", "ML_NOTIF_ID=" + cleanLaunchEnvValue(notifID),
		"--env", "ML_TITLE=" + cleanLaunchEnvValue(item.Title),
		"--env", "ML_SUBTITLE=" + cleanLaunchEnvValue(item.Subtitle),
		"--env", "ML_BODY=" + cleanLaunchEnvValue(item.Body),
		"--env", "ML_SOUND=" + cleanLaunchEnvValue(soundFlag),
		"--env", "ML_TARGET_URL=" + cleanLaunchEnvValue(targetURL),
		"--env", "ML_RESULT_PATH=" + cleanLaunchEnvValue(resultPath),
	}
}

func triggerClickableMacNotification(item desktopNotificationItem, sound bool, targetURL string) error {
	port := LocalServerPort()
	appPath, statePath, err := ensureMacNotifierApp(port)
	if err != nil {
		return err
	}

	if strings.TrimSpace(targetURL) != "" {
		_ = writeAtomicStateFile(statePath, targetURL)
	}

	resTmp, err := os.CreateTemp(filepath.Dir(statePath), fmt.Sprintf("notify-result-%d-*.txt", port))
	if err != nil {
		return err
	}
	resultPath := resTmp.Name()
	_ = resTmp.Close()
	defer func() {
		_ = os.Remove(resultPath)
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	notifID := fmt.Sprintf("maillite-%d-%d", item.MessageID, time.Now().UnixNano())
	soundFlag := "0"
	if sound {
		soundFlag = "1"
	}

	args := buildMacNotifierOpenArgs(appPath, notifID, item, soundFlag, targetURL, resultPath)
	runErr := exec.CommandContext(ctx, "/usr/bin/open", args...).Run()

	rawResult, _ := os.ReadFile(resultPath)
	resultText := strings.TrimSpace(string(rawResult))
	if resultText == "DENIED" {
		return fmt.Errorf("%w: macOS 系统通知权限未开启", ErrNotificationPermissionDenied)
	}
	if runErr != nil {
		return runErr
	}
	if strings.HasPrefix(resultText, "ERR:") {
		return errors.New(strings.TrimPrefix(resultText, "ERR:"))
	}
	return nil
}

func writeAtomicStateFile(path string, content string) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(strings.TrimSpace(content)+"\n"), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func ensureMacNotifierApp(port int) (string, string, error) {
	notifierBuildMu.Lock()
	defer notifierBuildMu.Unlock()

	cfgDir, err := os.UserConfigDir()
	if err != nil || strings.TrimSpace(cfgDir) == "" {
		return "", "", fmt.Errorf("无法定位 macOS 用户配置目录: %w", err)
	}

	baseDir := filepath.Join(cfgDir, "MailLite", "notifiers")
	if err := os.MkdirAll(baseDir, 0o700); err != nil {
		return "", "", err
	}

	appName := "MailLite.app"
	bundleID := "com.maillite.notifier"
	if port != 18888 && port > 0 {
		appName = fmt.Sprintf("MailLite-%d.app", port)
		bundleID = fmt.Sprintf("com.maillite.notifier.p%d", port)
	}

	appPath := filepath.Join(baseDir, appName)
	appletBin := filepath.Join(appPath, "Contents", "MacOS", "applet")
	resourcesDir := filepath.Join(appPath, "Contents", "Resources")
	versionFile := filepath.Join(resourcesDir, "notifier_version.txt")
	iconFile := filepath.Join(resourcesDir, "applet.icns")
	statePath := filepath.Join(baseDir, fmt.Sprintf("last_target_%d.url", port))
	fallbackHome := fmt.Sprintf("http://127.0.0.1:%d/", port)

	iconBytes := LocalAppIconPNG()
	stampInput := fmt.Sprintf("%s|%s|%s|%s|icon=%d", macNotifierTemplateVersion, bundleID, statePath, fallbackHome, len(iconBytes))
	stampSum := sha256.Sum256([]byte(stampInput))
	expectedStamp := hex.EncodeToString(stampSum[:16])

	if st, sErr := os.Stat(appletBin); sErr == nil && !st.IsDir() {
		if rawStamp, rErr := os.ReadFile(versionFile); rErr == nil && strings.TrimSpace(string(rawStamp)) == expectedStamp {
			return appPath, statePath, nil
		}
	}

	scriptSrc := buildMacNotifierAppleScript(statePath, fallbackHome)
	scriptTmp, err := os.CreateTemp(baseDir, "notifier-*.applescript")
	if err != nil {
		return "", "", err
	}
	scriptTmpPath := scriptTmp.Name()
	defer func() {
		_ = os.Remove(scriptTmpPath)
	}()

	if _, err := scriptTmp.WriteString(scriptSrc); err != nil {
		_ = scriptTmp.Close()
		return "", "", err
	}
	_ = scriptTmp.Close()

	buildCtx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	if err := exec.CommandContext(buildCtx, "/usr/bin/osacompile", "-o", appPath, scriptTmpPath).Run(); err != nil {
		return "", "", fmt.Errorf("编译 macOS 通知代理失败: %w", err)
	}

	plistPath := filepath.Join(appPath, "Contents", "Info.plist")
	setPlistValue(buildCtx, plistPath, "CFBundleIdentifier", "string", bundleID)
	setPlistValue(buildCtx, plistPath, "CFBundleName", "string", "MailLite")
	setPlistValue(buildCtx, plistPath, "CFBundleDisplayName", "string", "MailLite")
	setPlistValue(buildCtx, plistPath, "LSUIElement", "bool", "true")

	if len(iconBytes) > 0 {
		if pngTmp, pErr := os.CreateTemp(baseDir, "icon-*.png"); pErr == nil {
			pngPath := pngTmp.Name()
			_, wErr := pngTmp.Write(iconBytes)
			_ = pngTmp.Close()
			if wErr == nil {
				_ = exec.CommandContext(buildCtx, "/usr/bin/sips", "-s", "format", "icns", pngPath, "--out", iconFile).Run()
			}
			_ = os.Remove(pngPath)
		}
	}

	// 注意：必须在 codesign 封存 Resources 目录前写入版本戳，避免破坏 Sealed Resources 签名
	if err := os.WriteFile(versionFile, []byte(expectedStamp+"\n"), 0o644); err != nil {
		return "", "", err
	}

	if err := exec.CommandContext(buildCtx, "/usr/bin/codesign", "--force", "--deep", "--sign", "-", "-i", bundleID, appPath).Run(); err != nil {
		return "", "", fmt.Errorf("签名 macOS 通知代理失败: %w", err)
	}

	if _, err := os.Stat(lsregisterBinPath); err == nil {
		_ = exec.CommandContext(buildCtx, lsregisterBinPath, "-f", appPath).Run()
	}

	return appPath, statePath, nil
}

func setPlistValue(ctx context.Context, plistPath, key, typ, val string) {
	const plistBuddy = "/usr/libexec/PlistBuddy"
	if err := exec.CommandContext(ctx, plistBuddy, "-c", fmt.Sprintf("Set :%s %s", key, val), plistPath).Run(); err != nil {
		_ = exec.CommandContext(ctx, plistBuddy, "-c", fmt.Sprintf("Add :%s %s %s", key, typ, val), plistPath).Run()
	}
}

// buildMacNotifierAppleScript 生成无顶层持久化 property 的原生通知代理脚本（保持 main.scpt 只读，防止退出回写破坏签名）
func buildMacNotifierAppleScript(statePath, fallbackHome string) string {
	quotedState := appleScriptQuote(statePath)
	quotedHome := appleScriptQuote(fallbackHome)
	return fmt.Sprintf(`use AppleScript version "2.4"
use framework "Foundation"
use framework "AppKit"
use framework "UserNotifications"
use scripting additions

on writeResultFile(resPath, txt)
	if resPath is "" then return
	try
		set nsStr to current application's NSString's stringWithString:txt
		nsStr's writeToFile:resPath atomically:true encoding:(current application's NSUTF8StringEncoding) |error|:(missing value)
	end try
end writeResultFile

on openTargetURL(urlStr)
	if urlStr is "" then return
	set nsURL to current application's NSURL's URLWithString:urlStr
	if nsURL is not missing value then
		current application's NSWorkspace's sharedWorkspace()'s openURL:nsURL
	end if
end openTargetURL

on resolveClickAndOpen(statePath, fallbackHome)
	set targetStr to ""
	if statePath is not "" then
		set rawData to current application's NSString's stringWithContentsOfFile:statePath encoding:(current application's NSUTF8StringEncoding) |error|:(missing value)
		if rawData is not missing value then
			set trimmed to (rawData's stringByTrimmingCharactersInSet:(current application's NSCharacterSet's whitespaceAndNewlineCharacterSet())) as text
			if trimmed is not "" then
				set targetStr to trimmed
			end if
		end if
	end if
	if targetStr is "" then
		set targetStr to fallbackHome
	end if
	my openTargetURL(targetStr)
end resolveClickAndOpen

on run
	set envDict to current application's NSProcessInfo's processInfo()'s environment()
	set modeVal to envDict's objectForKey:"ML_MODE"
	set resObj to envDict's objectForKey:"ML_RESULT_PATH"
	set resPath to ""
	if resObj is not missing value then
		set resPath to resObj as text
	end if

	if modeVal is not missing value and (modeVal as text) is "post" then
		try
			set unCenter to current application's UNUserNotificationCenter's currentNotificationCenter()
			set notifSettings to unCenter's notificationSettings()
			set authStatus to 0
			if notifSettings is not missing value then
				set authStatus to (notifSettings's authorizationStatus()) as integer
			end if

			if authStatus is 0 then
				unCenter's requestAuthorizationWithOptions:7 completionHandler:(missing value)
				repeat 14 times
					current application's NSRunLoop's currentRunLoop()'s runUntilDate:(current application's NSDate's dateWithTimeIntervalSinceNow:0.25)
					set notifSettings to unCenter's notificationSettings()
					if notifSettings is not missing value then
						set authStatus to (notifSettings's authorizationStatus()) as integer
					end if
					if authStatus >= 2 then exit repeat
				end repeat
			end if

			if authStatus < 2 then
				my writeResultFile(resPath, "DENIED")
				return
			end if

			set notifContent to current application's UNMutableNotificationContent's alloc()'s init()
			set titleVal to envDict's objectForKey:"ML_TITLE"
			if titleVal is not missing value then
				notifContent's setTitle:(titleVal as text)
			end if
			set subVal to envDict's objectForKey:"ML_SUBTITLE"
			if subVal is not missing value and (subVal as text) is not "" then
				notifContent's setSubtitle:(subVal as text)
			end if
			set bodyVal to envDict's objectForKey:"ML_BODY"
			if bodyVal is not missing value then
				notifContent's setBody:(bodyVal as text)
			end if
			notifContent's setThreadIdentifier:"maillite-inbox"

			set soundVal to envDict's objectForKey:"ML_SOUND"
			if soundVal is not missing value and (soundVal as text) is "1" then
				notifContent's setSound:(current application's UNNotificationSound's defaultSound())
			end if

			set urlVal to envDict's objectForKey:"ML_TARGET_URL"
			if urlVal is not missing value and (urlVal as text) is not "" then
				set uDict to current application's NSDictionary's dictionaryWithObject:(urlVal as text) forKey:"targetURL"
				notifContent's setUserInfo:uDict
			end if

			set reqID to "maillite-default"
			set idVal to envDict's objectForKey:"ML_NOTIF_ID"
			if idVal is not missing value and (idVal as text) is not "" then
				set reqID to (idVal as text)
			end if

			set notifReq to current application's UNNotificationRequest's requestWithIdentifier:reqID content:notifContent trigger:(missing value)
			unCenter's addNotificationRequest:notifReq withCompletionHandler:(missing value)
			current application's NSRunLoop's currentRunLoop()'s runUntilDate:(current application's NSDate's dateWithTimeIntervalSinceNow:0.25)
			my writeResultFile(resPath, "OK")
			return
		on error errMsg number errNum
			my writeResultFile(resPath, "ERR:" & (errNum as text) & ":" & errMsg)
			return
		end try
	end if

	my resolveClickAndOpen(%s, %s)
end run

on reopen
	my resolveClickAndOpen(%s, %s)
end reopen
`, quotedState, quotedHome, quotedState, quotedHome)
}

func triggerOSAScriptNotification(title, subtitle, body string, sound bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()

	script := fmt.Sprintf(
		`display notification %s with title %s subtitle %s`,
		appleScriptQuote(truncateRunes(body, 120)),
		appleScriptQuote(truncateRunes(title, 60)),
		appleScriptQuote(truncateRunes(subtitle, 60)),
	)
	if sound {
		script += ` sound name "Glass"`
	}
	return exec.CommandContext(ctx, "/usr/bin/osascript", "-e", script).Run()
}

func copyToClipboard(text string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "/usr/bin/pbcopy")
	cmd.Stdin = strings.NewReader(text)
	return cmd.Run()
}

func appleScriptQuote(s string) string {
	clean := strings.NewReplacer(
		`\`, `\\`,
		`"`, `\"`,
		"\r", " ",
		"\n", " ",
	).Replace(s)
	return `"` + clean + `"`
}
