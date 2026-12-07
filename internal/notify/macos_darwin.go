//go:build darwin

package notify

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	macNotifierTemplateVersion = "v2"
	lsregisterBinPath          = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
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

// SendDesktopNotifications 在收到增量新邮件时触发支持点击直达定位该邮件的 macOS 原生通知横幅（批量到达自动合并防刷屏）
func SendDesktopNotifications(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) {
	items, latestOTP := buildDesktopNotificationItems(msgs)
	if len(items) == 0 {
		return
	}

	// msgs 按 IMAP UID 升序（从旧到新）排列，提取最新一封带验证码的邮件写入系统剪贴板
	if autoCopyOTP && latestOTP != "" {
		_ = copyToClipboard(latestOTP)
	}

	for _, item := range items {
		targetURL := BuildLocalNotifyOpenURL(item.MessageID)
		if err := triggerClickableMacNotification(item, sound, targetURL); err != nil {
			_ = triggerOSAScriptNotification(item.Title, item.Subtitle, item.Body, sound)
		}
	}
}

func triggerClickableMacNotification(item desktopNotificationItem, sound bool, targetURL string) error {
	port := LocalServerPort()
	appletBin, statePath, err := ensureMacNotifierApp(port)
	if err != nil {
		return err
	}

	if strings.TrimSpace(targetURL) != "" {
		_ = writeAtomicStateFile(statePath, targetURL)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	notifID := fmt.Sprintf("maillite-%d-%d", item.MessageID, time.Now().UnixNano())
	soundFlag := "0"
	if sound {
		soundFlag = "1"
	}

	cmd := exec.CommandContext(ctx, appletBin)
	cmd.Env = append(
		os.Environ(),
		"ML_MODE=post",
		"ML_NOTIF_ID="+notifID,
		"ML_TITLE="+item.Title,
		"ML_SUBTITLE="+item.Subtitle,
		"ML_BODY="+item.Body,
		"ML_SOUND="+soundFlag,
		"ML_TARGET_URL="+targetURL,
	)
	return cmd.Run()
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
			return appletBin, statePath, nil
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

	if err := exec.CommandContext(buildCtx, "/usr/bin/codesign", "--force", "--deep", "--sign", "-", appPath).Run(); err != nil {
		return "", "", fmt.Errorf("签名 macOS 通知代理失败: %w", err)
	}

	if _, err := os.Stat(lsregisterBinPath); err == nil {
		_ = exec.CommandContext(buildCtx, lsregisterBinPath, "-f", appPath).Run()
	}

	return appletBin, statePath, nil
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
use scripting additions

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
	set stateDict to current application's NSMutableDictionary's dictionary()
	script NotifDelegate
		on userNotificationCenter:center shouldPresentNotification:notif
			return true
		end userNotificationCenter:shouldPresentNotification:

		on userNotificationCenter:center didActivateNotification:notif
			try
				set info to notif's userInfo()
				if info is not missing value then
					set u to info's objectForKey:"targetURL"
					if u is not missing value and (u as text) is not "" then
						stateDict's setObject:(u as text) forKey:"targetURL"
					end if
				end if
			end try
			try
				center's removeDeliveredNotification:notif
			end try
		end userNotificationCenter:didActivateNotification:
	end script

	set nc to current application's NSUserNotificationCenter's defaultUserNotificationCenter()
	nc's setDelegate:NotifDelegate

	set envDict to current application's NSProcessInfo's processInfo()'s environment()
	set modeVal to envDict's objectForKey:"ML_MODE"
	if modeVal is not missing value and (modeVal as text) is "post" then
		set notif to current application's NSUserNotification's alloc()'s init()
		set idVal to envDict's objectForKey:"ML_NOTIF_ID"
		if idVal is not missing value and (idVal as text) is not "" then
			notif's setIdentifier:(idVal as text)
		end if
		set titleVal to envDict's objectForKey:"ML_TITLE"
		if titleVal is not missing value then
			notif's setTitle:(titleVal as text)
		end if
		set subVal to envDict's objectForKey:"ML_SUBTITLE"
		if subVal is not missing value and (subVal as text) is not "" then
			notif's setSubtitle:(subVal as text)
		end if
		set bodyVal to envDict's objectForKey:"ML_BODY"
		if bodyVal is not missing value then
			notif's setInformativeText:(bodyVal as text)
		end if
		set soundVal to envDict's objectForKey:"ML_SOUND"
		if soundVal is not missing value and (soundVal as text) is "1" then
			notif's setSoundName:"Glass"
		else
			notif's setSoundName:(missing value)
		end if
		set urlVal to envDict's objectForKey:"ML_TARGET_URL"
		if urlVal is not missing value and (urlVal as text) is not "" then
			set uDict to current application's NSDictionary's dictionaryWithObject:(urlVal as text) forKey:"targetURL"
			notif's setUserInfo:uDict
		end if
		nc's deliverNotification:notif
		current application's NSRunLoop's currentRunLoop()'s runUntilDate:(current application's NSDate's dateWithTimeIntervalSinceNow:0.18)
		return
	end if

	current application's NSRunLoop's currentRunLoop()'s runUntilDate:(current application's NSDate's dateWithTimeIntervalSinceNow:0.22)
	set activatedVal to stateDict's objectForKey:"targetURL"
	if activatedVal is not missing value and (activatedVal as text) is not "" then
		my openTargetURL(activatedVal as text)
	else
		my resolveClickAndOpen(%s, %s)
	end if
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
