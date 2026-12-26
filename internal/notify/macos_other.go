//go:build !darwin

package notify

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

// SendDesktopNotifications 在 Windows 与 Linux CLI 守护模式下支持自动复制最新验证码到剪贴板并投递系统原生通知
func SendDesktopNotifications(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) {
	_ = SendDesktopNotificationsChecked(msgs, sound, autoCopyOTP)
}

// SendDesktopNotificationsChecked 跨平台（Windows / Linux）通知与剪贴板投递实现
func SendDesktopNotificationsChecked(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) error {
	payloads := BuildDesktopNotifyPayloads(msgs, sound, autoCopyOTP)
	if len(payloads) == 0 {
		return nil
	}

	if autoCopyOTP {
		for i := len(payloads) - 1; i >= 0; i-- {
			if payloads[i].OTPCode != "" {
				_ = copyToClipboardOtherOS(payloads[i].OTPCode)
				break
			}
		}
	}

	var firstErr error
	for _, p := range payloads {
		if err := sendSystemNotificationOtherOS(p); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func copyToClipboardOtherOS(text string) error {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	switch runtime.GOOS {
	case "windows":
		cmd := exec.CommandContext(ctx, "clip.exe")
		cmd.Stdin = strings.NewReader(text)
		return cmd.Run()
	default:
		type clipCmd struct {
			bin  string
			args []string
		}
		for _, c := range []clipCmd{
			{bin: "wl-copy", args: nil},
			{bin: "xclip", args: []string{"-selection", "clipboard"}},
			{bin: "xsel", args: []string{"--clipboard", "--input"}},
		} {
			if path, err := exec.LookPath(c.bin); err == nil && path != "" {
				cmd := exec.CommandContext(ctx, path, c.args...)
				cmd.Stdin = strings.NewReader(text)
				if runErr := cmd.Run(); runErr == nil {
					return nil
				}
			}
		}
		return errors.New("未找到可用的系统剪贴板命令 (wl-copy / xclip / xsel)")
	}
}

func sendSystemNotificationOtherOS(p DesktopNotifyPayload) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	body := strings.TrimSpace(p.Body)
	if sub := strings.TrimSpace(p.Subtitle); sub != "" {
		if body != "" && !strings.HasPrefix(body, sub) {
			body = sub + "\n" + body
		} else if body == "" {
			body = sub
		}
	}

	switch runtime.GOOS {
	case "windows":
		// 通过环境变量传递标题与正文并在脚本侧执行 SecurityElement::Escape，零引号/XML 注入风险
		psScript := `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$t = [System.Security.SecurityElement]::Escape([string]$env:ML_TOAST_TITLE)
$b = [System.Security.SecurityElement]::Escape([string]$env:ML_TOAST_BODY)
$audio = if ($env:ML_TOAST_SILENT -eq '1') { '<audio silent="true"/>' } else { '' }
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual>$audio</toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::New($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('MailLite').Show($toast)
`
		silentFlag := "1"
		if p.Sound {
			silentFlag = "0"
		}
		cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript)
		cmd.Env = append(os.Environ(),
			"ML_TOAST_TITLE="+p.Title,
			"ML_TOAST_BODY="+body,
			"ML_TOAST_SILENT="+silentFlag,
		)
		return cmd.Run()
	default:
		bin, err := exec.LookPath("notify-send")
		if err != nil || bin == "" {
			return errors.New("当前系统未安装 notify-send，无法发送桌面通知")
		}
		return exec.CommandContext(ctx, bin, "--app-name=MailLite", "--", p.Title, body).Run()
	}
}

// OpenSystemNotificationSettings 在 Windows 或 Linux 打开系统通知设置面板
func OpenSystemNotificationSettings() error {
	startDetached := func(name string, args ...string) error {
		cmd := exec.Command(name, args...)
		if err := cmd.Start(); err != nil {
			return err
		}
		obs.Go(nil, "notify_cmd_wait", func() { _ = cmd.Wait() })
		return nil
	}

	switch runtime.GOOS {
	case "windows":
		return startDetached("rundll32", "url.dll,FileProtocolHandler", "ms-settings:notifications")
	default:
		for _, cand := range []struct {
			bin  string
			args []string
		}{
			{bin: "gnome-control-center", args: []string{"notifications"}},
			{bin: "systemsettings", args: []string{"kcm_notifications"}},
			{bin: "systemsettings5", args: []string{"kcm_notifications"}},
			{bin: "xfce4-notifyd-config", args: nil},
		} {
			if path, err := exec.LookPath(cand.bin); err == nil && path != "" {
				return startDetached(path, cand.args...)
			}
		}
		return errors.New("当前桌面环境不支持自动打开系统通知设置，请手动开启通知权限")
	}
}
